// Android App 壳专有的移动 UI 附加层：只保留返回键、长按原生菜单、浮层就绪/登录页上报等壳桥行为。
// 面板缩放、图标收敛与自绘 <select> 下拉提取在 core/mobile-touch.js，与移动扩展宿主（iOS Orion）共用。
// 宿主判据仍是 __pccNative（MainActivity 注入）：本文件只由 Android 壳注入，不进入扩展 manifest。
import { installMobileTouchUI } from '../../extension/src/core/mobile-touch.js';

(() => {
  // 壳脚本只服务顶层游戏文档：Android 的 addDocumentStartJavaScript 按源规则匹配，
  // 同源子 iframe（聊天/公告/帖子传图 upload-picture-iframe 等）也会被注入一份。
  // 子帧里没有 #pocketcc-host，跑进来会把宿主 uiReady 误报为 false，重新放开
  // 「长按屏幕任意处」兜底菜单；非顶层帧直接退出，不装触控层也不上报状态。
  if (window.self !== window.top) return;
  const HOST_ID = 'pocketcc-host';
  /** @type {{isMenuOpen: () => boolean, closeMenu: () => void, apply: () => void}|null} */
  let touchUi = null;

  // ── 返回键 → 关窗/回退（对齐 PC 端 Esc） ──────────────────────────
  // 宿主在 onBackPressed 里同步调 window.__pccMobileBack()：true=已收掉一层窗口（本次返回键
  // 消费掉）；false=没有可收的窗口，交宿主走「再按一次退出」兜底。
  // 游戏弹窗复用远程体的 ui.closeTop（core/acl/ui.js，与 PC 端 Esc 同一实现），
  // 不在壳里再抄一份关窗链路：面板语义漂移时只修一处，邮件等回退型面板也能走组件 close。

  /**
   * 设置浮层（#pocketcc-host 内 .pc-panel）当前是否展开。
   * @returns {boolean} true=面板可见
   */
  function panelOpen() {
    const host = document.getElementById(HOST_ID);
    const panel = host && host.shadowRoot && host.shadowRoot.querySelector('.pc-panel');
    return !!(panel && !panel.hidden);
  }

  /**
   * 收起设置浮层：优先走远程体的 panel.close 总线（同步 aria-expanded、清宝石轮询定时器）；
   * 远程体未就绪/接口漂移时退化为直接置 hidden。
   * @returns {void}
   */
  function closeShellPanel() {
    const bus = window.pocketcc && window.pocketcc.bus;
    try {
      if (bus && typeof bus.emit === 'function') bus.emit('panel.close');
    } catch (e) {
      /* 远程体未就绪：走下面的直接收起 */
    }
    if (!panelOpen()) return;
    const host = document.getElementById(HOST_ID);
    const panel = host && host.shadowRoot && host.shadowRoot.querySelector('.pc-panel');
    if (panel) panel.hidden = true;
  }

  /**
   * 返回键入口（宿主经 evaluateJavascript 调用）：
   * 依次收自绘下拉 → 设置浮层 → 游戏原生弹窗/面板回退，收掉一层即返回 true。
   * @returns {boolean} true=本次返回键已消费；false=没有可收的窗口
   */
  function mobileBack() {
    // 1) 自绘下拉：盖在最上层，最先收
    if (touchUi && touchUi.isMenuOpen()) {
      touchUi.closeMenu();
      return true;
    }
    // 2) 设置浮层
    if (panelOpen()) {
      closeShellPanel();
      return true;
    }
    // 3) 游戏原生弹窗：与 PC 端 Esc 同一实现（closeTop 内还有「<」回退链）
    const api = window.pocketcc && window.pocketcc.gameApi;
    const ui = api && api.ui;
    if (!ui || typeof ui.closeTop !== 'function') return false;
    // 与 PC 端 Esc 同场景门控：基地/大世界里的面板都是弹窗；
    // 登录场景放行是为了让手机号登录层能被返回键收掉。
    // 战斗场景的 CurrentUIDataInfo 可能是 NBattleMain（战斗主 HUD，游戏自身的
    // KEY.back 处理里可见），误收等于把战斗界面关掉；转场/球体同理不碰。
    const sc = sceneName();
    if (sc !== 'Home' && sc !== 'NWorldMap' && sc !== 'Login') return false;
    try {
      return !!ui.closeTop().ok;
    } catch (e) {
      return false;
    }
  }

  // ── 长按浮层图标 → 原生动作菜单 ──────────────────────────────────────
  // 纯血鸿蒙 + 卓易通没有 Android 桌面，res/xml/shortcuts.xml 的静态快捷方式（凭证/
  // 清除登录/导出排障/检查更新）不会出现在任何 launcher 里；用游戏内浮层图标的长按手势
  // 给同一组动作补入口（桥方法 openAppMenu，旧壳没这个方法就静默不接管）。
  /** 长按判定时长（ms）：略长于 Android 默认 500ms，避免与点按开合抖动打架 */
  const LONG_PRESS_MS = 550;
  /** 长按期间允许的位移（px）：超过就当成拖图标，取消长按 */
  const LONG_PRESS_SLOP = 8;
  /** 已挂过长按的宿主（host 可能在渲染进程重建后换新，故按元素记而不是全局一次性） */
  const lpWired = new WeakSet();

  /**
   * 给浮层图标挂长按（幂等）。监听放在 shadowRoot 捕获阶段，先于 core/ui 图标上的
   * pointerup（它负责开合面板）：长按已弹菜单时吞掉这次抬起/点击，避免面板跟着开。
   * @param {HTMLElement} host #pocketcc-host
   * @returns {void}
   */
  function wireIconLongPress(host) {
    const root = host.shadowRoot;
    if (!root || lpWired.has(host)) return;
    lpWired.add(host);
    let timer = 0;
    let sx = 0;
    let sy = 0;
    /** 本次按压已触发长按（抬起时要吞掉 core 的开合） */
    let fired = false;
    /** 长按触发后继续吞点击的截止时刻 */
    let swallowUntil = 0;
    /** 事件目标是否落在浮层图标内（shadow 内部元素有 svg 子节点，用 closest 兜住） */
    const onIcon = (e) => e.target instanceof Element && !!e.target.closest('.pc-icon');
    const stop = () => {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
    };
    root.addEventListener(
      'pointerdown',
      (e) => {
        if (!onIcon(e)) return;
        fired = false;
        sx = e.clientX;
        sy = e.clientY;
        stop();
        timer = setTimeout(() => {
          timer = 0;
          const native = window.__pccNative;
          if (!native || typeof native.openAppMenu !== 'function') return; // 旧壳：不接管
          fired = true;
          swallowUntil = Date.now() + 600;
          native.openAppMenu();
        }, LONG_PRESS_MS);
      },
      true,
    );
    root.addEventListener(
      'pointermove',
      (e) => {
        if (!timer) return;
        if (Math.hypot(e.clientX - sx, e.clientY - sy) > LONG_PRESS_SLOP) stop();
      },
      true,
    );
    root.addEventListener(
      'pointerup',
      (e) => {
        stop();
        if (!fired) return;
        fired = false;
        e.stopPropagation(); // 不让 core 的 pointerup 再 toggle 面板
      },
      true,
    );
    root.addEventListener(
      'pointercancel',
      () => {
        stop();
        fired = false;
      },
      true,
    );
    root.addEventListener(
      'click',
      (e) => {
        if (Date.now() >= swallowUntil || !onIcon(e)) return;
        e.stopPropagation();
        e.preventDefault();
      },
      true,
    );
  }

  // ── 浮层就绪上报 ───────────────────────────────────────────────
  // 宿主的「长按屏幕任意处」兜底只在登录页/加载中生效（那时还没有浮层图标，
  // 用户拿不到凭证入口）：浮层挂上后上报 true 让宿主关掉这个手势，避免与游戏内长按打架。
  /** 上一次上报的状态；初值 null 保证首次 bind 必过桥（页面重载后宿主可能还留着旧 true） */
  let uiReadySent = null;

  /**
   * 向宿主上报浮层是否已挂载（幂等；旧壳没这个方法就静默跳过）。
   * @param {boolean} ready 是否已挂载 #pocketcc-host
   * @returns {void}
   */
  function reportUiReady(ready) {
    if (uiReadySent === ready) return;
    uiReadySent = ready;
    const native = window.__pccNative;
    if (!native || typeof native.notifyUiReady !== 'function') return;
    try {
      native.notifyUiReady(ready);
    } catch (e) {
      /* 页面卸载中桥可能抛异常，不影响 UI */
    }
  }

  // ── 登录页探针 ───────────────────────────────────────────────
  // 浮层只在主城挂载，登录页里用户没有图标可点；长按手势太隐蔽，
  // 宿主需要在屏幕中央放一个显式入口。cocos 场景切换不发 DOM 事件，
  // 这里 1.5s 轮询一次（只读字段，开销可忽略），变化时上报。
  // 启动加载页是 Launch 场景（Logo + 进度条，没有登录按钮），不能出按钮（真机反馈）。
  // 登录首页的「手机/QQ/微信登录」按钮来自 PlatformWebgame 加载的 LoginWebAccountPanel
  // 预制体（加载完成后直接 addChild 到当前场景根节点），用该节点作按钮同源信号；
  // 手机号/微信登录是在登录场景内再开弹层，弹层打开后按钮应收起，关掉后随下一轮轮询回来。
  /** 登录首页账号面板的节点/组件名（PlatformWebgame 在登录流程里挂到场景根节点，换主城随场景销毁） */
  const LOGIN_PANEL = 'LoginWebAccountPanel';
  /** 手机号登录面板的 UI 名（UIManager.DataPool 的键；打开后场景仍是登录场景） */
  const PHONE_LOGIN_PANEL = 'webPhoneLoginPanel';
  /** 上一次上报的登录页状态；初值 null 保证首次必过桥（页面重载后宿主要重新判断） */
  let loginPageSent = null;

  /**
   * 当前 cocos 场景名。
   * @returns {string} 场景名；引擎未就绪为空串
   */
  function sceneName() {
    const sc = window.cc && window.cc.director && window.cc.director.getScene();
    return (sc && sc.name) || '';
  }

  /**
   * 登录首页是否已经出现：账号面板（手机/QQ/微信登录按钮）由游戏在登录流程里
   * 加载 prefab 后挂到场景根节点；启动加载页阶段没有该节点。
   * @returns {boolean} true=登录按钮已就绪
   */
  function loginPanelReady() {
    const sc = window.cc && window.cc.director && window.cc.director.getScene();
    const kids = (sc && sc.children) || [];
    for (let i = 0; i < kids.length; i++) {
      const n = kids[i];
      // activeInHierarchy：游戏收起登录页时若只是把节点置灰，按钮不可见，入口也要一起收
      if (!n || n.activeInHierarchy === false) continue;
      if (n.name === LOGIN_PANEL) return true;
      try {
        // 游戏自己也是按类名字符串取组件；类名未注册等异常按未就绪处理
        if (typeof n.getComponent === 'function' && n.getComponent(LOGIN_PANEL)) return true;
      } catch (e) {
        /* 按未就绪处理 */
      }
    }
    return false;
  }

  /**
   * 游戏 UIManager 实例（面板开关与弹窗栈的唯一入口）。
   * @returns {*} UIManager 实例；游戏未加载/模块名漂移时为 null
   */
  function uiManager() {
    try {
      const um = typeof __require === 'function' ? __require('UIManager') : null;
      return um && um.default && typeof um.default.Instance === 'function'
        ? um.default.Instance()
        : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * 登录弹层是否已打开：手机号登录（cocos 面板 webPhoneLoginPanel）与微信登录（#wxLoginDiv 二维码）。
   * QQ 登录走外部窗口，由宿主的触摸兜底收起按钮。
   * @returns {boolean} true=已进入登录流程，中央按钮应收起
   */
  function loginOverlayOpen() {
    try {
      // 微信登录：游戏把二维码 iframe 塞进这个 div；index.html 里它常驻为空
      const wx = document.getElementById('wxLoginDiv');
      if (wx && String(wx.innerHTML || '').trim() !== '') return true;
    } catch (e) {
      /* DOM 异常按未打开处理 */
    }
    try {
      // DataPool 只存已 OpenUI 的节点，Close 后置 null；模块名/接口漂移时按未打开处理
      const inst = uiManager();
      const ui =
        inst && typeof inst.getUIByName === 'function' ? inst.getUIByName(PHONE_LOGIN_PANEL) : null;
      return !!(ui && ui.activeInHierarchy !== false);
    } catch (e) {
      return false;
    }
  }

  /**
   * 向宿主上报是否在登录页（幂等；旧壳没这个方法就静默跳过）。
   * @param {boolean} onLogin 是否在登录页（账号面板已就绪且登录弹层未打开）
   * @returns {void}
   */
  function reportLoginPage(onLogin) {
    if (loginPageSent === onLogin) return;
    loginPageSent = onLogin;
    const native = window.__pccNative;
    if (!native || typeof native.notifyLoginPage !== 'function') return;
    try {
      native.notifyLoginPage(onLogin);
    } catch (e) {
      /* 页面卸载中桥可能抛异常，不影响 UI */
    }
  }

  /** 登录页探针：引擎未就绪时场景名为空串，不上报（等下一轮轮询）。 */
  function probeLoginPage() {
    if (!sceneName()) return;
    reportLoginPage(loginPanelReady() && !loginOverlayOpen());
  }

  // 宿主返回键入口（MainActivity.requestPageBack）：旧壳不调，纯附加
  window.__pccMobileBack = mobileBack;
  touchUi = installMobileTouchUI({
    onChange(host) {
      reportUiReady(!!host);
      if (host) wireIconLongPress(host);
    },
  });
  setInterval(probeLoginPage, 1500);
  probeLoginPage();
})();
