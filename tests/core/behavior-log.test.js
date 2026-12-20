// 行为日志子系统回归：纯模型（归一化/NDJSON/回收/once 合并）、运行时（emit/订阅/300 上限/once 去重）、
// 分块持久化与刷新恢复（先块后 meta、只读尾部块、TTL 回收）、清空、背压与存储不可用降级、生命周期刷盘。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  innerWidth: 1280,
  innerHeight: 900,
  matchMedia: () => ({ matches: false }),
  postMessage() {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const { storage, setNamespace } = await import('../../extension/src/core/storage.js');
const { bus, EVT } = await import('../../extension/src/core/bus.js');
const {
  BEHAVIOR_TONES,
  BEHAVIOR_MAX_ROWS,
  BEHAVIOR_MAX_TEXT,
  BEHAVIOR_MAX_META,
  BEHAVIOR_FLUSH_MS,
  BEHAVIOR_BLOCK_EVENTS,
  BEHAVIOR_BLOCK_BYTES,
  BEHAVIOR_MAX_PENDING,
  BEHAVIOR_STORE_MAX_BYTES,
  BEHAVIOR_STORE_MAX_CHUNKS,
  BEHAVIOR_STORE_TTL_MS,
  BEHAVIOR_META_KEY,
  BEHAVIOR_CHUNK_PREFIX,
  BEHAVIOR_META_VERSION,
  localDay,
  normalizeBehaviorEvent,
  utf8Bytes,
  behaviorNdjson,
  parseBehaviorNdjson,
  emptyBehaviorMeta,
  normalizeBehaviorMeta,
  mergeOnceState,
  pruneBehaviorMeta,
  behaviorChunkKey,
  pickRecentChunks,
} = await import('../../extension/src/core/behavior-log-model.js');

let importSeq = 0;
/** 每次拿到全新模块实例（隔离 recent/meta/队列等模块状态） */
function freshBehaviorLog() {
  return import(
    new URL(`../../extension/src/core/behavior-log.js?case=${++importSeq}`, import.meta.url).href
  );
}

/** 本地当日基准时间戳（避开跨日边界导致 onceDay 抖动） */
function dayBase() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() + 1000;
}

/** 用内存 Map 顶替 storage.slot，记录读写调用顺序 */
function useMemoryStore() {
  const map = new Map();
  const calls = { get: [], set: [], remove: [] };
  const get = async (name) => {
    calls.get.push(name);
    return map.get(name);
  };
  const set = async (name, value) => {
    calls.set.push(name);
    map.set(name, value);
  };
  const remove = async (name) => {
    calls.remove.push(name);
    map.delete(name);
  };
  storage.slot.get = get;
  storage.slot.set = set;
  storage.slot.remove = remove;
  return { map, calls, get, set, remove };
}

test('行为日志模型：常量、归一化、NDJSON 往返与损坏行容忍', () => {
  assert.deepEqual(BEHAVIOR_TONES, ['ok', 'fail', 'notice']);
  assert.equal(BEHAVIOR_MAX_ROWS, 300);
  assert.equal(BEHAVIOR_MAX_TEXT, 300);
  assert.equal(BEHAVIOR_MAX_META, 120);
  assert.equal(BEHAVIOR_FLUSH_MS, 500);
  assert.equal(BEHAVIOR_BLOCK_EVENTS, 64);
  assert.equal(BEHAVIOR_BLOCK_BYTES, 24 * 1024);
  assert.equal(BEHAVIOR_MAX_PENDING, 4);
  assert.equal(BEHAVIOR_STORE_MAX_BYTES, 1024 * 1024);
  assert.equal(BEHAVIOR_STORE_MAX_CHUNKS, 256);
  assert.equal(BEHAVIOR_STORE_TTL_MS, 7 * 24 * 60 * 60 * 1000);
  assert.equal(BEHAVIOR_META_KEY, 'pocketcc.behaviorLog.meta');
  assert.equal(BEHAVIOR_CHUNK_PREFIX, 'pocketcc.behaviorLog.c.');
  assert.equal(BEHAVIOR_META_VERSION, 1);

  const local = new Date(2026, 11, 20, 9, 5, 4).getTime();
  assert.equal(localDay(local), '2026-12-20');
  assert.match(localDay(NaN), /^\d{4}-\d{2}-\d{2}$/);

  assert.equal(normalizeBehaviorEvent(null), null);
  assert.equal(normalizeBehaviorEvent({}), null);
  assert.equal(normalizeBehaviorEvent({ text: '   ' }), null);
  assert.equal(normalizeBehaviorEvent({ text: '\n\t' }), null);

  const ev = normalizeBehaviorEvent({
    text: '  hello\n\tworld  ',
    feature: ' feat\nX ',
    label: ' 标签\n ',
    tone: 'bogus',
    ts: '123.9',
  });
  assert.deepEqual(ev, {
    ts: 123,
    feature: 'feat X',
    label: '标签',
    tone: 'notice',
    text: 'hello world',
    key: 'feat X|notice|hello world',
  });

  const long = normalizeBehaviorEvent({ text: 'a'.repeat(350), feature: 'f', tone: 'ok' });
  assert.equal(long.text.length, BEHAVIOR_MAX_TEXT);
  assert.ok(long.text.endsWith('…'));
  assert.ok(long.text.startsWith('a'.repeat(BEHAVIOR_MAX_TEXT - 1)));

  const once = normalizeBehaviorEvent({ text: '完成', onceKey: '  k1\n ', feature: 'f' });
  assert.equal(once.once, true);
  assert.equal(once.onceKey, 'k1');
  assert.equal(once.key, 'once:k1');

  const explicitKey = normalizeBehaviorEvent({
    text: '完成',
    key: 'my.key',
    once: true,
    feature: 'f',
  });
  assert.equal(explicitKey.key, 'my.key');
  assert.equal(explicitKey.once, true);
  assert.equal(explicitKey.onceKey, 'my.key');

  const onceWithKey = normalizeBehaviorEvent({
    text: '完成',
    key: 'explicit.key',
    onceKey: 'once.value',
  });
  assert.equal(onceWithKey.key, 'explicit.key');
  assert.equal(onceWithKey.onceKey, 'once.value');

  const msgFallback = normalizeBehaviorEvent({ msg: '来自 msg', feature: '', tone: 'ok' }, 4567);
  assert.equal(msgFallback.text, '来自 msg');
  assert.equal(msgFallback.feature, 'system');
  assert.equal(msgFallback.tone, 'ok');
  assert.equal(msgFallback.ts, 4567);
  assert.equal(msgFallback.key, 'system|ok|来自 msg');
  assert.equal(normalizeBehaviorEvent({ text: 't', ts: 0 }, 4567).ts, 4567);

  const truncated = normalizeBehaviorEvent({
    text: 'x',
    feature: 'f'.repeat(100),
    label: 'l'.repeat(80),
    key: 'k'.repeat(200),
    onceKey: 'o'.repeat(200),
  });
  assert.equal(truncated.feature.length, 64);
  assert.equal(truncated.label.length, 40);
  assert.equal(truncated.key.length, 120);
  assert.equal(truncated.onceKey.length, 120);

  const nd = behaviorNdjson([ev, once]);
  assert.equal(nd.split('\n').length, 2);
  assert.deepEqual(parseBehaviorNdjson(nd), [ev, once]);
  assert.deepEqual(
    parseBehaviorNdjson(`${JSON.stringify(ev)}\nnot-json\n{}\n\n${JSON.stringify(once)}`),
    [ev, once],
  );
  assert.equal(behaviorNdjson([]), '');
  assert.deepEqual(parseBehaviorNdjson(''), []);
  assert.deepEqual(parseBehaviorNdjson(null), []);
  assert.equal(utf8Bytes('行为abc'), Buffer.byteLength('行为abc', 'utf8'));
  assert.equal(utf8Bytes(''), 0);
});

test('行为日志模型：meta 归一化、once 合并、TTL/字节/块数回收与尾部块挑选', () => {
  assert.deepEqual(emptyBehaviorMeta(), {
    v: BEHAVIOR_META_VERSION,
    seq: 0,
    onceDay: '',
    onceKeys: [],
    chunks: [],
  });
  assert.deepEqual(normalizeBehaviorMeta(null), emptyBehaviorMeta());
  const filled = normalizeBehaviorMeta({
    v: 9,
    seq: -5,
    onceDay: '2026/12/20',
    onceKeys: ['k1', 'k1', '', '  k2 '],
    chunks: [],
  });
  assert.equal(filled.seq, 0);
  assert.equal(filled.onceDay, '');
  assert.deepEqual(filled.onceKeys, ['k1', 'k2']);
  const manyKeys = normalizeBehaviorMeta({
    onceKeys: Array.from({ length: 2050 }, (_, i) => `key.${i}`),
  });
  assert.equal(manyKeys.onceKeys.length, 2048);

  const first = new Date(2026, 11, 20, 10, 0, 0).getTime();
  const normalized = normalizeBehaviorMeta({
    seq: 1,
    onceDay: '2026-12-20',
    chunks: [
      { seq: 2, firstTs: first + 20, lastTs: first + 30, bytes: 10, count: 1 },
      { seq: 2, firstTs: first + 20, lastTs: first + 30, bytes: 10, count: 1 },
      { seq: 1, firstTs: first, lastTs: first + 10, bytes: 20, count: 2 },
      { seq: 3, firstTs: 0, lastTs: first, bytes: 1, count: 1 },
      { seq: 4, firstTs: first + 5, lastTs: first, bytes: 1, count: 1 },
      { seq: 5, firstTs: first, lastTs: first + 1, bytes: -1, count: 1 },
      { seq: 6, firstTs: first, lastTs: first + 1, bytes: 1, count: -1 },
      null,
    ],
  });
  assert.equal(normalized.onceDay, '2026-12-20');
  assert.equal(normalized.seq, 2);
  assert.deepEqual(
    normalized.chunks.map((c) => c.seq),
    [1, 2],
  );
  assert.equal(normalized.chunks[0].day, localDay(first));
  const higherSeq = normalizeBehaviorMeta({
    seq: 10,
    chunks: [{ seq: 2, firstTs: first, lastTs: first + 1, bytes: 1, count: 1 }],
  });
  assert.equal(higherSeq.seq, 10);

  const merged = emptyBehaviorMeta();
  mergeOnceState(merged, '2026-12-20', ['a']);
  assert.deepEqual(merged, {
    v: 1,
    seq: 0,
    onceDay: '2026-12-20',
    onceKeys: ['a'],
    chunks: [],
  });
  mergeOnceState(merged, '2026-12-20', ['b', 'a']);
  assert.deepEqual(merged.onceKeys, ['a', 'b']);
  mergeOnceState(merged, '2026-12-19', ['old']);
  assert.equal(merged.onceDay, '2026-12-20');
  assert.deepEqual(merged.onceKeys, ['a', 'b']);
  mergeOnceState(merged, '2026-12-21', ['c']);
  assert.equal(merged.onceDay, '2026-12-21');
  assert.deepEqual(merged.onceKeys, ['c']);
  mergeOnceState(merged, 'bad-day', ['x']);
  assert.equal(merged.onceDay, '2026-12-21');
  assert.deepEqual(merged.onceKeys, ['c']);

  const now = 10 * BEHAVIOR_STORE_TTL_MS;
  const mkChunk = (seq, lastTs, bytes, count = 1) => ({
    seq,
    firstTs: lastTs - 10,
    lastTs,
    bytes,
    count,
  });
  const raw = {
    seq: 3,
    chunks: [
      mkChunk(1, now - BEHAVIOR_STORE_TTL_MS - 1, 100),
      mkChunk(2, now - BEHAVIOR_STORE_TTL_MS, 100),
      mkChunk(3, now - 1000, 600, 10),
    ],
  };
  const byTtl = pruneBehaviorMeta(raw, now);
  assert.deepEqual(byTtl.droppedSeqs, [1]);
  assert.deepEqual(
    byTtl.meta.chunks.map((c) => c.seq),
    [2, 3],
  );
  const byBytes = pruneBehaviorMeta(raw, now, { maxBytes: 699, maxChunks: 10 });
  assert.deepEqual(byBytes.droppedSeqs, [1, 2]);
  assert.deepEqual(
    byBytes.meta.chunks.map((c) => c.seq),
    [3],
  );
  const byChunks = pruneBehaviorMeta(raw, now, { maxBytes: 10000, maxChunks: 1 });
  assert.deepEqual(byChunks.droppedSeqs, [1, 2]);
  assert.deepEqual(
    byChunks.meta.chunks.map((c) => c.seq),
    [3],
  );
  const zero = pruneBehaviorMeta(raw, now, { maxBytes: 10000, maxChunks: 0 });
  assert.deepEqual(zero.droppedSeqs, [1, 2, 3]);
  assert.deepEqual(zero.meta.chunks, []);

  const chunks = [
    { seq: 1, count: 50 },
    { seq: 2, count: 50 },
    { seq: 3, count: 50 },
  ];
  assert.deepEqual(
    pickRecentChunks(chunks, 80).map((c) => c.seq),
    [2, 3],
  );
  assert.deepEqual(
    pickRecentChunks(chunks, 300).map((c) => c.seq),
    [1, 2, 3],
  );
  assert.deepEqual(pickRecentChunks([], 300), []);
  assert.equal(behaviorChunkKey(7), 'pocketcc.behaviorLog.c.7');
});

test('行为日志运行时：createBehaviorLog/订阅/once 当日去重/300 上限与快照副本', async () => {
  useMemoryStore();
  setNamespace('pocketcc.u9001.');
  const mod = await freshBehaviorLog();
  assert.deepEqual(mod.getBehaviorLogStatus(), {
    mode: 'unknown',
    hydrated: false,
    pendingBlocks: 0,
    droppedBlocks: 0,
    droppedEvents: 0,
    recentCount: 0,
  });

  const seen = [];
  const unsubBad = mod.subscribeBehaviorLog(() => {
    throw new Error('subscriber boom');
  });
  const unsub = mod.subscribeBehaviorLog((msg) => seen.push(msg));

  const log = mod.createBehaviorLog('sandboxDrill', { label: '沙盘演习' });
  const base = dayBase();
  const okEv = log.ok('完成一次挑战', { ts: base });
  assert.equal(okEv.tone, 'ok');
  assert.equal(okEv.feature, 'sandboxDrill');
  assert.equal(okEv.label, '沙盘演习');
  assert.equal(okEv.text, '完成一次挑战');
  assert.equal(okEv.key, 'sandboxDrill|ok|完成一次挑战');
  assert.equal(okEv.once, undefined);
  const failEv = log.fail('挑战失败', { ts: base + 1 });
  assert.equal(failEv.tone, 'fail');
  const noticeEv = log.notice('次数已用完', { ts: base + 2 });
  assert.equal(noticeEv.tone, 'notice');
  const overrideLabel = log.ok('带独立标签', { ts: base + 3, label: '独立' });
  assert.equal(overrideLabel.label, '独立');

  const once1 = log.once('今日已完成', { onceKey: 'done.1', ts: base + 4 });
  assert.ok(once1);
  assert.equal(once1.once, true);
  assert.equal(once1.tone, 'notice');
  assert.equal(once1.onceKey, 'done.1');
  assert.equal(once1.key, 'once:done.1');
  assert.equal(log.once('今日已完成', { onceKey: 'done.1', ts: base + 5 }), null);
  const onceDefaultKey = log.once('同一文案默认键', { ts: base + 6 });
  assert.equal(onceDefaultKey.onceKey, '同一文案默认键');
  assert.equal(onceDefaultKey.key, 'once:同一文案默认键');
  assert.equal(log.once('同一文案默认键', { ts: base + 7 }), null);

  const weird = mod.emitBehavior('other', { text: '未知语气', tone: 'bogus', ts: base + 8 });
  assert.equal(weird.tone, 'notice');
  assert.equal(weird.feature, 'other');
  assert.equal(weird.key, 'other|notice|未知语气');
  assert.equal(mod.emitBehavior('other', { text: '   ' }), null);
  const objForm = mod.emitBehavior({
    feature: 'chatWindow',
    text: '聊天设置已保存',
    tone: 'ok',
    label: '聊天',
    ts: base + 9,
  });
  assert.equal(objForm.feature, 'chatWindow');
  assert.equal(objForm.label, '聊天');

  assert.equal(seen.length, 8);
  assert.ok(seen.every((m) => m.type === 'emit'));
  const snapshot = mod.getBehaviorLogEntries();
  assert.equal(snapshot.length, 8);
  snapshot.push({ fake: true });
  assert.equal(mod.getBehaviorLogEntries().length, 8, '快照应为副本');

  for (let i = 0; i < 310; i++) {
    mod.emitBehavior('bulk', { text: `第${i}条`, tone: 'notice', ts: base + 100 + i });
  }
  const entries = mod.getBehaviorLogEntries();
  assert.equal(entries.length, BEHAVIOR_MAX_ROWS);
  assert.equal(entries[0].text, '第10条');
  assert.equal(entries.at(-1).text, '第309条');
  assert.equal(seen.length, 8 + 310);
  assert.equal(mod.getBehaviorLogStatus().recentCount, BEHAVIOR_MAX_ROWS);

  const count = seen.length;
  unsub();
  mod.emitBehavior('other', { text: '退订后不通知', ts: base + 500 });
  assert.equal(seen.length, count);
  unsubBad();
  await mod.flushBehaviorLog();
});

test('行为日志持久化：先写分块后写 meta，hydrate 恢复最近事件与当日 once 状态', async () => {
  const store = useMemoryStore();
  setNamespace('pocketcc.u9002.');
  const mod = await freshBehaviorLog();
  const base = dayBase();

  const log = mod.createBehaviorLog('demo', { label: '演示' });
  log.ok('第一条', { ts: base });
  log.once('每日完成', { onceKey: 'daily.done', ts: base + 1 });
  await mod.flushBehaviorLog();

  const meta1 = store.map.get(BEHAVIOR_META_KEY);
  assert.ok(meta1);
  assert.equal(meta1.v, BEHAVIOR_META_VERSION);
  assert.equal(meta1.seq, 1);
  assert.equal(meta1.chunks.length, 1);
  assert.equal(meta1.chunks[0].seq, 1);
  assert.equal(meta1.chunks[0].count, 2);
  assert.equal(meta1.chunks[0].firstTs, base);
  assert.equal(meta1.chunks[0].lastTs, base + 1);
  assert.equal(meta1.chunks[0].day, localDay(base + 1));
  assert.ok(meta1.chunks[0].bytes > 0);
  assert.equal(meta1.onceDay, localDay(base + 1));
  assert.deepEqual(meta1.onceKeys, ['daily.done']);
  const chunk1 = parseBehaviorNdjson(store.map.get(behaviorChunkKey(1)));
  assert.equal(chunk1.length, 2);
  assert.equal(chunk1[0].text, '第一条');
  assert.equal(chunk1[1].text, '每日完成');
  assert.equal(chunk1[1].once, true);

  for (let i = 0; i < 64; i++) {
    log.notice(`批量${i}`, { ts: base + 10 + i });
  }
  await mod.flushBehaviorLog();
  const meta2 = store.map.get(BEHAVIOR_META_KEY);
  assert.equal(meta2.seq, 2);
  assert.equal(meta2.chunks.length, 2);
  assert.equal(meta2.chunks[1].seq, 2);
  assert.equal(meta2.chunks[1].count, 64);
  assert.equal(parseBehaviorNdjson(store.map.get(behaviorChunkKey(2))).length, 64);
  assert.deepEqual(store.calls.set, [
    behaviorChunkKey(1),
    BEHAVIOR_META_KEY,
    behaviorChunkKey(2),
    BEHAVIOR_META_KEY,
  ]);
  assert.equal(store.calls.get[0], BEHAVIOR_META_KEY);

  const mod2 = await freshBehaviorLog();
  const resets = [];
  mod2.subscribeBehaviorLog((m) => {
    if (m.type === 'reset') resets.push(m.reason);
  });
  await mod2.hydrateBehaviorLog();
  assert.deepEqual(resets, ['hydrate']);
  const entries = mod2.getBehaviorLogEntries();
  assert.equal(entries.length, 66);
  assert.equal(entries[0].text, '第一条');
  assert.equal(entries[1].text, '每日完成');
  assert.equal(entries[2].text, '批量0');
  assert.equal(entries.at(-1).text, '批量63');

  const log2 = mod2.createBehaviorLog('demo');
  assert.equal(log2.once('每日完成', { onceKey: 'daily.done', ts: base + 2 }), null);
  assert.ok(log2.once('新事件', { onceKey: 'new.one', ts: base + 200 }));
  await mod2.hydrateBehaviorLog();
  assert.deepEqual(resets, ['hydrate'], 'hydrated 后重复 hydrate 不再重置');
  assert.equal(mod2.getBehaviorLogStatus().hydrated, true);
  assert.equal(mod2.getBehaviorLogStatus().mode, 'ready');
  await mod2.flushBehaviorLog();
});

test('行为日志恢复：只读恢复 300 条所需的尾部块，合并 hydrate 前内存事件并按 ts 排序', async () => {
  const store = useMemoryStore();
  setNamespace('pocketcc.u9003.');
  const base = dayBase();
  const chunksMeta = [];
  for (let ci = 1; ci <= 6; ci++) {
    const evs = [];
    for (let j = 0; j < 64; j++) {
      const idx = (ci - 1) * 64 + j;
      evs.push(
        normalizeBehaviorEvent({
          feature: 'seed',
          tone: 'notice',
          text: `seed-${idx}`,
          ts: base + idx,
        }),
      );
    }
    const ndjson = behaviorNdjson(evs);
    chunksMeta.push({
      seq: ci,
      firstTs: base + (ci - 1) * 64,
      lastTs: base + (ci - 1) * 64 + 63,
      day: localDay(base),
      bytes: utf8Bytes(ndjson) + 1,
      count: 64,
    });
    store.map.set(behaviorChunkKey(ci), ndjson);
  }
  store.map.set(BEHAVIOR_META_KEY, {
    v: BEHAVIOR_META_VERSION,
    seq: 6,
    onceDay: localDay(base),
    onceKeys: ['seeded.once'],
    chunks: chunksMeta,
  });

  const mod = await freshBehaviorLog();
  mod.emitBehavior('live', { text: 'live-before-hydrate', tone: 'ok', ts: base + 10000 });
  const resets = [];
  mod.subscribeBehaviorLog((m) => {
    if (m.type === 'reset') resets.push(m.reason);
  });
  await mod.hydrateBehaviorLog();
  assert.deepEqual(resets, ['hydrate']);
  assert.equal(store.calls.get[0], BEHAVIOR_META_KEY);
  assert.ok(!store.calls.get.includes(behaviorChunkKey(1)), '6 块只需读尾部 5 块，不应读取最旧块');
  assert.equal(store.calls.get.filter((k) => k.startsWith(BEHAVIOR_CHUNK_PREFIX)).length, 5);

  const entries = mod.getBehaviorLogEntries();
  assert.equal(entries.length, BEHAVIOR_MAX_ROWS);
  assert.equal(entries[0].text, 'seed-85');
  assert.equal(entries[1].text, 'seed-86');
  assert.equal(entries.at(-2).text, 'seed-383');
  assert.equal(entries.at(-1).text, 'live-before-hydrate');
  assert.equal(mod.createBehaviorLog('seed').once('重复', { onceKey: 'seeded.once' }), null);
  assert.equal(mod.getBehaviorLogStatus().hydrated, true);
  assert.equal(mod.getBehaviorLogStatus().mode, 'ready');
  await mod.flushBehaviorLog();
});

test('行为日志回收与清空：TTL 淘汰旧块并删盘，清空同步清内存并删全部分块与 meta', async () => {
  const store = useMemoryStore();
  setNamespace('pocketcc.u9004.');
  const base = dayBase();
  const now = Date.now();
  const expiredTs = now - BEHAVIOR_STORE_TTL_MS - 1000;
  const oldNd = behaviorNdjson([
    normalizeBehaviorEvent({ feature: 'old', text: '过期事件', ts: expiredTs }),
  ]);
  const freshNd = behaviorNdjson([
    normalizeBehaviorEvent({ feature: 'fresh', text: '有效事件', ts: base }),
  ]);
  store.map.set(behaviorChunkKey(1), oldNd);
  store.map.set(behaviorChunkKey(2), freshNd);
  store.map.set(BEHAVIOR_META_KEY, {
    v: BEHAVIOR_META_VERSION,
    seq: 2,
    onceDay: localDay(base),
    onceKeys: ['fresh.once'],
    chunks: [
      {
        seq: 1,
        firstTs: expiredTs,
        lastTs: expiredTs,
        day: localDay(expiredTs),
        bytes: utf8Bytes(oldNd) + 1,
        count: 1,
      },
      {
        seq: 2,
        firstTs: base,
        lastTs: base,
        day: localDay(base),
        bytes: utf8Bytes(freshNd) + 1,
        count: 1,
      },
    ],
  });

  const mod = await freshBehaviorLog();
  await mod.hydrateBehaviorLog();
  assert.equal(store.map.has(behaviorChunkKey(1)), false, 'TTL 过期块应删除');
  assert.ok(store.calls.remove.includes(behaviorChunkKey(1)));
  const loadedMeta = store.map.get(BEHAVIOR_META_KEY);
  assert.deepEqual(
    loadedMeta.chunks.map((c) => c.seq),
    [2],
  );
  assert.equal(loadedMeta.seq, 2);
  assert.deepEqual(
    mod.getBehaviorLogEntries().map((e) => e.text),
    ['有效事件'],
  );

  mod.createBehaviorLog('fresh').ok('清空前新增', { ts: base + 1 });
  await mod.flushBehaviorLog();
  const beforeClearMeta = store.map.get(BEHAVIOR_META_KEY);
  assert.deepEqual(
    beforeClearMeta.chunks.map((c) => c.seq),
    [2, 3],
  );
  assert.ok(store.map.has(behaviorChunkKey(3)));

  const resets = [];
  mod.subscribeBehaviorLog((m) => {
    if (m.type === 'reset') resets.push(m.reason);
  });
  const clearPromise = mod.clearBehaviorLog();
  assert.deepEqual(mod.getBehaviorLogEntries(), [], '内存应同步清空');
  await clearPromise;
  assert.equal(mod.getBehaviorLogEntries().length, 0);
  assert.equal(store.map.has(BEHAVIOR_META_KEY), false, 'meta 应删除');
  assert.equal(store.map.has(behaviorChunkKey(2)), false);
  assert.equal(store.map.has(behaviorChunkKey(3)), false);
  assert.ok(store.calls.remove.includes(behaviorChunkKey(2)));
  assert.ok(store.calls.remove.includes(behaviorChunkKey(3)));
  assert.ok(store.calls.remove.includes(BEHAVIOR_META_KEY));
  assert.deepEqual(resets, ['clear']);
  assert.equal(mod.getBehaviorLogStatus().recentCount, 0);
  assert.equal(mod.getBehaviorLogStatus().hydrated, true);

  const reborn = mod.createBehaviorLog('fresh').once('清空后可再次记录', {
    onceKey: 'fresh.once',
    ts: base + 2,
  });
  assert.ok(reborn, '清空后 once 当日状态应复位');
  await mod.flushBehaviorLog();
  const afterMeta = store.map.get(BEHAVIOR_META_KEY);
  assert.equal(afterMeta.seq, 1, '清空后分块序号从头开始');
  assert.deepEqual(
    afterMeta.chunks.map((c) => c.seq),
    [1],
  );
  assert.equal(parseBehaviorNdjson(store.map.get(behaviorChunkKey(1)))[0].text, '清空后可再次记录');
});

test('行为日志背压：落盘阻塞且排队清空期间超过 4 块丢最旧块并累计计数', async () => {
  const store = useMemoryStore();
  setNamespace('pocketcc.u9005.');
  const mod = await freshBehaviorLog();
  const base = dayBase();

  let releaseGate;
  let holdMetaRead = true;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  storage.slot.get = async (name) => {
    if (holdMetaRead && name === BEHAVIOR_META_KEY) await gate;
    return store.get(name);
  };

  const clearPromise = mod.clearBehaviorLog();
  for (let i = 0; i < 320; i++) {
    mod.emitBehavior('bp', { text: `bp-${i}`, tone: 'notice', ts: base + i });
  }
  const during = mod.getBehaviorLogStatus();
  assert.equal(during.pendingBlocks, BEHAVIOR_MAX_PENDING);
  assert.equal(during.droppedBlocks, 1);
  assert.equal(during.droppedEvents, 64);
  assert.equal(during.recentCount, BEHAVIOR_MAX_ROWS);
  assert.equal(store.map.size, 0, '清空尚未完成前不应落盘');

  holdMetaRead = false;
  releaseGate();
  await clearPromise;
  await mod.flushBehaviorLog();

  const after = mod.getBehaviorLogStatus();
  assert.equal(after.pendingBlocks, 0);
  assert.equal(after.droppedBlocks, 1);
  assert.equal(after.droppedEvents, 64);
  const meta = store.map.get(BEHAVIOR_META_KEY);
  assert.equal(meta.seq, 4);
  assert.deepEqual(
    meta.chunks.map((c) => c.seq),
    [1, 2, 3, 4],
  );
  const firstBlock = parseBehaviorNdjson(store.map.get(behaviorChunkKey(1)));
  assert.equal(firstBlock.length, 64);
  assert.equal(firstBlock[0].text, 'bp-64');
  assert.equal(firstBlock.at(-1).text, 'bp-127');
  const lastBlock = parseBehaviorNdjson(store.map.get(behaviorChunkKey(4)));
  assert.equal(lastBlock.at(-1).text, 'bp-319');
});

test('行为日志降级：无命名空间丢块不报错，存储读/写失败降级纯内存不抛错', async () => {
  useMemoryStore();
  setNamespace(null);
  const modNoNs = await freshBehaviorLog();
  const base = dayBase();
  try {
    for (let i = 0; i < 64; i++) {
      modNoNs.emitBehavior('nons', { text: `ns-${i}`, ts: base + i });
    }
    await assert.doesNotReject(() => modNoNs.flushBehaviorLog());
    const st = modNoNs.getBehaviorLogStatus();
    assert.equal(st.pendingBlocks, 0);
    assert.equal(st.droppedBlocks, 1);
    assert.equal(st.droppedEvents, 64);
    assert.equal(st.recentCount, 64);
    assert.equal(st.mode, 'unknown');
    await modNoNs.hydrateBehaviorLog();
    assert.equal(modNoNs.getBehaviorLogStatus().hydrated, false, '无命名空间不标记 hydrated');
    assert.equal(modNoNs.getBehaviorLogEntries().length, 64);
  } finally {
    setNamespace('pocketcc.u9008.');
  }

  const failGet = {
    get: async () => {
      throw new Error('storage read blocked');
    },
    set: async () => {
      throw new Error('storage write blocked');
    },
    remove: async () => {
      throw new Error('storage remove blocked');
    },
  };
  storage.slot.get = failGet.get;
  storage.slot.set = failGet.set;
  storage.slot.remove = failGet.remove;
  const modReadFail = await freshBehaviorLog();
  await assert.doesNotReject(() => modReadFail.hydrateBehaviorLog());
  assert.equal(modReadFail.getBehaviorLogStatus().mode, 'unavailable');
  assert.equal(modReadFail.getBehaviorLogStatus().hydrated, true);
  const ev = modReadFail.emitBehavior('offline', { text: '仍可记录', tone: 'ok', ts: base });
  assert.equal(ev.text, '仍可记录');
  await assert.doesNotReject(() => modReadFail.flushBehaviorLog());
  assert.equal(modReadFail.getBehaviorLogEntries().length, 1);
  assert.equal(modReadFail.getBehaviorLogStatus().mode, 'unavailable');

  const store = useMemoryStore();
  setNamespace('pocketcc.u9006.');
  store.set = async () => {
    throw new Error('quota exceeded');
  };
  storage.slot.set = store.set;
  const modWriteFail = await freshBehaviorLog();
  await modWriteFail.hydrateBehaviorLog();
  assert.equal(modWriteFail.getBehaviorLogStatus().mode, 'ready');
  modWriteFail.emitBehavior('offline', { text: '写失败前', tone: 'ok', ts: base + 1 });
  await assert.doesNotReject(() => modWriteFail.flushBehaviorLog());
  assert.equal(modWriteFail.getBehaviorLogStatus().mode, 'unavailable');
  assert.equal(modWriteFail.getBehaviorLogStatus().pendingBlocks, 0);
  assert.deepEqual(
    modWriteFail.getBehaviorLogEntries().map((e) => e.text),
    ['写失败前'],
  );
});

test('行为日志生命周期：pagehide/visibilitychange:hidden 刷盘，PLAYER_READY 补恢复', async () => {
  const store = useMemoryStore();
  setNamespace('pocketcc.u9007.');
  const base = dayBase();
  const winHandlers = {};
  const docHandlers = {};
  const prevWinAdd = globalThis.window.addEventListener;
  const prevDocAdd = globalThis.document.addEventListener;
  const hadVisibility = Object.prototype.hasOwnProperty.call(
    globalThis.document,
    'visibilityState',
  );
  const prevVisibility = globalThis.document.visibilityState;
  globalThis.window.addEventListener = (type, fn) => {
    (winHandlers[type] = winHandlers[type] || []).push(fn);
  };
  globalThis.document.addEventListener = (type, fn) => {
    (docHandlers[type] = docHandlers[type] || []).push(fn);
  };
  try {
    const mod = await freshBehaviorLog();
    mod.startBehaviorLogPersistence();
    mod.startBehaviorLogPersistence();
    assert.equal((winHandlers.pagehide || []).length, 1, '生命周期钩子只安装一次');
    assert.equal((docHandlers.visibilitychange || []).length, 1);

    mod.emitBehavior('life', { text: 'pagehide-event', tone: 'ok', ts: base });
    winHandlers.pagehide[0]();
    await mod.flushBehaviorLog();
    assert.equal(store.map.get(BEHAVIOR_META_KEY).seq, 1);
    assert.equal(parseBehaviorNdjson(store.map.get(behaviorChunkKey(1)))[0].text, 'pagehide-event');

    mod.emitBehavior('life', { text: 'hidden-event', tone: 'ok', ts: base + 1 });
    globalThis.document.visibilityState = 'hidden';
    docHandlers.visibilitychange[0]();
    await mod.flushBehaviorLog();
    assert.equal(store.map.get(BEHAVIOR_META_KEY).seq, 2);
    assert.equal(parseBehaviorNdjson(store.map.get(behaviorChunkKey(2)))[0].text, 'hidden-event');

    mod.emitBehavior('life', { text: 'visible-event', tone: 'ok', ts: base + 2 });
    globalThis.document.visibilityState = 'visible';
    docHandlers.visibilitychange[0]();
    assert.equal(store.map.get(BEHAVIOR_META_KEY).seq, 2, '可见态不触发刷盘');
    await mod.flushBehaviorLog();

    const mod2 = await freshBehaviorLog();
    assert.equal(mod2.getBehaviorLogStatus().hydrated, false);
    mod2.startBehaviorLogPersistence();
    bus.emit(EVT.PLAYER_READY);
    await mod2.hydrateBehaviorLog();
    assert.equal(mod2.getBehaviorLogStatus().hydrated, true);
    assert.deepEqual(
      mod2.getBehaviorLogEntries().map((e) => e.text),
      ['pagehide-event', 'hidden-event', 'visible-event'],
    );
  } finally {
    globalThis.window.addEventListener = prevWinAdd;
    globalThis.document.addEventListener = prevDocAdd;
    if (hadVisibility) globalThis.document.visibilityState = prevVisibility;
    else delete globalThis.document.visibilityState;
  }
});
