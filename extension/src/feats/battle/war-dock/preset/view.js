/**
 * 预设队列槽的环/行军队列角标/队列选择与补员计划渲染（dock/view 只做 DOM 与事件装配）。
 */
import { esc } from '../dock/format.js';
import { progView } from '../troop/view.js';

const MARCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 11.2 21 3l-8.2 18-2.2-7.6L3 11.2z"/></svg>';

export const MAX_FAN = 3;

const CLOSE_SPAN_DIV = '</span></div>';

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

/** 多队列选择列表 HTML（点击项跳转对应队列）。 */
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
    '<div class="mlist">' +
    rows +
    '</div>' +
    '<div class="acts"><button type="button" class="close">关闭</button></div>'
  );
}

function iconHtml(path) {
  var p = String(path || '').trim();
  return p ? '<img class="ci" alt="" data-ipath="' + esc(p) + '" hidden>' : '';
}

/**
 * 预设队列补员计划气泡 HTML（事件绑定留在 dock/view）。
 * 每个缺口兵种一节，列出该兵种计划采用的渠道；未采用与说明折叠。
 * @param {object} planPop {plan, exec}
 * @returns {string}
 */
export function renderPlanHtml(planPop) {
  var p = planPop.plan || {};
  var items = Array.isArray(p.items) ? p.items : [];
  var cnt = p.counters || {};
  var target = Math.max(0, Number(p.target) || 0);
  var gap = Math.max(0, Number(cnt.gap) || 0);
  var need = Math.max(0, Number(cnt.need) || 0);
  var covered = Math.max(0, Number(cnt.combat) || 0);
  var exec = planPop.exec || {};
  var heroN = Math.max(0, Number(p.heroMissing) || 0);
  var subText;
  if (exec.pending) subText = '执行中（可中断）';
  else if (exec.canExec) subText = '按渠道顺序逐轮执行 · 自动接力';
  else if (gap > 0) subText = '当前无可执行补员渠道';
  else subText = heroN > 0 ? '兵员已齐 · 待英雄归队' : '已满足编队需求';
  var execBtn = exec.pending
    ? '<button type="button" class="stop" data-stop="1">中断<kbd class="kbd">Y</kbd></button>'
    : exec.canExec && gap > 0
      ? '<button type="button" class="ok" data-exec="1">执行补员<kbd class="kbd">Y</kbd></button>'
      : '';
  var foot =
    '<div class="acts">' + execBtn + '<button type="button" class="close">关闭</button></div>';
  var cntline =
    (p.marching ? '行军 ' : '可派 ') +
    covered +
    (target > 0 ? (p.marching ? ' / 出征 ' : ' / 目标 ') + target : ' / 未设目标') +
    ' · 缺口 ' +
    gap +
    (need > 0 ? '（排产 ' + need + '）' : '');
  var head =
    '<div class="hd"><span class="tt">补员计划 · ' +
    esc(p.name || '') +
    CLOSE_SPAN_DIV +
    '<div class="sub">' +
    esc(subText) +
    '</div>' +
    '<div class="cntline">' +
    esc(cntline) +
    '</div>' +
    (heroN > 0
      ? '<div class="herowarn">英雄不齐 · ' + heroN + ' 名不在可派名单（出征前需全部归队）</div>'
      : '');
  // 执行中进度条（与兵种计划同契约：dock/view 原位刷新 .prog/.progtxt，不重建面板）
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
  if (!items.length) return head + progHtml + foot;

  var blocks = items
    .map(function (it) {
      var pl = it.plan || {};
      var chs = Array.isArray(pl.channels) ? pl.channels : [];
      // 逐轮独占：该兵种本轮补完仍有缺口时，数量是本轮额度而不是总量（后续接力轮继续）
      var perRound = Math.max(0, Number(pl.summary && pl.summary.stillGap) || 0) > 0 ? '/轮' : '';
      var used = chs.filter(function (ch) {
        return ch && ch.status === 'use';
      });
      var deferred = chs.filter(function (ch) {
        return ch && ch.status === 'defer';
      });
      var missed = chs.filter(function (ch) {
        return ch && ch.status !== 'use' && ch.status !== 'defer';
      });
      var rows = used
        .map(function (ch) {
          return (
            '<div class="ch"><span class="nm">' +
            esc(ch.label || ch.key || '') +
            '</span><span class="take">+' +
            (Number(ch.take) || 0) +
            perRound +
            CLOSE_SPAN_DIV
          );
        })
        .join('');
      var miss = missed
        .map(function (ch) {
          return (
            '<div class="m"><span>' +
            esc(ch.label || ch.key || '') +
            '</span><span class="r">' +
            esc(ch.reason || ch.status || '') +
            CLOSE_SPAN_DIV
          );
        })
        .join('');
      var deferRows = deferred
        .map(function (ch) {
          return (
            '<div class="m"><span>' +
            esc(ch.label || ch.key || '') +
            '</span><span class="r">' +
            esc(ch.reason || '顺序接力') +
            CLOSE_SPAN_DIV
          );
        })
        .join('');
      return (
        '<div class="pitem">' +
        '<div class="phead"><span class="pname">' +
        iconHtml(it.iconPath) +
        esc(it.name || '兵种') +
        '</span><span class="pgap">缺 ' +
        (Number(it.gap) || 0) +
        CLOSE_SPAN_DIV +
        (rows
          ? '<div class="chs">' + rows + '</div>'
          : '<div class="note">暂无可执行补员渠道</div>') +
        (deferred.length
          ? '<details class="fold"><summary>让位 ' +
            deferred.length +
            ' 项（顺序接力）</summary><div class="miss">' +
            deferRows +
            '</div></details>'
          : '') +
        (missed.length
          ? '<details class="fold"><summary>未采用 ' +
            missed.length +
            ' 项</summary><div class="miss">' +
            miss +
            '</div></details>'
          : '') +
        '</div>'
      );
    })
    .join('');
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
