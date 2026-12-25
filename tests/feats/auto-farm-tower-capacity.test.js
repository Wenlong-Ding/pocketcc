// 机械田剩余容量判据单测：hasSpareCapacity 边界 + pick 端到端（余量不足跳过、不删活表、不拉黑）。
// 实证来源：dashcam 2026-12-20 uid 14179309129759 连拒 4 次 902（code=3/data=100488）——
// 被拒塔 army 2428/2409/2449、实发 125/127，均满足 army_size + 实发兵数 > force_capacity(2500)；
// 受理塔 army 621/2009/1982 均装得下。
// 说明：feat 模块 import 链会触到浏览器全局（reactor 等），故先最小桩化 window/document/chrome 并 unref 定时器；
// 依赖面（l10n/gameData/storage/map）用 monkey-patch 注入，被测逻辑走真实 tower.pick 链路。
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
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
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { gameData, l10n } = await import('../../extension/src/core/game-api.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { map } = await import('../../extension/src/core/map.js');
const { tower, hasSpareCapacity } =
  await import('../../extension/src/feats/player/auto-farm/tower-scanner.js');

const CMD_TOWER_INFO = 1034;
const CMD_RECORD = 1193;
const FAMILY_THOR = 16;
const BID_THOR_3 = 71003;
const CAP = 2500;
const NOW = 1730000000;

test('hasSpareCapacity：余量 >= 本次实发兵数才可下（实证拒收/受理批次）', () => {
  // 实证被拒：army 2492/2428/2409/2449，实发 127/125/127/127
  assert.equal(hasSpareCapacity(2492, CAP, 127), false);
  assert.equal(hasSpareCapacity(2428, CAP, 125), false);
  assert.equal(hasSpareCapacity(2409, CAP, 127), false);
  assert.equal(hasSpareCapacity(2449, CAP, 127), false);
  // 实证受理：army 621/2009/1982，实发 125/125/127
  assert.equal(hasSpareCapacity(621, CAP, 125), true);
  assert.equal(hasSpareCapacity(2009, CAP, 125), true);
  assert.equal(hasSpareCapacity(1982, CAP, 127), true);
  // 边界：余量恰好等于实发兵数可下，少 1 即不可下
  assert.equal(hasSpareCapacity(CAP - 125, CAP, 125), true);
  assert.equal(hasSpareCapacity(CAP - 125 + 1, CAP, 125), false);
  // 已采满仍不可下
  assert.equal(hasSpareCapacity(CAP, CAP, 1), false);
});

test('hasSpareCapacity：need 缺省按竞品口径剩余 >=10 兜底；容量/驻军未知不拦', () => {
  assert.equal(hasSpareCapacity(2492, CAP), false); // 余量 8 < 10
  assert.equal(hasSpareCapacity(2490, CAP), true); // 余量 10
  assert.equal(hasSpareCapacity(2492, CAP, 0), false);
  assert.equal(hasSpareCapacity(2492, CAP, -5), false);
  assert.equal(hasSpareCapacity(-1, CAP, 125), true); // 驻军未知（1034 失败）
  assert.equal(hasSpareCapacity(2000, 0, 125), true); // 容量表查不到
});

/**
 * 搭 pick 的测试环境：注入 fake 时钟/表/存储/网络，活表由盘上快照回填。
 * @param {Array<{x:number,y:number,ts:number}>} towers 机械田坐标与建成时刻（秒）
 * @param {Object<string, number>} armyById 塔 id → 1034 army_size
 */
function setupPick(towers, armyById) {
  gameData.serverTime = () => NOW;
  gameData.myAid = () => 9;
  l10n.tableRow = (table, id) => {
    if (table === 'MAP_BUILDING' && id === BID_THOR_3) {
      return { duration: 36000, force_capacity: CAP };
    }
    return null;
  };
  const state = { writes: 0, infoSent: [], scanSent: 0 };
  storage.slot.get = async () => ({
    v: 1,
    scannedAt: Date.now(),
    list: towers.map((t) => ({
      x: t.x,
      y: t.y,
      family: FAMILY_THOR,
      level: 3,
      ore: 3,
      ts: t.ts,
      seenAt: 0,
    })),
  });
  storage.slot.set = async () => {
    state.writes++;
  };
  map.fetchWindow = async (n, x, y) => ({
    ok: true,
    code: 0,
    points: [
      {
        x: x,
        y: y,
        pointType: 24,
        b: { st: 3, aid: 9, bid: BID_THOR_3, id: 't' + x + '_' + y },
      },
    ],
    marches: [],
  });
  const net = {
    send(cmd, body) {
      if (cmd === CMD_RECORD) {
        state.scanSent++;
        return Promise.resolve({ ok: true, code: 0, data: JSON.stringify({ ret: [] }) });
      }
      if (cmd === CMD_TOWER_INFO) {
        state.infoSent.push(body && body.id);
        const army = armyById[body && body.id];
        if (army == null) return Promise.resolve({ ok: false, code: 1 });
        return Promise.resolve({ ok: true, code: 0, data: JSON.stringify({ army_size: army }) });
      }
      return Promise.resolve({ ok: false, code: 1 });
    },
    isSending: () => false,
  };
  tower.install({ net, alive: () => true });
  return state;
}

test('pick：余量不足跳过（不删活表不拉黑），继续探下一候选并命中装得下的塔', async () => {
  tower.reset();
  const state = setupPick(
    [
      { x: 100, y: 100, ts: NOW - 50 }, // 同档下 remain 更大、排在前
      { x: 200, y: 200, ts: NOW - 500 },
    ],
    { t100_100: 2492, t200_200: 2009 }, // 前者余量 8，后者余量 491
  );
  await tower.load();
  assert.equal(tower.size(), 2);

  const got = await tower.pick(FAMILY_THOR, new Set(), () => false, 0, 127);
  assert.ok(got, '应命中装得下的第二座塔');
  assert.equal(got.x, 200);
  assert.equal(got.y, 200);
  assert.deepEqual(state.infoSent, ['t100_100', 't200_200']); // 两座都查了 1034
  assert.equal(tower.size(), 2); // 余量不足只跳过，不剔出活表
  assert.ok(tower.entryAt('100,100'), '余量不足的塔仍在活表');
});

test('pick：全部余量不足回 null，不删活表（下轮可重选，等驻军变化腾出空间）', async () => {
  tower.reset();
  setupPick(
    [{ x: 100, y: 100, ts: NOW - 50 }],
    { t100_100: 2492 }, // 余量 8
  );
  await tower.load();
  assert.equal(await tower.pick(FAMILY_THOR, new Set(), () => false, 0, 127), null);
  assert.equal(tower.size(), 1);
  assert.ok(tower.entryAt('100,100'));
  // 下一轮仍会重探同一座塔（未进黑名单/未删除）
  assert.equal(await tower.pick(FAMILY_THOR, new Set(), () => false, 0, 127), null);
});

test('pick：余量边界与缺省口径（余量 8 在 need=8 时可下；need 缺省时余量 8 不可下）', async () => {
  tower.reset();
  setupPick([{ x: 100, y: 100, ts: NOW - 50 }], { t100_100: 2492 });
  await tower.load();
  // need 缺省 → MECH_MIN_SPARE=10 兜底：余量 8 < 10 跳过
  assert.equal(await tower.pick(FAMILY_THOR, new Set(), () => false, 0), null);
  // need=8 → 余量 8 >= 8 可下
  const got = await tower.pick(FAMILY_THOR, new Set(), () => false, 0, 8);
  assert.ok(got);
  assert.equal(got.x, 100);
  assert.equal(got.y, 100);
});
