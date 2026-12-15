// dockslots：预设队列槽位的展示、详情说明与候选行（战字占位 + 编队编号标记、meta 展示）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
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

const { dockslotsType, pickItemHTML } =
  await import('../../../extension/src/core/ui/field-types/dockslots.js');

test('dockslots 预设队列：标题用完整编队名、图标战字占位并叠加编号，详情展示进度条与专用说明', () => {
  const fd = {
    label: '坞槽',
    groups: () => [
      {
        key: 'presetQueue',
        kind: 'presetQueue',
        label: '预设队列',
        items: [
          {
            kind: 'presetQueue',
            ref: 2,
            name: '编队2',
            level: 0,
            iconPath: '',
            meta: '可派 80 / 目标 100 · 缺 20',
          },
        ],
      },
    ],
    metaOf: () => '可派 80 / 目标 100 · 缺 20',
    ringOf: () => ({ cur: 80, goal: 100, tone: 'warn' }),
  };
  const html = dockslotsType.render([{ id: 's1', kind: 'presetQueue', ref: 2, enabled: true }], fd);
  assert.match(html, /aria-label="编队2，1号槽位"/);
  assert.match(html, /class="pc-dthumb" data-ipath="">战</);
  assert.match(html, /class="pc-dpnum" aria-hidden="true">2</);
  assert.match(html, /编队2<\/div>/);
  assert.match(html, /预设队列 · 分组1 · 1号槽/);
  assert.match(html, /可派 80 \/ 目标 100 · 缺 20/);
  assert.match(html, /class="pc-dbar"/);
  assert.match(html, /损坏机甲不在此修复/);
});

test('dockslots 预设队列：候选未命中时回退「编队N」与战字占位，不出现其它类别前缀', () => {
  const fd = {
    label: '坞槽',
    groups: () => [],
    metaOf: () => '',
    ringOf: () => ({ cur: 0, goal: 0, tone: 'off' }),
  };
  const html = dockslotsType.render([{ id: 's1', kind: 'presetQueue', ref: 3, enabled: true }], fd);
  assert.match(html, /aria-label="编队3，1号槽位"/);
  assert.match(html, /class="pc-dpnum" aria-hidden="true">3</);
  assert.equal(html.includes('预设队列 3'), false);
  assert.equal(html.includes('战斗3'), false);
});

test('pickItemHTML 预设队列候选：战字占位 + 编号，meta 渲染为次要信息', () => {
  const html = pickItemHTML(
    'presetQueue:2',
    { kind: 'presetQueue', name: '编队2', level: 0, iconPath: '', meta: '空编队' },
    false,
  );
  assert.match(html, /class="pc-dthumb" data-ipath="">战</);
  assert.match(html, /class="pc-dpnum" aria-hidden="true">2</);
  assert.match(html, /class="pc-dpicknm">编队2</);
  assert.match(html, /<span class="pc-dcmb">空编队<\/span>/);
  assert.match(html, /class="pc-dcheck">\+/);
});

test('pickItemHTML 预设队列候选：有英雄图标时同样使用统一编号徽章', () => {
  const html = pickItemHTML(
    'presetQueue:2',
    {
      kind: 'presetQueue',
      ref: 2,
      name: '编队2',
      iconPath: 'hero.png',
      meta: '可派 80 / 目标 100',
    },
    false,
  );
  assert.match(html, /class="pc-dthumb" data-ipath="hero\.png">战</);
  assert.match(html, /class="pc-dpnum" aria-hidden="true">2</);
});
