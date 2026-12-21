// dashcam 打包进度模型与终端渲染单测：job steps → 进度条映射、下载不确定态、TTY/plain/off 输出。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BAR_WIDTH,
  BUILD_PERCENT_MAX,
  buildProgressTitle,
  computeTargetRows,
  createProgressUI,
  displayWidth,
  fitLine,
  formatProgressFrame,
  formatRow,
  renderBar,
} from '../../scripts/lib/dashcam-progress.mjs';

const job = (name, status, conclusion, steps = []) => ({ name, status, conclusion, steps });
const step = (name, status, conclusion = '') => ({ name, status, conclusion });

test('computeTargetRows：未创建 job、排队、构建中 steps 比例、成功、跳过', () => {
  const targets = ['win-x64', 'linux-x64', 'mac-x64', 'mac-arm64'];
  const rows = computeTargetRows({
    targets,
    run: {
      status: 'in_progress',
      conclusion: '',
      jobs: [
        job('linux-x64', 'in_progress', '', [
          step('Set up', 'completed', 'success'),
          step('Pack', 'in_progress'),
          step('Upload', 'pending'),
          step('Post', 'pending'),
        ]),
        job('mac-x64', 'completed', 'success', [step('Pack', 'completed', 'success')]),
        job('mac-arm64', 'completed', 'skipped', []),
      ],
    },
  });
  assert.deepEqual(
    rows.map((row) => row.target),
    targets,
  );
  assert.deepEqual(rows[0], {
    target: 'win-x64',
    percent: 0,
    indeterminate: false,
    status: 'queued',
    label: '排队中',
    tone: 'muted',
  });
  assert.equal(rows[1].status, 'building');
  assert.equal(rows[1].percent, 20);
  assert.equal(rows[1].label, '构建中 · Pack');
  assert.equal(rows[1].tone, 'active');
  assert.equal(rows[2].status, 'built');
  assert.equal(rows[2].percent, BUILD_PERCENT_MAX);
  assert.equal(rows[2].label, '已构建，待下载');
  assert.equal(rows[3].status, 'skipped');
  assert.equal(rows[3].percent, 0);
});

test('computeTargetRows：构建中永不超过 80%，所有 steps 完成进入 completed 才 80%', () => {
  const allDoneInProgress = computeTargetRows({
    targets: ['win-x64'],
    run: {
      status: 'in_progress',
      jobs: [
        job('win-x64', 'in_progress', '', [
          step('A', 'completed', 'success'),
          step('B', 'completed', 'success'),
        ]),
      ],
    },
  })[0];
  assert.equal(allDoneInProgress.percent, BUILD_PERCENT_MAX - 1);
  assert.equal(allDoneInProgress.label, '构建中');

  const noSteps = computeTargetRows({
    targets: ['win-x64'],
    run: { status: 'in_progress', jobs: [job('win-x64', 'in_progress', '', [])] },
  })[0];
  assert.equal(noSteps.percent, 0);
  assert.equal(noSteps.label, '构建中');
});

test('computeTargetRows：失败、取消、未创建 job、运行未成功时缺失 job', () => {
  const rows = computeTargetRows({
    targets: ['a', 'b', 'c', 'd'],
    run: {
      status: 'completed',
      conclusion: 'failure',
      jobs: [
        job('a', 'completed', 'failure', [
          step('Set up', 'completed', 'success'),
          step('Pack', 'completed', 'failure'),
          step('Upload', 'skipped', 'skipped'),
          step('Post', 'skipped', 'skipped'),
        ]),
        job('b', 'completed', 'cancelled', []),
        job('c', 'completed', 'cancelled', [
          step('Set up', 'completed', 'success'),
          step('Pack', 'completed', 'cancelled'),
          step('Upload', 'pending', ''),
        ]),
      ],
    },
  });
  assert.equal(rows[0].status, 'failed');
  assert.equal(rows[0].percent, 40);
  assert.equal(rows[0].label, '构建失败 · Pack');
  assert.equal(rows[0].tone, 'error');
  assert.equal(rows[1].status, 'cancelled');
  assert.equal(rows[1].percent, 0);
  assert.equal(rows[1].label, '已取消（未获得 Runner）');
  assert.equal(rows[2].status, 'cancelled');
  assert.equal(rows[2].label, '已取消 · Pack');
  assert.equal(rows[3].status, 'failed');
  assert.equal(rows[3].label, '未创建 job');

  const queuedMissing = computeTargetRows({
    targets: ['a'],
    run: { status: 'queued', conclusion: '', jobs: [] },
  })[0];
  assert.equal(queuedMissing.status, 'queued');

  const timedOut = computeTargetRows({
    targets: ['a'],
    run: {
      status: 'completed',
      conclusion: 'timed_out',
      jobs: [job('a', 'completed', 'timed_out', [step('Pack', 'completed', 'timed_out')])],
    },
  })[0];
  assert.equal(timedOut.status, 'failed');
  assert.match(timedOut.label, /构建失败（timed_out） · Pack/);
});

test('computeTargetRows：下载状态覆盖构建状态，下载中不确定进度并显示重试次数', () => {
  const run = {
    status: 'completed',
    conclusion: 'success',
    jobs: [
      job('a', 'completed', 'success'),
      job('b', 'completed', 'success'),
      job('c', 'completed', 'success'),
    ],
  };
  const rows = computeTargetRows({
    targets: ['a', 'b', 'c'],
    run,
    downloadStates: {
      a: { status: 'downloaded' },
      b: { status: 'downloading', retry: 2 },
      c: { status: 'download-failed', error: 'HTTP 502\nBad Gateway' },
    },
  });
  assert.equal(rows[0].percent, 100);
  assert.equal(rows[0].status, 'downloaded');
  assert.equal(rows[0].tone, 'success');
  assert.equal(rows[1].percent, BUILD_PERCENT_MAX);
  assert.equal(rows[1].indeterminate, true);
  assert.equal(rows[1].label, '下载中 · 第 2 次重试');
  assert.equal(rows[2].status, 'download-failed');
  assert.equal(rows[2].percent, BUILD_PERCENT_MAX);
  assert.equal(rows[2].label, '下载失败：HTTP 502 Bad Gateway');
  assert.equal(rows[2].tone, 'error');

  const retrying = computeTargetRows({
    targets: ['a'],
    run,
    downloadStates: { a: { status: 'retrying', retry: 0 } },
  })[0];
  assert.equal(retrying.label, '下载中');
  assert.equal(retrying.indeterminate, true);
});

test('buildProgressTitle：任务编号、channel@ref 与 attempt/预算', () => {
  const task = {
    id: 'dc-20261222-010203-abcd',
    params: { channel: 'snapshot', ref: 'dev', runRetries: 2 },
    github: { runId: null, attempt: 0 },
  };
  assert.equal(
    buildProgressTitle(task, {}),
    '任务 dc-20261222-010203-abcd · snapshot @ dev · 等待创建 run',
  );
  assert.equal(
    buildProgressTitle(task, { id: '99', attempt: 2 }),
    '任务 dc-20261222-010203-abcd · snapshot @ dev · run 99 · attempt 2/3',
  );
  assert.equal(
    buildProgressTitle(task, { id: '99', attempt: 9 }),
    '任务 dc-20261222-010203-abcd · snapshot @ dev · run 99 · attempt 9/3',
  );
});

test('renderBar / fitLine / displayWidth / formatRow / frame', () => {
  assert.equal(renderBar(0, { width: 4 }), '░░░░');
  assert.equal(renderBar(50, { width: 4 }), '██░░');
  assert.equal(renderBar(100, { width: 4 }), '████');
  assert.equal(renderBar(0, { width: 10, indeterminate: true }), '████████▒░');
  assert.equal(renderBar(50).length, BAR_WIDTH);
  assert.equal(displayWidth('中文ab'), 6);
  assert.equal(fitLine('abcdef', 4), 'abc…');
  assert.equal(fitLine('abc', 4), 'abc');
  assert.equal(fitLine('中文字符', 6), '中文…');

  const row = {
    target: 'win-x64',
    percent: 50,
    indeterminate: false,
    status: 'building',
    label: '构建中 · Pack',
    tone: 'active',
  };
  const plain = formatRow(row, { barWidth: 4 });
  assert.equal(plain, '  win-x64        [██░░]  50%  构建中 · Pack');
  const colored = formatRow(row, { barWidth: 4, color: true });
  assert.match(colored, /^\x1b\[36m.*\x1b\[0m$/);
  const indet = formatRow({ ...row, indeterminate: true }, { barWidth: 4 });
  assert.match(indet, /\[███░\] {2}··· {2}构建中 · Pack/);

  const frame = formatProgressFrame(
    { title: '任务 x', rows: [row], footer: '汇总' },
    { barWidth: 4 },
  );
  assert.equal(frame.length, 5);
  assert.equal(frame[0], '任务 x');
  assert.equal(frame[1], '');
  assert.match(frame[2], /win-x64/);
  assert.equal(frame[3], '');
  assert.equal(frame[4], '汇总');
});

test('createProgressUI：plain 模式只在状态变化时输出日志', () => {
  const chunks = [];
  const ui = createProgressUI({
    stream: { write: (s) => chunks.push(s) },
    isTTY: false,
    enabled: true,
  });
  assert.equal(ui.mode, 'plain');
  const view = {
    title: 't',
    rows: [
      { target: 'win-x64', percent: 0, status: 'queued', label: '排队中', tone: 'muted' },
      { target: 'linux-x64', percent: 0, status: 'queued', label: '排队中', tone: 'muted' },
    ],
  };
  ui.update(view);
  ui.update(view);
  ui.update({
    title: 't',
    rows: [
      {
        target: 'win-x64',
        percent: 40,
        status: 'building',
        label: '构建中 · Pack',
        tone: 'active',
      },
      { target: 'linux-x64', percent: 0, status: 'queued', label: '排队中', tone: 'muted' },
    ],
  });
  ui.update({
    title: 't',
    rows: [
      { target: 'win-x64', percent: 80, status: 'downloading', label: '下载中', tone: 'active' },
      { target: 'linux-x64', percent: 0, status: 'queued', label: '排队中', tone: 'muted' },
    ],
  });
  ui.update({
    title: 't',
    rows: [
      {
        target: 'win-x64',
        percent: 80,
        status: 'downloading',
        label: '下载中 · 第 1 次重试',
        tone: 'active',
      },
      { target: 'linux-x64', percent: 0, status: 'queued', label: '排队中', tone: 'muted' },
    ],
  });
  ui.log('hello');
  ui.finish(['done']);
  assert.equal(
    chunks.join(''),
    [
      '[dashcam:github] win-x64：排队中（0%）\n',
      '[dashcam:github] linux-x64：排队中（0%）\n',
      '[dashcam:github] win-x64：构建中 · Pack（40%）\n',
      '[dashcam:github] win-x64：下载中（80%）\n',
      '[dashcam:github] win-x64：下载中 · 第 1 次重试（80%）\n',
      'hello\n',
      'done\n',
    ].join(''),
  );
});

test('createProgressUI：TTY 原地刷新，日志先清块再打印并重绘，finish 清块后输出汇总', () => {
  const chunks = [];
  const ui = createProgressUI({
    stream: { write: (s) => chunks.push(s) },
    isTTY: true,
    enabled: true,
    color: false,
    width: 80,
  });
  assert.equal(ui.mode, 'tty');
  const view1 = {
    title: '任务 t1',
    rows: [{ target: 'win-x64', percent: 0, status: 'queued', label: '排队中', tone: 'muted' }],
  };
  ui.update(view1);
  const frame1 = chunks.join('');
  assert.match(frame1, /任务 t1/);
  assert.match(frame1, /win-x64/);
  ui.update(view1);
  assert.equal(chunks.join(''), frame1, '相同帧不重绘');

  chunks.length = 0;
  ui.update({
    ...view1,
    rows: [
      {
        target: 'win-x64',
        percent: 40,
        status: 'building',
        label: '构建中 · Pack',
        tone: 'active',
      },
    ],
  });
  const redraw = chunks.join('');
  assert.match(redraw, /^\x1b\[3A\r\x1b\[J/);

  chunks.length = 0;
  ui.log('网络异常，重试中');
  const logged = chunks.join('');
  assert.match(logged, /^\x1b\[3A\r\x1b\[J/);
  assert.match(logged, /网络异常，重试中\n/);
  assert.match(logged, /\x1b\[3A\r\x1b\[J/);
  assert.match(logged, /构建中 · Pack/);

  chunks.length = 0;
  ui.finish(['完成汇总']);
  const finished = chunks.join('');
  assert.match(finished, /^\x1b\[3A\r\x1b\[J/);
  assert.match(finished, /完成汇总\n$/);
  assert.doesNotMatch(finished, /构建中/);
});

test('createProgressUI：enabled=false 不输出进度与状态迁移，仅透传日志与汇总', () => {
  const chunks = [];
  const ui = createProgressUI({
    stream: { write: (s) => chunks.push(s) },
    isTTY: true,
    enabled: false,
  });
  assert.equal(ui.mode, 'off');
  ui.update({
    title: 't',
    rows: [{ target: 'a', percent: 0, status: 'queued', label: '排队中', tone: 'muted' }],
  });
  ui.log('line');
  ui.finish(['done']);
  assert.equal(chunks.join(''), 'line\ndone\n');
});
