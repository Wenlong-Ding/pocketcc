// 运行环境判据：远程体同一个 bundle 跑在两种宿主里，要能说清「壳」是哪一种。
// 安卓 App 由 MainActivity 注入 __pccNative（wv.addJavascriptInterface），壳随 APK 打包冻结，
// 换壳 = 换 APK；浏览器扩展没有这个注入对象，壳可单独替换（shell.json / 内置提醒负责）。
// 不拿 UA 当判据：安卓上的 Kiwi 浏览器同样能跑扩展，UA 不可靠；__pccShell__ 两边都有，分不出来。
// 用途：① 面板「运行环境」读数与壳版本标注；② 1.0.0 壳的内置提醒只对扩展宿主生效（安卓走 APK 更新）。
// 宿主身份（hostKind）与界面形态/能力判据分开：iOS Orion 等移动浏览器扩展宿主仍是 'ext'，
// 但按触屏移动终端呈现 legacy 面板与触控交互层，且没有本机 dashcam sink。
/**
 * @returns {'android'|'ext'} 当前宿主：安卓 App / 浏览器扩展
 */
export function hostKind() {
  return typeof window !== 'undefined' && window.__pccNative ? 'android' : 'ext';
}

/**
 * 全局 matchMedia 包装（Node/测试桩环境无 window 或 matchMedia 时返回 null）。
 * @returns {((q:string)=>MediaQueryList)|null}
 */
function globalMatchMedia() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return (q) => window.matchMedia(q);
}

/**
 * 是否触屏移动终端（仅用于 UI 形态/能力判定，不改变宿主身份）。
 * 识别 iPhone/iPad/iPod、iPadOS 桌面 UA（Macintosh + 多点触控）、Android，以及
 * 无细指针的粗指针设备兜底；Node 测试环境默认 UA 返回 false，不改变桌面快照。
 * @param {{userAgent?:string,maxTouchPoints?:number}|null} [nav]
 * @param {((q:string)=>MediaQueryList)|null} [mm]
 * @returns {boolean}
 */
export function isTouchMobileDevice(nav, mm) {
  const n = nav !== undefined ? nav : typeof navigator !== 'undefined' ? navigator : null;
  if (!n) return false;
  const ua = String(n.userAgent || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  if (/Macintosh/i.test(ua) && Number(n.maxTouchPoints || 0) > 1) return true;
  if (/Android/i.test(ua)) return true;
  const match = mm !== undefined ? mm : globalMatchMedia();
  if (match) {
    try {
      if (match('(pointer: coarse)').matches && !match('(any-pointer: fine)').matches) return true;
    } catch (e) {
      /* matchMedia 异常按非移动终端处理 */
    }
  }
  return false;
}

/**
 * 是否「移动触控设备上的浏览器扩展宿主」（如 iOS Orion、Android Kiwi 装扩展）：
 * 仍走扩展壳/远程体链路，但不是 Android App，也没有本机 dashcam sink。
 * @param {{userAgent?:string,maxTouchPoints?:number}|null} [nav]
 * @param {((q:string)=>MediaQueryList)|null} [mm]
 * @param {'android'|'ext'} [kind]
 * @returns {boolean}
 */
export function isMobileTouchExtHost(nav, mm, kind) {
  const k = kind !== undefined ? kind : hostKind();
  return k === 'ext' && isTouchMobileDevice(nav, mm);
}

/**
 * 本机 dashcam（系统日志实时上报：报文录制 + 日志上送）是否可用：
 * 桌面扩展与 Android App 有本地 sink；移动触控扩展宿主（Orion 等）没有，相关入口应隐藏或禁用。
 * @param {{userAgent?:string,maxTouchPoints?:number}|null} [nav]
 * @param {((q:string)=>MediaQueryList)|null} [mm]
 * @param {'android'|'ext'} [kind]
 * @returns {boolean}
 */
export function dashcamAvailable(nav, mm, kind) {
  return !isMobileTouchExtHost(nav, mm, kind);
}

/**
 * 行为日志浮窗（卡头「唤出」/ Ctrl+L）是否可用：
 * 行为日志独立于系统日志（dashcam）配置与本机 sink 能力，所有宿主恒可用。
 * 保留该函数供调用方表达语义；参数仅为兼容旧调用签名。
 * @returns {boolean}
 */
export function runLogOverlayAvailable() {
  return true;
}

/**
 * 是否走手机端旧版面板布局：安卓 App、触屏移动终端、粗指针或窄视口。
 * 桌面扩展保持新版固定窗口；该判据只决定界面形态，不参与宿主身份。
 * @param {{userAgent?:string,maxTouchPoints?:number}|null} [nav]
 * @param {((q:string)=>MediaQueryList)|null} [mm]
 * @returns {boolean}
 */
export function isLegacyUIHost(nav, mm) {
  if (hostKind() === 'android') return true;
  if (isTouchMobileDevice(nav, mm)) return true;
  const match = mm !== undefined ? mm : globalMatchMedia();
  if (!match) return false;
  try {
    return !!match('(pointer: coarse)').matches || !!match('(max-width: 560px)').matches;
  } catch (e) {
    return false;
  }
}
