#!/usr/bin/env node
/**
 * 面板响应式布局审计（UI 宽度契约的自查工具，零新依赖）。
 *
 * 为什么需要它：字段类型的 render 是纯字符串，`ui-snapshot` 只能锁 HTML 结构，
 * 锁不住「320/360px 面板下这一行会不会溢出、头部按钮还在不在」。本脚本把
 * tests/fixtures/ui-snapshots 的渲染夹具塞进三端共用的真实面板骨架（标题栏 + 类别 TAB +
 * 类别 pane：战斗模式卡 / 组网格与计数 / 聊天卡 / 运行日志卡 / 内联更新与备份卡），
 * 按多档视口在 iframe 里模拟容器宽度，逐用例量化：
 *   面板横向溢出、卡片内容区横向滚动、子元素越出面板右缘、无 title 的硬截断、
 *   标题/胶囊宽度或截断、主题与收起按钮可见性、头部工具溢出、容器档位下的布局方向
 *   （TAB 方向、网格列数、TAB/组计数显隐）、战斗模式开关可见性、input/select/textarea 字号受控。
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
 *   - 容器档位与布局方向不符（如 xs/sm/md 未切顶部横滑 TAB / 单列、lg 未切左栏 TAB + 单列）= FAIL；
 *   - TAB 计数 xs/sm 隐藏、md/lg 显示；组卡计数全档可见且不溢出；
 *   - 多行输入类控件（input/select/textarea）字号 > 14.5px（UA 回落 16px）= FAIL；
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
/** 档位边界探针：面板实际宽 = min(PANEL_W, 视口 - 16)，故阈值视口 = 阈值 + 16：
 *  xs/sm 340 → 356；sm/md 430 → 446；md/lg 480 → 496 */
const PROBE_WIDTHS = [320, 340, 355, 356, 360, 430, 446, 447, 496, 497, 1000];
/** 横屏矮视口探针：主流手机横屏 640×360 / 568×320，验证横屏压缩与面板限高 */
const LANDSCAPE_VIEWPORTS = [
  [640, 360],
  [568, 320],
];
const PROBE_NAME = '__shell__';
const PROBE_FIXTURE =
  '<div class="pc-grid">' +
  '<label class="pc-cell"><span class="pc-clabel">自动领取邮件</span><input type="checkbox" class="pc-en" checked></label>' +
  '<label class="pc-cell"><span class="pc-clabel">自动领取战备补给</span><input type="checkbox" class="pc-en"></label>' +
  '</div>' +
  '<label class="pc-row"><span>数量</span><input type="number" value="3"></label>';

function extractTitlebar(html) {
  const tb = extractBalancedDiv(html, '<div class="pc-titlebar">', '标题栏');
  return tb;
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

const HTML = buildPanelHTML();

/** 从真实骨架产物截取共享片段，避免审计骨架与运行时 DOM 漂移 */
function extractByRe(html, re, label) {
  const m = html.match(re);
  if (!m) throw new Error(`panel HTML 缺少${label}标记`);
  return m[0];
}
const TITLEBAR_HTML = extractTitlebar(HTML);
const TABBAR_HTML = extractByRe(HTML, /<div class="pc-tabbar"[^>]*>[\s\S]*?<\/div>/, '类别 TAB 条');
const PC_MODE_CARD_HTML = extractBalancedDiv(HTML, '<div class="pc-sec pc-modecard"', '战斗模式卡');
const PC_GROUP_CARD_HTML = extractBalancedDiv(
  HTML,
  '<div class="pc-sec" data-gid="playerBasics"',
  '基础设置组卡',
)
  .replace(
    '<div class="pc-sec" data-gid="playerBasics">',
    '<div class="pc-sec open" data-gid="playerBasics">',
  )
  .replace('aria-expanded="false"', 'aria-expanded="true"')
  .replace('<div class="pc-sec-body" hidden>', '<div class="pc-sec-body">');
const PC_DASHCAM_CARD_HTML = extractBalancedDiv(
  HTML,
  '<div class="pc-sec ms-dashcard"',
  '运行日志卡',
)
  .replace('class="pc-sec ms-dashcard"', 'class="pc-sec open ms-dashcard"')
  .replace('aria-expanded="false"', 'aria-expanded="true"')
  .replace('<div class="pc-sec-body ms-dashbody" hidden>', '<div class="pc-sec-body ms-dashbody">');
const PC_CHAT_CARD_HTML = extractBalancedDiv(HTML, '<div class="pc-sec ms-chatcard"', '聊天窗口卡')
  .replace('class="pc-sec ms-chatcard"', 'class="pc-sec open ms-chatcard"')
  .replace('aria-expanded="false"', 'aria-expanded="true"')
  .replace('<div class="pc-sec-body" hidden>', '<div class="pc-sec-body">');
const PC_UPDATE_CARD_HTML = extractBalancedDiv(
  HTML,
  '<div class="pc-sec" data-upd="1">',
  '软件更新卡',
);
const PC_CFG_CARD_HTML = extractBalancedDiv(
  HTML,
  '<div class="pc-sec" data-cfg="1">',
  '设置备份卡',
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
  titlebarHtml,
  tabbarHtml,
  modeCardHtml,
  groupCardHtml,
  dashcamCardHtml,
  chatCardHtml,
  updateCardHtml,
  cfgCardHtml,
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
const TITLEBAR_HTML = ${embed(titlebarHtml)};
const TABBAR_HTML = ${embed(tabbarHtml)};
const PC_MODE_CARD_HTML = ${embed(modeCardHtml)};
const PC_GROUP_CARD_HTML = ${embed(groupCardHtml)};
const PC_DASHCAM_CARD_HTML = ${embed(dashcamCardHtml)};
const PC_CHAT_CARD_HTML = ${embed(chatCardHtml)};
const PC_UPDATE_CARD_HTML = ${embed(updateCardHtml)};
const PC_CFG_CARD_HTML = ${embed(cfgCardHtml)};
const PROBE_FIXTURE = ${embed(probeFixture)};
const FIXTURES = ${embed(fixtures)};
const WIDTHS = ${embed(WIDTHS)};
const PROBE_WIDTHS = ${embed(PROBE_WIDTHS)};
const LANDSCAPE_VIEWPORTS = ${embed(LANDSCAPE_VIEWPORTS)};
const PROBE_NAME = ${embed(PROBE_NAME)};
const CHECK = ${check ? 'true' : 'false'};

const isSection = (h) => /^<div class="pc-sec/.test(h.trim());
function fixtureInner(fx) {
  return isSection(fx.html)
    ? fx.html
    : '<div class="pc-sec open"><div class="pc-sec-head"><span class="pc-chev">▶</span>' +
      '<span class="pc-sec-title">字段</span></div><div class="pc-sec-body">' + fx.html + '</div></div>';
}

/** 三端共用的单一骨架（片段全部取自真实 buildPanelHTML 产物） */
function shellHTML(fx) {
  const inner = fx ? fixtureInner(fx) : PROBE_FIXTURE;
  return '<div class="pc-panel">' + TITLEBAR_HTML +
    '<div id="pc-upd-banner"></div>' +
    '<div class="pc-tabs"><div class="pc-tabscroll">' + TABBAR_HTML +
    '</div><div class="pc-tabpanes"><div class="pc-pane" role="tabpanel" tabindex="0">' +
    inner + PC_MODE_CARD_HTML + PC_GROUP_CARD_HTML + PC_CHAT_CARD_HTML + PC_DASHCAM_CARD_HTML +
    PC_UPDATE_CARD_HTML + PC_CFG_CARD_HTML +
    '</div></div></div></div>';
}

/** 标题栏钻石胶囊填最坏情况文案（真实运行期由 Diamond 状态渲染） */
function fillHeader(doc, panel) {
  const gem = panel.querySelector('#pc-gem');
  if (gem) {
    gem.textContent = '钻石：9999999';
    gem.title = '当前余额 9999999 + 背包钻石道具 0';
  }
}

/** 与 index.js syncPanelSize() 同口径：按面板实际宽度写 data-size */
function sizeOf(panel) {
  const w = panel.offsetWidth;
  if (!w) return '';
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
  const pr = panel.getBoundingClientRect();
  const titleEl = tb.querySelector('.pc-tb-title');
  const titleRect = titleEl ? titleEl.getBoundingClientRect() : { width: 0, left: 0, right: 0 };
  const titleCs = titleEl ? doc.defaultView.getComputedStyle(titleEl) : {};
  const titleVisible = !!titleEl && titleCs.display !== 'none' && titleCs.visibility !== 'hidden' &&
    titleRect.width > 0 && titleRect.left >= tr.left - 0.5 && titleRect.right <= tr.right + 0.5;
  const logoEl = tb.querySelector('.pc-tb-logo');
  const subEl = tb.querySelector('.pc-sub');
  const theme = tb.querySelector('#pc-theme');
  const close = tb.querySelector('#pc-winclose');
  const gem = tb.querySelector('#pc-gem');
  const gemRect = gem ? gem.getBoundingClientRect() : { width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 };
  const gemCs = gem ? doc.defaultView.getComputedStyle(gem) : {};
  const gemVisible = !!gem && gemCs.display !== 'none' && gemCs.visibility !== 'hidden' &&
    parseFloat(gemCs.opacity || '1') > 0 && gemRect.width > 0 && gemRect.height > 0 &&
    gemRect.left >= tr.left - 0.5 && gemRect.right <= tr.right + 0.5 &&
    gemRect.top >= tr.top - 0.5 && gemRect.bottom <= tr.bottom + 0.5 &&
    gemRect.left >= pr.left - 0.5 && gemRect.right <= pr.right + 0.5;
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
  const seq = [titleEl, gem, theme, close].map((el) => (el ? el.getBoundingClientRect() : null));
  const order = seq.every((r, i) => {
    if (i === 0 || !r || !seq[i - 1]) return true;
    return seq[i - 1].right <= r.left + 1;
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
    gemVisible,
    gemClipped: !!gem && gem.scrollWidth > gem.clientWidth + 1,
    bleed: bleed.slice(0, 3),
  };
}

function measureCombat(doc, panel) {
  const pr = panel.getBoundingClientRect();
  const card = panel.querySelector('.pc-modecard');
  const cb = panel.querySelector('#pc-combat');
  if (!card || !cb) return { visible: false, over: 0 };
  const r = cb.getBoundingClientRect();
  const cs = doc.defaultView.getComputedStyle(cb);
  const visible =
    cs.display !== 'none' &&
    cs.visibility !== 'hidden' &&
    r.width >= 12 &&
    r.height >= 12 &&
    r.left >= pr.left - 0.5 &&
    r.right <= pr.right + 0.5;
  return { visible, over: Math.max(0, card.scrollWidth - card.clientWidth) };
}

function measureControls(doc, panel) {
  const base = parseFloat(doc.defaultView.getComputedStyle(panel).fontSize) || 0;
  const list = panel.querySelectorAll(
    'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]),select,textarea',
  );
  let min = 99;
  let max = 0;
  let count = 0;
  const bad = [];
  list.forEach((el) => {
    const cs = doc.defaultView.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const fs = parseFloat(cs.fontSize) || 0;
    count++;
    if (fs < min) min = fs;
    if (fs > max) max = fs;
    if (fs > 14.5) {
      const tag = el.id || (typeof el.className === 'string' && el.className) || el.tagName;
      bad.push(String(tag).slice(0, 24) + ':' + fs);
    }
  });
  return { base, count, min: count ? min : 0, max, bad };
}

function measureLayout(doc, panel, size) {
  const out = {};
  const tabs = panel.querySelector('.pc-tabs');
  const tabbar = panel.querySelector('.pc-tabbar');
  out.tabsDir = tabs ? doc.defaultView.getComputedStyle(tabs).flexDirection : '';
  out.tabbarDir = tabbar ? doc.defaultView.getComputedStyle(tabbar).flexDirection : '';
  out.tabbarOver = tabbar ? Math.max(0, tabbar.scrollWidth - tabbar.clientWidth) : 0;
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
  const tcount = panel.querySelector('.pc-tcount');
  out.tcountDisplay = tcount ? doc.defaultView.getComputedStyle(tcount).display : '';
  const gcount = panel.querySelector('.pc-gcount');
  if (gcount) {
    const r = gcount.getBoundingClientRect();
    const cs = doc.defaultView.getComputedStyle(gcount);
    out.gcountVisible =
      cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    out.gcountOver = Math.max(0, gcount.scrollWidth - gcount.clientWidth);
  } else {
    out.gcountVisible = false;
    out.gcountOver = 0;
  }
  return out;
}

function checkHeader(size, header, fails) {
  if (!header) {
    fails.push('missing-header');
    return;
  }
  if (header.w < 71.5) fails.push('titleW=' + header.w);
  if (!header.visible) fails.push('title-hidden');
  if (header.clipped) fails.push('title-clipped');
  if (header.over > 1) fails.push('titlebarOver+' + header.over);
  if (!header.theme.ok) fails.push('theme-invisible');
  if (!header.close.ok) fails.push('close-invisible');
  if (!header.order) fails.push('tools-overlap');
  if (!header.gemVisible) fails.push('gem-invisible');
  if (header.gemClipped) fails.push('gem-clipped');
  if (header.bleed.length) fails.push('headerBleed+' + header.bleed[0].over);
  const narrow = size === 'xs' || size === 'sm';
  if (narrow && header.sub !== 'none') fails.push('sub-visible');
  if (!narrow && header.sub === 'none') fails.push('sub-hidden');
  if (header.logo !== 'none') fails.push('logo=' + header.logo);
}

function checkLayout(size, layout, fails) {
  const narrow = size === 'xs' || size === 'sm' || size === 'md';
  const wantTabs = narrow ? 'column' : 'row';
  if (layout.tabsDir && layout.tabsDir !== wantTabs) fails.push('tabsDir=' + layout.tabsDir);
  const wantTabbar = narrow ? 'row' : 'column';
  if (layout.tabbarDir && layout.tabbarDir !== wantTabbar) {
    fails.push('tabbarDir=' + layout.tabbarDir);
  }
  if (!narrow && layout.tabbarOver > 1) fails.push('tabbarOver+' + layout.tabbarOver);
  if (layout.paneOver > 1) fails.push('paneOver+' + layout.paneOver);
  if (layout.gridCols != null) {
    const wantCols = 1;
    if (layout.gridCols !== wantCols) fails.push('gridCols=' + layout.gridCols);
  }
  const hideCount = size === 'xs' || size === 'sm';
  if (layout.tcountDisplay) {
    if (hideCount && layout.tcountDisplay !== 'none') fails.push('tcount-visible');
    if (!hideCount && layout.tcountDisplay === 'none') fails.push('tcount-hidden');
  }
  if (!layout.gcountVisible) fails.push('gcount-invisible');
  if (layout.gcountOver > 1) fails.push('gcountOver+' + layout.gcountOver);
}

/** 单个用例的宽度体检：返回失败项、告警项与关键量值 */
function measure(doc) {
  const panel = doc.querySelector('.pc-panel');
  const size = sizeOf(panel);
  panel.dataset.size = size;
  fillHeader(doc, panel);
  const pr = panel.getBoundingClientRect();
  const out = {
    size,
    panelOver: Math.max(0, panel.scrollWidth - panel.clientWidth),
    bodyOver: [],
    sysOver: null,
    bleed: [],
    trunc: [],
    header: measureHeader(doc, panel),
    combat: measureCombat(doc, panel),
    ctrl: measureControls(doc, panel),
    layout: measureLayout(doc, panel, size),
  };
  const sysActs = panel.querySelector('.pc-upd-btns');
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
    if (el.closest('.pc-titlebar')) return; // 标题栏内省略（如副标/钻石）由 header 检查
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
  if (!out.combat.visible) fails.push('combat-invisible');
  if (out.combat.over > 1) fails.push('combatOver+' + out.combat.over);
  if (out.ctrl.bad.length) fails.push('ctrlFont+' + out.ctrl.bad.join(','));
  if (out.ctrl.base < 11.5 || out.ctrl.base > 13.5) fails.push('baseFont=' + out.ctrl.base);
  const hardTrunc = out.trunc.filter((t) => !t.title);
  if (hardTrunc.length) fails.push('无title截断:' + hardTrunc.map((t) => '『' + t.text + '』').join(''));
  checkHeader(size, out.header, fails);
  checkLayout(size, out.layout, fails);
  out.fails = fails;
  out.warns = out.trunc.filter((t) => t.title).map((t) => '『' + t.text + '』').join('');
  return out;
}

const flat = [];
const frames = document.getElementById('frames');
function runCase(kind, name, w, fx, h) {
  const holder = document.createElement('div');
  holder.className = 'row';
  const height = h || (w >= 1000 ? 760 : 640);
  if (!CHECK) {
    holder.innerHTML = '<h3>' + name + ' @' + w + '×' + height + '</h3>';
  }
  const f = document.createElement('iframe');
  f.width = w;
  f.height = height;
  holder.appendChild(f);
  frames.appendChild(holder);
  const d = f.contentDocument;
  d.open();
  d.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>' + CSS + '</style></head><body style="margin:0;background:#1a2030">' + shellHTML(fx) + '</body></html>');
  d.close();
  const m = measure(d);
  flat.push({
    kind, name, width: w, height, size: m.size,
    panelOver: m.panelOver, bodyOver: m.bodyOver, bleed: m.bleed, trunc: m.trunc,
    header: m.header, combat: m.combat, ctrl: m.ctrl, layout: m.layout,
    fails: m.fails, warns: m.warns,
  });
  if (CHECK) holder.remove();
}

for (const w of WIDTHS) {
  for (const fx of FIXTURES) runCase('fixture', fx.name, w, fx);
}
for (const w of PROBE_WIDTHS) runCase('probe', PROBE_NAME, w, null);
for (const [w, h] of LANDSCAPE_VIEWPORTS) runCase('landscape', PROBE_NAME, w, null, h);

const fails = flat.filter((x) => x.fails.length).map((x) => ({
  kind: x.kind, name: x.name, width: x.width, size: x.size, fails: x.fails,
}));
const warns = flat.filter((x) => x.warns).map((x) => ({
  kind: x.kind, name: x.name, width: x.width, size: x.size, warns: x.warns,
}));
const summary = { total: flat.length, fail: fails.length, warn: warns.length };
window.__AUDIT__ = { summary, fails, warns, results: flat };

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const lines = [];
lines.push('<h2>' + summary.total + ' 个用例：' +
  (summary.fail ? '<span class="bad">' + summary.fail + ' FAIL</span>' : '<span class="ok">0 FAIL</span>') +
  (summary.warn ? '  <span class="warn">' + summary.warn + ' 项截断(有 title)</span>' : '') + '</h2>');
fails.forEach((x) => {
  lines.push('<pre class="bad">FAIL  [@' + x.width + ' ' + x.size + '] ' + esc(x.name) + '  ' +
    esc(x.fails.join(' / ')) + '</pre>');
});
warns.forEach((x) => {
  lines.push('<pre class="warn">WARN  [@' + x.width + ' ' + x.size + '] ' + esc(x.name) + '  ' +
    esc(x.warns) + '</pre>');
});
document.getElementById('report').innerHTML =
  '<h1>pocketcc UI 响应式审计（统一骨架：' + FIXTURES.length + ' 个夹具 × ' + WIDTHS.length + ' 档视口 + ' +
  PROBE_WIDTHS.length + ' 档边界探针 + ' + LANDSCAPE_VIEWPORTS.length + ' 档横屏探针）</h1>' +
  '<div>判据：面板/卡片横向溢出、标题栏/战斗模式卡可见性、控件字号受控、TAB/组计数显隐、' +
  '无 title 的硬截断、容器档位布局方向不符 = FAIL；有 title 的截断 = WARN（触屏仍不可达，建议修）。' +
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
    console.log('FAIL [@' + f.width + ' ' + f.size + '] ' + f.name + ': ' + f.fails.join(' / '));
  }
  if (data.fails.length) process.exit(1);
  console.log(
    'UI 响应式审计通过（标题栏/钻石胶囊、控件字号、计数显隐、溢出、截断、容器档位全部满足）',
  );
  process.exit(0);
}

const fixtures = loadFixtures();
const check = process.argv.includes('--check');
const page = buildPage({
  fixtures,
  css: PANEL_CSS,
  titlebarHtml: TITLEBAR_HTML,
  tabbarHtml: TABBAR_HTML,
  modeCardHtml: PC_MODE_CARD_HTML,
  groupCardHtml: PC_GROUP_CARD_HTML,
  dashcamCardHtml: PC_DASHCAM_CARD_HTML,
  chatCardHtml: PC_CHAT_CARD_HTML,
  updateCardHtml: PC_UPDATE_CARD_HTML,
  cfgCardHtml: PC_CFG_CARD_HTML,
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
    '页面汇总统一骨架在多视口下的溢出、标题栏可见性、控件字号与容器档位；CI 闸门用 node scripts/ui-audit.mjs --check。',
  );
});
