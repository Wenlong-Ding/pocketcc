// 自动打野 · 体力阻塞按回体时间排拍守卫（离线源码闸）。
// 动机：旧实现体力 < minStamina 且未勾补药/无货 → backlogActive=false 走 idleScanInterval=10 分钟；
//   自然回体不一定推 10021（实录 22:50:06→23:00:56 白等 650s，直到 10 分钟兜底拍才恢复），
//   而体力池 nextRecoverSec 本就是回体时刻真值。修复口径同 radar-task：睡到 nextRecoverSec 回体点 + 缓冲再判。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const srcPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../extension/src/feats/player/auto-hunt/index.js',
);

test('energyWakeMs：睡到 nextRecoverSec 回体点 + 缓冲并钳制上下限，秒数不可用回 active 档', () => {
  const src = readFileSync(srcPath, 'utf8');
  for (const key of ['energyWakeBufferMs', 'energyWakeMinMs', 'energyWakeMaxMs']) {
    assert.match(src, new RegExp('\\b' + key + ':'), `cfg 缺 ${key}`);
  }
  const m = src.match(/function energyWakeMs\(nextRecoverSec\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'energyWakeMs 实现缺失');
  const body = m[0];
  assert.ok(
    /if \(!\(sec > 0\)\) return cfg\.activeScanInterval;/.test(body),
    'nextRecoverSec 报 0/异常时回 activeScanInterval 重判，不得睡满 idle',
  );
  assert.ok(
    /sec \* 1000 \+ cfg\.energyWakeBufferMs/.test(body),
    '必须睡到 nextRecoverSec 回体点 + 缓冲（过点再醒，防差一秒读到旧点数）',
  );
  assert.ok(
    /ms < cfg\.energyWakeMinMs/.test(body) && /ms > cfg\.energyWakeMaxMs/.test(body),
    '必须有上下限钳制（防紧循环/异常超大值）',
  );
});

test('体力阻塞两分支都置 staminaWakeMs（未勾补药 / 补药无货）', () => {
  const src = readFileSync(srcPath, 'utf8');
  const pass = src.match(/async function cyclePass\(\) \{[\s\S]*?\n\}/);
  assert.ok(pass, 'cyclePass 实现缺失');
  const body = pass[0];
  const resetAt = body.indexOf('staminaWakeMs = 0;');
  const gateAt = body.indexOf('if (stamina < MCFG.minStamina)');
  assert.ok(
    resetAt >= 0 && resetAt < gateAt,
    'cyclePass 入口必须清零 staminaWakeMs（防上一拍残留）',
  );
  const refillOff = body.match(/if \(!MCFG\.autoRefill\) \{[\s\S]*?return;\n {4}\}/);
  assert.ok(refillOff, '未勾补药分支缺失');
  assert.ok(
    /staminaWakeMs = energyWakeMs\(en\.nextRecoverSec\);/.test(refillOff[0]),
    '未勾补药分支必须按 nextRecoverSec 排拍（不得再走 idle 10 分钟兜底）',
  );
  const noPot = body.match(/if \(!pot\) \{[\s\S]*?return;\n {4}\}/);
  assert.ok(noPot, '补药无货分支缺失');
  assert.ok(
    /staminaWakeMs = energyWakeMs\(en\.nextRecoverSec\);/.test(noPot[0]),
    '补药无货分支必须按 nextRecoverSec 排拍（不得再走 idle 10 分钟兜底）',
  );
});

test('cycleRun：staminaWakeMs 优先于 active/idle 兜底与限流退避；run 复位', () => {
  const src = readFileSync(srcPath, 'utf8');
  const run = src.match(/async function cycleRun\(\) \{[\s\S]*?\n\}/);
  assert.ok(run, 'cycleRun 实现缺失');
  const body = run[0];
  const wakeAt = body.indexOf('if (staminaWakeMs > 0) return staminaWakeMs;');
  const idleAt = body.indexOf('backlogActive ? cfg.activeScanInterval : cfg.idleScanInterval');
  const backoffAt = body.indexOf('if (rateLimitStreak > 0)');
  assert.ok(wakeAt >= 0, 'cycleRun 必须消费 staminaWakeMs');
  assert.ok(
    idleAt >= 0 && wakeAt < idleAt,
    'staminaWakeMs 必须先于 active/idle 兜底（否则照旧睡满 idle 10 分钟）',
  );
  assert.ok(
    backoffAt >= 0 && wakeAt < backoffAt,
    'staminaWakeMs 必须先于限流退避（阻塞期间旧 streak 不得把回体唤醒压成短轮询）',
  );
  const runFn = src.match(/function run\(ctx\) \{[\s\S]*?\n\}/);
  assert.ok(runFn && /staminaWakeMs = 0;/.test(runFn[0]), 'run 必须复位 staminaWakeMs');
});
