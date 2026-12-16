// 机甲环语义：可战满绿、不可战/未开放空灰；出征按血量（未知时满蓝并标注）；损坏按维修冷却倒计时。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isActiveMecha } from '../../extension/src/feats/battle/war-dock/mecha/index.js';
import {
  ringView,
  renderConfirmHtml,
} from '../../extension/src/feats/battle/war-dock/mecha/view.js';

function m(over) {
  return Object.assign(
    { kind: 'mecha', state: 3, hpRatio: -1, cureCd: 0, ringTotal: 0, repairOptions: [] },
    over || {},
  );
}

test('机甲可战：满环绿；不可战/未开放：空灰环（不用满圈冒充正常）', () => {
  const ready = ringView(m({ state: 3 }), 1000);
  assert.equal(ready.ratio, 1);
  assert.equal(ready.color, '#8fd14f');
  for (const state of [2, 1, 0]) {
    const rv = ringView(m({ state }), 1000);
    assert.equal(rv.ratio, 0);
    assert.equal(rv.color, '#9aa4ad');
  }
});

test('机甲出征：环按血量，无血量数据时满蓝并标注未知', () => {
  const hp = ringView(m({ state: 4, hpRatio: 0.4 }), 1000);
  assert.equal(hp.ratio, 0.4);
  assert.equal(hp.color, '#58b0ff');
  assert.equal(hp.title, '出征中 · 血量 40%');
  const unknown = ringView(m({ state: 4, hpRatio: -1 }), 1000);
  assert.equal(unknown.ratio, 1);
  assert.equal(unknown.title, '出征中 · 血量未知');
});

test('机甲损坏：环按维修冷却倒计时递减，可修/无手段切换扳手态', () => {
  const rv = ringView(m({ state: 5, cureCd: 1600, ringTotal: 1200 }), 1000);
  assert.equal(rv.ratio, 0.5);
  assert.equal(rv.color, '#ff8f4d');
  assert.equal(rv.damaged, true);
  assert.match(rv.badgeClass, /fix/);
  assert.equal(rv.badgeClass, 'badge fix off'); // 无维修手段：灰扳手
  assert.equal(
    ringView(m({ state: 5, cureCd: 1600, ringTotal: 1200, repairOptions: [1] }), 1000).badgeClass,
    'badge fix',
  );
});

test('维修确认：标准弹层骨架，主按钮提示 Y（Enter 也可触发），取消不提示 Esc', () => {
  const html = renderConfirmHtml(
    {
      mecha: { name: '机甲', cureCd: 1200 },
      manual: false,
      selected: { key: 'free', label: '免费维修', sub: '冷却完成' },
      options: [],
    },
    1000,
  );
  assert.match(html, /^<div class="hd"><span class="tt">维修「机甲」<\/span><\/div>/);
  assert.match(html, /<div class="bd"><div class="auto">/);
  assert.match(html, /确认维修<kbd class="kbd">Y<\/kbd><\/button>/);
  assert.match(html, /class="close">取消<\/button><\/div>$/);
  assert.equal(html.includes('Esc'), false);
  assert.equal(html.includes('Enter'), false);
});

test('机甲候选：NoOpen/None 视为未激活，不进入候选；不可战及之后状态保留', () => {
  for (const state of [0, 1, undefined, null]) {
    assert.equal(isActiveMecha({ state }), false);
  }
  for (const state of [2, 3, 4, 5]) {
    assert.equal(isActiveMecha({ state }), true);
  }
  assert.equal(isActiveMecha(null), false);
});
