/**
 * 面板 <select> 统一自绘下拉（三端共享）：
 * 系统原生 <select> 弹层是 OS 控件——配色/字号/缩放都不受面板 CSS 控制（PC 上按系统浅色渲染，
 * option 还继承面板浅色字，深色面板下白底浅字不可读；移动端与缩放档字号也对不上）。
 * 这里在 select 所在根上委托拦截原生弹层，改为挂到同一 ShadowRoot 顶层的自绘列表：
 *   - 配色：打开时从最近的 .pc-panel 计算样式读取主题 token（深/浅/跟随系统即时跟随）；
 *   - 缩放：由宿主注入 getScale（移动大屏档写 --u；PC 恒为 1），字号取 select 当前计算字号再乘 --u；
 *   - 交互：触屏 touchstart/mousedown（去重）、桌面鼠标 mousedown、键盘 ↑↓/Home/End/Enter/Space/Esc/Tab。
 */

/** 弹层根节点属性（选择器前缀与幂等标记） */
const MENU_FLAG = 'data-pcc-select-menu';
const MENU_CSS_FLAG = `${MENU_FLAG}-css`;

/** 无面板上下文（或取不到计算样式）时的深色兜底，与 panel-css 深色 token 同值 */
const FALLBACK_THEME = {
  bg: 'rgba(24,30,42,.985)',
  fg: '#e8eef7',
  muted: '#8b97a8',
  onFg: '#cfe8ff',
  onBg: 'rgba(90,160,255,.24)',
  hoverBg: 'rgba(120,180,255,.18)',
  w: '255,255,255',
  shadow: '0 10px 36px rgba(0,0,0,.55)',
  fontSize: 'clamp(12px, calc(8px + 1vw), 13px)',
  fontFamily:
    'system-ui,-apple-system,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif',
};

/** 打开中的下拉（全局同时只允许一个） @type {{el:HTMLDivElement, sel:HTMLSelectElement, entries:Array<{el:HTMLDivElement, value:string, disabled:boolean, on:boolean}>, active:number}|null} */
let menuCtx = null;
/** 根节点（ShadowRoot/Document）→ 缩放系数提供者 */
const rootOpts = new WeakMap();
const boundRoots = new WeakSet();
const boundHosts = new WeakSet();
let dismissBound = false;

function currentScale(sel) {
  const root = sel && typeof sel.getRootNode === 'function' ? sel.getRootNode() : null;
  const opts = root ? rootOpts.get(root) : null;
  const scale = opts ? opts.getScale() : 1;
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function computedStyle(el) {
  if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function')
    return null;
  try {
    return window.getComputedStyle(el);
  } catch (e) {
    return null;
  }
}

function readToken(cs, name, fallback) {
  if (!cs || typeof cs.getPropertyValue !== 'function') return fallback;
  try {
    return String(cs.getPropertyValue(name) || '').trim() || fallback;
  } catch (e) {
    return fallback;
  }
}

/**
 * 注入一次弹层样式到 select 所在的根（shadowRoot 内样式不穿透，必须进同一棵树）。
 * --u 由每个菜单元素自带（打开时的面板缩放档）。
 * @param {Node} scope shadowRoot 或 document
 * @returns {void}
 */
function ensureMenuCss(scope) {
  if (!scope || typeof scope.querySelector !== 'function') return;
  if (scope.querySelector(`style[${MENU_CSS_FLAG}]`)) return;
  const st = document.createElement('style');
  st.setAttribute(MENU_CSS_FLAG, '1');
  // 配色/字体全部走 --pcm-*（打开时从 .pc-panel 计算样式写入）与 --fs-fl/--u（字号随面板同档）
  st.textContent = `
      [${MENU_FLAG}]{position:fixed;z-index:2147483647;box-sizing:border-box;max-width:calc(100vw - 16px);
        max-height:60vh;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;
        padding:calc(4px * var(--u,1));border-radius:calc(12px * var(--u,1));
        background:var(--pcm-bg,rgba(24,30,42,.985));backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
        border:1px solid rgba(var(--pcm-w,255,255,255),.16);box-shadow:var(--pcm-shadow,0 10px 36px rgba(0,0,0,.55));
        color:var(--pcm-fg,#e8eef7);font-family:var(--pcm-font,${FALLBACK_THEME.fontFamily});
        font-size:calc(var(--fs-fl,13px) * var(--u,1));line-height:1.6;
        -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
        -webkit-tap-highlight-color:transparent;user-select:none;}
      [${MENU_FLAG}]::-webkit-scrollbar{width:calc(8px * var(--u,1));}
      [${MENU_FLAG}]::-webkit-scrollbar-track{background:transparent;}
      [${MENU_FLAG}]::-webkit-scrollbar-thumb{background:rgba(var(--pcm-w,255,255,255),.18);border-radius:calc(4px * var(--u,1));}
      [${MENU_FLAG}] .pcc-mgroup{padding:calc(6px * var(--u,1)) calc(10px * var(--u,1)) calc(2px * var(--u,1));
        color:var(--pcm-muted,#8b97a8);font-size:calc(var(--fs-fl,13px) * var(--u,1) * .85);letter-spacing:.5px;}
      [${MENU_FLAG}] .pcc-mitem{padding:calc(7px * var(--u,1)) calc(10px * var(--u,1));border-radius:calc(8px * var(--u,1));
        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;}
      [${MENU_FLAG}] .pcc-mitem + .pcc-mitem,[${MENU_FLAG}] .pcc-mgroup + .pcc-mitem{margin-top:calc(2px * var(--u,1));}
      [${MENU_FLAG}] .pcc-mitem[data-act="1"],[${MENU_FLAG}] .pcc-mitem:hover{background:var(--pcm-hover-bg,rgba(120,180,255,.18));}
      [${MENU_FLAG}] .pcc-mitem[data-on="1"]{background:var(--pcm-on-bg,rgba(90,160,255,.24));color:var(--pcm-on-fg,#cfe8ff);}
      [${MENU_FLAG}] .pcc-mitem[aria-disabled="1"]{opacity:.4;pointer-events:none;}`;
  const target = scope === document ? document.head || document.documentElement : scope;
  if (target && typeof target.appendChild === 'function') target.appendChild(st);
}

/**
 * 把面板当前主题 token 写到弹层的内联自定义属性上：
 * 弹层挂在 shadowRoot 顶层（.pc-panel 的兄弟节点），继承不到面板变量，必须显式读取后带入。
 * @param {HTMLDivElement} menu 弹层
 * @param {HTMLSelectElement} sel 被点击的下拉
 * @returns {void}
 */
function applyMenuTheme(menu, sel) {
  const panel = sel && typeof sel.closest === 'function' ? sel.closest('.pc-panel') : null;
  const cs = computedStyle(panel);
  menu.style.setProperty('--pcm-bg', readToken(cs, '--pc-surf-pop', FALLBACK_THEME.bg));
  menu.style.setProperty('--pcm-fg', readToken(cs, '--pc-fg', FALLBACK_THEME.fg));
  menu.style.setProperty('--pcm-muted', readToken(cs, '--pc-muted', FALLBACK_THEME.muted));
  menu.style.setProperty('--pcm-on-fg', readToken(cs, '--pc-title', FALLBACK_THEME.onFg));
  menu.style.setProperty('--pcm-on-bg', readToken(cs, '--pc-pop-on-bg', FALLBACK_THEME.onBg));
  menu.style.setProperty(
    '--pcm-hover-bg',
    readToken(cs, '--pc-pop-hover-bg', FALLBACK_THEME.hoverBg),
  );
  menu.style.setProperty('--pcm-w', readToken(cs, '--pc-w', FALLBACK_THEME.w));
  menu.style.setProperty('--pcm-shadow', readToken(cs, '--pc-pop-shadow', FALLBACK_THEME.shadow));
}

/**
 * 读取 select 当前的计算字号/字体栈：移动缩放档面板的 --pc-fs 已换成 FS_BOOST（未乘 scale），
 * 弹层布局字号取它、再用 --u 乘回 scale，与面板内视觉字彻底同档。
 * @param {HTMLSelectElement} sel 下拉
 * @returns {{size:string, family:string}}
 */
function selectFont(sel) {
  const cs = computedStyle(sel);
  const size = cs && cs.fontSize ? String(cs.fontSize).trim() : '';
  const family = cs && cs.fontFamily ? String(cs.fontFamily).trim() : '';
  return {
    size: size || FALLBACK_THEME.fontSize,
    family: family || FALLBACK_THEME.fontFamily,
  };
}

/**
 * 按 select 的 option/optgroup 生成菜单项（结构与原生弹窗一致，样式走面板主题 token）。
 * @param {HTMLSelectElement} sel 被点击的下拉
 * @param {number} scale 当前面板缩放系数
 * @returns {{el:HTMLDivElement, entries:Array<{el:HTMLDivElement, value:string, disabled:boolean, on:boolean}>}}
 */
function buildMenu(sel, scale) {
  ensureMenuCss(sel.getRootNode());
  const menu = document.createElement('div');
  menu.setAttribute(MENU_FLAG, '1');
  menu.setAttribute('role', 'listbox');
  menu.style.setProperty('--u', scale.toFixed(3));
  applyMenuTheme(menu, sel);
  const font = selectFont(sel);
  menu.style.setProperty('--fs-fl', font.size);
  menu.style.setProperty('--pcm-font', font.family);
  /** @type {Array<{el:HTMLDivElement, value:string, disabled:boolean, on:boolean}>} */
  const entries = [];
  const addItem = (opt) => {
    const el = document.createElement('div');
    el.className = 'pcc-mitem';
    el.setAttribute('role', 'option');
    el.textContent = (opt.textContent || '').trim();
    const on = opt.value === sel.value;
    const disabled = !!opt.disabled;
    if (on) {
      el.setAttribute('data-on', '1');
      el.setAttribute('aria-selected', 'true');
    } else {
      el.setAttribute('aria-selected', 'false');
    }
    if (disabled) el.setAttribute('aria-disabled', '1');
    else el.addEventListener('click', () => pickOption(sel, opt.value));
    entries.push({ el, value: opt.value, disabled, on });
    menu.appendChild(el);
  };
  for (const child of Array.from(sel.children || [])) {
    if (child.tagName === 'OPTGROUP') {
      const title = document.createElement('div');
      title.className = 'pcc-mgroup';
      title.setAttribute('role', 'presentation');
      title.textContent = (child.label || '').trim();
      menu.appendChild(title);
      for (const opt of Array.from(child.children || [])) addItem(opt);
    } else if (child.tagName === 'OPTION') {
      addItem(child);
    }
  }
  return { el: menu, entries };
}

/**
 * 以 select 的视口矩形为锚定位弹层：优先向下展开，下方放不下翻到上方，左右夹在视口内。
 * 先隐藏挂载再测量，避免首帧闪跳。
 * @param {HTMLDivElement} menu 弹层
 * @param {HTMLSelectElement} sel 锚点下拉
 * @param {Node} mount 挂载点：select 所在 shadowRoot（不能挂 host 的 light DOM——没有 slot 不会渲染）
 * @param {number} scale 当前面板缩放系数
 */
function placeMenu(menu, sel, mount, scale) {
  const r = sel.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  menu.style.visibility = 'hidden';
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.style.minWidth = `${Math.min(Math.max(Math.round(r.width), Math.round(160 * scale)), vw - 16)}px`;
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
}

/** 关闭并移除弹层（幂等） */
function closeMenu() {
  if (!menuCtx) return;
  const { el } = menuCtx;
  menuCtx = null;
  if (el && typeof el.remove === 'function') el.remove();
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
 * 高亮键盘当前项（data-act）并滚入可视区。
 * @param {NonNullable<typeof menuCtx>} ctx 菜单上下文
 * @param {number} idx 项下标
 * @returns {void}
 */
function setActive(ctx, idx) {
  if (!ctx || idx < 0 || idx >= ctx.entries.length) return;
  ctx.active = idx;
  ctx.entries.forEach((entry, i) => {
    if (i === idx) entry.el.setAttribute('data-act', '1');
    else if (typeof entry.el.removeAttribute === 'function') entry.el.removeAttribute('data-act');
  });
  const cur = ctx.entries[idx].el;
  if (cur && typeof cur.scrollIntoView === 'function') cur.scrollIntoView({ block: 'nearest' });
}

/**
 * 上下移动键盘当前项，跳过 disabled 选项；首尾循环。
 * @param {NonNullable<typeof menuCtx>} ctx 菜单上下文
 * @param {number} delta 步进（+1/-1）
 * @returns {void}
 */
function stepActive(ctx, delta) {
  const n = ctx.entries.length;
  if (!n) return;
  let i = ctx.active;
  for (let k = 0; k < n; k++) {
    i = (i + delta + n) % n;
    if (!ctx.entries[i].disabled) {
      setActive(ctx, i);
      return;
    }
  }
}

/**
 * 跳到首个/末个可用项。
 * @param {NonNullable<typeof menuCtx>} ctx 菜单上下文
 * @param {boolean} toEnd true=末项，false=首项
 * @returns {void}
 */
function edgeActive(ctx, toEnd) {
  const n = ctx.entries.length;
  for (let k = 0; k < n; k++) {
    const i = toEnd ? n - 1 - k : k;
    if (!ctx.entries[i].disabled) {
      setActive(ctx, i);
      return;
    }
  }
}

/**
 * 打开弹层：初始高亮当前选中项（否则首个可用项）。
 * 菜单挂 select 所在 shadowRoot 的顶层（不在 .pc-panel 内，故 fixed 不随面板 transform）：
 * 一是 shadow 内事件在 document 上 target 被重定向为 host，壳的「点外部关面板」会放行；
 * 二是 host 的 light DOM 没有 slot，挂那里不渲染。
 * @param {HTMLSelectElement} sel 下拉
 * @returns {void}
 */
function openMenu(sel) {
  closeMenu();
  const rootNode = sel.getRootNode();
  const mount = rootNode && rootNode.host ? rootNode : document;
  const scale = currentScale(sel);
  const { el: menu, entries } = buildMenu(sel, scale);
  placeMenu(menu, sel, mount, scale);
  menuCtx = { el: menu, sel, entries, active: -1 };
  let idx = entries.findIndex((entry) => !entry.disabled && entry.on);
  if (idx < 0) idx = entries.findIndex((entry) => !entry.disabled);
  if (idx >= 0) setActive(menuCtx, idx);
}

/**
 * 开/关弹层；同一 select 再点一次收起（默认弹窗已被 interceptSelects 拦掉）。
 * @param {HTMLSelectElement} sel 下拉
 * @returns {void}
 */
function toggleMenu(sel) {
  if (menuCtx && menuCtx.sel === sel) {
    closeMenu();
    return;
  }
  openMenu(sel);
}

/**
 * 菜单打开期间的按键：导航/确认/取消/退出；其余按键只拦冒泡不下发给游戏。
 * @param {KeyboardEvent} e 键盘事件
 * @param {NonNullable<typeof menuCtx>} ctx 菜单上下文
 * @returns {void}
 */
function handleMenuKey(e, ctx) {
  const key = e.key;
  if (key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
    return;
  }
  if (key === 'Tab') {
    closeMenu();
    return;
  }
  if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
    e.preventDefault();
    e.stopPropagation();
    if (key === 'ArrowDown') stepActive(ctx, 1);
    else if (key === 'ArrowUp') stepActive(ctx, -1);
    else edgeActive(ctx, key === 'End');
    return;
  }
  if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
    e.preventDefault();
    e.stopPropagation();
    const entry = ctx.entries[ctx.active];
    if (entry && !entry.disabled) pickOption(ctx.sel, entry.value);
    else closeMenu();
    return;
  }
  // 与原生弹窗打开时一致：不让其余按键漏给游戏；不拦浏览器默认行为
  e.stopPropagation();
}

function closestSelect(target) {
  return target && typeof target.closest === 'function' ? target.closest('select') : null;
}

/** shadowRoot 只绑一次：拦 select 的触摸/按下/按键，阻止系统弹窗并改开自绘列表 */
function interceptSelects(root) {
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
    const sel = closestSelect(e.target);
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
    // 鼠标按下被 preventDefault 后原生不会聚焦 select：手动聚焦，让键盘导航立即可用
    if (e.type === 'mousedown' && typeof sel.focus === 'function') {
      try {
        sel.focus({ preventScroll: true });
      } catch (err) {
        /* 旧引擎不支持 focus 入参 */
      }
    }
  };
  const onKeyDown = (e) => {
    if (
      menuCtx &&
      (e.target === menuCtx.sel ||
        (menuCtx.el && typeof menuCtx.el.contains === 'function' && menuCtx.el.contains(e.target)))
    ) {
      handleMenuKey(e, menuCtx);
      return;
    }
    const sel = closestSelect(e.target);
    if (!sel || sel.disabled || sel.multiple || sel.options.length === 0) return;
    const key = e.key;
    const openKey =
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'Enter' ||
      key === ' ' ||
      key === 'Spacebar' ||
      key === 'F4';
    if (!openKey) return;
    if (e.ctrlKey || e.metaKey) return;
    if (e.altKey && key !== 'ArrowDown' && key !== 'ArrowUp') return;
    e.preventDefault();
    e.stopPropagation();
    toggleMenu(sel);
  };
  root.addEventListener('touchstart', onDown, { capture: true, passive: false });
  root.addEventListener('mousedown', onDown, true);
  root.addEventListener('keydown', onKeyDown, true);
  root.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
  root.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true });
  // shadow 内的 scroll 事件不 composed、不冒泡，document 级监听收不到；
  // 这里补一条兜底，保证鼠标滚轮等无触摸的滚动路径也能收起菜单。
  root.addEventListener(
    'scroll',
    (e) => {
      if (menuCtx && menuCtx.el && !menuCtx.el.contains(e.target)) closeMenu();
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
 * 安装/更新某个根节点的自绘下拉拦截（幂等；可重复调用以更新缩放提供者）。
 * @param {Node} root select 所在根（ShadowRoot / Document）
 * @param {{getScale?: () => number}} [options] getScale 返回当前面板缩放（移动大屏档 --u；PC 恒为 1）
 * @returns {void}
 */
export function installSelectDropdown(root, options) {
  if (!root) return;
  const getScale = options && typeof options.getScale === 'function' ? options.getScale : () => 1;
  rootOpts.set(root, { getScale });
  if (!dismissBound) {
    dismissBound = true;
    watchMenuDismiss();
  }
  if (boundRoots.has(root)) return;
  boundRoots.add(root);
  interceptSelects(root);
}

/** 当前是否有自绘下拉处于打开状态 */
export function isSelectMenuOpen() {
  return !!menuCtx;
}

/** 主动收起自绘下拉（幂等） */
export function closeSelectMenu() {
  closeMenu();
}
