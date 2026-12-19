// 桌面端菜单窗口 LOGO 回归：标题栏最左侧渲染品牌图标（data URI 内联，远程体 MAIN world 无扩展资源可引），
// 手机旧版标题栏保持原样不加 LOGO。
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

test('桌面端菜单窗口：标题栏最左侧是 LOGO，紧跟标题文字', () => {
  const html = buildPanelHTML();
  assert.match(
    html,
    /<div class="pc-titlebar">\s*<img class="pc-tb-logo" src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="" draggable="false">\s*<div class="pc-tb-title">口袋控制中心<span class="pc-sub">POCKETCC<\/span><\/div>/,
  );
});

test('手机旧版标题栏保持原样，不加 LOGO', () => {
  const legacy = buildPanelHTML(true);
  assert.ok(!legacy.includes('pc-tb-logo'), '旧版标题栏不应出现 LOGO');
});
