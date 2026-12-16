/** 机甲槽的环/角标/确认气泡内容（dock/view 只做 DOM 与事件装配）。 */
import { esc, fmtRemain } from '../dock/format.js';

const WRENCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.7 6.3a6.5 6.5 0 0 1-8.6 8.2l-6.3 6.3a2.1 2.1 0 0 1-3-3l6.3-6.3a6.5 6.5 0 0 1 8.2-8.6l-3.2 3.2 1.4 2.5 2.5 1.4 2.7-3.7z"/></svg>';

const MARCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 11.2 21 3l-8.2 18-2.2-7.6L3 11.2z"/></svg>';

const RING_COLOR = {
  3: '#8fd14f',
  4: '#58b0ff',
  5: '#ff8f4d',
};

function stateText(state) {
  if (state === 3) return '可战';
  if (state === 4) return '出征中';
  if (state === 5) return '损坏';
  if (state === 2) return '不可战';
  return '未开放';
}

/**
 * 单机甲槽的渲染数据。
 * @param {object} m 投影
 * @param {number} nowSec 服务器秒
 * @returns {{ratio:number,color:string,damaged:boolean,badgeClass:string,badgeHtml:string,badgeText:string,title:string}}
 */
export function ringView(m, nowSec) {
  var state = m.state;
  // 定档环：只有可战给满环；不可战/未开放为空灰环，不用满圈冒充正常
  var ratio = state === 3 ? 1 : 0;
  if (state === 5) {
    var remain = Math.max(0, (m.cureCd || 0) - nowSec);
    var total = m.ringTotal > 0 ? m.ringTotal : 600;
    ratio = total > 0 ? Math.min(1, remain / total) : 1;
  } else if (state === 4) {
    // 出征中按血量；无血量数据时满蓝仅表示“出征中”，由 title 注明未知
    ratio = m.hpRatio >= 0 ? Math.max(0, Math.min(1, m.hpRatio)) : 1;
  }
  var badgeClass = 'badge';
  var badgeHtml = '';
  if (state === 4) {
    badgeClass = 'badge march';
    badgeHtml = MARCH_SVG;
  } else if (state === 5) {
    if (m.repairOptions && m.repairOptions.length) {
      badgeClass = 'badge fix';
      badgeHtml = WRENCH_SVG;
    } else {
      badgeClass = 'badge fix off';
      badgeHtml = WRENCH_SVG;
    }
  }
  var title = '';
  if (state === 4) {
    title =
      m.hpRatio >= 0 ? '出征中 · 血量 ' + Math.round(m.hpRatio * 100) + '%' : '出征中 · 血量未知';
  } else if (state === 5) {
    title = m.repairOptions && m.repairOptions.length ? '可维修' : '暂无维修手段';
  }
  return {
    ratio: ratio,
    color: RING_COLOR[state] || '#9aa4ad',
    damaged: state === 5,
    badgeClass: badgeClass,
    badgeHtml: badgeHtml,
    badgeText: '',
    title: title,
  };
}

export function itemAria(m) {
  return m.name + '（' + stateText(m.state) + '）';
}

/**
 * 维修手段选项（确认气泡列全部四类，不可用置灰）。
 * @param {object} rep repairers 快照
 * @returns {object[]}
 */
export function buildOptions(rep) {
  var out = [];
  if (!rep) return out;
  (rep.skills || []).forEach(function (s) {
    out.push({
      key: 'skill:' + s.skillId,
      kind: 'skill',
      skillId: s.skillId,
      label: s.name || '修理技能 ' + s.skillId,
      sub: '剩余 ' + s.times + ' 次',
      disabled: !(s.times > 0),
    });
  });
  var c = rep.castle || {};
  out.push({
    key: 'castle',
    kind: 'castle',
    skinId: c.skinId || 0,
    label: '城防技能',
    sub: c.active ? '可用' : '未生效',
    disabled: !c.active,
  });
  var g = rep.grail || { times: 0 };
  out.push({
    key: 'grail',
    kind: 'grail',
    label: '圣杯修复',
    sub: '剩余 ' + (g.times || 0) + ' 次',
    disabled: !(g.times > 0),
  });
  (rep.items || []).forEach(function (it) {
    out.push({
      key: 'item:' + it.itemId,
      kind: 'item',
      itemId: it.itemId,
      label: it.name || '道具 ' + it.itemId,
      sub: '持有 ' + it.amount,
      disabled: !(it.amount > 0),
    });
  });
  return out;
}

/**
 * 自动首选手段：按面板配置顺序取第一个可用项。
 * @param {object[]} options buildOptions 产物
 * @param {string[]} order 面板顺序
 * @param {Object<string,boolean>} off 不参与集合
 * @returns {object|null}
 */
export function pickAutoOption(options, order, off) {
  for (var k = 0; k < order.length; k++) {
    var kind = order[k];
    if (off[kind]) continue;
    for (var i = 0; i < options.length; i++) {
      if (options[i].kind === kind && !options[i].disabled) return options[i];
    }
  }
  return null;
}

/**
 * 确认气泡 HTML（事件绑定留在 dock/view）。与其余槽共用统一弹层骨架：
 * 固定头部（标题/副标题）+ 唯一可滚动正文 .bd + 固定底栏 .acts（左辅助链接、主按钮、最右关闭）。
 * 自动/手工切换只换 .bd 内容，外框高度与底栏位置不变。
 * @param {object} confirm {mecha, selected, manual, options}
 * @param {number} nowSec 服务器秒
 * @returns {string}
 */
export function renderConfirmHtml(confirm, nowSec) {
  var m = confirm.mecha;
  var remain = Math.max(0, (m.cureCd || 0) - nowSec);
  var sel = confirm.selected;
  var body;
  if (confirm.manual) {
    body =
      '<div class="opts" role="radiogroup" aria-label="维修手段">' +
      confirm.options
        .map(function (o) {
          var checked = sel && sel.key === o.key;
          return (
            '<button type="button" class="opt" role="radio" aria-checked="' +
            (checked ? 'true' : 'false') +
            '" data-key="' +
            esc(o.key) +
            '"' +
            (o.disabled ? ' disabled' : '') +
            '><span class="nm">' +
            esc(o.label) +
            '</span><span class="cnt">' +
            esc(o.sub) +
            '</span></button>'
          );
        })
        .join('') +
      '</div>';
  } else {
    body =
      '<div class="auto">将使用：<b>' +
      esc(sel ? sel.label : '暂无可用手段') +
      '</b>' +
      (sel ? ' · ' + esc(sel.sub) : '') +
      '</div>';
  }
  return (
    '<div class="hd"><span class="tt">维修「' +
    esc(m.name) +
    '」</span></div>' +
    '<div class="sub">剩余 ' +
    fmtRemain(remain) +
    ' · ' +
    (confirm.manual ? '手动选择，不自动换手段' : '自动择优，被拒自动换下一种') +
    '</div>' +
    '<div class="bd">' +
    body +
    '</div>' +
    '<div class="acts">' +
    '<button type="button" class="link">' +
    (confirm.manual ? '收起列表' : '手动选择') +
    '</button>' +
    '<button type="button" class="ok"' +
    (sel ? '' : ' disabled') +
    '>确认维修' +
    (sel ? '<kbd class="kbd">Y</kbd>' : '') +
    '</button>' +
    '<button type="button" class="close">取消</button></div>'
  );
}
