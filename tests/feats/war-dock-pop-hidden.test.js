// 回归：坞槽气泡关闭后若 hidden 失效，会残留一条无内容黑条（用户实机反馈）
// 统一弹层把 display:flex 放到基础 .pop 上，.pop[hidden] 必须保持更高特异性/书写在后仍能隐藏
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../../extension/src/feats/battle/war-dock/dock/view.js', import.meta.url),
  'utf8',
);

test('war-dock 气泡：基础 .pop flex 壳不得覆盖 [hidden] 的隐藏', () => {
  assert.match(src, /\.pop\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
  assert.ok(
    src.indexOf('.pop[hidden]') > src.indexOf('.pop {'),
    '.pop[hidden] 应写在基础 .pop 之后',
  );
});

test('war-dock 气泡：closePop 清掉 sheet/report 状态类', () => {
  const i = src.indexOf('function closePop');
  assert.ok(i > 0, 'closePop 应存在');
  assert.match(src.slice(i, i + 320), /classList\.remove\('sheet', 'report'\)/);
});

test('war-dock 气泡：打开新弹层前统一 closePop 保证互斥', () => {
  const rp = src.indexOf('function renderPop');
  assert.ok(rp > 0, 'renderPop 应存在');
  assert.equal(src.slice(rp, rp + 200).includes("classList.add('wide')"), false);
  const op = src.indexOf('function openPop');
  const opBody = src.slice(op, op + 200);
  assert.match(opBody, /closePop\(\);/);
  const opl = src.indexOf('function openPlan');
  const oplBody = src.slice(opl, opl + 200);
  assert.match(oplBody, /closePop\(\);/);
});
