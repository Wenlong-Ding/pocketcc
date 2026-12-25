// 移动触控纯 DOM 交互层（共享模块）：Android App 与移动浏览器扩展宿主（iOS Orion 等）共用同一份实现。
// 只做与壳无关的 UI 行为：
//   1. 大视口整体缩放（模拟器/平板高 DPR WebView 与 PC 同屏占率）与浮动图标直径收紧；
//   2. 把面板缩放系数注入共享自绘下拉（实现见 core/select-menu.js，PC 同样安装）；
//   3. 宿主挂载/重挂观察与 resize 重绑。
// Android 壳专有行为（返回键 __pccMobileBack、长按 openAppMenu、notifyUiReady/notifyLoginPage）留在
// mobile/js/mobile-ui.js；扩展远程体在 mountUI() 检测到移动扩展宿主时直接安装本模块。
//
// 移动端 UI 缩放：模拟器/平板是大视口 + 高 DPR 的 WebView，pocketcc 面板沿用桌面固定 px
// （520 宽 / 13px 字 / 44px 图标）会显得比 PC 大一截。这里按「与 PC Chrome 同屏占率」整体缩放后再收紧一档（SHRINK）：
// 视口每窄 1px 就等比缩 1/1712（1712 是 PC 端典型视口，面板 520 宽约占 30.4%），
// 再乘 SHRINK（大屏安卓上 30% 屏占率仍显大，整体再小约 22%）；
// 视口 >=1712 时同屏占率系数封顶 1 —— 即「不放大」的极限是 PC 尺寸×SHRINK。
// 面板用 transform: scale 整体等比（内部布局/字号/行高与 PC 完全一致，只是变小），
// transform-origin: top right 让视觉右缘仍贴图标右缘（placePanel 按布局宽定位）。
// 图标是 panel 外的独立 fixed 元素，用宿主变量 --pc-icon-size 单独缩；这个变量任何档位都不能删
// （core/ui 已按视口短边写好手机尺寸，删掉会回退桌面 44px，真机反馈过大、误触频发）。
// 只看宽度：<900（竖屏手机/平板）不注入，交面板自带响应式（原生 1x，与竖屏下巴的游戏 UI 同尺度）；
// 大屏横屏（≥900）才按 PC 屏占率·SHRINK 缩。
// 原生 <select> 弹窗是系统控件：字体/字号/配色/缩放都不受页面 CSS 控制，与面板格格不入；
// 自绘下拉已抽到 core/select-menu.js（三端共用）；这里只注入大屏缩放档，让弹层字号/间距随 --u 与面板同档。
// 临时调档：chrome://inspect 控制台里 localStorage['pocketcc.mobile.uiScale'] = 0.7（0.4~1.6）或 'off'，刷新生效。

import { installSelectDropdown, isSelectMenuOpen, closeSelectMenu } from './select-menu.js';

const HOST_ID = 'pocketcc-host';
const STYLE_FLAG = 'data-pcc-mobile-scale';
const SCALE_KEY = 'pocketcc.mobile.uiScale';
/** @type {number} PC Chrome 典型视口宽（对齐基准） */
const PC_VIEWPORT = 1712;
/** @type {number} 大屏安卓再收紧系数：PC 同屏占率（~30%）在该类设备上仍偏大，整体再乘此值 */
const SHRINK = 0.78;
/** @type {{icon:number}} 桌面设计基准（与 core/ui/consts.js 同口径） */
const BASE = { icon: 44 };

/**
 * 字号补偿：布局随 scale 缩了 SHRINK，但基准字号要抬回「未乘 SHRINK 的同屏占率档」，
 * 否则字会跟着同比变小（269px 面板里 6.7px 视觉字不可读）。
 * 视觉字号 = 本值 × scale = 原 clamp(12,8+1vw,13) × (视口/1712)，与旧的同屏占率档一致。
 * @type {string} 可直接嵌入 CSS 的 font-size 表达式
 */
const FS_BOOST = `clamp(${(12 / SHRINK).toFixed(1)}px, calc((8px + 1vw) * ${(1 / SHRINK).toFixed(3)}), ${(13 / SHRINK).toFixed(1)}px)`;

/**
 * 读用户覆盖系数。
 * @returns {number|null|undefined} 数字=强制档；'off'=null 关闭；未设置=undefined 走自动档
 */
function override() {
  try {
    const raw = localStorage.getItem(SCALE_KEY);
    if (!raw) return undefined;
    if (raw === 'off') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0.4 && n < 1.6 ? n : undefined;
  } catch (e) {
    return undefined;
  }
}

/**
 * 自动档：窄视口（宽度 <900，含竖屏手机/平板）不缩，交给面板自带的响应式——
 * 竖屏下游戏本体 UI 本身就大，面板再按横屏的 1712 长边占率缩到 0.52 会显得图标/文字都很小；
 * 且原生 1x 不走 transform，文字在高 DPR 下不发虚。大视口按 PC 屏占率等比缩、再乘 SHRINK，封顶 1 不再放大。
 * @param {number} w 视口 CSS 宽
 * @returns {number} 缩放系数
 */
export function autoScale(w) {
  if (w < 900) return 1;
  return Math.min(1, w / PC_VIEWPORT) * SHRINK;
}

/**
 * 图标直径：手机（短边 <550）比 core 的短边 8% 再收紧一档（360→24、430→29），
 * 真机反馈 44px 在游戏 HUD 上过大、误触频发；平板/桌面沿用 core 口径（26~44）。
 * @param {{innerWidth:number,innerHeight:number}} [win]
 * @returns {number} 图标直径（px，整数）
 */
export function iconPx(win) {
  const v = win || window;
  const short = Math.min(v.innerWidth, v.innerHeight);
  const phone = short < 550;
  const base = Math.round(short * (phone ? 0.068 : 0.08));
  return Math.max(phone ? 24 : 26, Math.min(BASE.icon, base));
}

/** 当前面板缩放系数；自绘下拉挂在 shadowRoot 顶层（不随面板 transform），按它逐项等比 */
let uiScale = 1;

/**
 * 应用一档缩放（幂等）。
 * @param {HTMLElement} host #pocketcc-host
 * @returns {void}
 */
function apply(host) {
  const root = host.shadowRoot;
  if (!root) return;
  installSelectDropdown(root, { getScale: () => uiScale });
  const forced = override();
  const scale = forced === null ? 1 : forced === undefined ? autoScale(window.innerWidth) : forced;
  uiScale = scale;
  const style = root.querySelector(`style[${STYLE_FLAG}]`);
  if (scale >= 0.999) {
    if (style) style.remove();
    // 1x 档不能 removeProperty：core/ui 写入的是按短边收敛的手机尺寸（29~34px），
    // 删掉后 CSS 回退桌面 44px（真机「图标过大、易误触」的根因）。这里显式收紧并加 important，
    // 同时压住 core 在 resize 时重写的非 important 值。
    host.style.setProperty('--pc-icon-size', `${iconPx()}px`, 'important');
    return;
  }
  let el = style;
  if (!el) {
    el = document.createElement('style');
    el.setAttribute(STYLE_FLAG, '1');
    root.appendChild(el);
  }
  const icon = Math.max(20, Math.round(BASE.icon * scale));
  const s = scale.toFixed(3);
  // 面板布局/图标随 scale 缩小，基准字号用 --pc-fs 覆盖抬回同屏占率档（修字体随缩变小）。
  // max-height 也要除回 scale：否则 100vh/56vh 会被 transform 连带缩掉（640 屏上内容区只剩 186px）。
  // 目标（对齐 PC 端）：面板与内容区都随内容自适应高度，不固定撑满；上限为可视区—
  // 面板≤视口-16，内容区再扣掉头部/内边距（视觉约 116px），避免底部留白也避免超出屏幕。
  el.textContent =
    `.pc-panel{transform:scale(${s});transform-origin:top right;--pc-fs:${FS_BOOST};` +
    `max-height:calc((100vh - 16px) / ${s});}` +
    `.pc-pane{max-height:calc((100vh - 116px) / ${s});}`;
  host.style.setProperty('--pc-icon-size', `${icon}px`, 'important');
}

/**
 * 安装移动触控交互层（幂等由调用方保证：Android 入口只执行一次、扩展 mountUI 亦只挂一次）。
 * 等待 body 就绪后观察宿主挂载并应用缩放/自绘下拉；每次宿主变化/窗口 resize 触发 onChange。
 * @param {{onChange?: (host: HTMLElement|null) => void}} [options]
 * @returns {{isMenuOpen: () => boolean, closeMenu: () => void, apply: () => void}}
 */
export function installMobileTouchUI(options) {
  const onChange = options && typeof options.onChange === 'function' ? options.onChange : null;
  /** 宿主由远程体动态挂到 body：找到就应用并应用附加层，未挂上则等 MutationObserver */
  function bind() {
    const host = document.getElementById(HOST_ID);
    if (host) apply(host);
    if (onChange) onChange(host);
  }

  /** document_start 时 body 可能未解析：先等 body 出现，再只观察它的直接子节点（避开游戏 DOM 高频变动） */
  function watch() {
    if (!document.body) {
      const mo = new MutationObserver(() => {
        if (document.body) {
          mo.disconnect();
          watch();
        }
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
      return;
    }
    new MutationObserver(bind).observe(document.body, { childList: true });
    window.addEventListener('resize', bind);
    bind();
  }

  watch();
  return {
    isMenuOpen: isSelectMenuOpen,
    closeMenu: closeSelectMenu,
    apply: () => {
      const host = document.getElementById(HOST_ID);
      if (host) apply(host);
    },
  };
}
