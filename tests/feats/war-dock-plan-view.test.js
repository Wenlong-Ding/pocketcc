// 补员计划气泡渲染（纯字符串）：执行中进度条 + 「中断」按钮、非执行态不出进度
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  progView,
  renderPlanHtml,
  renderReportHtml,
} from '../../extension/src/feats/battle/war-dock/troop/view.js';

const planOf = (over) =>
  Object.assign(
    {
      ref: 20100,
      name: '20100',
      target: 100,
      counters: { combat: 60, producing: 10, gap: 30, need: 30 },
      channels: [
        {
          key: 'train',
          label: '训练',
          status: 'use',
          take: 30,
          cost: { res: { coin: 1000 } },
          timeSec: 60,
        },
      ],
      summary: { covered: 30, stillGap: 0, cost: null, timeSec: 60 },
      notes: [],
    },
    over || {},
  );

test('progView：按排产缺口算百分比（done 封顶 need），无缺口只显示阶段', () => {
  assert.deepEqual(progView({ need: 30, done: 15, round: 2, stage: '合兵中' }), {
    pct: 50,
    line: '合兵中 · 第 2 轮 · 15/30 · 50%',
  });
  assert.deepEqual(progView({ need: 30, done: 40, round: 1, stage: '训练中' }), {
    pct: 100,
    line: '训练中 · 30/30 · 100%',
  });
  assert.deepEqual(progView({ need: 0, done: 0, round: 0, stage: '准备执行' }), {
    pct: 0,
    line: '准备执行',
  });
  assert.deepEqual(progView(null), { pct: 0, line: '执行中' });
});

test('progView：pending 时百分比封顶 99（排产已满但仍在加速/等落地）', () => {
  assert.deepEqual(progView({ need: 110, done: 110, round: 1, stage: '训练中' }, true), {
    pct: 99,
    line: '训练中 · 110/110 · 99%',
  });
  // 收尾（pending 解除）才允许 100
  assert.equal(progView({ need: 110, done: 110, round: 1, stage: '训练中' }).pct, 100);
});

test('renderPlanHtml：执行中渲染进度条与中断按钮，不再出现执行按钮', () => {
  const html = renderPlanHtml({
    plan: planOf(),
    exec: {
      canExec: false,
      pending: true,
      progress: { need: 30, done: 9, round: 2, stage: '训练中' },
    },
  });
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuenow="30"/);
  assert.match(html, /width:30%/);
  assert.match(html, /训练中 · 第 2 轮 · 9\/30 · 30%/);
  assert.match(html, /data-stop="1">中断<kbd class="kbd">Y<\/kbd></);
  assert.equal(html.includes('data-exec'), false);
  assert.equal(html.includes('Esc'), false);
  assert.equal(html.includes('仅试算'), false);
});

test('renderPlanHtml：非执行态无进度条/中断；可执行时才给执行按钮', () => {
  const trial = renderPlanHtml({ plan: planOf(), exec: { canExec: false, pending: false } });
  assert.equal(trial.includes('role="progressbar"'), false);
  assert.equal(trial.includes('data-stop'), false);
  assert.equal(trial.includes('data-exec'), false);
  assert.match(trial, /当前无可执行补员渠道/);
  assert.match(trial, /class="close">关闭<\/button>/);
  assert.equal(trial.includes('<kbd'), false);
  assert.equal(trial.includes('Esc'), false);

  const ready = renderPlanHtml({ plan: planOf(), exec: { canExec: true, pending: false } });
  assert.match(ready, /data-exec="1">执行补员<kbd class="kbd">Y<\/kbd></);
  assert.equal(ready.includes('data-stop'), false);
  assert.equal(ready.includes('Esc'), false);
  assert.equal(ready.includes('关闭<kbd class="kbd">'), false);
  assert.match(ready, /按渠道顺序逐轮执行 · 自动接力/);
  // 不再做渠道消耗预估：金额/时长只按执行回执报告，计划气泡里不出现
  assert.equal(ready.includes('金币'), false);
});

test('renderPlanHtml：无可执行渠道时只留标题+计数+状态，不渲染汇总/说明/未采用', () => {
  const html = renderPlanHtml({
    plan: planOf({
      channels: [],
      summary: { covered: 0, stillGap: 30, cost: null, timeSec: 0 },
      notes: ['场景说明'],
    }),
    exec: { canExec: false, pending: false },
  });
  assert.match(html, /当前无可执行补员渠道/);
  assert.equal(html.includes('预计补齐'), false);
  assert.equal(html.includes('未采用'), false);
  assert.equal(html.includes('说明'), false);
  assert.equal(html.includes('按执行回执'), false);
});

test('renderPlanHtml：缺口为 0 时显示已满足目标，同样不堆细节', () => {
  const html = renderPlanHtml({
    plan: planOf({
      target: 100,
      counters: { combat: 100, producing: 0, gap: 0, need: 0 },
      channels: [],
      summary: { covered: 0, stillGap: 0, cost: null, timeSec: 0 },
    }),
    exec: { canExec: false, pending: false },
  });
  assert.match(html, /已满足保有量目标/);
  assert.equal(html.includes('预计补齐'), false);
});

test('renderPlanHtml：未设目标时不冒充“已满足”，引导先设目标且不出执行按钮', () => {
  const html = renderPlanHtml({
    plan: planOf({
      target: 0,
      counters: { combat: 80, producing: 0, gap: 0, need: 0 },
      channels: [],
      summary: { covered: 0, stillGap: 0, cost: null, timeSec: 0 },
    }),
    exec: { canExec: true, pending: false },
  });
  assert.match(html, /未设保有量目标/);
  assert.equal(html.includes('已满足保有量目标'), false);
  assert.equal(html.includes('data-exec="1"'), false);
  assert.match(html, /\/ 未设目标/);
});

test('renderPlanHtml：派生动作按渠道聚合成一行，不再展示训练/开修等动作细节', () => {
  const plan = planOf({
    channels: [
      {
        key: 'trainItem',
        label: '训练 · 道具加速',
        status: 'use',
        confidence: 'exact',
        take: 6,
        cost: {
          res: { coin: 126 },
          items: { 510002: 1 },
          itemNames: { 510002: '训练加速8小时' },
          itemEst: {},
          gold: 0,
          goldEst: 0,
        },
      },
      {
        key: 'trainLowerItem',
        label: '训练 · 道具加速',
        status: 'use',
        confidence: 'estimated',
        take: 4,
        exec: {
          train: {
            mode: 'item',
            byCamp: [
              { id: 'b1', units: 8 },
              { id: 'b2', units: 12 },
            ],
          },
        },
      },
      {
        key: 'repairItem',
        label: '维修 · 道具加速',
        status: 'use',
        confidence: 'estimated',
        take: 3,
        healTake: 2,
      },
    ],
  });
  const rows = renderPlanHtml({ plan });
  // 两条训练动作并回「训练 · 道具加速」一行，数量相加
  assert.match(rows, /<span class="nm">训练 · 道具加速<\/span><span class="take">\+10<\/span>/);
  assert.equal((rows.match(/训练 · 道具加速/g) || []).length, 1);
  assert.match(rows, /<span class="nm">维修 · 道具加速<\/span><span class="take">\+3<\/span>/);
  // 动作细节与消耗预估不进计划行，等执行回执出报告
  assert.equal(rows.includes('训练 20 兵'), false);
  assert.equal(rows.includes('开修 2 台'), false);
  assert.equal(rows.includes('金币 126'), false);
  assert.equal(rows.includes('训练加速8小时'), false);
  assert.equal(rows.includes('石油'), false);
  // 汇总只留一行，不再追加「执行完成后…」长句（状态行已说明）
  assert.match(rows, /预计补齐/);
  assert.equal(rows.includes('执行完成后按实际回执出消耗报告'), false);
});

test('renderPlanHtml：本轮补完仍有缺口时数量标注 /轮，让位列表披露接力渠道', () => {
  const html = renderPlanHtml({
    plan: planOf({
      target: 294,
      counters: { combat: 273, producing: 0, gap: 21, need: 21 },
      channels: [
        { key: 'trainLowerItem', label: '训练 · 道具加速', status: 'use', take: 2 },
        { key: 'armyCard', label: '背包/兵卡', status: 'defer', reason: '本轮让位' },
      ],
      summary: { covered: 2, stillGap: 19, cost: null, timeSec: 0 },
    }),
    exec: { canExec: true, pending: false },
  });
  assert.match(html, /训练 · 道具加速<\/span><span class="take">\+2\/轮<\/span>/);
  assert.match(html, /让位 1 项（顺序接力）/);
  assert.match(html, /背包\/兵卡/);
});

test('renderReportHtml：中断态结论先行（动作+消耗徽标），原因短句且明细默认展开', () => {
  const cost = {
    res: { coin: 126 },
    items: { 510002: 1 },
    itemNames: { 510002: '训练加速8小时' },
    gold: 0,
    goldEst: 30,
  };
  const html = renderReportHtml({
    plan: planOf(),
    exec: {
      report: {
        lines: [
          {
            key: 'repair',
            label: '维修修复',
            repaired: 2,
            cost: { ...cost, res: {} },
          },
          { key: 'trainItem', label: '训练', trained: 20, cost },
        ],
        totals: {
          healed: 0,
          repaired: 2,
          trained: 20,
          placed: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
          short: true,
        },
        cost,
        stop: '用户中断',
        aborted: true,
      },
    },
  });
  assert.match(html, /补员报告 · 20100/);
  assert.match(html, /pill warn">已中断/);
  assert.match(html, /中断原因：用户中断/);
  assert.match(html, /修复 2 台 · 训练 20/);
  assert.match(html, /中断前已发/);
  assert.equal(html.includes('barrow'), false);
  assert.match(html, /title="训练加速8小时 ×1"/);
  assert.match(html, /≈30/);
  assert.match(html, /资源不足\/被拒/);
  assert.match(html, /<details class="det" open>/);
  assert.match(html, /明细 · 2 个渠道/);
  // 明细行两段式：渠道名独占一行（不截断），动作+消耗在次行
  assert.match(html, /<div class="row"><div class="nm">训练<\/div><div class="meta">/);
  // 图标只来自游戏 bundle（data-ipath 占位或纯文字），不再内联自绘 SVG
  assert.equal(html.includes('<svg'), false);
  assert.equal(html.includes('data-exec'), false);
  assert.equal(html.includes('role="progressbar"'), false);
});

test('renderReportHtml：维修材料（石油/雷神元素）与加速道具并列展示，口径注释为余额实测', () => {
  const res = { 3: 4555060, 20: 7296 };
  const html = renderReportHtml({
    plan: planOf(),
    exec: {
      report: {
        lines: [
          {
            key: 'repair',
            label: '维修修复',
            repaired: 19,
            cost: {
              res,
              items: { 510002: 19 },
              itemNames: { 510002: '修理加速8小时' },
            },
          },
        ],
        totals: {
          healed: 0,
          repaired: 19,
          trained: 0,
          placed: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
          short: false,
        },
        cost: { res, items: { 510002: 19 }, itemNames: { 510002: '修理加速8小时' } },
        stop: 'done',
        aborted: false,
        settled: 'landed',
        landed: 19,
      },
    },
  });
  assert.match(html, /雷神元素/);
  assert.match(html, /油/);
  assert.match(html, /title="修理加速8小时 ×19"/);
  assert.match(html, /材料按开修前后资源余额实测/);
});

test('renderReportHtml：结算落地数回填覆盖（纯加速完成也计 +N，不再显示 0）', () => {
  const html = renderReportHtml({
    plan: planOf({
      target: 1,
      counters: { combat: 0, producing: 0, gap: 1, need: 1 },
    }),
    exec: {
      report: {
        lines: [
          {
            key: 'repair',
            label: '维修修复',
            repaired: 1,
            cost: { items: { 510000: 4 }, itemNames: { 510000: '修理加速5分钟' } },
          },
        ],
        totals: {
          healed: 0,
          repaired: 0,
          trained: 0,
          placed: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
        },
        cost: null,
        stop: '修复已执行，无需接力',
        aborted: false,
        settled: 'landed',
        landed: 1,
      },
    },
  });
  assert.match(html, /覆盖 1 \/ 缺口 1/);
  assert.match(html, /width:100%/);
  assert.match(html, /停止原因：修复已执行，无需接力/);
  assert.match(html, /已核对到兵种计数变化/);
  assert.match(html, /修复 1 台/);
});

test('renderReportHtml：对账期重开（已提交未结算）展示已执行回执与等待对账，不再出现执行中/中断', () => {
  const html = renderReportHtml({
    plan: planOf(),
    exec: {
      canExec: false,
      pending: false,
      report: {
        lines: [{ key: 'repair', label: '维修修复', repaired: 1, cost: null }],
        totals: {
          healed: 0,
          repaired: 0,
          trained: 0,
          placed: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
        },
        cost: null,
        stop: '修复已执行，无需接力',
        aborted: false,
      },
    },
  });
  assert.match(html, /pill ok">已执行/);
  assert.match(html, /等待落地对账/);
  assert.equal(html.includes('data-stop'), false);
  assert.equal(html.includes('data-exec'), false);
  assert.equal(html.includes('执行中'), false);
});

test('renderReportHtml：完成态给覆盖结论与进度条，明细默认收起', () => {
  const html = renderReportHtml({
    plan: planOf(),
    exec: {
      report: {
        lines: [{ key: 'merge', label: '合兵', merged: 4, chainSteps: 2, cost: null }],
        totals: {
          healed: 0,
          repaired: 0,
          trained: 0,
          placed: 0,
          merged: 4,
          mergePlanned: 6,
          chainSteps: 2,
        },
        cost: null,
        stop: '缺口已覆盖',
        aborted: false,
        settled: 'landed',
      },
    },
  });
  assert.match(html, /pill ok">已执行/);
  assert.match(html, /按渠道顺序执行完成 · 已核对到兵种计数变化/);
  assert.match(html, /\+4/);
  assert.match(html, /覆盖 4 \/ 缺口 30/);
  assert.match(html, /width:13%/);
  assert.match(html, /合兵 4 对（材料步 2）/);
  assert.match(html, /无消耗/);
  assert.equal(html.includes('<details class="det" open>'), false);
});
