// mountUI 编排：浮动图标 + 半透明面板（Shadow DOM 与游戏样式双向隔离）的挂载入口。
// 从 core/ui.js 迁出。CSS 见 panel-css，坐标原语见 icon-pos，面板骨架见 panel，事件绑定见 wire。
// 卡片来自 core/menu.js：组卡片（主闸门 + 展开子项 checkbox）/ 功能卡片（启用 checkbox + 可展开详细字段）。
// 换号（UID 变化）由 player.js 走整页 reload，无需 in-place 刷新；仅登录卡死降级补载时监听 player.configs-reloaded 回写控件。
import { storage, isStorageContextInvalidated } from '../storage.js';
import { bus, EVT } from '../bus.js';
import { getUid } from '../player.js';
import { configs, findFeature, applyFeature } from '../registry.js';
import { gameData } from '../game-api.js';
import { shouldBadge } from '../update.js';
import { fetchSnapshot, runSource, updateSnapshot } from '../update-client.js';
import { iconSVG } from './icon-svg.js';
import { isCombat, setCombatMode } from '../mode.js';
import { iconSize, POS_KEY } from './consts.js';
import { PANEL_CSS } from './panel-css.js';
import { clampPos, rescuePos, readIconPos, clampPanelPos } from './icon-pos.js';
import { installPanelDrag } from './panel-drag.js';
import {
  buildPanelHTML,
  buildUpdateBanner,
  refreshFieldVisibility,
  refreshTreeGates,
  refreshTreeCounts,
  refreshFeatureAvailability,
  refreshTexts,
  rerenderFeatureCard,
  rerenderUpdateSys,
  syncControls,
  buildWorldStatus,
  buildDiamondStatus,
} from './panel.js';
import { wirePanel, wireControls } from './wire.js';
import { mountTheme } from './theme.js';
import { mountRunLogOverlay } from './run-log-overlay.js';
import { worldState } from '../world/state.js';
import { dashcamAvailable, isLegacyUIHost, isMobileTouchExtHost } from '../host.js';
import { installMobileTouchUI } from '../mobile-touch.js';

/** 扩展重载后旧页面的存储桥已断：面板顶部只读警告（不自动刷新、不打断游戏进程） */
const CTX_LOST_BANNER_HTML =
  '<div class="pc-upd" data-tone="warn" role="alert">' +
  '<div class="pc-upd-msg">扩展已重载，请刷新页面</div>' +
  '</div>';

/**
 * 挂载浮动图标与面板（Shadow DOM 隔离）。幂等：已挂载则直接返回。
 * @returns {Promise<void>}
 */
export async function mountUI() {
  if (document.getElementById('pocketcc-host')) return;

  const host = document.createElement('div');
  host.id = 'pocketcc-host';
  host.style.cssText = 'all:initial;';
  // 图标直径随视口短边收敛（手机约 29~34px，桌面 44px）；CSS 变量交给 .pc-icon，SVG 用 100% 跟随。
  // 旋转/分屏后短边可能变，resize 分支里重算（见下方）。
  let iconPx = iconSize();
  host.style.setProperty('--pc-icon-size', `${iconPx}px`);
  const root = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = PANEL_CSS;
  root.appendChild(style);

  // 浮动图标做成真实 button：键盘可聚焦、Enter/Space 可开合面板（2.1.1 指针路径皆需键盘等价）。
  // aria-expanded/controls 把「图标↔面板」的展开关系告诉读屏（disclosure 模式）。
  const icon = document.createElement('button');
  icon.type = 'button';
  icon.className = 'pc-icon';
  icon.title = '口袋控制中心';
  icon.setAttribute('aria-label', '口袋控制中心');
  icon.setAttribute('aria-expanded', 'false');
  icon.setAttribute('aria-controls', 'pc-panel');

  /** 图标右上角小圆点：有已下载待刷新的另一份正文即点亮（不看「稍后」，那只是关掉横幅） */
  function hasBadge() {
    const s = updateSnapshot();
    if (!s) return false;
    return shouldBadge({
      state: s.state,
      pendingId: s.pendingId,
    });
  }

  /** 图标随战斗态切换：换 SVG（冷/热）+ 切 .combat 类（光晕节奏/配色、外发光跟随）。 */
  function renderIcon() {
    icon.classList.toggle('combat', isCombat());
    icon.innerHTML =
      '<span class="pc-halo"></span>' +
      iconSVG(isCombat(), iconPx) +
      (hasBadge() ? '<span class="pc-badge" title="新版本已就绪"></span>' : '');
  }
  renderIcon();
  bus.on(EVT.MODE_CHANGE, renderIcon);

  const legacyUI = isLegacyUIHost();
  // 行为日志浮窗与全局 Ctrl+L 先挂好：面板卡片「唤出」在 buildPanelHTML 时按 feature.panelOpen 是否存在渲染按钮。
  // 行为日志独立于运行日志（dashcam）开关与系统日志等级，面板停用不再关闭浮窗。
  const runLog = mountRunLogOverlay();
  const dashcamFeature = findFeature('dashcam');
  if (dashcamFeature) {
    dashcamFeature.panelOpen = () => {
      runLog.toggle();
      bus.emit(EVT.PANEL_CLOSE);
    };
  }
  const panel = document.createElement('div');
  panel.id = 'pc-panel';
  // 手机端走旧版壳（安卓 App / 粗指针触屏 / 窄视口初始挂载）：640 宽自动高度、旧版类别 TAB + 01/02/03/04 分区卡片；
  // 桌面浏览器扩展回到主干 PC 布局：520 宽自动高度单窗口、居中可拖动、88px 左侧文字 TAB + 右侧功能设置区。
  panel.className = legacyUI ? 'pc-panel pc-legacy' : 'pc-panel';
  panel.dataset.host = dashcamAvailable() ? 'desktop' : 'ios';
  panel.hidden = true;
  panel.innerHTML = buildPanelHTML(legacyUI);

  root.appendChild(icon);
  root.appendChild(panel);
  document.body.appendChild(host);
  // 移动触控扩展宿主（iOS Orion 等）复用与 Android 一致的触控交互层：缩放/图标收敛/自绘下拉。
  // Android App 由 mobile-ui.js 安装同一份共享模块，并保留返回键/长按原生菜单等壳专有行为。
  if (isMobileTouchExtHost()) installMobileTouchUI();

  wirePanel(panel);

  // 标题栏「收起」按钮（×）：与 Esc/再点图标等价；焦点归还图标，键盘用户不从文档顶重新 Tab
  const winClose = panel.querySelector('#pc-winclose');
  if (winClose)
    winClose.addEventListener('click', () => {
      closePanel();
      icon.focus({ preventScroll: true });
    });

  // 主题：深色/浅色/跟随系统三档（标题栏按钮循环切换，raw 键按设备记忆；颜色由 panel-css 的 token 接管）。
  // 不 await：先按默认深色跑，读档回来再 apply，不因为一次存储往返阻塞图标/面板事件绑定。
  mountTheme(panel, panel.querySelector('#pc-theme')).catch(() => {});

  /** @type {number} placePanel 之后抑制 ResizeObserver 重锚的截止时刻（hidden 切换会二次触发观察） */
  let roSuppressUntil = 0;
  /** @type {?{x:number,y:number}} 面板视觉左上角（初始锚定浮动图标，标题栏拖动后为手动位置；PC 无标题栏始终随图标）；null=尚未摆过。 */
  let panelAnchor = null;

  /** 可视视口（软键盘弹出/缩放时 visualViewport 比布局视口更准确；不可用时退回 window 尺寸） */
  function viewportBox() {
    const vv = window.visualViewport;
    if (vv && vv.width > 0 && vv.height > 0) {
      return { x: vv.offsetLeft, y: vv.offsetTop, w: vv.width, h: vv.height };
    }
    return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  }

  /** 把可视视口高度同步给 CSS（--pc-vvh），供面板/弹窗 max-height 在软键盘弹出时同步收缩 */
  function syncVisualViewport() {
    const vv = window.visualViewport;
    if (!vv || !(vv.height > 0)) return;
    panel.style.setProperty('--pc-vvh', `${Math.round(vv.height)}px`);
  }

  /** 容器宽度档位写到 panel[data-size]：面板 CSS 以它为准做响应式重排，不依赖视口媒体查询 */
  function syncPanelSize() {
    if (panel.hidden) return;
    const w = panel.offsetWidth;
    if (!w) return;
    // 按面板实际宽度分档：PC 单窗口 520（lg ≥481 走左 TAB，窄屏横滑 TAB），旧版定宽 640（lg ≥640 恢复左侧竖排 TAB）
    const size = legacyUI
      ? w < 340
        ? 'xs'
        : w <= 544
          ? 'sm'
          : w < 640
            ? 'md'
            : 'lg'
      : w < 340
        ? 'xs'
        : w <= 430
          ? 'sm'
          : w <= 480
            ? 'md'
            : 'lg';
    if (panel.dataset.size !== size) panel.dataset.size = size;
  }

  // 标题栏拖动（手机旧版有标题栏；PC 无标题栏时 moved() 恒为 false，由 placePanel 持续锚定浮动图标）：
  // 两壳统一读写 panelAnchor 视觉坐标（scale 换算由 applyPanelAnchor 负责），手动拖动后不再随图标回锚。
  const panelDrag = installPanelDrag(panel, {
    viewport: viewportBox,
    anchor: {
      read: () => panelAnchor,
      write: (p) => {
        panelAnchor = { x: p.x, y: p.y };
        applyPanelAnchor();
      },
      zoom: panelZoom,
    },
  });

  // 面板内容高度变化（切页签/展开卡片/动态字段）后重新锚定浮动图标，避免面板脱离图标或底边越出视口——
  // placePanel 自身的 hidden 切换会二次触发观察，用 roSuppressUntil 抑制窗口防「重锚→观察→重锚」死循环。
  // 手动拖动过的面板保留用户位置，仅把越界边钳回视口；同时监听面板宽度同步 data-size 与 TAB 横滑箭头。
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      syncPanelSize();
      if (panel.hidden || Date.now() < roSuppressUntil) return;
      if (panelDrag.moved()) panelDrag.apply();
      else placePanel();
      syncTabMore();
    }).observe(panel);
  }

  // 手机端旧版：窄屏 TAB 条是单行横滑，两端淡蓝小箭头提示哪边还有未露出的类别（纯视觉，不拦截触摸）。
  // 面板 hidden 时布局为零量不到溢出，故除 scroll 事件外，开面板/resize 后还要主动重算一次；桌面新版无此条。
  let syncTabMore = () => {};
  if (legacyUI) {
    const tabScroll = panel.querySelector('.pc-tabscroll');
    const tabbar = panel.querySelector('.pc-tabbar');
    syncTabMore = () => {
      if (!tabScroll || !tabbar) return;
      const max = tabbar.scrollWidth - tabbar.clientWidth;
      const x = tabbar.scrollLeft;
      tabScroll.classList.toggle('pc-more-l', max > 1 && x > 1);
      tabScroll.classList.toggle('pc-more-r', max > 1 && x < max - 1);
    };
    if (tabbar) tabbar.addEventListener('scroll', syncTabMore, { passive: true });
  }

  // 可视视口变化（移动端软键盘弹出/收起、地址栏伸缩、捏合缩放）：同步高度上限并钳回越界边；
  // 桌面端窗口缩放仍走下面的 resize 监听与 ResizeObserver。
  syncVisualViewport();
  if (window.visualViewport) {
    let vvRaf = 0;
    const onViewportChange = () => {
      syncVisualViewport();
      if (vvRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(vvRaf);
      vvRaf = requestAnimationFrame(() => {
        vvRaf = 0;
        if (panel.hidden) return;
        syncPanelSize();
        if (panelDrag.moved()) panelDrag.apply();
        else clampPanelAnchor();
        syncTabMore();
      });
    };
    window.visualViewport.addEventListener('resize', onViewportChange);
    window.visualViewport.addEventListener('scroll', onViewportChange, { passive: true });
  }

  refreshFieldVisibility(panel); // 条件字段（fd.showIf）初始态：按当前配置把不该出现的行收起
  refreshTreeGates(panel); // 活动型类别（CQ26印石）初始可点态；游戏符号未就绪时下面开面板还会再核一次
  refreshFeatureAvailability(panel); // 功能卡片/子项的可用性（场景/战斗模式/活动闸）初始置灰态
  refreshTreeCounts(panel); // 左树类别小计/组子项小计/叶子状态灯（旧版为 TAB 计数）初始态

  // 战斗模式复选框随模式广播同步（含下面的 F8 热键切换，避免图标翻了但面板未跟着变）
  bus.on(EVT.MODE_CHANGE, () => {
    const cb = panel.querySelector('#pc-combat');
    if (cb) cb.checked = isCombat();
    refreshTreeCounts(panel); // 左树「战斗模式」叶子状态灯同步
    if (!panel.hidden) refreshFeatureAvailability(panel); // 战斗态翻转会暂停 offInCombat 功能，卡片跟着置灰
  });

  // 世界态胶囊：展示当前 Kind(场景)·Place(地图)。world.change 只在四维翻转才广播（常驻 2s 兜底轮询本就在跑，
  // 不新增轮询），故订阅它刷新即可；面板未展开时元素仍在 DOM，更新照常生效。
  function renderWorldStatus() {
    const el = panel.querySelector('#pc-world');
    if (!el) return;
    const s = buildWorldStatus(worldState.current());
    el.innerHTML = s.inner;
    el.classList.toggle('warn', s.warn);
    el.title = s.title;
  }
  renderWorldStatus();
  bus.on(EVT.WORLD_CHANGE, renderWorldStatus);
  // 世界态翻转同时改变 feat 的可用性（场景/地图不匹配即被 world 门控暂停），面板开着就地重算置灰态
  bus.on(EVT.WORLD_CHANGE, () => {
    if (!panel.hidden) refreshFeatureAvailability(panel);
  });

  // 钻石胶囊：纯本地读（余额 + 背包钻石道具货值），零网络请求。数值变化无广播源，
  // 故展开期间 2s 轻刷（与世界态兜底轮询同频），收起零轮询；展开/世界态翻转时立即现读兜底。
  let gemTimer = null;
  function renderDiamonds() {
    const el = panel.querySelector('#pc-gem');
    if (!el) return;
    const s = buildDiamondStatus(gameData.diamondTotal());
    el.textContent = s.text;
    el.title = s.title;
  }
  renderDiamonds();
  bus.on(EVT.WORLD_CHANGE, renderDiamonds);

  // 升级提示三层（面板横幅 / 图标角标 / 系统 tab 只读行）：状态单一来源是后台快照，
  // 经 bridge 广播 → update-client 镜像 → EVT.UPDATE_STATE。本函数只把最新快照翻译成 DOM，
  // 自身不取网络也不发命令（故重复调用幂等，命令的回执广播也走同一条路）。
  function renderUpdateUI() {
    const slot = panel.querySelector('#pc-upd-banner');
    const src = runSource();
    // 「本次跑了哪份、是不是降级跑的基线」只有壳知道（后台只知道本地最优），故这一维从交接信息补口径
    const note = src.degraded && src.ver ? `；本次已回退到本地版本 v${src.ver}` : '';
    const ctxLost = isStorageContextInvalidated() ? CTX_LOST_BANNER_HTML : '';
    if (slot) slot.innerHTML = ctxLost + buildUpdateBanner(updateSnapshot(), { note });
    rerenderUpdateSys(panel);
    renderIcon();
  }
  renderUpdateUI();
  bus.on(EVT.UPDATE_STATE, renderUpdateUI);
  bus.on(EVT.STORAGE_CONTEXT_INVALIDATED, renderUpdateUI);

  // F8 热键：战斗 / 日常 切换（setCombatMode 广播 mode.change → 图标/复选框/reactor 门控重算自动跟进）。
  // 必须用 window 捕获阶段（capture:true）：游戏自己也会处理 keydown 并在冒泡阶段 stopPropagation，
  // 导致面板收起（焦点在画布）时挂 document 冒泡监听收不到；捕获阶段先于游戏处理且不受焦点/stopPropagation 影响。
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'F8') {
        e.preventDefault();
        setCombatMode(!isCombat());
      }
    },
    true,
  );

  // 功能侧主动推面板刷新（如联盟集结今日计数 +1）；emit 同步，open 时才扫 DOM。
  // payload.rebuild=<fid>：该功能的**行集**变了（目录新增/删少行），只刷只读格不会改 DOM 结构，须重建那张卡。
  /**
   * @type {Set<string>} 待重建的功能卡 fid。
   * 面板 HTML 只在本函数开头 buildPanelHTML() 建一次，openPanel/closePanel 只翻 hidden —— 所以行集变化若恰好在
   *   面板关着（或用户正在格子里输入）时被播报，不能一丢了之：记账下来，开面板时补渲染。
   */
  const pendingRebuild = new Set();

  /**
   * 重建某张卡，并把它的新控件重新装配一遍。
   * body 是整块 innerHTML 换掉的，每个控件的监听器也一起没了：不传 wireControls 就得到一堆「照常可点、
   *   值却不落盘」的行（联盟集结的行级开关就是这样被默默吞掉过），故重建必与重绑同途。
   * 重推配置与重建 DOM 同源同途：行的出现即运行时的目标表也要重算（见下方 UI_REFRESH 注释）。
   * @param {string} fid 功能卡 id
   * @returns {boolean} 是否真的重建了
   */
  const rebuildCard = (fid) => rerenderFeatureCard(panel, fid, wireControls);

  /** 开面板时补渲染积压的行集变化（每个 fid 只试一次，失败也不重试，免得不存在的卡反复排队）。 */
  function flushRebuild() {
    if (!pendingRebuild.size) return;
    for (const fid of [...pendingRebuild]) {
      pendingRebuild.delete(fid);
      rebuildCard(fid);
    }
  }

  bus.on(EVT.UI_REFRESH, function (payload) {
    const fid = payload && payload.rebuild;
    if (fid) {
      // 行集变化必把配置重推一次，只重建 DOM 不够：面板读的是扁平键 configs[fid]（读盘即恢复），
      //   而 feat 运行时那份「目标表」是 toModuleCfg 在推送那一刻的目录行集上算出的快照。目录行常常晚于
      //   配置灌入才出现（联盟集结的自学习目标要等异步读盘或首条 12003 推送才进 catalogRows），于是那行
      //   在面板上是勾着的、在引擎里却是 syncTargets 补出来的 enabled:false 占位 —— 「我明明勾了」的分裂态。
      //   故这里重走一次 applyFeature：toModuleCfg 用当前行集重算，configure 幂等合并，多推一次无副作用。
      //   且必须放在 panel.hidden 闸门之前 —— 引擎的正确性不能取决于面板开没开。
      const f = findFeature(fid);
      if (f && configs[f.id]) applyFeature(f);
      // 面板关着 / 焦点在卡内（rerenderFeatureCard 的保守闸门跳过）：两种情形都记账待开面板时补，不能把行集变化丢掉
      if (panel.hidden || !rebuildCard(fid)) pendingRebuild.add(fid);
    }
    if (panel.hidden) return;
    refreshTexts(panel);
    refreshTreeGates(panel); // 功能侧推面板时顺带核一次活动闸门（cq26 家族任何一拍 pokePanel 都能把类别灰/亮带回实时态）
    refreshFeatureAvailability(panel); // 活动开/关也常由功能侧 pokePanel 播报，卡片置灰态同拍跟上
  });

  let pos = await readIconPos();
  applyPos(pos);

  // 视口变化（窗口缩放/F11 全屏等）：右上锚定——保持与视口上/右两边的距离，
  // 宽度变化时按旧右距重算 x（图标跟着右缘走），y 不变；完全出屏时 rescuePos 兜底
  let resizeTimer = null;
  let lastVW = window.innerWidth;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      const nvw = window.innerWidth;
      const rightGap = lastVW - (pos.x + iconPx); // 图标右缘到旧视口右边距（拖拽 clampPos 保证 ≥0）
      // 短边变化（竖→横/分屏/窗口缩放）会改图标直径：先换尺寸并重出 SVG，右缘仍贴原右距
      const nextPx = iconSize();
      if (nextPx !== iconPx) {
        iconPx = nextPx;
        host.style.setProperty('--pc-icon-size', `${nextPx}px`);
        renderIcon();
      }
      pos = clampPos({ x: nvw - rightGap - iconPx, y: pos.y }); // 新视口过窄时贴左/右缘兜底
      lastVW = nvw;
      applyPos(rescuePos(pos));
      // 未手动拖动时重新锚定浮动图标（图标已按右缘重算）；手动拖动过则保持用户位置并钳回视口；
      // 同时同步面板宽度档位与 TAB 横滑箭头。
      if (!panel.hidden) {
        syncPanelSize();
        if (panelDrag.moved()) panelDrag.apply();
        else placePanel();
        syncTabMore();
      }
      storage.set(POS_KEY, pos); // x 语义已随视口平移，同步存档
    }, 120);
  });

  // 控件回写只在降级补载后发生（player.configs-reloaded，见 registry）；换号已改为整页 reload，无需 in-place 回写。
  bus.on(EVT.PLAYER_CONFIGS_RELOADED, (e) => {
    if (e && e.uid && getUid() && e.uid !== getUid()) return; // UID 已变，丢弃过期的补载
    syncControls(panel);
  });

  /**
   * 写图标坐标
   * @param {{x:number, y:number}} p 位置
   */
  function applyPos(p) {
    icon.style.left = `${p.x}px`;
    icon.style.top = `${p.y}px`;
  }

  /**
   * 把面板摆到图标上方（放不下则往下），右缘对齐图标右缘，先量高再定位（PC 与手机旧版共用）。
   * 移动壳会给面板加 transform:scale（transform-origin:top right），此时 getBoundingClientRect
   * 与图标 rect 都是视觉坐标，而 style.left/top 是布局坐标：按矩阵 a 分量还原视觉尺寸，
   * 算完再换回布局坐标（origin 为 top right 时视觉右缘/顶边与布局一致）。zoom=1 时与旧逻辑等价。
   */
  function placePanel() {
    const rect = icon.getBoundingClientRect();
    // 面板打开时也可能重锚（切页签/拖图标）：量尺寸要临时显示，量完必须恢复原 hidden 状态
    const wasHidden = panel.hidden;
    const prevVis = panel.style.visibility;
    roSuppressUntil = Date.now() + 150;
    panel.style.visibility = 'hidden';
    panel.hidden = false;
    const ph = panel.offsetHeight; // 布局高（缩放前）
    const pw = panel.offsetWidth; // 布局宽（缩放前）
    // 必须在显示状态下读 transform：[hidden]（display:none）时 computed transform 回落 none，
    // 会把缩放系数误判为 1（壳里面板高按未缩尺寸算，导致上方/下方两分支全错、面板被钉到 top:8）
    const m = /^matrix\(([-\d.]+)/.exec(getComputedStyle(panel).transform);
    panel.hidden = wasHidden;
    panel.style.visibility = prevVis;
    const zoom = m ? Math.abs(parseFloat(m[1])) || 1 : 1;
    const vp = viewportBox();
    const vw = pw * zoom; // 视觉宽
    const vh = ph * zoom; // 视觉高
    // 水平：面板视觉右缘对齐图标右缘，夹在屏内
    const vLeft = Math.max(vp.x + 8, Math.min(rect.right - vw, vp.x + vp.w - vw - 8));
    // 垂直：优先图标上方 12px，放不下改下方 12px；上/下都放不下时钉回可见区（宁可与图标轻微重叠也要整块可见）
    let vTop = rect.top - vh - 12;
    if (vTop < vp.y + 8) vTop = rect.bottom + 12;
    vTop = Math.max(vp.y + 8, Math.min(vTop, vp.y + vp.h - vh - 8));
    panelAnchor = { x: vLeft, y: vTop };
    panel.style.left = `${vLeft + vw - pw}px`;
    panel.style.top = `${vTop}px`;
  }

  /** 读面板当前缩放系数（移动壳 transform:scale；桌面为 1）：只读现值，面板必须处于可见态 */
  function panelZoom() {
    const m = /^matrix\(([-\d.]+)/.exec(getComputedStyle(panel).transform);
    return m ? Math.abs(parseFloat(m[1])) || 1 : 1;
  }

  /** 把 panelAnchor（视觉左上角）写回样式；transform-origin:top right 时换算回布局坐标 */
  function applyPanelAnchor() {
    if (!panelAnchor) return;
    const pw = panel.offsetWidth;
    const zoom = panelZoom();
    panel.style.left = `${panelAnchor.x + pw * zoom - pw}px`;
    panel.style.top = `${panelAnchor.y}px`;
  }

  /** 视口钳制：只把越界边推回屏内，绝不回锚图标（手动拖动/视口缩放/软键盘后调用） */
  function clampPanelAnchor() {
    if (!panelAnchor || panel.hidden) return;
    const zoom = panelZoom();
    const next = clampPanelPos(
      panelAnchor,
      { w: panel.offsetWidth * zoom, h: panel.offsetHeight * zoom },
      viewportBox(),
    );
    panelAnchor.x = next.x;
    panelAnchor.y = next.y;
    applyPanelAnchor();
  }

  /**
   * 展开面板并刷一次只读字段：默认按浮动图标当前位置锚定（收起期间图标可能被拖动或视口变化），
   * 手动拖动过面板（手机旧版标题栏）则保持用户位置并钳回视口。
   */
  function openPanel() {
    panel.hidden = false; // 定位/钳制/档位同步都需要可量尺寸
    syncPanelSize();
    if (panelDrag.moved()) panelDrag.apply();
    else placePanel();
    icon.setAttribute('aria-expanded', 'true');
    flushRebuild(); // 收起期间播报过的行集变化，此时才真能重渲染（展开本身不动 DOM 结构）
    refreshTexts(panel);
    refreshTreeGates(panel); // 活动开/退常在面板收起期间发生，展开时按实时判据回算左树类别可点态
    refreshFeatureAvailability(panel); // 同上：收起期间场景/战斗态/活动闸可能已翻，展开时补核卡片置灰态
    renderWorldStatus(); // 展开时再核一次世界态（订阅已常驻，此处兜住极早期 world.change 先于挂订阅的窗口）
    renderDiamonds();
    // 升级读数向后台现要一次（4h 一轮的 alarms 之间面板可能已开着）；回执经镜像广播 → renderUpdateUI 自动跟上
    fetchSnapshot();
    if (gemTimer == null) gemTimer = setInterval(renderDiamonds, 2000);
    // 焦点移入面板首个可见可聚焦控件（键盘用户不必从图标一路 Tab 进来）；
    // 隐藏 pane 里的控件跳过（closest('[hidden]')），preventScroll 免得带动游戏页滚动。
    // 标题栏 × 不计入首个焦点：右键呼出后按 Enter 不该直接收面板。
    for (const el of panel.querySelectorAll('button, input, select, textarea, [tabindex]')) {
      if (el.classList && el.classList.contains('pc-tbclose')) continue;
      if (el.disabled || el.tabIndex < 0 || el.hidden || el.closest('[hidden]')) continue;
      el.focus({ preventScroll: true });
      break;
    }
    if (legacyUI) syncTabMore(); // 旧版面板由 hidden 转可见后才有布局宽度，此时才能判断 TAB 条是否溢出
  }
  /** 收起面板 */
  function closePanel() {
    // 退出/换号确认弹窗在 top layer 独立于面板显隐：收面板时一并收起，避免弹窗悬空留在页面上
    const sysDlg = panel.querySelector('#pc-sysdlg[open]');
    if (sysDlg && typeof sysDlg.close === 'function') sysDlg.close();
    panel.hidden = true;
    icon.setAttribute('aria-expanded', 'false');
    if (gemTimer != null) {
      clearInterval(gemTimer);
      gemTimer = null;
    }
  }
  // feat 行内「唤出」按钮（聊天/地图/跳转）经 bus 请求收面板（core/ui 不对外导出——ui-only-boot-and-self 红线）
  bus.on(EVT.PANEL_CLOSE, closePanel);

  // Esc 收起面板：监听在 shadow root（图标/面板内的事件都冒到这里）。
  // 下田规则浮层展开时让浏览器先收它（auto popover 的 Esc 是 UA 默认动作，事件仍会冒上来），
  // 再按一次 Esc 才收面板，避免一键连收两层。
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || panel.hidden) return;
    // 退出/换号确认弹窗打开时，Esc 归原生 dialog 收起（取消语义）；不让同一次 Esc 连面板一起收掉
    if (panel.querySelector('#pc-sysdlg[open]')) return;
    let popOpen = false;
    try {
      popOpen = !!panel.querySelector('.pc-frkpop:popover-open');
    } catch {
      /* 老 Chrome 不识 :popover-open：降级档 farmrules 自收浮层并 stopPropagation，不会走到这 */
    }
    if (popOpen) return;
    closePanel();
    icon.focus({ preventScroll: true }); // 焦点回到触发器，不留给已隐藏的面板
  });

  let dragging = false;
  let moved = false;
  /** @type {number} 抑制随后 click 的截止时刻。不能用布尔：点击路径可能因游戏 preventDefault 吞掉 click 而无人清除，残留下去就会吞掉用户下一次点图标 */
  let suppressClickUntil = 0;
  /** @type {number} 拖拽判定阈值（px）：触摸屏点按抖动常超 5px，太小会把「轻点」误判成拖拽导致点不开面板 */
  const DRAG_THRESHOLD = 8;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;

  icon.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return; // 右键不进入拖拽序列（开合交给 contextmenu），中键同理
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    originX = pos.x;
    originY = pos.y;
    icon.setPointerCapture(e.pointerId);
  });

  icon.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    moved = true;
    pos = clampPos({ x: originX + dx, y: originY + dy });
    applyPos(pos);
    if (!panel.hidden && !panelDrag.moved()) placePanel();
  });

  icon.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    icon.releasePointerCapture(e.pointerId);
    suppressClickUntil = Date.now() + 350; // 吞掉收尾的 click（拖拽与开合都会跟一次），免得双重开关
    if (moved) {
      storage.set(POS_KEY, pos);
      return;
    }
    // 未拖动的点按直接开合：真实触摸下 click 是否产生不受控（游戏常 preventDefault 吞掉），
    // 不能只依赖 click；click 保留给键盘 Enter/Space（无 pointer 序列）
    panel.hidden ? openPanel() : closePanel();
  });

  icon.addEventListener('pointercancel', () => {
    dragging = false; // 系统手势接管的半途结束：不 toggle，避免误开/误关
  });

  // click 只处理键盘 Enter/Space 与未经过 pointer 序列的合成点击；
  // pointerup 已开合过的情况由 suppressClickUntil 时间窗吞掉（过期自动失效，不会残留）
  icon.addEventListener('click', () => {
    if (Date.now() < suppressClickUntil) return;
    panel.hidden ? openPanel() : closePanel();
  });

  // 点击外部收起：shadow DOM 内事件在 document 上 target 被重定向为 host（图标/面板/自绘
  // 下拉菜单都挂在 host 里，点它们不会误触）。移动壳里游戏常在 touchstart 阶段 preventDefault
  // 吞掉后续 click，PC 的 click 路径在触摸下会失效，故同一判据同时挂 pointerdown/mousedown/
  // touchstart（模拟器注入的输入不一定有 pointerdown，与 mobile-ui 菜单的收场通道保持一致）。
  const closeIfOutside = (e) => {
    if (panel.hidden) return;
    if (e.target === host || host.contains(e.target)) return;
    closePanel();
  };
  document.addEventListener('pointerdown', closeIfOutside, true);
  document.addEventListener('mousedown', closeIfOutside, true);
  document.addEventListener('touchstart', closeIfOutside, { capture: true, passive: true });
  document.addEventListener('click', closeIfOutside, true);

  // 右键呼出（桌面鼠标）：页面任意处右键 → 面板打开（锚定浮动图标）；在图标上右键 = 开合。
  // 仅细指针宿主启用：手机/触屏的长按会合成 contextmenu，绑了会与原生 UI 的长按手势打架（安卓长按图标=原生菜单）。
  const finePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches;
  if (finePointer) {
    icon.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (panel.hidden) openPanel();
      else closePanel();
    });
    // 事件路径穿过 Shadow 边界 = 发生在扩展自己的浮层里（图标/面板/聊天/地图/欢迎页…）：
    // 各浮层自理（原生右键菜单/自定义动作），此处的页面级呼出不抢
    document.addEventListener('contextmenu', (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      for (const n of path) {
        if (typeof ShadowRoot !== 'undefined' && n instanceof ShadowRoot) return;
      }
      // 游戏自己的输入框（聊天输入等）保留原生右键菜单（粘贴/选择），不劫持
      const t = /** @type {HTMLElement} */ (e.target);
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName || ''))) return;
      e.preventDefault();
      openPanel();
    });
  }
}
