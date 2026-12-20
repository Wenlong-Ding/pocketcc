// 行为日志子系统（独立于 core/log.js 系统日志）：
//   - 业务代码显式 emit 中文短句 + 结构化字段（feature/tone/key/onceKey），不解析系统日志，不受 minLvl 影响；
//   - 内存保留最近 300 条并同步通知订阅者（浮窗），热路径只做内存入队；
//   - 分块（64 条 / 24KB / 500ms）经现有 storage.slot 通道异步写入 UID 命名空间下的 chrome.storage.local，
//     不依赖壳新增协议；按总字节 1MB / 256 块 / 7 天 TTL 回收最旧块，背压限制 4 块并丢最旧块计数；
//   - 刷新时从最新若干块恢复最近 300 条与当日 once 终态；清空同时清内存与已落盘分块。
import { storage } from './storage.js';
import { getNamespace } from './storage.js';
import { bus, EVT } from './bus.js';
import {
  BEHAVIOR_MAX_ROWS,
  BEHAVIOR_FLUSH_MS,
  BEHAVIOR_BLOCK_EVENTS,
  BEHAVIOR_BLOCK_BYTES,
  BEHAVIOR_MAX_PENDING,
  BEHAVIOR_META_KEY,
  BEHAVIOR_TONES,
  normalizeBehaviorEvent,
  normalizeBehaviorMeta,
  emptyBehaviorMeta,
  mergeOnceState,
  pruneBehaviorMeta,
  behaviorNdjson,
  behaviorChunkKey,
  parseBehaviorNdjson,
  pickRecentChunks,
  localDay,
  utf8Bytes,
} from './behavior-log-model.js';

/** @type {Array<object>} 最近事件（内存真源，最多 BEHAVIOR_MAX_ROWS 条） */
let recent = [];
/** @type {Set<Function>} 订阅者（浮窗/测试）；回调收到 {type:'emit',event} 或 {type:'reset',reason} */
const subscribers = new Set();

/** @type {{events:Array<object>,bytes:number,firstTs:number,lastTs:number}} */
const freshActive = () => ({ events: [], bytes: 0, firstTs: 0, lastTs: 0 });
let active = freshActive();
/** @type {Array<object>} 待落盘块队列（有界） */
let pendingBlocks = [];
/** @type {ReturnType<typeof setTimeout>|null} */
let flushTimer = null;

/** @type {Set<string>} 当日 once 终态键 */
let onceKeys = new Set();
let onceDay = localDay(Date.now());

/** @type {'unknown'|'ready'|'unavailable'} 持久化探测/降级状态 */
let persistMode = 'unknown';
/** @type {object|null} 本机持久化元数据缓存（块索引 + once 状态） */
let meta = null;
let hydrated = false;
/** @type {Promise<void>|null} */
let hydratePromise = null;
let opChain = Promise.resolve();
let draining = false;
let clearPending = false;
let lifecycleInstalled = false;
let droppedBlocks = 0;
let droppedEvents = 0;

/* ── 内部工具 ───────────────────────────────────────────────────────── */

/** 将任务排进持久化串行队列（前一任务失败不阻断后续任务） */
function enqueuePersist(task) {
  const p = opChain.then(task, task);
  opChain = p.then(
    () => {},
    () => {},
  );
  return p;
}

/** 持久化不可用：降级为纯内存模式（一次会话内不再重试，避免热路径反复惩罚） */
function markUnavailable() {
  if (persistMode === 'unavailable') return;
  persistMode = 'unavailable';
}

/** 清掉待落盘块并累计丢弃数 */
function dropPendingBlocks() {
  for (const blk of pendingBlocks) {
    droppedBlocks++;
    droppedEvents += blk.count || 0;
  }
  pendingBlocks = [];
}

/** 通知订阅者（单个异常静默，不影响其他订阅者与业务调用） */
function notify(msg) {
  for (const fn of [...subscribers]) {
    try {
      fn(msg);
    } catch (e) {
      /* 订阅者失败静默：不能反过来干扰行为记录 */
    }
  }
}

/** 清定时封块定时器 */
function clearFlushTimer() {
  if (flushTimer != null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

/** 封当前活跃块并进入待落盘队列；超背压上限丢最旧块 */
function sealActive() {
  clearFlushTimer();
  if (!active.events.length) return;
  const events = active.events;
  const block = {
    events,
    ndjson: behaviorNdjson(events),
    bytes: active.bytes,
    firstTs: active.firstTs,
    lastTs: active.lastTs,
    count: events.length,
    day: localDay(active.lastTs),
  };
  active = freshActive();
  pendingBlocks.push(block);
  while (pendingBlocks.length > BEHAVIOR_MAX_PENDING) {
    const dropped = pendingBlocks.shift();
    droppedBlocks++;
    droppedEvents += dropped.count || 0;
  }
}

/** 若活跃块非空，安排 500ms 定时封块 */
function scheduleFlushTimer() {
  if (flushTimer != null || !active.events.length) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    sealActive();
    drain();
  }, BEHAVIOR_FLUSH_MS);
  if (flushTimer && typeof flushTimer.unref === 'function') flushTimer.unref();
}

/** 把磁盘 once 状态并回内存（同日期并集；磁盘更新则替换；旧日期忽略） */
function adoptMetaOnce(m) {
  if (!m || !m.onceDay) return;
  if (m.onceDay > onceDay) {
    onceDay = m.onceDay;
    onceKeys = new Set(m.onceKeys || []);
  } else if (m.onceDay === onceDay) {
    for (const k of m.onceKeys || []) onceKeys.add(k);
  }
}

/** 从 storage.slot 读元数据并归一化（不缓存，调用方决定） */
async function readMetaFromDisk() {
  const raw = await storage.slot.get(BEHAVIOR_META_KEY);
  return normalizeBehaviorMeta(raw);
}

/** 确保 meta 已从磁盘加载（首次推送前兜底；失败标记降级） */
async function ensureMeta() {
  if (meta) return meta;
  meta = await readMetaFromDisk();
  adoptMetaOnce(meta);
  return meta;
}

/** 落盘一个块：先写不可变分块，再写元数据索引（崩溃时留孤儿块会被同 seq 覆盖），最后清回收掉的旧块 */
async function persistBlock(block) {
  if (persistMode === 'unavailable') return;
  if (!getNamespace()) {
    droppedBlocks++;
    droppedEvents += block.count || 0;
    return;
  }
  try {
    const m = await ensureMeta();
    const seq = (Number(m.seq) || 0) + 1;
    await storage.slot.set(behaviorChunkKey(seq), block.ndjson);
    const next = normalizeBehaviorMeta(m);
    next.seq = seq;
    next.chunks.push({
      seq,
      firstTs: block.firstTs,
      lastTs: block.lastTs,
      day: block.day,
      bytes: block.bytes,
      count: block.count,
    });
    mergeOnceState(next, onceDay, onceKeys);
    const pruned = pruneBehaviorMeta(next, Date.now());
    await storage.slot.set(BEHAVIOR_META_KEY, pruned.meta);
    meta = pruned.meta;
    persistMode = 'ready';
    for (const droppedSeq of pruned.droppedSeqs) {
      storage.slot.remove(behaviorChunkKey(droppedSeq)).catch(() => {});
    }
  } catch (e) {
    markUnavailable();
  }
}

/** 驱动待落盘块顺序落盘（单飞；清空排队期间暂停，待清空完成后继续） */
function drain() {
  if (draining || clearPending || persistMode === 'unavailable' || !pendingBlocks.length) return;
  draining = true;
  enqueuePersist(async () => {
    while (!clearPending && persistMode !== 'unavailable' && pendingBlocks.length) {
      const block = pendingBlocks.shift();
      await persistBlock(block);
    }
    if (persistMode === 'unavailable') dropPendingBlocks();
  }).then(() => {
    draining = false;
    if (!clearPending && persistMode !== 'unavailable' && pendingBlocks.length) drain();
  });
}

/** 清空磁盘上该 UID 的全部分块与元数据 */
async function clearPersisted() {
  if (!getNamespace()) return;
  let m = meta;
  if (!m) {
    try {
      m = await readMetaFromDisk();
    } catch (e) {
      m = null;
    }
  }
  if (m && Array.isArray(m.chunks) && m.chunks.length) {
    await Promise.all(
      m.chunks.map((c) => storage.slot.remove(behaviorChunkKey(c.seq)).catch(() => {})),
    );
  }
  await storage.slot.remove(BEHAVIOR_META_KEY).catch(() => {});
}

/** 当前事件是否被当日 once 态去重；首次出现则登记 */
function acceptOnce(event) {
  if (!event || !event.onceKey) return true;
  const day = localDay(event.ts);
  if (day !== onceDay) {
    onceDay = day;
    onceKeys = new Set();
  }
  if (onceKeys.has(event.onceKey)) return false;
  onceKeys.add(event.onceKey);
  return true;
}

/** 合并磁盘恢复事件与内存已发事件（按 ts 稳定排序，截最近 300 条） */
function mergeRecent(loaded, current) {
  if (!loaded.length) return current.slice(-BEHAVIOR_MAX_ROWS);
  const all = loaded.concat(current).map((ev, i) => ({ ev, i }));
  all.sort((a, b) => a.ev.ts - b.ev.ts || a.i - b.i);
  return all.slice(-BEHAVIOR_MAX_ROWS).map((x) => x.ev);
}

/* ── 对外 API ───────────────────────────────────────────────────────── */

/**
 * 记录一条行为日志事件。
 * @param {string} feature 功能 id（或系统域标识）
 * @param {object} input {text, tone?:'ok'|'fail'|'notice', label?, key?, onceKey?, once?, ts?}
 * @returns {object|null} 归一化后事件；无效或当日 once 重复返回 null
 */
export function emitBehavior(feature, input) {
  let raw = input;
  let feat = feature;
  if (feature && typeof feature === 'object') {
    raw = feature;
    feat = raw.feature;
  }
  const ev = normalizeBehaviorEvent(
    Object.assign({}, raw || {}, { feature: (raw && raw.feature) || feat }),
  );
  if (!ev) return null;
  if (!acceptOnce(ev)) return null;

  recent.push(ev);
  if (recent.length > BEHAVIOR_MAX_ROWS) recent.splice(0, recent.length - BEHAVIOR_MAX_ROWS);

  let lineBytes;
  try {
    lineBytes = utf8Bytes(JSON.stringify(ev)) + 1;
  } catch (e) {
    lineBytes = 0;
  }
  if (!active.events.length) active.firstTs = ev.ts;
  active.lastTs = ev.ts;
  active.bytes += lineBytes;
  active.events.push(ev);

  if (active.events.length >= BEHAVIOR_BLOCK_EVENTS || active.bytes >= BEHAVIOR_BLOCK_BYTES) {
    sealActive();
    drain();
  } else {
    scheduleFlushTimer();
  }

  notify({ type: 'emit', event: ev });
  return ev;
}

/**
 * 创建一个绑定功能 id 的行为日志器。
 * @param {string} feature 功能 id（如 'autoHunt'）
 * @param {{label?:string}} [opts] 可选的展示标签（无 registry 映射的域使用）
 * @returns {{ok:Function,fail:Function,notice:Function,once:Function,emit:Function}}
 */
export function createBehaviorLog(feature, opts) {
  const feat = String(feature || 'system');
  const baseLabel = opts && opts.label ? String(opts.label) : '';
  const make = (input) => {
    const o = Object.assign({}, input || {});
    o.feature = o.feature || feat;
    if (!o.label && baseLabel) o.label = baseLabel;
    return emitBehavior(o.feature, o);
  };
  return {
    ok(text, metaOpts) {
      return make(Object.assign({}, metaOpts || {}, { tone: 'ok', text }));
    },
    fail(text, metaOpts) {
      return make(Object.assign({}, metaOpts || {}, { tone: 'fail', text }));
    },
    notice(text, metaOpts) {
      return make(Object.assign({}, metaOpts || {}, { tone: 'notice', text }));
    },
    once(text, metaOpts) {
      const m = Object.assign({}, metaOpts || {});
      return make({
        tone: BEHAVIOR_TONES.includes(m.tone) ? m.tone : 'notice',
        text,
        key: m.key,
        onceKey: m.onceKey || m.key || text,
        once: true,
        label: m.label,
        ts: m.ts,
      });
    },
    emit(input) {
      return make(input);
    },
  };
}

/**
 * 订阅行为日志（同步极薄回调；浮窗据此按帧渲染）。
 * @param {function({type:string,event?:object,reason?:string}):void} fn 回调
 * @returns {function():void} 退订函数
 */
export function subscribeBehaviorLog(fn) {
  if (typeof fn !== 'function') return () => {};
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

/**
 * 最近行为日志快照（副本，最多 300 条，按时间升序）。
 * @returns {Array<object>}
 */
export function getBehaviorLogEntries() {
  return recent.slice();
}

/**
 * 从本机存储恢复最近 300 条与当日 once 状态（幂等；需 UID 命名空间就绪）。
 * @returns {Promise<void>}
 */
export function hydrateBehaviorLog() {
  if (hydrated) return Promise.resolve();
  if (hydratePromise) return hydratePromise;
  hydratePromise = enqueuePersist(async () => {
    if (!getNamespace()) return;
    try {
      const raw = await storage.slot.get(BEHAVIOR_META_KEY);
      const m = normalizeBehaviorMeta(raw);
      adoptMetaOnce(m);
      const pruned = pruneBehaviorMeta(m, Date.now());
      const loadedMeta = pruned.meta;
      meta = loadedMeta;
      if (pruned.droppedSeqs.length) {
        await Promise.all(
          pruned.droppedSeqs.map((seq) =>
            storage.slot.remove(behaviorChunkKey(seq)).catch(() => {}),
          ),
        );
        await storage.slot.set(BEHAVIOR_META_KEY, loadedMeta).catch(() => {});
      }
      const picked = pickRecentChunks(loadedMeta.chunks, BEHAVIOR_MAX_ROWS);
      let loaded = [];
      if (picked.length) {
        const texts = await Promise.all(
          picked.map((c) => storage.slot.get(behaviorChunkKey(c.seq)).catch(() => undefined)),
        );
        for (const text of texts) {
          if (typeof text !== 'string' || !text) continue;
          loaded = loaded.concat(parseBehaviorNdjson(text));
        }
        loaded = loaded.slice(-BEHAVIOR_MAX_ROWS);
      }
      if (loaded.length) {
        recent = mergeRecent(loaded, recent);
        hydrated = true;
        persistMode = 'ready';
        notify({ type: 'reset', reason: 'hydrate' });
      } else {
        hydrated = true;
        if (persistMode === 'unknown') persistMode = 'ready';
      }
    } catch (e) {
      // 旧壳/上下文失效/存储拒绝：降级为纯内存模式，不影响游戏与界面展示
      markUnavailable();
      hydrated = true;
    }
  }).finally(() => {
    hydratePromise = null;
  });
  return hydratePromise;
}

/**
 * 立即封块并落盘（定时器外的显式刷新；页面隐藏/测试用）。返回串行队列尾 promise。
 * @returns {Promise<void>}
 */
export function flushBehaviorLog() {
  sealActive();
  drain();
  return opChain;
}

/**
 * 清空行为日志：内存、once 状态与已落盘分块一并清除，并通知浮窗刷新。
 * @returns {Promise<void>} 持久化清除完成 promise（内存已同步清空）
 */
export function clearBehaviorLog() {
  clearFlushTimer();
  active = freshActive();
  pendingBlocks = [];
  recent = [];
  onceDay = localDay(Date.now());
  onceKeys = new Set();
  hydrated = true;
  clearPending = true;
  notify({ type: 'reset', reason: 'clear' });
  return enqueuePersist(async () => {
    try {
      await clearPersisted();
    } catch (e) {
      /* 清空失败不阻断本地已清空态 */
    } finally {
      meta = emptyBehaviorMeta();
      clearPending = false;
      if (pendingBlocks.length && persistMode !== 'unavailable') drain();
    }
  });
}

/**
 * 安装页面生命周期钩子（pagehide/visibilitychange 尽力刷盘；PLAYER_READY 后补恢复）。
 */
export function startBehaviorLogPersistence() {
  if (lifecycleInstalled) return;
  lifecycleInstalled = true;
  try {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', () => {
        void flushBehaviorLog();
      });
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void flushBehaviorLog();
      });
    }
  } catch (e) {
    /* 非浏览器/测试环境无生命周期事件 */
  }
  bus.on(EVT.PLAYER_READY, () => {
    if (!hydrated) {
      hydratePromise = null;
      void hydrateBehaviorLog();
    }
  });
}

/**
 * 调试/面板状态读数（单测经动态 import 命名空间读取）。
 * @public
 * @returns {{mode:string,hydrated:boolean,pendingBlocks:number,droppedBlocks:number,droppedEvents:number,recentCount:number}}
 */
export function getBehaviorLogStatus() {
  return {
    mode: persistMode,
    hydrated,
    pendingBlocks: pendingBlocks.length,
    droppedBlocks,
    droppedEvents,
    recentCount: recent.length,
  };
}
