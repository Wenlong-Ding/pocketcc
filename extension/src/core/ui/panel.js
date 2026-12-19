// 面板骨架：菜单树 → 左侧两级树（类别展开出功能项）+ 右侧当前功能项设置 pane，以及只读文本刷新 / 全量控件回写 / 条件字段显隐 / 菜单树查询。
// 从 core/ui.js 迁出。字段 HTML 委托给 fields，动态控件装配委托给 field-types 各 module（assemble/sync 钩子，widgets.js T5 退役）。
import { configs, findFeature } from '../registry.js';
import { MENU } from '../menu.js';
import { list as hotkeyList } from '../hotkeys.js';
import { gameData } from '../game-api.js';
import {
  identityOf,
  isIntegrityReason,
  revision,
  shellRemindView,
  shellUpdateView,
  shouldPromptUpdate,
} from '../update.js';
import { CHANNEL_NAME } from '../constants.js';
import { SHELL_REMIND } from '../shell-remind.js';
import { hostKind } from '../host.js';
import { runSource, updateSnapshot } from '../update-client.js';
import { escAttr, findFieldDescriptor } from './dom.js';
import { PANEL_LOGO_DATA_URI } from './logo.js';
import { cardHead, buildFieldsHTML, refreshFieldBox } from './fields.js';
import { getTypeModule, assembleTypeModules, syncTypeModules } from './field-types/index.js';
import { assembleCtx } from './field-types/ctx.js';
import { availabilityOf } from './availability.js';

/**
 * 左树一级类别的活动闸门注册表：menu.js 类别节点的 `gate` 名 -> 判据（返回假则该类别及其二级项不可点）。
 * 判据与各 feat 的活动闸严格同源（cq26 家族一律走 gameData.cq26IsOpen()），面板只镜像引擎事实、
 * 不自造中间态：符号漂移 / 子包未载导致投影不可得时 cq26IsOpen() 本身就是 false，与 feat 侧
 * 「活动闸未开 → 一个包都不发」同一口径，不会出现在类别可点而引擎什么都不干的分裂态。
 * @type {Object<string,()=>boolean>}
 */
const TAB_GATES = {
  cq26Open: () => gameData.cq26IsOpen(),
};

/**
 * 静态菜单索引（MENU 是常量，模块加载时建一次）：
 *   MENU_INDEX：id → 菜单节点，findMenuNode 查表 O(1)，免去每次递归遍历；
 *   NODE_FEATURE_IDS：类别/组 id → 其下全部 feature id 数组，countEnabled 直接查 configs 不再递归收集分配。
 */
const MENU_INDEX = new Map();
const NODE_FEATURE_IDS = new Map();
(function buildMenuIndex() {
  const walk = (node) => {
    if (!MENU_INDEX.has(node.id)) MENU_INDEX.set(node.id, node);
    if (node.kind === 'feature') return [node.id];
    const ids = [];
    for (const ch of node.children || []) ids.push(...walk(ch));
    NODE_FEATURE_IDS.set(node.id, ids);
    return ids;
  };
  for (const c of MENU) walk(c);
})();

/**
 * 世界态展示中文名（Kind 场景档 / Place 地图）：仅供面板头部状态胶囊展示，口径对齐
 * core/world/state.js 枚举注释与逆向报告 §2.2 定谳表。展示文案归 UI 层（world/state 只输出事实维度）。
 * 未知枚举回退原值（宁可显英文符号也不要空白，便于版本漂移肉眼可察）。
 */
const KIND_ZH = {
  homeland: '本服常态',
  pab: '异能秘境',
  wushuang: '无双峡谷',
  kvk_c4: '天梯·四国',
  kvk_c8: '天梯·八国',
  kvk_c8s2: '天梯·八国S2',
  csb: '跨服天梯',
  cnc: '征服者·异能',
  cnc25: '征服者2025',
  adp_war: '联盟对决',
  unknown: '未知场景',
};
const PLACE_ZH = {
  base: '自己城内',
  base_other: '别人城内',
  world: '大地图',
  world_old: '旧大地图',
  battle: '战斗演出',
  sphere: '征服者球体',
  transition: '转场',
  boot: '登录中',
  other: '其它场景',
  off: '未就绪',
};

/**
 * 由世界态快照算头部状态胶囊的展示数据（纯函数，不碰 DOM、不采新态）。
 * @param {{kind:string, place:string, reason?:string, raw?:{scene?:string}}} st worldState.current() 快照
 * @returns {{inner:string, warn:boolean, title:string}} inner=胶囊内 HTML（Kind·Place），warn=落 unknown/off 时置真报警，title=悬停原始口径
 */
export function buildWorldStatus(st) {
  const kind = KIND_ZH[st.kind] || st.kind || '—';
  const place = PLACE_ZH[st.place] || st.place || '—';
  const warn = st.kind === 'unknown' || st.place === 'off';
  const inner =
    `<span class="pc-wk">${escAttr(kind)}</span>` +
    '<span class="pc-wdot">·</span>' +
    `<span class="pc-wp">${escAttr(place)}</span>`;
  const scene = (st.raw && st.raw.scene) || '-';
  const title = `Kind=${st.kind || '-'} Place=${st.place || '-'} scene=${scene} reason=${st.reason || '-'}`;
  return { inner, warn, title };
}

/**
 * 由钻石总量快照算头部钻石胶囊的展示数据（纯函数，不碰 DOM）。
 * total=null（余额读不到）显 —，不拿 0 冒充；title 悬停展示「余额 + 背包道具」拆解。
 * @param {{base:number|null, bag:number, total:number|null}} d gameData.diamondTotal() 快照
 * @returns {{text:string, title:string}}
 */
export function buildDiamondStatus(d) {
  const text = d.total == null ? '钻石：—' : `钻石：${d.total}`;
  const title = d.base == null ? '钻石余额未就绪' : `当前余额 ${d.base} + 背包钻石道具 ${d.bag}`;
  return { text, title };
}

/**
 * 重算条件字段（fd.showIf）的显隐：只切 hidden 属性，不重建 DOM（结构不变 → 控件已绑的事件与草稿态全存活）。
 * 一个分组下的字段全被隐藏时，其 .pc-fsec 小标题一起收起；可折叠子分组的字段包在 .pc-fsec-body 里，
 * 不是标题的弟弟元素，故保守当「有内容」不收标题。
 * showIf 抛错按**可见**处理：宁可多显一行，也静默不掉用户能改的字段。
 * @param {Element} root 扫描范围（整个面板）
 */
export function refreshFieldVisibility(root) {
  root.querySelectorAll('[data-dep]').forEach((el) => {
    const f = findFeature(el.dataset.depfid);
    if (!f) return;
    const fd = f.fields.find((x) => x.key === el.dataset.dep);
    if (!fd || !fd.showIf) return;
    let on;
    try {
      on = !!fd.showIf(configs[f.id]);
    } catch (e) {
      on = true;
    }
    if (el.hidden !== !on) el.hidden = !on;
  });
  root.querySelectorAll('.pc-fsec[data-sec]').forEach((head) => {
    let visible = false;
    for (
      let n = head.nextElementSibling;
      n && !n.classList.contains('pc-fsec');
      n = n.nextElementSibling
    ) {
      if (!n.hasAttribute('data-dep') || !n.hidden) {
        visible = true;
        break;
      } // 无条件字段或还有未隐的条件字段
    }
    head.hidden = !visible;
  });
}

/**
 * 组卡片：主闸门 checkbox（pc-gen）+ 展开=子项勾选网格（.pc-grid，桌面两列/窄屏单列）。
 * 子项声明 `inlineStatus: true` 时，把 descriptor 中第一个 type:'text' 字段的 get() 返回值
 *   内联到勾选行（左标签 · 中状态值 · 右 checkbox），不展开 pc-subfields 块。
 * @param {object} node menu.js 组节点
 * @returns {string}
 */
function renderGroupCard(node, open = false) {
  const gc = configs[node.id] || { enabled: false };
  const chk = `<input type="checkbox" class="pc-gen" data-gid="${node.id}" aria-label="启用 ${escAttr(node.label)}（自动化组总开关）" ${gc.enabled ? 'checked' : ''}>`;
  const cells = (node.children || [])
    .map((ch) => {
      const c = configs[ch.id] || { enabled: false };
      const f = findFeature(ch.id);
      const label = ch.label || (f && f.label) || ch.id;
      // inlineStatus: 将第一个 text 字段的值内联到勾选行
      if (ch.inlineStatus && f && f.fields && f.fields.length) {
        const fd = f.fields.find((x) => x.type === 'text');
        let val = '';
        if (fd && typeof fd.get === 'function') {
          try {
            val = String(fd.get(c) || '');
          } catch (_) {
            val = '';
          }
        }
        return (
          `<label class="pc-cell"><span class="pc-clabel">${label}</span>` +
          `<span class="pc-fval" data-fid="${ch.id}" data-fkey="${fd ? fd.key : ''}">${val}</span>` +
          `<input type="checkbox" class="pc-en" data-id="${ch.id}" ${c.enabled ? 'checked' : ''}></label>`
        );
      }
      const cell =
        `<label class="pc-cell"><span class="pc-clabel">${label}</span>` +
        `<input type="checkbox" class="pc-en" data-id="${ch.id}" ${c.enabled ? 'checked' : ''}></label>`;
      // 组内子项一般只出 checkbox；若个别子项声明了 showFields，则紧随其勾选行展开该功能的详细字段（通用备用能力），
      //   number/checkbox 控件由 wirePanel 的全局面板委托统一接好（按 data-id 定位功能），无需在此单独绑定。
      //   含子字段的格子跨两列（.pc-cellwide），避免详细字段被网格切成半宽。
      if (ch.showFields && f && f.fields && f.fields.length) {
        return `<div class="pc-cellwide">${cell}<div class="pc-subfields">${buildFieldsHTML(ch.id, f)}</div></div>`;
      }
      return cell;
    })
    .join('');
  return (
    `<div class="pc-sec${open ? ' open' : ''}" data-gid="${node.id}">` +
    cardHead(node.label, chk, true, '', open) +
    `<div class="pc-sec-body"${open ? '' : ' hidden'}>${cells ? `<div class="pc-grid">${cells}</div>` : '<div class="pc-empty">无子项</div>'}</div></div>`
  );
}

/**
 * 行内「唤出」按钮 HTML：feature 声明了 panelOpen 才出（聊天窗口/全局地图/镜头跳转）。
 * 手机无物理键盘，快捷键唤不出浮层——按钮给触屏一条路（点击调 panelOpen，由 feat 开浮层并收起面板）。
 * @param {object|undefined} f feature descriptor
 * @param {string} fid 功能 id
 * @returns {string}
 */
function panelOpenBtn(f, fid) {
  if (!f || typeof f.panelOpen !== 'function') return '';
  return `<button type="button" class="pc-sec-open" data-fid="${escAttr(fid)}" title="唤出浮层并收起面板（需先启用本功能）">唤出</button>`;
}

/**
 * 功能卡片：启用 checkbox（pc-en，直驱本功能 enabled）；showFields 时可展开详细字段。
 * @param {object} node menu.js 功能节点
 * @returns {string}
 */
function renderFeatureCard(node, open = false) {
  const fid = node.id;
  const c = configs[fid] || { enabled: false };
  const f = findFeature(fid);
  const expandable = !!node.showFields && !!f;
  const label = node.label || (f && f.label) || fid;
  const chk = `<input type="checkbox" class="pc-en" data-id="${fid}" aria-label="启用 ${escAttr(label)}" ${c.enabled ? 'checked' : ''}>`;
  const head = cardHead(label, chk, expandable, panelOpenBtn(f, fid), open);
  if (!expandable) return `<div class="pc-sec" data-fid="${fid}">${head}</div>`;
  const fields = buildFieldsHTML(fid, f);
  return (
    `<div class="pc-sec${open ? ' open' : ''}" data-fid="${fid}">${head}` +
    `<div class="pc-sec-body"${open ? '' : ' hidden'}>${fields || '<div class="pc-empty">无可调参数</div>'}</div></div>`
  );
}

/** 战斗模式（全局面板态，不属 feat、不落盘、F8 与图标/门控同源同步）：作为战斗设置类别首项叶子 */
const COMBAT_ITEM = { id: 'combatMode', kind: 'combat', label: '战斗模式' };
/**
 * 桌面端左下角固定工具区：更新 / 备份 / 退出均点击弹出模态确认窗（#pc-sysdlg，退出为危险色）。
 * 仅桌面新版布局使用；手机旧版仍在「03 系统操作」分区里放原有三卡（退出仍走原生确认框）。
 * @type {Array<{btnId:string, label:string, title:string, icon:string, action:string, danger?:boolean}>}
 */
const SIDE_ACTIONS = [
  {
    btnId: 'pc-side-update',
    label: '更新',
    title: '软件更新',
    icon: 'refresh',
    action: 'update',
  },
  {
    btnId: 'pc-side-backup',
    label: '备份',
    title: '设置备份',
    icon: 'backup',
    action: 'backup',
  },
  {
    btnId: 'pc-side-logout',
    label: '退出',
    title: '退出 / 换号',
    icon: 'logout',
    action: 'logout',
    danger: true,
  },
];
/** 左下角三格与弹窗图标（线性 SVG，stroke=currentColor 跟随主题/选中态） */
const SIDE_ACT_ICONS = {
  refresh:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20v-4h-4"/></svg>',
  backup:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v10"/><path d="M8 9l4 4 4-4"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>',
  logout:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v8"/><path d="M7.5 6.3a7 7 0 1 0 9 0"/></svg>',
  upload:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 13V3"/><path d="M8 7l4-4 4 4"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>',
  alert:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.4 3.1 19.6h17.8z"/><path d="M12 10v4.3"/><circle cx="12" cy="16.9" r=".7" fill="currentColor" stroke="none"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m8.2 12.3 2.6 2.6 5-5.2"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/></svg>',
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>',
};

/**
 * 战斗设置首项：战斗模式总开关卡片。
 * 战斗模式是全局面板态（不属 feat、不落盘、F8 与图标/门控同源同步），卡片只出面开关；
 * 语义说明（日常任务暂停、战斗功能保留）收进 title 悬停提示，不单占一行高度。
 * @returns {string}
 */
function renderCombatCard() {
  return (
    `<div class="pc-sec pc-modecard" title="开启后全部日常任务暂停，战斗功能保持运行；图标转红。快捷键 F8。">` +
    cardHead(
      '战斗模式',
      '<input type="checkbox" id="pc-combat" aria-label="战斗模式（F8）">',
      false,
    ) +
    `</div>`
  );
}

/**
 * 只读信息卡「快捷键一览」：渲染 core/hotkeys.js list() 当前全部键位（立体键帽 + 功能名 + 场景胶囊）。
 * 按 list() 的 group 分两段：'global'（展示型全域/浮层开关）与 'game'（注册表分派的游戏内裸键），各带小标题。
 * 非 feature：不可开关、不进存储；默认展开（.open + body 不带 hidden），点标题行仍可折叠（wirePanel 通用折叠）。
 * @param {object} node menu.js hotkeys 节点
 * @returns {string}
 */
function renderHotkeysCard(node) {
  const items = hotkeyList();
  const row = function (h) {
    return (
      `<div class="pc-hkrow"><span class="pc-hkk"><kbd>${escAttr(h.display)}</kbd></span>` +
      `<span class="pc-hkl">${escAttr(h.label)}</span>` +
      (h.where ? `<span class="pc-hkw">${escAttr(h.where)}</span>` : '') +
      `</div>`
    );
  };
  // 分组顺序固定：全局/浮层开关在前，游戏内操作在后；group 缺省归 game
  const groups = [
    ['global', '全局 · 浮层开关'],
    ['game', '游戏内操作'],
  ];
  let body = '';
  groups.forEach(function (g) {
    const rows = items.filter(function (h) {
      return (h.group || 'game') === g[0];
    });
    if (!rows.length) return;
    body += `<div class="pc-hkgrp">${escAttr(g[1])}</div>` + rows.map(row).join('');
  });
  return (
    `<div class="pc-sec open" data-hk="1">` +
    cardHead(node.label || '快捷键一览', '', true, '', true) +
    `<div class="pc-sec-body">${body || '<div class="pc-empty">暂无快捷键</div>'}</div></div>`
  );
}

// ───────────── 升级通道展示（四层提示中的两层：面板横幅 + 系统设置「软件更新」只读卡）─────────────
/** 运行来源中文口径（快照 runningFrom / 壳交接 from 共用） */
const SOURCE_ZH = { cache: '已下载的新版', baseline: '包内基线', none: '未就绪', unknown: '未知' };

/**
 * 检查时刻展示（面板与日志同一口径）：未检过回「从未」，否则绝对时间到分钟。
 * 拿不到 Date 以外的时区数据，故不吹“多久以前”这类会陈旧的文案。
 * @param {number} ts 时刻（毫秒）
 * @returns {string}
 */
export function fmtCheckedAt(ts) {
  const n = Number(ts) || 0;
  if (!n) return '从未';
  const d = new Date(n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 面板横幅要说什么（纯判据，不碰 DOM）：无话可说回 null。
 * 互斥提示的优先级：已停止支持（必须换壳）> 验签未通过（被篡改的唯一信号）> 新版已就绪待刷新
 *   > 壳有新版本（shell.json）> 1.0.0 壳内置提醒。
 * 壳提示排在「待刷新」之后：刷新是马上能生效的动作，先让它走；壳要用户手动下载替换，晚一步不丢。
 * @param {object|null} snap 后台升级快照
 * @param {{note?:string}} [cfg] cfg.note：调用方附加口径（如降级跑基线那句）
 * @returns {{tone:'warn'|'ready', text:string, canReload:boolean, dismissId:string, shell?:{ver:string,file:string,notes:string}, remind?:{ver:string,url:string,notes:string}}|null}
 */
export function updateBannerView(snap, cfg) {
  const extra = (cfg && cfg.note) || '';
  if (!snap) {
    // 快照还没到手（后台未连通）也要能说壳自己知道的那件事：本次已降级跑基线
    return extra
      ? { tone: 'warn', text: extra.replace(/^[；;\s]+/, ''), canReload: false, dismissId: '' }
      : null;
  }
  if (snap.revoked) {
    return {
      tone: 'warn',
      text: '此版本已停止支持，请重新加载扩展' + extra,
      canReload: false,
      dismissId: '',
    };
  }
  if (isIntegrityReason(snap.reason)) {
    return {
      tone: 'warn',
      text: `更新包校验未通过，仍在使用 v${snap.runningVer || '?'}${extra}`,
      canReload: false,
      dismissId: String(snap.pendingId || ''),
    };
  }
  if (
    shouldPromptUpdate({
      state: snap.state,
      pendingId: snap.pendingId,
      dismissedId: snap.dismissedId,
    })
  ) {
    return {
      tone: 'ready',
      text: `新版 v${snap.pendingId} 已下载完成，刷新页面即生效${extra}`,
      canReload: true,
      dismissId: String(snap.pendingId || ''),
    };
  }
  const shellUpd = shellUpdateView({
    shellVer: snap.shellVer,
    shellId: snap.shellId,
    shellLatest: snap.shellLatest,
    shellLatestId: snap.shellLatestId,
    shellFile: snap.shellFile,
    shellNotes: snap.shellNotes,
  });
  // 「稍后」按发布身份记账（独立于远程体的发布身份）：同一份壳不再弹，换包（含快照同号换包）自然会再提
  if (shellUpd && String(snap.shellDismissedId || '') !== shellUpd.ver) {
    return {
      tone: 'warn',
      text: `扩展壳 v${shellUpd.ver} 可更新：下载解压替换原目录后，到扩展页重新加载`,
      canReload: false,
      dismissId: '',
      shell: shellUpd,
    };
  }
  // 1.0.0 壳的内置提醒：它的 SW 不拉 shell.json，壳版事实只能随正文常量化下发；
  // 1.0.1 起壳自带检测（上面的 shellUpd 分支），本分支对达标版本恒为 null。刻意不设「稍后」：升级前横幅常驻。
  // 只对浏览器扩展宿主生效：安卓 App 的壳随 APK 冻结，更新走 APK，弹「解压替换扩展目录」是错误指引。
  const remind =
    hostKind() === 'ext'
      ? shellRemindView({ shellVer: snap.shellVer, target: SHELL_REMIND })
      : null;
  if (remind) {
    return {
      tone: 'warn',
      text: `扩展壳 v${remind.ver} 可更新：下载解压替换原目录后，到扩展页重新加载${extra}`,
      canReload: false,
      dismissId: '',
      remind,
    };
  }
  if (extra)
    return { tone: 'warn', text: extra.replace(/^[；;]\s*/, ''), canReload: false, dismissId: '' };
  return null;
}

/**
 * 渲染面板顶部横幅（无事可说则渲染空串，不留空块）。
 * @param {object|null} snap 后台快照
 * @param {{note?:string}} [cfg] 同 updateBannerView
 * @returns {string}
 */
export function buildUpdateBanner(snap, cfg) {
  const v = updateBannerView(snap, cfg);
  if (!v) return '';
  const acts = [];
  if (v.canReload) acts.push('<button class="pc-btn pc-upd-go" type="button">立即刷新</button>');
  if (v.dismissId) acts.push('<button class="pc-btn pc-upd-later" type="button">稍后</button>');
  if (v.shell) {
    acts.push(
      `<button class="pc-btn pc-upd-shell" type="button">下载 v${escAttr(v.shell.ver)}</button>`,
    );
    acts.push('<button class="pc-btn pc-upd-later-shell" type="button">稍后</button>');
  }
  // 1.0.0 壳的内置提醒：只给下载、不设「稍后」（这批提醒要强硬，升级前横幅常驻）
  if (v.remind) {
    acts.push(
      `<button class="pc-btn pc-upd-remind" type="button"${v.remind.url ? ` data-url="${escAttr(v.remind.url)}"` : ''}>下载 v${escAttr(v.remind.ver)}</button>`,
    );
  }
  return (
    `<div class="pc-upd" data-tone="${v.tone}" role="${v.tone === 'warn' ? 'alert' : 'status'}">` +
    `<div class="pc-upd-msg">${escAttr(v.text)}</div>` +
    (acts.length ? `<div class="pc-upd-acts">${acts.join('')}</div>` : '') +
    '</div>'
  );
}

/**
 * 升级区卡体内容（只读行 + 开关 + 两个手动入口），卡片壳与重绘共用一份。
 * @param {object} s 后台快照
 * @param {{ver:string, from:string, degraded:boolean, shellVer:string}} r 壳交接的运行来源
 * @returns {string}
 */
function updateSysBody(s, r) {
  const row = (label, value, title) =>
    `<div class="pc-urow">${'<span class="pc-ulab">' + escAttr(label) + '</span>'}` +
    `<span class="pc-uv"${title ? ` title="${escAttr(title)}"` : ''}>${escAttr(value)}</span></div>`;
  // 更新说明：notes 是发布者写给用户的整句话，允许换行展开（与只读值行的单行省略区分）；空值不出行
  const noteRow = (label, text) =>
    `<div class="pc-urow"><span class="pc-ulab">${escAttr(label)}</span>` +
    `<span class="pc-unote">${escAttr(text)}</span></div>`;
  const fromZh = SOURCE_ZH[r.from] || r.from || SOURCE_ZH.none;
  // 安卓 App 的壳随 APK 冻结：版本号加标注，报障时「壳 v1.0.1」不再和扩展的同号壳混淆
  const nativeHost = hostKind() === 'android';
  const shellUpd = shellUpdateView({
    shellVer: s.shellVer,
    shellId: s.shellId,
    shellLatest: s.shellLatest,
    shellLatestId: s.shellLatestId,
    shellFile: s.shellFile,
    shellNotes: s.shellNotes,
  });
  // 1.0.0 壳的内置提醒（与 shellUpd 互斥：那是装了 1.0.1 起的新壳才有的清单事实）；
  // 安卓壳的更新走 APK（原生自更新），不弹扩展换壳这条
  const remind = nativeHost
    ? null
    : shellRemindView({ shellVer: s.shellVer, target: SHELL_REMIND });
  // 壳身份与远程体同一套发布身份策略：正式通道就是版本号（一字不变），快照通道挂壳包内容摘要前 8 位；
  // 旧壳没有 dist/shell-id.json 时 identityOf 退化为纯版本号——宁可不标，也不猜。
  const shellIdent = s.shellVer
    ? `v${identityOf(s.shellVer, s.shellId)}${nativeHost ? '（安卓）' : ''}`
    : '—';
  const shellTarget = shellUpd ? shellUpd.ver : remind ? remind.ver : '';
  // 本次页面执行的远程体：版本号 + 正文摘要。壳交接缺 r.ver 时回退正文自身的构建版本，
  // 至少答得出「跑的是哪一版」；来源写「未知」，不把缺交接伪装成未就绪。
  const runVer = r.ver || revision();
  const running = runVer
    ? `v${identityOf(runVer, s.runningSha)}（${r.ver ? fromZh : SOURCE_ZH.unknown}${r.degraded ? '，本次已回退本地版本' : ''}）`
    : SOURCE_ZH.none;
  const ready = s.readyVer ? `v${identityOf(s.readyVer, s.readySha)}` : SOURCE_ZH.none;
  const pending = s.pendingId ? `v${s.pendingId}（刷新即生效）` : '无';
  const fuse = s.fuseTripped ? '（连续失败已暂停，手动检查可恢复）' : '';
  // 正式用户不显示这一行（对他们是常量、是噪音）；非正式通道必须显形，免得把 dev 包当正式版排查问题
  const chan =
    CHANNEL_NAME === 'release'
      ? ''
      : row('发布通道', CHANNEL_NAME, '非正式构建，数据与正式版互不相通');
  // 两边的「壳」语义不同：安卓是 APK 冻结的一份、扩展是可单独替换的一份；写明环境，报障一眼可辨
  const hostRow = row(
    '运行环境',
    nativeHost ? '安卓 App' : '浏览器扩展',
    nativeHost
      ? '壳随 APK 打包冻结，换壳须换 APK（应用内更新）；远程体照常热更'
      : '壳与远程体各自热更：壳走 shell.json / 内置提醒，远程体自动跟随',
  );
  // 身份行可见值只留 8 位特征码（与比对口径同宽），完整摘要收进 title：窄屏被单行省略时悬停仍可核对全串。
  const shellTitle =
    '本机安装的扩展壳；快照通道以 版本号@壳包内容摘要前 8 位 标识（旧壳无 shell-id.json 时只显示版本号）' +
    (s.shellId ? `；完整摘要 ${s.shellId}` : '');
  const runTitle =
    '本次页面正在执行的远程体；快照通道以 版本号@正文 sha256 前 8 位 标识' +
    (s.runningSha ? `；完整摘要 ${s.runningSha}` : '');
  const readyTitle =
    '下次刷新会执行的远程体（缓存与基线取高）' + (s.readySha ? `；完整摘要 ${s.readySha}` : '');
  return (
    row('壳版本', shellIdent + (shellTarget ? ` · 可升 v${shellTarget}` : ''), shellTitle) +
    (shellUpd && shellUpd.notes ? noteRow('壳更新说明', shellUpd.notes) : '') +
    (remind && remind.notes ? noteRow('壳更新说明', remind.notes) : '') +
    row('远程体版本', running, runTitle) +
    (s.pendingId && s.notes ? noteRow('远程体说明', s.notes) : '') +
    row('本地已就绪', ready, readyTitle) +
    row('待生效', pending, '与「远程体版本」不同时，刷新页面即切换') +
    chan +
    hostRow +
    row(
      '最近检查',
      `${fmtCheckedAt(s.checkedAt)}${s.lastErr ? ' · 失败：' + s.lastErr : ''}${fuse}`,
      s.lastErr || '',
    ) +
    `<label class="pc-row"><span>自动检查更新</span><input type="checkbox" class="pc-fchk pc-upd-auto"${
      s.autoCheck === false ? '' : ' checked'
    }></label>` +
    '<div class="pc-upd-btns">' +
    (shellUpd
      ? `<button class="pc-btn pc-upd-shell" type="button">下载新壳 v${escAttr(shellUpd.ver)}</button>`
      : remind
        ? `<button class="pc-btn pc-upd-remind" type="button"${remind.url ? ` data-url="${escAttr(remind.url)}"` : ''}>下载新壳 v${escAttr(remind.ver)}</button>`
        : '') +
    '<button class="pc-btn" id="pc-upd-check" type="button">检查更新</button>' +
    '<button class="pc-btn" id="pc-upd-clear" type="button">清除已下载包</button>' +
    '</div>'
  );
}

/**
 * 渲染「系统」tab 的升级区（只读行 + 手动入口）：常驻可见，不管有没有新版都摆事实。
 * 卡片不做折叠（常驻只读卡，折叠后关键读数就藏起来了），cardHead 的 expandable 传 false。
 * @param {object|null} snap 后台快照
 * @param {{ver:string, from:string, degraded:boolean, shellVer:string}} [src] 壳交接的运行来源
 * @returns {string}
 */
export function buildUpdateSys(snap, src) {
  return (
    '<div class="pc-sec" data-upd="1">' +
    cardHead('软件更新', '', false) +
    `<div class="pc-sec-body" data-upd-body="1">${updateSysBody(snap || {}, src || {})}</div></div>`
  );
}

/**
 * 就地重绘升级区卡体（状态广播到达时调用）：只换 body 内容、不换卡片壳；
 * 桌面端更新弹窗开着且停在主态时一并重绘（确认态不动，避免把用户正在确认的界面顶掉）。
 * @param {Element} panel 面板根元素
 * @returns {boolean} 是否真的重绘了旧版升级区卡体（系统 pane 尚未构建时为 false）
 */
export function rerenderUpdateSys(panel) {
  const body = panel.querySelector('[data-upd-body]');
  if (body) body.innerHTML = updateSysBody(updateSnapshot() || {}, runSource());
  const dlg = panel.querySelector('#pc-sysdlg');
  if (dlg && dlg.open && dlg.dataset.kind === 'update' && dlg.dataset.view === 'main') {
    const out = renderUpdateDialog(updateSnapshot() || {}, runSource(), 'main');
    dlg.dataset.tone = out.tone;
    dlg.innerHTML = out.html;
  }
  return !!body;
}

/**
 * 渲染「系统」tab 的「设置备份」卡：导出 / 导入两个按钮 + 一行状态回显。
 * 本函数只摆骨架：状态文字（导到哪了、导入几项、为什么被拒）由 wire.js 就地写进 [data-cfg-status]。
 * 卡面那句话就是口径声明：备份只装设置（配置 blob），运行数据不带。
 * 与升级区同形：常驻卡不做折叠，syncControls 只回写值不重建 DOM，故导入后的状态行不会被抹掉。
 * @returns {string}
 */
export function buildSettingsSys() {
  return (
    '<div class="pc-sec" data-cfg="1">' +
    cardHead('设置备份', '', false) +
    '<div class="pc-sec-body">' +
    '<div class="pc-cfg-hint">备份当前账号的全部设置（功能开关与参数、菜单组闸门、图标与浮窗位置）；' +
    '运行数据（当日计数、扫描缓存等）不在备份内。文件名：pocketcc-账号-年月日-时分秒.json。</div>' +
    '<div class="pc-upd-btns">' +
    '<button class="pc-btn" id="pc-cfg-export" type="button">导出设置</button>' +
    '<button class="pc-btn" id="pc-cfg-import" type="button">导入设置</button>' +
    '</div>' +
    '<input type="file" class="pc-cfg-file" accept="application/json,.json" aria-label="选择设置备份文件" hidden>' +
    '<div class="pc-cfg-status" data-cfg-status="1" role="status" aria-live="polite"></div>' +
    '</div></div>'
  );
}

/**
 * 弹窗只读信息行（与旧版卡片同观感，用于更新弹窗）
 * @param {string} label 左标签
 * @param {string} value 右值
 * @param {string} [title] 悬停完整口径
 * @returns {string}
 */
function dlgRow(label, value, title) {
  return (
    `<div class="pc-urow"><span class="pc-ulab">${escAttr(label)}</span>` +
    `<span class="pc-uv"${title ? ` title="${escAttr(title)}"` : ''}>${escAttr(value)}</span></div>`
  );
}

/**
 * 弹窗多行说明行（更新说明允许换行展开）
 * @param {string} label 左标签
 * @param {string} text 说明正文
 * @returns {string}
 */
function dlgNoteRow(label, text) {
  return (
    `<div class="pc-urow"><span class="pc-ulab">${escAttr(label)}</span>` +
    `<span class="pc-unote">${escAttr(text)}</span></div>`
  );
}

/**
 * 弹窗提示条（绿=就绪 / 橙=注意 / 红=危险）
 * @param {'ready'|'warn'|'danger'} tone 语气
 * @param {string} icon SVG
 * @param {string} title 主句
 * @param {string} [small] 副句
 * @returns {string}
 */
function dlgBanner(tone, icon, title, small) {
  return (
    `<div class="pc-dlgbanner" data-tone="${tone}">${icon}<div>` +
    `<b>${escAttr(title)}</b>${small ? `<small>${escAttr(small)}</small>` : ''}</div></div>`
  );
}

/**
 * 弹窗通用外壳：标题栏（图标+标题+副标题+关闭×）+ 正文 + 底部动作栏。
 * wire.js 把返回的 html 写入 #pc-sysdlg，并把 tone 写到 dialog 的 data-tone 上。
 * @param {{tone:'info'|'ready'|'warn'|'danger', icon:string, title:string, sub?:string, body:string, foot?:string}} p 内容
 * @returns {{tone:string, html:string}}
 */
function sysDialog({ tone, icon, title, sub = '', body, foot = '' }) {
  return {
    tone,
    html:
      `<div class="pc-dlgbox">` +
      `<div class="pc-dlghead"><span class="pc-dlgico">${icon}</span>` +
      `<h3 class="pc-dlgttl" id="pc-dlg-ttl">${escAttr(title)}</h3>` +
      (sub ? `<span class="pc-dlgsub">${escAttr(sub)}</span>` : '') +
      `<button class="pc-dlgx" type="button" data-dlgact="close" aria-label="关闭">×</button></div>` +
      `<div class="pc-dlgbody">${body}</div>` +
      (foot ? `<div class="pc-dlgfoot">${foot}</div>` : '') +
      `</div>`,
  };
}

/**
 * 更新弹窗内容（纯函数）：view='main' 主态 / 'reload' 刷新二次确认 / 'clear' 清除已下载包二次确认。
 * 文案与判据沿用旧版升级区同一口径（canReload 与 updateBannerView 同源，只是不看「稍后」）。
 * @param {object|null} snap 后台快照
 * @param {{ver?:string, from?:string, degraded?:boolean, shellVer?:string}|null} src 运行来源
 * @param {'main'|'reload'|'clear'} [view] 视图
 * @returns {{tone:string, html:string}}
 */
export function renderUpdateDialog(snap, src, view = 'main') {
  const s = snap || {};
  const r = src || {};
  const fromZh = SOURCE_ZH[r.from] || r.from || SOURCE_ZH.none;
  const runVer = r.ver || revision();
  const curVer = runVer ? `v${identityOf(runVer, s.runningSha)}` : '—';
  const pendingVer = s.pendingId ? `v${s.pendingId}` : '';
  const canReload =
    !!s.pendingId &&
    !s.revoked &&
    !isIntegrityReason(s.reason) &&
    shouldPromptUpdate({ state: s.state, pendingId: s.pendingId, dismissedId: '' });
  if (view === 'reload') {
    return sysDialog({
      tone: 'info',
      icon: SIDE_ACT_ICONS.refresh,
      title: '确认刷新页面？',
      body:
        `<div class="pc-dlgver">` +
        `<div class="pc-dlgver-item"><small>当前运行</small><b>${escAttr(curVer)}</b></div>` +
        `<span class="pc-dlgver-arr" aria-hidden="true">→</span>` +
        `<div class="pc-dlgver-item"><small>刷新后</small><b>${escAttr(pendingVer || '新版')}</b></div>` +
        `</div>` +
        dlgBanner(
          'warn',
          SIDE_ACT_ICONS.alert,
          '页面将重新加载',
          '在途行军、自动任务与当前连接会短暂中断；刷新完成后任务恢复运行。',
        ),
      foot:
        `<span class="pc-dlggap"></span>` +
        `<button type="button" class="pc-dlgbtn" data-dlgact="close">取消</button>` +
        `<button type="button" class="pc-dlgbtn pc-dlgbtn-primary" data-dlgact="reload-ok">确认刷新</button>`,
    });
  }
  if (view === 'clear') {
    return sysDialog({
      tone: 'warn',
      icon: SIDE_ACT_ICONS.alert,
      title: '确认清除已下载包？',
      body: dlgBanner(
        'warn',
        SIDE_ACT_ICONS.alert,
        '将删除本地已下载的新版包',
        '下次检查更新会重新下载；不影响当前正在运行的版本。',
      ),
      foot:
        `<span class="pc-dlggap"></span>` +
        `<button type="button" class="pc-dlgbtn" data-dlgact="close">取消</button>` +
        `<button type="button" class="pc-dlgbtn pc-dlgbtn-primary" data-variant="warn" data-dlgact="clear-ok">确认清除</button>`,
    });
  }
  const nativeHost = hostKind() === 'android';
  const shellUpd = shellUpdateView({
    shellVer: s.shellVer,
    shellId: s.shellId,
    shellLatest: s.shellLatest,
    shellLatestId: s.shellLatestId,
    shellFile: s.shellFile,
    shellNotes: s.shellNotes,
  });
  const remind = nativeHost
    ? null
    : shellRemindView({ shellVer: s.shellVer, target: SHELL_REMIND });
  const shellIdent = s.shellVer
    ? `v${identityOf(s.shellVer, s.shellId)}${nativeHost ? '（安卓）' : ''}`
    : '—';
  const shellTarget = shellUpd ? shellUpd.ver : remind ? remind.ver : '';
  const running = runVer
    ? `v${identityOf(runVer, s.runningSha)}（${r.ver ? fromZh : SOURCE_ZH.unknown}${r.degraded ? '，本次已回退本地版本' : ''}）`
    : SOURCE_ZH.none;
  const ready = s.readyVer ? `v${identityOf(s.readyVer, s.readySha)}` : SOURCE_ZH.none;
  const pending = s.pendingId ? `v${s.pendingId}（刷新即生效）` : '无';
  const fuse = s.fuseTripped ? '（连续失败已暂停，手动检查可恢复）' : '';
  const chan =
    CHANNEL_NAME === 'release'
      ? ''
      : dlgRow('发布通道', CHANNEL_NAME, '非正式构建，数据与正式版互不相通');
  const hostRow = dlgRow(
    '运行环境',
    nativeHost ? '安卓 App' : '浏览器扩展',
    nativeHost
      ? '壳随 APK 打包冻结，换壳须换 APK（应用内更新）；远程体照常热更'
      : '壳与远程体各自热更：壳走 shell.json / 内置提醒，远程体自动跟随',
  );
  const shellTitle =
    '本机安装的扩展壳；快照通道以 版本号@壳包内容摘要前 8 位 标识（旧壳无 shell-id.json 时只显示版本号）' +
    (s.shellId ? `；完整摘要 ${s.shellId}` : '');
  const runTitle =
    '本次页面正在执行的远程体；快照通道以 版本号@正文 sha256 前 8 位 标识' +
    (s.runningSha ? `；完整摘要 ${s.runningSha}` : '');
  const readyTitle =
    '下次刷新会执行的远程体（缓存与基线取高）' + (s.readySha ? `；完整摘要 ${s.readySha}` : '');
  let banner = '';
  if (s.revoked || isIntegrityReason(s.reason)) {
    const v = updateBannerView(s);
    if (v) {
      banner = dlgBanner(v.tone === 'ready' ? 'ready' : 'warn', SIDE_ACT_ICONS.alert, v.text);
    }
  } else if (canReload) {
    banner = dlgBanner(
      'ready',
      SIDE_ACT_ICONS.check,
      `新版 ${pendingVer} 已下载完成`,
      '刷新页面即生效；在途任务会短暂中断。',
    );
  }
  const rows =
    dlgRow('壳版本', shellIdent + (shellTarget ? ` · 可升 v${shellTarget}` : ''), shellTitle) +
    (shellUpd && shellUpd.notes ? dlgNoteRow('壳更新说明', shellUpd.notes) : '') +
    (remind && remind.notes ? dlgNoteRow('壳更新说明', remind.notes) : '') +
    dlgRow('远程体版本', running, runTitle) +
    (s.pendingId && s.notes ? dlgNoteRow('远程体说明', s.notes) : '') +
    dlgRow('本地已就绪', ready, readyTitle) +
    dlgRow('待生效', pending, '与「远程体版本」不同时，刷新页面即切换') +
    chan +
    hostRow +
    dlgRow(
      '最近检查',
      `${fmtCheckedAt(s.checkedAt)}${s.lastErr ? ' · 失败：' + s.lastErr : ''}${fuse}`,
      s.lastErr || '',
    );
  const body =
    banner +
    `<div class="pc-dlgrows">${rows}</div>` +
    `<div class="pc-dlgauto"><label><span>自动检查更新</span>` +
    `<input type="checkbox" class="pc-fchk pc-upd-auto"${s.autoCheck === false ? '' : ' checked'}></label></div>`;
  const shellBtn = shellUpd
    ? `<button type="button" class="pc-dlgbtn pc-upd-shell">下载新壳 v${escAttr(shellUpd.ver)}</button>`
    : remind
      ? `<button type="button" class="pc-dlgbtn pc-upd-remind"${remind.url ? ` data-url="${escAttr(remind.url)}"` : ''}>下载新壳 v${escAttr(remind.ver)}</button>`
      : '';
  const foot =
    `<button type="button" class="pc-dlgbtn pc-dlgbtn-link" data-dlgact="clear-ask">清除已下载包</button>` +
    `<span class="pc-dlggap"></span>` +
    shellBtn +
    (canReload
      ? `<button type="button" class="pc-dlgbtn" data-dlgact="later">稍后</button>` +
        `<button type="button" class="pc-dlgbtn pc-dlgbtn-primary" data-dlgact="reload-ask">立即刷新</button>`
      : `<button type="button" class="pc-dlgbtn" data-dlgact="close">关闭</button>` +
        `<button type="button" class="pc-dlgbtn pc-dlgbtn-primary" data-dlgact="check">检查更新</button>`);
  return sysDialog({
    tone: canReload ? 'ready' : 'info',
    icon: SIDE_ACT_ICONS.refresh,
    title: '软件更新',
    sub: canReload ? `发现新版 ${pendingVer}` : '检查与更新',
    body,
    foot,
  });
}

/**
 * 备份弹窗内容（纯函数）：view='main' 主态（导出 / 导入入口 + 状态行）/ 'importConfirm' 导入覆盖确认态。
 * @param {'main'|'importConfirm'} [view] 视图
 * @param {{fileName?:string, exportedAt?:string, items?:number, crossUid?:string|number, curUid?:string|number}|null} [pending] importConfirm 数据
 * @returns {{tone:string, html:string}}
 */
export function renderBackupDialog(view = 'main', pending = null) {
  if (view === 'importConfirm' && pending) {
    const when = pending.exportedAt ? `备份于 ${String(pending.exportedAt).slice(0, 10)} · ` : '';
    const items = Number(pending.items) || 0;
    const cross = pending.crossUid
      ? dlgBanner(
          'danger',
          SIDE_ACT_ICONS.alert,
          '这份备份来自其他账号',
          `备份账号 ${pending.crossUid} · 当前账号 ${pending.curUid}，请确认不是误选文件。`,
        )
      : '';
    return sysDialog({
      tone: 'warn',
      icon: SIDE_ACT_ICONS.alert,
      title: '确认导入设置？',
      sub: '覆盖前请核对',
      body:
        `<div class="pc-dlgfile"><span class="pc-dlgfile-ico">${SIDE_ACT_ICONS.file}</span><div class="pc-dlgfile-main">` +
        `<div class="pc-dlgfile-name">${escAttr(pending.fileName || '')}</div>` +
        `<div class="pc-dlgfile-meta">${escAttr(when + `共 ${items} 项设置`)}</div></div></div>` +
        dlgBanner(
          'warn',
          SIDE_ACT_ICONS.alert,
          '同名项将覆盖当前账号的对应设置',
          '导入后即时生效；备份中不存在的设置保持不动。',
        ) +
        cross,
      foot:
        `<span class="pc-dlggap"></span>` +
        `<button type="button" class="pc-dlgbtn" data-dlgact="cancel-import">取消</button>` +
        `<button type="button" class="pc-dlgbtn pc-dlgbtn-primary" data-variant="warn" data-dlgact="import-ok">确认导入</button>`,
    });
  }
  return sysDialog({
    tone: 'info',
    icon: SIDE_ACT_ICONS.backup,
    title: '设置备份',
    sub: '仅设置 · 不含运行数据',
    body:
      `<p class="pc-dlghint">备份当前账号的全部设置（功能开关与参数、菜单组闸门、图标与浮窗位置）；当日计数、扫描缓存等运行数据不在备份内。</p>` +
      `<div class="pc-dlgopts">` +
      `<button type="button" class="pc-dlgopt" data-dlgact="export"><span class="pc-dlgopt-ico">${SIDE_ACT_ICONS.backup}</span>` +
      `<span class="pc-dlgopt-main"><span class="pc-dlgopt-t">导出设置</span><span class="pc-dlgopt-d">保存为 pocketcc-账号-年月日-时分秒.json 到下载目录</span></span><span class="pc-dlgopt-chev">${SIDE_ACT_ICONS.chev}</span></button>` +
      `<button type="button" class="pc-dlgopt" data-dlgact="import"><span class="pc-dlgopt-ico">${SIDE_ACT_ICONS.upload}</span>` +
      `<span class="pc-dlgopt-main"><span class="pc-dlgopt-t">导入设置</span><span class="pc-dlgopt-d">选择备份文件恢复设置，覆盖前会再次确认</span></span><span class="pc-dlgopt-chev">${SIDE_ACT_ICONS.chev}</span></button>` +
      `</div>` +
      `<input type="file" class="pc-cfg-file" accept="application/json,.json" aria-label="选择设置备份文件" hidden>` +
      `<div class="pc-cfg-status" data-cfg-status="1" role="status" aria-live="polite"></div>`,
    foot: `<span class="pc-dlggap"></span><button type="button" class="pc-dlgbtn" data-dlgact="close">关闭</button>`,
  });
}

/**
 * 退出 / 换号确认弹窗（纯函数）：桌面端危险色确认窗（手机旧版仍走原生 confirm，不挂此壳）。
 * @returns {{tone:string, html:string}}
 */
export function renderLogoutDialog() {
  return sysDialog({
    tone: 'danger',
    icon: SIDE_ACT_ICONS.logout,
    title: '确认退出 / 换号？',
    body: dlgBanner(
      'danger',
      SIDE_ACT_ICONS.alert,
      '将退出当前账号并返回登录界面',
      '退出后当前账号的所有自动化任务随之停止。',
    ),
    foot:
      `<span class="pc-dlggap"></span>` +
      `<button type="button" class="pc-dlgbtn" data-dlgact="close">取消</button>` +
      `<button type="button" class="pc-dlgbtn pc-dlgbtn-primary" data-variant="danger" data-dlgact="logout-ok">确认退出</button>`,
  });
}

/**
 * 统计一个菜单节点下已启用的功能数（左树类别小计 / 组叶子小计用）
 * @param {object} node menu.js 节点（category 或 group）
 * @returns {{on:number, total:number}} 已启用数与功能总数
 */
function countEnabled(node) {
  const ids = NODE_FEATURE_IDS.get(node.id) || [];
  let on = 0;
  for (const id of ids) if (configs[id] && configs[id].enabled) on++;
  return { on, total: ids.length };
}

/**
 * 一个类别的叶子项清单（左树二级菜单的顺序）：战斗设置首位插入「战斗模式」。
 * 「软件更新 / 设置备份 / 退出」已移到桌面端左下角固定工具区（SIDE_ACTIONS），不再占左树叶子。
 * @param {object} cat menu.js 类别节点
 * @returns {Array<object>} 叶子节点数组（menu 节点或面板自建伪节点）
 */
function categoryLeaves(cat) {
  const out = [];
  if (cat.id === 'battle') out.push(COMBAT_ITEM);
  for (const n of cat.children || []) out.push(n);
  return out;
}

/** 叶子展示标签（menu 覆写 > descriptor.label > id） */
function leafLabel(node) {
  if (node.label) return node.label;
  const f = findFeature(node.id);
  return (f && f.label) || node.id;
}

/** 叶子是否有启用状态灯（group/feature/combat 有，hotkeys 无） */
function leafHasDot(node) {
  return node.kind === 'group' || node.kind === 'feature' || node.kind === 'combat';
}

/**
 * 左树二级菜单按钮：组/功能/快捷键/系统操作统一一行，缩进在所属类别下。
 * @param {object} node 叶子节点
 * @param {string} catId 所属类别 id
 * @param {string} activeItem 当前选中叶子 id
 * @returns {string}
 */
function renderLeafButton(node, catId, activeItem) {
  const on = node.id === activeItem;
  const dot = leafHasDot(node);
  const cnt = node.kind === 'group' ? countEnabled(node) : null;
  return (
    `<button type="button" class="pc-leaf${on ? ' active' : ''}${dot ? '' : ' pc-nodot'}" id="pc-leaf-${node.id}" data-item="${node.id}" data-cat="${catId}" role="treeitem" aria-selected="${on ? 'true' : 'false'}" aria-controls="pc-pane-${node.id}" tabindex="${on ? 0 : -1}">` +
    '<span class="pc-leafdot" aria-hidden="true"></span>' +
    `<span class="pc-leaflabel">${escAttr(leafLabel(node))}</span>` +
    (cnt ? `<span class="pc-leafcount">${cnt.on}/${cnt.total}</span>` : '') +
    '</button>'
  );
}

/**
 * 左树一级菜单（类别）：展开/收起二级菜单；带 gate 的类别由 refreshTreeGates 在挂载/展开时置 disabled。
 * @param {object} cat 类别节点
 * @param {string} activeItem 当前选中叶子 id
 * @param {boolean} expanded 是否默认展开
 * @returns {string}
 */
function renderCategoryTree(cat, activeItem, expanded) {
  const n = countEnabled(cat);
  const leaves = categoryLeaves(cat);
  const hasActive = leaves.some((l) => l.id === activeItem);
  return (
    `<div class="pc-cat${hasActive ? ' has-active' : ''}" data-cat="${cat.id}" role="none">` +
    `<button type="button" class="pc-cathead${hasActive ? ' active' : ''}" id="pc-cat-${cat.id}" data-cat="${cat.id}" role="treeitem" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="pc-catlist-${cat.id}" tabindex="-1">` +
    '<span class="pc-catchev" aria-hidden="true">▶</span>' +
    `<span class="pc-ticon" aria-hidden="true">${cat.icon || ''}</span>` +
    `<span class="pc-catlabel">${escAttr(cat.label)}</span>` +
    `<span class="pc-tcount">${n.on}/${n.total}</span>` +
    '</button>' +
    `<div class="pc-catlist" id="pc-catlist-${cat.id}" role="group"${expanded ? '' : ' hidden'}>${leaves.map((l) => renderLeafButton(l, cat.id, activeItem)).join('')}</div>` +
    '</div>'
  );
}

/**
 * 右侧设置区单个功能项的 pane 内容：
 *   group → 组卡片（主闸门 + 子项勾选网格，默认展开）；feature → 功能卡片（启用开关 + 详细字段，默认展开）；
 *   hotkeys → 快捷键一览；combat → 战斗模式总开关。（更新 / 备份已改为左下角工具区弹窗，不占 pane）
 * @param {object} node 叶子节点
 * @returns {string}
 */
function renderItemBody(node) {
  switch (node.kind) {
    case 'group':
      return renderGroupCard(node, true);
    case 'hotkeys':
      return renderHotkeysCard(node);
    case 'combat':
      return renderCombatCard();
    default:
      return renderFeatureCard(node, true);
  }
}

/**
 * 右侧设置区：每个叶子一个 pane，只显示当前选中那一个（切换不重建 DOM，字段值/草稿态全存活）。
 * @param {object} node 叶子节点
 * @param {string} cat 类别 id
 * @param {boolean} active 是否当前可见
 * @param {string} [labelId] aria-labelledby 指向的触发元素 id（缺省指向左树叶子按钮，左下角工具区自建 pane 传对应格 id）
 * @returns {string}
 */
function renderItemPane(node, cat, active, labelId) {
  return (
    `<div class="pc-pane" id="pc-pane-${node.id}" role="tabpanel" aria-labelledby="${labelId || `pc-leaf-${node.id}`}" tabindex="0" data-pane="${node.id}" data-cat="${cat}"${active ? '' : ' hidden'}>` +
    `${renderItemBody(node) || '<div class="pc-empty">无内容</div>'}</div>`
  );
}

/**
 * 旧版分区标题行（01 基础开关 / 02 功能参数 / 03 系统操作）：仅手机端旧版布局使用
 * @param {number} seq 从 1 开始的序号
 * @param {string} name 分区名
 * @param {string} [side] 右注（如「已启用 3/15」）
 * @returns {string}
 */
function sectionHead(seq, name, side) {
  return (
    `<div class="pc-secthead"><span class="pc-sectnum">${String(seq).padStart(2, '0')}</span>` +
    `<span class="pc-sectname">${escAttr(name)}</span>` +
    (side ? `<span class="pc-sectside">${escAttr(side)}</span>` : '') +
    '</div>'
  );
}

/**
 * 旧版类别 pane（手机端保持旧版样式）：一个类别一个 pane，children 按性质归入编号分区——
 * 组卡片 → 01 基础开关；feature/hotkeys 卡 → 02 功能参数；系统 pane 的升级/备份/登出 → 03 系统操作。
 * @param {object} cat menu.js 类别节点
 * @param {boolean} active 是否当前可见
 * @returns {string}
 */
function renderLegacyCategoryPane(cat, active) {
  const groups = [];
  const feats = [];
  for (const n of cat.children || []) {
    if (n.kind === 'group') groups.push(n);
    else feats.push(n);
  }
  /** @type {Array<{name:string, side?:string, body:string}>} */
  const secs = [];
  if (groups.length) {
    let on = 0;
    let total = 0;
    for (const g of groups) {
      const n = countEnabled(g);
      on += n.on;
      total += n.total;
    }
    secs.push({
      name: '基础开关',
      side: `已启用 ${on}/${total}`,
      body: groups.map((g) => renderGroupCard(g)).join(''),
    });
  }
  const featHtml =
    (cat.id === 'battle' ? renderCombatCard() : '') +
    feats.map((n) => (n.kind === 'hotkeys' ? renderHotkeysCard(n) : renderFeatureCard(n))).join('');
  if (featHtml) secs.push({ name: '功能参数', body: featHtml });
  if (cat.id === 'system') {
    secs.push({
      name: '系统操作',
      body: `${buildUpdateSys(updateSnapshot(), runSource())}${buildSettingsSys()}<button class="pc-btn pc-btn-danger" id="pc-logout">登出 / 换号</button>`,
    });
  }
  const body = secs.map((s, i) => sectionHead(i + 1, s.name, s.side) + s.body).join('');
  return `<div class="pc-pane" id="pc-pane-${cat.id}" role="tabpanel" aria-labelledby="pc-tab-${cat.id}" tabindex="0" data-pane="${cat.id}"${active ? '' : ' hidden'}>${body || '<div class="pc-empty">无内容</div>'}</div>`;
}

/**
 * 旧版面板主体 HTML（手机端）：标题栏 + 横向/左侧类别 TAB + 各类别分区的卡片 pane（与优化前一致）
 * @returns {string}
 */
function buildLegacyPanelHTML() {
  const tabs = MENU.map((c, i) => {
    const n = countEnabled(c);
    return (
      `<button class="pc-tab${i === 0 ? ' active' : ''}" id="pc-tab-${c.id}" data-tab="${c.id}" role="tab" aria-controls="pc-pane-${c.id}" aria-selected="${i === 0 ? 'true' : 'false'}" tabindex="${i === 0 ? 0 : -1}">` +
      `<span class="pc-ticon" aria-hidden="true">${c.icon || ''}</span>` +
      `<span class="pc-tlabel">${c.label}</span>` +
      `<span class="pc-tcount">${n.on}/${n.total}</span>` +
      '</button>'
    );
  }).join('');
  const panes = MENU.map((c, i) => renderLegacyCategoryPane(c, i === 0)).join('');
  return `
      <div class="pc-titlebar">
        <div class="pc-tb-title">口袋控制中心<span class="pc-sub">POCKETCC</span></div>
        <div class="pc-tb-tools">
          <div class="pc-world" id="pc-world"></div>
          <div class="pc-gem" id="pc-gem"></div>
          <button class="pc-tbclose pc-tbtheme" id="pc-theme" type="button" title="切换主题（跟随系统/深色/浅色）" aria-label="切换主题"></button>
          <button class="pc-tbclose" id="pc-winclose" type="button" title="收起面板（Esc）" aria-label="收起面板">×</button>
        </div>
      </div>
      <div id="pc-upd-banner"></div>
      <div class="pc-tabs">
        <div class="pc-tabscroll">
          <div class="pc-tabbar" role="tablist" aria-orientation="vertical" aria-label="功能分类">${tabs}</div>
        </div>
        <div class="pc-tabpanes">${panes}</div>
      </div>`;
}

/**
 * 桌面端左下角固定工具区：更新 / 备份 / 退出点击均弹出模态确认窗（#pc-sysdlg，退出为危险色）。
 * @returns {string}
 */
function renderSideFoot() {
  const btns = SIDE_ACTIONS.map((a) => {
    return (
      `<button type="button" class="pc-sysact${a.danger ? ' pc-sysact-danger' : ''}" id="${a.btnId}"` +
      (a.action ? ` data-sysact="${a.action}" aria-haspopup="dialog"` : '') +
      ` title="${escAttr(a.title)}" aria-label="${escAttr(a.title)}">` +
      `${SIDE_ACT_ICONS[a.icon]}<span class="pc-sysactlabel">${escAttr(a.label)}</span></button>`
    );
  }).join('');
  return `<div class="pc-sidefoot" role="group" aria-label="更新、备份与退出">${btns}</div>`;
}

/**
 * 面板主体 HTML：桌面端为左两级树（含底部工具区）+ 右上功能设置区 + 右下运行日志区；手机端（legacy=true）保持旧版 TAB + 分区卡片布局。
 * @param {boolean} [legacy] 是否手机端旧版布局
 * @returns {string}
 */
export function buildPanelHTML(legacy) {
  if (legacy) return buildLegacyPanelHTML();
  const firstCat = MENU.find((c) => categoryLeaves(c).length) || MENU[0];
  const firstLeaf = firstCat ? categoryLeaves(firstCat)[0] : null;
  const activeItem = firstLeaf ? firstLeaf.id : '';
  const activeCat = firstCat ? firstCat.id : '';
  const tree = MENU.map((c) => renderCategoryTree(c, activeItem, c.id === activeCat)).join('');
  const panes = MENU.map((c) =>
    categoryLeaves(c)
      .map((leaf) => renderItemPane(leaf, c.id, leaf.id === activeItem))
      .join(''),
  ).join('');
  return `
      <div class="pc-titlebar">
        <img class="pc-tb-logo" src="${PANEL_LOGO_DATA_URI}" alt="" draggable="false">
        <div class="pc-tb-title">口袋控制中心<span class="pc-sub">POCKETCC</span></div>
        <div class="pc-tb-tools">
          <div class="pc-world" id="pc-world"></div>
          <div class="pc-gem" id="pc-gem"></div>
          <button class="pc-tbclose pc-tbtheme" id="pc-theme" type="button" title="切换主题（跟随系统/深色/浅色）" aria-label="切换主题"></button>
          <button class="pc-tbclose" id="pc-winclose" type="button" title="收起面板（Esc）" aria-label="收起面板">×</button>
        </div>
      </div>
      <div id="pc-upd-banner"></div>
      <div class="pc-body">
        <aside class="pc-side"><nav class="pc-tree" role="tree" aria-label="功能菜单">${tree}</nav>${renderSideFoot()}</aside>
        <main class="pc-main">
          <div class="pc-panes">${panes}</div>
          <section class="pc-logbox" aria-label="运行日志">
            <div class="pc-loghead">
              <span class="pc-logtitle">运行日志</span>
              <span class="pc-logacts">
                <label class="pc-logauto" title="开启后日志区达到 300 行自动导出 NDJSON 并清空，避免旧日志被覆盖"><input type="checkbox" id="pc-logauto"><span>自动导出</span></label>
                <button type="button" class="pc-logbtn" id="pc-logexport" title="导出日志（NDJSON）">导出</button>
                <button type="button" class="pc-logbtn" id="pc-logclear" title="清空日志">清空</button>
              </span>
            </div>
            <div class="pc-loglist" id="pc-loglist" role="log" aria-live="off" aria-label="任务运行日志"><div class="pc-logempty">暂无运行日志</div></div>
          </section>
        </main>
      </div>
      <dialog class="pc-dlg" id="pc-sysdlg" aria-labelledby="pc-dlg-ttl"></dialog>`;
}

/**
 * 展开/收起某个类别的一级菜单（左树二级菜单显隐）。
 * @param {Element} panel 面板根
 * @param {string} catId 类别 id
 * @param {boolean} open 是否展开
 */
export function setCategoryExpanded(panel, catId, open) {
  const cat = panel.querySelector(`.pc-cat[data-cat="${catId}"]`);
  if (!cat) return;
  const head = cat.querySelector('.pc-cathead');
  const list = cat.querySelector('.pc-catlist');
  if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (list) list.hidden = !open;
}

/**
 * 切换右侧设置区到某个功能项：左树选中态 + 所属类别展开 + 右栏 pane 显隐 + 只读字段刷新。
 * wirePanel 的叶子点击与活动闸门回退（refreshTreeGates）共用本入口。
 * @param {Element} panel 面板根
 * @param {string} itemId 功能项 id（data-item）
 */
export function activateItem(panel, itemId) {
  const leaf = panel.querySelector(`.pc-leaf[data-item="${itemId}"]`);
  if (!leaf || leaf.disabled) return;
  const catId = leaf.dataset.cat || '';
  const prev = panel.querySelector('.pc-leaf.active');
  if (prev && prev !== leaf) {
    prev.classList.remove('active');
    prev.setAttribute('aria-selected', 'false');
    prev.tabIndex = -1;
    const prevCat = prev.closest('.pc-cat');
    if (prevCat && prevCat.dataset.cat !== catId) {
      prevCat.classList.remove('has-active');
      const prevHead = prevCat.querySelector('.pc-cathead');
      if (prevHead) prevHead.classList.remove('active');
    }
  }
  panel.querySelectorAll('.pc-cathead').forEach((h) => {
    h.tabIndex = -1;
  });
  leaf.classList.add('active');
  leaf.setAttribute('aria-selected', 'true');
  leaf.tabIndex = 0;
  const cat = leaf.closest('.pc-cat');
  if (cat) {
    cat.classList.add('has-active');
    const head = cat.querySelector('.pc-cathead');
    if (head) head.classList.add('active');
  }
  if (catId) setCategoryExpanded(panel, catId, true);
  const pane = panel.querySelector(`.pc-pane[data-pane="${itemId}"]`);
  if (pane) {
    const prevPane = panel.querySelector('.pc-pane:not([hidden])');
    if (prevPane && prevPane !== pane) prevPane.hidden = true;
    pane.hidden = false;
    refreshTexts(pane);
  }
}

/**
 * 旧版类别 TAB 切换（手机端）：只换右栏 pane 的可见性，并刷一次该 pane 的只读 text 字段。
 * @param {Element} panel 面板根
 * @param {string} id 类别 id
 */
export function activateTab(panel, id) {
  panel.querySelectorAll('.pc-tab').forEach((t) => {
    const on = t.dataset.tab === id;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
    t.tabIndex = on ? 0 : -1;
  });
  panel.querySelectorAll('.pc-pane').forEach((p) => {
    p.hidden = p.dataset.pane !== id;
  });
  const pane = panel.querySelector(`.pc-pane[data-pane="${id}"]`);
  if (pane) refreshTexts(pane);
}

/**
 * 重算左树一级菜单的 gate 可点态（手机端旧版走 .pc-tab 分支）：活动未开启的类别置 disabled，
 * 当前选中项属于被关类别时回退到第一个仍可选的项。
 * @param {Element} panel 面板根
 */
export function refreshTreeGates(panel) {
  if (panel.classList && panel.classList.contains('pc-legacy')) {
    let activeDisabled = false;
    panel.querySelectorAll('.pc-tab').forEach((tab) => {
      const node = findMenuNode(tab.dataset.tab);
      const fn = node && node.gate ? TAB_GATES[node.gate] : null;
      if (!fn) return;
      let open;
      try {
        open = !!fn();
      } catch (e) {
        open = true;
      }
      tab.disabled = !open;
      const label = tab.querySelector('.pc-tlabel') || tab;
      tab.title = open ? '' : `${label.textContent.trim()}活动未开启`;
      if (!open && tab.classList.contains('active')) activeDisabled = true;
    });
    if (!activeDisabled) return;
    const fallback = panel.querySelector('.pc-tab:not([disabled])');
    if (fallback) activateTab(panel, fallback.dataset.tab);
    return;
  }
  let activeDisabled = false;
  panel.querySelectorAll('.pc-cat').forEach((cat) => {
    const catId = cat.dataset.cat;
    const head = cat.querySelector('.pc-cathead');
    const node = findMenuNode(catId);
    const fn = node && node.gate ? TAB_GATES[node.gate] : null;
    if (!fn) return;
    let open;
    try {
      open = !!fn();
    } catch (e) {
      open = true;
    }
    head.disabled = !open;
    const label = head.querySelector('.pc-catlabel') || head;
    head.title = open ? '' : `${label.textContent.trim()}活动未开启`;
    cat.querySelectorAll('.pc-leaf').forEach((leaf) => {
      leaf.disabled = !open;
    });
    if (!open && cat.classList.contains('has-active')) activeDisabled = true;
  });
  if (!activeDisabled) return;
  const fallback = panel.querySelector('.pc-leaf:not([disabled])');
  if (fallback) activateItem(panel, fallback.dataset.item);
}

/**
 * 重算左树类别计数与二级叶子的启用状态灯/组小计（手机端旧版走 .pc-tab 计数分支）。
 * @param {Element} panel 面板根
 */
export function refreshTreeCounts(panel) {
  if (panel.classList && panel.classList.contains('pc-legacy')) {
    panel.querySelectorAll('.pc-tab').forEach((tab) => {
      const node = findMenuNode(tab.dataset.tab);
      const el = tab.querySelector('.pc-tcount');
      if (!node || !el) return;
      const n = countEnabled(node);
      const next = `${n.on}/${n.total}`;
      if (el.textContent !== next) el.textContent = next;
    });
    return;
  }
  panel.querySelectorAll('.pc-cat').forEach((cat) => {
    const node = findMenuNode(cat.dataset.cat);
    const el = cat.querySelector('.pc-tcount');
    if (!node || !el) return;
    const n = countEnabled(node);
    const next = `${n.on}/${n.total}`;
    if (el.textContent !== next) el.textContent = next;
  });
  const combatCb = panel.querySelector('#pc-combat');
  const combatOn = !!(combatCb && combatCb.checked);
  panel.querySelectorAll('.pc-leaf').forEach((leaf) => {
    const id = leaf.dataset.item;
    if (id === COMBAT_ITEM.id) {
      leaf.classList.toggle('pc-on', combatOn);
      return;
    }
    const node = findMenuNode(id);
    if (!node) return;
    let on = false;
    if (node.kind === 'group') {
      on = !!(configs[id] && configs[id].enabled);
      const cnt = leaf.querySelector('.pc-leafcount');
      if (cnt) {
        const n = countEnabled(node);
        const next = `${n.on}/${n.total}`;
        if (cnt.textContent !== next) cnt.textContent = next;
      }
    } else if (node.kind === 'feature') {
      on = !!(configs[id] && configs[id].enabled);
    }
    leaf.classList.toggle('pc-on', on);
  });
}

/**
 * 重算功能卡片 / 组内子项的可用性：当前跑不起来的 feat 整卡置灰，悬停 title 说明原因。
 * 判据口径见 ui/availability.js（feat 自有 available + world/mode 门控同源镜像）。
 * **纯视觉提示，不禁用任何控件**：活动没开也可以先启用、先把参数配好，活动开启后自动生效
 * （reactor 侧的 world/mode 门控与 feat 自身运行期闸门照常把关，提前启用不会越权发写请求）。
 * 行级定位优先 `.pc-row`（组内子项），否则回退 `.pc-sec`（独立功能卡）。
 * @param {Element} panel 面板根
 */
export function refreshFeatureAvailability(panel) {
  panel.querySelectorAll('.pc-en').forEach((cb) => {
    const a = availabilityOf(findFeature(cb.dataset.id));
    const host = cb.closest('.pc-row') || cb.closest('.pc-cell') || cb.closest('.pc-sec');
    if (!host) return;
    host.classList.toggle('pc-off', a.off);
    host.title = a.off ? `${a.reason}（仍可启用并提前配置，开启后自动生效）` : '';
  });
}

/**
 * 重建某个功能卡片的字段区 DOM（**行集**变了才需要：只刷值不改结构看不见新增行）。
 * 面板原本是「一次性渲染 + 只刷值」模型，而集结目标 / 打野清单的行集现在来自运行时反查游戏表 + 推送自学习：
 *   不重建 DOM 就少一行，用户视角即「日志说加了、面板里没看到」。
 * 重走首次渲染同一入口（buildFieldsHTML），控件值全从 configs 取回，不会丢已存配置；两道保守闸门：
 *   该卡不在当前面板返回 false，焦点在卡内（用户正在输入）也返回 false。
 *   注意面板展开/收起只翻 .pc-sec-body 的 hidden，而整块面板 HTML 只在 mountUI 建一次 —— 所以上面两种跳过情形
 *   不会靠「用户自己打开面板」自愈；调用侧（core/ui/index.js 的 pendingRebuild）负责记账并在开面板时补渲染。
 * @param {Element} root 面板根
 * @param {string} fid 功能 id（如 'allianceRally'）
 * @param {(scope:Element)=>void} [rewire] 新 body 的控件装配回调（实际就是 wireControls）。
 *   body 是 innerHTML 整块换掉的，里面每个控件的监听器也一起没了，不重绑就是「照常可点、看着像改好了，
 *   值却不落盘也不生效」的静默失效（面板级委托只兼容容器型字段，管不到逐元素绑定的勾选框/数字/下拉）。
 * @returns {boolean} 是否真的重建了
 */
export function rerenderFeatureCard(root, fid, rewire) {
  if (!root || !/^[-\w]+$/.test(String(fid))) return false; // fid 来自功能侧自报，先验字再进选择器
  const card = root.querySelector(`.pc-sec[data-fid="${fid}"]`);
  const body = card && card.querySelector('.pc-sec-body');
  if (!body) return false; // 该卡不在当前面板（不可展开或不属于本面板）：由调用侧记账，别默默当成已刷完
  // 面板在 Shadow DOM 里，document.activeElement 只会给到宿主元素，须取所属根的同名属性
  const focused =
    (body.getRootNode() && body.getRootNode().activeElement) || document.activeElement;
  if (focused && body.contains(focused)) return false; // 正在输入：不抢焦点、不丢未落盘的值（由调用侧记账后重试）
  const f = findFeature(fid);
  if (!f) return false;
  body.innerHTML = buildFieldsHTML(fid, f) || '<div class="pc-empty">无可调参数</div>';
  // 控件装配：优先用调用方给的整块重绑回调（与首次渲染同口径）；没给就只兜得住有状态清单，
  //   其余逐元素控件会因 innerHTML 换掉而无人绑定（新调用方务必把 rewire 传上）。
  if (typeof rewire === 'function') {
    rewire(body);
  } else {
    // 兜底：没给 rewire 时只装配有状态清单/标量 UID（注册表 assemble 钩子），无状态控件靠面板级委托
    assembleTypeModules(body, assembleCtx);
  }
  refreshFieldVisibility(card); // 条件字段显隐随新行集重算
  refreshTexts(card);
  return true;
}

/**
 * 刷新面板内所有只读字段：type:'infogrid' 行集来自 fd.rows，整块重刷（与首次渲染同一渲染器，靠容器 data-id/data-fkey 反查）。
 * .pc-fval 只读格全走类型 module 的 refreshText 钩子就地改文本（T5 终态）：text 按 fd.get(cfg)、huntlist「已打」
 *   （.pc-hlstat ← fd.todayText）、itemlist「总数量/已抢」（.pc-istock/.pc-ibought ← fd.stockText/boughtText）各由所属 module 自持；
 *   无 module/无钩子的子描述符（ctrlrow text cell 走 text module、rallygrid count 无 type）落 fd.get 兜底。
 * 清单页脚汇总（.pc-isummary ← fd.summary(items,state,cfg)）单列一条通路（汇总跟快照/额度走）。
 * 函数式 options 的下拉（select.pc-fsel）同拍重算选项集/置灰并保留已选值：选项随活动数据变
 *   （如异能秘境「参赛场次」周日置灰），只刷文本会让面板开着时置灰永不自愈。
 * 这些都是「值随数据变、行结构不变」的格：只改文本，绝不整块重刷（itemlist 的拖拽/勾选监听绑在行节点上）。
 * 面板打开 / 卡片展开 / 切换功能项 / 功能侧 ui.refresh 时调用，无需定时器（避免常驻轮询）。
 * @param {Element} root 扫描范围（面板或单个 pane/body）
 */
export function refreshTexts(root) {
  root.querySelectorAll('.pc-igraphbox').forEach((box) => refreshFieldBox(box));
  root.querySelectorAll('.pc-fval').forEach((span) => {
    const f = findFeature(span.dataset.fid);
    if (!f) return;
    // 行内只读格的 data-fkey 未必是顶层 fd.key，需下探子描述符（rallygrid 行内计数格 / ctrlrow 的 cell，口径见 findFieldDescriptor）
    const fd = findFieldDescriptor(f, span.dataset.fkey);
    if (!fd) return;
    // T5 终态：只读格全走 module.refreshText 钩子（text/huntlist hlstat/itemlist istock·ibought 各自就地改文本）；
    //   无 module 或无钩子的子描述符（rallygrid count 无 type）落 fd.get 兜底。
    const mod = getTypeModule(fd.type);
    if (mod && typeof mod.refreshText === 'function') {
      mod.refreshText(span, { f, fd, c: configs[f.id] });
      return;
    }
    if (!fd.get) return;
    const next = String(fd.get(configs[f.id]) || '');
    if (span.textContent !== next) span.textContent = next;
  });
  // 函数式 options 的下拉：按当前配置重算选项集/文案/disabled，保留已选值（静态数组是常量，跳过）。
  //   子下拉（.pc-ftri）由所属容器整块重刷，不在此列；正在操作的下拉不打断（与 rerenderFeatureCard 焦点闸同口径）。
  const activeEl = root.getRootNode && root.getRootNode().activeElement;
  root.querySelectorAll('select.pc-fsel:not(.pc-ftri)').forEach((sel) => {
    if (sel === activeEl) return;
    const f = findFeature(sel.dataset.id);
    if (!f) return;
    const fd = findFieldDescriptor(f, sel.dataset.key);
    if (!fd || typeof fd.options !== 'function') return;
    const mod = getTypeModule(fd.type);
    if (mod && typeof mod.refresh === 'function') mod.refresh(sel, { f, fd, c: configs[f.id] });
  });
  // 清单页脚汇总：快照/额度变了就要重算（勾选变更时 itemlist module 走同一个 fd.summary，两条通路同口径）
  root.querySelectorAll('.pc-isummary').forEach((div) => {
    if (div.dataset.isummary == null) return;
    const f = findFeature(div.dataset.fid);
    if (!f) return;
    const fd = findFieldDescriptor(f, div.dataset.fkey);
    if (!fd || typeof fd.summary !== 'function') return;
    const c = configs[f.id];
    if (!c) return;
    const items = typeof fd.items === 'function' ? fd.items(c) : fd.items || [];
    const next = String(fd.summary(items, c[fd.key] || {}, c) || '');
    if (div.textContent !== next) div.textContent = next;
  });
}

/**
 * 降级补载后把全部控件回写为新 configs 的态（只改值不重建，保留折叠/树展开态），末尾刷 text 字段。
 * @param {Element} panel 面板根元素
 */
export function syncControls(panel) {
  panel.querySelectorAll('.pc-gen').forEach((cb) => {
    const gc = configs[cb.dataset.gid];
    if (gc) cb.checked = !!gc.enabled;
  });
  panel.querySelectorAll('.pc-en').forEach((cb) => {
    const c = configs[cb.dataset.id];
    if (c) cb.checked = !!c.enabled;
  });
  panel.querySelectorAll('input.pc-fchk').forEach((cb) => {
    if (!cb.dataset.id) return; // 升级区的「自动检查更新」不带 data-id（它归后台偏好，不入 configs），强读会整段抛
    cb.checked = !!configs[cb.dataset.id][cb.dataset.key];
  });
  panel.querySelectorAll('input[type=number]').forEach((input) => {
    if (!input.dataset.id) return; // 区间规则行内的数字格靠 data-part 定位，不占 data-id/data-key
    const v = configs[input.dataset.id][input.dataset.key];
    if (v !== undefined) input.value = v;
  });
  panel.querySelectorAll('select.pc-fsel').forEach((sel) => {
    const v = configs[sel.dataset.id][sel.dataset.key];
    if (v !== undefined) sel.value = String(v);
  });
  panel.querySelectorAll('input.pc-fstr').forEach((input) => {
    const v = configs[input.dataset.id][input.dataset.key];
    if (v !== undefined) input.value = v;
  });
  // 容器型字段（区间规则 / 多选开关组 / 采集规则 / 下田规则 / 下田时段 / 信息格）：整块重刷内层。
  // 这类字段行数可增可减、选项由配置表运行时枚举，不能只回写单个值；重刷与首次渲染走同一 module 注册表
  // （refreshFieldBox 靠容器上的 data-id + data-fkey 反查 descriptor），不再逐类抄一份同形块。
  // 注意：重刷会重建种类多选下拉的 DOM，展开态随之收起（只在配置补载后发生，可接受）
  panel
    .querySelectorAll('.pc-rng, .pc-mopts, .pc-mrule, .pc-frule, .pc-trule, .pc-igraphbox')
    .forEach((box) => {
      refreshFieldBox(box);
    });
  // 有状态控件回写（T5 终态，注册表 sync 钩子）：好友/优先级/物品三清单整块重刷 + 重绑（sync=mount*），
  //   标量 UID 行只回显示态名字/UID（__pcUidRefresh，输入态下不打断编辑、绝不重绑）。四者 DOM 集互斥，序无关。
  syncTypeModules(panel, assembleCtx);
  refreshTexts(panel);
  refreshTreeCounts(panel); // 配置整块补载后左树小计与启用状态灯跟着刷新（组闸门槛、enabled 都可能已变）
}

/**
 * 菜单树按 id 找节点（组卡片需要它收集子项功能 id 做主闸门级联）
 * @param {string} id 节点 id
 * @returns {object|null}
 */
export function findMenuNode(id) {
  return MENU_INDEX.get(id) || null;
}

/**
 * 组闸门级联后的控件回写：子项 checkbox 跟 configs 走（组半开态无需呈现，全有或全无）。
 * @param {Element} sec 组卡片容器
 */
export function syncFeatureChecks(sec) {
  sec.querySelectorAll('.pc-en').forEach((cb) => {
    const c = configs[cb.dataset.id];
    if (c) cb.checked = !!c.enabled;
  });
}
