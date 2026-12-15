/**
 * 预设队列坞槽内容（kind=presetQueue）：投影、行军定位、补员计划与执行对账。
 *
 * 只读 ACL：core/acl/preset-march 读战斗编队（_Armys/_HeroIds/_extraArmy），
 * mecha 行军账本提供全量行军（含无英雄/无机甲队伍），core/acl/army.availableMap 提供可派数。
 * 匹配：model.assignMarches 按「英雄门槛 + 兵种构成/军阵指纹」一对一分配；
 * 匹配到行军后环/缺口走战损口径（行军有效单位 / 预设出征数），机甲基数回加，
 * 已随队出征的机甲视作已覆盖、不再触发补位；损坏/不可战/被其他行军拉走的机甲格按快捷战斗候选补位。
 * 英雄闸：投影携带 heroMissing（可派名单差集，已随本编队匹配行军出征的英雄不计），供坞内置灰/补员计划提示。
 * 补员计划复用 troop 的试算/执行引擎（按缺口兵种逐项试算，顺序执行并汇总报告）。
 */
import { createLog } from '../../../../core/log.js';
import { mecha, army, camp, nav, presetMarch } from '../../../../core/game-api.js';
import {
  Battle,
  queueBranch,
  presetFillRef,
  collectFillCandidates,
} from '../../../../core/battle.js';
import { getRepairCapability } from '../../../../core/repair-capability.js';
import {
  computePresetStatus,
  assignMarches,
  heroWarnIds,
  marchPos,
  presetName,
} from './model.js';
import { buildPlan, planHasGap, repairLanded } from '../troop/plan/index.js';
import { gatherPlanSnapshot } from '../troop/snapshot.js';
import { executePlan, relayAllowed } from '../troop/exec/index.js';
import { fmtCost } from '../troop/view.js';

const log = createLog('MECHA_DOCK');

const EXEC_REPAIR_KEYS = { freeRepair: true, repairItem: true, repairGold: true };
const EXEC_RECONCILE_MS = 15000;
const CHAIN_WAIT_MS = 10000;
const CHAIN_POLL_MS = 400;

const PHASE_TEXT = {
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

function roundProgressed(ex) {
  return (
    (Number(ex && ex.healed) || 0) +
      (Number(ex && ex.trained) || 0) +
      (Number(ex && ex.placed) || 0) +
      (Number(ex && ex.merged) || 0) >
    0
  );
}

function planHasExec(plan) {
  var items = (plan && plan.items) || [];
  for (var i = 0; i < items.length; i++) {
    var chs = (items[i].plan && items[i].plan.channels) || [];
    for (var j = 0; j < chs.length; j++) {
      var ch = chs[j];
      if (!ch || ch.status !== 'use') continue;
      if (EXEC_REPAIR_KEYS[ch.key] || ch.exec) return true;
    }
  }
  return false;
}

function planNeedsRepair(plan) {
  var items = (plan && plan.items) || [];
  for (var i = 0; i < items.length; i++) {
    var chs = (items[i].plan && items[i].plan.channels) || [];
    for (var j = 0; j < chs.length; j++) {
      var ch = chs[j];
      if (ch && ch.status === 'use' && EXEC_REPAIR_KEYS[ch.key]) return true;
    }
  }
  return false;
}

function itemHasRepair(item) {
  var chs = (item && item.plan && item.plan.channels) || [];
  for (var i = 0; i < chs.length; i++) {
    if (chs[i] && chs[i].status === 'use' && EXEC_REPAIR_KEYS[chs[i].key]) return true;
  }
  return false;
}

function hasRelayExec(plan) {
  var chs = (plan && plan.channels) || [];
  for (var i = 0; i < chs.length; i++) {
    if (chs[i] && chs[i].status === 'use' && chs[i].exec) return true;
  }
  return false;
}

function collectCandidates(raw) {
  var branch = queueBranch(raw.heroIds);
  var armyInfo = [];
  for (var i = 0; i < raw.armys.length; i++) {
    var a = raw.armys[i];
    armyInfo.push({ armyId: a.armyId, num: a.num, isMecha: !!a.isMecha });
  }
  var ref = presetFillRef({ armyInfo: armyInfo }, branch);
  var opts = {
    allowThor: !!(ref && ref.allowThor),
    maxLevel: ref ? ref.level : 0,
  };
  return collectFillCandidates(branch, opts, true);
}

function mechaFightMap() {
  var out = Object.create(null);
  try {
    var list = mecha.list();
    for (var i = 0; i < list.length; i++) out[list[i].mechaId] = list[i];
  } catch (e) {}
  return out;
}

/** 战斗编队列表（一对一匹配需全表；异常返回空表）。 */
function listPresets() {
  try {
    var list = presetMarch.list();
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

/**
 * 编队英雄闸：与出征计划同一口径（Battle.plan().preset().heroStatus()，即 getHaveHeroCanMarchList 差集，
 * 同步只读零发包）取不在可派名单的预设英雄；随「本编队匹配行军」出征的英雄属在途正常态，不计入提示。
 * @param {number} ref 编队序号（1 起）
 * @param {object|null} march 本编队一对一匹配到的行军
 * @returns {number[]} 需要提示的缺失英雄 id（空=英雄齐全 / 无英雄 / 控制器不可用）
 */
function heroMissingOf(ref, march) {
  var chk;
  try {
    chk = new Battle().plan().preset(ref).heroStatus();
  } catch (e) {
    return [];
  }
  if (!chk || !Array.isArray(chk.missing) || !chk.missing.length) return [];
  return heroWarnIds(chk.missing, march);
}

/** 槽显示口径：匹配到行军时环/缺口走战损口径（行军有效单位 / 预设出征数）。 */
function displayOf(st) {
  var marching = !!(st && st.marching);
  return {
    marching: marching,
    target: Math.max(0, Number(st && st.target) || 0),
    covered: Math.max(
      0,
      Number(marching ? st.marchCovered : st && st.covered) || 0,
    ),
    gap: Math.max(0, Number(marching ? st.marchGap : st && st.gap) || 0),
  };
}

/** 槽元信息文案（坞内图标、配置页行、候选行共用）。 */
function metaText(st) {
  var d = displayOf(st);
  if (!(d.target > 0)) return '空编队';
  var s =
    (d.marching ? '行军 ' : '可派 ') +
    d.covered +
    (d.marching ? ' / 出征 ' : ' / 目标 ') +
    d.target;
  if (d.gap > 0) s += ' · 缺 ' + d.gap;
  return s;
}

/**
 * @param {object} host {refresh, marchList, pullMarches}
 */
export function createPreset(host) {
  var view = null;
  var ctxRef = null;
  var unitRoutes = [];
  var unitRoutesOff = [];
  var planReading = false;
  var planExec = null;

  function setCtx(ctx) {
    ctxRef = ctx || null;
  }

  function setView(v) {
    view = v || null;
  }

  function setRoutes(order, off) {
    unitRoutes = Array.isArray(order) ? order.slice() : [];
    unitRoutesOff = Array.isArray(off) ? off.slice() : [];
  }

  /**
   * 预设状态（含一对一匹配到的行军；匹配后按该队列战损口径统计覆盖/缺口）。
   * @param {object} raw ACL 归一预设
   * @param {object|null} march 分配到的行军
   * @param {object} available 可派数快照
   * @returns {object} computePresetStatus 产物
   */
  function buildStatus(raw, march, available) {
    var byId = mechaFightMap();
    return computePresetStatus(raw, {
      specOf: function (id) {
        return army.spec(id);
      },
      mechaCanFight: function (mid) {
        var m = byId[mid];
        return !!(m && m.state === 3);
      },
      candidates: collectCandidates(raw),
      available: available || army.availableMap(),
      march: march || null,
    });
  }

  /** 即时状态 + 本次一对一匹配到的行军（重读行军账本并按全表重新匹配）。 */
  function statusWith(raw) {
    var assign = assignMarches(listPresets(), host.marchList());
    var march = assign[Number(raw && raw.index)] || null;
    return { st: buildStatus(raw, march, army.availableMap()), march: march };
  }

  /** 即时状态（计划执行轮内使用）。 */
  function statusNow(raw) {
    return statusWith(raw).st;
  }

  /** 英雄闸签名批次的共享环境（每拍只做一次一对一匹配）。 */
  function heroSigEnv() {
    return { assigned: assignMarches(listPresets(), host.marchList()) };
  }

  /** 编队英雄闸签名：缺失英雄 id 串（齐全/无英雄/控制器不可用为空），驱动坞内角标随可派名单刷新。 */
  function heroSigOf(raw, env) {
    try {
      if (!raw || !Array.isArray(raw.heroIds) || !raw.heroIds.length) return '';
      var ref = Number(raw.index) || 0;
      var march = (env && env.assigned && env.assigned[ref]) || null;
      return heroMissingOf(ref, march).join(',');
    } catch (e) {
      return '';
    }
  }

  /** 一次刷新共用的只读环境（预设表 / 行军账本 / 一对一匹配 / 可派数快照）。 */
  function beginRefresh() {
    var presets = Object.create(null);
    var list = listPresets();
    for (var i = 0; i < list.length; i++) presets[list[i].index] = list[i];
    var marches = host.marchList();
    return {
      presets: presets,
      marches: marches,
      assigned: assignMarches(list, marches),
      available: army.availableMap(),
    };
  }

  /**
   * 预设队列槽投影（坞内图标/气泡/配置元信息共用）。
   * @param {object} slot 槽位
   * @param {{presets:object, marches:object[], available:object}} env beginRefresh 产物
   * @param {boolean} armyReady 兵种数据是否就绪
   * @returns {object}
   */
  function projectSlot(slot, env, armyReady) {
    var ref = Number(slot && slot.ref) || 0;
    var name = presetName(ref);
    var raw = env && env.presets ? env.presets[ref] : null;
    if (!raw) {
      return {
        kind: 'presetQueue',
        key: 'q' + ref,
        presetIndex: ref,
        ref: ref,
        name: name,
        fallbackText: '战',
        iconPath: '',
        iconPaths: [],
        level: 0,
        target: 0,
        covered: 0,
        gap: 0,
        deficient: [],
        replacements: [],
        unfillable: 0,
        heroMissing: 0,
        marches: [],
        marching: false,
        meta: '未配置',
        ready: !!armyReady,
      };
    }
    var march = (env && env.assigned && env.assigned[ref]) || null;
    var st = buildStatus(raw, march, env && env.available);
    var d = displayOf(st);
    var icons;
    try {
      icons = presetMarch.heroIcons(raw.heroIds);
    } catch (e) {
      icons = [];
    }
    var marches = [];
    if (march) {
      marches.push({
        id: march.id,
        marchId: march.marchId,
        marchType: march.marchType,
        st: march.st,
        tx: march.tx,
        ty: march.ty,
        bx: march.bx,
        by: march.by,
        startAt: march.startAt,
        arriveAt: march.arriveAt,
        retStart: march.retStart,
        retArrive: march.retArrive,
      });
    }
    return {
      kind: 'presetQueue',
      key: 'q' + ref,
      presetIndex: ref,
      ref: ref,
      name: name,
      fallbackText: '战',
      iconPath: icons[0] || '',
      iconPaths: icons,
      level: 0,
      target: d.target,
      covered: d.covered,
      gap: d.gap,
      deficient: st.deficient,
      replacements: st.replacements,
      unfillable: st.unfillable,
      heroMissing: heroMissingOf(ref, march).length,
      marches: marches,
      marching: d.marching,
      meta: metaText(st),
      ready: !!armyReady,
    };
  }

  function slotStatus(slot) {
    var raw = presetMarch.get(slot && slot.ref);
    if (!raw) return null;
    return { raw: raw, status: statusNow(raw) };
  }

  /** 配置页元信息（与坞内同一口径）。 */
  function metaOf(slot) {
    try {
      var info = slotStatus(slot);
      if (!info) return '未配置';
      return metaText(info.status);
    } catch (e) {
      return '';
    }
  }

  /** 配置页槽环（cur=可派/行军有效单位，goal=目标/出征数；tone 口径同兵种槽）。 */
  function ringOf(slot) {
    try {
      var info = slotStatus(slot);
      if (!info) return { cur: 0, goal: 0, tone: 'off' };
      var d = displayOf(info.status);
      var goal = d.target;
      var cur = d.covered;
      var tone = goal <= 0 ? 'off' : cur >= goal ? 'ok' : cur * 2 >= goal ? 'warn' : 'bad';
      return { cur: cur, goal: goal, tone: tone };
    } catch (e) {
      return { cur: 0, goal: 0, tone: 'off' };
    }
  }

  /** 配置页添加器候选：全部战斗编队（未配置的编队也可添加，后续在游戏内配置）。 */
  function candidates() {
    var out = [];
    try {
      var list = listPresets();
      var assign = assignMarches(list, host.marchList());
      var available = army.availableMap();
      for (var i = 0; i < list.length; i++) {
        var raw = list[i];
        var st = buildStatus(raw, assign[Number(raw.index)] || null, available);
        var icons = presetMarch.heroIcons(raw.heroIds);
        out.push({
          kind: 'presetQueue',
          ref: raw.index,
          name: raw.name,
          level: 0,
          iconPath: icons[0] || '',
          meta: metaText(st),
        });
      }
    } catch (e) {}
    return out;
  }

  /** 定位到某条匹配行军在地图上的当前位置（先 flyTo 插值点，再 flyMarch 原生聚焦）。 */
  function focusMarch(marchId) {
    if (!ctxRef || !ctxRef.alive()) return;
    var list = host.marchList();
    var hit = null;
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(marchId) || String(list[i].marchId) === String(marchId)) {
        hit = list[i];
        break;
      }
    }
    if (!hit) {
      log.info('preset march focus skipped: march ledger missing. march=%s', marchId);
      if (view) view.toast('行军信息未同步，稍后重试');
      if (host.pullMarches) host.pullMarches();
      return;
    }
    var pos = marchPos(hit, mecha.serverNow());
    var r1 = nav.flyTo({ x: pos.x, y: pos.y, z: null, subMap: null, click: false });
    var r2 = nav.flyMarch({ marchId: hit.marchId, marchType: hit.marchType });
    if (r1.ok || r2.ok) {
      log.info(
        'preset march focus ok. march=%s;type=%s;xy=(%s,%s);st=%s;flyMarch=%s',
        hit.marchId,
        hit.marchType,
        pos.x,
        pos.y,
        hit.st,
        r2.ok,
      );
      return;
    }
    log.warn(
      'preset march focus failed. march=%s;type=%s;err=%s/%s',
      hit.marchId,
      hit.marchType,
      r1.err,
      r2.err,
    );
    if (view) view.toast('定位失败，请在世界地图内重试', true);
  }

  async function readCapSnap() {
    var cap = getRepairCapability();
    var capSnap = null;
    if (cap && cap.ready()) {
      try {
        capSnap = await cap.read();
      } catch (e) {
        log.warn('preset plan repair capability read failed: %s', e && e.message);
        capSnap = null;
      }
    }
    return { cap: cap, capSnap: capSnap };
  }

  function planForArmy(slot, slots, def, capSnap) {
    var st = army.states(def.armyId);
    var tempSlot = {
      id: String(slot.id) + ':' + def.armyId,
      kind: 'troop',
      ref: def.armyId,
      target: Math.max(0, Number(st.combat) || 0) + Math.max(0, Number(def.gap) || 0),
      enabled: true,
    };
    var snap = gatherPlanSnapshot(
      tempSlot,
      slots,
      capSnap,
      { order: unitRoutes, off: unitRoutesOff },
      mecha.serverNow(),
    );
    var plan = buildPlan(tempSlot, snap);
    plan.kind = 'presetItem';
    plan.name = def.name;
    return plan;
  }

  function composePlan(slot, slots, raw, status, capSnap) {
    var items = [];
    var gapTotal = 0;
    var needTotal = 0;
    var coveredHelp = 0;
    var stillGapTotal = 0;
    for (var i = 0; i < status.deficient.length; i++) {
      var def = status.deficient[i];
      var itemPlan = planForArmy(slot, slots, def, capSnap);
      var c = itemPlan.counters || {};
      var s = itemPlan.summary || {};
      var gap = Math.max(0, Number(c.gap) || 0);
      gapTotal += gap;
      needTotal += Math.max(0, Number(c.need) || 0);
      coveredHelp += Math.max(0, Number(s.covered) || 0);
      stillGapTotal += Math.max(0, Number(s.stillGap) || 0);
      items.push({
        armyId: def.armyId,
        name: def.name,
        iconPath: def.iconPath,
        gap: gap,
        need: def.need,
        have: def.have,
        plan: itemPlan,
      });
    }
    var notes = [
      '机甲损坏/不可战按快捷战斗规则补位，不在此修复',
      '缺口按可派数统计（在营未出征）；匹配到行军中则回加该队列有效兵员',
    ];
    if (status.unfillable > 0) notes.push('有机甲格缺少可补位兵源：' + status.unfillable + ' 兵');
    return {
      kind: 'presetQueue',
      slotId: slot.id,
      ref: status.presetIndex,
      presetIndex: status.presetIndex,
      name: status.name,
      marching: !!status.marching,
      heroMissing: Math.max(0, Number(status.heroMissing) || 0),
      target: status.target,
      counters: {
        combat: status.covered,
        gap: gapTotal,
        need: needTotal,
        producing: 0,
      },
      summary: { covered: coveredHelp, stillGap: stillGapTotal },
      items: items,
      notes: notes,
    };
  }

  /** 读取即时预设补员计划（重装配可派数/行军/修复能力快照；英雄闸一并即时复算）。 */
  async function readFreshPlan(slot, slots) {
    var raw = presetMarch.get(slot.ref);
    if (!raw) return null;
    var capInfo = await readCapSnap();
    if (!ctxRef || !ctxRef.alive()) return null;
    var now = statusWith(raw);
    var st = now.st;
    var d = displayOf(st);
    var heroMissing = heroMissingOf(raw.index, now.march).length;
    var statusView = {
      presetIndex: raw.index,
      name: raw.name,
      marching: d.marching,
      target: d.target,
      covered: d.covered,
      gap: d.gap,
      deficient: st.deficient,
      unfillable: st.unfillable,
      heroMissing: heroMissing,
    };
    var plan = composePlan(slot, slots, raw, statusView, capInfo.capSnap);
    return {
      cap: capInfo.cap,
      capSnap: capInfo.capSnap,
      raw: raw,
      plan: plan,
      heroMissing: heroMissing,
    };
  }

  async function openPlan(t, slots) {
    if (planReading) return;
    planReading = true;
    var fresh;
    try {
      if (!presetMarch.ready()) {
        if (view) view.toast('预设编队数据未就绪，稍后再试');
        return;
      }
      var slot = null;
      for (var i = 0; i < slots.length; i++) {
        var s = slots[i];
        if (s.enabled && s.kind === 'presetQueue' && Number(s.ref) === Number(t.presetIndex)) {
          slot = s;
          break;
        }
      }
      if (!slot) return;
      if (!ctxRef || !ctxRef.alive()) return;
      fresh = await readFreshPlan(slot, slots);
      if (!fresh) {
        if (view) view.toast('编队未配置或未就绪');
        return;
      }
      if (!(fresh.plan.counters.gap > 0) && !(fresh.heroMissing > 0)) {
        if (view) view.toast(fresh.plan.name + '：兵员已齐');
        return;
      }
      slot = null;
      for (var k = 0; k < slots.length; k++) {
        var s2 = slots[k];
        if (s2.enabled && s2.kind === 'presetQueue' && Number(s2.ref) === Number(t.presetIndex)) {
          slot = s2;
          break;
        }
      }
      if (!slot) return;
      var plan = fresh.plan;
      var active = !!(planExec && String(planExec.slotId) === String(slot.id));
      var reconciling = !!(active && planExec.report);
      if (view) {
        view.showPlan(plan, {
          canExec: !active && planHasExec(plan),
          pending: active && !reconciling,
          progress: active && !reconciling ? planExec.progress : null,
          report: reconciling ? planExec.report : null,
        });
      }
      log.info(
        'preset plan. preset=%s;gap=%s;need=%s;items=%s;exec=%s;cap=%s',
        plan.ref,
        plan.counters.gap,
        plan.counters.need,
        plan.items.length,
        planHasExec(plan),
        !!fresh.capSnap,
      );
    } finally {
      planReading = false;
    }
  }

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
    log.info('preset plan chain landing wait timeout. srcs=%d', srcs.length);
  }

  function prepRepair(rows) {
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
        healMax += Number(rows[q].healTake) || 0;
      }
    }
    return { speed: speed, speedMax: speedMax, healMax: healMax };
  }

  async function runPlanExec(plan, slots) {
    if (planExec) {
      if (view) view.toast('已有补员任务在执行，可先中断');
      return;
    }
    if (!plan) return;
    var slot = null;
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (s.enabled && s.kind === 'presetQueue' && String(s.id) === String(plan.slotId)) {
        slot = s;
        break;
      }
    }
    if (!slot || !ctxRef || !ctxRef.alive()) return;
    var fresh = await readFreshPlan(slot, slots);
    if (!fresh) return;
    var planNow = fresh.plan;
    var cap = fresh.cap;
    if (!planHasExec(planNow)) {
      if (view) {
        view.setPlanExec(false);
        view.toast('当前计划没有可执行渠道');
      }
      return;
    }
    if (planNeedsRepair(planNow) && (!cap || !cap.ready() || typeof cap.execute !== 'function')) {
      if (view) {
        view.setPlanExec(false);
        view.toast('维修能力未就绪，无法执行修复');
      }
      return;
    }
    var baselineByArmy = [];
    for (var bi = 0; bi < planNow.items.length; bi++) {
      var st0 = army.states(planNow.items[bi].armyId);
      baselineByArmy.push({
        armyId: planNow.items[bi].armyId,
        combat: st0.combat,
        hurt: st0.hurt,
        hospital: st0.hospital,
      });
    }
    var abort = makeAbort();
    var need0 = Math.max(0, Number(planNow.counters && planNow.counters.need) || 0);
    planExec = {
      kind: 'presetQueue',
      slotId: slot.id,
      ref: Number(planNow.ref) || 0,
      target: Number(planNow.target) || 0,
      state: 'pending',
      baselineByArmy: baselineByArmy,
      since: Date.now(),
      until: Date.now() + EXEC_RECONCILE_MS,
      abort: abort,
      need0: need0,
      progress: { need: need0, done: 0, round: 0, stage: '准备执行' },
    };
    if (view) view.setPlanExec(true, planExec.progress);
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
    var relayStart = Date.now();
    var relayRound = 0;
    var curStage = '准备执行';
    var anyAction = false;
    var firstFail = '';
    var relayStop = '';
    var mergeUsed = Object.create(null);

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

    function addExLines(prefix, armyId, lines) {
      for (var li = 0; li < (lines || []).length; li++) {
        var part = lines[li];
        if (!part) continue;
        var copy = Object.assign({}, part);
        copy.key = String(part.key || 'other') + '#' + armyId;
        copy.label = prefix + ' · ' + (part.label || part.key || '');
        addReportLine(agg.report, copy);
      }
    }

    // 逐缺口兵种顺序执行：每项执行前重装即时计划，前一兵种消耗的资源/腾出的队列对后一兵种可见
    for (var ii = 0; ii < planNow.items.length; ii++) {
      if (abort.aborted) break;
      if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
      var itemSeed = planNow.items[ii];
      var rawNow;
      try {
        rawNow = presetMarch.get(slot.ref);
      } catch (e) {
        rawNow = null;
      }
      if (!rawNow) break;
      var stNow = statusNow(rawNow);
      var defNow = null;
      for (var di = 0; di < stNow.deficient.length; di++) {
        if (stNow.deficient[di].armyId === itemSeed.armyId) {
          defNow = stNow.deficient[di];
          break;
        }
      }
      if (!defNow || !(defNow.gap > 0)) continue;
      var capInfoNow = await readCapSnap();
      if (!ctxRef || !ctxRef.alive()) return;
      var itemPlanNow = planForArmy(slot, slots, defNow, capInfoNow.capSnap);
      var item = { armyId: defNow.armyId, name: defNow.name, plan: itemPlanNow };
      var rows = itemPlanNow.channels || [];
      var execRoundBase = relayRound;
      var prefix = defNow.name;

      if (itemHasRepair(item)) {
        var rp = prepRepair(rows);
        pushProgress(prefix + ' · 修复中', relayRound + 1);
        var res = null;
        try {
          res = await capInfoNow.cap.execute({
            armyId: defNow.armyId,
            speed: rp.speed,
            speedMax: rp.speedMax,
            healMax: rp.healMax,
          });
        } catch (e) {
          log.warn('preset plan repair exec failed: %s', e && e.message);
        }
        if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
        if (!res || !res.ok) {
          var reason0 = (res && res.reason) || '未知原因';
          if (!firstFail) firstFail = '修复执行未确认：' + reason0;
          log.info(
            'preset plan repair not confirmed. preset=%s;army=%s;reason=%s',
            slot.ref,
            defNow.armyId,
            reason0,
          );
        } else {
          var repairReport = res.report || null;
          if (repairReport) {
            var repRepaired =
              repairReport.repaired != null ? repairReport.repaired : repairReport.heal;
            var repVal = Math.max(0, Number(repRepaired) || 0);
            agg.repaired += repVal;
            agg.cost.goldEst += Number(repairReport.gold) || 0;
            var repIds = Object.keys(repairReport.items || {});
            for (var ri = 0; ri < repIds.length; ri++) {
              agg.cost.items[repIds[ri]] =
                (Number(agg.cost.items[repIds[ri]]) || 0) +
                (Number(repairReport.items[repIds[ri]]) || 0);
              var repName = (repairReport.itemNames || {})[repIds[ri]];
              if (repName && !agg.cost.itemNames[repIds[ri]]) {
                agg.cost.itemNames[repIds[ri]] = repName;
              }
            }
            var repResIds = Object.keys(repairReport.res || {});
            for (var rr = 0; rr < repResIds.length; rr++) {
              agg.cost.res[repResIds[rr]] =
                (Number(agg.cost.res[repResIds[rr]]) || 0) +
                (Number(repairReport.res[repResIds[rr]]) || 0);
            }
            var line = {
              key: 'repair#' + defNow.armyId,
              label: prefix + ' · 维修修复',
              repaired: repVal,
              cost: {
                res: repairReport.res,
                items: repairReport.items,
                itemNames: repairReport.itemNames,
                goldEst: repairReport.gold,
              },
            };
            if (
              !(repVal > 0) &&
              !Object.keys(line.cost.res || {}).length &&
              !Object.keys(line.cost.items).length &&
              !(Number(repairReport.gold) > 0)
            ) {
              // 没有实际动作不记流水
            } else {
              addReportLine(agg.report, line);
              anyAction = true;
            }
          }
        }
      }

      if (!hasRelayExec(itemPlanNow)) {
        // 本兵种只走修复渠道：修复已执行或失败后无需接力
        if (relayRound === 0 && firstFail && !anyAction) {
          // 留给全部项跑完后再决定是否 toast
        }
        continue;
      }
      var planRun = itemPlanNow;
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
            pushProgress(prefix + ' · ' + (PHASE_TEXT[key] || '执行中'), relayRound);
          },
          onProgress: function (live) {
            pushProgress(null, relayRound, live);
          },
        });
        if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
        if (abort.aborted) break;
        if (!ex || !ex.ok) {
          if (relayRound === execRoundBase + 1) {
            var reason1 = (ex && ex.reason) || 'unknown';
            if (!firstFail) firstFail = '执行未完成：' + reason1;
            log.info(
              'preset plan exec refused. preset=%s;army=%s;reason=%s;code=%s',
              slot.ref,
              defNow.armyId,
              reason1,
              ex && ex.code,
            );
          } else {
            relayStop = (ex && ex.reason) || 'unknown';
          }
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
        addExLines(prefix, defNow.armyId, ex.report);
        if (roundProgressed(ex)) anyAction = true;
        var progressed = roundProgressed(ex);
        log.info(
          'preset plan exec pass. preset=%s;army=%s;pass=%d;trained=%s;placed=%s;merged=%s/%s;chain=%s;short=%s',
          slot.ref,
          defNow.armyId,
          relayRound - execRoundBase,
          ex.trained || 0,
          ex.placed || 0,
          ex.merged || 0,
          ex.mergePlanned || 0,
          ex.chainSteps || 0,
          !!ex.short,
        );
        pushProgress(prefix + ' · 第 ' + (relayRound - execRoundBase) + ' 轮完成', relayRound);
        if (
          !relayAllowed({
            round: relayRound - execRoundBase,
            elapsedMs: Date.now() - relayStart,
            progressed,
          })
        ) {
          break;
        }
        if (Number(ex.chainSteps) > 0) {
          pushProgress(prefix + ' · 等待合兵落地', relayRound);
          await waitChainLanding(ex);
        }
        pushProgress(prefix + ' · 刷新计划', relayRound);
        var defNext = null;
        try {
          var rawNext = presetMarch.get(slot.ref);
          if (rawNext) {
            var stNext = statusNow(rawNext);
            for (var dn = 0; dn < stNext.deficient.length; dn++) {
              if (stNext.deficient[dn].armyId === defNow.armyId) {
                defNext = stNext.deficient[dn];
                break;
              }
            }
          }
        } catch (e) {
          defNext = null;
        }
        if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
        if (!defNext || !(defNext.gap > 0)) break;
        var capNext = await readCapSnap();
        if (!ctxRef || !ctxRef.alive()) return;
        var freshNextPlan = planForArmy(slot, slots, defNext, capNext.capSnap);
        if (!planHasGap(freshNextPlan)) break;
        var prevNeed = Number(planRun.counters && planRun.counters.need) || 0;
        var nextNeed = Number(freshNextPlan.counters && freshNextPlan.counters.need) || 0;
        if (!(nextNeed < prevNeed) && !(Number(ex.healed) > 0) && !(Number(ex.chainSteps) > 0)) {
          relayStop = '缺口快照未更新';
          break;
        }
        if (!hasRelayExec(freshNextPlan)) break;
        planRun = freshNextPlan;
      }
    }

    if (abort.aborted) {
      var abortedReport = reportOf(agg, '用户中断', true);
      planExec = null;
      if (view) {
        view.showPlanReport(abortedReport, plan.ref, 'presetQueue');
        view.setPlanExec(false);
      }
      log.info(
        'preset plan exec aborted. preset=%s;pass=%d;repaired=%s;trained=%s;placed=%s;merged=%s/%s;cost=%s',
        slot.ref,
        relayRound,
        agg.repaired,
        agg.trained,
        agg.placed,
        agg.merged,
        agg.mergePlanned,
        fmtCost(agg.cost),
      );
      return;
    }
    if (!anyAction && firstFail) {
      planExec = null;
      if (view) {
        view.setPlanExec(false);
        view.toast(firstFail);
      }
      log.info('preset plan exec refused. preset=%s;reason=%s', slot.ref, firstFail);
      return;
    }
    if (!anyAction) {
      planExec = null;
      if (view) {
        view.setPlanExec(false);
        view.toast('当前无可执行的补员动作');
      }
      log.info('preset plan exec no-op. preset=%s', slot.ref);
      return;
    }
    planExec.state = 'reconciling';
    planExec.until = Date.now() + EXEC_RECONCILE_MS;
    planExec.report = reportOf(agg, relayStop || 'done', false);
    if (view) {
      view.showPlanReport(planExec.report, plan.ref, 'presetQueue');
      view.setPlanExec(false);
    }
    log.info(
      'preset plan exec submitted. preset=%s;gap=%s;pass=%d;healed=%s;repaired=%s;placed=%s;trained=%s;merged=%s/%s;short=%s;cost=%s;relay=%s',
      slot.ref,
      planNow.counters.gap,
      relayRound,
      agg.healed,
      agg.repaired,
      agg.placed,
      agg.trained,
      agg.merged,
      agg.mergePlanned,
      !!agg.short,
      fmtCost(agg.cost),
      relayStop || 'done',
    );
  }

  function checkPlanExec() {
    if (!planExec || planExec.kind !== 'presetQueue' || planExec.state !== 'reconciling') return;
    var rows = planExec.baselineByArmy || [];
    var changed = false;
    var landed = 0;
    for (var i = 0; i < rows.length; i++) {
      var b = rows[i];
      var st = army.states(b.armyId);
      if (repairLanded(b, st)) changed = true;
      landed += Math.max(0, (Number(st.combat) || 0) - (Number(b && b.combat) || 0));
    }
    if (!changed && Date.now() < planExec.until) return;
    var ref = planExec.ref;
    planExec = null;
    if (view) view.settlePlanReport(changed, ref, landed, 'presetQueue');
    log.info('preset plan exec settled. preset=%s;changed=%s;landed=%s', ref, changed, landed);
  }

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

  return {
    setCtx: setCtx,
    setView: setView,
    setRoutes: setRoutes,
    beginRefresh: beginRefresh,
    heroSigEnv: heroSigEnv,
    heroSigOf: heroSigOf,
    projectSlot: projectSlot,
    metaOf: metaOf,
    ringOf: ringOf,
    candidates: candidates,
    focusMarch: focusMarch,
    openPlan: openPlan,
    runExec: runPlanExec,
    stopExec: stopExec,
    checkExec: checkPlanExec,
    reset: reset,
  };
}
