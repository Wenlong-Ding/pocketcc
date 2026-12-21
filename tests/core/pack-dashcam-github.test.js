// pack-dashcam-github 断网容错单测：错误分类、退避、触发去重、状态轮询与下载重试，不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertKnownArgs,
  DEFAULT_MAX_WAIT_MIN,
  dispatchWorkflow,
  downloadTarget,
  isTransientGhFailure,
  isTransientGhText,
  listWorkflowRuns,
  parseMaxWaitMin,
  parseRunUrl,
  pickNewRun,
  retryDelayMs,
  waitForRun,
  waitForRunCompletion,
  workflowRunArgs,
} from '../../scripts/pack-dashcam-github.mjs';

const NET_ERR = 'error connecting to api.github.com\ncheck your internet connection';
const runRow = (id, extra = {}) => ({
  databaseId: id,
  createdAt: '2026-12-21T01:00:00Z',
  headBranch: 'main',
  url: `https://github.com/o/r/actions/runs/${id}`,
  ...extra,
});

test('网络错误识别：断网/超时/5xx 重试，认证与参数错误不重试', () => {
  for (const text of [
    NET_ERR,
    'Get "https://api.github.com/user": dial tcp: lookup api.github.com: no such host',
    'read tcp 10.0.0.2:1234->140.82.112.6:443: wsarecv: An existing connection was forcibly closed by the remote host.',
    'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
    'context deadline exceeded',
    'HTTP 502: Bad Gateway',
    'request failed: 503 Service Unavailable',
    'API rate limit exceeded',
  ]) {
    assert.equal(isTransientGhText(text), true, text);
  }
  for (const text of [
    'You are not logged into any GitHub hosts. To log in, run: gh auth login',
    'HTTP 422: Validation Failed',
    'could not resolve to a Repository with the name o/r',
    'no valid artifacts found to download',
  ]) {
    assert.equal(isTransientGhText(text), false, text);
  }
  assert.equal(isTransientGhFailure({ error: { code: 'ENOENT' }, status: null }), false);
  assert.equal(isTransientGhFailure({ error: { code: 'ETIMEDOUT' }, status: null }), true);
  assert.equal(
    isTransientGhFailure({ status: 1, stderr: 'HTTP 502: Bad Gateway', stdout: '' }),
    true,
  );
});

test('退避序列与 --max-wait-min 解析', () => {
  const delays = [0, 1, 2, 3, 4, 5, 6, 20].map((n) => retryDelayMs(n));
  assert.deepEqual(delays, [2000, 5000, 10000, 20000, 30000, 60000, 60000, 60000]);
  assert.equal(parseMaxWaitMin(undefined), DEFAULT_MAX_WAIT_MIN);
  assert.equal(parseMaxWaitMin('0'), 0);
  assert.equal(parseMaxWaitMin('45'), 45);
  assert.throws(() => parseMaxWaitMin('-1'), /非负整数/);
  assert.throws(() => parseMaxWaitMin('abc'), /非负整数/);
  assert.throws(() => parseMaxWaitMin('1.5'), /非负整数/);
  assert.throws(() => parseMaxWaitMin(''), /非负整数/);
});

test('assertKnownArgs：接受既有选项，拒绝单横线与未知参数', () => {
  assert.doesNotThrow(() =>
    assertKnownArgs([
      '--channel=snapshot',
      '--targets=all',
      '--notes=修复说明',
      '--ref=dev-20261203',
      '--max-wait-min=30',
      '--no-wait',
      '--dry-run',
      '--print-matrix',
      '--help',
      '-h',
    ]),
  );
  assert.throws(
    () => assertKnownArgs(['-ref=dev-20261203']),
    /未知参数 -ref=dev-20261203，是否想写 --ref=dev-20261203/,
  );
  assert.throws(() => assertKnownArgs(['--unknown=1']), /未知参数 --unknown=1/);
  assert.throws(() => assertKnownArgs(['positional']), /未知参数 positional/);
});

test('parseRunUrl / workflowRunArgs 保持既有参数形态', () => {
  assert.deepEqual(parseRunUrl('created https://github.com/o/r/actions/runs/12345\n'), {
    id: '12345',
    url: 'https://github.com/o/r/actions/runs/12345',
  });
  assert.equal(parseRunUrl('created workflow_dispatch event'), null);
  assert.deepEqual(workflowRunArgs('dev', 'release', 'core', '修复说明'), [
    'workflow',
    'run',
    'dashcam-build.yml',
    '--ref',
    'dev',
    '-f',
    'channel=release',
    '-f',
    'targets=core',
    '-f',
    'notes=修复说明',
  ]);
  assert.equal(
    workflowRunArgs('main', 'snapshot', 'win-x64', '').some((arg) => arg.startsWith('notes=')),
    false,
  );
});

test('pickNewRun：过滤基线、优先同 ref、按创建时间与 id 取最新', () => {
  const before = new Set(['10', '11']);
  assert.equal(pickNewRun([runRow(10), runRow(11)], before, 'main'), null);
  assert.deepEqual(
    pickNewRun(
      [
        runRow(10),
        runRow(20, { createdAt: '2026-12-21T01:00:00Z', headBranch: 'other' }),
        runRow(21, { createdAt: '2026-12-21T01:00:01Z', headBranch: 'main' }),
        runRow(22, { createdAt: '2026-12-21T01:00:01Z', headBranch: 'main' }),
      ],
      before,
      'main',
    ),
    { id: '22', url: 'https://github.com/o/r/actions/runs/22' },
  );
});

test('listWorkflowRuns：断网/5xx 自动退避重试，永久错误抛错而非返回空列表', async () => {
  const sleeps = [];
  let calls = 0;
  const spawnFn = () => {
    calls++;
    if (calls === 1) return { status: 1, stdout: '', stderr: NET_ERR };
    if (calls === 2) return { status: 1, stdout: '', stderr: 'HTTP 503: Service Unavailable' };
    return { status: 0, stdout: JSON.stringify([runRow(7)]), stderr: '' };
  };
  const runs = await listWorkflowRuns({
    spawnFn,
    sleepFn: async (ms) => sleeps.push(ms),
  });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [2000, 5000]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].databaseId, 7);

  let permCalls = 0;
  const permSleeps = [];
  await assert.rejects(
    () =>
      listWorkflowRuns({
        spawnFn: () => {
          permCalls++;
          return { status: 1, stdout: '', stderr: 'HTTP 422: Validation Failed' };
        },
        sleepFn: async (ms) => permSleeps.push(ms),
      }),
    /读取 Actions 运行列表失败/,
  );
  assert.equal(permCalls, 1);
  assert.deepEqual(permSleeps, []);
});

test('waitForRun：断网查询恢复后找到新 run；grace 只统计成功查询的无新 run 时间', async () => {
  let now = 0;
  const sleeps = [];
  let calls = 0;
  const listRuns = async () => {
    calls++;
    if (calls === 1) {
      now += 60000;
      return [];
    }
    if (calls === 2) {
      now += 1000;
      return [];
    }
    return [runRow(99, { createdAt: '2026-12-21T02:00:00Z' })];
  };
  const run = await waitForRun(new Set(['1']), 'main', {
    graceMs: 4000,
    pollMs: 2000,
    listRuns,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    nowFn: () => now,
  });
  assert.equal(run.id, '99');
  assert.ok(calls >= 3);

  let emptyCalls = 0;
  let t = 0;
  const emptySleeps = [];
  const none = await waitForRun(new Set(['1']), 'main', {
    graceMs: 4000,
    pollMs: 2000,
    listRuns: async () => {
      emptyCalls++;
      return [];
    },
    sleepFn: async (ms) => {
      emptySleeps.push(ms);
      t += ms;
    },
    nowFn: () => t,
  });
  assert.equal(none, null);
  assert.equal(
    emptySleeps.reduce((sum, ms) => sum + ms, 0),
    4000,
  );
  assert.equal(emptyCalls, 3);
});

test('waitForRunCompletion：轮询状态，completed 后才按 conclusion 判定', async () => {
  const sleeps = [];
  const states = [
    { status: 'queued', conclusion: '' },
    { status: 'in_progress', conclusion: '' },
    {
      status: 'completed',
      conclusion: 'success',
      url: 'https://github.com/o/r/actions/runs/9',
    },
  ];
  let i = 0;
  const ok = await waitForRunCompletion('9', {
    sleepFn: async (ms) => sleeps.push(ms),
    fetchState: async () => states[i++],
  });
  assert.equal(ok.id, '9');
  assert.equal(ok.conclusion, 'success');
  assert.equal(ok.url, 'https://github.com/o/r/actions/runs/9');
  assert.deepEqual(sleeps, [5000, 5000]);

  await assert.rejects(
    () =>
      waitForRunCompletion('10', {
        sleepFn: async () => {},
        fetchState: async () => ({
          status: 'completed',
          conclusion: 'failure',
          url: 'https://github.com/o/r/actions/runs/10',
        }),
      }),
    /工作流未成功（conclusion=failure）/,
  );
});

test('dispatchWorkflow：触发响应断网时先探测已创建的 run，不重复触发', async () => {
  const calls = [];
  const spawnFn = (args) => {
    calls.push(args);
    if (args[0] === 'workflow') return { status: 1, stdout: '', stderr: NET_ERR };
    if (args[0] === 'run' && args[1] === 'list') {
      return { status: 0, stdout: JSON.stringify([runRow(42)]), stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };
  const sleeps = [];
  const run = await dispatchWorkflow({
    beforeIds: new Set(['10']),
    ref: 'main',
    channel: 'snapshot',
    targetsArg: 'core',
    notes: '',
    spawnFn,
    sleepFn: async (ms) => sleeps.push(ms),
  });
  assert.equal(run.id, '42');
  assert.equal(calls.filter((args) => args[0] === 'workflow').length, 1);
  assert.deepEqual(sleeps, []);
});

test('dispatchWorkflow：网络恢复并确认 grace 内无新 run 后才重新触发', async () => {
  const workflowCalls = [];
  let listCalls = 0;
  const spawnFn = (args) => {
    if (args[0] === 'workflow') {
      workflowCalls.push(args);
      if (workflowCalls.length === 1) {
        return { status: 1, stdout: '', stderr: 'Post "https://api.github.com": i/o timeout' };
      }
      return {
        status: 0,
        stdout: 'https://github.com/o/r/actions/runs/77\n',
        stderr: '',
      };
    }
    if (args[0] === 'run' && args[1] === 'list') {
      listCalls++;
      return { status: 0, stdout: '[]', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };
  let now = 0;
  const sleeps = [];
  const run = await dispatchWorkflow({
    beforeIds: new Set(['10']),
    ref: 'main',
    channel: 'snapshot',
    targetsArg: 'core',
    notes: '',
    spawnFn,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    nowFn: () => now,
  });
  assert.equal(run.id, '77');
  assert.equal(workflowCalls.length, 2, '确认无新 run 后才允许第二次触发');
  assert.equal(
    sleeps.reduce((sum, ms) => sum + ms, 0),
    20000,
  );
  assert.ok(listCalls >= 5);
});

test('dispatchWorkflow：422 等永久错误立即失败，不重试', async () => {
  let calls = 0;
  const sleeps = [];
  await assert.rejects(
    () =>
      dispatchWorkflow({
        beforeIds: new Set(),
        ref: 'main',
        channel: 'snapshot',
        targetsArg: 'core',
        notes: '',
        spawnFn: () => {
          calls++;
          return { status: 1, stdout: '', stderr: 'HTTP 422: Validation Failed' };
        },
        sleepFn: async (ms) => sleeps.push(ms),
      }),
    /触发工作流失败/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
});

test('downloadTarget：断网重试、清理临时目录、校验 latest.json 后替换目标目录', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pcc-dashcam-github-'));
  try {
    const destDir = join(root, 'dashcam', 'out', 'snapshot', 'win-x64');
    mkdirSync(destDir, { recursive: true });
    writeFileSync(join(destDir, 'stale.txt'), 'old');
    const sleeps = [];
    let calls = 0;
    const spawnFn = (args) => {
      calls++;
      if (calls === 1) return { status: 1, stdout: '', stderr: NET_ERR };
      const dir = args[args.indexOf('--dir') + 1];
      mkdirSync(join(dir, 'oss'), { recursive: true });
      writeFileSync(join(dir, 'oss', 'latest.json'), '{}');
      writeFileSync(join(dir, 'oss', 'archive.zip'), 'zip');
      return { status: 0, stdout: '', stderr: '' };
    };
    const result = await downloadTarget('88', 'snapshot', 'win-x64', {
      root,
      spawnFn,
      sleepFn: async (ms) => sleeps.push(ms),
    });
    assert.equal(result.target, 'win-x64');
    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [2000]);
    assert.equal(existsSync(join(destDir, 'stale.txt')), false);
    assert.equal(existsSync(join(destDir, 'oss', 'latest.json')), true);
    assert.equal(existsSync(join(root, 'dashcam', 'out', '.download-88-win-x64')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
