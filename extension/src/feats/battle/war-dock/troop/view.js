/** 兵种槽的环/缺口角标/补员计划气泡内容（dock/view 只做 DOM 与事件装配）。 */
import { esc } from '../dock/format.js';
import { fmtLargeNum } from '../../../../core/map.js';
import { l10n } from '../../../../core/acl/l10n.js';
import { addCost, emptyCost, groupChannels } from './plan/shared.js';

const FOLD_END = '</div></details>';

/**
 * 单兵种槽的渲染数据：环 = 可战/目标，缺口用文本胶囊角标。
 * @param {object} m 投影
 * @returns {{ratio:number,color:string,damaged:boolean,badgeClass:string,badgeHtml:string,badgeText:string,title:string}}
 */
export function ringView(m) {
  if (!m.ready) {
    return {
      ratio: 0,
      color: '#6f7f8e',
      damaged: false,
      badgeClass: 'badge',
      badgeHtml: '',
      badgeText: '',
      title: '兵种数据同步中',
    };
  }
  var target = Math.max(0, Number(m.target) || 0);
  var combat = Math.max(0, Number(m.combat) || 0);
  if (!(target > 0)) {
    return {
      ratio: 0,
      color: '#6f7f8e',
      damaged: false,
      badgeClass: 'badge',
      badgeHtml: '',
      badgeText: '',
      title: '可战 ' + combat + '（未设保有量目标）',
    };
  }
  var pct = Math.max(0, Math.min(1, combat / target));
  var tone = pct >= 0.9 ? '#8fd14f' : pct >= 0.5 ? '#ffcc55' : '#ff6b5e';
  var gap = Math.max(0, target - combat);
  return {
    ratio: pct,
    color: tone,
    damaged: false,
    badgeClass: gap > 0 ? 'badge txt gap' : 'badge',
    badgeHtml: '',
    badgeText: gap > 0 ? '缺' + gap : '',
    title:
      '可战 ' +
      combat +
      '/' +
      target +
      '（' +
      Math.round(pct * 100) +
      '%）' +
      (gap > 0 ? ' · 缺 ' + gap : ''),
  };
}

export function itemAria(m) {
  if (!m.ready) return m.name + '（兵种数据同步中）';
  if (!(m.target > 0)) return m.name + '（可战 ' + m.combat + '，未设目标）';
  return m.name + '（可战 ' + m.combat + '/' + m.target + '）';
}

/**
 * 成本摘要（资源键 coin/oil 走中文；道具优先展示配置表名，缺名回退 #id）。
 * itemEst 为预估枚数（显示 ≈），items 为确定枚数（显示 ×）；两者都未知时以
 * 「（枚数按回执）」注明，避免用户把道具名误读成只有 1 个。
 * 材料资源键：cost.resNames 优先，其次常见 ResourceType 中文名，未知回退「资源#id」。
 * @param {object|null} cost {res, resNames, items, itemNames, itemEst, gold, goldEst}
 * @returns {string}
 */
export function fmtCost(cost) {
  if (!cost) return '无消耗';
  var parts = [];
  var items = cost.items || {};
  var est = cost.itemEst || {};
  var names = cost.itemNames || {};
  var ids = Object.keys(items);
  Object.keys(est).forEach(function (id) {
    if (ids.indexOf(id) < 0) ids.push(id);
  });
  Object.keys(names).forEach(function (id) {
    if (ids.indexOf(id) < 0) ids.push(id);
  });
  ids.forEach(function (id) {
    var nm = names[id] || '道具#' + id;
    var n = Number(items[id]) || 0;
    var en = Number(est[id]) || 0;
    if (en > 0) parts.push(nm + ' ≈' + en);
    else if (n > 0) parts.push(nm + ' ×' + n);
    else parts.push(nm + '（枚数按回执）');
  });
  var resNames = cost.resNames || {};
  Object.keys(cost.res || {}).forEach(function (k) {
    var n = Number(cost.res[k]) || 0;
    if (!(n > 0)) return;
    var label = resNames[k] || RES_LABEL[k] || '资源#' + k;
    parts.push(label + ' ' + fmtLargeNum(n, false, true));
  });
  if (cost.gold > 0) parts.push('钻石 ' + fmtLargeNum(cost.gold, false, true));
  if (cost.goldEst > 0) parts.push('钻石≈' + fmtLargeNum(cost.goldEst, false, true));
  return parts.length ? parts.join(' · ') : '无消耗';
}

/**
 * 常见材料资源 id → 中文名（GameDefine.ResourceType + LocalUtils 名称键口径；
 * 未收录的 id 由调用方回退「资源#id」，不猜）。
 * @type {Object<string,string>}
 */
const RES_LABEL = {
  coin: '金币',
  oil: '油',
  1: '金币',
  2: '木材',
  3: '石油',
  5: '石油',
  6: '金属',
  7: '稀土',
  8: '煤炭',
  10: '钻石',
  11: '体力',
  20: '雷神元素',
};

/**
 * 行数量口径：训练兵数（exec.train.byCamp 逐营求和）+ 同拍开修台数（healTake）。
 * 渠道 take 可能是合兵对数（训练行的 +take），与消耗对应的训练兵数分开显示。
 * @param {object} ch 渠道行
 * @returns {string} 如「训练 20 兵 · 开修 2 台」；无口径返回空串
 */
/**
 * 执行中进度口径：pct=已完成/排产缺口（封顶 100），line=阶段 · 第N轮 · done/need。
 * pending 时百分比封顶 99：已排产但还在加速/等落地对账，100% 只留给真正收尾，
 * 避免「执行中 · 110/110 · 100%」这种停在满格不动的观感。
 * 分母为 0 时 pct=0、line 只显示阶段（由 CSS 流光提示仍在进行）。
 * @param {{need:number,done:number,round:number,stage:string}|null} progress
 * @param {boolean} [pending] 是否仍在执行
 * @returns {{pct:number,line:string}}
 */
export function progView(progress, pending) {
  var need = Math.max(0, Math.floor(Number(progress && progress.need) || 0));
  var done = Math.max(0, Math.floor(Number(progress && progress.done) || 0));
  if (need > 0) done = Math.min(done, need);
  var pct = need > 0 ? Math.max(0, Math.min(100, Math.round((done / need) * 100))) : 0;
  if (pending && pct > 99) pct = 99;
  var stage = (progress && progress.stage) || '执行中';
  var rnd = Math.max(0, Math.floor(Number(progress && progress.round) || 0));
  var line = stage + (rnd > 1 ? ' · 第 ' + rnd + ' 轮' : '');
  if (need > 0) line += ' · ' + done + '/' + need + ' · ' + pct + '%';
  return { pct: pct, line: line };
}

/** 行/徽标共用的收尾闭合串（多处复用，集中定义避免重复字面量） */
const SPAN_END = '</span></div>';

/**
 * 游戏图标占位：渲染时只留 data-ipath，由 dock/view 在插入 DOM 后经 LoadManager 换成 dataURL；
 * 路径不可得（表未就绪/符号缺失）时不出 img，徽标退回纯文字。alt 留空避免破图占位。
 * @param {string} path bundle 路径
 * @returns {string}
 */
function iconHtml(path) {
  var p = String(path || '').trim();
  return p ? '<img class="ci" alt="" data-ipath="' + esc(p) + '" hidden>' : '';
}

/**
 * 成本徽标：图标+数字（名称明细收进 title，不占行宽）。
 * @param {string} path 图标 bundle 路径（''=无图标，只显示文字）
 * @param {string} text 数字文案
 * @param {string} [title] 悬浮明细
 * @returns {string}
 */
function chip(path, text, title) {
  return (
    '<span class="c"' +
    (title ? ' title="' + esc(title) + '"' : '') +
    '>' +
    iconHtml(path) +
    esc(text) +
    '</span>'
  );
}

/**
 * 资源键 → 展示元数据：coin/oil 走别名，数字键直接按 ResourceType；
 * 名称优先游戏本地化（resourceName），缺失回退静态中文表。
 * @param {string} k 成本键（'coin' / 'oil' / ResourceType 数字串）
 * @returns {{type:number,label:string,icon:string}}
 */
function resMeta(k) {
  var type = k === 'coin' ? 1 : k === 'oil' ? 3 : Number(k) || 0;
  var label =
    (type > 0 && l10n.resourceName(type)) || (k === 'oil' ? '油' : RES_LABEL[k]) || '资源#' + k;
  return { type: type, label: label, icon: type > 0 ? l10n.resourceIcon(type) : '' };
}

/**
 * 资源徽标：有图标时只显示数字（名称进 title），无图标时「名称 + 数字」。
 * @param {object} meta resMeta 产物
 * @param {number} n 数量
 * @returns {string}
 */
function resChip(meta, n) {
  var num = fmtLargeNum(n, false, true);
  return meta.icon
    ? chip(meta.icon, num, meta.label + ' ' + num)
    : chip('', meta.label + ' ' + num);
}

/**
 * 聚合消耗 → 徽标串：资源按 ResourceType 取游戏图标（金币/油/材料）；
 * 道具取 ITEM 行 icon 并按枚数合计（确定 ×N / 预估 ≈N，名称进 title）；钻石按 Gold(10) 图标。
 * @param {object|null} cost {res, resNames, items, itemNames, itemEst, gold, goldEst}
 * @returns {string[]}
 */
function costChips(cost) {
  var out = [];
  if (!cost) return out;
  var res = cost.res || {};
  var resNames = cost.resNames || {};
  var coin = Math.max(Number(res.coin) || 0, Number(res[1]) || 0);
  if (coin > 0) out.push(resChip(resMeta('coin'), coin));
  var oil = Math.max(Number(res.oil) || 0, Number(res[3]) || 0, Number(res[5]) || 0);
  if (oil > 0) out.push(resChip(resMeta('oil'), oil));
  Object.keys(res).forEach(function (k) {
    var n = Number(res[k]) || 0;
    if (!(n > 0) || k === 'coin' || k === '1' || k === 'oil' || k === '3' || k === '5') return;
    var meta = resMeta(k);
    var label = resNames[k] || meta.label;
    var num = fmtLargeNum(n, false, true);
    out.push(meta.icon ? chip(meta.icon, num, label + ' ' + num) : chip('', label + ' ' + num));
  });
  var items = cost.items || {};
  var names = cost.itemNames || {};
  var itemIds = Object.keys(items).filter(function (id) {
    return (Number(items[id]) || 0) > 0;
  });
  var itemSum = itemIds.reduce(function (a, id) {
    return a + (Number(items[id]) || 0);
  }, 0);
  if (itemSum > 0) {
    var itemTitle = itemIds
      .map(function (id) {
        return (names[id] || '道具#' + id) + ' ×' + items[id];
      })
      .join('、');
    out.push(chip(l10n.itemIcon(itemIds[0]), '×' + itemSum, itemTitle));
  }
  var est = cost.itemEst || {};
  var estIds = Object.keys(est).filter(function (id) {
    return (Number(est[id]) || 0) > 0;
  });
  var estSum = estIds.reduce(function (a, id) {
    return a + (Number(est[id]) || 0);
  }, 0);
  if (estSum > 0) {
    var estTitle = estIds
      .map(function (id) {
        return (names[id] || '道具#' + id) + ' ≈' + est[id];
      })
      .join('、');
    out.push(chip(l10n.itemIcon(estIds[0]), '≈' + estSum, estTitle));
  }
  var gem = resMeta('10');
  var gold = Number(cost.gold) || 0;
  if (gold > 0) out.push(resChip(gem, gold));
  var goldEst = Number(cost.goldEst) || 0;
  if (goldEst > 0) {
    var estNum = fmtLargeNum(goldEst, false, true);
    out.push(chip(gem.icon, '≈' + estNum, gem.label + '≈' + estNum));
  }
  return out;
}

/**
 * 动作口径：治疗/开修/开箱/训练/合兵（顺序与执行摘要一致）。
 * withPlan 时合兵带计划分母（banner 合计用），明细行只记实际对数与材料步。
 * @param {object} o 报告行或 totals
 * @param {boolean} withPlan 是否带 mergePlanned 分母
 * @returns {string[]}
 */
function actionParts(o, withPlan) {
  var parts = [];
  if (o.healed > 0) parts.push('重伤治疗 ' + o.healed);
  if (o.repaired > 0) parts.push('修复 ' + o.repaired + ' 台');
  if (o.placed > 0) parts.push('开箱 ' + o.placed);
  if (o.trained > 0) parts.push('训练 ' + o.trained);
  if (o.merged > 0 || (withPlan && o.mergePlanned > 0) || o.chainSteps > 0) {
    var q = (o.merged || 0) + (withPlan && o.mergePlanned > 0 ? '/' + o.mergePlanned : '');
    parts.push('合兵 ' + q + ' 对' + (o.chainSteps > 0 ? '（材料步 ' + o.chainSteps + '）' : ''));
  }
  return parts;
}

/**
 * 实际落地兵数近似：治疗/开修/开箱/训练/合兵各计 1 兵。
 * @param {object} t totals
 * @returns {number}
 */
function landedCount(t) {
  return (
    (Number(t.healed) || 0) +
    (Number(t.repaired) || 0) +
    (Number(t.placed) || 0) +
    (Number(t.trained) || 0) +
    (Number(t.merged) || 0)
  );
}

/**
 * 报告行按渠道聚合：同一渠道的多个内部动作合并成一行，数量与消耗相加。
 * @param {object[]} lines 执行回执行
 * @returns {object[]} 展示行
 */
function mergeReportLines(lines) {
  var order = [];
  var map = Object.create(null);
  (Array.isArray(lines) ? lines : []).forEach(function (ln) {
    if (!ln) return;
    var gk = ln.group || ln.label || ln.key || '';
    var g = map[gk];
    if (!g) {
      g = {
        key: gk,
        label: ln.label || ln.key || gk,
        healed: 0,
        repaired: 0,
        trained: 0,
        placed: 0,
        merged: 0,
        mergePlanned: 0,
        chainSteps: 0,
        cost: null,
      };
      map[gk] = g;
      order.push(g);
    }
    g.healed += Number(ln.healed) || 0;
    g.repaired += Number(ln.repaired) || 0;
    g.trained += Number(ln.trained) || 0;
    g.placed += Number(ln.placed) || 0;
    g.merged += Number(ln.merged) || 0;
    g.mergePlanned += Number(ln.mergePlanned) || 0;
    g.chainSteps += Number(ln.chainSteps) || 0;
    if (ln.cost) {
      if (!g.cost) g.cost = emptyCost();
      addCost(g.cost, ln.cost);
    }
  });
  return order;
}

/**
 * 补员报告 HTML（执行完成/中断后原地替换计划气泡；事件绑定留在 dock/view）。
 * 结论先行：banner 给覆盖/中断前动作 + 消耗徽标，逐渠道流水收进默认折叠明细。
 * @param {object} planPop {plan, exec:{report:{lines,totals,cost,stop,aborted,settled}}}
 * @returns {string}
 */
export function renderReportHtml(planPop) {
  var p = (planPop && planPop.plan) || {};
  var rep = (planPop && planPop.exec && planPop.exec.report) || {};
  var lines = mergeReportLines(rep.lines || []);
  var totals = rep.totals || {};
  var cnt = p.counters || {};
  var gap = Math.max(0, Number(cnt.gap) || 0);
  var chips = costChips(rep.cost);
  var costRow =
    '<div class="costrow">' +
    (chips.length ? chips.join('') : '<span class="c">无消耗</span>') +
    '</div>';
  var warn = totals.short
    ? '<div class="warnline">部分渠道资源不足/被拒，已按实际收短记录</div>'
    : '';

  var banner;
  if (rep.aborted) {
    var acted = actionParts(totals, true).join(' · ') || '中断前无可确认动作';
    banner =
      '<div class="banner"><div class="bigrow"><span class="hl">' +
      esc(acted) +
      '</span><span class="bigsub">中断前已发</span></div>' +
      costRow +
      warn +
      '</div>';
  } else {
    // 回执口径（已发成功）+ 结算口径（实际可战增量）取大：结算只上调、不抹掉已证实的动作，
    // 避免执行包的消费回执与槽内实际落地在并发出征时互相打架。
    var acks = landedCount(totals);
    var actual =
      rep.settled === 'landed' && rep.landed != null ? Math.max(0, Number(rep.landed) || 0) : 0;
    var total = Math.max(acks, actual);
    var covered = gap > 0 ? Math.min(total, gap) : total;
    var pct = gap > 0 ? Math.max(0, Math.min(100, Math.round((covered / gap) * 100))) : 0;
    banner =
      '<div class="banner"><div class="bigrow"><span class="big">+' +
      covered +
      '</span><span class="bigunit">兵</span><span class="bigsub">' +
      (gap > 0 ? '覆盖 ' + covered + ' / 缺口 ' + gap : '本次实际落地') +
      SPAN_END +
      (gap > 0 ? '<div class="barrow"><i style="width:' + pct + '%"></i></div>' : '') +
      costRow +
      warn +
      '</div>';
  }

  var sub = rep.aborted
    ? '中断原因：' + (rep.stop || '用户中断')
    : rep.stop && rep.stop !== 'done' && rep.stop !== '缺口已覆盖'
      ? '停止原因：' + rep.stop
      : '按渠道顺序执行完成';
  if (!rep.aborted) {
    if (rep.settled === 'landed') sub += ' · 已核对到兵种计数变化';
    else if (rep.settled === 'unconfirmed')
      sub += ' · 暂未观测到计数变化（推送可能延迟，可重开计划查看）';
    else sub += ' · 等待落地对账…';
  }

  var rows = lines
    .map(function (ln) {
      var qty = actionParts(ln, false).join(' · ');
      var chips = costChips(ln.cost);
      return (
        '<div class="row"><div class="nm">' +
        esc(ln.label || ln.key || '') +
        '</div><div class="meta"><span class="qty">' +
        esc(qty || '—') +
        '</span>' +
        (chips.length ? '<span class="cost">' + chips.join('') + '</span>' : '') +
        '</div></div>'
      );
    })
    .join('');

  return (
    '<div class="hd"><span class="tt">补员报告 · ' +
    esc(p.name || '') +
    '</span><span class="pill ' +
    (rep.aborted ? 'warn' : 'ok') +
    '">' +
    (rep.aborted ? '已中断' : '已执行') +
    SPAN_END +
    '<div class="sub">' +
    esc(sub) +
    '</div>' +
    '<div class="bd">' +
    banner +
    '<details class="det"' +
    (rep.aborted ? ' open' : '') +
    '><summary>明细 · ' +
    lines.length +
    ' 个渠道</summary>' +
    '<div class="rows">' +
    (rows || '<div class="auto">本次没有收到落地的动作回执</div>') +
    FOLD_END +
    '<div class="note">材料按开修前后资源余额实测（应答不披露明细）；钻石为约值</div>' +
    '</div>' +
    '<div class="acts"><button type="button" class="close">关闭</button></div>'
  );
}

/**
 * 补员计划气泡 HTML（事件绑定留在 dock/view）。
 * 单行渠道 + 固定底栏：每个渠道只占一行（内部派生动作并回渠道，不再展示动作细节），
 * 未采用/说明默认折叠，正文独立成可滚动区，执行/关闭按钮不随滚动消失；
 * 无可执行渠道时只留标题 + 计数 + 一行状态。
 * @param {object} planPop {plan, exec}
 * @returns {string}
 */
export function renderPlanHtml(planPop) {
  var p = planPop.plan;
  var groups = p.groups || groupChannels(p.channels || [], null);
  var used = groups.used || [];
  var missed = groups.missed || [];
  var deferred = groups.deferred || [];
  var cnt = p.counters || {};
  var target = Math.max(0, Number(p.target) || 0);
  var gap = Math.max(0, Number(cnt.gap) || 0);
  var need = Math.max(0, Number(cnt.need) || 0);
  var producing = Math.max(0, Number(cnt.producing) || 0);
  var cntline =
    '可战 ' +
    (cnt.combat || 0) +
    (target > 0 ? ' / 目标 ' + target : ' / 未设目标') +
    (producing > 0 ? ' · 在产 ' + producing : '') +
    ' · 缺口 ' +
    gap +
    (need > 0 ? '（排产 ' + need + '）' : '');
  var sum = p.summary || { covered: 0, stillGap: 0 };
  var exec = planPop.exec || {};
  var subText;
  if (exec.pending) subText = '执行中（可中断）';
  else if (!(target > 0)) subText = '未设保有量目标，先在坞槽配置里设置目标';
  else if (exec.canExec) subText = '按渠道顺序逐轮执行 · 自动接力';
  else subText = gap > 0 ? '当前无可执行补员渠道' : '已满足保有量目标';
  var execBtn = exec.pending
    ? '<button type="button" class="stop" data-stop="1">中断<kbd class="kbd">Y</kbd></button>'
    : exec.canExec && target > 0
      ? '<button type="button" class="ok" data-exec="1">执行补员<kbd class="kbd">Y</kbd></button>'
      : '';
  var foot =
    '<div class="acts">' +
    execBtn +
    // 关闭是默认按钮，Y/Enter 都能触发，但不显示键帽提示
    '<button type="button" class="close">关闭</button></div>';
  var head =
    '<div class="tt">补员计划 · ' +
    esc(p.name || '') +
    '</div>' +
    '<div class="sub">' +
    esc(subText) +
    '</div>' +
    '<div class="cntline">' +
    cntline +
    '</div>';
  // 无可执行渠道：不展示汇总/说明/未采用，避免空态堆一屏无关信息
  if (!used.length) return head + foot;

  var rows = used
    .map(function (ch) {
      // 逐轮独占：本轮补完仍有缺口时，数量是本轮额度而不是总量（后续接力轮继续）
      var perRound = Math.max(0, Number(sum.stillGap) || 0) > 0 ? '/轮' : '';
      return (
        '<div class="ch"><span class="nm">' +
        esc(ch.label) +
        '</span><span class="take">+' +
        ch.take +
        perRound +
        '</span></div>'
      );
    })
    .join('');
  var miss = missed
    .map(function (ch) {
      return (
        '<div class="m"><span>' +
        esc(ch.label) +
        '</span><span class="r">' +
        esc(ch.reason || ch.status) +
        SPAN_END
      );
    })
    .join('');
  var deferRows = deferred
    .map(function (ch) {
      return (
        '<div class="m"><span>' +
        esc(ch.label) +
        '</span><span class="r">' +
        esc(ch.reason || '顺序接力') +
        SPAN_END
      );
    })
    .join('');
  var notes = p.notes || [];
  // 执行中进度条：估算进度（分母=排产缺口），等待推送时由 CSS 流动条纹提示仍在进行
  var progHtml = '';
  if (exec.pending) {
    var pv = progView(exec.progress, true);
    progHtml =
      '<div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
      pv.pct +
      '"><i style="width:' +
      pv.pct +
      '%"></i></div>' +
      '<div class="progtxt">' +
      esc(pv.line) +
      '</div>';
  }
  return (
    head +
    progHtml +
    '<div class="bd">' +
    '<div class="chs">' +
    rows +
    '</div>' +
    (deferred.length
      ? '<details class="fold"><summary>让位 ' +
        deferred.length +
        ' 项（顺序接力）</summary><div class="miss">' +
        deferRows +
        FOLD_END
      : '') +
    (missed.length
      ? '<details class="fold"><summary>未采用 ' +
        missed.length +
        ' 项</summary><div class="miss">' +
        miss +
        FOLD_END
      : '') +
    (notes.length
      ? '<details class="fold"><summary>说明 ' +
        notes.length +
        ' 条</summary><div class="notes">' +
        notes
          .map(function (t) {
            return '<div class="n">' + esc(t) + '</div>';
          })
          .join('') +
        FOLD_END
      : '') +
    '<div class="sum">预计补齐 <b>+' +
    (sum.covered || 0) +
    '</b> · 仍缺 ' +
    (sum.stillGap || 0) +
    '</div>' +
    '</div>' +
    foot
  );
}
