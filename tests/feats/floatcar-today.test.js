// floatcar 状态区与计数口径离线单测（规范见 extension/docs/daily-status.md）：
//   ① 形态：状态区 4 行独立 status:true text（今日芯片祝福 / 今日新年弹珠 / 今日高级加速 / 今日普通加速），
//      0 值照写、未读回 '—'；旧单行 `_dailyInfo` 已拆。
//   ② 计数：到账读游戏权威日计数 gameData.itemDropReceivedNum（登录全量 + 10053 增量，含手动/跨页），
//      任一类不可读整组回退本地日账分类型到账；加速仍取 920 逐道具日账。
//   ③ 21653 num 是数组：luckyBagOrds 逐元素展开，onLuckyBagPush 逐箱去重计数，不得 join 合并成一个 key 只计 1。
// 桩法同 tests/core/daily-stats.test.js：浏览器全局最小桩 + 动态 import；面板取值经真 reactor spec 的 field.get 驱动。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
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

// core 链里的 session 等模块在 import 期就挂常驻 setInterval——只对测试 harness 的定时器
// unref（否则 node --test 进程永不退出），不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { reactor } = await import('../../extension/src/core/reactor.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { gameData } = await import('../../extension/src/core/game-api.js');
const { todayStr } = await import('../../extension/src/core/util.js');
const { luckyBagOrds, todaySnapshot, todayText } =
  await import('../../extension/src/feats/activity/floatcar/index.js');

/** 读回微任务落地（ensureLoaded 走 Promise.resolve(storage.data.get).then） */
const tick = () => new Promise((r) => setTimeout(r, 0));

const AUTH_FULL = { byId: { CHIP_BLESSING: 10, NEWYEAR2026_PINBALL: 0 } };
const LEDGER_FIXTURE = {
  arriveBy: { CHIP_BLESSING: 3, NEWYEAR2026_PINBALL: 2 },
  normal: 0,
  advanced: 1,
};

test('todayText：标准单行格式（分型到账短名组 + 加速 普/高），0 值照写不隐藏', () => {
  assert.equal(
    todayText({ byId: { CHIP_BLESSING: 10, NEWYEAR2026_PINBALL: 0 }, normal: 0, advanced: 1 }),
    '芯10/弹0 · 加速 普0/高1',
  );
  assert.equal(
    todayText({ byId: { CHIP_BLESSING: 0, NEWYEAR2026_PINBALL: 0 }, normal: 0, advanced: 0 }),
    '芯0/弹0 · 加速 普0/高0',
  );
  // 最坏两位数态：固定段数、顺序不随数值变化
  assert.equal(
    todayText({ byId: { CHIP_BLESSING: 10, NEWYEAR2026_PINBALL: 10 }, normal: 10, advanced: 10 }),
    '芯10/弹10 · 加速 普10/高10',
  );
});

test('todayText：快照为 null（本地日账未读回）→ —（不谎报 0）', () => {
  assert.equal(todayText(null), '—');
});

test('todaySnapshot：权威优先（到账取权威，加速取本地日账）', () => {
  assert.deepEqual(todaySnapshot(AUTH_FULL, LEDGER_FIXTURE), {
    byId: { CHIP_BLESSING: 10, NEWYEAR2026_PINBALL: 0 },
    normal: 0,
    advanced: 1,
  });
});

test('todaySnapshot：任一类型权威不可读 → 整组回退本地日账分类型到账（不半组权威半组本地）', () => {
  for (const bad of [null, undefined, 'abc', NaN]) {
    const auth = { byId: { CHIP_BLESSING: 10, NEWYEAR2026_PINBALL: bad } };
    assert.deepEqual(todaySnapshot(auth, LEDGER_FIXTURE), {
      byId: { CHIP_BLESSING: 3, NEWYEAR2026_PINBALL: 2 },
      normal: 0,
      advanced: 1,
    });
  }
  assert.deepEqual(todaySnapshot(null, LEDGER_FIXTURE), {
    byId: { CHIP_BLESSING: 3, NEWYEAR2026_PINBALL: 2 },
    normal: 0,
    advanced: 1,
  });
});

test('todaySnapshot：ledger 为 null（本地日账未读回）→ null，即使权威可读也不冒充完整状态', () => {
  assert.equal(todaySnapshot(AUTH_FULL, null), null);
  assert.equal(todaySnapshot(null, null), null);
});

test('todaySnapshot：数值归一为非负整数（负数/小数/缺键）', () => {
  const snap = todaySnapshot(
    { byId: { CHIP_BLESSING: -2, NEWYEAR2026_PINBALL: '3.9' } },
    { arriveBy: {}, normal: -1, advanced: '2.7' },
  );
  assert.deepEqual(snap, {
    byId: { CHIP_BLESSING: 0, NEWYEAR2026_PINBALL: 3 },
    normal: 0,
    advanced: 2,
  });
});

test('luckyBagOrds：num 数组逐元素展开（多箱各自成箱序号，Int64 串不丢精度）', () => {
  assert.deepEqual(luckyBagOrds([1, 2, 3]), ['1', '2', '3']);
  assert.deepEqual(luckyBagOrds([1, 2, 2, '2']), ['1', '2']);
  assert.deepEqual(luckyBagOrds(1), ['1']);
  assert.deepEqual(luckyBagOrds('7'), ['7']);
  assert.deepEqual(luckyBagOrds([null, '', ' 2 ', 2, '  ']), ['2']);
  assert.deepEqual(luckyBagOrds(['4857138598478209026']), ['4857138598478209026']);
  assert.deepEqual(luckyBagOrds(null), []);
  assert.deepEqual(luckyBagOrds(undefined), []);
  assert.deepEqual(luckyBagOrds([]), []);
});

const spec = reactor.list().find((s) => s.id === 'floatCar');
const fields = (spec && spec.fields) || [];
const statusFields = fields.filter((f) => f.status);
const fieldOf = (key) => fields.find((f) => f.key === key);

test('字段形态：状态区 4 行独立 status:true text，无 infogrid / multiline', () => {
  assert.ok(spec, 'floatCar spec 未注册');
  assert.deepEqual(
    statusFields.map((f) => [f.key, f.label]),
    [
      ['_todayChip', '今日芯片祝福'],
      ['_todayPinball', '今日新年弹珠'],
      ['_todayAccelAdv', '今日高级加速'],
      ['_todayAccelNormal', '今日普通加速'],
    ],
  );
  for (const f of statusFields) {
    assert.equal(f.type, 'text');
    assert.equal(f.status, true);
    assert.equal(f.multiline, undefined);
    assert.equal(f.inline, undefined);
    assert.equal(f.hint, undefined);
    assert.equal(f.rows, undefined);
    assert.equal(f.columns, undefined);
  }
  assert.equal(
    fields.filter((f) => f.type === 'infogrid').length,
    0,
    '状态行不得再用 infogrid 表格形态',
  );
  assert.deepEqual(
    fields.map((f) => f.key),
    [
      '_todayChip',
      '_todayPinball',
      '_todayAccelAdv',
      '_todayAccelNormal',
      'accelEnabled',
      'accelTargetSec',
    ],
  );
});

test('面板取值：未读回 — → 权威优先 → 任一缺失整组回退日账 → 0 照写', async () => {
  const FIXED_SEC = 1763000000;
  const TODAY = todayStr(FIXED_SEC);
  const origServerTime = gameData.serverTime;
  const origItemDrop = gameData.itemDropReceivedNum;
  const origGet = storage.data.get;
  const origSet = storage.data.set;
  const getValues = () => ({
    chip: fieldOf('_todayChip').get({}),
    pinball: fieldOf('_todayPinball').get({}),
    adv: fieldOf('_todayAccelAdv').get({}),
    normal: fieldOf('_todayAccelNormal').get({}),
  });
  gameData.serverTime = () => FIXED_SEC;
  storage.data.get = async () => ({
    date: TODAY,
    counts: {
      arrive: 5,
      arrive_CHIP_BLESSING: 3,
      arrive_NEWYEAR2026_PINBALL: 2,
      accel520001: 1,
      accel520002: 4,
    },
    seen: [],
  });
  storage.data.set = async () => {};
  try {
    // 本地日账异步读回：同步首次读取尚未 loaded → 全行 '—'（不谎报 0）
    const before = getValues();
    assert.equal(before.chip, '—');
    assert.equal(before.pinball, '—');
    assert.equal(before.adv, '—');
    assert.equal(before.normal, '—');
    await tick();
    // 权威全可读：覆盖日账分类型到账（0 照写）；加速仍取 920 逐道具日账
    gameData.itemDropReceivedNum = (t) => (t === 259 ? 10 : 0);
    assert.deepEqual(getValues(), { chip: '10', pinball: '0', adv: '4', normal: '1' });
    // 任一类型权威不可读：整组回退日账分类型到账（不混拼 10/2）
    gameData.itemDropReceivedNum = (t) => (t === 259 ? 10 : null);
    assert.deepEqual(getValues(), { chip: '3', pinball: '2', adv: '4', normal: '1' });
    // 全部不可读：仍回退日账，不谎报 0
    gameData.itemDropReceivedNum = () => null;
    assert.deepEqual(getValues(), { chip: '3', pinball: '2', adv: '4', normal: '1' });
  } finally {
    gameData.serverTime = origServerTime;
    gameData.itemDropReceivedNum = origItemDrop;
    storage.data.get = origGet;
    storage.data.set = origSet;
  }
});

test('源码闸：21653 逐箱计数（不 join 合并），面板到账读权威，旧 infogrid 行集已删', () => {
  const base = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../extension/src/feats/activity/floatcar',
  );
  const src = readFileSync(path.join(base, 'index.js'), 'utf8');
  const pushBody = src.match(/function onLuckyBagPush\(ev\) \{[\s\S]*?\n\}/);
  assert.ok(pushBody, 'onLuckyBagPush 实现缺失');
  assert.ok(pushBody[0].includes('luckyBagOrds('), '必须经 luckyBagOrds 展开多箱序号');
  assert.ok(pushBody[0].includes('for (var j = 0; j < ords.length; j++)'), '必须逐箱循环计数');
  assert.ok(
    pushBody[0].includes("dailyLedger.countOnce(marchId + '#' + ords[j], keys)"),
    '逐箱按 marchId+箱序号去重计数',
  );
  assert.ok(!pushBody[0].includes(".join(',')"), '不得 join 多箱合并成一个 key');

  const snapBody = src.match(/function todaySnap\(\) \{[\s\S]*?\n\}/);
  assert.ok(snapBody, 'todaySnap 实现缺失');
  assert.ok(snapBody[0].includes('gameData.itemDropReceivedNum('), '面板到账须读权威日计数');
  assert.ok(snapBody[0].includes('todaySnapshot('));

  for (const [key, label] of [
    ['_todayChip', '今日芯片祝福'],
    ['_todayPinball', '今日新年弹珠'],
    ['_todayAccelAdv', '今日高级加速'],
    ['_todayAccelNormal', '今日普通加速'],
  ]) {
    const block = src.match(new RegExp(`key: '${key}'[\\s\\S]*?\\n {4}\\},`));
    assert.ok(block, `${key} 字段声明缺失`);
    assert.ok(block[0].includes("type: 'text'"), `${key} 必须为 text`);
    assert.ok(block[0].includes('status: true'), `${key} 必须为状态区行`);
    assert.ok(block[0].includes(`label: '${label}'`), `${key} label 必须为 ${label}`);
  }
  assert.ok(!src.includes('_dailyInfo'), '旧单行 _dailyInfo 应已拆除');
  assert.ok(!src.includes('dailyRows'), '旧 dailyRows 行集应已删除');
});
