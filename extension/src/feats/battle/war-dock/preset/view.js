/**
 * 预设队列槽的环/行军队列角标/队列选择与补员计划渲染（dock/view 只做 DOM 与事件装配）。
 */
import { esc } from '../dock/format.js';
import { progView, laneRowsHtml, mergeLanes, routeRowsHtml, countsLine } from '../troop/view.js';

const MARCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 11.2 21 3l-8.2 18-2.2-7.6L3 11.2z"/></svg>';

export const MAX_FAN = 3;

const CLOSE_SPAN_DIV = '</span></div>';
/** 执行前预留进度槽：空轨道 + 等高文案行，执行中填充后渠道行位置不变 */
const PROG_IDLE =
  '<div class="prog idle" aria-hidden="true"></div><div class="progtxt" aria-hidden="true"></div>';

function marchLabel(m) {
  var st = Number(m && m.st) || 0;
  if (st === 1) return '前往';
  if (st === 3) return '返回';
  return '驻留';
}

/**
 * 单预设队列槽的环与缺口角标：环 = 可派/目标，缺口用文本胶囊角标。
 * 英雄不齐（heroMissing>0 且未行军）不占角标位：头像置灰、环改中性灰（与「可派」绿环区分禁用态），
 * 原因只并入标题/aria，点击时提示并开补员计划。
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
      title: '预设编队数据同步中',
    };
  }
  var heroN = Math.max(0, Number(m.heroMissing) || 0);
  var heroNote = heroN > 0 ? '英雄不齐：' + heroN + ' 名不在可派名单' : '';
  var target = Math.max(0, Number(m.target) || 0);
  var covered = Math.max(0, Number(m.covered) || 0);
  var marchN = Array.isArray(m.marches) ? m.marches.length : 0;
  if (!(target > 0)) {
    return {
      ratio: 0,
      color: '#6f7f8e',
      damaged: false,
      badgeClass: 'badge',
      badgeHtml: '',
      badgeText: '',
      title:
        (m.meta || '空编队' + (marchN > 0 ? ' · 行军中 ' + marchN + ' 支' : '')) +
        (heroNote ? ' · ' + heroNote : ''),
    };
  }
  var pct = Math.max(0, Math.min(1, covered / target));
  var heroMiss = heroN > 0 && !m.marching;
  var tone = heroMiss ? '#8b98a4' : pct >= 0.9 ? '#8fd14f' : pct >= 0.5 ? '#ffcc55' : '#ff6b5e';
  var gap = Math.max(0, target - covered);
  return {
    ratio: pct,
    color: tone,
    damaged: false,
    badgeClass: gap > 0 ? 'badge txt gap' : 'badge',
    badgeHtml: '',
    badgeText: gap > 0 ? '缺' + gap : '',
    title:
      (m.marching ? '行军 ' : '可派 ') +
      covered +
      '/' +
      target +
      '（' +
      Math.round(pct * 100) +
      '%）' +
      (gap > 0 ? ' · 缺 ' + gap : '') +
      (marchN > 0 ? ' · 行军中 ' + marchN + ' 支' : '') +
      (heroNote ? ' · ' + heroNote : ''),
  };
}

export function itemAria(m) {
  if (!m.ready) return m.name + '（预设编队数据同步中）';
  var heroSuffix =
    Math.max(0, Number(m.heroMissing) || 0) > 0
      ? '，英雄不齐 ' + Math.max(0, Number(m.heroMissing) || 0) + ' 名'
      : '';
  if (!(m.target > 0)) return m.name + '（空编队' + heroSuffix + '）';
  return (
    m.name +
    '（' +
    (m.marching ? '行军 ' : '可派 ') +
    m.covered +
    '/' +
    m.target +
    (m.gap > 0 ? '，缺 ' + m.gap : '') +
    (m.marches && m.marches.length ? '，行军中 ' + m.marches.length + ' 支' : '') +
    heroSuffix +
    '）'
  );
}

/**
 * 行军队列角标：最多 3 个蓝色箭头扇形分布，超过时追加 +N；单队列保持与机甲相同的右上角标。
 * @param {object} m 投影
 * @returns {string}
 */
export function marchBadgesHtml(m) {
  var list = Array.isArray(m && m.marches) ? m.marches : [];
  if (!list.length) return '';
  var shown = list.slice(0, MAX_FAN);
  var html = shown
    .map(function (mm, i) {
      var tip =
        '队列 · ' +
        marchLabel(mm) +
        ' (' +
        Math.round(Number(mm.tx) || 0) +
        ',' +
        Math.round(Number(mm.ty) || 0) +
        ')';
      return (
        '<span class="badge march fan f' +
        i +
        '" data-march-id="' +
        esc(mm.id) +
        '" title="' +
        esc(tip) +
        '">' +
        MARCH_SVG +
        '</span>'
      );
    })
    .join('');
  if (list.length > shown.length) {
    html +=
      '<span class="badge march more" data-march-more="1" title="共 ' +
      list.length +
      ' 支队列，点击查看">+' +
      (list.length - shown.length) +
      '</span>';
  }
  return html;
}

/** 多队列选择列表 HTML（点击项跳转对应队列；统一弹层骨架，列表在 .bd 内独立滚动）。 */
export function renderMarchChoiceHtml(m) {
  var list = Array.isArray(m && m.marches) ? m.marches : [];
  var rows = list
    .map(function (mm, i) {
      return (
        '<button type="button" class="mrow" data-march-id="' +
        esc(mm.id) +
        '"><span class="mt">队列 ' +
        (i + 1) +
        '</span><span class="ms">' +
        esc(marchLabel(mm)) +
        ' (' +
        Math.round(Number(mm.tx) || 0) +
        ', ' +
        Math.round(Number(mm.ty) || 0) +
        ')</span></button>'
      );
    })
    .join('');
  return (
    '<div class="hd"><span class="tt">' +
    esc(m.name || '') +
    ' · 出行队列</span><span class="pill ok">' +
    list.length +
    ' 支</span></div>' +
    '<div class="sub">选择要定位的队列</div>' +
    '<div class="bd"><div class="mlist">' +
    rows +
    '</div></div>' +
    '<div class="acts"><button type="button" class="close">关闭</button></div>'
  );
}

/**
 * 跨兵种汇总启用的补员渠道：同一渠道只列一次，按首次出现顺序保留；
 * 补员计划不按兵种/单位区分，渠道清单全局共用一份。
 * @param {object[]} items 预设计划项
 * @returns {object[]}
 */
function itemRoutes(items) {
  var arr = Array.isArray(items) ? items : [];
  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < arr.length; i++) {
    var routes = (arr[i] && arr[i].plan && arr[i].plan.routes) || [];
    for (var j = 0; j < routes.length; j++) {
      var r = routes[j] || {};
      var k = String(r.key || r.route || r.label || '');
      if (!k || seen[k]) continue;
      seen[k] = 1;
      out.push(r);
    }
  }
  return out;
}

/**
 * 预设队列补员计划气泡 HTML（事件绑定留在 dock/view）。
 * 不按兵种/单位区分：渠道汇总成一份清单（不预测数量），执行前预留空进度槽，
 * 执行中按渠道汇总状态与已补数量；结束后的去留与贡献、最终材料见 troop/view.renderReportHtml。
 * @param {object} planPop {plan, exec}
 * @returns {string}
 */
export function renderPlanHtml(planPop) {
  var p = planPop.plan || {};
  var items = Array.isArray(p.items) ? p.items : [];
  var cnt = p.counters || {};
  var gap = Math.max(0, Number(cnt.gap) || 0);
  var exec = planPop.exec || {};
  var heroN = Math.max(0, Number(p.heroMissing) || 0);
  var subText;
  if (exec.pending) subText = '按渠道顺序逐个执行，可随时中断';
  else if (exec.canExec) subText = '按渠道顺序逐个执行 · 执行时自动接力';
  else if (gap > 0) subText = '当前无可启用补员渠道';
  else subText = heroN > 0 ? '兵员已齐 · 待英雄归队' : '已满足编队需求';
  var execBtn = exec.pending
    ? '<button type="button" class="stop" data-stop="1">中断<kbd class="kbd">Y</kbd></button>'
    : exec.canExec && gap > 0
      ? '<button type="button" class="ok" data-exec="1">执行补员<kbd class="kbd">Y</kbd></button>'
      : '';
  var foot =
    '<div class="acts">' + execBtn + '<button type="button" class="close">关闭</button></div>';
  var head =
    '<div class="hd"><span class="tt">补员计划 · ' +
    esc(p.name || '') +
    CLOSE_SPAN_DIV +
    '<div class="sub">' +
    esc(subText) +
    '</div>' +
    '<div class="cntline">' +
    esc(countsLine(p)) +
    '</div>' +
    (heroN > 0
      ? '<div class="herowarn">英雄不齐 · ' + heroN + ' 名不在可派名单（出征前需全部归队）</div>'
      : '');
  var progHtml = PROG_IDLE;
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
  if (!items.length) return head + progHtml + foot;

  var routes = itemRoutes(items);
  var blocks;
  if (exec.pending) {
    var chs = exec.progress && exec.progress.channels;
    blocks =
      chs && chs.length
        ? '<div class="chs">' + laneRowsHtml(mergeLanes(chs)) + '</div>'
        : routes.length
          ? '<div class="chs">' + routeRowsHtml(routes) + '</div>'
          : '';
  } else {
    blocks = routes.length
      ? '<div class="chs">' + routeRowsHtml(routes) + '</div>'
      : '<div class="note">当前无启用的补员渠道</div>';
  }
  var notes = Array.isArray(p.notes) ? p.notes : [];
  return (
    head +
    progHtml +
    '<div class="bd">' +
    blocks +
    (notes.length
      ? '<details class="fold"><summary>说明 ' +
        notes.length +
        ' 条</summary><div class="notes">' +
        notes
          .map(function (t) {
            return '<div class="n">' + esc(t) + '</div>';
          })
          .join('') +
        '</div></details>'
      : '') +
    '</div>' +
    foot
  );
}
