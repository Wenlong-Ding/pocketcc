// 行为日志纯函数模型：事件归一化、NDJSON 编解码、按字节/块数/TTL 回收与 once 状态合并。
// 主世界（core/behavior-log.js）与测试共用；不依赖 DOM / chrome / storage。

/** @type {ReadonlyArray<string>} 合法语气；未知值回落 notice */
export const BEHAVIOR_TONES = Object.freeze(['ok', 'fail', 'notice']);
/** @type {number} 内存与恢复的最近事件上限 */
export const BEHAVIOR_MAX_ROWS = 300;
/** @type {number} 单条文本最大长度 */
export const BEHAVIOR_MAX_TEXT = 300;
/** @type {number} feature / label / key 最大长度 */
export const BEHAVIOR_MAX_META = 120;
/** @type {number} 定时封块间隔（ms） */
export const BEHAVIOR_FLUSH_MS = 500;
/** @type {number} 单块事件数阈值 */
export const BEHAVIOR_BLOCK_EVENTS = 64;
/** @type {number} 单块字节阈值 */
export const BEHAVIOR_BLOCK_BYTES = 24 * 1024;
/** @type {number} 待落盘块背压上限（超出丢最旧块） */
export const BEHAVIOR_MAX_PENDING = 4;
/** @type {number} 本机存储总字节上限 */
export const BEHAVIOR_STORE_MAX_BYTES = 1024 * 1024;
/** @type {number} 本机存储块数上限 */
export const BEHAVIOR_STORE_MAX_CHUNKS = 256;
/** @type {number} 本机存储 TTL（ms） */
export const BEHAVIOR_STORE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** @type {string} 存储元数据逻辑键（仍在 UID 命名空间内） */
export const BEHAVIOR_META_KEY = 'pocketcc.behaviorLog.meta';
/** @type {string} 存储分块逻辑键前缀 */
export const BEHAVIOR_CHUNK_PREFIX = 'pocketcc.behaviorLog.c.';
/** @type {number} 元数据结构版本 */
export const BEHAVIOR_META_VERSION = 1;

/**
 * 本地日期 `YYYY-MM-DD`（once 当日去重与 TTL 口径）。
 * @param {number} ts 毫秒时间戳
 * @returns {string}
 */
export function localDay(ts) {
  const d = new Date(Number.isFinite(ts) ? ts : Date.now());
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * 压缩空白并截断字符串。
 * @param {*} v 原始值
 * @param {number} max 最大长度
 * @returns {string}
 */
function cleanText(v, max) {
  if (v == null) return '';
  let s = String(v)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  return s;
}

/**
 * 清理标识符类字段（不含空格压缩以外的业务处理）。
 * @param {*} v 原始值
 * @param {number} [max] 最大长度
 * @returns {string}
 */
function cleanId(v, max = BEHAVIOR_MAX_META) {
  if (v == null) return '';
  let s = String(v)
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  return s;
}

/**
 * 归一化单条行为日志事件；文本为空返回 null。
 * @param {object|null|undefined} input 原始事件
 * @param {number} [nowFallback] 缺省时间戳
 * @returns {{ts:number,feature:string,label?:string,tone:string,text:string,key:string,once?:boolean,onceKey?:string}|null}
 */
export function normalizeBehaviorEvent(input, nowFallback) {
  if (!input || typeof input !== 'object') return null;
  const text = cleanText(input.text != null ? input.text : input.msg, BEHAVIOR_MAX_TEXT);
  if (!text) return null;
  const feature = cleanId(input.feature, 64) || 'system';
  const label = cleanId(input.label, 40);
  const tone = BEHAVIOR_TONES.includes(input.tone) ? input.tone : 'notice';
  const tsNum = Number(input.ts);
  const ts = Number.isFinite(tsNum) && tsNum > 0 ? Math.floor(tsNum) : nowFallback || Date.now();
  const onceKey = cleanId(input.onceKey);
  const explicitKey = cleanId(input.key);
  const once = !!(input.once || onceKey);
  const key = explicitKey || (onceKey ? `once:${onceKey}` : '') || `${feature}|${tone}|${text}`;
  const out = { ts, feature, tone, text, key };
  if (label) out.label = label;
  if (once) {
    out.once = true;
    out.onceKey = onceKey || key;
  }
  return out;
}

/**
 * UTF-8 字节长度（无 TextEncoder 时保守按 3 字节/字符估算）。
 * @param {string} s 文本
 * @returns {number}
 */
export function utf8Bytes(s) {
  if (!s) return 0;
  try {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(s).length;
  } catch (e) {
    /* 回落估算 */
  }
  return s.length * 3;
}

/**
 * 事件数组序列化为 NDJSON（单行一个 JSON，末尾无换行）。
 * @param {Array<object>} events 归一化事件
 * @returns {string}
 */
export function behaviorNdjson(events) {
  const lines = [];
  for (const ev of events || []) {
    try {
      lines.push(JSON.stringify(ev));
    } catch (e) {
      /* 单条不可序列化则跳过 */
    }
  }
  return lines.join('\n');
}

/**
 * NDJSON 反序列化并归一化（损坏行忽略）。
 * @param {string} ndjson NDJSON 文本
 * @returns {Array<object>}
 */
export function parseBehaviorNdjson(ndjson) {
  if (typeof ndjson !== 'string' || !ndjson) return [];
  const out = [];
  for (const line of ndjson.split('\n')) {
    if (!line) continue;
    try {
      const ev = normalizeBehaviorEvent(JSON.parse(line));
      if (ev) out.push(ev);
    } catch (e) {
      /* 损坏行忽略 */
    }
  }
  return out;
}

/**
 * 空元数据。
 * @returns {{v:number,seq:number,onceDay:string,onceKeys:string[],chunks:Array<object>}}
 */
export function emptyBehaviorMeta() {
  return {
    v: BEHAVIOR_META_VERSION,
    seq: 0,
    onceDay: '',
    onceKeys: [],
    chunks: [],
  };
}

/**
 * 元数据归一化：校验块元信息与 once 状态，损坏项丢弃。
 * @param {*} raw 读盘元数据
 * @returns {{v:number,seq:number,onceDay:string,onceKeys:string[],chunks:Array<object>}}
 */
export function normalizeBehaviorMeta(raw) {
  const out = emptyBehaviorMeta();
  if (!raw || typeof raw !== 'object') return out;
  const seq = Number(raw.seq);
  if (Number.isFinite(seq) && seq >= 0) out.seq = Math.floor(seq);
  const onceDay =
    typeof raw.onceDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.onceDay) ? raw.onceDay : '';
  out.onceDay = onceDay;
  if (Array.isArray(raw.onceKeys)) {
    const seen = new Set();
    for (const k of raw.onceKeys) {
      const s = cleanId(k);
      if (s && !seen.has(s) && out.onceKeys.length < 2048) {
        seen.add(s);
        out.onceKeys.push(s);
      }
    }
  }
  const seenSeq = new Set();
  if (Array.isArray(raw.chunks)) {
    const chunks = [];
    for (const c of raw.chunks) {
      if (!c || typeof c !== 'object') continue;
      const cs = Number(c.seq);
      const firstTs = Number(c.firstTs);
      const lastTs = Number(c.lastTs);
      const bytes = Number(c.bytes);
      const count = Number(c.count);
      if (!Number.isFinite(cs) || cs < 0 || seenSeq.has(cs)) continue;
      if (!Number.isFinite(firstTs) || firstTs <= 0) continue;
      if (!Number.isFinite(lastTs) || lastTs < firstTs) continue;
      if (!Number.isFinite(bytes) || bytes < 0) continue;
      if (!Number.isFinite(count) || count < 0) continue;
      seenSeq.add(cs);
      chunks.push({
        seq: Math.floor(cs),
        firstTs: Math.floor(firstTs),
        lastTs: Math.floor(lastTs),
        day: typeof c.day === 'string' ? cleanId(c.day, 16) : localDay(firstTs),
        bytes: Math.floor(bytes),
        count: Math.floor(count),
      });
      if (chunks.length > 2048) break;
    }
    chunks.sort((a, b) => a.seq - b.seq);
    out.chunks = chunks;
    if (out.seq < (chunks.length ? chunks[chunks.length - 1].seq : 0)) {
      out.seq = chunks.length ? chunks[chunks.length - 1].seq : out.seq;
    }
  }
  return out;
}

/**
 * 合并 once 状态：较新的日期整体替换，同日期并集，较旧日期忽略。
 * @param {{onceDay:string,onceKeys:string[]}} meta 元数据（就地修改）
 * @param {string} day 当前日期
 * @param {Iterable<string>} keys 当前 once keys
 * @returns {{onceDay:string,onceKeys:string[]}}
 */
export function mergeOnceState(meta, day, keys) {
  const nextDay = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
  if (!nextDay) return meta;
  if (nextDay < (meta.onceDay || '')) return meta;
  if (nextDay > (meta.onceDay || '')) {
    meta.onceDay = nextDay;
    meta.onceKeys = [];
  }
  const set = new Set(meta.onceKeys || []);
  for (const k of keys || []) {
    const s = cleanId(k);
    if (s) set.add(s);
  }
  meta.onceKeys = [...set].slice(0, 2048);
  return meta;
}

/**
 * 有界回收：先剔除 TTL 过期块（按 lastTs），再按总字节/块数上限从最旧块开始淘汰。
 * @param {object} rawMeta 归一化元数据
 * @param {number} now 当前时间戳
 * @param {{maxBytes?:number,maxChunks?:number,ttlMs?:number}} [limits] 覆盖上限（测试用）
 * @returns {{meta:object,droppedSeqs:number[]}}
 */
export function pruneBehaviorMeta(rawMeta, now, limits) {
  const meta = normalizeBehaviorMeta(rawMeta);
  const maxBytes = Number.isFinite(limits && limits.maxBytes)
    ? limits.maxBytes
    : BEHAVIOR_STORE_MAX_BYTES;
  const maxChunks = Number.isFinite(limits && limits.maxChunks)
    ? limits.maxChunks
    : BEHAVIOR_STORE_MAX_CHUNKS;
  const ttlMs = Number.isFinite(limits && limits.ttlMs) ? limits.ttlMs : BEHAVIOR_STORE_TTL_MS;
  const cutoff = (Number.isFinite(now) ? now : Date.now()) - ttlMs;
  const droppedSeqs = [];
  let chunks = meta.chunks.filter((c) => {
    if (c.lastTs < cutoff) {
      droppedSeqs.push(c.seq);
      return false;
    }
    return true;
  });
  let total = chunks.reduce((sum, c) => sum + c.bytes, 0);
  while (chunks.length > (maxChunks > 0 ? maxChunks : 0) || total > maxBytes) {
    if (!chunks.length) break;
    if (maxChunks <= 0 && chunks.length === 0) break;
    const oldest = chunks.shift();
    total -= oldest.bytes;
    droppedSeqs.push(oldest.seq);
  }
  if (maxChunks <= 0) {
    for (const c of chunks) droppedSeqs.push(c.seq);
    chunks = [];
  }
  meta.chunks = chunks;
  return { meta, droppedSeqs };
}

/**
 * 存储分块逻辑键。
 * @param {number} seq 块序号
 * @returns {string}
 */
export function behaviorChunkKey(seq) {
  return `${BEHAVIOR_CHUNK_PREFIX}${seq}`;
}

/**
 * 从块列表里挑出恢复最近 N 条所需的最少尾部块（从新到旧累计 count）。
 * @param {Array<{seq:number,count:number}>} chunks 元数据块列表（升序）
 * @param {number} [maxRows] 需要的条数
 * @returns {Array<object>}
 */
export function pickRecentChunks(chunks, maxRows = BEHAVIOR_MAX_ROWS) {
  const picked = [];
  let total = 0;
  for (let i = (chunks || []).length - 1; i >= 0; i--) {
    const c = chunks[i];
    picked.push(c);
    total += Number(c.count) || 0;
    if (total >= maxRows) break;
  }
  picked.reverse();
  return picked;
}
