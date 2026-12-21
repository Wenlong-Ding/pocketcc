// 面板主题：深色 / 浅色 / 跟随系统 三态（标题栏按钮循环切换，raw 通道按设备记忆）。
// 本模块只做一件事：把偏好解析成面板根上的 data-theme 属性；颜色全部由 panel-css 的 token 覆盖块接管
// （.pc-panel 上是深色默认值，[data-theme="light"] 是浅色覆盖）。跟随系统档监听 prefers-color-scheme 即时重解析。
import { storage } from '../storage.js';
import { THEME_KEY } from './consts.js';

/** @type {string[]} 切换循环顺序：跟随系统 → 深色 → 浅色 → 回跟随系统 */
const PREFS = ['auto', 'dark', 'light'];
const ZH = { auto: '跟随系统', dark: '深色', light: '浅色' };

/**
 * 三态按钮图标（描边风，对齐标题栏其他图标；auto=半填充圆盘）
 * @type {Object<string,string>}
 */
const ICONS = {
  auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg>',
  light:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"/></svg>',
};

/**
 * 挂载主题控制：读存档偏好 → 应用 → 绑定按钮循环切换与系统深浅色监听。
 * @param {HTMLElement} panel 面板根（.pc-panel）
 * @param {HTMLElement|null} btn 标题栏主题按钮（#pc-theme）
 * @returns {Promise<void>}
 */
export async function mountTheme(panel, btn) {
  if (!panel || !btn) return;
  let pref = 'auto';
  try {
    const saved = await storage.getRaw(THEME_KEY);
    if (PREFS.includes(saved)) pref = saved;
  } catch (e) {
    /* 读盘失败按跟随系统跑，不阻断面板 */
  }
  const mql =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: light)')
      : null;

  /** 解析偏好并在面板根上落 data-theme，同时同步按钮图标与说明 */
  function apply() {
    const resolved = pref === 'auto' ? (mql && mql.matches ? 'light' : 'dark') : pref;
    panel.dataset.theme = resolved;
    btn.innerHTML = ICONS[pref];
    const cur = pref === 'auto' ? `（当前${resolved === 'light' ? '浅色' : '深色'}）` : '';
    const label = `主题：${ZH[pref]}${cur}（点击切换）`;
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }

  // 跟随系统档：系统深浅色切换时即时重解析（auto 之外不动，手动档以用户选择为准）
  if (mql) {
    const onChange = () => {
      if (pref === 'auto') apply();
    };
    if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onChange);
    else if (typeof mql.addListener === 'function') mql.addListener(onChange);
  }

  btn.addEventListener('click', () => {
    pref = PREFS[(PREFS.indexOf(pref) + 1) % PREFS.length];
    apply();
    storage.setRaw(THEME_KEY, pref).catch(() => {});
  });
  apply();
}
