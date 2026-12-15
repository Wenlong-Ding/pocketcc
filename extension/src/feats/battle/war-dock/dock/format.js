/** 坞气泡共享的文本格式化（机甲确认与兵种计划共用，避免两边各写一份）。 */

/**
 * 秒 → mm:ss（超过 1 小时用 h:mm）。
 * @param {number} sec 剩余秒
 * @returns {string}
 */
export function fmtRemain(sec) {
  var s = Math.max(0, Math.floor(sec));
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var r = s % 60;
  var mm = (m < 10 ? '0' : '') + m;
  var ss = (r < 10 ? '0' : '') + r;
  return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

/**
 * 转义文本节点（名字/文案进 innerHTML 前兜底）。
 * @param {any} s 原文
 * @returns {string}
 */
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
