// 面板标题栏拖拽回归：位置钳制纯函数 + 桌面 left/top 与手机旧版视觉锚点两种模式 + 样式/接线静态契约。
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

const { clampPanelPos } = await import('../../../extension/src/core/ui/icon-pos.js');
const { installPanelDrag } = await import('../../../extension/src/core/ui/panel-drag.js');

const VIEWPORT = { x: 0, y: 0, w: 1920, h: 1080 };
const PANEL = { w: 1000, h: 700 };

/** 记录事件监听的假标题栏 */
function makeTitlebar() {
  const handlers = new Map();
  return {
    addEventListener(type, fn) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(fn);
    },
    dispatch(type, evt) {
      for (const fn of handlers.get(type) || []) fn(evt);
    },
    setPointerCapture() {},
    releasePointerCapture() {},
  };
}

/** 构造最小面板 DOM 桩：只提供 panel-drag 真正读取/写入的属性 */
function makePanel({ rect, width = 400, height = 300 }) {
  const classes = new Set();
  const titlebar = makeTitlebar();
  return {
    titlebar,
    panel: {
      hidden: false,
      offsetWidth: width,
      offsetHeight: height,
      style: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      querySelector: (sel) => (sel === '.pc-titlebar' ? titlebar : null),
      getBoundingClientRect: () => ({
        left: rect.x,
        top: rect.y,
        right: rect.x + width,
        bottom: rect.y + height,
      }),
    },
  };
}

/** 构造 pointer 事件桩 */
function pointerEvt(x, y, extra = {}) {
  return {
    pointerId: 7,
    button: 0,
    isPrimary: true,
    pointerType: 'mouse',
    clientX: x,
    clientY: y,
    target: null,
    preventDefault() {},
    ...extra,
  };
}

test('clampPanelPos：视口内保留原位置，越界夹回 8px 边距', () => {
  assert.deepEqual(clampPanelPos({ x: 100, y: 120 }, PANEL, VIEWPORT), { x: 100, y: 120 });
  assert.deepEqual(clampPanelPos({ x: -50, y: -40 }, PANEL, VIEWPORT), { x: 8, y: 8 });
  assert.deepEqual(clampPanelPos({ x: 5000, y: 4000 }, PANEL, VIEWPORT), {
    x: 1920 - 1000 - 8,
    y: 1080 - 700 - 8,
  });
});

test('clampPanelPos：带 visualViewport 偏移时按偏移后视口钳制', () => {
  const vp = { x: 30, y: 40, w: 800, h: 600 };
  const size = { w: 500, h: 400 };
  assert.deepEqual(clampPanelPos({ x: 0, y: 0 }, size, vp), { x: 38, y: 48 });
  assert.deepEqual(clampPanelPos({ x: 900, y: 900 }, size, vp), { x: 322, y: 232 });
});

test('clampPanelPos：面板大于视口时退化为视口居中', () => {
  const pos = clampPanelPos({ x: 0, y: 0 }, { w: 1200, h: 900 }, { x: 10, y: 20, w: 1000, h: 700 });
  assert.deepEqual(pos, { x: -90, y: -80 });
});

test('桌面模式：标题栏拖动写 left/top、切 moved 态，视口变化重新钳制', () => {
  let vp = { x: 0, y: 0, w: 1000, h: 800 };
  const { panel, titlebar } = makePanel({ rect: { x: 100, y: 80 } });
  const drag = installPanelDrag(panel, { viewport: () => vp });
  assert.equal(drag.moved(), false);
  assert.equal(panel.style.left, undefined);

  titlebar.dispatch('pointerdown', pointerEvt(120, 90));
  titlebar.dispatch('pointermove', pointerEvt(121, 91)); // 小于 3px 阈值不起拖
  assert.equal(drag.moved(), false);
  assert.equal(panel.style.left, undefined);

  titlebar.dispatch('pointermove', pointerEvt(150, 130));
  assert.equal(drag.moved(), true);
  assert.equal(panel.style.left, '130px');
  assert.equal(panel.style.top, '120px');
  assert.equal(panel.classList.contains('pc-panel-moved'), true);
  assert.equal(panel.classList.contains('pc-panel-dragging'), true);

  titlebar.dispatch('pointermove', pointerEvt(5000, 4000)); // 越界夹回 8px 边距
  assert.equal(panel.style.left, '592px'); // 1000 - 400 - 8
  assert.equal(panel.style.top, '492px'); // 800 - 300 - 8

  titlebar.dispatch('pointerup', pointerEvt(5000, 4000));
  assert.equal(panel.classList.contains('pc-panel-dragging'), false);

  vp = { x: 0, y: 0, w: 600, h: 500 };
  drag.apply();
  assert.equal(panel.style.left, '192px'); // 600 - 400 - 8
  assert.equal(panel.style.top, '192px'); // 500 - 300 - 8
});

test('标题栏上的按钮等交互控件不触发拖动', () => {
  const { panel, titlebar } = makePanel({ rect: { x: 100, y: 80 } });
  const drag = installPanelDrag(panel, { viewport: () => VIEWPORT });
  const btn = { closest: () => ({ tagName: 'BUTTON' }) };
  titlebar.dispatch('pointerdown', pointerEvt(120, 90, { target: btn }));
  titlebar.dispatch('pointermove', pointerEvt(240, 210));
  assert.equal(drag.moved(), false);
  assert.equal(panel.style.left, undefined);
});

test('锚点模式（手机旧版）：按视觉锚点与缩放尺寸拖动、钳制，apply 以锚点现值为准', () => {
  const { panel, titlebar } = makePanel({ rect: { x: 100, y: 80 }, width: 400, height: 300 });
  let anchor = { x: 100, y: 80 };
  const writes = [];
  const drag = installPanelDrag(panel, {
    viewport: () => ({ x: 0, y: 0, w: 700, h: 600 }),
    anchor: {
      read: () => anchor,
      write: (pos) => {
        writes.push(pos);
        anchor = { ...pos };
      },
      zoom: () => 0.5, // 视觉尺寸 200×150
    },
  });

  titlebar.dispatch('pointerdown', pointerEvt(110, 90, { pointerType: 'touch' }));
  titlebar.dispatch('pointermove', pointerEvt(115, 95, { pointerType: 'touch' })); // ~7.07px < 8px 触控阈值
  assert.equal(drag.moved(), false);
  assert.equal(writes.length, 0);

  titlebar.dispatch('pointermove', pointerEvt(140, 120, { pointerType: 'touch' }));
  assert.equal(drag.moved(), true);
  assert.deepEqual(anchor, { x: 130, y: 110 });
  assert.equal(writes.length, 1);
  assert.equal(panel.classList.contains('pc-panel-moved'), false);
  assert.equal(panel.classList.contains('pc-panel-dragging'), true);

  titlebar.dispatch('pointermove', pointerEvt(5000, 4000, { pointerType: 'touch' }));
  assert.deepEqual(anchor, { x: 492, y: 442 }); // 700-200-8, 600-150-8
  titlebar.dispatch('pointerup', pointerEvt(5000, 4000, { pointerType: 'touch' }));
  assert.equal(panel.classList.contains('pc-panel-dragging'), false);

  // 外部（如 ResizeObserver 的 clampPanelAnchor）更新锚点后，apply 读取锚点现值重新钳制
  anchor = { x: 600, y: 500 };
  drag.apply();
  assert.deepEqual(anchor, { x: 492, y: 442 });
});

test('标题栏拖拽样式与双端接线存在', () => {
  const css = readFileSync(
    new URL('../../../extension/src/core/ui/panel-css.js', import.meta.url),
    'utf8',
  );
  const index = readFileSync(
    new URL('../../../extension/src/core/ui/index.js', import.meta.url),
    'utf8',
  );
  const drag = readFileSync(
    new URL('../../../extension/src/core/ui/panel-drag.js', import.meta.url),
    'utf8',
  );
  assert.match(css, /\.pc-titlebar\{[^}]*cursor:move;touch-action:none;\}/);
  assert.doesNotMatch(
    css,
    /\.pc-panel:not\(\.pc-legacy\)\{inset:0;margin:auto;\}/,
    'PC 不再用 CSS 居中定位',
  );
  assert.doesNotMatch(
    css,
    /\.pc-panel:not\(\.pc-legacy\)\.pc-panel-moved\{/,
    '不再需要切 moved 态重置居中',
  );
  assert.match(css, /\.pc-panel\.pc-panel-dragging \.pc-titlebar\{cursor:grabbing;\}/);
  assert.doesNotMatch(css, /\.pc-panel\.pc-legacy \.pc-titlebar\{cursor:default/);
  assert.match(drag, /titlebar\.addEventListener\('pointerdown'/);
  assert.match(drag, /titlebar\.addEventListener\('pointermove'/);
  assert.match(drag, /titlebar\.addEventListener\('lostpointercapture'/);
  assert.match(drag, /clampPanelPos\(/);
  assert.match(drag, /anchor\.read\(\)/);
  assert.match(drag, /anchor\.write\(pos\)/);
  assert.match(index, /import \{ installPanelDrag \} from '\.\/panel-drag\.js';/);
  assert.match(index, /const panelDrag = installPanelDrag\(panel, \{/);
  assert.match(
    index,
    /anchor: \{[\s\S]*read: \(\) => panelAnchor,[\s\S]*panelAnchor = \{ x: p\.x, y: p\.y \};[\s\S]*applyPanelAnchor\(\);[\s\S]*zoom: panelZoom,/,
  );
  assert.doesNotMatch(index, /anchor: legacyUI\s*\?/, '两壳统一走视觉锚点模式');
  // 两壳统一：面板跟随浮动图标（未拖动时重锚 placePanel，手动拖动后仅钳边）
  assert.match(
    index,
    /new ResizeObserver\(\(\) => \{[\s\S]*syncPanelSize\(\);[\s\S]*if \(panelDrag\.moved\(\)\) panelDrag\.apply\(\);\s*else placePanel\(\);\s*syncTabMore\(\);/,
    '内容高度变化后未拖动面板应重新锚定浮动图标',
  );
  assert.match(
    index,
    /function openPanel\(\) \{\s*panel\.hidden = false;[\s\S]*?syncPanelSize\(\);\s*if \(panelDrag\.moved\(\)\) panelDrag\.apply\(\);\s*else placePanel\(\);/,
    '展开面板默认重新锚定当前浮动图标位置',
  );
  assert.match(
    index,
    /if \(!panel\.hidden && !panelDrag\.moved\(\)\) placePanel\(\);/,
    '拖动图标时未拖动面板应跟随重锚',
  );
  assert.ok(
    (index.match(/if \(panelDrag\.moved\(\)\) panelDrag\.apply\(\);\s*else placePanel\(\);/g) || [])
      .length >= 2,
    '窗口尺寸变化也应重锚图标',
  );
});
