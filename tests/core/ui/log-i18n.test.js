// 桌面端运行日志中文展示单测：英文模板/模块名不得透传到界面；只保留玩家关心的任务动态。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { formatPanelLog } = await import('../../../extension/src/core/ui/log-i18n.js');

const resolve = {
  featureLabel: (id) => (id === 'autoFarm' ? '自动下田' : ''),
  groupLabel: (id) => (id === 'playerBasics' ? '基础设置' : ''),
};

/** 界面文本不得含拉丁字母（英文模板/代码标识符） */
function assertNoLatin(s, label) {
  assert.ok(!/[A-Za-z]/.test(s), `${label} 含英文/代码片段: ${s}`);
}

test('功能开关日志翻译为中文标签', () => {
  const v = formatPanelLog({ lvl: 'info', mod: 'CORE', msg: 'feature autoFarm enabled' }, resolve);
  assert.deepEqual(v, { lvl: 'info', mod: '功能开关', msg: '「自动下田」已启用' });
});

test('设置组开关日志翻译为中文标签', () => {
  const v = formatPanelLog(
    { lvl: 'info', mod: 'CORE', msg: 'group playerBasics disabled' },
    resolve,
  );
  assert.deepEqual(v, { lvl: 'info', mod: '功能分组', msg: '「基础设置」已关闭' });
});

test('玩家视角任务动态：具体动作与结果走中文短语，不透传英文', () => {
  const cases = [
    ['DAILY-SUPPLY', 'info', 'daily supply claimed (#3), gold=120.', '已领取第 3 档补给'],
    ['AUTO-FARM', 'info', 'farm march ok. row=0 kind=oil x=1 y=2', '已派兵采集资源田'],
    ['AUTO-HUNT', 'info', 'hunt march ok. seg=野怪 mode=fight x=1 y=2', '已派兵打野'],
    [
      'AUTO-HUNT',
      'info',
      'refugee camp: using one distress letter (id=1), send 815 to open camp, waiting for 10802 landing (timeout 30ms).',
      '已前往难民营',
    ],
    ['AUTO-COIN', 'info', 'coin harvest claimed, id=h1 coin=100.', '已收取金币'],
    [
      'AUTO-FARM',
      'info',
      'farm march rejected. row=0 kind=oil x=1 y=2 code=1',
      '服务器暂未受理，本次已跳过（可能已达上限）',
    ],
    [
      'AUTO-FARM',
      'info',
      'farm march rejected (hero not home yet), wait for return wake.',
      '武将尚未回城，等待返回后重试',
    ],
    ['AUTO-FARM', 'info', 'out-of-window recall. marchId=1 kind=oil', '已召回超时队伍'],
    ['ALLIANCE_HELP', 'info', 'helpAll done. code=0;honor=3/5', '已一键帮助盟友（荣誉 3/5）'],
    ['ALLIANCE_GIFT', 'info', 'receive big gift ok. wasPending=0', '已领取 1 箱珍藏礼物'],
    ['ALLIANCE_RALLY', 'info', 'rally full, skip. target=锤子', '「锤子」集结人数已满，本次已跳过'],
    [
      'ALLIANCE_RALLY',
      'info',
      'not in an alliance, cannot join any rally',
      '未加入联盟，已跳过集结',
    ],
    ['ALLIANCE_RALLY', 'info', 'daily limit reached, going idle today.', '今日已达上限'],
    ['AUTO-HUNT', 'info', 'no free march slot, skip.', '没有空闲行军队列或可派队伍，本次已跳过'],
    ['DAILY-SUPPLY', 'warn', 'daily state save failed.', null],
    ['NET', 'warn', 'socket timeout', null],
    ['MODE', 'info', 'mode: combat', '已切换到战斗模式'],
  ];
  for (const [mod, lvl, msg, expected] of cases) {
    const v = formatPanelLog({ lvl, mod, msg });
    if (expected === null) {
      assert.equal(v, null, `${mod} ${msg} 应被过滤`);
      continue;
    }
    assert.ok(v, `${mod} ${msg} 应展示`);
    assert.equal(v.msg, expected);
    assertNoLatin(v.mod, '模块名');
    assertNoLatin(v.msg, '消息');
  }
});

test('debug 与内部噪音不进界面（未知错误仍给中文兜底）', () => {
  assert.equal(formatPanelLog({ lvl: 'debug', mod: 'AUTO-FARM', msg: 'farm march ok' }), null);
  assert.equal(formatPanelLog({ lvl: 'info', mod: 'AUTO-FARM', msg: 'installed.' }), null);
  assert.equal(
    formatPanelLog({ lvl: 'info', mod: 'AUTO-FARM', msg: 'some unknown pipeline detail' }),
    null,
  );
  assert.equal(
    formatPanelLog({ lvl: 'info', mod: 'MASK-DANCE', msg: 'mirror merged. claims=3;insts=3' }),
    null,
  );
  assert.equal(
    formatPanelLog({ lvl: 'info', mod: 'MASK-DANCE', msg: 'learned new box itemId=260617005' }),
    null,
  );
  const w = formatPanelLog({ lvl: 'warn', mod: 'AUTO-FARM', msg: 'some unknown pipeline detail' });
  assertNoLatin(w.mod, '模块名');
  assertNoLatin(w.msg, '消息');
});

test('上限/完成态日志写明具体宝箱、目标与进度，并标记为当日终态只播一次', () => {
  const cases = [
    [
      'MASK-DANCE',
      'item daily limit reached, skip. itemId=260617002;used=20;limit=20',
      '「藏宝图」宝箱今日已达上限（20/20）',
    ],
    [
      'MASK-DANCE',
      'item daily limit reached, skip. itemId=260617004;used=20;limit=20',
      '「复合资源」宝箱今日已达上限（20/20）',
    ],
    [
      'MASK-DANCE',
      'all party items capped today (claims=60), sleep till day roll.',
      '全部宝箱今日已达上限，等待次日重置',
    ],
    [
      'ALLIANCE_RALLY',
      'daily limit reached, going idle today. target=战锤;count=4/4 (further skips muted)',
      '「战锤」集结今日已达上限（4/4）',
    ],
    [
      'TITAN_BLESSING',
      'period claim limit reached, stop picking. left=0;totalNum=6',
      '本期领取已达上限（已领 6，未领 0）',
    ],
    [
      'ALLIANCE-BOSS',
      'server donate quota used up today. todayTime=3 limit=10',
      '今日捐献次数已达上限（3/10）',
    ],
    [
      'FLOAT_CAR',
      'float type daily pickup limit reached. float=CHIP_BLESSING;date=2026-12-18;today=10;remain=0;flows closed=1;pending left=0',
      '「芯片祝福」今日领取已达上限（今日领取 10，还可领取 0）',
    ],
    [
      'DAILY-SUPPLY',
      'daily supply capped at #3; sleep to day roll.',
      '今日补给已达上限（已领 3 档）',
    ],
    [
      'SANDBOX-DRILL',
      'sandbox daily challenges complete after 2 stale checks (1 retries); server remaining=0.',
      '今日挑战已全部完成（剩余 0 次）',
    ],
    [
      'LAUNCH-SILO',
      "score maxed. total=3200;max=3200 — this season's launch silo done, recall garrison next round.",
      '赛季积分已达上限（3200/3200）',
    ],
    [
      'MINE-CAVE/STEAL',
      'quota full (steal 3/3, pack 2/2), next world check at [x].',
      '今日偷取与封存次数已达上限（偷取 3/3，封存 2/2）',
    ],
    [
      'ALLIANCE_HELP',
      'server marked daily help limit reached (data=alliance_120503), stop applying today.',
      '今日帮助次数已达上限',
    ],
  ];
  for (const [mod, msg, expected] of cases) {
    const v = formatPanelLog({ lvl: 'info', mod, msg });
    assert.ok(v, `${mod} ${msg} 应展示`);
    assert.equal(v.msg, expected);
    assert.equal(v.once, true, `${mod} ${msg} 应标记为当日终态`);
    assertNoLatin(v.mod, '模块名');
    assertNoLatin(v.msg, '消息');
  }
});

test('假面舞会宝箱名优先取游戏字典；非终态明细不标 once；沙盘复核不再误报过期', () => {
  const v = formatPanelLog(
    {
      lvl: 'info',
      mod: 'MASK-DANCE',
      msg: 'item daily limit reached, skip. itemId=260617002;used=20;limit=20',
    },
    { itemLabel: (id) => (id === '260617002' ? '假面-藏宝图' : '') },
  );
  assert.equal(v.msg, '「假面-藏宝图」宝箱今日已达上限（20/20）');
  assert.equal(v.once, true);
  const unk = formatPanelLog({
    lvl: 'info',
    mod: 'MASK-DANCE',
    msg: 'item daily limit reached, skip. itemId=260617099;used=20;limit=20',
  });
  assert.equal(unk.msg, '宝箱今日已达上限（20/20）');
  const claimed = formatPanelLog({
    lvl: 'info',
    mod: 'MASK-DANCE',
    msg: 'box claimed. pid=1;inst=2;itemId=260617003;today=5/20;items=260604018x1',
  });
  assert.equal(claimed.msg, '「机甲」宝箱已领取（今日 5/20）');
  assert.equal(claimed.once, undefined);
  const retry = formatPanelLog({
    lvl: 'warn',
    mod: 'SANDBOX-DRILL',
    msg: 'sandbox 1661 returned time=0 (attempts=0, stale retry 1/3); re-query in 30 sec.',
  });
  assert.equal(retry.msg, '今日挑战次数显示为 0，稍后复核（1/3）');
  assert.equal(retry.once, undefined);
  const ok = formatPanelLog({
    lvl: 'info',
    mod: 'SANDBOX-DRILL',
    msg: 'sandbox silent challenge accepted: attempts=2 cmd=3223 type=101 preset=1 remainingAfter=3.',
  });
  assert.equal(ok.msg, '已发起沙盘挑战（今日第 2 次，剩余 3 次）');
  assert.equal(ok.once, undefined);
});

test('泰坦祝福与芯片空投：领取成功/失败带进度，重复事件不再坍缩成「已领取奖励」', () => {
  const cases = [
    [
      'TITAN_BLESSING',
      'reward received. uuid=1;items=1;claimed=150;left=50',
      '泰坦祝福',
      '领取成功，已领 150，未领 50',
    ],
    [
      'TITAN_BLESSING',
      'pick up march started. key=1,2;src=gift;code=0;marchId64=9;marchArrive=99;claimed=150;left=50',
      '泰坦祝福',
      '已派兵拾取，已领 150，未领 50',
    ],
    [
      'TITAN_BLESSING',
      'pick up march rejected. key=1,2;src=gift;reason=code-3;streak=1;claimed=150;left=50',
      '泰坦祝福',
      '领取失败，已领 150，未领 50',
    ],
    [
      'TITAN_BLESSING',
      'claim quota refreshed, resume picking. claimed=150;left=50',
      '泰坦祝福',
      '领取额度已恢复，继续领取（已领 150，未领 50）',
    ],
    [
      'FLOAT_CAR',
      'cmd 21653 lucky bag arrived. marchId=1;num=1;float=CHIP_BLESSING;today=3;remain=7',
      '芯片空投',
      '领取成功，今日领取 3，还可领取 7',
    ],
    [
      'FLOAT_CAR',
      'pick up march started. marchId=1;x=1;y=2;code=0;marchId64=2;marchStart=-;marchArrive=-;retArrive=0;float=CHIP_BLESSING;today=3;remain=7',
      '芯片空投',
      '已派兵拾取，今日领取 3，还可领取 7',
    ],
    [
      'FLOAT_CAR',
      'pick up march rejected. marchId=1;x=1;y=2;code=3;resp=mysterioustriangle_10;why=今日剩余次数不足;float=CHIP_BLESSING;today=10;remain=0',
      '芯片空投',
      '领取失败，今日领取 10，还可领取 0（今日剩余次数不足）',
    ],
    [
      'FLOAT_CAR',
      'flow end. marchId=1;float=CHIP_BLESSING;reason=grid done;periods=4;boxes=4;expect=4;gridEnd=4;queries=6;marchRejects=-;pendingHeld=0;slotWaits=0;pendingFlows=0',
      '芯片空投',
      '本轮空投拾取结束（预计箱数已领完，领取 4/4 箱）',
    ],
    [
      'FLOAT_CAR',
      'speed up pickup march. marchId=1;itemId=520002;remain=10s;after~=5s;target=5s;shot=1;float=CHIP_BLESSING',
      '芯片空投',
      '已使用高级加速，剩余 10 秒 → 约 5 秒',
    ],
  ];
  for (const [mod, raw, expectMod, expectMsg] of cases) {
    const v = formatPanelLog({ lvl: 'info', mod, msg: raw });
    assert.ok(v, `${mod} ${raw} 应展示`);
    assert.equal(v.mod, expectMod);
    assert.equal(v.msg, expectMsg);
    assertNoLatin(v.mod, '模块名');
    assertNoLatin(v.msg, '消息');
  }
});

test('联盟集结/礼物/邮件/联盟帮助等高频日志带目标、数量与进度', () => {
  const cases = [
    [
      'ALLIANCE_RALLY',
      'info',
      'join ok. target=战锤;teamId=1;preset=0;armyId=2;today=2;limit=4',
      '已加入「战锤」集结（今日 2/4）',
    ],
    [
      'ALLIANCE_RALLY',
      'info',
      'join rejected. target=战锤;teamId=1;code=3;data=world_130516;today=0;limit=4',
      '加入「战锤」集结失败（行军队列已满，今日 0/4）',
    ],
    [
      'ALLIANCE_RALLY',
      'info',
      'no free march slot, skip. target=惧星;teamId=1',
      '「惧星」集结没有空闲行军队列，本次已跳过',
    ],
    ['ALLIANCE_GIFT', 'info', 'receive normal gift ok. wasPending=3', '已领取普通礼物 3 个'],
    ['ALLIANCE_GIFT', 'info', 'receive rare gift ok. wasPending=1', '已领取稀有礼物 1 个'],
    [
      'ALLIANCE_GIFT',
      'info',
      'receive big gift ok. wasPending=4',
      '已领取 1 箱珍藏礼物（剩余 3 箱）',
    ],
    [
      'ALLIANCE_GIFT',
      'info',
      'receive normal gift rejected. code=3;data=x',
      '领取普通礼物失败，稍后自动重试',
    ],
    [
      'MAIL-AUTO-READ',
      'info',
      'scan: 2 group(s) need read-all (2/3), unread=5.',
      '发现 2 个分组（活动、系统）有未读邮件（未读 5 封），开始自动已读',
    ],
    [
      'MAIL-AUTO-READ',
      'info',
      'read-all group 2 ok; reward=gold=100; unread=1; titles=领取夺宝成功道具.',
      '已自动已读第 2 组（活动）邮件（含奖励）：1、领取夺宝成功道具',
    ],
    [
      'MAIL-AUTO-READ',
      'info',
      'read-all group 6 ok; reward=-; unread=1; titles=补给获得开启时间通知.',
      '已自动已读第 6 组（战役）邮件：1、补给获得开启时间通知',
    ],
    [
      'MAIL-AUTO-READ',
      'info',
      'read-all group 2 ok; reward=gold=100.',
      '已自动已读第 2 组（活动）邮件（含奖励）',
    ],
    [
      'MAIL-AUTO-READ',
      'info',
      'group 2 still has 3 unread / 1 unreward after read-all (total 5 unchanged); cooldown 30 min.',
      '第 2 组（活动）仍有 3 封未读、1 封未领，暂缓 30 分钟重试',
    ],
    [
      'MAIL-AUTO-READ',
      'warn',
      'cmd 936 read-all group 2 failed (timeout).',
      '已读第 2 组（活动）邮件失败，稍后自动重试',
    ],
    [
      'MAIL-AUTO-READ',
      'warn',
      'cmd 938 unread probe failed (timeout); retry in 60 sec.',
      '查询未读邮件失败，稍后自动重试',
    ],
    [
      'ALLIANCE_HELP',
      'info',
      'apply done. code=0;item=玛瑙石(123);helpNum=2',
      '已帮助盟友「玛瑙石」（2 个）',
    ],
    [
      'ALLIANCE-SCIENCE',
      'info',
      'science donate ok. sid=1(recommended);x3;addExp+30;honor+5;crit=1',
      '已捐献联盟科技（3 次，荣誉 +5）',
    ],
  ];
  for (const [mod, lvl, raw, expected] of cases) {
    const v = formatPanelLog({ lvl, mod, msg: raw });
    assert.ok(v, `${mod} ${raw} 应展示`);
    assert.equal(v.msg, expected);
    assertNoLatin(v.mod, '模块名');
    assertNoLatin(v.msg, '消息');
  }
});

test('超值活动：成功带活动名与道具奖励，失败带活动名且不列奖励', () => {
  const ok = formatPanelLog({
    lvl: 'info',
    mod: 'SUPER-VALUE-GIFT',
    msg: 'super-value claim ok. activityId=81200439;activity=泰坦征程;items=军阵通用手册×2、高级重装芯片宝箱×1',
  });
  assert.deepEqual(ok, {
    lvl: 'info',
    mod: '超值活动',
    msg: '成功领取泰坦征程，军阵通用手册×2、高级重装芯片宝箱×1',
  });
  const okNoItem = formatPanelLog({
    lvl: 'info',
    mod: 'SUPER-VALUE-GIFT',
    msg: 'super-value claim ok. activityId=79100187;activity=联盟BP',
  });
  assert.equal(okNoItem.msg, '成功领取联盟奖励');
  const fail = formatPanelLog({
    lvl: 'info',
    mod: 'SUPER-VALUE-GIFT',
    msg: 'super-value claim failed. activityId=81200440;activity=异能兽征程;cmd=842;status=rejected',
  });
  assert.equal(fail.mod, '超值活动');
  assert.equal(fail.msg, '领取异能兽征程奖励失败');
  const runnerRejected = formatPanelLog({
    lvl: 'info',
    mod: 'SUPER-VALUE-GIFT',
    msg: 'cmd 842 task rejected. key=842:81200440:29081;code=3;reason=x',
  });
  assert.equal(runnerRejected, null);
  const summary = formatPanelLog({
    lvl: 'info',
    mod: 'SUPER-VALUE-GIFT',
    msg: 'super-value rewards confirmed. batches=2',
  });
  assert.equal(summary.msg, '本轮共领取 2 批奖励');
});

test('邮件自动已读：整组已读日志点名分组中文名与邮件标题（超过上限按未读总数概括）', () => {
  const one = formatPanelLog({
    lvl: 'info',
    mod: 'MAIL-AUTO-READ',
    msg: 'read-all group 6 ok; reward=-; unread=1; titles=领取夺宝成功道具.',
  });
  assert.equal(one.msg, '已自动已读第 6 组（战役）邮件：1、领取夺宝成功道具');
  assertNoLatin(one.msg, '邮件标题日志');

  const many = formatPanelLog({
    lvl: 'info',
    mod: 'MAIL-AUTO-READ',
    msg: 'read-all group 1 ok; reward=gold=100; unread=7; titles=遗迹区域刷新|野外集结战锤战报|攻击惧星战报|版本公告 - 12/10|拯救难民战报.',
  });
  assert.equal(
    many.msg,
    '已自动已读第 1 组（联盟）邮件（含奖励）：1、遗迹区域刷新；2、野外集结战锤战报；3、攻击惧星战报；4、版本公告 - 12/10；5、拯救难民战报…等共 7 封',
  );
  assertNoLatin(many.msg, '邮件标题日志');

  const noTitles = formatPanelLog({
    lvl: 'info',
    mod: 'MAIL-AUTO-READ',
    msg: 'read-all group 7 ok; reward=-; unread=0; titles=-.',
  });
  assert.equal(noTitles.msg, '已自动已读第 7 组（收藏）邮件');
});
