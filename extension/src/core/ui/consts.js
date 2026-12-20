// core/ui 共享常量：图标直径（设计上限/按视口收敛）、面板宽度、图标位置存储键、欢迎页「不再显示」标记键。
// 唯一切分缝之上层——被 panel-css / icon-pos / welcome / index 复用，本身只依赖通道常量。
import { STORAGE_ROOT } from '../constants.js';

/** @type {number} 浮动图标直径上限（px，桌面设计尺寸） */
export const ICON_SIZE = 44;
/** @type {number} 图标直径下限（px，仍高于 WCAG 2.5.8 的 24px 最小命中区） */
const ICON_MIN = 26;

/**
 * 按视口短边比例算浮动图标直径：手机（360~430px）约 29~34px，避免 44px 的小屏上盖住游戏 HUD、误触频发；
 * 视口短边 ≥550px（平板/桌面）封顶回设计尺寸 44px，桌面行为不变。旋转/分屏后短边变化，需重算。
 * @returns {number} 图标直径（px，整数）
 */
export function iconSize() {
  const short = Math.min(window.innerWidth, window.innerHeight);
  return Math.max(ICON_MIN, Math.min(ICON_SIZE, Math.round(short * 0.08)));
}
/** @type {number} 面板设计宽度（px，三端共用自动高度面板；= 128 左 TAB + 12 间距 + 400 右侧 pane + 14 左/6 右内边距 + 8 滚动条槽 + 1×2 边框）。
 * 右内边距 6 + 滚动条槽 8 与左内边距 14 对齐，lg 右栏 400px 容纳下田规则整行摘要（金-油-田-雷不省略）。
 * 视口宽度不足时由 CSS max-width:calc(100vw-16px - safe-area) 收窄。 */
export const PANEL_W = 570;
/** @type {string} 图标位置存储键（属 UID 命名空间） */
export const POS_KEY = 'pocketcc.ui.iconPos';
/** @type {string} 面板主题存储键：走 raw 通道（不随 UID 隔离）——主题是设备偏好，换号不该跟着变。
 * 取值 'auto'（跟随系统）| 'dark' | 'light'；缺省按 'auto'。 */
export const THEME_KEY = `${STORAGE_ROOT}.ui.theme`;
/** @type {string} 欢迎页「不再显示」标记键：走 raw 通道（不随 UID 隔离）——告知面向使用者本人，换号不该重弹 */
export const WELCOME_KEY = `${STORAGE_ROOT}.ui.welcomeHidden`;
/** @type {number} 行为日志浮窗最多保留的行数；超出时裁剪最早的行 */
export const LOG_MAX_ROWS = 300;
