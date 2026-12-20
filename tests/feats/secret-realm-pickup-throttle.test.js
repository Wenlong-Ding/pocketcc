// 拾取引擎「次通道频控」专项回归（1206 场 20:19/20:20 异能井卡住）：
//   ① 跨批次按 cmd 发送下限：新批首条距上批末条不足 getGapMs 时等满再发（cdTime 静默丢包的根因）；
//   ② NOT_SENT 批内有界重试（getRetryRounds）：未上线任务退避后重发，重发前复检 #tileGate；
//   ③ 「队长领完」口径收紧：只认零候选（本轮无可发任务）才报 markTileDone；整批失败不算领完（留在领取相位重试）；
//   ④ 等 cmd 槽期间离点：发前复检 #tileGate（1220 场 8527 撞 158 根因——等槽前过闸、等槽后未复检）。
// 手法：假 env/ctx 直驱公开入口（同 secret-realm-pickup-c3.test.js 范式），断言「发了什么包、何时发」。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PickupEngine } from '../../extension/src/feats/activity/secret-realm/pickup.js';
import {
  CMD_RESOURCE_GET,
  CMD_RESOURCE_GET_BUFF,
  PAB_RESOURCE,
  TABLE_RSS_STATION,
  CODE_NOT_SENT,
  tuning,
} from '../../extension/src/feats/activity/secret-realm/constants.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 最小假底座：点位固定 (10,20)（ARRIVED、startPoint 在位）；sendSecret 行为可编排（behave 按调用序回 Ret），
 *   sent 带发出时刻（间隔断言用）；done 收 markTileDone 回灌（队长领完）。
 * @param {object} over { stationRows, behave:(callIndex,cmd,data)=>Ret }
 */
function makeHarness(over = {}) {
  const sent = [];
  const done = [];
  const logs = [];
  const stationRows = over.stationRows || {};
  const base = {
    teamId: '7700000012345678',
    pointType: PAB_RESOURCE,
    marchState: 2,
    startPoint: { x: 10, y: 20 },
    buffMap: {},
  };
  let calls = 0;
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => ({ pickItems: {}, buffEffects: [], drive: { enabled: true } }),
    gameData: { myUidStr: () => '999' },
    gameConf: { dataConfig: (k) => ({ 3013: '10|3' })[k] },
    l10n: {
      tableRow: (table, id) =>
        table === TABLE_RSS_STATION ? stationRows[String(id)] || null : null,
      text: (k) => k,
    },
    log: {
      info: (...a) => logs.push(a.join(' ')),
      debug: (...a) => logs.push(a.join(' ')),
      warn: (...a) => logs.push(a.join(' ')),
    },
    markTileDone: (k) => done.push(k),
    secret: {
      getPabController: () => ({
        roomBaseInfo: base,
        getItemNumById: () => 0,
        checkItemNumMax: () => false,
        isTeamLeader: () => true,
      }),
      getNMarchState: () => ({ ARRIVED: 2, GATHERING: 5 }),
      getBossBaseInfo: () => [],
      getProtectingPetIds: () => [],
      sendSecret: (cmd, data) => {
        sent.push({ cmd, data, at: Date.now() });
        const i = calls++;
        const ret = over.behave ? over.behave(i, cmd, data) : { ok: true, code: 0 };
        return Promise.resolve(ret);
      },
    },
  };
  const engine = new PickupEngine(env);
  engine.start({ on: { push: () => {}, resp: () => {}, req: () => {} } });
  return { engine, sent, done, logs, base };
}

/** 资源点载荷（bagInfo 逐条 specId→item 映射，互不重复才能同批多候选；pfx 跨批唯一，避开 dropId 乐观记账去重）。 */
function resBody(specs, pfx = 'dR') {
  return {
    x: 10,
    y: 20,
    bagInfo: specs.map((s, i) => ({ dropId: pfx + i, specId: s, uid: null })),
    buffInfo: [],
    bagGetNum: 0,
    buffGetNum: 0,
  };
}

test('T1 跨批次按 cmd 下限：新批首条距上批末条不足 getGapMs 时等满再发（cdTime 静默丢包根因）', async () => {
  const h = makeHarness({
    stationRows: {
      1001: { item: 41001 },
      1002: { item: 41002 },
      1003: { item: 41003 },
      1004: { item: 41004 },
      1005: { item: 41005 },
    },
  });
  // 批 1：4 条（发出时刻 ≈250/500/750/1000ms，条间 getGapMs）
  h.engine.onEventRes(resBody([1001, 1002, 1003, 1004]));
  await sleep(900);
  // 批 2：去抖后 ≈1150ms 消费——距批 1 末条（≈1000ms）仅 ~150ms，旧实现此刻直发必撞 cdTime
  h.engine.onEventRes(resBody([1005], 'dB'));
  await sleep(700);
  const gets = h.sent.filter((s) => s.cmd === CMD_RESOURCE_GET);
  assert.equal(gets.length, 5, '两批共 5 条 8527 都发出');
  const gap = gets[4].at - gets[3].at;
  assert.ok(
    gap >= tuning.getGapMs - 20,
    `跨批次首条必须等满下限（实际间隔 ${gap}ms ≥ ${tuning.getGapMs}ms）`,
  );
});

test('T2 NOT_SENT 有界重试：未上线任务退避后重发成功，不误报 exhausted', async () => {
  const h = makeHarness({
    stationRows: { 1001: { item: 41001 } },
    // 首访 NOT_SENT（频控静默丢），重试回 ok
    behave: (i) => (i === 0 ? { ok: false, code: CODE_NOT_SENT } : { ok: true, code: 0 }),
  });
  h.engine.onEventRes(resBody([1001]));
  await sleep(tuning.pickupDebounceMs + 1600);
  const gets = h.sent.filter((s) => s.cmd === CMD_RESOURCE_GET);
  assert.equal(gets.length, 2, '首访未上线 → 批内重试恰一次（重发成功即止）');
  assert.equal(gets[0].data.rId, 'dR0');
  assert.equal(gets[1].data.rId, 'dR0', '重试的是同一条 rId');
  assert.ok(
    gets[1].at - gets[0].at >= tuning.getGapMs,
    '重试前退避一拍（#settle 已把 gap 翻倍），不贴脸重发',
  );
  assert.deepEqual(h.done, [], '重试成功（bagOk=1）不得误报领完');
});

test('T3 整批全失败（bagOk=0）不算队长领完：不回灌 markTileDone，留在领取相位重试', async () => {
  const h = makeHarness({
    stationRows: { 1001: { item: 41001 } },
    behave: () => ({ ok: false, code: CODE_NOT_SENT }),
  });
  h.engine.onEventRes(resBody([1001]));
  // 首发 + getRetryRounds 轮重试（退避 500/1000ms）全部未上线
  await sleep(tuning.pickupDebounceMs + 2600);
  const gets = h.sent.filter((s) => s.cmd === CMD_RESOURCE_GET);
  assert.equal(gets.length, 1 + tuning.getRetryRounds, '重试有界：首发之外恰 getRetryRounds 轮');
  assert.deepEqual(h.done, [], '全失败不是领完：不得提前进入队员窗口');
});

test('T4 零候选（货已被我/队友领走，本轮无可发任务）才回灌 markTileDone', async () => {
  const h = makeHarness({
    stationRows: { 1001: { item: 41001 } },
  });
  // uid==me：该条目已归我，过滤后零候选 → 队长没得采
  h.engine.onEventRes({
    x: 10,
    y: 20,
    bagInfo: [{ dropId: 'dZ0', specId: 1001, uid: '999' }],
    buffInfo: [],
    bagGetNum: 0,
    buffGetNum: 0,
  });
  await sleep(tuning.pickupDebounceMs + 200);
  const gets = h.sent.filter((s) => s.cmd === CMD_RESOURCE_GET);
  assert.equal(gets.length, 0, '零候选不发 GET');
  assert.deepEqual(h.done, ['10,20'], '零候选 → 队长领完，pilot 起队员窗口');
});

test('T5 等 cmd 槽期间离点：发前复检 #tileGate，第二条 8527 不发；回点后只补未发那条', async () => {
  const h = makeHarness({
    stationRows: { 1001: { item: 41001 }, 1002: { item: 41002 } },
  });
  h.engine.onEventRes(resBody([1001, 1002]));
  // 去抖后首条 8527 即发；此刻第二条正在等 cmd 槽（getGapMs）
  for (let i = 0; i < 80 && h.sent.length === 0; i++) await sleep(10);
  assert.equal(h.sent.length, 1, '首条 8527 已发');
  h.base.marchState = 1; // 模拟等待期间 pilot evade 8521 起步（marchState→MARCHING）
  await sleep(tuning.getGapMs + 150);
  let gets = h.sent.filter((s) => s.cmd === CMD_RESOURCE_GET);
  assert.equal(gets.length, 1, '离点后第二条不得发出（等槽后复检闸门）');
  // 回点在位再推同一载荷：首条已记账去重，被中止的第二条补发（复检中止未污染乐观记账）
  h.base.marchState = 2;
  h.engine.onEventRes(resBody([1001, 1002]));
  await sleep(tuning.pickupDebounceMs + 250);
  gets = h.sent.filter((s) => s.cmd === CMD_RESOURCE_GET);
  assert.equal(gets.length, 2, '回点在位后补发被中止的那一条');
  assert.equal(gets[1].data.rId, 'dR1', '补发的是第二条（首条不重发）');
});

test('T6 8538 等 cmd 槽期间离点：发前复检不发', async () => {
  const oldGap = tuning.getGapMs;
  const h = makeHarness({
    stationRows: {
      2001: { item: 51001, effect_buff: 1, buff_para: 10 },
      2002: { item: 51002, effect_buff: 2, buff_para: 10 },
    },
  });
  const buffBody = (dropId, specId) => ({
    x: 10,
    y: 20,
    bagInfo: [],
    buffInfo: [{ dropId: dropId, specId: specId, uid: null }],
    bagGetNum: 0,
    buffGetNum: 0,
  });
  try {
    tuning.getGapMs = 700; // 拉宽 8538 槽位下限，让第二条在等槽期间跨过离点时刻
    h.engine.onEventRes(buffBody('bA', 2001));
    for (let i = 0; i < 80 && h.sent.length === 0; i++) await sleep(10);
    assert.equal(h.sent.length, 1, '首条 8538 已发');
    h.engine.onEventRes(buffBody('bB', 2002));
    // 第二条去抖窗已过、正在 #awaitCmdSlot 等待（~700ms）时离点
    await sleep(tuning.pickupDebounceMs + 60);
    h.base.marchState = 1;
    await sleep(900);
    const buffs = h.sent.filter((s) => s.cmd === CMD_RESOURCE_GET_BUFF);
    assert.equal(buffs.length, 1, '离点后第二条 8538 不得发出');
  } finally {
    tuning.getGapMs = oldGap;
  }
});
