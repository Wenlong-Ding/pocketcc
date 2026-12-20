// 面板标题渲染回归：PC 退回主干骨架（h3 标题 + 世界/钻石行），不渲染旧标题栏与 LOGO；
// 手机旧版保留标题栏（品牌 LOGO 随之隐藏，不出现 pc-tb-logo）；LOGO 资源本身仍为有效 PNG data URI。
import { test } from 'node:test';
import assert from 'node:assert/strict';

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

test('PC 主干骨架：h3 标题，不渲染标题栏 LOGO', () => {
  const html = buildPanelHTML();
  assert.match(html, /<h3>口袋控制中心<span class="pc-sub">POCKETCC<\/span><\/h3>/);
  assert.ok(!html.includes('pc-titlebar'), 'PC 不再渲染旧版标题栏');
  assert.ok(!html.includes('pc-tb-logo'), 'PC 不渲染 LOGO 图片');
  assert.ok(!html.includes(PANEL_LOGO_DATA_URI), 'LOGO data URI 不应进入 PC 面板 DOM');
});

test('手机旧版标题栏保留，不显示 LOGO', () => {
  const legacy = buildPanelHTML(true);
  assert.ok(legacy.includes('class="pc-titlebar"'));
  assert.ok(legacy.includes('pc-tb-title'));
  assert.ok(!legacy.includes('pc-tb-logo'), '旧版标题栏不应出现 LOGO');
});
