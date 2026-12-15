// 回归：坞槽气泡关闭后若 hidden 失效，会残留一条 224px 无内容黑条（用户实机反馈）
// 根因：.pop.plan{display:flex} 与 .pop[hidden] 特异性相同且书写更晚，隐藏被盖过
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../../extension/src/feats/battle/war-dock/dock/view.js', import.meta.url),
  'utf8',
);

test('war-dock 气泡：plan 样式不得覆盖 [hidden] 的隐藏', () => {
  assert.match(src, /\.pop\.plan\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
});

test('war-dock 气泡：closePop 清掉 plan/sheet/wide 定位类', () => {
  const i = src.indexOf('function closePop');
  assert.ok(i > 0, 'closePop 应存在');
  assert.match(src.slice(i, i + 320), /classList\.remove\('plan', 'sheet', 'wide'\)/);
});

test('war-dock 气泡：确认气泡挂 wide，计划气泡复用容器前摘除', () => {
  const rp = src.indexOf('function renderPop');
  assert.ok(rp > 0, 'renderPop 应存在');
  assert.match(src.slice(rp, rp + 200), /classList\.add\('wide'\)/);
  const rpl = src.indexOf('function renderPlan');
  assert.ok(rpl > 0, 'renderPlan 应存在');
  assert.match(src.slice(rpl, rpl + 200), /classList\.remove\('wide'\)/);
});
