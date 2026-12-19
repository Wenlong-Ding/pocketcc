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
/** @type {number} 面板宽度（px，固定窗口宽）；左树侧栏固定 180px，余量给右侧设置列。
 * 视口宽度不足 1016 时由 CSS max-width:calc(100vw-16px) 收窄；≥720 视口启用组子项两列网格。 */
export const PANEL_W = 1000;
/** @type {number} 面板高度（px，固定窗口高）：右侧设置区内部滚动，切换功能项不改窗口尺寸与位置。
 * 视口更矮时由 CSS max-height:calc(100vh-16px) 封顶。 */
export const PANEL_H = 700;
/** @type {string} 图标位置存储键（属 UID 命名空间） */
export const POS_KEY = 'pocketcc.ui.iconPos';
/** @type {string} 面板主题存储键：走 raw 通道（不随 UID 隔离）——主题是设备偏好，换号不该跟着变。
 * 取值 'auto'（跟随系统）| 'dark' | 'light'；缺省按 'auto'。 */
export const THEME_KEY = `${STORAGE_ROOT}.ui.theme`;
/** @type {string} 欢迎页「不再显示」标记键：走 raw 通道（不随 UID 隔离）——告知面向使用者本人，换号不该重弹 */
export const WELCOME_KEY = `${STORAGE_ROOT}.ui.welcomeHidden`;
/** @type {number} 桌面端运行日志区最多保留的行数；达到上限即触发自动导出轮转 */
export const LOG_MAX_ROWS = 300;
/** @type {string} 桌面端运行日志「自动导出」开关存储键：raw 通道设备偏好，true=开启，缺省关闭 */
export const LOG_AUTO_EXPORT_KEY = `${STORAGE_ROOT}.ui.logAutoExport`;
