// 预设队列视图纯渲染：环语义、角标扇形与 +N、多队列选择气泡、补员计划气泡。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ringView,
  itemAria,
  marchBadgesHtml,
  renderMarchChoiceHtml,
  renderPlanHtml,
} from '../../extension/src/feats/battle/war-dock/preset/view.js';

test('ringView：未就绪/空编队/占比档位与缺口角标', () => {
  assert.equal(ringView({ ready: false }).title, '预设编队数据同步中');
  const empty = ringView({ ready: true, target: 0, covered: 0, marches: [] });
  assert.equal(empty.title, '空编队');
  const emptyMid = ringView({ ready: true, target: 0, covered: 0, marches: [{ id: 'm1' }] });
  assert.match(emptyMid.title, /行军中 1 支/);

  const full = ringView({ ready: true, target: 100, covered: 100, marches: [] });
  assert.equal(full.ratio, 1);
  assert.equal(full.color, '#8fd14f');
  assert.equal(full.badgeText, '');
  const mid = ringView({ ready: true, target: 100, covered: 50, marches: [] });
  assert.equal(mid.color, '#ffcc55');
  assert.equal(mid.badgeText, '缺50');
  assert.equal(mid.badgeClass, 'badge txt gap');
  const low = ringView({ ready: true, target: 100, covered: 49, marches: [] });
  assert.equal(low.color, '#ff6b5e');
  assert.match(low.title, /缺 51/);

  const marching = ringView({
    ready: true,
    marching: true,
    target: 100,
    covered: 99,
    marches: [{ id: 'm1' }],
  });
  assert.equal(marching.badgeText, '缺1');
  assert.match(marching.title, /行军 99\/100（99%） · 缺 1 · 行军中 1 支/);
});

test('ringView：英雄不齐并入标题（坞内改置灰，不再出角标），环改中性灰', () => {
  const full = ringView({ ready: true, target: 100, covered: 100, marches: [], heroMissing: 2 });
  assert.match(full.title, /可派 100\/100（100%） · 英雄不齐：2 名不在可派名单/);
  assert.equal(full.badgeText, '');
  assert.equal(full.color, '#8b98a4');
  const marching = ringView({
    ready: true,
    marching: true,
    target: 100,
    covered: 100,
    marches: [{ id: 'm1' }],
    heroMissing: 2,
  });
  assert.equal(marching.color, '#8fd14f');
  const nothing = ringView({ ready: true, target: 100, covered: 100, marches: [] });
  assert.match(nothing.title, /可派 100\/100（100%）$/);
  assert.equal(nothing.color, '#8fd14f');
  const empty = ringView({ ready: true, target: 0, covered: 0, marches: [], heroMissing: 1 });
  assert.match(empty.title, /空编队 · 英雄不齐：1 名不在可派名单/);
  assert.equal(ringView({ ready: false, heroMissing: 3 }).title, '预设编队数据同步中');
});

test('itemAria：未就绪/空编队/含缺口与行军语义', () => {
  assert.equal(itemAria({ name: '编队1', ready: false }), '编队1（预设编队数据同步中）');
  assert.equal(itemAria({ name: '编队1', ready: true, target: 0 }), '编队1（空编队）');
  assert.equal(
    itemAria({
      name: '编队1',
      ready: true,
      target: 100,
      covered: 70,
      gap: 30,
      marches: [{ id: 'a' }, { id: 'b' }],
    }),
    '编队1（可派 70/100，缺 30，行军中 2 支）',
  );
  assert.equal(
    itemAria({
      name: '编队1',
      ready: true,
      marching: true,
      target: 100,
      covered: 99,
      gap: 1,
      marches: [{ id: 'a' }],
    }),
    '编队1（行军 99/100，缺 1，行军中 1 支）',
  );
  assert.equal(
    itemAria({ name: '编队1', ready: true, target: 100, covered: 100, gap: 0, heroMissing: 2 }),
    '编队1（可派 100/100，英雄不齐 2 名）',
  );
  assert.equal(
    itemAria({ name: '编队1', ready: true, target: 0, heroMissing: 1 }),
    '编队1（空编队，英雄不齐 1 名）',
  );
});

test('marchBadgesHtml：最多 3 个扇形角标，超出追加 +N；无行军返回空串', () => {
  assert.equal(marchBadgesHtml({ marches: [] }), '');
  const list = [
    { id: 'm1', st: 1, tx: 10, ty: 20 },
    { id: 'm2', st: 3, tx: 30, ty: 40 },
    { id: 'm3', st: 2, tx: 50, ty: 60 },
    { id: 'm4', st: 1, tx: 70, ty: 80 },
    { id: 'm5', st: 1, tx: 90, ty: 100 },
  ];
  const html = marchBadgesHtml({ marches: list });
  assert.match(html, /class="badge march fan f0" data-march-id="m1"/);
  assert.match(html, /class="badge march fan f1" data-march-id="m2"/);
  assert.match(html, /class="badge march fan f2" data-march-id="m3"/);
  assert.equal(html.includes('data-march-id="m4"'), false);
  assert.match(html, /class="badge march more" data-march-more="1"[^>]*>\+2</);
  assert.match(html, /队列 · 前往 \(10,20\)/);
  assert.match(html, /队列 · 返回 \(30,40\)/);
  assert.match(html, /队列 · 驻留 \(50,60\)/);
  const two = marchBadgesHtml({ marches: list.slice(0, 2) });
  assert.equal(two.includes('data-march-more'), false);
});

test('renderMarchChoiceHtml：列出行军队列按钮与关闭', () => {
  const html = renderMarchChoiceHtml({
    name: '编队2',
    marches: [
      { id: 'm1', st: 1, tx: 10, ty: 20 },
      { id: 'm2', st: 3, tx: 30, ty: 40 },
    ],
  });
  assert.match(html, /编队2 · 出行队列/);
  assert.match(html, /2 支/);
  assert.match(html, /data-march-id="m1"/);
  assert.match(html, /队列 1<\/span><span class="ms">前往 \(10, 20\)/);
  assert.match(html, /队列 2<\/span><span class="ms">返回 \(30, 40\)/);
  assert.match(html, /class="close">关闭<\/button>/);
  assert.equal(html.includes('<kbd'), false);
  assert.equal(html.includes('Esc'), false);
});

test('renderPlanHtml：按兵种列采用渠道、未采用折叠，执行态按钮切换', () => {
  const plan = {
    kind: 'presetQueue',
    name: '编队1',
    target: 100,
    counters: { combat: 60, gap: 40, need: 40, producing: 0 },
    items: [
      {
        armyId: 10,
        name: '坦克',
        iconPath: 'p10',
        gap: 40,
        plan: {
          channels: [
            { key: 'train', label: '训练', status: 'use', take: 40 },
            { key: 'merge', label: '合兵', status: 'skip', reason: '无库存' },
          ],
        },
      },
    ],
    notes: ['说明一'],
  };
  const idle = renderPlanHtml({ plan, exec: { canExec: true, pending: false } });
  assert.match(idle, /补员计划 · 编队1/);
  assert.match(idle, /可派 60 \/ 目标 100 · 缺口 40（排产 40）/);
  assert.match(idle, /坦克/);
  assert.match(idle, /缺 40/);
  assert.match(idle, /训练<\/span><span class="take">\+40</);
  // 该兵种本轮补完仍有缺口：数量标注 /轮（逐轮独占，后续接力继续）
  const relay = renderPlanHtml({
    plan: {
      kind: 'presetQueue',
      name: '编队1',
      target: 294,
      counters: { combat: 273, gap: 21, need: 21, producing: 0 },
      items: [
        {
          armyId: 10,
          name: '坦克',
          gap: 21,
          plan: {
            channels: [{ key: 'train', label: '训练', status: 'use', take: 2 }],
            summary: { covered: 2, stillGap: 19 },
          },
        },
      ],
      notes: [],
    },
    exec: { canExec: true, pending: false },
  });
  assert.match(relay, /训练<\/span><span class="take">\+2\/轮</);
  assert.match(idle, /未采用 1 项/);
  assert.match(idle, /无库存/);
  assert.match(idle, /data-exec="1">执行补员<kbd class="kbd">Y<\/kbd></);
  assert.equal(idle.includes('data-stop'), false);
  assert.equal(idle.includes('Esc'), false);
  assert.equal(idle.includes('关闭<kbd class="kbd">'), false);

  const marchIdle = renderPlanHtml({
    plan: Object.assign({}, plan, { marching: true }),
    exec: { canExec: true, pending: false },
  });
  assert.match(marchIdle, /行军 60 \/ 出征 100 · 缺口 40（排产 40）/);

  const pending = renderPlanHtml({ plan, exec: { canExec: false, pending: true } });
  assert.match(pending, /执行中（可中断）/);
  assert.match(pending, /data-stop="1">中断<kbd class="kbd">Y<\/kbd></);
  assert.equal(pending.includes('Esc'), false);
  assert.equal(pending.includes('data-exec'), false);

  const noExec = renderPlanHtml({ plan, exec: { canExec: false, pending: false } });
  assert.equal(noExec.includes('data-exec'), false);
  assert.equal(noExec.includes('data-stop'), false);
  assert.match(noExec, /当前无可执行补员渠道/);
  assert.match(noExec, /class="close">关闭<\/button>/);
  assert.equal(noExec.includes('<kbd'), false);
  assert.equal(noExec.includes('Esc'), false);
});

test('renderPlanHtml：执行中渲染进度条与阶段文案（.prog/.progtxt 供原位刷新）', () => {
  const plan = {
    kind: 'presetQueue',
    name: '编队1',
    target: 100,
    counters: { combat: 60, gap: 40, need: 40, producing: 0 },
    items: [
      {
        armyId: 10,
        name: '坦克',
        gap: 40,
        plan: { channels: [{ key: 'train', label: '训练', status: 'use', take: 40 }] },
      },
    ],
  };
  const html = renderPlanHtml({
    plan,
    exec: {
      canExec: false,
      pending: true,
      progress: { need: 40, done: 20, round: 1, stage: '训练中' },
    },
  });
  assert.match(html, /class="prog" role="progressbar"[^>]*aria-valuenow="50"/);
  assert.match(html, /<div class="progtxt">训练中 · 20\/40 · 50%<\/div>/);
  assert.match(html, /data-stop="1">中断/);
  assert.match(html, /执行中（可中断）/);

  const idle = renderPlanHtml({ plan, exec: { canExec: true, pending: false } });
  assert.equal(idle.includes('role="progressbar"'), false);
  assert.equal(idle.includes('progtxt'), false);
});

test('renderPlanHtml：英雄不齐提示行（有缺口随计划、无缺口改为待英雄归队）', () => {
  const plan = {
    kind: 'presetQueue',
    name: '编队1',
    target: 100,
    heroMissing: 2,
    counters: { combat: 100, gap: 0, need: 0, producing: 0 },
    items: [],
  };
  const html = renderPlanHtml({ plan, exec: { canExec: false, pending: false } });
  assert.match(html, /兵员已齐 · 待英雄归队/);
  assert.match(html, /英雄不齐 · 2 名不在可派名单（出征前需全部归队）/);

  const gapped = renderPlanHtml({
    plan: Object.assign({}, plan, { counters: { combat: 60, gap: 40, need: 40, producing: 0 } }),
    exec: { canExec: true, pending: false },
  });
  assert.match(gapped, /英雄不齐 · 2 名不在可派名单/);

  const none = renderPlanHtml({
    plan: Object.assign({}, plan, { heroMissing: 0 }),
    exec: { canExec: false, pending: false },
  });
  assert.equal(none.includes('herowarn'), false);
  assert.match(none, /已满足编队需求/);
});
