// 日志等级单一真相：采集过滤（log-collect）、浮窗展示筛选与面板选择共用，避免各端点档位口径漂移。
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];
export const LOG_LEVEL_LABELS = {
  debug: '调试',
  info: '信息',
  warn: '警告',
  error: '错误',
};
const RANK = { debug: 0, info: 1, warn: 2, error: 3 };

/**
 * 归一化等级选择值；未知/缺省一律回退默认 debug（旧版默认 info 由 registry migrate 迁移）。
 * @param {*} v 用户配置或 UI 下拉值
 * @returns {'debug'|'info'|'warn'|'error'}
 */
export function normalizeLogLevel(v) {
  const s = String(v == null ? '' : v).toLowerCase();
  return Object.prototype.hasOwnProperty.call(RANK, s) ? s : 'debug';
}

/**
 * 某条日志级别是否达到展示/采集阈值（只升不降档：debug 全收；error 恒收）。
 * 未知级别归 info 档，避免新增等级在兼容分支里静默漏掉或越权通过 error 档。
 * @param {string} lvl 记录自身等级
 * @param {string} minLvl 玩家/配置选择的最低等级
 * @returns {boolean}
 */
export function logLevelAllows(lvl, minLvl) {
  const r = Object.prototype.hasOwnProperty.call(RANK, lvl) ? RANK[lvl] : RANK.info;
  return r >= RANK[normalizeLogLevel(minLvl)];
}
