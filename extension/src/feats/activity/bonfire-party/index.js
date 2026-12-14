/**
 * 篝火派对（雪人大作战）自动燃烧雪松（activity/bonfire-party，活动设置 → 基础设置）
 *
 * 玩法：圣诞活动「篝火派对」（客户端 ChirstmasFirePanel，showUiType=ActivityChirstmasFire）在世界地图上
 *   立一座篝火，玩家把背包里的雪松（活动配置 para3 指定的道具）捐进去喂火；累计燃烧值 extra.fssc
 *   达到 atarget[0].target 后目标完成（state=FINISHED），即可领一份奖励。本 feat 全自动：
 *   有雪松就捐，捐满就领，全程不点游戏 UI。
 *
 * 协议（源码实证 ChirstmasFirePanel.onDonateItem / openGiftClick）：
 *   1714 ACTIVITY_CAMPFIRE_BURN  V1 send  req {aid:活动id, buildId:Number(para3)}
 *     resp d 为 JSON（源码 JSON_PARSE(t.d)），带 combo 等；燃烧值增量由 10904 推送带回 extra.fssc
 *   842  GET_ACTIVITY_REWARD     V1 send  req {aid, tid:atarget[0].id}（state=FINISHED 的那行）
 *     resp d 带 reward（CommonRewardPanel 服务器奖励）
 *   进度真相：841 快照 / 10904·10912 推送合并后的活动对象 extra.fssc（当前值）与 atarget[0].target，
 *     与面板进度条同源（updateInfos 逐字同口径）。
 *
 * 判据（复刻客户端 onDonateItem 的按钮禁用链）：
 *   活动在场（showUiType 命中）· endtime 未到 · 背包雪松 > 0（GetMyBuildBoxDataById）·
 *   fssc < target（未满）→ 捐；state=FINISHED → 领。捐/领都过 sendGuarded 在途闸（等价
 *   客户端 NET.findRequest(1714/842) 防重）。
 *
 * 调度：hub 边沿唤醒 + cycle 兜底轮询（活动开启期间持续喂火；无雪松/已领满时静默零发包）。
 *   燃烧是纯网络动作，不行军不点地图，不依赖场景（places 不声明，同 red-bag）。
 *
 * 合规：只读游戏镜像（经 ACL）+ 直发 1714/842，不 OpenUI、不回写游戏数据。
 *   生命周期由 reactor 托管（pause 摘 hub 订阅与 cycle）。
 */
import { createLog } from '../../../core/log.js';
import { createCycle } from '../../../core/cycle.js';
import { reactor } from '../../../core/reactor.js';
import { activityHub } from '../../../core/activity-hub.js';

import { bonfire } from './api.js';
import { CMD_BURN, CMD_GET_ACTIVITY_REWARD, SHOW_UI_TYPE } from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=BONFIRE） */
const log = createLog('BONFIRE');

/** @type {number} cycle 轮询间隔（毫秒）：客户端按住按钮约 1s/捐，2s 一轮足够温和且跟手 */
const CYCLE_MS = 2000;

/** @type {number} 客户端同发最小间隔（毫秒，源码 ServerMSTime-200 口径）；cycle 间隔已大于它，兜底用 */
const MIN_GAP_MS = 200;

// ── 模块态 ────────────────────────────────────────────────────────────
/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net = null;
/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;
/** @type {function():void|null} hub 订阅退订句柄（pause 释放） */
var unwatchHub = null;
/** @type {function():void|null} hub 引用计数 detach（pause 释放） */
var detachHub = null;
/** @type {object|null} 最近一次 hub 快照锁存的篝火派对活动对象（null=未见过） */
var actRef = null;
/** @type {number} 上次 1714/842 出网时刻（ms，MIN_GAP_MS 节流用） */
var lastSentAt = 0;
/** @type {number} 本场已捐次数（面板内联状态用，随重载归零） */
var donated = 0;
/** @type {number} 本场已领奖励次数（面板内联状态用） */
var claimed = 0;
/** @type {Set<string>} 本会话已领过的目标行 id（防裸发 842 后按旧 state 重发） */
var claimedTids = new Set();

/**
 * 功能是否仍在运行（cycle 与在飞流程的存活判定）。
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 直发一条 V1 send 并归一化，永不 reject：同 cmd 在途回落 CODE_NOT_SENT 哨兵。
 * @param {number} cmd 命令号
 * @param {object} body 载荷
 * @returns {Promise<object>} Ret {code,data,ok}
 */
async function send(cmd, body) {
  return net.sendGuarded(cmd, body, {
    protocol: 'send',
    onError: function (err) {
      log.warn('cmd %d send threw: %s', cmd, err && err.message);
    },
  });
}

// ── 活动快照 ──────────────────────────────────────────────────────────
/**
 * hub 快照匹配谓词：只认篝火派对（showUiType 命中）。
 * @param {object} a 活动对象
 * @returns {boolean}
 */
function matchBonfire(a) {
  return !!(a && a.showUiType === SHOW_UI_TYPE);
}

/**
 * hub 快照变化回调（仅 match 命中的活动分发到这里）：锁存活动对象。
 * hub 只在活动「在场并变化」时分发（移除不分发），故锁存可能滞留——
 * cycle 每轮经 hub.get(aid) 复核在场性（见 cycleRun），滞留锁存不会误动作。
 * @param {object} a 活动对象
 */
function onActivityChange(a) {
  if (!aliveFn()) return;
  // 换活动实例（同 showUiType 新一期）即重置本地账本；同实例刷新只更新锁存
  if (!actRef || String(actRef.id) !== String(a.id)) {
    claimedTids.clear();
    log.debug('bonfire party activity latched. aid=%s', a.id);
  }
  actRef = a;
}

/**
 * 目标行（atarget[0]，面板进度条同源）；无活动/无目标行回 null。
 * @returns {object|null}
 */
function targetRow() {
  var a = actRef;
  var list = a && a.atarget;
  if (!Array.isArray(list) || !list.length) return null;
  return list[0];
}

// ── 动作 ──────────────────────────────────────────────────────────────
/**
 * 捐一次雪松（1714）。调用前已过全部本地判据；发送本身失败按可预期处理不重试。
 * @returns {Promise<boolean>} 是否成功受理
 */
async function donateOnce() {
  var a = actRef;
  if (!a) return false;
  var buildId = Number(a.para3);
  if (!(buildId > 0)) {
    log.warn('bonfire para3 invalid, cannot donate. aid=%s para3=%s', a.id, a.para3);
    return false;
  }
  var ret = await send(CMD_BURN, { aid: a.id, buildId: buildId });
  if (!ret || !ret.ok) {
    log.info(
      'cmd 1714 rejected. aid=%s;code=%s;reason=%s',
      a.id,
      ret ? ret.code : 'unknown',
      ret && ret.reason ? ret.reason : '-',
    );
    return false;
  }
  donated++;
  log.info('bonfire donated cedar. aid=%s;buildId=%d;total=%d', a.id, buildId, donated);
  return true;
}

/**
 * 该目标行是否已领（本地账本；裸发 842 不回写游戏镜像，hub 快照的 state 可能长期停在 1）。
 * @param {*} tid 目标行 id
 * @returns {boolean}
 */
function isClaimed(tid) {
  return claimedTids.has(String(tid));
}

/**
 * 领一次目标奖励（842）。tid 取 state=FINISHED 的那行（源码 openGiftClick 同口径）。
 * @returns {Promise<boolean>} 是否成功受理
 */
async function claimOnce() {
  var a = actRef;
  if (!a) return false;
  var row = targetRow();
  if (!row || Number(row.state) !== 1) return false; // TARGET_STATE_FINISHED
  if (isClaimed(row.id)) return false; // 本会话已领过（服务器终态确认前不再重发）
  var ret = await send(CMD_GET_ACTIVITY_REWARD, { aid: a.id, tid: row.id });
  if (!ret || !ret.ok) {
    log.info(
      'cmd 842 rejected. aid=%s;tid=%s;code=%s;reason=%s',
      a.id,
      row.id,
      ret ? ret.code : 'unknown',
      ret && ret.reason ? ret.reason : '-',
    );
    return false;
  }
  claimed++;
  claimedTids.add(String(row.id)); // 回执 state=2 口径（super-value-gift 实证）：命中即账本记账
  log.info('bonfire reward claimed. aid=%s;tid=%s;total=%d', a.id, row.id, claimed);
  return true;
}

// ── 主循环 ────────────────────────────────────────────────────────────
/**
 * cycle 单轮：先领（目标完成优先）→ 再捐（未满且有货）。全部判据本地短路，静默期零发包。
 * @returns {Promise<number>} 下一轮延迟（毫秒）
 */
async function cycleRun() {
  if (!aliveFn()) return CYCLE_MS;
  var a = actRef;
  if (!a) return CYCLE_MS;
  // 快照复核：hub 移除活动不分发回调，锁存可能滞留；不在场即清锁存回等
  if (!activityHub.get(a.id)) {
    actRef = null;
    return CYCLE_MS;
  }

  var now = bonfire.serverTime();
  if (a.endtime && now > 0 && Number(a.endtime) <= now) {
    log.info('bonfire party ended. aid=%s;end=%s', a.id, a.endtime);
    return CYCLE_MS;
  }

  // 领：目标完成（state=FINISHED）即领，领完 state 由 842 应答/推送带回
  var row = targetRow();
  if (row && Number(row.state) === 1) {
    await claimOnce();
    if (!aliveFn()) return CYCLE_MS;
  }

  // 捐：未满 + 背包有雪松
  row = targetRow();
  if (!row) return CYCLE_MS;
  var fssc = Number(a.extra && a.extra.fssc) || 0;
  var target = Number(row.target) || 0;
  if (fssc >= target) return CYCLE_MS; // 满（未领前 state 尚未翻转，等下一轮领）

  var buildId = Number(a.para3);
  if (!(buildId > 0)) return CYCLE_MS;
  if (bonfire.burnItemAmount(buildId) <= 0) {
    log.debug('no cedar in bag, waiting. aid=%s;fssc=%d/%d', a.id, fssc, target);
    return CYCLE_MS;
  }

  // 节流：客户端 200ms 口径（cycle 2s 已天然满足，双保险）
  var gap = Date.now() - lastSentAt;
  if (gap < MIN_GAP_MS) return Math.max(0, MIN_GAP_MS - gap);
  lastSentAt = Date.now();
  await donateOnce();
  return CYCLE_MS;
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: CYCLE_MS });

// ── 生命周期 ──────────────────────────────────────────────────────────
/**
 * 安装：取网络底座。缺失即失败（reactor 不会激活）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  net = ctx.net;
  if (!net || !net.install()) {
    log.warn('install failed: pocketcc.net unavailable');
    net = null;
    return false;
  }
  log.info('installed.');
  return true;
}

/**
 * 运行：锁 hub 订阅（快照替换即唤醒）→ 起 cycle。锁存在场活动立即补一轮。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  detachHub = activityHub.attach({ label: 'bonfireParty' });
  unwatchHub = activityHub.watch(matchBonfire, onActivityChange);
  cycle.kick();
  log.info('started. watching bonfire party (ActivityChirstmasFire).');
}

/**
 * 停用：释放 hub 订阅与引用（最后一个订阅者 detach 时 hub 整体退订）并停 cycle。
 */
function pause() {
  if (unwatchHub) {
    unwatchHub();
    unwatchHub = null;
  }
  if (detachHub) {
    detachHub();
    detachHub = null;
  }
  actRef = null;
}

// ── descriptor ────────────────────────────────────────────────────────
/**
 * 面板 defaults：唯一交互项是开关（参数全内置：捐即 1714、领即 842，无可调项）。
 * @returns {object}
 */
function buildDefaults() {
  return { enabled: false };
}

/**
 * 面板 fields：一行内联状态（组卡片 inlineStatus 取第一个 type:'text' 的 get() 结果）。
 * @returns {object[]}
 */
function buildFields() {
  return [
    {
      key: '_bonfireInfo',
      type: 'text',
      label: '进度',
      get: function () {
        var a = actRef;
        if (!a) return '—';
        var row = targetRow();
        if (!row) return '—';
        var fssc = Number(a.extra && a.extra.fssc) || 0;
        var target = Number(row.target) || 0;
        var stateText = isClaimed(row.id) ? '已领' : Number(row.state) === 1 ? '可领' : '燃烧中';
        return (
          'fssc ' + fssc + '/' + target + ' · ' + stateText +
          (donated > 0 ? ' · 捐 ' + donated : '') +
          (claimed > 0 ? ' · 领 ' + claimed : '')
        );
      },
    },
  ];
}

/**
 * toModuleCfg：面板 cfg → 运行时配置。本玩法无可调参数，但仍必须声明
 * （core/registry.js 的 applyFeature 对每个 reactor 功能无条件调它）。
 * @param {object} c 面板合并后配置
 * @returns {{enabled:boolean}} 运行时配置（历史残留键不透传）
 */
function normalizeCfg(c) {
  return { enabled: !!(c && c.enabled) };
}

reactor.register({
  id: 'bonfireParty',
  label: '篝火派对',
  storageKey: 'pocketcc.feat.bonfire_party',
  symbols: ['dataCenter'],
  offInCombat: false,
  defaults: buildDefaults(),
  fields: buildFields(),
  toModuleCfg: normalizeCfg,
  install: install,
  run: run,
  pause: pause,
});
