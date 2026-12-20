// 夺宝奇兵 FlowEngine 策略回归：P0.2 强制刷新背包、P1.3 同回合重复白名单、P1.4 pending 计数/急救前置判据、
// P1.5 战力回退与次数盾按规模补足、P1.6 日志格式化、P2.7 玩家幸运池不改写、P2.8 pickSkill 重复/溢出剪枝。
import { test, after } from 'node:test';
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
const SERVER_SEC = 1797534000;
const TREASURE_ID = '4978057432558363651';
const dataCenterModule = {
  DATA: {
    ServerTime: SERVER_SEC,
    UserData: { UID: MY_UID },
  },
};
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
const { FlowEngine } = await import('../../extension/src/feats/activity/cs-hunt/engine-flow.js');
const {
  HUNT_STATUS,
  REQ_EVENT_PICK_SKILL,
  REQ_EVENT_ROLL_DICE,
  REQ_FIELD,
  REQ_GET_MARCH_INFOS,
  REQ_HUNT_INFO,
  REQ_SKILL_BACKPACK_OPEN,
  REQ_SKILL_USE,
  ROUND_MAX,
  SKILL_AID,
  SKILL_COPY,
  SKILL_FLASH,
  SKILL_LUCKY,
  SKILL_PROTECT_REWARD,
  SKILL_SHIELD_BATTLE,
  SKILL_SHIELD_ROUND,
  SKILL_STEALTH,
} = await import('../../extension/src/feats/activity/cs-hunt/constants.js');

const BASE_TEAM = {
  id: TREASURE_ID,
  treasureId: TREASURE_ID,
  maxMemberPower: 1000,
};
const BASE_CFG = { mode: 'main', targetMemberNum: 5, skillPool: [], luckyRewards: {} };

function setCtrl(round, status, tInfo) {
  ctrlInstance = {
    team: {
      id: TREASURE_ID,
      treasureId: TREASURE_ID,
      member: [{ uid: MY_UID, power: 1000 }],
    },
    csHuntInfo: {
      treasureId: TREASURE_ID,
      round,
      status,
      tInfo: tInfo || { sid: 3333, x: 100, y: 200 },
      eventInfo: null,
    },
    open: 1,
    huntCount: 1,
    lastRecoverTimeMill: 0,
    lastRound: false,
    isOpenCSTeamHunt: () => true,
  };
}

function skillState(init) {
  const o = init || {};
  const toMap = (obj) => {
    const m = new Map();
    Object.keys(obj || {}).forEach((k) => m.set(Number(k), Number(obj[k])));
    return m;
  };
  return {
    personal: toMap(o.personal),
    team: toMap(o.team),
    pending: Array.isArray(o.pending) ? o.pending.slice() : [],
  };
}

function listOf(map) {
  const out = [];
  map.forEach((cnt, id) => {
    for (let i = 0; i < cnt; i++) out.push({ skillSpecId: id });
  });
  return out;
}

function backpackOf(state) {
  return {
    personalSkillInfoList: listOf(state.personal),
    teamSkillInfoList: listOf(state.team),
    skillPendingEffectInfoList: state.pending.map((id) => ({ skillSpecId: id })),
  };
}

function consumeSkill(state, inner, pendingOnUse) {
  const id = Number(inner.skillSpecId);
  if ((state.personal.get(id) || 0) > 0) {
    state.personal.set(id, state.personal.get(id) - 1);
  } else if ((state.team.get(id) || 0) > 0) {
    state.team.set(id, state.team.get(id) - 1);
  }
  if (pendingOnUse) pendingOnUse(id, state);
  else state.pending.push(id);
}

function makeFlowHost(opts) {
  const o = opts || {};
  const state = o.state || skillState();
  const calls = [];
  const cfg = o.cfg || BASE_CFG;
  const team = o.team || BASE_TEAM;
  const openField = REQ_FIELD[REQ_SKILL_BACKPACK_OPEN];
  const useField = REQ_FIELD[REQ_SKILL_USE];
  const marchField = REQ_FIELD[REQ_GET_MARCH_INFOS];
  const host = {
    alive: () => true,
    cfg: () => cfg,
    team: () => team,
    isLeader: () => o.isLeader !== false,
    sendPB: async (cmd, inner, label) => {
      calls.push({ cmd, inner, label });
      if (cmd === REQ_SKILL_BACKPACK_OPEN) {
        if (o.backpackOpen) return o.backpackOpen(calls, state);
        return {
          ok: true,
          code: 0,
          payload: { [openField]: { skillBackpack: backpackOf(state) } },
        };
      }
      if (cmd === REQ_SKILL_USE) {
        consumeSkill(state, inner, o.pendingOnUse);
        return {
          ok: true,
          code: 0,
          payload: {
            [useField]: {
              skillSpecId: inner.skillSpecId,
              skillBackpack: backpackOf(state),
            },
          },
        };
      }
      if (cmd === REQ_GET_MARCH_INFOS) {
        if (o.marchInfos) return o.marchInfos(Number(inner.type), inner, calls);
        return { ok: true, code: 0, payload: { [marchField]: { marchInfos: [] } } };
      }
      if (o.onSend) {
        const r = await o.onSend(cmd, inner, label, calls);
        if (r !== undefined) return r;
      }
      return { ok: true, code: 0, payload: {} };
    },
    onWake: () => {},
    chat: { send: async () => ({ ok: true }), normalize: () => null },
  };
  if (o.worldMarches) host.worldMarches = o.worldMarches;
  if (o.playerPower) host.playerPower = o.playerPower;
  return { host, calls, state };
}

function marchAck(list) {
  const field = REQ_FIELD[REQ_GET_MARCH_INFOS];
  return {
    ok: true,
    code: 0,
    payload: { [field]: { marchInfos: list || [] } },
  };
}

async function captureLogs(fn) {
  const lines = [];
  const orig = {
    info: console.info,
    debug: console.debug,
    warn: console.warn,
    error: console.error,
  };
  const cap = (...args) => lines.push(args.map(String).join(' '));
  console.info = cap;
  console.debug = cap;
  console.warn = cap;
  console.error = cap;
  try {
    await fn();
  } finally {
    Object.assign(console, orig);
  }
  return lines;
}

function usesOf(calls) {
  return calls.filter((c) => c.cmd === REQ_SKILL_USE);
}

test('P0.2 预警式防御强敌到来强制刷新已缓存背包、按新持有选隐形，且大数战力日志不截断', async () => {
  setCtrl(1, HUNT_STATUS.WAIT);
  const state = skillState({ team: { [SKILL_FLASH]: 1 } });
  let enemy = [];
  const enemyMarch = {
    marchId: 'm-warn-1',
    uid: '12838661689164',
    marchType: 138,
    state: 1,
    target: { tx: 100, ty: 200 },
    marchArrive: String(SERVER_SEC * 1000 + 30000),
  };
  const { host, calls } = makeFlowHost({
    state,
    worldMarches: async () => enemy,
    playerPower: async () => 5e36,
  });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.WAIT, round: 1, eventInfo: null });
  await flow.tick();
  const opensAfterLoad = calls.filter((c) => c.cmd === REQ_SKILL_BACKPACK_OPEN).length;
  assert.equal(opensAfterLoad, 1, '首拍应只拉一次 7550 落地缓存');

  state.team.set(SKILL_STEALTH, 1);
  enemy = [enemyMarch];
  const realNow = Date.now;
  let logs;
  try {
    Date.now = () => realNow() + 10000;
    logs = await captureLogs(() => flow.tick());
  } finally {
    Date.now = realNow;
  }

  const opens = calls.filter((c) => c.cmd === REQ_SKILL_BACKPACK_OPEN).length;
  assert.ok(opens >= 2, '强敌预警必须 force 重拉 7550，不能吃旧缓存');
  const uses = usesOf(calls);
  assert.equal(uses.length, 1);
  assert.equal(uses[0].inner.skillSpecId, SKILL_STEALTH);
  assert.ok(
    logs.some((l) => l.includes('enemyPower=5e+36') && l.includes('myMax=1000')),
    'warn-defense 大数战力应按 %s 原样打印，不能被 %d 截成 5',
  );
});

test('P0.2 来袭保命 force 重拉 7550，陈旧缓存不会漏掉新持有的次数盾', async () => {
  setCtrl(1, HUNT_STATUS.WAIT);
  const state = skillState({ team: { 1: 1 } });
  const { host, calls } = makeFlowHost({ state });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.WAIT, round: 1, eventInfo: null });
  await flow.tick();
  assert.equal(calls.filter((c) => c.cmd === REQ_SKILL_BACKPACK_OPEN).length, 1, '首拍加载旧缓存');

  state.team.set(SKILL_SHIELD_BATTLE, 1);
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 1, playerInfos: [] });
  await flow.tick();

  assert.ok(
    calls.filter((c) => c.cmd === REQ_SKILL_BACKPACK_OPEN).length >= 2,
    '来袭保命必须 force 重拉 7550',
  );
  const uses = usesOf(calls);
  assert.equal(uses.length, 1);
  assert.equal(uses[0].inner.skillSpecId, SKILL_SHIELD_BATTLE);
});

test('P1.3 来袭保命同回合：铜墙铁壁(2)只施一次，pending 为空也不能连发', async () => {
  setCtrl(5, HUNT_STATUS.MARCHING);
  const state = skillState({ team: { [SKILL_SHIELD_ROUND]: 2 } });
  const { host, calls } = makeFlowHost({
    state,
    pendingOnUse: () => {},
  });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.MARCHING, round: 5, eventInfo: null });

  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 1, playerInfos: [] });
  await flow.tick();
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 1, playerInfos: [] });
  await flow.tick();

  const uses = usesOf(calls);
  assert.equal(uses.length, 1, '2 同回合成功一次后必须被 usedInRound 拦截');
  assert.equal(uses[0].inner.skillSpecId, SKILL_SHIELD_ROUND);
});

test('P1.3 来袭保命同回合：毫发难伤(26)按来袭规模可连补多张', async () => {
  setCtrl(5, HUNT_STATUS.MARCHING);
  const state = skillState({ team: { [SKILL_SHIELD_BATTLE]: 2 } });
  const { host, calls } = makeFlowHost({ state });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.MARCHING, round: 5, eventInfo: null });

  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 2, playerInfos: [] });
  await flow.tick();
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 2, playerInfos: [] });
  await flow.tick();
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 2, playerInfos: [] });
  await flow.tick();

  const uses = usesOf(calls);
  assert.equal(uses.length, 2, '两次预警两次 26，pending 计数到 2 后第三次不再烧');
  assert.deepEqual(
    uses.map((c) => c.inner.skillSpecId),
    [SKILL_SHIELD_BATTLE, SKILL_SHIELD_BATTLE],
  );
  assert.deepEqual(state.pending, [SKILL_SHIELD_BATTLE, SKILL_SHIELD_BATTLE]);
});

test('P1.3 来袭保命末回合(r10)：动态隐形(10) pending 不含自身仍可同回合连发两张', async () => {
  setCtrl(ROUND_MAX, HUNT_STATUS.MARCHING);
  const state = skillState({ team: { [SKILL_STEALTH]: 2 } });
  const { host, calls } = makeFlowHost({
    state,
    pendingOnUse: () => {},
  });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.MARCHING, round: ROUND_MAX, eventInfo: null });

  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 1, playerInfos: [] });
  await flow.tick();
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 1, playerInfos: [] });
  await flow.tick();

  const uses = usesOf(calls);
  assert.equal(uses.length, 2, '10 在 r10 可重复且不受 done/usedInRound 拦截');
  assert.deepEqual(
    uses.map((c) => c.inner.skillSpecId),
    [SKILL_STEALTH, SKILL_STEALTH],
  );
});

test('P1.3/P1.6 末回合清空：10/26 连发耗尽，2/11 同回合只发一次并留 leftover 日志', async () => {
  setCtrl(ROUND_MAX, HUNT_STATUS.EVENT);
  const state = skillState({
    team: {
      [SKILL_SHIELD_ROUND]: 2,
      [SKILL_STEALTH]: 2,
      [SKILL_FLASH]: 2,
      [SKILL_SHIELD_BATTLE]: 2,
    },
  });
  const { host, calls } = makeFlowHost({
    state,
    pendingOnUse: (id, st) => {
      if (id === SKILL_STEALTH || id === SKILL_SHIELD_BATTLE) st.pending.push(id);
    },
  });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.EVENT, round: ROUND_MAX, eventInfo: null });
  const logs = await captureLogs(() => flow.tick());

  const uses = usesOf(calls);
  assert.deepEqual(
    uses.map((c) => c.inner.skillSpecId),
    [
      SKILL_SHIELD_ROUND,
      SKILL_STEALTH,
      SKILL_STEALTH,
      SKILL_FLASH,
      SKILL_SHIELD_BATTLE,
      SKILL_SHIELD_BATTLE,
    ],
    '2/11 各一次；10/26 各两次耗尽',
  );
  const leftover = logs.find((l) => l.includes('last-round-flush: leftover'));
  assert.ok(leftover, '应输出 leftover 日志');
  assert.ok(leftover.includes('铜墙铁壁(2)x1:same-round-once'));
  assert.ok(leftover.includes('自由闪现(11)x1:same-round-once'));
  assert.ok(
    logs.every((l) => !l.includes('%j')),
    '日志不应残留未支持的 %j 占位',
  );
});

test('P1.4 来袭保命 pending 计数覆盖（11 + 26x2 >= raidSize2）时不再烧增益兜底', async () => {
  setCtrl(5, HUNT_STATUS.MARCHING);
  const state = skillState({
    personal: { 1: 1, [SKILL_AID]: 1 },
    pending: [SKILL_FLASH, SKILL_SHIELD_BATTLE, SKILL_SHIELD_BATTLE],
  });
  const { host, calls } = makeFlowHost({ state });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.MARCHING, round: 5, eventInfo: null });
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 2, playerInfos: [] });
  const logs = await captureLogs(() => flow.tick());

  assert.equal(usesOf(calls).length, 0, '已覆盖时不应再消耗任何自保/增益技');
  assert.ok(logs.some((l) => l.includes('raid-defense: already covered')));
});

test('P1.4/P1.5 战前急救：侦察成功无伤兵不发 27；侦察失败 fail-open 裸发；有伤兵带 tarUid', async () => {
  const runCase = async (mine, enemy, ackOverride) => {
    setCtrl(5, HUNT_STATUS.FIGHT);
    const state = skillState({ personal: { [SKILL_AID]: 1 } });
    const { host, calls } = makeFlowHost({
      state,
      marchInfos: (type) => {
        if (ackOverride) return ackOverride;
        return type === 1 ? marchAck(mine) : marchAck(enemy);
      },
    });
    const flow = new FlowEngine(host);
    flow.onHuntInfo({ status: HUNT_STATUS.FIGHT, round: 5, eventInfo: null });
    flow.onRaid({ treasureId: TREASURE_ID, marchSize: 1, playerInfos: [] });
    const logs = await captureLogs(() => flow.tick());
    return { uses: usesOf(calls), logs };
  };

  const noDamage = await runCase(
    [{ uid: MY_UID, armyPower: 100, maxArmyPower: 100 }],
    [{ uid: 'e1', armyPower: 100, maxArmyPower: 100 }],
  );
  assert.equal(noDamage.uses.length, 0, '侦察成功且无伤兵不发急救');
  assert.ok(noDamage.logs.some((l) => l.includes('battle-aid: recon ok and no damaged troop')));

  const failOpen = await runCase([], [], { ok: true, code: 0, payload: {} });
  assert.equal(failOpen.uses.length, 1);
  assert.equal(failOpen.uses[0].inner.skillSpecId, SKILL_AID);
  assert.equal(failOpen.uses[0].inner.tarUid == null, true, '侦察失败 fail-open 不带 tarUid');

  const targeted = await runCase(
    [{ uid: MY_UID, armyPower: 80, maxArmyPower: 100 }],
    [{ uid: 'e1', armyPower: 100, maxArmyPower: 100 }],
  );
  assert.equal(targeted.uses.length, 1);
  assert.equal(targeted.uses[0].inner.skillSpecId, SKILL_AID);
  assert.equal(Number(targeted.uses[0].inner.tarUid), Number(MY_UID));
});

test('P1.5 敌侧缺 armyPower 时按 maxArmyPower 排序，弱敌不误触碾压垫盾', async () => {
  setCtrl(5, HUNT_STATUS.FIGHT);
  const state = skillState({ team: { [SKILL_SHIELD_BATTLE]: 1 } });
  const { host, calls } = makeFlowHost({
    state,
    marchInfos: (type) =>
      type === 1
        ? marchAck([{ uid: MY_UID, armyPower: 200, maxArmyPower: 200 }])
        : marchAck([
            { uid: 'e-strong', maxArmyPower: 1000 },
            { uid: 'e-weak', maxArmyPower: 100 },
          ]),
  });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.FIGHT, round: 5, eventInfo: null });
  const realNow = Date.now;
  const baseNow = realNow();
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 2, playerInfos: [] });
  try {
    Date.now = () => baseNow + 60000;
    await flow.tick();
  } finally {
    Date.now = realNow;
  }
  assert.equal(usesOf(calls).length, 0, '最弱敌满员 100×1.3 不压过 200，不应垫 26');
});

test('P1.5 次数盾按来袭规模补足：enemyCount=2 时连补两张 26 且 pending 达 2 后收手', async () => {
  setCtrl(5, HUNT_STATUS.FIGHT);
  const state = skillState({ team: { [SKILL_SHIELD_BATTLE]: 2 } });
  const enemy = [
    { uid: 'e1', armyPower: 1000, maxArmyPower: 1000 },
    { uid: 'e2', armyPower: 1000, maxArmyPower: 1000 },
  ];
  const { host, calls } = makeFlowHost({
    state,
    marchInfos: (type) =>
      type === 1 ? marchAck([{ uid: MY_UID, armyPower: 100, maxArmyPower: 100 }]) : marchAck(enemy),
  });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.FIGHT, round: 5, eventInfo: null });
  const realNow = Date.now;
  const baseNow = realNow();
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 2, playerInfos: [] });
  Date.now = () => baseNow + 60000;
  try {
    await flow.tick();
    await flow.tick();
    await flow.tick();
  } finally {
    Date.now = realNow;
  }

  const shieldUses = usesOf(calls).filter((c) => c.inner.skillSpecId === SKILL_SHIELD_BATTLE);
  assert.equal(shieldUses.length, 2, '两张 26 补足 2 道来袭后不再多发');
  assert.equal(shieldUses[0].label, 'raid-crush-shield');
  assert.deepEqual(state.pending, [SKILL_SHIELD_BATTLE, SKILL_SHIELD_BATTLE]);
});

test('P2.8/P1.6 pickSkill：r9 持有 2:1 时候选 2 被剪掉，改选池内 17 且日志无 %j', async () => {
  setCtrl(9, HUNT_STATUS.EVENT);
  const state = skillState({ team: { [SKILL_SHIELD_ROUND]: 1 } });
  const cfg = {
    mode: 'main',
    targetMemberNum: 5,
    skillPool: [SKILL_SHIELD_ROUND, SKILL_PROTECT_REWARD, 23],
    luckyRewards: {},
  };
  const { host, calls } = makeFlowHost({ state, cfg });
  const flow = new FlowEngine(host);
  const ei = {
    round: 9,
    status: 'event',
    eventSpecId: 400401,
    eventPickSkillInfo: { skillSpecIdList: [SKILL_SHIELD_ROUND, 17, 23] },
  };
  flow.onHuntInfo({ status: HUNT_STATUS.EVENT, round: 9, eventInfo: ei });
  const logs = await captureLogs(() => flow.tick());

  const picks = calls.filter((c) => c.cmd === REQ_EVENT_PICK_SKILL);
  assert.equal(picks.length, 1);
  assert.equal(picks[0].inner.pos, 2, '应跳过重复溢出的 2，选位 2（安全锁定 17）');
  assert.ok(logs.some((l) => l.includes('pruned-duplicate/overflow')));
  const decision = logs.find((l) => l.includes('pick-skill round=9: candidates[2,17,23]'));
  assert.ok(decision, '应输出完整 pick-skill 决策日志');
  assert.ok(decision.includes('pos=2(安全锁定)'));
  assert.ok(decision.includes('pool=[2,17,23]'));
  assert.ok(decision.includes('exclude=[2]'));
  assert.ok(logs.every((l) => !l.includes('%j')));
});

test('P2.8 pickSkill：候选全为重复溢出项时留痕并兜底不空选', async () => {
  setCtrl(9, HUNT_STATUS.EVENT);
  const state = skillState({ team: { [SKILL_SHIELD_ROUND]: 1 } });
  const cfg = {
    mode: 'main',
    targetMemberNum: 5,
    skillPool: [SKILL_SHIELD_ROUND],
    luckyRewards: {},
  };
  const { host, calls } = makeFlowHost({ state, cfg });
  const flow = new FlowEngine(host);
  const ei = {
    round: 9,
    status: 'event',
    eventSpecId: 400401,
    eventPickSkillInfo: { skillSpecIdList: [SKILL_SHIELD_ROUND] },
  };
  flow.onHuntInfo({ status: HUNT_STATUS.EVENT, round: 9, eventInfo: ei });
  const logs = await captureLogs(() => flow.tick());

  const picks = calls.filter((c) => c.cmd === REQ_EVENT_PICK_SKILL);
  assert.equal(picks.length, 1);
  assert.equal(picks[0].inner.pos, 1, '全剪时仍不留空，兜底选唯一候选');
  assert.ok(logs.some((l) => l.includes('all candidates pruned/duplicate')));
  assert.ok(logs.every((l) => !l.includes('%j')));
});

test('P2.7 幸运奖励池尊重玩家勾选：未命中池时不发 18、不改写 luckyRewards，并留 skipped 日志', async () => {
  setCtrl(5, HUNT_STATUS.EVENT);
  const state = skillState({ personal: { [SKILL_LUCKY]: 1 } });
  const cfg = {
    mode: 'main',
    targetMemberNum: 5,
    skillPool: [],
    luckyRewards: { rollDice: [820017] },
  };
  const cfgSnapshot = JSON.parse(JSON.stringify(cfg));
  const { host, calls } = makeFlowHost({ state, cfg });
  const flow = new FlowEngine(host);
  const ei = {
    round: 5,
    status: 'event',
    eventSpecId: 400201,
    eventRollDiceInfo: {
      memberList: [],
      winRewardResult: { items: [{ itemId: 10000015, itemCount: 1 }] },
    },
  };
  flow.onHuntInfo({ status: HUNT_STATUS.EVENT, round: 5, eventInfo: ei });
  const logs = await captureLogs(() => flow.tick());

  const uses = usesOf(calls);
  assert.equal(uses.length, 0, '奖励未命中玩家勾选池，不应使用幸运 18');
  assert.deepEqual(JSON.parse(JSON.stringify(cfg)), cfgSnapshot, '不得改写玩家 luckyRewards');
  assert.ok(
    calls.some((c) => c.cmd === REQ_EVENT_ROLL_DICE),
    '掷骰本体仍应发出',
  );
  assert.ok(
    logs.some((l) =>
      l.includes(
        'lucky-x2 skipped (roll-dice-reward): rolled[10000015] not in checked pool [820017]',
      ),
    ),
  );
  assert.ok(calls.some((c) => c.cmd === REQ_HUNT_INFO) === false, 'EVENT 阶段不应补拉 7531');
});

test('P2.8 pickSkill：r9 已持 1 张幸运时按 held+1+round>10 剪掉候选 18，不选第二张', async () => {
  setCtrl(9, HUNT_STATUS.EVENT);
  const state = skillState({ personal: { [SKILL_LUCKY]: 1 } });
  const cfg = {
    mode: 'main',
    targetMemberNum: 5,
    skillPool: [
      SKILL_LUCKY,
      9,
      22,
      10,
      26,
      2,
      11,
      24,
      23,
      1,
      3,
      12,
      SKILL_PROTECT_REWARD,
      19,
      27,
      28,
    ],
    luckyRewards: {},
  };
  const { host, calls } = makeFlowHost({ state, cfg });
  const flow = new FlowEngine(host);
  const ei = {
    round: 9,
    status: 'event',
    eventSpecId: 400401,
    eventPickSkillInfo: { skillSpecIdList: [SKILL_LUCKY, SKILL_PROTECT_REWARD, 25] },
  };
  flow.onHuntInfo({ status: HUNT_STATUS.EVENT, round: 9, eventInfo: ei });
  const logs = await captureLogs(() => flow.tick());

  const picks = calls.filter((c) => c.cmd === REQ_EVENT_PICK_SKILL);
  assert.equal(picks.length, 1);
  assert.equal(picks[0].inner.pos, 3, '18 被剪后命中池内 25（百战不倒族），不再拿第二张幸运');
  assert.ok(
    logs.some((l) => l.includes('pruned-yield') && l.includes('held 1 + 1 + round 9 > 10')),
    '应留痕剪枝判据（计入本次入包 +1）',
  );
  const decision = logs.find((l) => l.includes('pick-skill round=9: candidates[18,17,25]'));
  assert.ok(decision, '应输出完整 pick-skill 决策日志');
  assert.ok(decision.includes('pos=3(百战不倒)'));
  assert.ok(decision.includes('exclude=[18]'));
});

test('P2.8 pickSkill：r8 已持 1 张幸运时 held+1+round=10 不溢出，仍按池选 18', async () => {
  setCtrl(8, HUNT_STATUS.EVENT);
  const state = skillState({ personal: { [SKILL_LUCKY]: 1 } });
  const cfg = {
    mode: 'main',
    targetMemberNum: 5,
    skillPool: [
      SKILL_LUCKY,
      9,
      22,
      10,
      26,
      2,
      11,
      24,
      23,
      1,
      3,
      12,
      SKILL_PROTECT_REWARD,
      19,
      27,
      28,
    ],
    luckyRewards: {},
  };
  const { host, calls } = makeFlowHost({ state, cfg });
  const flow = new FlowEngine(host);
  const ei = {
    round: 8,
    status: 'event',
    eventSpecId: 400401,
    eventPickSkillInfo: { skillSpecIdList: [SKILL_LUCKY, SKILL_PROTECT_REWARD, 25] },
  };
  flow.onHuntInfo({ status: HUNT_STATUS.EVENT, round: 8, eventInfo: ei });
  const logs = await captureLogs(() => flow.tick());

  const picks = calls.filter((c) => c.cmd === REQ_EVENT_PICK_SKILL);
  assert.equal(picks.length, 1);
  assert.equal(picks[0].inner.pos, 1, 'r8 持 1 再选 1 恰好可消化，不应误剪');
  assert.ok(!logs.some((l) => l.includes('pruned-yield')));
});

test('P1.6 末回合清空 leftover 原因：镜像无复制目标标 no-copy-target 而非 same-round-once', async () => {
  setCtrl(ROUND_MAX, HUNT_STATUS.EVENT);
  const state = skillState({
    personal: { [SKILL_COPY]: 1, [SKILL_LUCKY]: 1 },
    team: { [SKILL_STEALTH]: 1 },
  });
  const cfg = { mode: 'main', targetMemberNum: 5, skillPool: [], luckyRewards: {} };
  const { host, calls } = makeFlowHost({ state, cfg });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.EVENT, round: ROUND_MAX, eventInfo: null });
  const logs = await captureLogs(() => flow.tick());

  const used = usesOf(calls)
    .map((c) => c.inner.skillSpecId)
    .sort((a, b) => a - b);
  assert.deepEqual(used, [SKILL_STEALTH, SKILL_LUCKY], '镜像跳过，其余 18/10 照常清空');
  const leftover = logs.find((l) => l.includes('last-round-flush: leftover'));
  assert.ok(leftover, '应输出 leftover 日志');
  assert.ok(leftover.includes('完美镜像(22)x1:no-copy-target'));
  assert.ok(!leftover.includes('完美镜像(22)x1:same-round-once'));
  assert.ok(logs.some((l) => l.includes('mirror has no copy target')));
});

test('Q1 21378 科技生效推送作废背包缓存，下一拍重拉 7550', async () => {
  setCtrl(1, HUNT_STATUS.WAIT);
  const state = skillState({ team: { [SKILL_FLASH]: 1 } });
  const { host, calls } = makeFlowHost({ state });
  const flow = new FlowEngine(host);
  const opens = () => calls.filter((c) => c.cmd === REQ_SKILL_BACKPACK_OPEN).length;

  flow.onHuntInfo({ status: HUNT_STATUS.WAIT, round: 1, eventInfo: null });
  await flow.tick();
  await flow.tick();
  assert.equal(opens(), 1, '同相位重复 tick 吃缓存只拉一次 7550');

  flow.onSkillTakeEffect({ treasureId: TREASURE_ID, skillEventSpecId: SKILL_FLASH });
  await flow.tick();
  assert.equal(opens(), 2, '21378 后必须作废缓存并在下一拍重拉 7550');
});

test('Q1 回合/相位切换作废背包缓存一次，同 round+status 重复推送不重复失效', async () => {
  setCtrl(1, HUNT_STATUS.WAIT);
  const state = skillState({ team: { [SKILL_FLASH]: 1 } });
  const { host, calls } = makeFlowHost({ state });
  const flow = new FlowEngine(host);
  const opens = () => calls.filter((c) => c.cmd === REQ_SKILL_BACKPACK_OPEN).length;

  flow.onHuntInfo({ status: HUNT_STATUS.WAIT, round: 1, eventInfo: null });
  await flow.tick();
  assert.equal(opens(), 1);

  flow.onHuntInfo({ status: HUNT_STATUS.WAIT, round: 1, eventInfo: null });
  await flow.tick();
  assert.equal(opens(), 1, '同 round+status 重复推送不失效');

  flow.onHuntInfo({ status: HUNT_STATUS.FIGHT, round: 1, eventInfo: null });
  await flow.tick();
  assert.equal(opens(), 2, 'WAIT→FIGHT 相位切换应失效一次并重拉');

  flow.onHuntInfo({ status: HUNT_STATUS.FIGHT, round: 1, eventInfo: null });
  await flow.tick();
  assert.equal(opens(), 2, '同 FIGHT 重复推送不重复重拉');

  flow.onHuntInfo({ status: HUNT_STATUS.FIGHT, round: 2, eventInfo: null });
  await flow.tick();
  assert.equal(opens(), 3, 'round 变化应失效一次并重拉');
});

test('Q5 战中急救已占本拍 7551 写额时，溢出提前烧让位下拍补烧', async () => {
  setCtrl(7, HUNT_STATUS.FIGHT);
  const state = skillState({ personal: { [SKILL_AID]: 1 }, team: { [SKILL_FLASH]: 4 } });
  const { host, calls } = makeFlowHost({
    state,
    marchInfos: (type) =>
      type === 1 ? marchAck([{ uid: MY_UID, armyPower: 80, maxArmyPower: 100 }]) : marchAck([]),
  });
  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.FIGHT, round: 7, eventInfo: null });
  flow.onRaid({ treasureId: TREASURE_ID, marchSize: 1, playerInfos: [] });
  const realNow = Date.now;
  const baseNow = realNow();
  try {
    Date.now = () => baseNow + 60000; // 过保命 30s 时效，仅保留 #raidRounds 触发战中策略
    const logs1 = await captureLogs(() => flow.tick());
    let uses = usesOf(calls);
    assert.equal(uses.length, 1, '本拍战中急救已写，不得同拍再溢出烧 11');
    assert.equal(uses[0].inner.skillSpecId, SKILL_AID);
    assert.equal(uses[0].label, 'battle-aid');
    assert.ok(!logs1.some((l) => l.includes('overflow-burn')));

    await flow.tick();
    uses = usesOf(calls);
    assert.equal(uses.length, 2, '下一拍战中策略收手，溢出提前烧补烧 11');
    assert.equal(uses[1].inner.skillSpecId, SKILL_FLASH);
    assert.equal(uses[1].label, 'overflow-burn');
  } finally {
    Date.now = realNow;
  }
});
