// 面板标题栏回归：PC 与移动端统一单一骨架（标题栏含标题、钻石胶囊、主题/收起按钮），
// 不渲染旧 h3 与 LOGO DOM；LOGO 资源本身仍为有效 PNG data URI（仅作为扩展图标等静态资源保留）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { buildPanelHTML } = await import('../../../extension/src/core/ui/panel.js');
const { PANEL_LOGO_DATA_URI } = await import('../../../extension/src/core/ui/logo.js');
const { configs, features } = await import('../../../extension/src/core/registry.js');
for (const f of features()) configs[f.id] = Object.assign({}, f.defaults, { enabled: false });

test('LOGO 资源是有效 PNG data URI', () => {
  const m = PANEL_LOGO_DATA_URI.match(/^data:image\/png;base64,(.+)$/);
  assert.ok(m, 'LOGO 必须内联为 PNG data URI');
  const head = Buffer.from(m[1].slice(0, 16), 'base64');
  assert.deepEqual(
    [...head.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'base64 解码后应是 PNG 文件头',
  );
});

test('统一骨架：标题栏（标题 + 钻石胶囊 + 主题/收起）替代 h3，不渲染 LOGO 图片', () => {
  const html = buildPanelHTML();
  assert.match(
    html,
    /<div class="pc-titlebar">\s*<div class="pc-tb-title">口袋控制中心<span class="pc-sub">POCKETCC<\/span><\/div>\s*<div class="pc-gem" id="pc-gem"><\/div>\s*<div class="pc-tb-tools">/,
  );
  assert.ok(html.includes('id="pc-theme"') && html.includes('id="pc-winclose"'));
  assert.ok(!html.includes('<h3>'), '统一骨架不再渲染旧 PC h3 标题');
  assert.ok(!html.includes('pc-tb-logo'), '标题栏不渲染 LOGO 图片');
  assert.ok(!html.includes(PANEL_LOGO_DATA_URI), 'LOGO data URI 不应进入面板 DOM');
  assert.ok(!html.includes('pc-legacy'), '不再有旧版/PC 双壳标记');
});

test('钻石胶囊位于标题栏，世界态标签与 .pc-headrow 已移除', () => {
  const html = buildPanelHTML();
  const tbStart = html.indexOf('<div class="pc-titlebar">');
  const tbEnd = html.indexOf('<div id="pc-upd-banner">');
  assert.ok(tbStart >= 0 && tbEnd > tbStart, '标题栏后应接更新横幅槽位');
  const titlebar = html.slice(tbStart, tbEnd);
  assert.ok(titlebar.includes('<div class="pc-gem" id="pc-gem"></div>'), '钻石胶囊在标题栏内');
  assert.ok(
    titlebar.indexOf('id="pc-gem"') < titlebar.indexOf('id="pc-theme"') &&
      titlebar.indexOf('id="pc-theme"') < titlebar.indexOf('id="pc-winclose"'),
    '标题栏内顺序为 标题 → 钻石 → 主题 → 收起',
  );
  assert.ok(!html.includes('pc-headrow'), '不再渲染独立状态行');
  assert.ok(!html.includes('pc-world'), '不再渲染世界态（本服常态·大地图）标签');
  const panelSrc = readFileSync(
    new URL('../../../extension/src/core/ui/panel.js', import.meta.url),
    'utf8',
  );
  const indexSrc = readFileSync(
    new URL('../../../extension/src/core/ui/index.js', import.meta.url),
    'utf8',
  );
  assert.ok(!panelSrc.includes('buildWorldStatus'), '面板模块不再保留世界态胶囊构造');
  assert.ok(!indexSrc.includes('pc-world'), 'UI 编排不再查询世界态胶囊');
});
