// 异能秘境 BOSS 攻打引擎专项回归（P1-2 区域闸前置 + 全拦去重退避、P2-3 not-arrived 边沿详情、drive-avoid 让闸）：
//   P1-2a 错区左上小BOSS 不得撑真 leftOpen 饿死本区右下目标：区域闸在 mode2 left-first 闸之前执行，
//         错区候选先剔除 → leftOpen=false → 本区右下目标放行并发 8521；
//   P1-2b 候选全被区域闸拦下：'no target passes area gate' 同候选集合只报一次，且本拍睡眠抬到
//         tuning.bossAreaBlockedScanMs（2s 兜底拍不空转、满 10s 才重扫，kick 仍即时重评）；
//   P2-3  not-arrived 闸详情按条件渲染：blocked 写 `!= ARRIVED(2)`、passed 写 `== ARRIVED(2)`，且只报边沿；
//   drive-avoid 让闸（问题 6.5）：pilot 威胁避战快照在身 → 停发攻打 8521，解除当拍恢复放行。
// 手法：mock env + node:test mock timers（同 secret-realm-reroute.test.js 范式），经 start() 真跑 createCycle；
//   瓦片在 start 之后再喂（start 会重置 #tiles），首拍 cfg-off 早退避开「喂料前空跑」。
// 桩化口径：先最小桩 window/document/chrome 再动态 import。
import { test } from 'node:test';
import assert from 'node:assert/strict';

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

const { BossEngine } = await import('../../extension/src/feats/activity/secret-realm/boss.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

/** 微任务全 flush（setImmediate 不被 mock，落在所有 .then 之后）。 */
const flush = () => new Promise((r) => setImmediate(r));

/** 与 createLog 同口径的 printf 展开（%s/%d），否则断言抓不到日志文案。 */
function mkLog(logs) {
  return (...a) => {
    let i = 1;
    logs.push(String(a[0]).replace(/%[sd]/g, () => String(a[i++])));
  };
}

/** 本场基准毫秒（>1e11：fightEndTime/stateEndTime 走毫秒绝对时刻口径）。 */
const FB = 1700000000000;

/** 10018 瓦片单点形态（m.esrId/state 可控；isFight=0、teams 空）。 */
const tile = (x, y, pt, esrId, state) => ({
  x,
  y,
  pointType: pt,
  m: { esrId, state, isFight: 0, teams: [] },
});

/** 21535 状态条目（state21 战斗窗未过）。 */
const bossEntry = (bossId, x, y) => ({
  pos: { x, y },
  state: C.ST_BOSS_FIGHTING,
  stateEndTime: FB + 600000,
  bossId,
});

/**
 * mock 底座：base/bossList 可变（模拟服务器权威现场），sent 记全部发包，roomCalls 记 ACL 重读次数。
 *   cfgBoss 缺省 enabled=false——首拍 cfg-off 早退，喂料后开档补拍。
 * @param {object} [over] {boss, base, bossList}
 */
function mkRig(over = {}) {
  const sent = [];
  const logs = [];
  const cfgBoss = Object.assign(
    {
      enabled: false,
      order: 'guard',
      maxRounds: 0,
      smallBossMode: 2,
      relocate: false,
      stone: false,
      progress: {},
    },
    over.boss || {},
  );
  const state = {
    base: Object.assign(
      {
        startPoint: { x: 10, y: 10 },
        pointType: C.PAB_BOSS_PLANE,
        marchState: 2,
        fightEndTime: FB,
        reviveNum: 0,
      },
      over.base || {},
    ),
    bossList: over.bossList || [],
    roomCalls: 0,
  };
  const push = mkLog(logs);
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => ({ boss: cfgBoss, drive: { enabled: false } }),
    secret: {
      getRoomBaseInfo: () => {
        state.roomCalls++;
        return state.base;
      },
      getNMarchState: () => ({ ARRIVED: 2 }),
      teamIsMooring: () => true,
      isTeamLeader: () => true,
      getBossBaseInfo: () => state.bossList,
      getBossGuardRewardInfo: () => [],
      getPabController: () => ({ capturingPetPos: null }),
      isSecretSending: () => false,
      sendMarch: (x, y) => {
        sent.push({ cmd: C.CMD_MARCH_MOVE, data: { x, y } });
        return Promise.resolve({ ok: true, code: 0 });
      },
      sendSecret: (cmd, data) => {
        sent.push({ cmd, data });
        return Promise.resolve({ ok: true, code: 0 });
      },
    },
    log: { info: push, debug: push, warn: push, error: push },
  };
  return { env, sent, logs, state, cfgBoss };
}

/** 起引擎：首拍 cfg-off 早退 → 喂瓦片 → 返回 wake()（kick 补拍）与 step(ms)（推进 mock 时钟）。 */
async function boot(t, over = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: FB });
  const rig = mkRig(over);
  const eng = new BossEngine(rig.env);
  eng.start({ on: { push() {} } });
  await flush();
  if (over.tiles && over.tiles.length) eng.onTilePush({ data: { pointInfos: over.tiles } });
  const wake = async () => {
    eng.onSceneWake();
    await flush();
  };
  const step = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  return Object.assign(rig, { eng, wake, step });
}

test('P1-2 区域闸前置：错区左上小BOSS 不撑真 leftOpen，本区右下目标不被顺序闸饿死', async (t) => {
  const rig = await boot(t, {
    tiles: [
      tile(10, 10, C.PAB_BOSS_PLANE, 21, C.ST_PLANE_MARCH),
      // 左上本体瓦片 esrId=99 ≠ 平台 21 → 强闸拦下；右下本体无瓦片（区域未知 → 试探放行）
      tile(175, 177, C.PAB_BOSS_GUARD, 99, C.ST_BOSS_FIGHTING),
    ],
    bossList: [bossEntry(9001, 175, 177), bossEntry(9002, 230, 234)],
    boss: { smallBossMode: 2 },
  });
  try {
    rig.cfgBoss.enabled = true;
    await rig.wake();
    const ms = rig.sent.filter((s) => s.cmd === C.CMD_MARCH_MOVE);
    assert.equal(ms.length, 1, '恰发一笔攻打 8521');
    assert.deepEqual(
      ms[0].data,
      { x: 230, y: 234 },
      '错区左上被区域闸前置剔除 → leftOpen=false → 本区右下放行（旧序会被饿死）',
    );
    assert.ok(
      rig.logs.some((s) => s.includes('send 8521') && s.includes('boss9002@(230,234)')),
      '发车留痕命中右下目标',
    );
    assert.ok(
      !rig.logs.some((s) => s.includes('no target passes area gate')),
      '存在可打目标不得报全拦',
    );
  } finally {
    rig.eng.stop();
  }
});

test('P1-2 全拦退避去重：候选全被区域闸拦下 → 只报一次，2s 兜底拍不空转、满 10s 才重扫', async (t) => {
  const rig = await boot(t, {
    tiles: [
      tile(10, 10, C.PAB_BOSS_PLANE, 21, C.ST_PLANE_MARCH),
      tile(175, 177, C.PAB_BOSS_GUARD, 99, C.ST_BOSS_FIGHTING),
      tile(230, 234, C.PAB_BOSS_GUARD, 99, C.ST_BOSS_FIGHTING),
    ],
    bossList: [bossEntry(9001, 175, 177), bossEntry(9002, 230, 234)],
    boss: { smallBossMode: 2 },
  });
  try {
    rig.cfgBoss.enabled = true;
    await rig.wake();
    const n1 = rig.state.roomCalls;
    const noArea = () => rig.logs.filter((s) => s.includes('no target passes area gate')).length;
    assert.equal(noArea(), 1, '全拦首拍应报一次');
    assert.ok(
      rig.logs.some((s) => s.includes('platEsr=21') && s.includes('9001@') && s.includes('9002@')),
      '日志带当前平台 esrId 与候选列表',
    );
    assert.equal(rig.sent.filter((s) => s.cmd === C.CMD_MARCH_MOVE).length, 0, '错区不发 8521');
    // 2s 兜底拍到点：本拍睡眠已抬到 10s → 不得空转重读现场
    await rig.step(C.tuning.bossScanMs);
    assert.equal(rig.state.roomCalls, n1, '退避期内 2s 兜底拍不得重扫');
    // 补足到 10s：到点唤醒重扫一次，同候选集合去重不重复打印
    await rig.step(C.tuning.bossAreaBlockedScanMs - C.tuning.bossScanMs);
    assert.ok(rig.state.roomCalls > n1, '满 10s 退避后恢复重扫');
    assert.equal(noArea(), 1, '同候选集合去重：重扫不再重复打印');
    // 推送唤醒：立即重评但仍不刷屏、不发包
    const n2 = rig.state.roomCalls;
    await rig.wake();
    await rig.wake();
    assert.ok(rig.state.roomCalls > n2, 'kick 立即重评（状态一变即醒）');
    assert.equal(noArea(), 1, '重复 kick 同样去重');
    assert.equal(rig.sent.filter((s) => s.cmd === C.CMD_MARCH_MOVE).length, 0, '错区始终不发 8521');
  } finally {
    rig.eng.stop();
  }
});

test('P2-3 not-arrived 闸详情条件渲染：blocked 写 != ARRIVED(2)、passed 写 == ARRIVED(2)', async (t) => {
  const rig = await boot(t, {
    base: { marchState: 1, pointType: C.PAB_BOSS_PLANE },
  });
  try {
    rig.cfgBoss.enabled = true;
    await rig.wake();
    assert.ok(
      rig.logs.includes(
        'boss: gate[not-arrived] blocked, skip this tick. marchState=1 != ARRIVED(2)',
      ),
      '未到位边沿应带 != ARRIVED(2) 详情',
    );
    rig.state.base.marchState = 2;
    await rig.wake();
    assert.ok(
      rig.logs.includes('boss: gate[not-arrived] passed. marchState=2 == ARRIVED(2)'),
      '恢复到位边沿应带 == ARRIVED(2) 详情',
    );
    // 边沿语义：持续在位不重复打印 passed
    await rig.wake();
    assert.equal(
      rig.logs.filter((s) => s.startsWith('boss: gate[not-arrived] passed.')).length,
      1,
      '持续在位不重复打印 passed',
    );
    assert.equal(
      rig.sent.filter((s) => s.cmd === C.CMD_MARCH_MOVE).length,
      0,
      '无 bossList 不发包',
    );
  } finally {
    rig.eng.stop();
  }
});

test('drive-avoid 让闸：pilot 威胁避战快照在身 → 停发攻打 8521；解除后恢复放行', async (t) => {
  const rig = await boot(t, {
    tiles: [
      tile(10, 10, C.PAB_BOSS_PLANE, 21, C.ST_PLANE_MARCH),
      tile(175, 177, C.PAB_BOSS_GUARD, 99, C.ST_BOSS_FIGHTING),
    ],
    bossList: [bossEntry(9001, 175, 177), bossEntry(9002, 230, 234)],
    boss: { smallBossMode: 2 },
  });
  try {
    const ms = () => rig.sent.filter((s) => s.cmd === C.CMD_MARCH_MOVE);
    rig.env.cfg = () => ({ boss: rig.cfgBoss, drive: { enabled: true } });
    rig.env.pilotAvoid = () => ({ avoid: true, reason: 'threat', pt: C.PAB_BOSS_PLANE });
    rig.cfgBoss.enabled = true;
    await rig.wake();
    assert.equal(ms().length, 0, '避战快照在身：攻打 8521 让位 pilot 逃生');
    assert.ok(
      rig.logs.includes(
        'boss: gate[drive-avoid] blocked, skip this tick. pilot threat-evade pending: threat pt=176',
      ),
      'blocked 边沿带快照理由与点型',
    );
    assert.ok(!rig.logs.some((s) => s.includes('send 8521')), '让位期间不得发攻打');
    rig.env.pilotAvoid = () => null;
    await rig.wake();
    assert.ok(
      rig.logs.includes('boss: gate[drive-avoid] passed. pilot threat-evade pending: - pt=0'),
      '解除后 passed 边沿',
    );
    assert.equal(ms().length, 1, '让位解除当拍恢复攻打');
    assert.deepEqual(ms()[0].data, { x: 230, y: 234 });
    assert.ok(rig.logs.some((s) => s.includes('send 8521') && s.includes('boss9002@(230,234)')));
  } finally {
    rig.eng.stop();
  }
});
