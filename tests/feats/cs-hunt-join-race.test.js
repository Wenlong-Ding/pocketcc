// 夺宝奇兵组队引擎回归（2026-12-19 19 点场真机事故）：
//   1) 7522 申请被拒（ava_team_tips_011）后必须回收 #appliedTeamId，下一圈 7530 再命中同一支未满队时要再次申请；
//      受理成功后锁保留，快照滞后（applied=false）不重复申请同一队；
//   2) #finishHunt 必须先置 #waitHome 再 #clearTeam/#wake：END 推送同拍同步起的 tick 不得绕闸搜队/申请，
//      飞船到家解锁后才恢复找队。
import { test, mock, after } from 'node:test';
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

const MY_UID = '14179309129759';
const TARGET_UID = '15975738020146';
const TARGET_NAME = '書院✨如果✨';
const TEAM_ID = '4980362561169024002';
const SHIP_MARCH_ID = '504401';
const SERVER_SEC = 1797678000; // 2026-12-19 19:00:00 CST（周六第三场窗口内）
const dataCenterModule = { DATA: { ServerTime: SERVER_SEC, UserData: { UID: MY_UID } } };
let ctrlInstance = null;
class FakeCSHuntController {
  static getInstance() {
    return ctrlInstance;
  }
}
globalThis.__require = (name) => {
  if (name === 'DataCenter') return dataCenterModule;
  if (name === 'CSHuntController') return { CSHuntController: FakeCSHuntController };
  return null;
};
after(() => {
  delete globalThis.__require;
});

await import('../../extension/src/core/game-api.js');
const { TeamEngine } = await import('../../extension/src/feats/activity/cs-hunt/engine-team.js');
const {
  ACK_INFO,
  ACK_SEARCH_TEAM_LIST,
  CMD_PLAYER_INFO,
  FIELD_HUNT_INFO_CHANGE,
  FIELD_TEAM_CHANGE,
  HUNT_STATUS,
  REQ_INFO,
  REQ_SEARCH_TEAM_LIST,
  REQ_TEAM_APPLY_OR_CANCEL,
  TEAM_STATUS,
} = await import('../../extension/src/feats/activity/cs-hunt/constants.js');
const { bus } = await import('../../extension/src/core/bus.js');

const HOME_POLL_MS = 10000;
const ACTIVE_TICK_MS = 15000;
const TEAM_ROW = { id: TEAM_ID, uid: TARGET_UID, members: 4, maxMembers: 5, applied: false };

/**
 * 装配 TeamEngine 测试台：假控制器快照 + 假 net（记录全部发包）+ 捕获 push/resp 订阅。
 *   onWake 默认不自动起 tick（避免 21371/7501 落地时干扰布置），armWake() 后模拟 createCycle 空闲态同步起 tick。
 * @param {{applyResults?: Array<{code:number, reason?:string}>}} [opts]
 */
function buildHarness(opts = {}) {
  const sent = [];
  const applyResults = (opts.applyResults || [{ code: 0 }]).slice();
  const pushes = {};
  const resps = {};
  let tickPromise = null;
  let wakeArmed = false;
  let engine = null;
  ctrlInstance = {
    team: null,
    csHuntInfo: null,
    open: 1,
    huntCount: 2,
    lastRecoverTimeMill: 0,
    lastRound: false,
    isOpenCSTeamHunt: () => true,
  };
  const net = {
    isSending: () => false,
    sendGuarded: async (cmd) => {
      sent.push({ cmd });
      if (cmd === CMD_PLAYER_INFO) {
        return {
          ok: true,
          code: 0,
          data: { power: 19841539, playerInfo: JSON.stringify({ username: TARGET_NAME }) },
        };
      }
      if (cmd === REQ_SEARCH_TEAM_LIST) {
        return {
          ok: true,
          code: 0,
          data: {
            header: { s: 0 },
            [ACK_SEARCH_TEAM_LIST]: { team: [TEAM_ROW], applyNum: 0 },
          },
        };
      }
      if (cmd === REQ_TEAM_APPLY_OR_CANCEL) {
        const r = applyResults.length ? applyResults.shift() : { code: 0 };
        return {
          ok: r.code === 0,
          code: r.code,
          data: r.code === 0 ? { header: { s: 0 } } : { header: { s: r.code, d: r.reason } },
        };
      }
      return { ok: true, code: 0, data: { header: { s: 0 } } };
    },
  };
  const env = {
    alive: () => true,
    cfg: () => ({
      mode: 'helper',
      targetMemberNum: 5,
      rolePool: [{ uid: TARGET_UID, name: TARGET_NAME }],
      rejectOutsidePool: false,
      autoSwitchToHelper: false,
      useBeaconWhenShort: false,
      modeBySession: false,
    }),
    net: () => net,
    onWake: () => {
      if (!wakeArmed) return;
      tickPromise = engine.tick();
    },
  };
  engine = new TeamEngine(env);
  const ctx = {
    on: {
      push(cmd, fn) {
        (pushes[cmd] || (pushes[cmd] = [])).push(fn);
      },
      resp(cmd, fn) {
        (resps[cmd] || (resps[cmd] = [])).push(fn);
      },
    },
  };
  engine.start(ctx);
  // 7501 应答喂入时段表（open=1 且当前服务器时刻落在时段内）→ #gateActivity 放行
  for (const fn of resps[REQ_INFO] || []) {
    fn({
      data: {
        [ACK_INFO]: {
          open: 1,
          openTime: [{ beginMill: (SERVER_SEC - 600) * 1000, endMill: (SERVER_SEC + 600) * 1000 }],
        },
      },
    });
  }
  return {
    engine,
    sent,
    firePush(cmd, evData) {
      for (const fn of pushes[cmd] || []) fn({ data: evData });
    },
    armWake() {
      wakeArmed = true;
    },
    takeTick() {
      const p = tickPromise;
      tickPromise = null;
      return p;
    },
  };
}

test('7522 被拒（ava_team_tips_011）回收 #appliedTeamId：同队再命中仍会申请，受理后才保锁', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({
    applyResults: [{ code: 3, reason: 'ava_team_tips_011' }, { code: 0 }],
  });
  t.after(() => h.engine.stop());
  const applies = () => h.sent.filter((s) => s.cmd === REQ_TEAM_APPLY_OR_CANCEL);
  const searches = () => h.sent.filter((s) => s.cmd === REQ_SEARCH_TEAM_LIST);

  assert.equal(await h.engine.tick(), ACTIVE_TICK_MS);
  assert.equal(searches().length, 1);
  assert.equal(applies().length, 1, '首拍应命中 4/5 未满队并发起 7522');

  mock.timers.tick(16000);
  assert.equal(await h.engine.tick(), ACTIVE_TICK_MS);
  assert.equal(searches().length, 2);
  assert.equal(applies().length, 2, '7522 被拒后锁已回收，同队再次命中必须重发申请');

  mock.timers.tick(16000);
  await h.engine.tick();
  assert.equal(searches().length, 3);
  assert.equal(applies().length, 2, '7522 受理成功后锁保留，快照 applied=false 不重复申请同一队');
});

test('END 推送先置 #waitHome 再 #clearTeam/#wake：同拍 tick 不绕闸搜队，飞船到家解锁后再找队', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  const rawTeam = {
    id: TEAM_ID,
    uid: TARGET_UID,
    cfg: 1,
    status: TEAM_STATUS.HUNTING,
    treasureId: TEAM_ID,
    member: [
      { uid: TARGET_UID, power: 19841539, marchId: '0' },
      { uid: MY_UID, power: 48063926, marchId: SHIP_MARCH_ID },
    ],
  };
  h.firePush(21371, { [FIELD_TEAM_CHANGE]: { team: rawTeam } });
  // 飞船返程在途（10019 state=RETURNING）：回城闸的快照轮询据此判定「仍未到家散队」
  bus.emit('net.10019', {
    data: { marchInfo: { marchId: SHIP_MARCH_ID, marchType: 137, state: 3 } },
  });

  h.armWake(); // 模拟 createCycle 空闲态：此后 #wake 同步起一轮 tick
  h.firePush(21376, {
    [FIELD_HUNT_INFO_CHANGE]: { treasureId: TEAM_ID, status: HUNT_STATUS.END, round: 10 },
  });
  const firstTick = h.takeTick();
  assert.ok(firstTick, 'END 收口内的 #wake 应同步起一轮 tick');
  assert.equal(await firstTick, HOME_POLL_MS);
  assert.equal(h.sent.length, 0, 'END 后返程未散队窗口内不得发 630/7530/7522');

  // 到家边沿（10019 state=ARRIVED_HOME）→ 解除回城闸，下一轮找队入队
  bus.emit('net.10019', {
    data: { marchInfo: { marchId: SHIP_MARCH_ID, marchType: 137, state: 4 } },
  });
  const nextTick = h.takeTick();
  assert.ok(nextTick, '飞船到家应 #wake 起 tick');
  await nextTick;
  const applies = h.sent.filter((s) => s.cmd === REQ_TEAM_APPLY_OR_CANCEL);
  assert.equal(applies.length, 1, '回城闸解除后应命中未满队并发起 7522 申请');
});
