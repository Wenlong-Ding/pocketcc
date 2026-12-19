// mountUI 编排：浮动图标 + 半透明面板（Shadow DOM 与游戏样式双向隔离）的挂载入口。
// 从 core/ui.js 迁出。CSS 见 panel-css，坐标原语见 icon-pos，面板骨架见 panel，事件绑定见 wire。
// 卡片来自 core/menu.js：组卡片（主闸门 + 展开子项 checkbox）/ 功能卡片（启用 checkbox + 可展开详细字段）。
// 换号（UID 变化）由 player.js 走整页 reload，无需 in-place 刷新；仅登录卡死降级补载时监听 player.configs-reloaded 回写控件。
import { storage } from '../storage.js';
import { bus, EVT } from '../bus.js';
import { getUid } from '../player.js';
import { configs, findFeature, applyFeature } from '../registry.js';
import { gameData, l10n } from '../game-api.js';
import { shouldBadge } from '../update.js';
import { fetchSnapshot, runSource, updateSnapshot } from '../update-client.js';
import { iconSVG } from './icon-svg.js';
import { isCombat, setCombatMode } from '../mode.js';
import { iconSize, POS_KEY, LOG_MAX_ROWS, LOG_AUTO_EXPORT_KEY } from './consts.js';
import { PANEL_CSS } from './panel-css.js';
import { clampPos, rescuePos, readIconPos } from './icon-pos.js';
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
  findMenuNode,
} from './panel.js';
import { formatPanelLog } from './log-i18n.js';
import { buildLogExportNdjson, buildLogSource, logExportFileName } from './log-export.js';
import { wirePanel, wireControls } from './wire.js';
import { mountTheme } from './theme.js';
import { worldState } from '../world/state.js';
import { hostKind } from '../host.js';
import { addLogListener, createLog } from '../log.js';
import { normalizePort } from '../dashcam-endpoint.js';
import { saveLogToDashcam } from '../dashcam-log-export.js';

const logUI = createLog('UI', { quiet: true });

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

  const panel = document.createElement('div');
  panel.id = 'pc-panel';
  // 手机端完全保持旧版样式：安卓 App / 粗指针触屏 / 窄视口初始挂载时走旧版 TAB + 分区卡片布局（自动高度、横向 TAB 条）；
  // 桌面浏览器扩展走新版固定窗口（1000×700、固定居中不可拖动、左两级树 + 右功能设置区）。
  const legacyUI =
    hostKind() === 'android' ||
    (typeof window.matchMedia === 'function' &&
      (window.matchMedia('(pointer: coarse)').matches ||
        window.matchMedia('(max-width: 560px)').matches));
  panel.className = legacyUI ? 'pc-panel pc-legacy' : 'pc-panel';
  panel.hidden = true;
  panel.innerHTML = buildPanelHTML(legacyUI);

  root.appendChild(icon);
  root.appendChild(panel);
  document.body.appendChild(host);

  wirePanel(panel);

  // 桌面端右侧底部运行日志区：订阅 core/log 本地日志流，经 log-i18n 转成中文任务描述后滚动展示
  // （英文模板/代码标识符不进界面，debug 调度细节不收）。手机端旧版布局没有日志区，不注册监听。
  // 监听回调只做极薄入队：面板可见时按帧合并 flush（一帧只落一次 DOM + 一次滚动），收起期间只入有界缓冲、
  // 展开时一次补渲染——不在业务 log.info 的同步调用栈里做格式化/DOM 构造/强制回流。
  // 重复日志合并计数，已达上限/已全部完成等终态当天只播报一次。
  const logList = legacyUI ? null : panel.querySelector('#pc-loglist');
  /** @type {null|(() => void)} 把积压日志立即渲染到日志区（展开面板时补渲染收起期间的记录） */
  let flushPanelLogs = null;
  if (logList) {
    const pad2 = (n) => String(n).padStart(2, '0');
    const logResolve = {
      featureLabel: (id) => {
        const f = findFeature(id);
        return f && f.label;
      },
      groupLabel: (id) => {
        const n = findMenuNode(id);
        return n && n.label;
      },
      // 宝箱/道具 id → 游戏字典中文名（如假面舞会的藏宝图/机甲/复合资源）；取不到由 log-i18n 静态兜底
      itemLabel: (id) => {
        const k = String(id == null ? '' : id);
        if (!/^\d+$/.test(k)) return '';
        try {
          const row = l10n.tableRow('item', k);
          const key = row && (row.name || row.itemName);
          if (key) {
            const t = l10n.text(String(key));
            if (t && t !== String(key)) return t;
          }
          const t2 = l10n.text('item_name_' + k);
          return t2 && t2 !== 'item_name_' + k ? t2 : '';
        } catch (e) {
          return '';
        }
      },
    };
    /** @type {Map<string,{row:Element,time:Element,msg:Element,count:number}>} 已展示日志行（同键合并，跨交错行也不重复） */
    const logRows = new Map();
    /** @type {WeakMap<Element,string>} 行节点 → 合并键：超限裁剪时 O(1) 反查同步删表项，免全表扫描 */
    const rowKeys = new WeakMap();
    /** @type {WeakMap<Element,{ts:number,mod:string,msg:string,count:number,sources:Set<string>}>} 行节点 → 导出元数据 */
    const rowMeta = new WeakMap();
    /** @type {Map<string,Element>} 终态行节点（跨日同键再次播报时移除旧行；终态不参与重复合并） */
    const onceRows = new Map();
    /** @type {Set<string>} 当日已播报过的终态日志键（已达上限/已全部完成只展示一次，防刷屏） */
    const onceShown = new Set();
    /** @type {string} onceShown 所属本地日期（跨日自动清空，次日重新播报） */
    let onceDay = '';
    const dayOf = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    /** @type {?Element} 「暂无运行日志」占位节点：首行落地时移除一次，之后不再每行 querySelector */
    let logEmptyEl = logList.querySelector('.pc-logempty');
    /** @type {Array<{ts:number,lvl:string,mod:string,msg:string}>} 待渲染日志队列（收起期间只入队，上限同展示行数） */
    const pendingLogs = [];
    let logFlushScheduled = false;
    let autoExport = false;
    const scheduleFrame =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (fn) => setTimeout(fn, 30);

    /**
     * 收集日志区当前全部行（按显示顺序旧→新）的导出数据与对应 DOM 节点
     * @returns {{rows:Array<{ts:number,mod:string,msg:string,count:number,sources:string[]}>, elements:Element[]}}
     */
    const snapshotLogRows = () => {
      const rows = [];
      const elements = [];
      for (const row of logList.querySelectorAll('.pc-logrow')) {
        const meta = rowMeta.get(row);
        if (!meta) continue;
        rows.push({
          ts: meta.ts,
          mod: meta.mod,
          msg: meta.msg,
          count: meta.count,
          sources: Array.from(meta.sources),
        });
        elements.push(row);
      }
      return { rows, elements };
    };

    const LOG_EMPTY_HTML = '<div class="pc-logempty">暂无运行日志</div>';
    const warnExportFail = (e) => {
      logUI.warn('log export failed: %s', e instanceof Error ? e.message : String(e));
    };

    /** 浏览器下载后备落点（dashcam 服务未运行时） */
    const saveViaBrowserDownload = (ndjson, name) => {
      const url = URL.createObjectURL(
        new Blob([ndjson], { type: 'application/x-ndjson;charset=utf-8' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    };

    /**
     * 保存导出 NDJSON：默认交本机 dashcam 写入 pocketcc/dashcam/store；服务不可用时退化到浏览器下载。
     * @returns {Promise<boolean>} 是否已保存
     */
    const saveExportLog = async (ndjson, name) => {
      const lc = configs.logRecord;
      const nc = configs.netRecord;
      const port = normalizePort(lc && lc.port != null ? lc.port : nc ? nc.port : undefined);
      try {
        await saveLogToDashcam({ name, ndjson, port });
        return true;
      } catch (e) {
        logUI.warn(
          'dashcam export unavailable (%s), fallback to browser download.',
          e instanceof Error ? e.message : String(e),
        );
        try {
          saveViaBrowserDownload(ndjson, name);
          return true;
        } catch (e2) {
          warnExportFail(e2);
          return false;
        }
      }
    };

    /** 清空日志区 DOM 与内存索引（手动清空用） */
    const clearLogArea = () => {
      logList.innerHTML = LOG_EMPTY_HTML;
      logEmptyEl = logList.querySelector('.pc-logempty');
      pendingLogs.length = 0;
      logRows.clear();
      onceRows.clear();
      onceShown.clear();
    };

    /** 手动导出：导出当前日志区全部行，不清空 */
    const exportLogs = async () => {
      const snap = snapshotLogRows();
      if (!snap.rows.length) return 0;
      try {
        const ndjson = buildLogExportNdjson(snap.rows);
        return (await saveExportLog(ndjson, logExportFileName(getUid()))) ? snap.rows.length : 0;
      } catch (e) {
        warnExportFail(e);
        return 0;
      }
    };

    /** 只移除已导出的那批行节点（等待落盘期间新到的日志保留，pendingLogs 不清） */
    const removeExportedRows = (elements) => {
      for (const el of elements) {
        if (!el || !el.isConnected) continue;
        el.remove();
        const k = rowKeys.get(el);
        if (k == null) continue;
        const entry = logRows.get(k);
        if (entry && entry.row === el) logRows.delete(k);
        if (onceRows.get(k) === el) onceRows.delete(k);
      }
      if (!logList.querySelector('.pc-logrow')) {
        logList.innerHTML = LOG_EMPTY_HTML;
        logEmptyEl = logList.querySelector('.pc-logempty');
        logRows.clear();
        onceRows.clear();
        onceShown.clear();
      }
    };

    let autoExportBusy = false;
    /**
     * 自动导出：日志区达到 300 行即导出整批；成功后只移除这批节点，导出期间新到的行保留。
     * 失败保留日志，等后续新行再次触发；成功后若等待期间又攒满 300 行则继续下一批。
     */
    const autoExportIfFull = () => {
      if (!autoExport || autoExportBusy || logList.children.length < LOG_MAX_ROWS) return;
      const snap = snapshotLogRows();
      if (!snap.rows.length) return;
      let ndjson;
      try {
        ndjson = buildLogExportNdjson(snap.rows);
      } catch (e) {
        warnExportFail(e);
        return;
      }
      autoExportBusy = true;
      saveExportLog(ndjson, logExportFileName(getUid())).then(
        (ok) => {
          if (ok) removeExportedRows(snap.elements);
          autoExportBusy = false;
          if (ok) autoExportIfFull();
        },
        (e) => {
          autoExportBusy = false;
          warnExportFail(e);
        },
      );
    };

    /** 把一条格式化结果落到日志区 DOM（重复合并 / 终态去重 / 超限裁剪） */
    const renderLogView = (rec, view) => {
      const ts = (rec && rec.ts) || Date.now();
      const d = new Date(ts);
      const timeText = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
      const day = dayOf(d);
      if (day !== onceDay) {
        onceDay = day;
        onceShown.clear();
      }
      const key = `${view.lvl}|${view.mod}|${view.msg}`;
      // 已完成/已达上限的终态日志：同一天同一条只展示一次，后续重复直接忽略
      if (view.once) {
        if (onceShown.has(key)) return;
        onceShown.add(key);
      }
      if (logEmptyEl) {
        logEmptyEl.remove();
        logEmptyEl = null;
      }
      // 相同日志合并为一行并累计次数：不要求连续，交错出现的周期跳过/上限提示也不新增行
      // （once 终态不参与合并：跨日再次出现时应独立成行，不继承昨日的计数）
      const prev = logRows.get(key);
      const source = rec && rec.source ? rec.source : buildLogSource(rec);
      if (!view.once && prev && prev.row.isConnected) {
        prev.count++;
        prev.time.textContent = timeText;
        prev.msg.textContent = `${view.msg}（重复 ${prev.count} 次）`;
        const meta = rowMeta.get(prev.row);
        if (meta) {
          meta.ts = ts;
          meta.count = prev.count;
          if (source) meta.sources.add(source);
        }
        logList.appendChild(prev.row); // 移到末尾，保持最新一条在底部
        return;
      }
      if (view.once) {
        const old = onceRows.get(key);
        if (old && old.isConnected) old.remove();
      }
      const row = document.createElement('div');
      row.className = `pc-logrow lvl-${view.lvl}`;
      const time = document.createElement('span');
      time.className = 'pc-logtime';
      time.textContent = timeText;
      const mod = document.createElement('span');
      mod.className = 'pc-logmod';
      mod.textContent = view.mod;
      const msg = document.createElement('span');
      msg.className = 'pc-logmsg';
      msg.textContent = view.msg;
      row.append(time, mod, msg);
      logList.appendChild(row);
      rowKeys.set(row, key);
      rowMeta.set(row, {
        ts,
        mod: view.mod,
        msg: view.msg,
        count: 1,
        sources: new Set(source ? [source] : []),
      });
      if (view.once) {
        onceRows.set(key, row);
      } else {
        logRows.set(key, { row, time, msg, count: 1 });
      }
      while (logList.children.length > LOG_MAX_ROWS) {
        const first = logList.firstElementChild;
        if (!first) break;
        logList.removeChild(first);
        const k = rowKeys.get(first);
        if (k == null) continue;
        const entry = logRows.get(k);
        if (entry && entry.row === first) logRows.delete(k);
        if (onceRows.get(k) === first) onceRows.delete(k);
      }
      autoExportIfFull();
    };

    /** 渲染积压日志：逐条格式化落 DOM，末尾只做一次滚动到底（避免每行写后读强制回流） */
    const flushLogsNow = () => {
      if (!pendingLogs.length) return;
      const batch = pendingLogs.splice(0, pendingLogs.length);
      for (const rec of batch) {
        const view = formatPanelLog(rec, logResolve);
        if (view) renderLogView(rec, view);
      }
      logList.scrollTop = logList.scrollHeight;
    };
    flushPanelLogs = flushLogsNow;

    addLogListener((rec) => {
      if (!rec || rec.lvl === 'debug') return;
      // 只拷贝渲染所需字段：msg 已由 printf 串化；完整代码源在同步栈内串好尾参，不保留可能被池化复用的 rest 引用
      pendingLogs.push({
        ts: rec.ts,
        lvl: rec.lvl,
        mod: rec.mod,
        msg: rec.msg,
        source: buildLogSource(rec),
      });
      if (pendingLogs.length > LOG_MAX_ROWS)
        pendingLogs.splice(0, pendingLogs.length - LOG_MAX_ROWS);
      // 收起期间只入队；自动导出开启时仍按帧落 DOM，满 300 行可即时导出而不必等展开
      if ((panel.hidden && !autoExport) || logFlushScheduled) return;
      logFlushScheduled = true;
      scheduleFrame(() => {
        logFlushScheduled = false;
        if (!panel.hidden || autoExport) flushLogsNow();
      });
    });
    const logClear = panel.querySelector('#pc-logclear');
    if (logClear) logClear.addEventListener('click', clearLogArea);
    const logExport = panel.querySelector('#pc-logexport');
    if (logExport)
      logExport.addEventListener('click', () => {
        void exportLogs();
      });
    const logAuto = panel.querySelector('#pc-logauto');
    if (logAuto) {
      let autoTouched = false;
      storage
        .getRaw(LOG_AUTO_EXPORT_KEY)
        .then((saved) => {
          if (autoTouched) return;
          autoExport = saved === true;
          logAuto.checked = autoExport;
          if (autoExport) flushLogsNow();
          autoExportIfFull();
        })
        .catch(() => {});
      logAuto.addEventListener('change', () => {
        autoTouched = true;
        autoExport = !!logAuto.checked;
        storage.setRaw(LOG_AUTO_EXPORT_KEY, autoExport).catch(() => {});
        if (autoExport) flushLogsNow();
        autoExportIfFull();
      });
    }
  }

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

  /** @type {number} 手机端 placePanel 之后抑制 ResizeObserver 重锚的截止时刻（hidden 切换会二次触发观察） */
  let roSuppressUntil = 0;
  /** @type {?{x:number,y:number}} 手机端旧版面板视觉左上角（锚定浮动图标）；桌面新版 CSS 固定居中，不使用该坐标。null=尚未摆过。 */
  let panelAnchor = null;

  // 手机端旧版：面板内容高度变化（切页签/展开卡片/动态字段）后把越界边钳回视口；
  // 桌面新版是固定尺寸窗口 + CSS 居中，内容在内部滚动，面板尺寸不变，无需监听。
  if (typeof ResizeObserver === 'function' && legacyUI) {
    new ResizeObserver(() => {
      if (panel.hidden || Date.now() < roSuppressUntil) return;
      clampPanelAnchor();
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
    if (slot) slot.innerHTML = buildUpdateBanner(updateSnapshot(), { note });
    rerenderUpdateSys(panel);
    renderIcon();
  }
  renderUpdateUI();
  bus.on(EVT.UPDATE_STATE, renderUpdateUI);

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
      // 桌面新版 CSS 固定居中，视口变化无需 JS 介入；手机端旧版保持旧行为：面板回锚浮动图标并重算 TAB 横滑箭头。
      if (!panel.hidden && legacyUI) {
        placePanel();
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
   * 手机端旧版：把面板摆到图标上方（放不下则往下），右缘对齐图标右缘，先量高再定位。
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
    const vw = pw * zoom; // 视觉宽
    const vh = ph * zoom; // 视觉高
    // 水平：面板视觉右缘对齐图标右缘，夹在屏内
    const vLeft = Math.max(8, Math.min(rect.right - vw, window.innerWidth - vw - 8));
    // 垂直：优先图标上方 12px，放不下改下方 12px；上/下都放不下时钉回可见区（宁可与图标轻微重叠也要整块可见）
    let vTop = rect.top - vh - 12;
    if (vTop < 8) vTop = rect.bottom + 12;
    vTop = Math.max(8, Math.min(vTop, window.innerHeight - vh - 8));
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

  /** 手机端旧版视口钳制：只把越界边推回屏内，绝不回锚图标（切页签/展开卡片/视口缩放后调用） */
  function clampPanelAnchor() {
    if (!panelAnchor || panel.hidden) return;
    const zoom = panelZoom();
    const vw = panel.offsetWidth * zoom;
    const vh = panel.offsetHeight * zoom;
    panelAnchor.x = Math.max(8, Math.min(panelAnchor.x, window.innerWidth - vw - 8));
    panelAnchor.y = Math.max(8, Math.min(panelAnchor.y, window.innerHeight - vh - 8));
    applyPanelAnchor();
  }

  /**
   * 展开面板并刷一次只读字段：桌面固定窗口由 CSS（inset:0 + margin:auto）居中显示，无需 JS 量尺寸定位；
   * 手机端旧版沿用原锚定图标/钳制逻辑。
   */
  function openPanel() {
    if (legacyUI) {
      if (panelAnchor) {
        panel.hidden = false; // 钳制需要可量尺寸
        clampPanelAnchor();
      } else placePanel();
    }
    panel.hidden = false;
    if (flushPanelLogs) flushPanelLogs(); // 补渲染收起期间积压的运行日志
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
    // 漫游 tabindex 的树节点（-1）与隐藏 pane 里的控件都跳过，preventScroll 免得带动游戏页滚动。
    // 标题栏 × 不计入首个焦点：右键呼出后按 Enter 不该直接收面板。
    for (const el of panel.querySelectorAll('button, input, select, textarea, [tabindex]')) {
      if (el.classList && el.classList.contains('pc-tbclose')) continue;
      if (el.disabled || el.tabIndex < 0 || el.hidden || el.closest('[hidden]')) continue;
      el.focus({ preventScroll: true });
      break;
    }
    if (legacyUI) syncTabMore(); // 旧版面板由 hidden 转可见后才有布局宽度，此时才能判断 TAB 条是否溢出
    if (logList) logList.scrollTop = logList.scrollHeight; // 展开时滚到最新一条运行日志
  }
  /** 收起面板 */
  function closePanel() {
    // 系统弹窗（更新 / 备份）在 top layer 独立于面板显隐：收面板时一并收起，避免弹窗悬空留在页面上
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
    // 系统弹窗（更新 / 备份）打开时，Esc 归原生 dialog 收起（取消语义）；不让同一次 Esc 连面板一起收掉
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
    if (!panel.hidden && legacyUI) placePanel();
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

  // 右键呼出（桌面鼠标）：页面任意处右键 → 面板固定居中打开；在图标上右键 = 开合。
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
