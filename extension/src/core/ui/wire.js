// 面板事件绑定：wirePanel 把类别 TAB 切换 / 卡片折叠 / 组主闸门级联 / 功能开关 / 各类字段改值 / 战斗模式
// 统一挂到面板根。动态可增删行的字段（ranges/multiopts/minerules/farmrules）走面板级事件委托。
// 从 core/ui.js 迁出。骨架渲染在 panel.js，有状态控件装配在 field-types 各 module（assemble 钩子），纯 HTML 在 fields.js。
import {
  MAIL_RECIPIENTS_IMPORT_OP,
  MAIL_SETTINGS_EXPORT_OP,
  NOTIFICATION_SETTINGS_IMPORT_OP,
  WECHAT_SETTINGS_IMPORT_OP,
} from '../../../mail-gateway/contract.mjs';
import { createLog } from '../log.js';
import {
  configs,
  findFeature,
  saveFeature,
  saveGroup,
  applyFeature,
  reloadConfigsAndApply,
} from '../registry.js';
import { requestMailBackup, storage } from '../storage.js';
import { getUid } from '../player.js';
import { assertUrl, identityOf, revision } from '../update.js';
import { ACTIVITY_MAIL_FEATURE_KEY, CHANNEL_NAME } from '../constants.js';
import { buildEnvelope, exportFileName, parseSettings } from '../settings-io.js';
import { collectFeatureIds } from '../menu.js';
import { isCombat, setCombatMode } from '../mode.js';
import { updateCmd, updateSnapshot } from '../update-client.js';
import { dashcamAvailable } from '../host.js';
import { LOG_LEVEL_LABELS, normalizeLogLevel } from '../log-level.js';
import { emitBehavior, clearBehaviorLog } from '../behavior-log.js';
import {
  findMenuNode,
  syncFeatureChecks,
  syncCustomControls,
  refreshTexts,
  refreshFieldVisibility,
  refreshFeatureAvailability,
  refreshTreeCounts,
  activateTab,
  updateCanReload,
  setUpdateSysView,
  renderImportConfirm,
  chatQuickKey,
} from './panel.js';
import { refreshFieldBox } from './fields.js';
import { findFieldDescriptor, findFieldOwner } from './dom.js';
import { baseCtx, assembleCtx } from './field-types/ctx.js';
import {
  getTypeModule,
  hasTypeModules,
  mountTypeModules,
  assembleTypeModules,
} from './field-types/index.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=CORE，与原 ui.js 一致） */
const logCore = createLog('CORE');

/**
 * 构造事件级字段上下文（定稿 ctx 契约）：baseCtx（commit 收口 save+apply+log）+ refresh + syncChecks。
 * 不暴露 panel 根：syncChecks 由调用方传 sec（模块内 el.closest('.pc-sec') 自取）。
 * T5 移模块级：与装配级 assembleCtx（ctx.js）共用同一 commit 管道，dispatcher 两路均调本工厂。
 * @param {object} f descriptor
 * @param {object} fd 字段描述符（顶层 owner）
 * @param {object} c configs[fid]
 * @param {Element|null} box 字段容器（内联型 null）
 * @param {Element} el 事件目标
 */
const makeCtx = (f, fd, c, box, el) => ({
  ...baseCtx(f, fd, c, box, el),
  refresh: () => {
    if (box) refreshFieldBox(box); // 内联型无容器 box（null）：refresh 缺省 no-op，各内联 module 自写控件值
  },
  syncChecks: (sec) => syncFeatureChecks(sec),
});

/**
 * 给面板绑定交互：类别 TAB 切换 / 卡片折叠 / 组主闸门级联 / 功能开关（以上面板 chrome）+ 卡内字段控件（wireControls）
 *   + 容器型字段的面板级委托（wireContainerFields）。
 * 所有改动即存档（saveFeature/saveGroup）并实时编排（applyFeature）。
 * @param {Element} panel 面板根元素
 */
export function wirePanel(panel) {
  // 类别 TAB 点击切换：带 gate 的 TAB 未开时被 refreshTreeGates 置 disabled，原生不派发 click
  panel.querySelectorAll('.pc-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      activateTab(panel, tab.dataset.tab);
    });
  });
  // TAB 方向键导航（APG tabs）：上下/左右换选、Home/End 跳首尾，只在未禁用的 TAB 间循环
  const tabbar = panel.querySelector('.pc-tabbar');
  if (tabbar) {
    tabbar.addEventListener('keydown', (e) => {
      const tabs = [...panel.querySelectorAll('.pc-tab')].filter((t) => !t.disabled);
      if (!tabs.length) return;
      const cur = tabs.findIndex((t) => t.classList.contains('active'));
      let next;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight')
        next = (cur + 1 + tabs.length) % tabs.length;
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft')
        next = (cur - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabs.length - 1;
      else return;
      e.preventDefault();
      activateTab(panel, tabs[next].dataset.tab);
      tabs[next].focus();
    });
  }

  // 卡片折叠：点标题按钮展开/收起（仅带 body 的卡片可折叠）；标题已做成 button，键盘 Enter/Space 天然可触发。
  panel.querySelectorAll('.pc-sec-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = btn.closest('.pc-sec');
      const body = sec.querySelector('.pc-sec-body');
      if (!body) return; // 无展开内容的卡片（快捷战斗/更新/备份）不折叠
      const open = body.hidden;
      body.hidden = !open;
      sec.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) refreshTexts(body);
    });
  });

  // 可折叠子分组（.pc-fsectoggle）：点标题行展开/收起紧随其后的 .pc-fsec-body；默认收起的组展开时补刷只读文本。
  // 用面板级委托（子分组体随卡重建而重生，直接绑会失效）。
  panel.addEventListener('click', (e) => {
    const head = e.target.closest ? e.target.closest('.pc-fsectoggle') : null;
    if (!head) return;
    const body = head.nextElementSibling;
    if (!body || !body.classList || !body.classList.contains('pc-fsec-body')) return;
    const open = body.hidden;
    body.hidden = !open;
    head.classList.toggle('open', open);
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) refreshTexts(body);
  });

  // 组主闸门：关→子项全部 enabled=false；开→恢复各子项 intentEnabled（用户意图，组关不丢失）。
  // 组自身 enabled 单独存档（menu.js 声明的组键）；不新增 reactor 门控，级联后逐个 save+apply。
  panel.querySelectorAll('.pc-gen').forEach((cb) => {
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      const gid = cb.dataset.gid;
      const gc = configs[gid];
      if (!gc) {
        logCore.warn('group config missing: %s', gid);
        return;
      }
      gc.enabled = cb.checked;
      saveGroup(gid);
      const node = findMenuNode(gid);
      const ids = node ? collectFeatureIds(node) : [];
      for (const fid of ids) {
        const f = findFeature(fid);
        const c = configs[fid];
        if (!f || !c) continue;
        c.enabled = cb.checked ? !!c.intentEnabled : false;
        saveFeature(f);
        applyFeature(f);
      }
      const sec = cb.closest('.pc-sec');
      if (sec) syncFeatureChecks(sec);
      refreshFeatureAvailability(panel); // 跨功能置灰（如广告奖励领取随至尊月卡开关）同拍跟上
      refreshTreeCounts(panel); // 级联改了整组子项的 enabled，左树类别小计/叶子状态灯随拍重算
      syncCustomControls(panel); // 子项级联停用时同步「唤出」置灰并关闭已打开浮层
      logCore.info(
        `group ${gid} ${cb.checked ? 'enabled' : 'disabled'} (cascade ${ids.length} features)`,
      );
      emitBehavior(gid, {
        tone: cb.checked ? 'ok' : 'notice',
        text: `分组「${(node && node.label) || gid}」已${cb.checked ? '开启' : '关闭'}`,
      });
    });
  });

  // 功能启用开关（功能卡片 checkbox / 组内子项 checkbox）：同步 intentEnabled（意图）+ enabled（生效态）。
  panel.querySelectorAll('.pc-en').forEach((cb) => {
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      const f = findFeature(cb.dataset.id);
      if (!f || !configs[f.id]) {
        logCore.warn('feature not registered: %s', cb.dataset.id);
        return;
      }
      if (f.id === 'dashcam' && !dashcamAvailable()) {
        cb.checked = false;
        syncCustomControls(panel);
        return;
      }
      configs[f.id].enabled = cb.checked;
      configs[f.id].intentEnabled = cb.checked;
      saveFeature(f);
      applyFeature(f);
      // 开关可能改变其它功能的可用性（如开启至尊月卡 → 广告奖励领取置灰），即刻重算
      refreshFeatureAvailability(panel);
      refreshTreeCounts(panel); // 左树类别「已启用/总数」与叶子状态灯随开关变化
      syncCustomControls(panel); // 同步「唤出」置灰态，功能停用时关闭已打开浮层并刷新卡内控件
      logCore.info(`feature ${f.id} ${cb.checked ? 'enabled' : 'disabled'}`);
      const what = f.id === 'dashcam' ? '系统日志实时上报' : '功能';
      emitBehavior(f.id, {
        tone: cb.checked ? 'ok' : 'notice',
        text: `${what}已${cb.checked ? '开启' : '关闭'}`,
      });
    });
  });

  // 行内「唤出」按钮（聊天窗口/全局地图/镜头跳转/运行日志）：手机无快捷键时点此直接开浮层并收起面板；
  // 未启用时按钮 disabled（原生不触发 click），这里再挡一道。
  // 走面板级委派：卡片可能被 rerenderFeatureCard 整卡重建，直接绑在按钮上会随旧 DOM 一起失效。
  panel.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('.pc-sec-open') : null;
    if (!btn || btn.disabled) return;
    const f = findFeature(btn.dataset.fid);
    if (!f || typeof f.panelOpen !== 'function') return;
    try {
      f.panelOpen();
    } catch (err) {
      logCore.warn('panelOpen failed: %s', err && err.message);
    }
  });

  // 卡内字段控件的逐元素绑定抽成 wireControls：卡片 body 会被 rerenderFeatureCard 整块换掉（联盟集结/自动打野的行集随目录浮动），
  //   换出来的新控件若不重走一遍绑定就一个监听都没有——表现是「照常可点、看着像勾上了，值却不落盘也不生效」（面板级委托只管容器型字段）。
  wireControls(panel);
  wireContainerFields(panel);
  wireCustomControls(panel);
  syncCustomControls(panel);

  wireUpdate(panel);
  // 设置备份（导出/导入）在卡内联确认；状态行现查不缓存（见 wireSettings 注释）。
  wireSettings(panel);
}

/**
 * 自定义卡片控件（聊天窗口快捷切换栏多选 / 时间戳格式 / 日志等级）：
 * 面板级事件委托，不写进字段类型注册表（这些控件走专用 DOM 与回写规则）。
 * @param {Element} panel 面板根元素
 */
function wireCustomControls(panel) {
  panel.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const behBtn = t.closest('[data-beh-act]');
    if (behBtn) {
      e.stopPropagation();
      const box = behBtn.closest('.ms-dashbeh');
      if (!box) return;
      const ask = box.querySelector('#pc-beh-clear');
      const confirm = box.querySelector('[data-beh-confirm]');
      const act = behBtn.dataset.behAct;
      if (act === 'ask') {
        if (ask) ask.hidden = true;
        if (confirm) {
          confirm.hidden = false;
          const cancel = confirm.querySelector('[data-beh-act="cancel"]');
          if (cancel && typeof cancel.focus === 'function') cancel.focus({ preventScroll: true });
        }
        return;
      }
      if (act === 'cancel') {
        if (confirm) confirm.hidden = true;
        if (ask) {
          ask.hidden = false;
          if (typeof ask.focus === 'function') ask.focus({ preventScroll: true });
        }
        return;
      }
      if (act === 'clear') {
        behBtn.disabled = true;
        if (confirm) confirm.hidden = true;
        if (ask) {
          ask.disabled = true;
          ask.hidden = false;
        }
        logCore.info('behavior log clear requested');
        clearBehaviorLog()
          .catch(() => {})
          .finally(() => {
            if (ask) ask.disabled = false;
          });
        return;
      }
      return;
    }
    const btn = t.closest('.pc-msel-btn');
    if (btn) {
      e.stopPropagation();
      const sel = btn.closest('.pc-msel');
      const p = sel && sel.querySelector('.pc-msel-panel');
      if (!sel || !p) return;
      const willOpen = p.hidden;
      p.hidden = !willOpen;
      sel.dataset.open = willOpen ? '1' : '0';
      btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      return;
    }
    if (t.closest('.pc-msel')) return;
    panel.querySelectorAll('.pc-msel[data-open="1"]').forEach((sel) => {
      const p = sel.querySelector('.pc-msel-panel');
      const b = sel.querySelector('.pc-msel-btn');
      if (p) p.hidden = true;
      sel.dataset.open = '0';
      if (b) b.setAttribute('aria-expanded', 'false');
    });
  });
  panel.addEventListener('change', (e) => {
    const t = e.target;
    if (!t) return;
    if (t.classList && t.classList.contains('pc-quickchk')) {
      const f = findFeature('chatWindow');
      const c = configs.chatWindow;
      const key = chatQuickKey(t.value);
      if (!f || !c || !key) return;
      c[key] = !!t.checked;
      saveFeature(f);
      applyFeature(f);
      syncCustomControls(panel);
      logCore.info(`chatWindow ${key} ${c[key] ? 'on' : 'off'}`);
      emitBehavior('chatWindow', {
        tone: 'notice',
        text: `快捷入口 ${t.value} 已${c[key] ? '开启' : '关闭'}`,
      });
      return;
    }
    if (t.id === 'chatTimeFmt') {
      const f = findFeature('chatWindow');
      const c = configs.chatWindow;
      if (!f || !c) return;
      const v = t.value;
      c.showTime = v !== 'none';
      if (v === 'time') c.showDate = false;
      else if (v === 'datetime') c.showDate = true;
      saveFeature(f);
      applyFeature(f);
      syncCustomControls(panel);
      logCore.info(`chatWindow time format ${v}`);
      emitBehavior('chatWindow', {
        tone: 'notice',
        text: `消息时间格式设为 ${v}`,
      });
      return;
    }
    if (t.id === 'pc-dash-lvl') {
      const level = normalizeLogLevel(t.value);
      const f = findFeature('dashcam');
      const c = configs.dashcam;
      if (!f || !c) return;
      c.minLvl = level;
      saveFeature(f);
      applyFeature(f);
      syncCustomControls(panel);
      logCore.info(`system log level ${level}`);
      emitBehavior('dashcam', {
        tone: 'notice',
        text: `系统日志等级设为「${LOG_LEVEL_LABELS[level] || level}」`,
      });
    }
  });
}

/**
 * 升级提示的交互绑定（命令一律转后台，新快照经广播回流再重画，本处不直接改任何读数）。
 * 覆盖：横幅按钮、系统 pane 内联更新卡片（立即刷新/清除新包在卡内二次确认、检查更新、稍后、自动检查开关）；
 * 壳下载按钮沿用 .pc-upd-shell/.pc-upd-remind 类，横幅与卡片共用。
 * @param {Element} panel 面板根元素
 */
function wireUpdate(panel) {
  const pick = (e, sel) => (e.target && e.target.closest ? e.target.closest(sel) : null);
  const focusCancel = () => {
    const btn = panel.querySelector('.pc-sec[data-upd="1"] .pc-upd-cancel');
    if (btn && typeof btn.focus === 'function') btn.focus({ preventScroll: true });
  };
  const focusMain = (selector) => {
    const btn = panel.querySelector(selector);
    if (btn && typeof btn.focus === 'function') btn.focus({ preventScroll: true });
  };

  panel.addEventListener('click', (e) => {
    const el = pick(
      e,
      '.pc-upd-go,.pc-upd-later,.pc-upd-shell,.pc-upd-later-shell,.pc-upd-remind,#pc-upd-check,[data-upd-act]',
    );
    if (!el) return;
    const updAct = el.dataset && el.dataset.updact;
    if (updAct) {
      // 内联更新卡：立即刷新 / 清除新包先切卡内二次确认态，确认后才真正执行
      if (updAct === 'reload-ask') {
        setUpdateSysView(panel, 'reload');
        focusCancel();
        return;
      }
      if (updAct === 'reload-ok') {
        if (!updateCanReload(updateSnapshot())) {
          setUpdateSysView(panel, 'main');
          focusMain('#pc-upd-check');
          return;
        }
        window.location.reload();
        return;
      }
      if (updAct === 'clear-ask') {
        setUpdateSysView(panel, 'clear');
        focusCancel();
        return;
      }
      if (updAct === 'clear-ok') {
        const snap = updateSnapshot() || {};
        if (!snap.pendingId) {
          setUpdateSysView(panel, 'main');
          focusMain('#pc-upd-check');
          return;
        }
        updateCmd('clear').finally(() => setUpdateSysView(panel, 'main'));
        return;
      }
      if (updAct === 'cancel') {
        const body = panel.querySelector('[data-upd-body]');
        const prev = body && body.dataset ? body.dataset.updView : 'main';
        setUpdateSysView(panel, 'main');
        focusMain(
          prev === 'clear'
            ? '#pc-upd-clear'
            : prev === 'reload'
              ? '#pc-upd-reload'
              : '#pc-upd-check',
        );
        return;
      }
    }
    if (el.id === 'pc-upd-check') {
      updateCmd('refresh');
      return;
    }
    // 立即刷新：运行期永不热替换远程体（会打断在途行军与 reactor 态），刷新是唯一生效途径
    if (el.classList.contains('pc-upd-go')) {
      window.location.reload();
      return;
    }
    // 稍后 = 本会话不再弹远程体横幅（不清包）；记的是发布身份，故下轮检到同号码的新正文仍会再提
    if (el.classList.contains('pc-upd-later')) {
      const s = updateSnapshot() || {};
      updateCmd('dismiss', { ver: String(s.pendingId || '') });
      return;
    }
    // 壳提醒的下载：直接开新标签页到 OSS 上的 zip（包由用户手动解压替换，壳无自更新能力）
    if (el.classList.contains('pc-upd-shell')) {
      const s = updateSnapshot() || {};
      const url = assertUrl(String(s.shellFile || ''));
      if (url) window.open(url, '_blank', 'noopener');
      return;
    }
    // 壳提醒的「稍后」：按发布身份记账（快照通道=版本号@摘要前8位，同号换包会再提醒），独立于远程体的 dismissedId
    if (el.classList.contains('pc-upd-later-shell')) {
      const s = updateSnapshot() || {};
      updateCmd('dismiss-shell', {
        ver: identityOf(String(s.shellLatest || ''), String(s.shellLatestId || '')),
      });
      return;
    }
    // 1.0.0 壳的内置提醒：下载地址随正文常量化（旧壳 SW 拼不出地址），点了才开；不设「稍后」
    if (el.classList.contains('pc-upd-remind')) {
      const url = String(el.dataset.url || '');
      if (url) window.open(url, '_blank', 'noopener');
    }
  });

  // 自动检查开关：只改偏好并落盘，定时闹钟由后台同步（关掉即不再自动出网）
  panel.addEventListener('change', (e) => {
    const el = pick(e, '.pc-upd-auto');
    if (el) updateCmd('auto', { value: !!el.checked });
  });
}

/**
 * 触发一次文件保存（「导出设置」用）：Android 宿主优先走原生桥，桌面回退 blob + `<a download>`。
 * 为什么需要原生桥：Android WebView 不接管 blob 下载，`<a download>` 在壳里没有落点；
 *   原生 saveTextFile 会把 JSON 写进系统「下载/PocketCC/」并 toast 实际路径。
 * 为什么不走 chrome.downloads：那要在**壳侧**加权限与消息通道，为一个导出功能改壳文件等于让所有人重新加载扩展；
 * 为什么不走 showSaveFilePicker：系统保存框会让玩家改名甚至改了后缀，且写入依赖对话框结束后的
 *   JS 存活（短命上下文里 dialog 一关就只剩 0 字节文件）；而「文件名可预期、按名称排序就是按时间排序」
 *   正是这个功能要给的保证，宁可直落下载文件夹。
 * @param {string} name 文件名
 * @param {string} text 文件内容
 * @returns {boolean} 是否已成功触发保存（原生桥存在但落盘失败时返回 false）
 */
function saveTextFile(name, text) {
  /** @type {{saveTextFile?:function(string,string):boolean}|undefined} Android 宿主注入的原生桥 */
  const native = window.__pccNative;
  if (native) {
    if (typeof native.saveTextFile !== 'function') {
      // 旧版 Android 壳：有原生桥但没有落盘方法，blob 下载在 WebView 里同样不可用
      logCore.warn('native bridge lacks saveTextFile; update the Android APK');
      return false;
    }
    try {
      if (native.saveTextFile(name, text)) return true;
      logCore.warn('native saveTextFile declined: %s', name);
    } catch (e) {
      logCore.warn('native saveTextFile failed: %s', e instanceof Error ? e.message : String(e));
    }
    // 原生桥在但写入失败：不要再用 Android WebView 不支持的 blob 下载假装成功
    return false;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 立刻 revoke 会让部分浏览器来不及取走文件，留一拍再回收
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}

/**
 * 普通设置从卡内确认后导入，桌面扩展通过隔离桥导出角色的活动通知配置。
 * 活动通知配置在扩展自有设置页确认后生效。
 * 元素一律现查不缓存：面板整块重建（mountUI 重挂）后旧引用会指向孤儿节点，现查最多得到 null 而不报错。
 * @param {Element} panel 面板根元素
 */
function wireSettings(panel) {
  /** @type {boolean} 导入落盘进行中：防确认态双击重复写盘 */
  let applying = false;
  /** @type {{fileName:string, exportedAt:string, items:number, crossUid:string|number, curUid:string|number, parsed:object}|null} 待确认导入 */
  let pendingImport = null;

  /** 卡内导入确认区元素（现查） */
  const confirmBox = () => panel.querySelector('[data-cfg-confirm]');

  /** 收起导入确认区并清空暂存 */
  const hideConfirm = () => {
    pendingImport = null;
    const box = confirmBox();
    if (box) {
      box.hidden = true;
      box.innerHTML = '';
    }
  };

  /** 在卡内展开导入确认区，并把焦点放到取消按钮（避免回车误触覆盖） */
  const showConfirm = (pending) => {
    pendingImport = pending;
    const box = confirmBox();
    if (!box) return;
    box.innerHTML = renderImportConfirm(pending);
    box.hidden = false;
    const cancel = box.querySelector('[data-cfg-act="cancel-import"]');
    if (cancel && typeof cancel.focus === 'function') cancel.focus({ preventScroll: true });
  };

  /**
   * 写状态行（bad=true 转红，ok=true 转绿）；元素不在（弹窗处于确认态）就当无事发生
   * @param {string} text 文案
   * @param {boolean} [bad] 是否失败态
   * @param {boolean} [ok] 是否成功态
   */
  const setStatus = (text, bad, ok) => {
    const el = panel.querySelector('[data-cfg-status]');
    if (!el) return;
    el.textContent = text;
    if (bad) {
      el.setAttribute('data-cfg-err', '1');
      el.removeAttribute('data-cfg-ok');
    } else {
      el.removeAttribute('data-cfg-err');
      if (ok) el.setAttribute('data-cfg-ok', '1');
      else el.removeAttribute('data-cfg-ok');
    }
  };

  /**
   * 异常统一落到状态行 + 一行 warn（界面只说一句人话，堆栈留给日志）
   * @param {string} head 动作口径（导出失败/导入失败）
   * @param {string} what 日志定位用英文名
   * @param {*} err 异常
   */
  const report = (head, what, err) => {
    const msg = (err && err.message) || String(err);
    setStatus(`${head}：${msg}`, true);
    logCore.warn('%s failed: %s', what, msg);
  };

  const activitySettingsLabel = ({ mailEnabled, mailRecipients, wechatSettings }) => {
    const labels = [];
    if (mailEnabled !== undefined && mailRecipients !== undefined) labels.push('QQ 邮件设置');
    else if (mailEnabled !== undefined) labels.push('QQ 邮件开关');
    else if (mailRecipients !== undefined) labels.push('邮件收件名单');
    if (wechatSettings !== undefined) labels.push('公众号配置');
    return labels.join('和');
  };

  /** 导出：取不到 UID 就先拦下（命名空间未设时读盘会 reject，那串英文异常不该上界面） */
  const doExport = async () => {
    const uid = getUid();
    if (uid == null) {
      setStatus('还没取到账号 ID（游戏未登录？），暂无设置可导出', true);
      return;
    }
    setStatus('正在整理设置…');
    const settings = await storage.getAllConfig();
    if (getUid() !== uid) throw new Error('账号已切换，请重新导出。');
    const now = new Date();
    const name = exportFileName(uid, now);
    const n = Object.keys(settings).length;
    const env = buildEnvelope({
      uid,
      settings,
      remoteVer: revision(),
      channel: CHANNEL_NAME,
      now,
    });
    let note = '';
    if (!window.__pccNative) {
      const result = await requestMailBackup(MAIL_SETTINGS_EXPORT_OP, { uid, envelope: env });
      if (result?.status === 'exported') {
        const exported = result.settingsCount ?? n;
        const mail =
          result.recipientCount === undefined ? '' : `及 ${result.recipientCount} 个收件地址`;
        const wechat = result.hasWechatSettings ? '，包含公众号配置' : '';
        setStatus(`已导出 ${exported} 项设置${mail}${wechat}：${result.fileName}`, false, true);
        logCore.info('settings exported: %s (items=%d)', result.fileName, exported);
        return;
      }
      if (result?.status !== 'unsupported')
        throw new Error('无法读取当前角色的活动通知配置，请重新导出。');
      note = '（当前扩展不支持备份活动通知配置）';
    }
    if (!saveTextFile(name, JSON.stringify(env, null, 2))) {
      setStatus('导出失败：无法写入下载目录，详见控制台日志', true);
      logCore.warn('settings export failed: %s', name);
      return;
    }
    setStatus(`已导出 ${n} 项设置${note}：${name}`, false, true);
    logCore.info('settings exported: %s (items=%d)', name, n);
  };

  /**
   * 落盘导入并全量重推（确认后执行）：完成后回显结果
   * @param {{parsed:object,fileName:string,curUid:string,items:number}} pending 已确认的导入信息
   */
  const applyImport = async ({ parsed, fileName, curUid: cur, items }) => {
    if (getUid() !== cur) throw new Error('账号已切换，请重新导入。');
    const res = items ? await storage.mergeConfig(parsed.settings) : { applied: [], rejected: [] };
    if (getUid() !== cur) throw new Error('账号已切换，请回原角色查看导入结果。');
    if (items) await reloadConfigsAndApply('settings imported');
    // 两类没落盘的项合并播报：dropped 是键名形态不合法（含注入键），rejected 是 blob 自身的保留键
    const skipped = res.rejected.length + parsed.dropped.length;
    const skip = skipped ? `，忽略 ${skipped} 项非设置键` : '';
    const summary = items ? `已导入 ${res.applied.length} 项设置，即时生效${skip}` : '已读取备份';
    const activitySettings = activitySettingsLabel(parsed);
    const hasWechat = parsed.wechatSettings !== undefined;
    let failed = false;
    let activityStatus = '';
    if (activitySettings) {
      if (window.__pccNative) {
        failed = true;
        activityStatus = `，当前环境无法导入${activitySettings}`;
      } else {
        try {
          if (getUid() !== cur) throw new Error('账号已切换');
          let operation = hasWechat ? WECHAT_SETTINGS_IMPORT_OP : MAIL_RECIPIENTS_IMPORT_OP;
          if (parsed.mailEnabled !== undefined) operation = NOTIFICATION_SETTINGS_IMPORT_OP;
          const result = await requestMailBackup(operation, {
            uid: cur,
            recipients: parsed.mailRecipients,
            ...(parsed.mailEnabled === undefined ? {} : { mailEnabled: parsed.mailEnabled }),
            ...(hasWechat ? { wechatSettings: parsed.wechatSettings } : {}),
          });
          if (result?.status === 'opened') {
            const page = hasWechat ? '活动提醒配置页' : 'QQ 邮箱配置页';
            activityStatus = `，请在打开的${page}确认${activitySettings}`;
          } else {
            failed = true;
            activityStatus =
              result?.status === 'unsupported'
                ? `，请更新扩展后重新导入${activitySettings}`
                : `，未打开${activitySettings}确认页，请重新导入`;
          }
        } catch (error) {
          failed = true;
          activityStatus = `，${activitySettings}尚未导入。${error.message}`;
        }
      }
    }
    setStatus(`${summary}${activityStatus}`, failed, !failed);
    logCore.info(
      'settings imported from %s: items=%d dropped=%d rejected=%d',
      fileName,
      res.applied.length,
      parsed.dropped.length,
      res.rejected.length,
    );
  };

  /**
   * 导入校验：统一在设置备份卡内展开确认区（带覆盖范围与跨账号提醒，不落盘）。
   * 统一走这条路径，不再退回原生 confirm。
   * @param {File} file 选中的备份件
   * @returns {Promise<void>}
   */
  const doImport = async (file) => {
    const parsed = parseSettings(await file.text());
    if (!parsed.ok) {
      hideConfirm();
      setStatus(parsed.error, true);
      logCore.warn('settings import rejected: %s (%s)', parsed.error, file.name);
      return;
    }
    const { [ACTIVITY_MAIL_FEATURE_KEY]: mailConfig, ...settings } = parsed.settings;
    if (typeof mailConfig?.enabled === 'boolean') parsed.mailEnabled = mailConfig.enabled;
    parsed.settings = settings;
    const items = Object.keys(settings).length;
    const cur = getUid();
    if (cur == null) {
      hideConfirm();
      setStatus('还没取到账号 ID，请登录后再导入。', true);
      return;
    }
    const backupUid = parsed.meta.uid;
    const crossUid = backupUid && String(backupUid) !== String(cur) ? backupUid : '';
    const activitySettings = activitySettingsLabel(parsed);
    const hasWechat = parsed.wechatSettings !== undefined;
    showConfirm({
      fileName: file.name,
      exportedAt: parsed.meta.exportedAt || '',
      items,
      crossUid,
      curUid: cur,
      activitySettings: !window.__pccNative ? activitySettings : '',
      parsed,
    });
    let hint = '';
    if (activitySettings) {
      const page = hasWechat ? '活动提醒配置页' : 'QQ 邮箱配置页';
      hint = window.__pccNative
        ? '，当前环境仅支持导入普通设置'
        : `，${activitySettings}需在${page}确认`;
    }
    setStatus(`已读取 ${items} 项设置，等待确认${hint}`);
  };

  /** 打开备份文件选择器（卡内导入入口；文件输入在卡内） */
  const pickFile = () => {
    const file = panel.querySelector('.pc-cfg-file');
    if (!file) return;
    file.value = ''; // 清掉上一次的选择：否则连选同一个文件不再触发 change
    file.click();
  };

  panel.addEventListener('click', (e) => {
    const el =
      e.target && e.target.closest
        ? e.target.closest('#pc-cfg-export,#pc-cfg-import,[data-cfg-act]')
        : null;
    if (!el) return;
    if (el.id === 'pc-cfg-export') {
      doExport().catch((err) => report('导出失败', 'settings export', err));
      return;
    }
    if (el.id === 'pc-cfg-import') {
      pickFile();
      return;
    }
    const act = el.dataset && el.dataset.cfgAct;
    if (act === 'cancel-import') {
      if (!pendingImport) return;
      hideConfirm();
      setStatus('已取消，未改动任何设置');
      return;
    }
    if (act === 'import-ok') {
      if (!pendingImport || !pendingImport.parsed || applying) return;
      const pending = pendingImport;
      applying = true;
      applyImport(pending)
        .catch((err) => report('导入失败', 'settings import', err))
        .finally(() => {
          hideConfirm();
          applying = false;
        });
    }
  });

  // 文件选择器的 change 会冒泡到面板根，与字段控件的委托互不干扰（本件无 data-id/data-fkey）
  panel.addEventListener('change', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('.pc-cfg-file') : null;
    if (!el) return;
    const file = el.files && el.files[0];
    if (!file) return;
    setStatus('正在读取备份…');
    doImport(file).catch((err) => report('导入失败', 'settings import', err));
  });
}

/**
 * 绑定卡片 body 内的有状态字段控件：UID 复合行状态机 + 各类清单装配（拖拽/勾选/行状态机有闭包态）。
 * 与 wirePanel 分开导出，正是为了让「卡重建后重新装配」成为可能（调用方见 rerenderFeatureCard 的 rewire 参数）。
 * 对同一批元素重复调用是有害的（双监听 = 一次改动存两遍、应用两遍），所以只对 innerHTML 新替换出来的元素调用。
 * T5 终态：无状态控件（checkbox/number/select/string/button/text/note）与子控件（uid/tripick/ctrlrow/rallygrid）
 *   全由 dispatcher 两路委托（容器 closest('[data-fkey]') / 内联 findFieldOwner），本函数只余有状态清单装配，
 *   经注册表 assembleTypeModules 逐 module 调 assemble（widgets.js 退役，旧 checkbox/number/select 逐元素 handler 全删）。
 * @param {Element} root 绑定范围：整面板（首次装配）或刚重建的某个 .pc-sec-body
 */
export function wireControls(root) {
  // 有状态清单（uidlist/sortlist/itemlist）+ 标量 UID 行：注册表驱动装配（assemble 钩子 = mount*/bindUidScalar）。
  //   commit 收口 ctx.commit（save+apply+log），assembleCtx 从容器 data-fkey/data-ukey 解析 owning descriptor。
  assembleTypeModules(root, assembleCtx);
}

/**
 * 容器型字段的面板级事件委托（ranges/multiopts/minerules/farmrules/huntlist/…）与战斗模式总开关的绑定。
 * 这些挂在面板根上，卡体重建不影响委托生效，故无需随卡重新装配。
 * @param {Element} panel 面板根元素
 */
function wireContainerFields(panel) {
  // 容器型字段的公共解析（boxTarget / idxOf）已随 T1~T3 迁移退役：各类型 module 自持 listOf / rowIdx / resolveRow
  // （镜像同一 data-id/data-fkey + data-idx schema），dispatcher 统一走 closest('[data-fkey]') 反查，不再需要旧解析器对。

  // ── 字段类型 module 分发（架构审查候选 1，T5 终态：全 22 类型收编） ──
  // 两路解析（决策记录 §3.4）：容器 closest('[data-fkey]')（box 型 + rallygrid/ctrlrow-table 自带容器）；
  //   内联 e.target[data-id]+(data-key??data-bkey) → findFieldOwner 反查 owning 顶层 fd（T5：子控件路由到 owning module）。
  // makeCtx 已移模块级（baseCtx + refresh + syncChecks），与装配级 assembleCtx 共用 ctx.js 的 commit 管道。
  /**
   * 按 fd.type 把事件分发给类型 module：容器 closest('[data-fkey]') → 反查 descriptor → 查 module → 匹配 events 声明。
   * @param {Event} e 面板级事件
   * @param {string} on 事件名（input/change/click）
   * @returns {boolean} 是否命中并执行了 module handler
   */
  const dispatchToModule = (e, on) => {
    if (!hasTypeModules()) return false; // 空表短路：零 DOM 开销
    const el = e.target;
    if (!el || !el.closest) return false;
    // 容器路径（box 型）：closest('[data-fkey]') → 反查 descriptor → 查 module → 匹配 events 声明
    const box = el.closest('[data-fkey]');
    if (box) {
      const f = findFeature(box.dataset.id);
      if (!f) return false;
      const fd = findFieldDescriptor(f, box.dataset.fkey);
      if (!fd) return false;
      const mod = getTypeModule(fd.type);
      if (!mod || !Array.isArray(mod.events)) return false;
      const c = configs[f.id];
      if (!c) return false;
      const handler = mod.events.find((ev) => ev.on === on && el.closest(ev.sel));
      if (!handler) return false;
      handler.run(e, makeCtx(f, fd, c, box, el));
      return true;
    }
    // 内联路径（inline 型，T4/T5）：e.target[data-id] + (data-key ?? data-bkey) → findFieldOwner 反查 owning 顶层 fd。
    //   T5：子控件（tripick.parts / ctrlrow.cells / uid.enableKey，data-key ≠ 顶层 fd.key、无 data-fkey 容器）
    //   经 findFieldOwner 路由到 owning module（ctx.fd = 顶层），handler 自经 findFieldDescriptor 下探子描述符。
    //   rallygrid / ctrlrow-table 自带 data-fkey 容器 → 上方容器路径已接，不落到这里。
    const id = el.dataset && el.dataset.id;
    if (!id) return false;
    const f = findFeature(id);
    if (!f) return false;
    const key = el.dataset.key != null ? el.dataset.key : el.dataset.bkey;
    if (key == null) return false;
    const owner = findFieldOwner(f, key);
    if (!owner) return false;
    const mod = getTypeModule(owner.type || 'number'); // 顶层无 type → number 兜底（决策记录 §3.2）
    if (!mod || !Array.isArray(mod.events)) return false;
    const c = configs[f.id];
    if (!c) return false;
    const handler = mod.events.find((ev) => ev.on === on && el.closest(ev.sel));
    if (!handler) return false;
    handler.run(e, makeCtx(f, owner, c, null, el)); // 内联无容器 box：refresh 缺省 no-op
    return true;
  };
  panel.addEventListener('input', (e) => dispatchToModule(e, 'input'));
  panel.addEventListener('change', (e) => dispatchToModule(e, 'change'));
  panel.addEventListener('click', (e) => dispatchToModule(e, 'click'));
  // 类型 module 的面板级生命周期装配（mount 钩子，如 farmrules 浮层）：一次性，与逐事件 dispatcher 分离。
  mountTypeModules(panel, logCore);

  // ranges 已迁 field-types/ranges.js（T1）：input/change/click 三路委托由上方 dispatchToModule 按 fd.type 分发。

  // multiopts 已迁 field-types/multiopts.js（T3）：勾选 change（满额回弹只 refresh 不提交）+ 全选/清空 click
  // 由上方 dispatchToModule 按 fd.type 分发；options 运行时枚举、maxSelect 上限退化取前 N 均随 module 自持。

  // minerules 已迁 field-types/minerules.js（T3）：矿种/等级/星级 change（不重刷）+ 增删 click 由 dispatchToModule
  // 按 fd.type 分发；加行关总开关改走 ctx.box.closest('.pc-sec') + ctx.syncChecks（不取 panel 根，同 farmrules）。

  // farmrules 已迁 field-types/farmrules.js（T2）：family/kind/preset change + 增删 click 三路数据事件由上方
  // dispatchToModule 按 fd.type 分发；浮层面板级生命周期（探测/类名/定位/scroll 捕获/点外收起）由 module.mount 自持，
  // 经 mountTypeModules(panel, logCore) 装配。加行关总开关改走 ctx.box.closest('.pc-sec') + ctx.syncChecks（不取 panel 根）。

  // timeranges 已迁 field-types/timeranges.js（T3）：input 只 mutate（防未 blur 编辑被整块重绘吞掉）+ change 提交
  // + 增删 click 由 dispatchToModule 按 fd.type 分发；time 控件靠专属类 .pc-tinp 命中（通用处理器自动跳过）。

  // huntlist 已迁 field-types/huntlist.js（T2）：catalog 对齐/key 反查/三路 change 由 module 自持，
  //   dispatch 按 fd.type 分发，旧 .pc-hl:not(.pc-ct) 类名撞车 hack 随之退役（ctrlrow 走旧路径不受影响）。

  // presetpool 已迁 field-types/presetpool.js（T3）：改选 change（跨行去重撞值回弹只 refresh 不提交）+ 增删 click
  // 由 dispatchToModule 按 fd.type 分发；改选/增删整块重刷以重算其它行可选项均随 module 自持。

  // rallygrid 自学习行×删除已迁 field-types/rallygrid.js（T5）：click .pc-rgdel 经容器路径分发，
  //   onDeleteRow 回调 + blur 闸门随 module 自持（旧面板级 .pc-rgdel 委托整段退役）。

  // 战斗模式总开关：翻态即广播 mode.change（reactor 重算门控、图标换态）。不持久化，默认日常。
  const combatCb = panel.querySelector('#pc-combat');
  if (combatCb) {
    combatCb.checked = isCombat();
    combatCb.addEventListener('change', () => {
      setCombatMode(combatCb.checked);
    });
  }

  // 条件字段显隐（fd.showIf）：任何字段改动都可能翻动别的字段（如「目标模式」从随机切到指定要收起联盟/离线阈值）。
  // 挂面板级 change 委托兜住全部控件类型：change 会冒泡，且各控件自己的监听在 target 阶段已跑完
  // saveFeature/applyFeature，到这里 configs 必定是新值；只切 hidden 不重建，所以重复触发代价可忽。
  panel.addEventListener('change', () => refreshFieldVisibility(panel));
}
