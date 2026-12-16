/**
 * 战备坞「道具类」槽的环/角标/气泡（城皮技能、阿米药剂、护盾共用；dock/view 只做 DOM 与事件装配）。
 *
 * 投影字段约定（cityskill/potion/shield 三个控制器统一产出）：
 *   kind    'citySkill' | 'potion' | 'shield'
 *   src     shield 专用 'item' | 'skill'
 *   name / iconPath
 *   usable  当前能否执行（false 时按钮置灰；原因走 note）
 *   note    不可用/补充说明（短句）
 *   effect  效果一句话（气泡主体）
 *   actionLabel 可用时按钮文案（使用/续时/替换护盾/开启护盾）
 *   status  状态短语（气泡副标题；tick 复用做倒计时刷新）
 *   active / activeEnd / remainSec / durationSec  生效期环与倒计时（activeEnd 为绝对结束时刻，逐秒重算）
 *   count   可用次数（护盾未启用时角标显示，道具盾=持有量、能量罩=0/1）
 *   cdEnd / cdSec  结束后冷却（仅能量罩有；绝对结束时刻 + 冷却总长）
 */
import { esc, fmtRemain } from '../dock/format.js';

const COLOR_OK = '#8fd14f';
const COLOR_WARN = '#ffcc55';
const COLOR_COOL = '#58b0ff';
const COLOR_OFF = '#6f7f8e';
const BADGE_OFF = 'badge txt off';

/**
 * 单槽环与角标。
 * @param {object} m 投影
 * @param {number} nowSec 服务器秒
 * @returns {{ratio:number,color:string,damaged:boolean,badgeClass:string,badgeHtml:string,badgeText:string,title:string}}
 */
export function ringView(m, nowSec) {
  var ratio = 0;
  var color = COLOR_OFF;
  var badgeClass = 'badge';
  var text = '';
  if (m.kind === 'citySkill') {
    // 生效期与冷却期都按绝对结束时刻逐秒重算（投影 30s 才重建一次，不能用投影时的快照）
    var effRemain = m.effectActive ? remainAt(m.effectEnd, m.effectRemainSec, nowSec) : 0;
    var cdRemain = remainAt(m.cdEnd, m.remainSec, nowSec);
    if (!m.owned) {
      badgeClass = BADGE_OFF;
      text = '无';
    } else if (m.effectActive && (effRemain > 0 || !(Number(m.effectEnd) > 0))) {
      ratio = m.effectSec > 0 && effRemain > 0 ? clamp01(effRemain / m.effectSec) : 1;
      color = COLOR_COOL;
      badgeClass = 'badge txt info';
      text = '效';
    } else if (usableNow(m, nowSec)) {
      ratio = 1;
      color = COLOR_OK;
      badgeClass = 'badge txt ok';
      text = '可';
    } else if (cdRemain > 0) {
      // 冷却环按「剩余/总时长」从满圈递减；每日次数型总量缺失时保持满圈，由副标题倒计时说明进度
      var cdSec = Number(m.durationSec) || 0;
      ratio = cdSec > 0 ? clamp01(cdRemain / cdSec) : 1;
      color = COLOR_WARN;
      badgeClass = 'badge txt warn';
      text = 'CD';
    } else {
      ratio = 0;
      color = COLOR_OFF;
      badgeClass = BADGE_OFF;
      text = '尽';
    }
  } else if (m.kind === 'potion') {
    if (activeNow(m, nowSec)) {
      // 生效中属于「进行中」：蓝环按绝对结束时刻逐秒递减，与角标「续」同相位
      var potionRemain = remainAt(m.activeEnd, m.remainSec, nowSec);
      ratio = clamp01(potionRemain / Math.max(1, m.durationSec || 1800));
      color = COLOR_COOL;
      badgeClass = 'badge txt info';
      text = '续';
    } else if (m.usable) {
      ratio = 1;
      color = COLOR_OK;
      badgeClass = 'badge txt ok';
      text = '×' + (Number(m.stock) || 0);
    } else {
      badgeClass = BADGE_OFF;
      text = '缺';
    }
  } else if (m.kind === 'shield') {
    if (m.locked) {
      badgeClass = BADGE_OFF;
      text = '锁';
    } else if (activeNow(m, nowSec)) {
      // 开盾后：环 = 护盾持续时长倒计时（绝对结束时刻逐秒重算）
      var activeRemain = remainAt(m.activeEnd, m.remainSec, nowSec);
      var dur = Number(m.durationSec) || 0;
      ratio = dur > 0 ? clamp01(activeRemain / dur) : 1;
      color = COLOR_COOL;
      badgeClass = 'badge txt info';
      text = '盾';
    } else if (shieldUsableNow(m, nowSec)) {
      // 未开盾：角标显示可用次数（道具持有量 / 能量罩 0-1 次）
      ratio = 1;
      color = COLOR_OK;
      badgeClass = 'badge txt ok';
      text = '×' + shieldCountNow(m, nowSec);
    } else if (shieldCdLeft(m, nowSec) > 0) {
      // 护盾到点后的冷却（能量罩）：环走冷却 CD 倒计时
      var cdLeft = shieldCdLeft(m, nowSec);
      var cdLen = Number(m.cdSec) || 0;
      ratio = cdLen > 0 ? clamp01(cdLeft / cdLen) : 1;
      color = COLOR_WARN;
      badgeClass = 'badge txt warn';
      text = 'CD';
    } else {
      badgeClass = BADGE_OFF;
      text = m.gate === false ? '禁' : '缺';
    }
  }
  return {
    ratio: ratio,
    color: color,
    damaged: false,
    badgeClass: badgeClass,
    badgeHtml: '',
    badgeText: text,
    title: statusLine(m, nowSec),
  };
}

export function itemAria(m) {
  return m.name + '（' + statusLine(m, 0) + '）';
}

/**
 * 副标题/悬停状态短语（tick 每秒原位刷新，避免整泡重绘）。
 * @param {object} m 投影
 * @param {number} nowSec 服务器秒（生效/冷却剩余按绝对结束时刻逐秒重算）
 * @returns {string}
 */
export function statusLine(m, nowSec) {
  if (m.kind === 'citySkill') {
    if (!m.owned) return '未拥有';
    var effRemain = m.effectActive ? remainAt(m.effectEnd, m.effectRemainSec, nowSec) : 0;
    if (m.effectActive && (effRemain > 0 || !(Number(m.effectEnd) > 0))) {
      var left = dailyLeft(m);
      var tail = usableNow(m, nowSec)
        ? left > 0
          ? ' · 今日还可释放 ' + left + ' 次'
          : ' · 可再次释放'
        : '';
      return (effRemain > 0 ? '生效中 · 剩余 ' + fmtRemain(effRemain) : '生效中') + tail;
    }
    if (usableNow(m, nowSec)) {
      var can = dailyLeft(m);
      return can > 0 ? '可释放 · 今日剩余 ' + can + ' 次' : '可释放';
    }
    var cdRemain = remainAt(m.cdEnd, m.remainSec, nowSec);
    if (cdRemain > 0)
      return m.dailyLock ? '次日 0 点恢复 · ' + fmtRemain(cdRemain) : '冷却 ' + fmtRemain(cdRemain);
    return '暂不可释放';
  }
  if (m.kind === 'potion') {
    if (activeNow(m, nowSec))
      return '生效中 · 剩余 ' + fmtRemain(remainAt(m.activeEnd, m.remainSec, nowSec));
    return m.stock > 0 ? '持有 ×' + m.stock + ' · 可叠加时长' : '背包无库存';
  }
  if (m.kind === 'shield') {
    if (m.locked) return '特技未解锁';
    if (activeNow(m, nowSec)) {
      var activeRemain = remainAt(m.activeEnd, m.remainSec, nowSec);
      var canExtend = m.src === 'item' && m.usable ? ' · 可续时' : '';
      return '护盾生效 · 剩余 ' + fmtRemain(activeRemain) + canExtend;
    }
    var cdLeft = shieldCdLeft(m, nowSec);
    if (cdLeft > 0) return '冷却 ' + fmtRemain(cdLeft);
    if (shieldUsableNow(m, nowSec)) {
      if (m.src === 'item') return '未开启 · 持有 ×' + shieldCountNow(m, nowSec);
      return '可释放';
    }
    if (m.gate === false) return '当前不可开盾（战争狂热/危险区）';
    return m.src === 'item' ? '背包暂无该护盾' : '暂不可释放';
  }
  return m.name || '';
}

/**
 * 气泡正文（统一弹层骨架：固定头部标题/状态 + 唯一可滚动正文 .bd + 固定底栏 .acts；
 * 事件绑定在 dock/view）。底栏顺序统一为主按钮在前、关闭最右；在途只改按钮文案不改外高。
 * @param {object} m 投影
 * @param {number} nowSec 服务器秒
 * @param {boolean} pending 请求在途（按钮置灰）
 * @returns {string}
 */
export function renderGearHtml(m, nowSec, pending) {
  var title = m.kind === 'shield' && m.src === 'skill' ? '秘密武器护盾' : m.name;
  var note = m.note ? '<div class="note">' + esc(m.note) + '</div>' : '';
  var effect = m.effect ? '<div class="auto">' + esc(m.effect) + '</div>' : '';
  var canUse = usableNow(m, nowSec);
  // 不可用时不再画一个死的「不可用」按钮：原因交给状态/说明，操作行只留关闭
  var btn = canUse
    ? '<button type="button" class="ok" data-gear-use="1"' +
      (pending ? ' disabled' : '') +
      '>' +
      esc(pending ? '发送中…' : m.actionLabel || '使用') +
      (pending ? '' : '<kbd class="kbd">Y</kbd>') +
      '</button>'
    : '';
  return (
    '<div class="hd"><span class="tt">' +
    esc(title) +
    '</span></div>' +
    '<div class="sub">' +
    esc(statusLine(m, nowSec)) +
    '</div>' +
    '<div class="bd">' +
    effect +
    note +
    '<div class="note">手动确认后使用，不会自动释放。</div>' +
    '</div>' +
    // 关闭是默认按钮，Y/Enter 都能触发，但不显示键帽提示
    '<div class="acts">' +
    btn +
    '<button type="button" class="close">关闭</button>' +
    '</div>'
  );
}

function dailyLeft(m) {
  var per = Number(m.timesPerDay) || 0;
  if (!(per > 0)) return -1;
  return Math.max(0, per - (Number(m.count) || 0));
}

/** 当前是否可执行：冷却到点即算可释放（投影 30s 才重建，不能让环/按钮在冷却结束后继续灰着） */
function usableNow(m, nowSec) {
  if (m.kind === 'shield') return shieldUsableNow(m, nowSec);
  if (m.usable) return true;
  if (!m.owned || m.dailyLock) return false;
  var end = Number(m.cdEnd) || 0;
  return end > 0 && nowSec > 0 && nowSec >= end;
}

/** 剩余秒：优先按绝对结束时刻与 nowSec 实时算，缺时刻（0/-1）回落投影快照 */
function remainAt(endTs, fallback, nowSec) {
  var end = Number(endTs) || 0;
  if (end > 0 && nowSec > 0) return Math.max(0, end - nowSec);
  return Math.max(0, Number(fallback) || 0);
}

/** 生效中：按绝对结束时刻实时判定（投影 30s 才重建，不能让已到点的效果继续显示生效） */
function activeNow(m, nowSec) {
  var end = Number(m.activeEnd) || 0;
  if (end > 0 && nowSec > 0) return nowSec < end;
  return !!m.active;
}

/** 护盾到点后的冷却剩余（仅能量罩有）：优先绝对时刻，缺 nowSec 回落投影快照 */
function shieldCdLeft(m, nowSec) {
  var end = Number(m.cdEnd) || 0;
  if (end > 0 && nowSec > 0) return Math.max(0, end - nowSec);
  if (m.active || m.usable) return 0;
  return Math.max(0, Number(m.remainSec) || 0);
}

/** 当前是否可开/可释放：能量罩冷却到点即点亮（投影 30s 才重建，不能让按钮在冷却结束后继续灰着） */
function shieldUsableNow(m, nowSec) {
  if (m.usable) return true;
  if (m.locked || activeNow(m, nowSec)) return false;
  if (m.src !== 'skill') return false; // 道具盾的禁/缺以投影为准
  var end = Number(m.cdEnd) || 0;
  return end > 0 && nowSec > 0 && nowSec >= end;
}

/** 可用次数：能量罩是 0/1，冷却到点后实时回到 1 */
function shieldCountNow(m, nowSec) {
  if (m.src === 'skill') return shieldUsableNow(m, nowSec) ? 1 : 0;
  return Number(m.count) || 0;
}

function clamp01(v) {
  if (!(v > 0)) return 0;
  return v > 1 ? 1 : v;
}
