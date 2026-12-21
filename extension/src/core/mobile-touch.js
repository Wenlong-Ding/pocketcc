// 移动触控纯 DOM 交互层（共享模块）：Android App 与移动浏览器扩展宿主（iOS Orion 等）共用同一份实现。
// 只做与壳无关的 UI 行为：
//   1. 大视口整体缩放（模拟器/平板高 DPR WebView 与 PC 同屏占率）与浮动图标直径收紧；
//   2. 原生 <select> → 面板同款自绘下拉（字体/字号/配色/缩放不受系统控件影响）；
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
// 这里在 shadowRoot 上拦截默认弹窗，改为面板同款自绘下拉（字体栈、字号随 scale、配色圆角对齐 .pc-panel）。
// 临时调档：chrome://inspect 控制台里 localStorage['pocketcc.mobile.uiScale'] = 0.7（0.4~1.6）或 'off'，刷新生效。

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

/** 当前面板缩放系数；弹层挂在 body 拿不到 .pc-panel 的 transform，按它逐项等比 */
let uiScale = 1;
/** 打开中的下拉 @type {{el:HTMLDivElement, sel:HTMLSelectElement}|null} */
let menuCtx = null;

/**
 * 应用一档缩放（幂等）。
 * @param {HTMLElement} host #pocketcc-host
 * @returns {void}
 */
function apply(host) {
  const root = host.shadowRoot;
  if (!root) return;
  interceptSelects(root);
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

// ── 原生 select → 面板同款下拉 ──────────────────────────────────────────
// 系统 <select> 弹窗是系统控件：字体、字号、配色、缩放都不受页面控制。
// 大视口下 .pc-panel 整体缩到 ~0.5，系统弹窗仍是 16sp 系统字，与面板判若两套界面。
// 这里在 shadowRoot 捕获 select 的触摸/按下事件、阻止默认弹窗，改为自绘列表：
// 字体栈、字号（乘当前面板 scale）、配色、圆角全部沿用 .pc-panel 同一套值。
/** 弹层根节点属性（选择器前缀与幂等标记） */
const MENU_FLAG = 'data-pcc-select-menu';

/**
 * 注入一次弹层样式到 select 所在的根（shadowRoot 内样式不穿透，必须进同一棵树）；
 * --u 由每个菜单元素自带（打开时的 uiScale）。
 * @param {Node} scope shadowRoot 或 document
 * @returns {void}
 */
function ensureMenuCss(scope) {
  if (scope.querySelector(`style[${MENU_FLAG}-css]`)) return;
  const st = document.createElement('style');
  st.setAttribute(`${MENU_FLAG}-css`, '1');
  // 字号公式与 .pc-panel 的 --pc-fs 同源（clamp(12px, 8px + 1vw, 13px)），但面板在 1x（竖屏/手机原生档）
  // 时不覆盖 --pc-fs、在缩放档才换成 FS_BOOST，故布局字号由 --fs-fl 逐弹层传入（buildMenu 按 uiScale 算），
  // 视觉字号 = 布局字号 × --u（即面板内的同档视觉字）。
  st.textContent = `
      [${MENU_FLAG}]{position:fixed;z-index:2147483647;box-sizing:border-box;max-width:calc(100vw - 16px);
        max-height:60vh;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;
        padding:calc(4px * var(--u,1));border-radius:calc(12px * var(--u,1));
        background:rgba(18,22,30,.97);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
        border:1px solid rgba(255,255,255,.16);box-shadow:0 10px 36px rgba(0,0,0,.55);
        color:#e8eef7;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;
        font-size:calc(var(--fs-fl, ${FS_BOOST}) * var(--u,1));line-height:1.6;
        -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
        -webkit-tap-highlight-color:transparent;user-select:none;}
      [${MENU_FLAG}] .pcc-mgroup{padding:calc(6px * var(--u,1)) calc(10px * var(--u,1)) calc(2px * var(--u,1));
        color:#9db3cc;font-size:calc(var(--fs-fl, ${FS_BOOST}) * var(--u,1) * .85);letter-spacing:.5px;}
      [${MENU_FLAG}] .pcc-mitem{padding:calc(7px * var(--u,1)) calc(10px * var(--u,1));border-radius:calc(8px * var(--u,1));
        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;}
      [${MENU_FLAG}] .pcc-mitem + .pcc-mitem,[${MENU_FLAG}] .pcc-mgroup + .pcc-mitem{margin-top:calc(2px * var(--u,1));}
      [${MENU_FLAG}] .pcc-mitem[data-on="1"]{background:rgba(90,160,255,.24);color:#cfe8ff;}
      [${MENU_FLAG}] .pcc-mitem:active{background:rgba(120,180,255,.18);}
      [${MENU_FLAG}] .pcc-mitem[aria-disabled="1"]{opacity:.4;pointer-events:none;}`;
  (scope === document ? document.head : scope).appendChild(st);
}

/**
 * 按 select 的 option/optgroup 生成菜单项（结构与原生弹窗一致，但样式走面板 token）。
 * @param {HTMLSelectElement} sel 被点击的下拉
 * @returns {HTMLDivElement} 未定位的弹层
 */
function buildMenu(sel) {
  ensureMenuCss(sel.getRootNode());
  const menu = document.createElement('div');
  menu.setAttribute(MENU_FLAG, '1');
  menu.style.setProperty('--u', uiScale.toFixed(3));
  // 1x 档面板不覆盖 --pc-fs（原生 clamp），缩放档才是 FS_BOOST；菜单字号需与面板内文字同档
  menu.style.setProperty(
    '--fs-fl',
    uiScale >= 0.999 ? 'clamp(12px, calc(8px + 1vw), 13px)' : FS_BOOST,
  );
  const addItem = (opt) => {
    const item = document.createElement('div');
    item.className = 'pcc-mitem';
    item.textContent = (opt.textContent || '').trim();
    if (opt.value === sel.value) item.setAttribute('data-on', '1');
    if (opt.disabled) {
      item.setAttribute('aria-disabled', '1');
    } else {
      item.addEventListener('click', () => pickOption(sel, opt.value));
    }
    menu.appendChild(item);
  };
  for (const child of Array.from(sel.children)) {
    if (child.tagName === 'OPTGROUP') {
      const title = document.createElement('div');
      title.className = 'pcc-mgroup';
      title.textContent = (child.label || '').trim();
      menu.appendChild(title);
      for (const opt of Array.from(child.children)) addItem(opt);
    } else if (child.tagName === 'OPTION') {
      addItem(child);
    }
  }
  return menu;
}

/**
 * 以 select 的视口矩形为锚定位弹层：优先向下展开，下方放不下翻到上方，左右夹在视口内。
 * 先隐藏挂载再测量，避免首帧闪跳。
 * @param {HTMLDivElement} menu 弹层
 * @param {HTMLSelectElement} sel 锚点下拉
 * @param {Node} mount 挂载点：select 所在 shadowRoot（不能挂 host 的 light DOM——没有 slot 不会渲染）
 */
function placeMenu(menu, sel, mount) {
  const r = sel.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  menu.style.visibility = 'hidden';
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.style.minWidth = `${Math.min(Math.max(Math.round(r.width), Math.round(160 * uiScale)), vw - 16)}px`;
  mount.appendChild(menu);
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  const left = Math.min(Math.max(8, r.left), Math.max(8, vw - mw - 8));
  let top = r.bottom + 4;
  if (top + mh > vh - 8) {
    const up = r.top - mh - 4;
    top = up >= 8 ? up : Math.max(8, vh - mh - 8);
  }
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  menu.style.visibility = '';
  const cur = menu.querySelector('.pcc-mitem[data-on="1"]');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

/** 关闭并移除弹层（幂等） */
function closeMenu() {
  if (!menuCtx) return;
  menuCtx.el.remove();
  menuCtx = null;
}

/**
 * 选中一项：写值 + 冒泡 change（面板在 .pc-panel 上委托，按 option 原类型回写并热更）。
 * 与原生意图一致：值未变化不派发。
 * @param {HTMLSelectElement} sel 下拉
 * @param {string} value 选项值
 */
function pickOption(sel, value) {
  closeMenu();
  if (sel.value === value) return;
  sel.value = value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * 开/关弹层；同一 select 再点一次收起（默认弹窗已被 interceptSelects 拦掉）。
 * 菜单挂 select 所在 shadowRoot 的顶层（不在 .pc-panel 内，故 fixed 不随面板 transform）：
 * 一是 shadow 内事件在 document 上 target 被重定向为 host，壳的「点外部关面板」会放行；
 * 二是 host 的 light DOM 没有 slot，挂那里不渲染。
 * @param {HTMLSelectElement} sel 下拉
 */
function toggleMenu(sel) {
  if (menuCtx && menuCtx.sel === sel) {
    closeMenu();
    return;
  }
  closeMenu();
  const rootNode = sel.getRootNode();
  const mount = rootNode && rootNode.host ? rootNode : document;
  const menu = buildMenu(sel);
  placeMenu(menu, sel, mount);
  menuCtx = { el: menu, sel };
}

/** shadowRoot 只绑一次：拦 select 的 touchstart/mousedown，阻止系统弹窗并改开自绘列表 */
const boundRoots = new WeakSet();
const boundHosts = new WeakSet();
function interceptSelects(root) {
  if (boundRoots.has(root)) return;
  boundRoots.add(root);
  // Blink 只统计 light DOM 路径上的非 passive 触摸监听，shadowRoot 内的监听不计入可取消判定：
  // touchstart 会以 cancelable=false 抵达，preventDefault 失效，浏览器补发兼容 mousedown，
  // 与 touchstart 各自 toggle 一次 → 菜单刚打开就被同一手势关掉（轻点即收回，长按抑制兼容事件才留住）。
  // 在宿主上补一个非 passive 空监听（不拦截事件），让该子树的 touchstart 恢复可取消。
  const host = root.host;
  if (host && !boundHosts.has(host)) {
    boundHosts.add(host);
    host.addEventListener('touchstart', () => {}, { capture: true, passive: false });
  }
  /** 最近一次触摸抬起时刻：部分 WebView 不认 touchstart 的 preventDefault，仍会补发兼容 mousedown */
  let lastTouchEndAt = -Infinity;
  const onTouchEnd = () => {
    lastTouchEndAt = Date.now();
  };
  const onDown = (e) => {
    const t = e.target;
    const sel = t && t.closest ? t.closest('select') : null;
    if (!sel || sel.disabled || sel.multiple || sel.options.length === 0) return;
    if (e.type === 'mousedown') {
      const caps = e.sourceCapabilities;
      const fromTouch = (caps && caps.firesTouchEvents) || Date.now() - lastTouchEndAt < 700;
      if (fromTouch) {
        // 同一手势的兼容 mousedown：只拦系统弹窗，不再 toggle（否则刚打开的菜单被二次关掉）
        lastTouchEndAt = -Infinity;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    toggleMenu(sel);
  };
  root.addEventListener('touchstart', onDown, { capture: true, passive: false });
  root.addEventListener('mousedown', onDown, true);
  root.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
  root.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true });
  // shadow 内的 scroll 事件不 composed、不冒泡，document 级监听收不到；
  // 这里补一条兜底，保证鼠标滚轮等无触摸的滚动路径也能收起菜单。
  root.addEventListener(
    'scroll',
    (e) => {
      if (menuCtx && !menuCtx.el.contains(e.target)) closeMenu();
    },
    true,
  );
}

/** 全局收起条件：点外部（含点回原 select，交给 toggle 处理）、任意容器滚动、窗口尺寸变化 */
function watchMenuDismiss() {
  /**
   * 取事件的真实目标：shadow DOM 事件在 document 上被重定向为 host，必须用 composedPath。
   * @param {Event} e 事件
   * @returns {EventTarget} 真实目标
   */
  const realTarget = (e) => (e.composedPath && e.composedPath()[0]) || e.target;
  /**
   * 任意按下/触摸：目标不在菜单内且不是原 select 就收起。
   * @param {Event} e pointerdown / mousedown / touchstart
   * @returns {void}
   */
  const onDown = (e) => {
    if (!menuCtx) return;
    const t = realTarget(e);
    if (menuCtx.el.contains(t) || t === menuCtx.sel) return;
    closeMenu();
  };
  // 三通道都收：MuMu 等模拟器注入的输入不一定派发 pointerdown——
  // 鼠标可能只有 mousedown、触摸只有 touchstart，只挂 pointerdown 会出现「点空白不收起」。
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('touchstart', onDown, { capture: true, passive: true });
  // 菜单打开期间的 Esc 只用于收起菜单，不再下发给游戏（游戏界面的 Esc 行为保持不变）。
  document.addEventListener(
    'keydown',
    (e) => {
      if (!menuCtx || e.key !== 'Escape') return;
      e.stopPropagation();
      closeMenu();
    },
    true,
  );
  document.addEventListener(
    'scroll',
    (e) => {
      if (menuCtx && !menuCtx.el.contains(realTarget(e))) closeMenu();
    },
    true,
  );
  window.addEventListener('resize', closeMenu);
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

  watchMenuDismiss();
  watch();
  return {
    isMenuOpen: () => !!menuCtx,
    closeMenu,
    apply: () => {
      const host = document.getElementById(HOST_ID);
      if (host) apply(host);
    },
  };
}
