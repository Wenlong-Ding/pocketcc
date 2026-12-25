// 异能秘境「问题 6/7 修复」专项回归（uid 14179309129759 20:00 场定稿验收）：
//   F1 强制位移到店：识别「在途目标=商店锚点且本端无在途单」→ 到店首拍回攻优先派空闲 BOSS 平台（问题 7.1/7.3）；
//   F2 强制位移清陈旧 WORK 相位（不空耗 dwell 挡回攻）+ 二次击飞仍回攻同一平台；
//   F3 无空闲平台 → 8522 查点战力（单在途闸/同点冷却）→ 弱敌回落 → 落地后 ② 回攻本体（问题 7.1）；
//   F4 无平台无弱敌：留在商店保留回攻意图，绝不从商店直打本体（142 死循环）；
//   F5 手动接管暂停位（问题 7.2）：到站/超窗自动恢复，不再经 driveAutoOff 取消自动驾驶勾选；
//   F6 威胁拍 evade 8521 未发出 → 300ms 短重试（问题 6.1）；
//   F6b 威胁在 901 await 期间到达 → cycle pending→0 同拍立即补扫（问题 6.1 早逃）；
//   F7 avoidState() 避战快照各闸 + index/boss 接线源码断言（问题 6.5）。
// 手法：mock env + node:test mock timers（同 secret-realm-reroute.test.js 范式），经 start() 真跑 createCycle。
// 桩化口径：先最小桩 window/document/chrome 再动态 import。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const { PilotEngine } = await import('../../extension/src/feats/activity/secret-realm/pilot.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const featDir = path.join(here, '../../extension/src/feats/activity/secret-realm');

/** 微任务全 flush（setImmediate 不被 mock，落在所有 .then 之后）。 */
const flush = () => new Promise((r) => setImmediate(r));

/** 与 createLog 同口径的 printf 展开（%s/%d），否则断言抓不到日志文案。 */
function mkLog(logs) {
  return (...a) => {
    let i = 1;
    logs.push(String(a[0]).replace(/%[sd]/g, () => String(a[i++])));
  };
}

/** 手控 Promise（8522 点信息应答异步化：在飞闸/两段查询断言用）。 */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 本场 fightBeginTime（毫秒，>1e11：写闩/换场复位双守卫都认它）。 */
const FB = 1700000000000;

/** 10018 瓦片推送里的单点形态（teams/state/iNum/esrId 可控）。 */
const tile = (x, y, pt, teams, state, iNum, esr) => ({
  x,
  y,
  pointType: pt,
  m: {
    teams: teams || [],
    state: state || 0,
    esrId: esr === undefined ? 14 : esr,
    iNum: iNum || 0,
  },
});

/**
 * mock 底座：base/drive/bossList 可变（模拟服务器权威现场），sent 记全部发包。
 *   drive 缺省 enabled=false——boot 首拍走 cfg-off 早退，喂料后再开档补拍。
 * @param {object} [over] {drive, base, tiles, bossList, pab}
 */
function mkRig(over = {}) {
  const sent = [];
  const logs = [];
  const drive = Object.assign(
    { enabled: false, petLevel: 2, wildEngage: 'evade', bossEngage: 'stand' },
    over.drive,
  );
  const base = Object.assign(
    {
      teamId: '7700000012345678',
      startPoint: { x: 50, y: 50 },
      pointType: C.PAB_TENT,
      marchState: 2,
      fightBeginTime: FB,
      group: 1,
      members: [],
      reviveNum: 0,
    },
    over.base || {},
  );
  const bossList = over.bossList || [];
  const view = (over.tiles || []).slice();
  const push = mkLog(logs);
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => ({ drive }),
    secret: {
      getRoomBaseInfo: () => base,
      getNMarchState: () => ({ ARRIVED: 2, GATHERING: 5, MARCHING: 1 }),
      teamIsMooring: () => true,
      isTeamLeader: () => true,
      getPabController: () => over.pab || { myTeam: { group: 1 }, capturingPetPos: null },
      getItemNumById: () => 0,
      isSecretSending: () => false,
      getBossBaseInfo: () => bossList,
      getBossGuardRewardInfo: () => [],
      sendMarch: (x, y) => {
        sent.push({ cmd: C.CMD_MARCH_MOVE, data: { x, y } });
        return Promise.resolve({ ok: true, code: 0 });
      },
      sendSecret: (cmd, data) => {
        sent.push({ cmd, data });
        return Promise.resolve({ ok: false, code: 161 });
      },
      // 日常链窄筛只吃 901 快照（#viewPointsFresh）：把喂过的瓦片原样回出去当本刀视口
      queryWorldView: async () => ({ points: view, marches: [] }),
    },
    l10n: {
      tableRows: () => [],
      // 回合开门闸（#roundOpen）：esrId14 → round1 → start0，开战即开门
      tableRow: (tb, id) =>
        tb === C.TABLE_REALM && Number(id) === 14
          ? { roundid: 1 }
          : tb === C.TABLE_TIMER && Number(id) === 1
            ? { start: 0 }
            : null,
      text: (k) => k,
    },
    gameData: { myUidStr: () => '111', serverTime: () => Math.floor(Date.now() / 1000) },
    gameConf: { dataConfig: () => null },
    log: { info: push, debug: push, warn: push, error: push },
    marchIntentMatch: () => true,
    kickShop: () => {},
  };
  return { env, sent, logs, drive, base, bossList, view };
}

/** 起 pilot：首拍 cfg-off 零副作用 → 喂瓦片 → 开档；wake()=公开 onArriveWake kick 补拍。 */
async function boot(t, over) {
  // mock 时钟从「开战后 2 分钟」起步：#roundOpen 要求 now > fightBeginTime + start
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: FB + 120000 });
  const rig = mkRig(over);
  const eng = new PilotEngine(rig.env);
  const subs = new Map();
  eng.start({ on: { push: (cmd, fn) => subs.set(cmd, fn), req: () => {} } });
  (over.tiles || []).forEach((p) => eng.onTilePush({ data: { pointInfos: [p] } }));
  rig.drive.enabled = true;
  const step = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  const wake = async () => {
    eng.onArriveWake();
    await flush();
  };
  return Object.assign(rig, { eng, subs, step, wake });
}

/** sent 里的 8521 序列（其余 cmd 是 8522 复拉等只读包，不参与断言）。 */
const marches = (sent) => sent.filter((s) => s.cmd === C.CMD_MARCH_MOVE);

/** 155 场 BOSS 本体条目（state21 开打窗未过）。 */
const bossBody = (x, y, bid) => ({
  pos: { x, y },
  state: C.ST_BOSS_FIGHTING,
  stateEndTime: FB + 720000,
  bossId: bid,
});

// ── F1 强制位移识别 + 到店首拍回攻空闲平台（问题 7.1/7.3）──────────────────
test('F1 强制位移到店：识别打飞 + 到店首拍回攻优先派空闲 BOSS 平台，不依赖旧 returnPending', async (t) => {
  const rig = await boot(t, {
    base: {
      startPoint: { x: 50, y: 50 },
      pointType: C.PAB_BOSS_PLANE,
      members: [{ powerInfos: [{ power: 1000 }] }],
    },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [], C.ST_PLANE_MARCH, 0, 14),
      tile(52, 52, C.PAB_BOSS_PLANE, [], C.ST_PLANE_MARCH, 0, 14),
      tile(55, 55, C.PAB_BOSS, [], C.ST_BOSS_FIGHTING, 0, 14),
      tile(315, 255, C.PAB_SHOP, [], 0, 0, 14),
    ],
  });
  try {
    rig.bossList.push(bossBody(55, 55, 9001));
    await rig.wake();
    assert.equal(marches(rig.sent).length, 0, '本区平台 BOSS 窗开 → HOLD 不发车');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=hold')),
      'HOLD 留痕',
    );
    // 被打飞：21521 行进态目标=商店，本端无在途单（#toKind 空）→ 识别强制位移
    rig.base.marchState = 1;
    rig.base.targetPoint = { x: 315, y: 255 };
    await rig.wake();
    assert.ok(
      rig.logs.some(
        (s) => s.includes('reason=forced_to_shop') && s.includes('(from 50,50 -> 315,255)'),
      ),
      '强制位移留痕（出发点→商店）',
    );
    let ph = rig.eng.debugState().phase;
    assert.equal(ph.forcedToShop, '50,50>315,255');
    assert.equal(ph.returnPending, true, '回攻意图入账');
    assert.equal(ph.ghostMarchSinceAgoMs, 0, '飞行中不误起幽灵行军计时');
    assert.equal(ph.toKind, '');
    assert.equal(marches(rig.sent).length, 0, '飞行过程不干预');
    // 到店：marchState 回 ARRIVED 且人已停在商店 → 首拍直接派平台
    rig.base.marchState = 2;
    rig.base.startPoint = { x: 315, y: 255 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.targetPoint = null;
    await rig.wake();
    const ms = marches(rig.sent);
    assert.equal(ms.length, 1, '到店首拍恰派一笔回攻车');
    assert.deepEqual(ms[0].data, { x: 52, y: 52 }, '回攻先落更近的空闲平台（52,52）');
    assert.ok(
      rig.logs.some((s) => s.includes('goto return|(52,52) reason=return')),
      '回攻档发车留痕',
    );
    ph = rig.eng.debugState().phase;
    assert.equal(ph.forcedToShop, '', '回攻一发出 #forcedToShop 即销账');
    assert.equal(ph.toXY, '52,52');
  } finally {
    rig.eng.stop();
  }
});

// ── F2 强制位移清陈旧 WORK 相位 + 二次击飞仍回攻平台 ──────────────────────
test('F2 平台驻留中再被打飞：清陈旧 dwell（不空耗 45s）并再次到店回攻同一平台', async (t) => {
  const rig = await boot(t, {
    base: {
      startPoint: { x: 50, y: 50 },
      pointType: C.PAB_BOSS_PLANE,
      members: [{ powerInfos: [{ power: 1000 }] }],
    },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [], C.ST_PLANE_MARCH, 0, 14),
      tile(52, 52, C.PAB_BOSS_PLANE, [], C.ST_PLANE_MARCH, 0, 14),
      tile(55, 55, C.PAB_BOSS, [], C.ST_BOSS_FIGHTING, 0, 14),
      tile(315, 255, C.PAB_SHOP, [], 0, 0, 14),
    ],
  });
  try {
    rig.bossList.push(bossBody(55, 55, 9001));
    await rig.wake();
    assert.ok(
      rig.logs.some((s) => s.includes('reason=hold')),
      'HOLD 成立',
    );
    // 击飞 #1 → 到店 → 回攻平台 (52,52)
    rig.base.marchState = 1;
    rig.base.targetPoint = { x: 315, y: 255 };
    await rig.wake();
    rig.base.marchState = 2;
    rig.base.startPoint = { x: 315, y: 255 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.targetPoint = null;
    await rig.wake();
    assert.equal(marches(rig.sent).length, 1, '到店首拍派回攻车');
    assert.deepEqual(marches(rig.sent)[0].data, { x: 52, y: 52 });
    // 到达平台 → 进 dwell 驻留（45s）
    rig.base.startPoint = { x: 52, y: 52 };
    rig.base.pointType = C.PAB_BOSS_PLANE;
    rig.base.marchState = 2;
    rig.base.targetPoint = null;
    await rig.wake();
    let ph = rig.eng.debugState().phase;
    assert.equal(ph.workMode, 'dwell', '到平台进入 dwell 驻留');
    assert.ok(ph.workLeftMs > 0, '驻留窗未满');
    // 击飞 #2：陈旧 WORK 必须就地清掉，不得残留在到店首拍空耗 dwell
    rig.base.marchState = 1;
    rig.base.targetPoint = { x: 315, y: 255 };
    await rig.wake();
    ph = rig.eng.debugState().phase;
    assert.equal(ph.workMode, '', '强制位移清陈旧 WORK 相位');
    assert.equal(ph.workLeftMs, 0, '驻留窗清零');
    assert.equal(ph.workDeadlineLeftMs, 0, '工作截止清零');
    assert.equal(ph.toKind, '');
    assert.equal(ph.returnPending, true);
    assert.equal(ph.forcedToShop, '52,52>315,255');
    assert.equal(
      rig.logs.filter((s) => s.includes('reason=forced_to_shop')).length,
      2,
      '两次强制位移各留痕一次',
    );
    // 到店 #2 → 再次回攻
    rig.base.marchState = 2;
    rig.base.startPoint = { x: 315, y: 255 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.targetPoint = null;
    await rig.wake();
    const ms = marches(rig.sent);
    assert.equal(ms.length, 2, '二次到店恰再派一笔回攻车');
    assert.deepEqual(ms[1].data, { x: 52, y: 52 });
    assert.equal(
      rig.logs.filter((s) => s.includes('goto return|(52,52) reason=return')).length,
      2,
      '两次回攻发车留痕',
    );
    assert.equal(rig.eng.debugState().phase.toXY, '52,52');
  } finally {
    rig.eng.stop();
  }
});

// ── F3 无空闲平台 → 8522 查战力 → 弱敌回落 → 落地后 ② 回攻本体 ─────────────
test('F3 无空闲平台：8522 查战力（在飞闸/两段查询）→ 弱敌回落 → 落地后 ② 回攻本体', async (t) => {
  const rig = await boot(t, {
    base: {
      startPoint: { x: 50, y: 50 },
      pointType: C.PAB_BOSS_PLANE,
      members: [{ powerInfos: [{ power: 1000 }] }],
    },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [], C.ST_PLANE_MARCH, 0, 14),
      tile(55, 55, C.PAB_BOSS, [], C.ST_BOSS_FIGHTING, 0, 14),
      tile(315, 255, C.PAB_SHOP, [], 0, 0, 14),
      tile(57, 57, C.PAB_RESOURCE, [{ uid: '555' }], 0, 0, 14), // 距 BOSS 最近（强敌 900）
      tile(58, 55, C.PAB_RESOURCE, [{ uid: '333' }], 0, 0, 14), // 次近（弱敌 300 < 1000×0.8）
      tile(56, 55, C.PAB_RESOURCE, [{ uid: '444' }], 0, 0, 15), // 异区（esrId≠14）不选
    ],
  });
  try {
    rig.bossList.push(bossBody(55, 55, 9001));
    await rig.wake();
    assert.equal(marches(rig.sent).length, 0, 'HOLD 不发车');
    // 8522 点信息应答改为手控 deferred（可断言在飞闸与两段查询）
    const queries = [];
    rig.env.secret.sendSecret = (cmd, data) => {
      rig.sent.push({ cmd, data });
      if (
        cmd === C.CMD_POINT_INFO &&
        ((data.x === 57 && data.y === 57) || (data.x === 58 && data.y === 55))
      ) {
        const d = deferred();
        queries.push({ data, d });
        return d.promise;
      }
      return Promise.resolve({ ok: false, code: 161 });
    };
    // 击飞 → 期间平台 (50,50) 被占（双平台皆无空闲）
    rig.base.marchState = 1;
    rig.base.targetPoint = { x: 315, y: 255 };
    await rig.wake();
    rig.eng.onTilePush({
      data: {
        pointInfos: [tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], C.ST_PLANE_MARCH, 0, 14)],
      },
    });
    rig.base.marchState = 2;
    rig.base.startPoint = { x: 315, y: 255 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.targetPoint = null;
    await rig.wake();
    assert.equal(marches(rig.sent).length, 0, '无空闲平台且战力未知：不直打本体');
    assert.equal(queries.length, 1, '发一笔 8522 查询最近候选战力');
    assert.deepEqual(queries[0].data, { x: 57, y: 57 }, '先查距 BOSS 最近的敌驻军点');
    assert.ok(
      rig.logs.some(
        (s) => s.includes('reason=return_weak_pending') && s.includes('querying point power 57,57'),
      ),
      '待查留痕',
    );
    let ph = rig.eng.debugState().phase;
    assert.equal(ph.returnPending, true, '回攻意图保留');
    assert.equal(ph.forcedToShop, '50,50>315,255', '强制位移账保留到回攻发出');
    assert.equal(ph.pointPower, 0);
    // 短重试拍：首查在飞 → 不得并发第二笔 8522
    await rig.step(C.tuning.driveForcedShopRetryMs);
    assert.equal(queries.length, 1, '在飞闸：首查未落地不发新查询');
    assert.equal(marches(rig.sent).length, 0);
    assert.equal(rig.eng.debugState().phase.pointPower, 0);
    // 首查落地：900 ≥ 800（不弱）→ 转查次近未知候选 (58,55)
    queries[0].d.resolve({ ok: true, code: 0, data: { teams: [{ power: 900 }] } });
    await flush();
    assert.equal(queries.length, 2, '首查落地后自动查下一个未知候选');
    assert.deepEqual(queries[1].data, { x: 58, y: 55 });
    assert.equal(marches(rig.sent).length, 0, '首查不弱：继续等下一候选结果');
    ph = rig.eng.debugState().phase;
    assert.equal(ph.pointPower, 1, '战力缓存 +1');
    assert.equal(ph.returnPending, true);
    assert.equal(ph.forcedToShop, '50,50>315,255');
    // 次查落地：300 < 800（弱）→ 派弱敌回落车 (58,55)
    queries[1].d.resolve({ ok: true, code: 0, data: { teams: [{ power: 300 }] } });
    await flush();
    let ms = marches(rig.sent);
    assert.equal(ms.length, 1, '弱敌回落恰派一笔 8521');
    assert.deepEqual(ms[0].data, { x: 58, y: 55 }, '选弱敌点 (58,55)，非强敌/异区/本体');
    assert.ok(
      rig.logs.some((s) => s.includes('goto return|(58,55) reason=return')),
      '弱敌回落发车留痕',
    );
    assert.ok(
      !rig.sent.some((s) => s.cmd === C.CMD_MARCH_MOVE && s.data.x === 55 && s.data.y === 55),
      '绝不从商店直打本体 (55,55)',
    );
    assert.ok(
      !rig.sent.some((s) => s.cmd === C.CMD_MARCH_MOVE && s.data.x === 56 && s.data.y === 55),
      '异区点 (56,55) 不选',
    );
    ph = rig.eng.debugState().phase;
    assert.equal(ph.forcedToShop, '');
    assert.equal(ph.toXY, '58,55');
    assert.equal(ph.toBoss, '55,55', '弱敌单仍以本体为目标（死 BOSS 可撤单）');
    // 落地弱敌点 → 采集被 BOSS 窗中断 → ② 回攻本体
    rig.base.startPoint = { x: 58, y: 55 };
    rig.base.pointType = C.PAB_RESOURCE;
    rig.base.marchState = 2;
    rig.base.targetPoint = null;
    await rig.wake();
    ms = marches(rig.sent);
    assert.equal(ms.length, 2, '弱敌点落地后补一笔回攻本体车');
    assert.deepEqual(ms[1].data, { x: 55, y: 55 });
    assert.ok(
      rig.logs.some((s) => s.includes('reason=boss_window')),
      '弱敌点采集被 BOSS 窗中断',
    );
    assert.ok(
      rig.logs.some((s) => s.includes('goto return|(55,55) reason=return')),
      '回攻本体留痕',
    );
    assert.equal(rig.eng.debugState().phase.toXY, '55,55');
  } finally {
    rig.eng.stop();
  }
});

// ── F4 无平台无弱敌：留在商店保留回攻意图，绝不直打本体 ────────────────────
test('F4 无空闲平台且无弱敌候选：留在商店保留回攻意图，绝不从商店直打本体', async (t) => {
  const rig = await boot(t, {
    base: {
      startPoint: { x: 50, y: 50 },
      pointType: C.PAB_BOSS_PLANE,
      members: [{ powerInfos: [{ power: 1000 }] }],
    },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [], C.ST_PLANE_MARCH, 0, 14),
      tile(55, 55, C.PAB_BOSS, [], C.ST_BOSS_FIGHTING, 0, 14),
      tile(315, 255, C.PAB_SHOP, [], 0, 0, 14),
      tile(58, 55, C.PAB_RESOURCE, [], 0, 0, 14), // 空点不是「杀过去」的目标
      tile(56, 55, C.PAB_RESOURCE, [{ uid: '444' }], 0, 0, 15), // 异区不选
    ],
  });
  try {
    rig.bossList.push(bossBody(55, 55, 9001));
    await rig.wake();
    assert.ok(
      rig.logs.some((s) => s.includes('reason=hold')),
      'HOLD 成立',
    );
    // 击飞 → 平台 (50,50) 被移除（墓碑 pt=0）
    rig.base.marchState = 1;
    rig.base.targetPoint = { x: 315, y: 255 };
    await rig.wake();
    rig.eng.onTilePush({ data: { pointInfos: [{ x: 50, y: 50, pointType: 0, m: {} }] } });
    rig.base.marchState = 2;
    rig.base.startPoint = { x: 315, y: 255 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.targetPoint = null;
    await rig.wake();
    assert.equal(marches(rig.sent).length, 0, '无平台无弱敌：不派任何 8521');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=return_weak_pending')),
      '待机留痕（保留回攻意图）',
    );
    assert.ok(
      !rig.logs.some((s) => s.includes('querying point power')),
      '无可查候选：不发 8522 查询',
    );
    assert.ok(!rig.logs.some((s) => s.includes('goto return|(55,55)')), '绝不从商店直打本体');
    let ph = rig.eng.debugState().phase;
    assert.equal(ph.returnPending, true, '回攻意图保持');
    assert.equal(ph.forcedToShop, '50,50>315,255');
    assert.equal(ph.pointPower, 0);
    // 多拍重试：仍停在商店等候选，不刷屏、不直打本体
    await rig.step(C.tuning.driveForcedShopRetryMs);
    await rig.step(C.tuning.driveForcedShopRetryMs);
    assert.equal(marches(rig.sent).length, 0, '重试拍仍不发车');
    ph = rig.eng.debugState().phase;
    assert.equal(ph.returnPending, true);
    assert.equal(ph.forcedToShop, '50,50>315,255');
    assert.equal(
      rig.logs.filter((s) => s.includes('reason=return_weak_pending')).length,
      1,
      '同点待机留痕去重（只报一次）',
    );
  } finally {
    rig.eng.stop();
  }
});

// ── F5 手动接管暂停位（问题 7.2）────────────────────────────────────────────
test('F5 手动接管：暂停位记账不关自动驾驶；到站/超窗自动恢复；cfg-off 清暂停位', async (t) => {
  const rig = await boot(t, {
    tiles: [
      tile(50, 50, C.PAB_TENT, [{ uid: '111' }]),
      tile(55, 50, C.PAB_RESOURCE, [], 0, 8), // 近距活井：日常链首选
    ],
  });
  try {
    await rig.wake();
    assert.equal(marches(rig.sent).length, 1, '首拍派一笔采井车');
    assert.deepEqual(marches(rig.sent)[0].data, { x: 55, y: 50 });
    // 用户手发 8521（非扩展下发）→ 手动接管
    rig.env.marchIntentMatch = () => false;
    rig.eng.onOwnMarch({ data: { x: 200, y: 200 }, ts: Date.now() });
    await flush();
    assert.ok(
      rig.logs.some((s) => s.includes('reason=manual_takeover') && s.includes('200,200')),
      '手动接管留痕',
    );
    let ph = rig.eng.debugState().phase;
    assert.equal(ph.toKind, '', '在途转向意图被清');
    assert.equal(ph.toXY, '');
    assert.equal(ph.manualPauseTo, '200,200');
    assert.equal(ph.manualPauseLeftMs, C.tuning.driveManualPauseMs, '暂停窗起算');
    assert.equal(rig.drive.enabled, true, '不得关掉自动驾驶勾选');
    assert.equal(rig.eng.debugState().lastBranch, 'manual-pause');
    assert.equal(marches(rig.sent).length, 1, '暂停中不发车');
    await rig.wake();
    assert.equal(rig.eng.debugState().lastBranch, 'manual-pause', '未到站未超窗：持续暂停');
    assert.equal(marches(rig.sent).length, 1);
    await rig.step(C.tuning.driveScanMs);
    assert.equal(
      rig.eng.debugState().phase.manualPauseLeftMs,
      C.tuning.driveManualPauseMs - C.tuning.driveScanMs,
      '暂停窗按拍递减',
    );
    assert.equal(marches(rig.sent).length, 1);
    // ① 出口一：到达手动目标 → 当拍恢复自动驾驶
    rig.base.startPoint = { x: 200, y: 200 };
    rig.base.pointType = C.PAB_TENT;
    rig.base.marchState = 2;
    await rig.wake();
    assert.ok(
      rig.logs.some(
        (s) =>
          s.includes('reason=manual_pause_arrived') &&
          s.includes('manual takeover pause ended (arrived)'),
      ),
      '到站恢复留痕',
    );
    ph = rig.eng.debugState().phase;
    assert.equal(ph.manualPauseLeftMs, 0);
    assert.equal(ph.manualPauseTo, '');
    // ② 出口二：超 driveManualPauseMs → 自动恢复
    rig.eng.onOwnMarch({ data: { x: 300, y: 300 }, ts: Date.now() });
    await flush();
    assert.equal(rig.eng.debugState().phase.manualPauseTo, '300,300', '二次接管重新起算');
    await rig.step(C.tuning.driveManualPauseMs + 100);
    assert.ok(
      rig.logs.some(
        (s) =>
          s.includes('reason=manual_pause_expired') &&
          s.includes('manual takeover pause ended (expired)'),
      ),
      '超窗恢复留痕',
    );
    ph = rig.eng.debugState().phase;
    assert.equal(ph.manualPauseLeftMs, 0);
    assert.equal(ph.manualPauseTo, '');
    // ③ 出口三：关档即清暂停位（重新勾选即恢复自动）
    rig.eng.onOwnMarch({ data: { x: 400, y: 400 }, ts: Date.now() });
    await flush();
    assert.equal(rig.eng.debugState().phase.manualPauseTo, '400,400');
    rig.drive.enabled = false;
    await rig.wake();
    ph = rig.eng.debugState().phase;
    assert.equal(ph.manualPauseLeftMs, 0);
    assert.equal(ph.manualPauseTo, '');
    assert.equal(rig.eng.debugState().lastBranch, 'cfg-off');
  } finally {
    rig.eng.stop();
  }
});

// ── F6 威胁拍 evade 8521 未发出 → 300ms 短重试（问题 6.1）──────────────────
test('F6 威胁拍 evade 8521 未发出：当拍不烧额度，按 driveThreatRetryMs 短重试补发', async (t) => {
  const rig = await boot(t, {
    base: { startPoint: { x: 50, y: 50 }, pointType: C.PAB_RESOURCE },
    tiles: [
      tile(50, 50, C.PAB_RESOURCE, [{ uid: '222' }], 0, 8), // 脚下敌方 UID → 警告验真
      tile(54, 50, C.PAB_TENT, []), // 逃袭落点
    ],
  });
  try {
    const realSend = rig.env.secret.sendMarch;
    let dropFirst = true;
    rig.env.secret.sendMarch = (x, y) => {
      if (dropFirst) {
        dropFirst = false;
        return null; // 模拟 8521 在飞/包被拒未上线（sendMarch 返回假值）
      }
      return realSend(x, y);
    };
    rig.eng.onWarnPush({ data: { num: 1 } });
    await flush();
    assert.equal(rig.eng.debugState().phase.threat, true, '警告验真置威胁');
    assert.equal(marches(rig.sent).length, 0, '首发未上线不等 5s 兜底拍');
    assert.equal(rig.eng.debugState().phase.toKind, '', '未发出不进 TO 相位');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=evade_unsent')),
      '未发出留痕',
    );
    // 短重试拍到点 → 补发成功
    await rig.step(C.tuning.driveThreatRetryMs);
    const ms = marches(rig.sent);
    assert.equal(ms.length, 1, '短重试拍补发一笔 evade');
    assert.deepEqual(ms[0].data, { x: 54, y: 50 }, '落点=就近营帐');
    assert.ok(
      rig.logs.some((s) => s.includes('goto evade|(54,50) reason=evade')),
      'evade 发车留痕',
    );
    assert.equal(rig.eng.debugState().phase.toKind, 'evade|(54,50)');
  } finally {
    rig.eng.stop();
  }
});

// ── F6b cycle pending→0：901 await 期间到威胁 → 当拍立即补扫 evade ──────────
test('F6b 威胁在 901 await 期间到达：本轮结束 pending→0 立即补扫，不等 5s 睡眠', async (t) => {
  const rig = await boot(t, {
    base: { startPoint: { x: 50, y: 50 }, pointType: C.PAB_TENT },
    tiles: [tile(50, 50, C.PAB_TENT, [{ uid: '222' }])], // 无邻近安全点 → 回退探索落点
  });
  try {
    const d = deferred();
    rig.env.secret.queryWorldView = () => d.promise;
    rig.eng.onArriveWake();
    await flush(); // 本轮卡在 #awaitView(50,50)
    rig.eng.onWarnPush({ data: { num: 1 } });
    await flush();
    assert.equal(rig.eng.debugState().phase.threat, true, '验真置威胁');
    assert.equal(marches(rig.sent).length, 0, '本轮尚未结束不抢发');
    d.resolve({ points: [], marches: [] });
    await flush();
    const ms = marches(rig.sent);
    assert.equal(ms.length, 1, '本轮一结束即补扫威胁块派 evade（不等 5s 睡眠）');
    assert.deepEqual(ms[0].data, { x: 62, y: 50 }, '回退探索落点（cur.x+driveExploreStep）');
    assert.ok(
      rig.logs.some((s) => s.includes('goto evade|(62,50) reason=evade')),
      'evade 发车留痕',
    );
    assert.ok(
      !rig.logs.some((s) => s.includes('reason=evade_unsent')),
      '不在飞：一次发出无未发留痕',
    );
    assert.equal(rig.eng.debugState().phase.toKind, 'evade|(62,50)');
  } finally {
    rig.eng.stop();
  }
});

// ── F7 avoidState（问题 6.5）+ 接线源码断言 ────────────────────────────────
test('F7 avoidState 各闸：BOSS 域避战档受击且可挪才 avoid；恢复常态即 null；接线源码在位', async (t) => {
  const rig = await boot(t, {
    drive: { bossEngage: 'evade' },
    base: { pointType: C.PAB_BOSS_PLANE, startPoint: { x: 50, y: 50 } },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], C.ST_PLANE_MARCH, 0, 14),
      tile(54, 50, C.PAB_TENT, [], 0, 0, 14),
    ],
  });
  try {
    assert.equal(rig.eng.avoidState(), null, '无威胁 → null');
    rig.eng.onWarnPush({ data: { num: 1 } });
    await flush();
    assert.equal(rig.eng.debugState().phase.threat, true, '验真置威胁');
    assert.deepEqual(
      rig.eng.avoidState(),
      { avoid: true, reason: 'threat', pt: C.PAB_BOSS_PLANE },
      'BOSS 平台避战档受击 → avoid',
    );
    rig.drive.bossEngage = 'stand';
    assert.equal(rig.eng.avoidState(), null, '硬刚档不避免攻');
    rig.drive.bossEngage = 'evade';
    assert.equal(rig.eng.avoidState().avoid, true);
    rig.env.secret.getPabController = () => ({
      myTeam: { group: 1 },
      capturingPetPos: { x: 50, y: 50 },
    });
    assert.equal(rig.eng.avoidState(), null, '拍宠中不避免攻（挪队丢捕获进度）');
    rig.env.secret.getPabController = () => ({ myTeam: { group: 1 }, capturingPetPos: null });
    assert.equal(rig.eng.avoidState().avoid, true);
    rig.drive.enabled = false;
    assert.equal(rig.eng.avoidState(), null, 'drive 关档不避免攻');
    rig.drive.enabled = true;
    rig.env.secret.isTeamLeader = () => false;
    assert.equal(rig.eng.avoidState(), null, '非队长不避免攻');
    rig.env.secret.isTeamLeader = () => true;
    rig.base.pointType = C.PAB_RESOURCE;
    assert.equal(rig.eng.avoidState(), null, '非 BOSS 域不避免攻（野外域不受此闸）');
    rig.base.pointType = C.PAB_BOSS_PLANE;
    assert.equal(rig.eng.avoidState().avoid, true);
    rig.eng.onWarnPush({ data: { num: 0 } });
    await flush();
    assert.equal(rig.eng.debugState().phase.threat, false, 'num=0 清威胁');
    assert.equal(rig.eng.avoidState(), null, '威胁解除恢复常态');
    // 接线源码断言（pilot → index.pilotAvoid → boss.js drive-avoid 闸）
    const idx = readFileSync(path.join(featDir, 'index.js'), 'utf8');
    assert.ok(idx.includes('pilotAvoid'), 'index.js 暴露 env.pilotAvoid');
    assert.ok(idx.includes('avoidState'), 'index.js 惰性读 pilot avoidState');
    const boss = readFileSync(path.join(featDir, 'boss.js'), 'utf8');
    assert.ok(boss.includes('drive-avoid'), 'boss.js 攻打档挂 drive-avoid 闸');
    assert.ok(boss.includes('pilot threat-evade pending'), '闸详情带避战上下文');
  } finally {
    rig.eng.stop();
  }
});
