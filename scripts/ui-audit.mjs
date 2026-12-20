#!/usr/bin/env node
/**
 * 面板响应式布局审计（UI 宽度契约的自查工具，零新依赖）。
 *
 * 为什么需要它：字段类型的 render 是纯字符串，`ui-snapshot` 只能锁 HTML 结构，
 * 锁不住「320/360px 面板下这一行会不会溢出、头部按钮还在不在」。本脚本把
 * tests/fixtures/ui-snapshots 的渲染夹具塞进 PC 主干单窗口 / 手机旧版两套真实面板骨架
 * （PC：h3 + 世界/钻石行 + 战斗模式条 + 左侧文字 TAB + 聊天/运行日志卡 + 更新/备份卡 + 登出；
 *  旧版：共享标题栏 + 聊天/运行日志卡 + 系统操作栏 + 内联更新/备份卡），按多档视口在 iframe 里模拟容器宽度，逐用例量化：
 *   面板横向溢出、卡片内容区横向滚动、子元素越出面板右缘、无 title 的硬截断、
 *   标题/胶囊宽度或截断、主题与收起按钮可见性（旧版）、头部工具溢出、容器档位下的布局方向
 *   （TAB 方向、网格列数）。
 *
 * 用法：
 *   node scripts/ui-audit.mjs                 # 生成 .reviewtmp/ui-audit.html 并在 8141 端口提供页面
 *   node scripts/ui-audit.mjs --port=NN       # 换端口
 *   node scripts/ui-audit.mjs --no-serve      # 只重新生成页面后退出（服务已开着时用）
 *   node scripts/ui-audit.mjs --check         # 无头 Chrome 跑完全部用例，有 FAIL 退出码 1（CI 闸门）
 *   node scripts/ui-audit.mjs --check --chrome=/path/to/chrome  # 指定浏览器可执行文件（或用 CHROME_PATH）
 *
 * 判据（与 extension/docs/ui-width.md 的契约一致）：
 *   - 面板 / 卡片内容区横向溢出 > 1px = FAIL；
 *   - 标题文字宽 <72px、不可见/被硬截断、标题栏工具溢出、主题/收起按钮不可见或小于 24px = FAIL；
 *   - 文字被硬截断：有 title 记 WARN（桌面可 hover 看全文、触屏仍不可达），无 title 记 FAIL；
 *   - 容器档位与布局方向不符（如 xs/sm 未堆叠、lg 未切两列）= FAIL；
 *   - 纯二维表允许卡内横滑（.pc-sec-body 的 overflow-x:auto），但溢出量会在报告里列出，
 *     便于确认「横滑是设计声明过的」而不是意外。
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// panel.js 在模块求值期会摸浏览器全局；生成器在 Node 侧只取纯字符串渲染结果。
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
  innerWidth: 1280,
  innerHeight: 900,
  matchMedia: () => ({ matches: false }),
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'ui-audit', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const fixtureDir = join(root, 'tests/fixtures/ui-snapshots');

const { PANEL_CSS } = await import('../extension/src/core/ui/panel-css.js');
const { buildPanelHTML } = await import('../extension/src/core/ui/panel.js');
const { configs, features, findFeature } = await import('../extension/src/core/registry.js');
const { reactor } = await import('../extension/src/core/reactor.js');
for (const f of features()) configs[f.id] = Object.assign({}, f.defaults, { enabled: false });
// 真实装配由 core/ui/index.js 与 feat 模块在 buildPanelHTML 前挂 panelOpen/panelHotkey；
// 审计桩化同一契约，覆盖「唤出」按钮与快捷键键帽在 320/360 等档位下的卡头布局。
for (const [id, hotkey] of [
  ['chatWindow', 'Ctrl+K'],
  ['globalMap', 'Ctrl+M'],
  ['quickJump', 'Ctrl+G'],
  ['dashcam', 'Ctrl+L'],
]) {
  if (!findFeature(id)) {
    reactor.register({
      id,
      label: id,
      panelHotkey: hotkey,
      storageKey: `pocketcc.uiAudit.${id}`,
      defaults: { enabled: false },
      fields: [],
      toModuleCfg: (c) => ({ enabled: !!(c && c.enabled) }),
      panelOpen() {},
      panelClose() {},
    });
  }
  const f = findFeature(id);
  f.panelOpen = () => {};
  f.panelHotkey = hotkey;
  if (!configs[id]) configs[id] = Object.assign({}, f.defaults, { enabled: false });
}

/** 夹具审计视口：320 WebView 下限、360 主流手机、430 大屏手机、1000 桌面档 */
const WIDTHS = [320, 360, 430, 1000];
/** 档位边界探针：面板实际宽 = 视口 - 16（max-width 钳制），故阈值视口 = 阈值 + 16：
 *  xs/sm 340 → 356；PC sm/md 430 → 446、md/lg 480 → 496；旧版 sm/md 544 → 560、md/lg 640 → 656 */
const PROBE_WIDTHS = [
  320, 340, 355, 356, 360, 430, 446, 447, 496, 497, 560, 561, 655, 656, 719, 720, 1000,
];
/** 横屏矮视口探针：主流手机横屏 640×360 / 568×320，验证横屏压缩与面板限高 */
const LANDSCAPE_VIEWPORTS = [
  [640, 360],
  [568, 320],
];
const SHELLS = ['desktop', 'legacy'];
const PROBE_NAME = '__shell__';
const PROBE_FIXTURE =
  '<div class="pc-grid">' +
  '<label class="pc-cell"><span class="pc-clabel">自动领取邮件</span><input type="checkbox" class="pc-en" checked></label>' +
  '<label class="pc-cell"><span class="pc-clabel">自动领取战备补给</span><input type="checkbox" class="pc-en"></label>' +
  '</div>' +
  '<label class="pc-row"><span>数量</span><input type="number" value="3"></label>';

function extractTitlebar(html) {
  const start = html.indexOf('<div class="pc-titlebar">');
  const end = html.indexOf('<div id="pc-upd-banner">');
  if (start < 0 || end < 0) throw new Error('panel HTML 缺少标题栏标记');
  return html.slice(start, end);
}

/** 平衡截取从 marker 开始的整个 <div>（卡片内含嵌套 div，不能用非贪婪正则） */
function extractBalancedDiv(html, marker, label) {
  const start = html.indexOf(marker);
  if (start < 0) throw new Error(`panel HTML 缺少${label}标记`);
  let i = start;
  let depth = 0;
  while (i < html.length) {
    const open = html.indexOf('<div', i);
    const close = html.indexOf('</div>', i);
    if (close < 0) break;
    if (open >= 0 && open < close) {
      depth++;
      i = open + 4;
    } else {
      depth--;
      i = close + 6;
      if (depth === 0) return html.slice(start, i);
    }
  }
  throw new Error(`${label} div 未配平`);
}

const DESKTOP_HTML = buildPanelHTML(false);
const LEGACY_HTML = buildPanelHTML(true);

const LEGACY_TITLEBAR = extractTitlebar(LEGACY_HTML);

/** 从真实壳产物截取共享片段，避免审计骨架与运行时 DOM 漂移 */
function extractByRe(html, re, label) {
  const m = html.match(re);
  if (!m) throw new Error(`panel HTML 缺少${label}标记`);
  return m[0];
}
const SYS_ACTIONS_HTML = extractByRe(
  LEGACY_HTML,
  /<div class="pc-sysactions"[\s\S]*?<\/div>/,
  '旧版系统操作',
);
const PC_TITLE_HTML = extractByRe(DESKTOP_HTML, /<h3>[\s\S]*?<\/h3>/, 'PC 标题');
const PC_HEADROW_HTML = extractByRe(
  DESKTOP_HTML,
  /<div class="pc-headrow">[\s\S]*?<div class="pc-gem" id="pc-gem"><\/div>\s*<\/div>/,
  'PC 状态行',
);
const PC_MODE_HTML = extractByRe(
  DESKTOP_HTML,
  /<label class="pc-mode">[\s\S]*?<\/label>/,
  'PC 战斗模式条',
);
const PC_TABBAR_HTML = extractByRe(
  DESKTOP_HTML,
  /<div class="pc-tabbar"[^>]*>[\s\S]*?<\/div>/,
  'PC TAB 条',
);
const LEGACY_TABBAR_HTML = extractByRe(
  LEGACY_HTML,
  /<div class="pc-tabbar"[^>]*>[\s\S]*?<\/div>/,
  '旧版 TAB 条',
);
const PC_DASHCAM_CARD_HTML = extractBalancedDiv(
  DESKTOP_HTML,
  '<div class="pc-sec ms-dashcard"',
  'PC 日志设置卡',
)
  .replace('class="pc-sec ms-dashcard"', 'class="pc-sec open ms-dashcard"')
  .replace('aria-expanded="false"', 'aria-expanded="true"')
  .replace('<div class="pc-sec-body ms-dashbody" hidden>', '<div class="pc-sec-body ms-dashbody">');
const PC_CHAT_CARD_HTML = extractBalancedDiv(
  DESKTOP_HTML,
  '<div class="pc-sec ms-chatcard"',
  'PC 聊天窗口卡',
)
  .replace('class="pc-sec ms-chatcard"', 'class="pc-sec open ms-chatcard"')
  .replace('aria-expanded="false"', 'aria-expanded="true"')
  .replace('<div class="pc-sec-body" hidden>', '<div class="pc-sec-body">');
const PC_UPDATE_CARD_HTML = extractBalancedDiv(
  DESKTOP_HTML,
  '<div class="pc-sec" data-upd="1">',
  'PC 软件更新卡',
);
const PC_CFG_CARD_HTML = extractBalancedDiv(
  DESKTOP_HTML,
  '<div class="pc-sec" data-cfg="1">',
  'PC 设置备份卡',
);
const PC_LOGOUT_HTML = extractByRe(
  DESKTOP_HTML,
  /<button class="pc-btn pc-btn-danger" id="pc-logout"[\s\S]*?<\/button>/,
  'PC 登出按钮',
);

/** 从 tests/fixtures/ui-snapshots 读取全部夹具（manifest.json 只是清单，跳过） */
function loadFixtures() {
  return readdirSync(fixtureDir)
    .filter((f) => f.endsWith('.html'))
    .sort()
    .map((f) => ({
      name: f.replace(/\.html$/, ''),
      html: readFileSync(join(fixtureDir, f), 'utf8'),
    }));
}

/** JSON 内嵌进 <script> 时把 `<` 转义，避免正文里的 `</script>` 提前闭合标签 */
function embed(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function buildPage({
  fixtures,
  css,
  legacyTitlebar,
  legacyTabbarHtml,
  sysActionsHtml,
  pcTitleHtml,
  pcHeadrowHtml,
  pcModeHtml,
  pcTabbarHtml,
  pcDashcamCardHtml,
  pcChatCardHtml,
  pcUpdateCardHtml,
  pcCfgCardHtml,
  pcLogoutHtml,
  probeFixture,
  check,
}) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>pocketcc UI 响应式审计</title>
<style>
  body{margin:0;background:#0b0f16;color:#cfe3ff;font:12px/1.6 system-ui}
  #report{padding:12px 16px;border-bottom:1px solid rgba(120,180,255,.25)}
  #report h1{font-size:15px;margin:0 0 8px}
  #report h2{font-size:13px;margin:12px 0 4px;color:#9ecbff}
  #report pre{white-space:pre-wrap;margin:2px 0;font-size:11px}
  .bad{color:#ff9a8a}.warn{color:#ffd479}.ok{color:#8fe3a0}
  .row{margin:0 8px 18px}
  .row h3{font-size:12px;margin:12px 4px 4px;color:#9ecbff;font-weight:500}
  iframe{border:1px dashed rgba(120,180,255,.35);display:block;background:#1a2030}
</style></head>
<body><div id="report"></div><div id="frames"></div>
<script type="application/json" id="audit-result"></script>
<script>
const CSS = ${embed(css)};
const LEGACY_TITLEBAR = ${embed(legacyTitlebar)};
const LEGACY_TABBAR_HTML = ${embed(legacyTabbarHtml)};
const SYS_ACTIONS_HTML = ${embed(sysActionsHtml)};
const PC_TITLE_HTML = ${embed(pcTitleHtml)};
const PC_HEADROW_HTML = ${embed(pcHeadrowHtml)};
const PC_MODE_HTML = ${embed(pcModeHtml)};
const PC_TABBAR_HTML = ${embed(pcTabbarHtml)};
const PC_DASHCAM_CARD_HTML = ${embed(pcDashcamCardHtml)};
const PC_CHAT_CARD_HTML = ${embed(pcChatCardHtml)};
const PC_UPDATE_CARD_HTML = ${embed(pcUpdateCardHtml)};
const PC_CFG_CARD_HTML = ${embed(pcCfgCardHtml)};
const PC_LOGOUT_HTML = ${embed(pcLogoutHtml)};
const PROBE_FIXTURE = ${embed(probeFixture)};
const FIXTURES = ${embed(fixtures)};
const WIDTHS = ${embed(WIDTHS)};
const PROBE_WIDTHS = ${embed(PROBE_WIDTHS)};
const LANDSCAPE_VIEWPORTS = ${embed(LANDSCAPE_VIEWPORTS)};
const SHELLS = ${embed(SHELLS)};
const PROBE_NAME = ${embed(PROBE_NAME)};
const CHECK = ${check ? 'true' : 'false'};

const isSection = (h) => /^<div class="pc-sec/.test(h.trim());
function fixtureInner(fx) {
  return isSection(fx.html)
    ? fx.html
    : '<div class="pc-sec open"><div class="pc-sec-head"><span class="pc-chev">▶</span>' +
      '<span class="pc-sec-title">字段</span></div><div class="pc-sec-body">' + fx.html + '</div></div>';
}

/** 完整壳骨架：PC 主干单窗口 / 手机旧版（均取真实 buildPanelHTML 产物片段） */
function shellHTML(mode, fx) {
  const inner = fx ? fixtureInner(fx) : PROBE_FIXTURE;
  if (mode === 'legacy') {
    return '<div class="pc-panel pc-legacy">' + LEGACY_TITLEBAR +
      '<div id="pc-upd-banner"></div>' +
      '<div class="pc-tabs"><div class="pc-tabscroll">' +
      LEGACY_TABBAR_HTML +
      '</div><div class="pc-tabpanes"><div class="pc-pane" role="tabpanel" tabindex="0">' + inner +
      PC_CHAT_CARD_HTML + PC_DASHCAM_CARD_HTML +
      '<div class="pc-secthead"><span class="pc-sectnum">03</span><span class="pc-sectname">系统操作</span></div>' +
      SYS_ACTIONS_HTML + PC_UPDATE_CARD_HTML + PC_CFG_CARD_HTML +
      '</div></div></div></div>';
  }
  return '<div class="pc-panel">' + PC_TITLE_HTML + PC_HEADROW_HTML +
    '<div id="pc-upd-banner"></div>' + PC_MODE_HTML +
    '<div class="pc-tabs">' + PC_TABBAR_HTML +
    '<div class="pc-tabpanes"><div class="pc-pane" role="tabpanel" tabindex="0">' +
    inner + PC_CHAT_CARD_HTML + PC_DASHCAM_CARD_HTML +
    PC_UPDATE_CARD_HTML + PC_CFG_CARD_HTML + PC_LOGOUT_HTML +
    '</div></div></div></div>';
}

/** 标题栏胶囊填最坏情况文案（真实运行期由 world/Diamond 状态渲染） */
function fillHeader(doc, panel) {
  const world = panel.querySelector('#pc-world');
  if (world) {
    world.innerHTML = '<span class="pc-wk">战斗中</span><span class="pc-wdot">·</span>' +
      '<span class="pc-wp">世界地图 · 资源带 · 敌方占领区</span>';
    world.title = 'Kind=battle Place=world scene=world_0 reason=-';
  }
  const gem = panel.querySelector('#pc-gem');
  if (gem) {
    gem.textContent = '钻石：9999999';
    gem.title = '当前余额 9999999 + 背包钻石道具 0';
  }
}

/** 与 index.js syncPanelSize() 同口径：按面板实际宽度写 data-size */
function sizeOf(panel, mode) {
  const w = panel.offsetWidth;
  if (!w) return '';
  if (mode === 'legacy') return w < 340 ? 'xs' : w <= 544 ? 'sm' : w < 640 ? 'md' : 'lg';
  return w < 340 ? 'xs' : w <= 430 ? 'sm' : w <= 480 ? 'md' : 'lg';
}

function rectInfo(doc, el, tr) {
  if (!el) return { ok: false, w: 0, h: 0, visible: false, inTb: false };
  const r = el.getBoundingClientRect();
  const cs = doc.defaultView.getComputedStyle(el);
  const visible = cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0;
  const inTb = r.width > 0 && r.height > 0 && r.top >= tr.top - 0.5 && r.bottom <= tr.bottom + 0.5 &&
    r.left >= tr.left - 0.5 && r.right <= tr.right + 0.5;
  return {
    w: Math.round(r.width * 10) / 10,
    h: Math.round(r.height * 10) / 10,
    visible,
    inTb,
    ok: visible && inTb && r.width >= 24 && r.height >= 24,
  };
}

function measureHeader(doc, panel) {
  const tb = panel.querySelector('.pc-titlebar');
  if (!tb) return null;
  const tr = tb.getBoundingClientRect();
  const titleEl = tb.querySelector('.pc-tb-title');
  const titleRect = titleEl ? titleEl.getBoundingClientRect() : { width: 0, left: 0, right: 0 };
  const titleCs = titleEl ? doc.defaultView.getComputedStyle(titleEl) : {};
  const titleVisible = !!titleEl && titleCs.display !== 'none' && titleCs.visibility !== 'hidden' &&
    titleRect.width > 0 && titleRect.left >= tr.left - 0.5 && titleRect.right <= tr.right + 0.5;
  const logoEl = tb.querySelector('.pc-tb-logo');
  const subEl = tb.querySelector('.pc-sub');
  const theme = tb.querySelector('#pc-theme');
  const close = tb.querySelector('#pc-winclose');
  const world = tb.querySelector('#pc-world');
  const gem = tb.querySelector('#pc-gem');
  const bleed = [];
  tb.querySelectorAll('*').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    let over = 0;
    if (r.right > tr.right + 0.5) over = Math.max(over, Math.round(r.right - tr.right));
    if (r.left < tr.left - 0.5) over = Math.max(over, Math.round(tr.left - r.left));
    if (over > 0) {
      const cls = el.className && el.className.baseVal === undefined ? String(el.className) : el.tagName;
      bleed.push({ cls: cls.slice(0, 36), over });
    }
  });
  bleed.sort((a, b) => b.over - a.over);
  const order = [world, gem, theme, close].every((el, i, arr) => {
    if (!el || i === arr.length - 1) return true;
    const next = arr[i + 1];
    if (!next) return true;
    return el.getBoundingClientRect().right <= next.getBoundingClientRect().left + 1;
  });
  return {
    w: Math.round(titleRect.width * 10) / 10,
    visible: titleVisible,
    clipped: !!titleEl && titleEl.scrollWidth > titleEl.clientWidth + 1,
    over: Math.max(0, tb.scrollWidth - tb.clientWidth),
    theme: rectInfo(doc, theme, tr),
    close: rectInfo(doc, close, tr),
    logo: logoEl ? doc.defaultView.getComputedStyle(logoEl).display : 'none',
    sub: subEl ? doc.defaultView.getComputedStyle(subEl).display : 'none',
    order,
    bleed: bleed.slice(0, 3),
  };
}

function measureDesktopHeader(doc, panel) {
  const got = (el) => {
    if (!el) {
      return {
        el: null,
        r: { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
        visible: false,
      };
    }
    const r = el.getBoundingClientRect();
    const cs = doc.defaultView.getComputedStyle(el);
    const visible =
      cs.display !== 'none' &&
      cs.visibility !== 'hidden' &&
      parseFloat(cs.opacity || '1') > 0 &&
      r.width > 0 &&
      r.height > 0;
    return { el, r, visible };
  };
  const pr = panel.getBoundingClientRect();
  const h3 = got(panel.querySelector(':scope > h3'));
  const subEl = h3.el ? h3.el.querySelector('.pc-sub') : null;
  const headrowEl = panel.querySelector('.pc-headrow');
  const headrow = got(headrowEl);
  const world = got(panel.querySelector('#pc-world'));
  const gem = got(panel.querySelector('#pc-gem'));
  const mode = got(panel.querySelector('.pc-mode'));
  const combat = got(panel.querySelector('#pc-combat'));
  const inside = (g) =>
    g.visible &&
    g.r.left >= pr.left - 0.5 &&
    g.r.right <= pr.right + 0.5 &&
    g.r.top >= pr.top - 0.5 &&
    g.r.top <= pr.bottom + 0.5;
  const bleed = [];
  [h3, headrow, mode].forEach((g) => {
    if (!g.el) return;
    [g.el, ...g.el.querySelectorAll('*')].forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      let over = 0;
      if (r.right > pr.right + 0.5) over = Math.max(over, Math.round(r.right - pr.right));
      if (r.left < pr.left - 0.5) over = Math.max(over, Math.round(pr.left - r.left));
      if (over > 0) {
        const cls =
          el.className && el.className.baseVal === undefined ? String(el.className) : el.tagName;
        bleed.push({ cls: cls.slice(0, 36), over });
      }
    });
  });
  bleed.sort((a, b) => b.over - a.over);
  return {
    w: Math.round(h3.r.width * 10) / 10,
    visible: inside(h3),
    clipped: !!h3.el && h3.el.scrollWidth > h3.el.clientWidth + 1,
    sub: subEl ? doc.defaultView.getComputedStyle(subEl).display : 'none',
    worldVisible: inside(world),
    gemVisible: inside(gem),
    order: world.visible && gem.visible && world.r.right <= gem.r.left + 1,
    headOver: headrowEl ? Math.max(0, headrowEl.scrollWidth - headrowEl.clientWidth) : 0,
    modeVisible: inside(mode),
    combatVisible: inside(combat) && combat.r.width >= 12 && combat.r.height >= 12,
    modeOver: mode.el ? Math.max(0, mode.el.scrollWidth - mode.el.clientWidth) : 0,
    bleed: bleed.slice(0, 3),
  };
}

function measureLayout(doc, panel, mode) {
  const out = {};
  const tabbar = panel.querySelector('.pc-tabbar');
  if (mode === 'desktop') {
    const tabs = panel.querySelector('.pc-tabs');
    out.tabsDir = tabs ? doc.defaultView.getComputedStyle(tabs).flexDirection : '';
    out.tabbarDir = tabbar ? doc.defaultView.getComputedStyle(tabbar).flexDirection : '';
    out.tabsOver = tabbar ? Math.max(0, tabbar.scrollWidth - tabbar.clientWidth) : 0;
  } else if (tabbar) {
    out.tabsDir = doc.defaultView.getComputedStyle(tabbar).flexDirection;
    out.tabsOver = Math.max(0, tabbar.scrollWidth - tabbar.clientWidth);
  }
  let paneOver = 0;
  panel.querySelectorAll('.pc-pane').forEach((p) => {
    paneOver = Math.max(paneOver, p.scrollWidth - p.clientWidth);
  });
  out.paneOver = paneOver;
  const grid = panel.querySelector('.pc-grid');
  if (grid) {
    const cols = doc.defaultView.getComputedStyle(grid).gridTemplateColumns.trim();
    out.gridCols = cols ? cols.split(/\\s+/).filter(Boolean).length : 0;
  }
  return out;
}

function checkHeader(mode, size, header, fails) {
  if (!header) {
    fails.push(mode === 'desktop' ? 'missing-pc-header' : 'missing-titlebar');
    return;
  }
  if (mode === 'desktop') {
    if (!header.visible) fails.push('pc-title-hidden');
    if (header.clipped) fails.push('pc-title-clipped');
    if ((size === 'xs' || size === 'sm') && header.sub !== 'none') fails.push('sub-visible');
    if (!header.worldVisible || !header.gemVisible) fails.push('status-invisible');
    if (!header.order) fails.push('status-overlap');
    if (header.headOver > 1) fails.push('headrowOver+' + header.headOver);
    if (!header.modeVisible) fails.push('mode-invisible');
    if (!header.combatVisible) fails.push('combat-invisible');
    if (header.modeOver > 1) fails.push('modeOver+' + header.modeOver);
    if (header.bleed.length) fails.push('headerBleed+' + header.bleed[0].over);
    return;
  }
  if (header.w < 71.5) fails.push('titleW=' + header.w);
  if (!header.visible) fails.push('title-hidden');
  if (header.clipped) fails.push('title-clipped');
  if (header.over > 1) fails.push('titlebarOver+' + header.over);
  if (!header.theme.ok) fails.push('theme-invisible');
  if (!header.close.ok) fails.push('close-invisible');
  if (!header.order) fails.push('tools-overlap');
  if (header.bleed.length) fails.push('headerBleed+' + header.bleed[0].over);
  if ((size === 'xs' || size === 'sm') && header.sub !== 'none') fails.push('sub-visible');
  if (header.logo !== 'none') fails.push('legacy-logo=' + header.logo);
}

function checkLayout(mode, size, layout, fails) {
  if (mode === 'desktop') {
    const narrow = size === 'xs' || size === 'sm' || size === 'md';
    const wantTabs = narrow ? 'column' : 'row';
    if (layout.tabsDir && layout.tabsDir !== wantTabs) fails.push('tabsDir=' + layout.tabsDir);
    const wantTabbar = narrow ? 'row' : 'column';
    if (layout.tabbarDir && layout.tabbarDir !== wantTabbar)
      fails.push('tabbarDir=' + layout.tabbarDir);
    if (!narrow && layout.tabsOver > 1) fails.push('tabbarOver+' + layout.tabsOver);
  } else {
    const wantTabs = size === 'xs' || size === 'sm' ? 'row' : 'column';
    if (layout.tabsDir && layout.tabsDir !== wantTabs) fails.push('tabsDir=' + layout.tabsDir);
  }
  if (layout.paneOver > 1) fails.push('paneOver+' + layout.paneOver);
  if (layout.gridCols != null) {
    const wantCols = size === 'lg' ? 2 : 1;
    if (layout.gridCols !== wantCols) fails.push('gridCols=' + layout.gridCols);
  }
}

/** 单个用例的宽度体检：返回失败项、告警项与关键量值 */
function measure(doc, mode) {
  const panel = doc.querySelector('.pc-panel');
  const size = sizeOf(panel, mode);
  panel.dataset.size = size;
  fillHeader(doc, panel);
  const pr = panel.getBoundingClientRect();
  const out = {
    mode,
    size,
    panelOver: Math.max(0, panel.scrollWidth - panel.clientWidth),
    bodyOver: [],
    sysOver: null,
    bleed: [],
    trunc: [],
    header: mode === 'desktop' ? measureDesktopHeader(doc, panel) : measureHeader(doc, panel),
    layout: measureLayout(doc, panel, mode),
  };
  const sysActs = panel.querySelector('.pc-sysactions, .pc-upd-btns');
  if (sysActs) out.sysOver = Math.max(0, sysActs.scrollWidth - sysActs.clientWidth);
  doc.querySelectorAll('.pc-sec-body').forEach((b) => {
    const over = b.scrollWidth - b.clientWidth;
    if (over > 1) out.bodyOver.push(over);
  });
  const inXScroll = (el) => {
    let p = el.parentElement;
    while (p && p !== panel) {
      if (p.matches && p.matches('.pc-sec-body, .pc-tabbar, .pc-tabscroll')) {
        const cs = doc.defaultView.getComputedStyle(p);
        if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 1) {
          return true;
        }
      }
      p = p.parentElement;
    }
    return false;
  };
  doc.querySelectorAll('.pc-panel *').forEach((el) => {
    const r = el.getBoundingClientRect();
    const over = Math.round(r.right - pr.right);
    if (over > 1 && r.width > 0 && !inXScroll(el)) {
      const cls = el.className && el.className.baseVal === undefined ? String(el.className) : el.tagName;
      out.bleed.push({ cls: cls.slice(0, 40), over });
    }
    const cs = doc.defaultView.getComputedStyle(el);
    if (el.closest('.pc-titlebar, .pc-headrow')) return; // 标题栏/状态行胶囊按设计省略并由 header 检查
    if (el.children.length === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 &&
        (cs.overflow === 'hidden' || cs.textOverflow === 'ellipsis')) {
      out.trunc.push({
        cls: String(el.className || el.tagName).slice(0, 40),
        text: el.textContent.trim().slice(0, 10),
        title: el.title ? 1 : 0,
      });
    }
  });
  out.bleed.sort((a, b) => b.over - a.over);
  out.bleed = out.bleed.slice(0, 3);
  const fails = [];
  if (out.panelOver > 1) fails.push('panel+' + out.panelOver);
  if (out.bodyOver.length) fails.push('card+' + out.bodyOver.join('/'));
  if (out.sysOver > 1) fails.push('sysacts+' + out.sysOver);
  if (out.bleed.length && out.bleed[0].over > 4) fails.push('bleed+' + out.bleed[0].over);
  const hardTrunc = out.trunc.filter((t) => !t.title);
  if (hardTrunc.length) fails.push('无title截断:' + hardTrunc.map((t) => '『' + t.text + '』').join(''));
  checkHeader(mode, size, out.header, fails);
  checkLayout(mode, size, out.layout, fails);
  out.fails = fails;
  out.warns = out.trunc.filter((t) => t.title).map((t) => '『' + t.text + '』').join('');
  return out;
}

const flat = [];
const frames = document.getElementById('frames');
function runCase(kind, name, mode, w, fx, h) {
  const holder = document.createElement('div');
  holder.className = 'row';
  const height = h || (w >= 1000 ? 760 : 640);
  if (!CHECK) {
    holder.innerHTML = '<h3>' + name + ' · ' + mode + ' @' + w + '×' + height + '</h3>';
  }
  const f = document.createElement('iframe');
  f.width = w;
  f.height = height;
  holder.appendChild(f);
  frames.appendChild(holder);
  const d = f.contentDocument;
  d.open();
  d.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>' + CSS + '</style></head><body style="margin:0;background:#1a2030">' + shellHTML(mode, fx) + '</body></html>');
  d.close();
  const m = measure(d, mode);
  flat.push({
    kind, name, mode, width: w, height, size: m.size,
    panelOver: m.panelOver, bodyOver: m.bodyOver, bleed: m.bleed, trunc: m.trunc,
    header: m.header, layout: m.layout, fails: m.fails, warns: m.warns,
  });
  if (CHECK) holder.remove();
}

for (const mode of SHELLS) {
  for (const w of WIDTHS) {
    for (const fx of FIXTURES) runCase('fixture', fx.name, mode, w, fx);
  }
  for (const w of PROBE_WIDTHS) runCase('probe', PROBE_NAME, mode, w, null);
  for (const [w, h] of LANDSCAPE_VIEWPORTS) runCase('landscape', PROBE_NAME, mode, w, null, h);
}

const fails = flat.filter((x) => x.fails.length).map((x) => ({
  kind: x.kind, name: x.name, mode: x.mode, width: x.width, size: x.size, fails: x.fails,
}));
const warns = flat.filter((x) => x.warns).map((x) => ({
  kind: x.kind, name: x.name, mode: x.mode, width: x.width, size: x.size, warns: x.warns,
}));
const summary = { total: flat.length, fail: fails.length, warn: warns.length };
window.__AUDIT__ = { summary, fails, warns, results: flat };

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const lines = [];
lines.push('<h2>' + summary.total + ' 个用例：' +
  (summary.fail ? '<span class="bad">' + summary.fail + ' FAIL</span>' : '<span class="ok">0 FAIL</span>') +
  (summary.warn ? '  <span class="warn">' + summary.warn + ' 项截断(有 title)</span>' : '') + '</h2>');
fails.forEach((x) => {
  lines.push('<pre class="bad">FAIL  [' + x.mode + '@' + x.width + ' ' + x.size + '] ' + esc(x.name) + '  ' +
    esc(x.fails.join(' / ')) + '</pre>');
});
warns.forEach((x) => {
  lines.push('<pre class="warn">WARN  [' + x.mode + '@' + x.width + ' ' + x.size + '] ' + esc(x.name) + '  ' +
    esc(x.warns) + '</pre>');
});
document.getElementById('report').innerHTML =
  '<h1>pocketcc UI 响应式审计（' + FIXTURES.length + ' 个夹具 × ' + WIDTHS.length + ' 档视口 × ' + SHELLS.length +
  ' 壳 + ' + PROBE_WIDTHS.length + ' 档边界探针 + ' + LANDSCAPE_VIEWPORTS.length + ' 档横屏探针）</h1>' +
  '<div>判据：面板/卡片横向溢出、PC 标题/状态行/战斗模式条与旧版标题栏可见性、无 title 的硬截断、' +
  '容器档位布局方向不符 = FAIL；有 title 的截断 = WARN（触屏仍不可达，建议修）。' +
  ' 纯二维表允许卡内横滑，量值见 FAIL 行的 card+。</div>' + lines.join('');
document.getElementById('audit-result').textContent =
  JSON.stringify({ summary, fails, warns }).replace(/</g, String.fromCharCode(92) + 'u003c');
</script></body></html>`;
}

function findChrome() {
  const fromArgs = process.argv.find((a) => a.startsWith('--chrome='));
  const explicit =
    (fromArgs && fromArgs.slice('--chrome='.length)) ||
    process.env.CHROME_PATH ||
    process.env.CHROME_BIN;
  if (explicit && existsSync(explicit)) return explicit;
  const candidates = [];
  if (process.platform === 'win32') {
    for (const base of [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
    ]) {
      if (!base) continue;
      candidates.push(join(base, 'Google/Chrome/Application/chrome.exe'));
      candidates.push(join(base, 'Microsoft/Edge/Application/msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  return candidates.find((p) => existsSync(p)) || '';
}

function runCheck(outFile) {
  const chrome = findChrome();
  if (!chrome) {
    console.error(
      'ui-audit --check 需要本机 Chrome/Chromium：请用 --chrome=<路径> 或环境变量 CHROME_PATH 指定',
    );
    process.exit(2);
  }
  const profile = mkdtempSync(join(tmpdir(), 'pcc-ui-audit-'));
  let ret;
  try {
    ret = spawnSync(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        '--no-first-run',
        '--no-default-browser-check',
        '--user-data-dir=' + profile,
        '--virtual-time-budget=20000',
        '--dump-dom',
        pathToFileURL(outFile).href,
      ],
      { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 180000 },
    );
  } finally {
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* Chrome 退出后仍短暂占用 profile 时忽略，留在系统临时目录 */
    }
  }
  if (ret.error) {
    console.error('ui-audit --check 启动浏览器失败:', ret.error.message);
    process.exit(2);
  }
  if (ret.status !== 0) {
    console.error('ui-audit --check 浏览器退出码', ret.status, (ret.stderr || '').slice(0, 500));
    process.exit(2);
  }
  const m = /<script type="application\/json" id="audit-result">([\s\S]*?)<\/script>/.exec(
    ret.stdout || '',
  );
  if (!m) {
    console.error('ui-audit --check 未在页面输出中找到审计结果（页面脚本可能出错）');
    process.exit(2);
  }
  const data = JSON.parse(m[1]);
  console.log(
    'UI 响应式审计：' +
      data.summary.total +
      ' 个用例，' +
      data.summary.fail +
      ' FAIL，' +
      data.summary.warn +
      ' WARN',
  );
  for (const f of data.fails) {
    console.log(
      'FAIL [' + f.mode + '@' + f.width + ' ' + f.size + '] ' + f.name + ': ' + f.fails.join(' / '),
    );
  }
  if (data.fails.length) process.exit(1);
  console.log('UI 响应式审计通过（PC 头部/旧版标题栏、溢出、截断、容器档位全部满足）');
  process.exit(0);
}

const fixtures = loadFixtures();
const check = process.argv.includes('--check');
const page = buildPage({
  fixtures,
  css: PANEL_CSS,
  legacyTitlebar: LEGACY_TITLEBAR,
  legacyTabbarHtml: LEGACY_TABBAR_HTML,
  sysActionsHtml: SYS_ACTIONS_HTML,
  pcTitleHtml: PC_TITLE_HTML,
  pcHeadrowHtml: PC_HEADROW_HTML,
  pcModeHtml: PC_MODE_HTML,
  pcTabbarHtml: PC_TABBAR_HTML,
  pcDashcamCardHtml: PC_DASHCAM_CARD_HTML,
  pcChatCardHtml: PC_CHAT_CARD_HTML,
  pcUpdateCardHtml: PC_UPDATE_CARD_HTML,
  pcCfgCardHtml: PC_CFG_CARD_HTML,
  pcLogoutHtml: PC_LOGOUT_HTML,
  probeFixture: PROBE_FIXTURE,
  check,
});
const outDir = join(root, '.reviewtmp');
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'ui-audit.html');
writeFileSync(outFile, page);

if (check) runCheck(outFile);

if (process.argv.includes('--no-serve')) {
  console.log('已生成 ' + outFile + '（' + fixtures.length + ' 个夹具）');
  process.exit(0);
}

const portArg = process.argv.find((a) => a.startsWith('--port='));
const basePort = Number((portArg || '--port=8141').split('=')[1]) || 8141;

const server = createServer((req, res) => {
  try {
    // 每请求现读：重新生成后刷新即可看到新页面，避免服务进程持有旧快照
    const html = readFileSync(outFile);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
  } catch {
    res.writeHead(500);
    res.end('audit page missing');
  }
});
/** 当前尝试的端口（被占用时逐个 +1，最多试 10 个） */
let port = basePort;
let retries = 0;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && retries < 10) {
    retries++;
    port = basePort + retries;
    console.warn('端口 ' + (port - 1) + ' 被占用，改试 ' + port);
    server.listen(port, '127.0.0.1');
    return;
  }
  console.error('ui-audit server error:', e.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(
    'UI 审计页: http://127.0.0.1:' + port + '/  （' + fixtures.length + ' 个夹具，Ctrl+C 退出）',
  );
  console.log(
    '页面汇总桌面/旧版两套壳的溢出、标题栏可见性与容器档位；CI 闸门用 node scripts/ui-audit.mjs --check。',
  );
});
