/**
 * 兵种坞内容：计数投影、补员计划气泡读取、修复/训练/合兵执行与计数对账。
 *
 * 修复渠道委托 quickRepair（core/repair-capability）；训练 101+163 与合兵 205 由
 * troop/exec 按计划 exec 句柄执行。所有发包前重新装配计划，数量与成本以即时快照为准。
 */
import { createLog } from '../../../../core/log.js';
import { storage } from '../../../../core/storage.js';
import { mecha, army, camp } from '../../../../core/game-api.js';
import { getRepairCapability } from '../../../../core/repair-capability.js';
import { buildPlan, planHasGap, repairLanded } from './plan/index.js';
import { gatherPlanSnapshot } from './snapshot.js';
import { executePlan, relayAllowed } from './exec/index.js';
import { hydrateUnitTimes, unitTimesSnapshot } from './unit-time.js';
import { fmtCost } from './view.js';

const log = createLog('MECHA_DOCK');

/** @type {string} 单兵训练时长学习值的落盘键（data blob；跨页面刷新保留，计划才能预估算加速枚数） */
const UNIT_TIME_KEY = 'warDock.unitTime';

export const UNIT_ROUTE_DEFAULT_ORDER = [
  'freeRepair',
  'healWounded',
  'hospitalItem',
  'hospitalCoin',
  'armyCard',
  'trainItem',
  'trainCoin',
  'merge',
  'thor',
];

export const UNIT_ROUTE_DEFAULT_OFF = ['merge'];

export const UNIT_ROUTE_LABELS = {
  freeRepair: '维修 · 免费额度',
  healWounded: '重伤治疗',
  hospitalItem: '维修 · 道具加速',
  hospitalCoin: '维修 · 钻石加速',
  armyCard: '背包/兵卡',
  trainItem: '训练 · 道具加速',
  trainCoin: '训练 · 钻石加速',
  merge: '同阶合兵',
  thor: '雷神特训（仅雷神规格）',
};

export function normUnitRoutes(v) {
  var seen = Object.create(null);
  var out = [];
  var arr = Array.isArray(v) ? v : [];
  for (var i = 0; i < arr.length; i++) {
    var k = String(arr[i] || '');
    if (UNIT_ROUTE_DEFAULT_ORDER.indexOf(k) < 0 || seen[k]) continue;
    seen[k] = 1;
    out.push(k);
  }
  for (var j = 0; j < UNIT_ROUTE_DEFAULT_ORDER.length; j++) {
    var d = UNIT_ROUTE_DEFAULT_ORDER[j];
    if (seen[d]) continue;
    // 缺失的新渠道插到默认顺序前一个已存在键之后（旧配置升级不乱序）
    var at = out.length;
    for (var p = j - 1; p >= 0; p--) {
      var pi = out.indexOf(UNIT_ROUTE_DEFAULT_ORDER[p]);
      if (pi >= 0) {
        at = pi + 1;
        break;
      }
    }
    out.splice(at, 0, d);
  }
  return out;
}

export function normUnitRoutesOff(v) {
  var out = [];
  var arr = Array.isArray(v) ? v : [];
  for (var i = 0; i < arr.length; i++) {
    var k = String(arr[i] || '');
    if (UNIT_ROUTE_DEFAULT_ORDER.indexOf(k) >= 0 && out.indexOf(k) < 0) out.push(k);
  }
  return out;
}

const EXEC_REPAIR_KEYS = { freeRepair: true, repairItem: true, repairGold: true };
const EXEC_RECONCILE_MS = 15000;
/** @type {number} 合成链材料步落地等待窗口（毫秒；205 推送 / 218 回写可能滞后） */
const CHAIN_WAIT_MS = 10000;
/** @type {number} 合成链落地轮询间隔（毫秒） */
const CHAIN_POLL_MS = 400;

/** 接力累计消耗容器（与 exec 回执 cost 同形；goldEst=修复渠道钻石价目估价） */
function emptySpendTotal() {
  return {
    res: Object.create(null),
    items: Object.create(null),
    itemNames: Object.create(null),
    gold: 0,
    goldEst: 0,
  };
}

function addSpendTotal(total, part) {
  if (!part) return;
  var keys = Object.keys(part.res || {});
  for (var i = 0; i < keys.length; i++) {
    total.res[keys[i]] = (Number(total.res[keys[i]]) || 0) + (Number(part.res[keys[i]]) || 0);
  }
  var ids = Object.keys(part.items || {});
  for (var j = 0; j < ids.length; j++) {
    total.items[ids[j]] = (Number(total.items[ids[j]]) || 0) + (Number(part.items[ids[j]]) || 0);
  }
  var names = Object.keys(part.itemNames || {});
  for (var n = 0; n < names.length; n++) {
    if (!total.itemNames[names[n]]) total.itemNames[names[n]] = part.itemNames[names[n]];
  }
  total.gold += Number(part.gold) || 0;
  total.goldEst += Number(part.goldEst) || 0;
}

/** 报告行合并：同渠道跨接力轮次累加动作与消耗（成本只记成功回执） */
function addReportLine(lines, part) {
  if (!part) return;
  var key = String(part.key || part.label || 'other');
  var line = null;
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].key === key) {
      line = lines[i];
      break;
    }
  }
  if (!line) {
    line = {
      key: key,
      label: part.label || key,
      healed: 0,
      repaired: 0,
      placed: 0,
      trained: 0,
      merged: 0,
      chainSteps: 0,
      cost: emptySpendTotal(),
    };
    lines.push(line);
  }
  line.healed += Number(part.healed) || 0;
  line.repaired += Number(part.repaired) || 0;
  line.placed += Number(part.placed) || 0;
  line.trained += Number(part.trained) || 0;
  line.merged += Number(part.merged) || 0;
  if (Number(part.chainStep) > 0) line.chainSteps += 1;
  addSpendTotal(line.cost, part.cost);
}

/** 本次执行的报告（气泡原地展示，不使用 toast） */
function reportOf(agg, stop, aborted) {
  return {
    lines: agg.report,
    totals: {
      healed: agg.healed,
      repaired: agg.repaired,
      trained: agg.trained,
      placed: agg.placed,
      merged: agg.merged,
      mergePlanned: agg.mergePlanned,
      chainSteps: agg.chainSteps,
      short: agg.short,
    },
    cost: agg.cost,
    stop: stop || '',
    aborted: !!aborted,
  };
}

/** 本轮是否改了计数（重伤治疗/开箱/训练/合兵任一 >0），接力只认有进展的一轮 */ function roundProgressed(
  ex,
) {
  return (
    (Number(ex && ex.healed) || 0) +
      (Number(ex && ex.trained) || 0) +
      (Number(ex && ex.placed) || 0) +
      (Number(ex && ex.merged) || 0) >
    0
  );
}

/** 接力只跑带 exec 句柄的渠道；修复渠道一次点击只执行一次（cap.execute），不参与接力 */
function hasRelayExec(plan) {
  var chs = (plan && plan.channels) || [];
  for (var i = 0; i < chs.length; i++) {
    var ch = chs[i];
    if (ch && ch.status === 'use' && ch.exec) return true;
  }
  return false;
}

export function createTroop() {
  var view = null;
  var ctxRef = null;
  var unitRoutes = UNIT_ROUTE_DEFAULT_ORDER.slice();
  var unitRoutesOff = UNIT_ROUTE_DEFAULT_OFF.slice();
  var planReading = false;
  var planExec = null;
  var unitTimeLoaded = false;

  /** 懒回灌已学到的单兵时长（失败只影响预估展示，不阻塞补员） */
  function loadUnitTimes() {
    if (unitTimeLoaded) return;
    unitTimeLoaded = true;
    Promise.resolve(storage.data.get(UNIT_TIME_KEY))
      .then(hydrateUnitTimes)
      .catch(function (e) {
        log.debug('unit time load skipped: %s', e && e.message);
      });
  }

  function setCtx(ctx) {
    ctxRef = ctx || null;
  }

  function setView(v) {
    view = v || null;
  }

  function setRoutes(order, off) {
    unitRoutes = normUnitRoutes(order);
    unitRoutesOff = normUnitRoutesOff(off);
  }

  /**
   * 兵种槽投影；只读 ACL，数据未就绪时 ready=false。
   * @param {object} slot 槽位
   * @param {boolean} armyReady 兵种投影是否就绪
   * @returns {object}
   */
  function projectSlot(slot, armyReady) {
    var st = army.states(slot.ref);
    var sp = army.spec(slot.ref);
    return {
      kind: 'troop',
      key: 't' + slot.ref,
      armyId: slot.ref,
      name: sp ? sp.name : '兵种 ' + slot.ref,
      level: sp ? sp.level : 0,
      type: sp ? sp.type : 0,
      typeLabel: sp ? sp.typeLabel : '',
      iconPath: sp ? sp.iconPath : '',
      combat: st.combat,
      hurt: st.hurt,
      producing: st.producing,
      hospital: st.hospital,
      recast: st.recast,
      boxed: army.boxed(slot.ref),
      target: slot.target,
      ready: armyReady,
    };
  }

  function hasExecutablePlan(plan) {
    var chs = (plan && plan.channels) || [];
    for (var i = 0; i < chs.length; i++) {
      var ch = chs[i];
      if (!ch || ch.status !== 'use') continue;
      if (EXEC_REPAIR_KEYS[ch.key] || ch.exec) return true;
    }
    return false;
  }

  function findSlot(slots, plan) {
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (s.enabled && String(s.id) === String(plan.slotId)) return s;
    }
    return null;
  }

  /**
   * 重新装配即时计划（执行前一拍）：修复能力快照 + 计划快照 + buildPlan。
   * @param {object} slot 槽位
   * @param {Array<object>} slots 全部槽位
   * @returns {Promise<{cap:object|null, plan:object}|null>}
   */
  async function readFreshPlan(slot, slots) {
    var cap = getRepairCapability();
    var capSnap = null;
    if (cap && cap.ready()) {
      try {
        capSnap = await cap.read();
      } catch (e) {
        log.warn('troop plan repair capability read failed: %s', e && e.message);
        capSnap = null;
      }
    }
    if (!ctxRef || !ctxRef.alive()) return null;
    var snap = gatherPlanSnapshot(
      slot,
      slots,
      capSnap,
      { order: unitRoutes, off: unitRoutesOff },
      mecha.serverNow(),
    );
    return { cap: cap, capSnap: capSnap, snap: snap, plan: buildPlan(slot, snap) };
  }

  /**
   * 中断令牌：中断时置 aborted 并立即唤醒所有 waitMs 等待，
   * 让执行链（含合兵落地等待/轮询间隔）不必干等到超时。
   * @returns {{aborted:boolean, waiters:function[], trigger:function}}
   */
  function makeAbort() {
    var a = {
      aborted: false,
      waiters: [],
      trigger: function () {
        if (a.aborted) return;
        a.aborted = true;
        var ws = a.waiters.splice(0, a.waiters.length);
        for (var i = 0; i < ws.length; i++) ws[i]();
      },
    };
    return a;
  }

  function waitMs(ms) {
    return new Promise(function (resolve) {
      var ctx = ctxRef;
      if (!ctx || !ctx.alive() || typeof ctx.setTimeout !== 'function') return resolve();
      var a = planExec && planExec.abort;
      if (a && a.aborted) return resolve();
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        if (a) {
          var k = a.waiters.indexOf(finish);
          if (k >= 0) a.waiters.splice(k, 1);
        }
        resolve();
      }
      var id = ctx.setTimeout(finish, ms);
      if (a) a.waiters.push(finish);
      if (!(id > 0)) finish();
    });
  }

  /**
   * 合成链材料步落地等待：材料合出的高一级实例要等 205 推送 / 218 回写把源实例改档，
   * 下一轮快照才能把它们当作新一级存量继续上浮。超时放行（按当拍快照推演，不空等死锁）。
   * @param {object} ex executePlan 回执（chainSrcs；未取到源级基线时跳过）
   */
  async function waitChainLanding(ex) {
    var srcs = (ex && ex.chainSrcs) || [];
    if (!srcs.length) return;
    var deadline = Date.now() + CHAIN_WAIT_MS;
    while (Date.now() < deadline) {
      if (planExec && planExec.abort && planExec.abort.aborted) return;
      var pending = false;
      for (var i = 0; i < srcs.length; i++) {
        var s = srcs[i];
        var mergedN = Number(s && s.merged) || 0;
        var before = Number(s && s.beforeCombat);
        if (!(mergedN > 0) || !(before >= 0)) continue;
        var now = Math.max(0, Number(army.states(s.armyId).combat) || 0);
        if (now > before - 2 * mergedN) {
          pending = true;
          break;
        }
      }
      if (!pending) return;
      if (!ctxRef || !ctxRef.alive()) return;
      await waitMs(CHAIN_POLL_MS);
    }
    log.info('troop plan chain landing wait timeout. srcs=%d', srcs.length);
  }

  async function runPlanExec(plan, slots) {
    if (planExec) {
      if (view) view.toast('已有补员任务在执行，可先中断');
      return;
    }
    if (!plan) return;
    var slot = findSlot(slots, plan);
    if (!slot || !ctxRef || !ctxRef.alive()) return;
    var fresh = await readFreshPlan(slot, slots);
    if (!fresh) return;
    slot = findSlot(slots, plan);
    if (!slot) return;
    var planNow = fresh.plan;
    var cap = fresh.cap;
    var hasRepair = false;
    var rows = planNow.channels || [];
    for (var r = 0; r < rows.length; r++) {
      if (rows[r].status === 'use' && EXEC_REPAIR_KEYS[rows[r].key]) hasRepair = true;
    }
    if (!hasExecutablePlan(planNow)) {
      if (view) {
        view.setPlanExec(false);
        view.toast('当前计划没有可执行渠道');
      }
      return;
    }
    if (hasRepair && (!cap || !cap.ready() || typeof cap.execute !== 'function')) {
      if (view) {
        view.setPlanExec(false);
        view.toast('维修能力未就绪，无法执行修复');
      }
      return;
    }
    var st = army.states(plan.ref);
    var abort = makeAbort();
    var need0 = Math.max(0, Number(planNow.counters && planNow.counters.need) || 0);
    planExec = {
      slotId: slot.id,
      ref: Number(plan.ref) || 0,
      target: Number(plan.target) || 0,
      state: 'pending',
      baseline: { combat: st.combat, hurt: st.hurt, hospital: st.hospital },
      since: Date.now(),
      until: Date.now() + EXEC_RECONCILE_MS,
      abort: abort,
      need0: need0,
      progress: { need: need0, done: 0, round: 0, stage: '准备执行' },
    };
    if (view) view.setPlanExec(true, planExec.progress);
    var res = null;
    var repairReport = null;
    if (hasRepair) {
      // 按渠道顺序取第一条可执行的加速渠道：道具优先于钻石（与计划行顺序一致）；
      // 开修/加速条数与计划展示的 take 一致，不把本规格全部在修队列都修满
      var speed = null;
      var speedMax = 0;
      var healMax = 0;
      for (var q = 0; q < rows.length; q++) {
        if (rows[q].status !== 'use') continue;
        if (rows[q].key === 'freeRepair') {
          healMax = Number(rows[q].take) || 0;
          continue;
        }
        if (speed === null && (rows[q].key === 'repairItem' || rows[q].key === 'repairGold')) {
          speed = rows[q].key === 'repairItem' ? 'item' : 'gold';
          speedMax = Number(rows[q].take) || 0;
          // 加速链里的待修段要同拍开修：开修额度 = 免费链 + 本条加速链选中开修的条数
          healMax += Number(rows[q].healTake) || 0;
        }
      }
      try {
        planExec.progress = { need: need0, done: 0, round: 0, stage: '修复中' };
        if (view) view.setPlanExec(true, planExec.progress);
        res = await cap.execute({
          armyId: Number(plan.ref) || 0,
          speed: speed,
          speedMax: speedMax,
          healMax: healMax,
        });
      } catch (e) {
        log.warn('troop plan repair exec failed: %s', e && e.message);
      }
      if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
      if (!res || !res.ok) {
        planExec = null;
        if (view) {
          view.setPlanExec(false);
          view.toast(
            '修复执行未确认：' + ((res && res.reason) || '未知原因') + '（可重新执行）',
            true,
          );
        }
        log.info(
          'troop plan repair exec not confirmed. army=%s;reason=%s',
          plan.ref,
          (res && res.reason) || 'unknown',
        );
        return;
      }
      repairReport = res.report || null;
    }
    // 执行内自动接力：本轮跑完仍有缺口且本轮有进展时，用新快照重装计划再跑，
    // 让合兵释放的驻兵仓格、训练清空的队列在同一次点击内被继续用上。
    var relayStart = Date.now();
    var relayRound = 0;
    var relayStop = '';
    // 账本键=armyId#实例id（exec/runMerge 作用域记账）：低一级材料 218 升级出的实例
    // 在下一轮更高一级合兵里可再次参合，整链一次点击跑完。
    var mergeUsed = Object.create(null);
    var agg = {
      healed: 0,
      repaired: 0,
      trained: 0,
      placed: 0,
      merged: 0,
      mergePlanned: 0,
      chainSteps: 0,
      short: false,
      cost: emptySpendTotal(),
      report: [],
    };
    // 修复渠道（cap.execute）的实际消耗：修复台数（开修∪加速完成）+ 道具实发枚数 + 钻石价目估价
    if (repairReport) {
      var repRepaired = repairReport.repaired != null ? repairReport.repaired : repairReport.heal;
      agg.repaired = Math.max(0, Number(repRepaired) || 0);
      agg.cost.goldEst += Number(repairReport.gold) || 0;
      var repIds = Object.keys(repairReport.items || {});
      for (var ri = 0; ri < repIds.length; ri++) {
        agg.cost.items[repIds[ri]] =
          (Number(agg.cost.items[repIds[ri]]) || 0) + (Number(repairReport.items[repIds[ri]]) || 0);
        var repName = (repairReport.itemNames || {})[repIds[ri]];
        if (repName && !agg.cost.itemNames[repIds[ri]]) agg.cost.itemNames[repIds[ri]] = repName;
      }
      // 开修材料（石油/雷神元素等）按资源余额差值实扣记账，与加速道具/钻石并列展示
      var repResIds = Object.keys(repairReport.res || {});
      for (var rr = 0; rr < repResIds.length; rr++) {
        agg.cost.res[repResIds[rr]] =
          (Number(agg.cost.res[repResIds[rr]]) || 0) +
          (Number(repairReport.res[repResIds[rr]]) || 0);
      }
      addReportLine(agg.report, {
        key: 'repair',
        label: '维修修复',
        repaired: agg.repaired,
        cost: {
          res: repairReport.res,
          items: repairReport.items,
          itemNames: repairReport.itemNames,
          goldEst: repairReport.gold,
        },
      });
      if (
        !agg.repaired &&
        !Object.keys(agg.report[agg.report.length - 1].cost.res || {}).length &&
        !Object.keys(agg.report[agg.report.length - 1].cost.items).length &&
        !(Number(repairReport.gold) > 0)
      ) {
        agg.report.pop();
      }
    }
    // 键必须是计划渠道的真实 key（plan/index.js 的 ROUTE_CHANNEL），
    // 未命中会回退成含糊的「执行中」，截图里出现过「执行中 · 110/110」的误导文案
    var PHASE_TEXT = {
      freeRepair: '修复中',
      healWounded: '重伤治疗中',
      repairItem: '修复加速中',
      repairGold: '修复加速中',
      merge: '合兵中',
      armyBox: '开箱合兵中',
      trainFree: '训练中',
      trainItem: '训练中',
      trainGold: '训练中',
      thor: '雷神特训中',
    };
    var curStage = '准备执行';
    /**
     * 估算进度：分母=本次排产缺口 need0，分子=已受理/已落地的目标兵数（封顶 need0，只增不减）。
     * live 为执行层播报的「本轮在途计数」：与已并入 agg 的前几轮累计相加，
     * 让进度按渠道/合兵对数逐步推进，而不是整轮结束才跳一次。数字为估算，仅供观感反馈。
     * 重伤治疗（agg.healed）是降级处理的伤兵原始数，不是目标规格兵数（一对才合回 1 个），
     * 计入会把进度提前顶满（20261214 真机：治疗 110 伤兵即显示 110/110），
     * 其覆盖由后续接力轮的合兵对数（agg.merged）体现。
     */
    function pushProgress(stage, round, live) {
      if (!planExec) return;
      if (stage) curStage = stage;
      var l = live || {};
      var done = Math.min(
        need0,
        Math.max(
          0,
          agg.repaired +
            agg.trained +
            agg.placed +
            agg.merged +
            (Number(l.trained) || 0) +
            (Number(l.placed) || 0) +
            (Number(l.merged) || 0),
        ),
      );
      var prev = Number(planExec.progress && planExec.progress.done) || 0;
      planExec.progress = {
        need: need0,
        done: Math.max(prev, done),
        round: Number(round) || 0,
        stage: curStage,
      };
      if (view) view.setPlanExec(true, planExec.progress);
    }
    var planRun = planNow;
    var ex;
    while (true) {
      relayRound++;
      ex = await executePlan(ctxRef.net, planRun, {
        campApi: camp,
        armyApi: army,
        now: mecha.serverNow(),
        log: log,
        wait: waitMs,
        mergeUsed: mergeUsed,
        abort: abort,
        onPhase: function (key) {
          pushProgress(PHASE_TEXT[key] || '执行中', relayRound);
        },
        onProgress: function (live) {
          pushProgress(null, relayRound, live);
        },
      });
      if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
      if (abort.aborted) break;
      if (!ex || !ex.ok) {
        if (relayRound === 1) {
          planExec = null;
          if (view) {
            view.setPlanExec(false);
            if (ex && ex.reason) view.toast('执行未完成：' + ex.reason);
          }
          log.info(
            'troop plan exec refused. army=%s;reason=%s;code=%s',
            plan.ref,
            (ex && ex.reason) || 'unknown',
            ex && ex.code,
          );
          return;
        }
        // 接力轮失败不清空首轮成果：按已完成的收短回执收工
        relayStop = (ex && ex.reason) || 'unknown';
        log.info(
          'troop plan exec relay stopped. army=%s;pass=%d;reason=%s;code=%s',
          plan.ref,
          relayRound,
          relayStop,
          ex && ex.code,
        );
        break;
      }
      agg.healed += Number(ex.healed) || 0;
      agg.trained += Number(ex.trained) || 0;
      agg.placed += Number(ex.placed) || 0;
      agg.merged += Number(ex.merged) || 0;
      agg.mergePlanned += Number(ex.mergePlanned) || 0;
      agg.chainSteps += Number(ex.chainSteps) || 0;
      if (ex.short) agg.short = true;
      addSpendTotal(agg.cost, ex.cost);
      for (var rpi = 0; rpi < (ex.report || []).length; rpi++) {
        addReportLine(agg.report, ex.report[rpi]);
      }
      var progressed = roundProgressed(ex);
      log.info(
        'troop plan exec pass. army=%s;pass=%d;trained=%s;placed=%s;merged=%s/%s;chain=%s;short=%s',
        plan.ref,
        relayRound,
        ex.trained || 0,
        ex.placed || 0,
        ex.merged || 0,
        ex.mergePlanned || 0,
        ex.chainSteps || 0,
        !!ex.short,
      );
      pushProgress('第 ' + relayRound + ' 轮完成', relayRound);
      if (!relayAllowed({ round: relayRound, elapsedMs: Date.now() - relayStart, progressed })) {
        // 修复渠道（cap.execute）不在接力范围：它已有动作时别把停止原因写成「无进展」，
        // 否则会和报告里的修复台数/对账结论自相矛盾。
        relayStop = progressed
          ? '已达轮数/时长上限'
          : agg.repaired > 0
            ? '修复已执行，无需接力'
            : '本轮无进展';
        break;
      }
      // 合成链材料拍：先等源实例改档（205 推送 / 218 回写）再重装快照，
      // 否则下一轮仍看到旧库存，会把同一批材料重复计入推演
      if (Number(ex.chainSteps) > 0) {
        pushProgress('等待合兵落地', relayRound);
        await waitChainLanding(ex);
      }
      pushProgress('刷新计划', relayRound);
      var fresh2 = await readFreshPlan(slot, slots);
      if (!fresh2) break;
      if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
      // 以实际缺口 need 为准：summary.stillGap=0 只代表新计划「能覆盖」，
      // 这一轮还没执行；按 stillGap 判断会在最后一轮提前收工（20261213 真机：剩 27 未跑）
      if (!planHasGap(fresh2.plan)) {
        relayStop = '缺口已覆盖';
        break;
      }
      // 推送滞后防呆：本轮有进展但缺口没变小，说明计数还没上账，
      // 此时再跑一轮会拿旧快照重复开箱/下单，直接收工等对账。
      // 例外：重伤治疗只把兵降级，目标缺口不会立刻缩小，靠下一轮把降级实例合回来；
      //       合成链材料步同理——只抬升中间级，目标缺口要等链爬到顶才动。
      var prevNeed = Number(planRun.counters && planRun.counters.need) || 0;
      var nextNeed = Number(fresh2.plan.counters && fresh2.plan.counters.need) || 0;
      if (!(nextNeed < prevNeed) && !(Number(ex.healed) > 0) && !(Number(ex.chainSteps) > 0)) {
        relayStop = '缺口快照未更新';
        break;
      }
      if (!hasRelayExec(fresh2.plan)) {
        relayStop = '新计划无可执行渠道';
        break;
      }
      planRun = fresh2.plan;
    }
    // 用户中断：停止后续发包与等待，按已完成部分收尾（已发出的包按回执入账，不回滚）
    if (abort.aborted) {
      var abortedReport = reportOf(agg, '用户中断', true);
      planExec = null;
      if (view) {
        view.showPlanReport(abortedReport, plan.ref);
        view.setPlanExec(false);
      }
      log.info(
        'troop plan exec aborted. army=%s;pass=%d;healed=%s;repaired=%s;placed=%s;trained=%s;merged=%s/%s;chain=%s;cost=%s',
        plan.ref,
        relayRound,
        agg.healed,
        agg.repaired,
        agg.placed,
        agg.trained,
        agg.merged,
        agg.mergePlanned,
        agg.chainSteps,
        fmtCost(agg.cost),
      );
      return;
    }
    planExec.state = 'reconciling';
    planExec.until = Date.now() + EXEC_RECONCILE_MS;
    planExec.report = reportOf(agg, relayStop || 'done', false);
    if (view) {
      view.showPlanReport(planExec.report, plan.ref);
      view.setPlanExec(false);
    }
    log.info(
      'troop plan exec submitted. army=%s;need=%s;covered=%s;combat=%s;pass=%d;healed=%s;repaired=%s;placed=%s;trained=%s;merged=%s/%s;chain=%s;short=%s;cost=%s;relay=%s',
      plan.ref,
      planNow.counters.need,
      planNow.summary.covered,
      planNow.counters.combat,
      relayRound,
      agg.healed,
      agg.repaired,
      agg.placed,
      agg.trained,
      agg.merged,
      agg.mergePlanned,
      agg.chainSteps,
      !!agg.short,
      fmtCost(agg.cost),
      relayStop || 'done',
    );
    Promise.resolve(storage.data.set(UNIT_TIME_KEY, unitTimesSnapshot())).catch(function (err) {
      log.debug('unit time persist skipped: %s', err && err.message);
    });
  }

  function checkPlanExec() {
    if (!planExec || planExec.state !== 'reconciling') return;
    var st = army.states(planExec.ref);
    var b = planExec.baseline;
    var changed = repairLanded(b, st);
    if (!changed && Date.now() < planExec.until) return;
    var ref = planExec.ref;
    // 实际落地增量（可战上升）：结算后用它对账回填报告，避免「已核对到变化」但数字仍是回执估算
    var landed = Math.max(0, (Number(st.combat) || 0) - (Number(b && b.combat) || 0));
    planExec = null;
    // 报告气泡保持打开，只更新对账结论（用户已手动关闭时静默）
    if (view) view.settlePlanReport(changed, ref, landed);
    log.info(
      'troop plan exec settled. army=%s;changed=%s;landed=%s;combat=%s;hurt=%s;hosp=%s',
      ref,
      changed,
      landed,
      st.combat,
      st.hurt,
      st.hospital,
    );
  }

  async function openPlan(t, slots) {
    if (planReading) return;
    var findSlot = function () {
      for (var i = 0; i < slots.length; i++) {
        var s = slots[i];
        if (s.enabled && s.kind === 'troop' && String(s.ref) === String(t.armyId)) return s;
      }
      return null;
    };
    var slot = findSlot();
    if (!slot) return;
    planReading = true;
    var fresh;
    try {
      fresh = await readFreshPlan(slot, slots);
    } finally {
      planReading = false;
    }
    if (!ctxRef || !ctxRef.alive() || !fresh) return;
    slot = findSlot();
    if (!slot) return;
    var snap = fresh.snap;
    var capSnap = fresh.capSnap;
    var plan = fresh.plan;
    var active = !!(planExec && String(planExec.slotId) === String(slot.id));
    // 已提交、正在等落地对账（planExec.state=reconciling）：重开气泡直接展示回执报告，
    // 不再显示「执行中 · 99% · 中断」——此时没有可中断的动作，执行包已经发完。
    var reconciling = !!(active && planExec.report);
    if (view)
      view.showPlan(plan, {
        canExec: !active && hasExecutablePlan(plan),
        pending: active && !reconciling,
        progress: active && !reconciling ? planExec.progress : null,
        report: reconciling ? planExec.report : null,
      });
    var mg = snap.merge;
    var camps = snap.camps;
    var campIds =
      camps && camps.list
        ? camps.list
            .slice(0, 4)
            .map(function (c) {
              return (
                c.id + ':' + c.armyIds.join('|') + '@' + c.cur + '/' + c.max + '/' + c.totalTime
              );
            })
            .join(',')
        : '';
    var probe =
      camps && camps.probe
        ? camps.probe
            .slice(0, 6)
            .map(function (p) {
              return p.dataId + ':' + p.productId + '/' + p.produceType + '/' + p.para;
            })
            .join(',')
        : '';
    var chans = plan.channels
      .map(function (ch) {
        return ch.key + ':' + ch.status + '/' + ch.take + (ch.reason ? '(' + ch.reason + ')' : '');
      })
      .join(',');
    var lowerCamps = snap.lowerCamps;
    var lowerIds =
      lowerCamps && lowerCamps.list
        ? lowerCamps.list
            .slice(0, 4)
            .map(function (c) {
              return (
                c.id +
                ':' +
                c.prodArmyId +
                '@' +
                c.cur +
                '/' +
                c.max +
                '/' +
                c.totalTime +
                '+c' +
                (c.produceCoin == null ? '?' : c.produceCoin) +
                '+o' +
                (c.produceOil == null ? '?' : c.produceOil)
              );
            })
            .join(',')
        : '';
    log.info(
      'troop plan. army=%s;scene=%s;kind=%s(%s);gen=%s;home=%s;combat=%s;hurt=%s;hosp=%s;recast=%s;wait=%s;repairing=%s;need=%s;covered=%s;cap=%s;camps=%s[%s];freeBuild=%s;lowerCamps=%s[%s];coin=%s;probe=%s;mergeSrc=%s/%s→%s;mergeMax=%s;mergeAvail=%s/%s;mergePairs=%s;chans=%s',
      t.armyId,
      snap.sceneGate && snap.sceneGate.wushuang ? 'wushuang' : 'normal',
      snap.sceneGate ? snap.sceneGate.kind : '?',
      snap.sceneGate ? snap.sceneGate.reason : '?',
      snap.sceneGate ? snap.sceneGate.gen : '?',
      snap.ready && snap.ready.homeSpot === false ? 'no' : 'yes',
      plan.counters.combat,
      snap.counters.hurt,
      snap.counters.hospital,
      snap.counters.recast,
      snap.hospital ? snap.hospital.wait : 0,
      snap.hospital ? snap.hospital.repairing : 0,
      plan.counters.need,
      plan.summary.covered,
      !!capSnap,
      camps && camps.list ? camps.list.length : -1,
      campIds,
      camps ? camps.freeBuild : -1,
      lowerCamps && lowerCamps.list ? lowerCamps.list.length : -1,
      lowerIds,
      lowerCamps && lowerCamps.coin != null ? lowerCamps.coin : '?',
      probe,
      mg ? mg.srcArmyId : 0,
      mg ? mg.srcLevel : 0,
      mg ? mg.targetLevel : 0,
      mg ? mg.srcMaxLevel : 0,
      mg ? mg.srcCombat : 0,
      mg ? mg.srcEligible : -1,
      mg ? mg.srcPairs : -1,
      chans,
    );
  }

  /** 立即中断执行：停发新包并唤醒所有等待；已发出的包不回滚，按已完成部分收尾。 */
  function stopExec() {
    if (!planExec || planExec.state !== 'pending') return;
    if (planExec.abort) planExec.abort.trigger();
  }

  function reset() {
    view = null;
    ctxRef = null;
    planReading = false;
    planExec = null;
  }

  loadUnitTimes();

  return {
    setCtx: setCtx,
    setView: setView,
    setRoutes: setRoutes,
    projectSlot: projectSlot,
    openPlan: openPlan,
    runExec: runPlanExec,
    stopExec: stopExec,
    checkExec: checkPlanExec,
    reset: reset,
  };
}
