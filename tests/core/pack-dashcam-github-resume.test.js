// pack-dashcam-github 任务编排单测：任务编号落盘、续跑复用 run、按 attempt 重跑预算、
// 下载断点跳过/失败汇总、触发崩溃探测、--no-wait 接续与已完成任务的本地快速校验。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPackTask } from '../../scripts/pack-dashcam-github.mjs';
import {
  createTaskState,
  loadTaskState,
  saveTaskState,
  taskLockPath,
  taskStatePath,
  verifyArtifactDir,
} from '../../scripts/lib/dashcam-task-store.mjs';

const SILENT = { log() {}, warn() {} };

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'pcc-pack-task-'));
}

function collectLogger() {
  const lines = [];
  return {
    lines,
    logger: {
      log: (message) => lines.push(String(message)),
      warn: (message) => lines.push(String(message)),
    },
  };
}

function fakeProgress() {
  const updates = [];
  const logs = [];
  let finishLines = null;
  return {
    updates,
    logs,
    get finishLines() {
      return finishLines;
    },
    update(view) {
      updates.push(view);
    },
    log(message) {
      logs.push(String(message));
    },
    finish(lines) {
      finishLines = lines;
    },
  };
}

function writeArtifact(dir, { channel, target, content = 'zip', tamper = false }) {
  const archive = `pocketcc-dashcam-1.2.3-${target}.zip`;
  const sha256 = createHash('sha256').update(content).digest('hex');
  mkdirSync(join(dir, 'oss'), { recursive: true });
  writeFileSync(join(dir, 'oss', archive), tamper ? `${content}-tampered` : content);
  writeFileSync(
    join(dir, 'oss', 'latest.json'),
    JSON.stringify({
      channel,
      target,
      latest: '1.2.3',
      file: archive,
      size: Buffer.byteLength(content),
      sha256,
    }),
  );
  return { archive, sha256 };
}

const runRow = (id, extra = {}) => ({
  databaseId: id,
  createdAt: `2026-12-22T01:00:${String(id).padStart(2, '0').slice(-2)}Z`,
  headBranch: 'dev',
  url: `https://github.com/o/r/actions/runs/${id}`,
  ...extra,
});

function createFakeGh(opts = {}) {
  const calls = [];
  const workflowRuns = Array.isArray(opts.runs) ? opts.runs.slice() : [];
  let nextRunId = opts.nextRunId || 500;
  let lastDispatched = null;
  const spawnFn = (args) => {
    calls.push([...args]);
    if (args[0] === '--version') return { status: 0, stdout: 'gh version 2.50.0', stderr: '' };
    if (args[0] === 'auth' && args[1] === 'status') {
      return { status: 0, stdout: 'Logged in', stderr: '' };
    }
    if (args[0] === 'run' && args[1] === 'list') {
      return { status: 0, stdout: JSON.stringify(workflowRuns), stderr: '' };
    }
    if (args[0] === 'workflow' && args[1] === 'run') {
      const id = String(nextRunId++);
      const ref = args[args.indexOf('--ref') + 1] || 'main';
      workflowRuns.push(runRow(id, { headBranch: ref, createdAt: '2026-12-22T02:00:00Z' }));
      lastDispatched = id;
      if (opts.onDispatch) opts.onDispatch(id, args);
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'run' && args[1] === 'view') {
      const id = String(args[2]);
      if (opts.onView) opts.onView(id);
      const view = opts.stateFor(id, args);
      if (view && view.error) return { status: 1, stdout: '', stderr: view.error };
      return { status: 0, stdout: JSON.stringify(view), stderr: '' };
    }
    if (args[0] === 'run' && args[1] === 'rerun') {
      if (opts.onRerun) opts.onRerun(String(args[2]), args);
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'run' && args[1] === 'download') {
      const id = String(args[2]);
      const name = args[args.indexOf('--name') + 1];
      const dir = args[args.indexOf('--dir') + 1];
      const channel = name.startsWith('dashcam-release-') ? 'release' : 'snapshot';
      const target = name.replace(/^dashcam-(?:snapshot|release)-/, '');
      const item = { id, name, channel, target, dir };
      if (opts.onDownload) return opts.onDownload(item);
      return { status: 0, stdout: '', stderr: '' };
    }
    throw new Error(`unexpected gh command: ${args.join(' ')}`);
  };
  return {
    calls,
    workflowRuns,
    spawnFn,
    get lastDispatched() {
      return lastDispatched;
    },
    argsOf: (prefix) =>
      calls.filter((args) => args.slice(0, prefix.length).join(' ').startsWith(prefix.join(' '))),
  };
}

const noSleep = async () => {};

function completedView(ids, { attempt = 1, jobsById = {}, targets = [] } = {}) {
  const jobs = targets.map((name) => ({
    name,
    status: 'completed',
    conclusion: 'success',
    steps: [{ name: 'Pack', status: 'completed', conclusion: 'success' }],
    ...(jobsById[name] || {}),
  }));
  return {
    status: 'completed',
    conclusion: 'success',
    url: `https://github.com/o/r/actions/runs/${ids}`,
    attempt,
    jobs,
  };
}

test('新任务：打印编号并保存状态，成功等待后下载并校验产物，完成后释放锁', async () => {
  const root = tempRoot();
  try {
    const gh = createFakeGh({
      stateFor: () => completedView(500, { targets: ['win-x64'] }),
      onDownload: ({ dir, channel, target }) => {
        writeArtifact(dir, { channel, target });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const { logger, lines } = collectLogger();
    const progress = fakeProgress();
    const task = await runPackTask({
      root,
      params: {
        channel: 'snapshot',
        targets: ['win-x64'],
        ref: 'dev',
        notes: '说明',
        runRetries: 2,
      },
      maxWaitMin: 0,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger,
      progress,
      pollMs: 1,
    });
    assert.equal(task.phase, 'completed');
    assert.equal(task.github.runId, '500');
    assert.equal(task.github.attempt, 1);
    assert.equal(task.github.conclusion, 'success');
    assert.equal(task.targets['win-x64'].status, 'downloaded');
    assert.equal(task.targets['win-x64'].latest, '1.2.3');
    assert.equal(gh.argsOf(['workflow', 'run']).length, 1);
    assert.equal(gh.argsOf(['run', 'rerun']).length, 0);
    assert.equal(gh.argsOf(['run', 'download']).length, 1);
    assert.match(lines.join('\n'), new RegExp(`任务编号：${task.id}`));
    assert.match(
      lines.join('\n'),
      new RegExp(`续跑命令：npm run pack:dashcam:github -- --resume=${task.id}`),
    );
    assert.match(progress.finishLines.join('\n'), /任务 dc-.* 完成（1\/1）/);
    assert.match(progress.finishLines.join('\n'), /win-x64\s+→ dashcam\/out\/snapshot\/win-x64/);
    const loaded = loadTaskState(root, task.id);
    assert.equal(loaded.phase, 'completed');
    assert.equal(existsSync(taskLockPath(root, task.id)), false);
    const dest = join(root, 'dashcam', 'out', 'snapshot', 'win-x64');
    assert.equal(verifyArtifactDir(dest, { channel: 'snapshot', target: 'win-x64' }).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('续跑：复用已有 run 不重复触发，已下载且校验通过的 target 跳过', async () => {
  const root = tempRoot();
  try {
    const id = 'dc-20261222-090000-aaaa';
    const task = createTaskState({
      id,
      params: { channel: 'snapshot', targets: ['win-x64', 'linux-x64'], ref: 'dev', runRetries: 2 },
    });
    task.phase = 'waiting';
    task.github.runId = '700';
    task.github.url = 'https://github.com/o/r/actions/runs/700';
    task.github.attempt = 1;
    const destWin = join(root, 'dashcam', 'out', 'snapshot', 'win-x64');
    const { sha256 } = writeArtifact(destWin, { channel: 'snapshot', target: 'win-x64' });
    task.targets['win-x64'].status = 'downloaded';
    task.targets['win-x64'].latest = '1.2.3';
    task.targets['win-x64'].sha256 = sha256;
    saveTaskState(root, task);

    const downloads = [];
    const gh = createFakeGh({
      stateFor: () => completedView(700, { targets: ['win-x64', 'linux-x64'] }),
      onDownload: ({ dir, channel, target }) => {
        downloads.push(target);
        writeArtifact(dir, { channel, target });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const { logger, lines } = collectLogger();
    const progress = fakeProgress();
    const done = await runPackTask({
      root,
      resumeId: id,
      maxWaitMin: 0,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger,
      progress,
      pollMs: 1,
    });
    assert.equal(done.phase, 'completed');
    assert.equal(gh.argsOf(['workflow', 'run']).length, 0);
    assert.equal(gh.argsOf(['run', 'view', '700']).length >= 1, true);
    assert.deepEqual(downloads, ['linux-x64']);
    assert.match(progress.logs.join('\n'), /win-x64 已下载且校验通过，跳过/);
    assert.equal(done.targets['win-x64'].status, 'downloaded');
    assert.equal(done.targets['linux-x64'].status, 'downloaded');
    assert.match(lines.join('\n'), new RegExp(`续跑任务 ${id}`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('续跑已完成任务：离线快速校验通过不联网；产物损坏才重新下载', async () => {
  const root = tempRoot();
  try {
    const id = 'dc-20261222-090100-bbbb';
    const task = createTaskState({
      id,
      params: { channel: 'snapshot', targets: ['win-x64'], ref: 'dev', runRetries: 1 },
    });
    task.phase = 'completed';
    task.github.runId = '701';
    task.github.attempt = 1;
    const dest = join(root, 'dashcam', 'out', 'snapshot', 'win-x64');
    const { archive, sha256 } = writeArtifact(dest, { channel: 'snapshot', target: 'win-x64' });
    task.targets['win-x64'].status = 'downloaded';
    task.targets['win-x64'].latest = '1.2.3';
    task.targets['win-x64'].sha256 = sha256;
    saveTaskState(root, task);

    let spawnCalls = 0;
    const offlineSpawn = () => {
      spawnCalls++;
      throw new Error('不应联网');
    };
    const { logger, lines } = collectLogger();
    const progress1 = fakeProgress();
    const fast = await runPackTask({
      root,
      resumeId: id,
      maxWaitMin: 0,
      spawnFn: offlineSpawn,
      sleepFn: noSleep,
      logger,
      progress: progress1,
    });
    assert.equal(spawnCalls, 0);
    assert.equal(fast.phase, 'completed');
    assert.match(lines.join('\n'), /本地产物校验通过/);
    assert.match(progress1.finishLines.join('\n'), /完成（1\/1）/);

    writeFileSync(join(dest, 'oss', archive), 'corrupted');
    const downloads = [];
    const gh = createFakeGh({
      stateFor: () => completedView(701, { targets: ['win-x64'] }),
      onDownload: ({ dir, channel, target }) => {
        downloads.push(target);
        writeArtifact(dir, { channel, target });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const logs2 = collectLogger();
    const progress2 = fakeProgress();
    const repaired = await runPackTask({
      root,
      resumeId: id,
      maxWaitMin: 0,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger: logs2.logger,
      progress: progress2,
      pollMs: 1,
    });
    assert.equal(repaired.phase, 'completed');
    assert.deepEqual(downloads, ['win-x64']);
    assert.equal(gh.argsOf(['workflow', 'run']).length, 0);
    assert.match(logs2.lines.join('\n'), /本地产物校验未通过/);
    assert.equal(verifyArtifactDir(dest, { channel: 'snapshot', target: 'win-x64' }).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('工作流失败按 attempt 自动重跑并等待新 attempt 成功', async () => {
  const root = tempRoot();
  try {
    const id = 'dc-20261222-090200-cccc';
    const task = createTaskState({
      id,
      params: { channel: 'snapshot', targets: ['win-x64'], ref: 'dev', runRetries: 2 },
    });
    task.phase = 'waiting';
    task.github.runId = '900';
    task.github.url = 'https://github.com/o/r/actions/runs/900';
    task.github.attempt = 1;
    saveTaskState(root, task);

    let attempt = 1;
    let rerunSeen = false;
    let viewsAfterRerun = 0;
    const reruns = [];
    const downloads = [];
    const gh = createFakeGh({
      stateFor: () => {
        if (!rerunSeen) {
          return {
            status: 'completed',
            conclusion: 'failure',
            url: 'https://github.com/o/r/actions/runs/900',
            attempt: 1,
            jobs: [
              {
                name: 'win-x64',
                status: 'completed',
                conclusion: 'failure',
                steps: [{ name: 'Pack', status: 'completed', conclusion: 'failure' }],
              },
            ],
          };
        }
        if (viewsAfterRerun++ === 0) {
          return {
            status: 'in_progress',
            conclusion: '',
            url: 'https://github.com/o/r/actions/runs/900',
            attempt: 2,
            jobs: [
              {
                name: 'win-x64',
                status: 'in_progress',
                conclusion: '',
                steps: [
                  { name: 'Set up', status: 'completed', conclusion: 'success' },
                  { name: 'Pack', status: 'in_progress', conclusion: '' },
                ],
              },
            ],
          };
        }
        return completedView(900, { attempt: 2, targets: ['win-x64'] });
      },
      onRerun: (runId) => {
        reruns.push(runId);
        attempt++;
        rerunSeen = true;
      },
      onDownload: ({ dir, channel, target }) => {
        downloads.push(target);
        writeArtifact(dir, { channel, target });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const { logger } = collectLogger();
    const progress = fakeProgress();
    const done = await runPackTask({
      root,
      resumeId: id,
      maxWaitMin: 0,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger,
      progress,
      pollMs: 1,
    });
    assert.deepEqual(reruns, ['900']);
    assert.equal(attempt, 2);
    assert.deepEqual(downloads, ['win-x64']);
    assert.equal(done.phase, 'completed');
    assert.equal(done.github.attempt, 2);
    assert.equal(done.github.conclusion, 'success');
    assert.match(progress.logs.join('\n'), /自动重跑失败任务（第 1\/2 次重试）/);
    assert.ok(
      progress.updates.some((view) =>
        (view.rows || []).some((row) => row.target === 'win-x64' && row.status === 'building'),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('续跑沿用保存的重跑预算：耗尽不再重跑；显式调大 --run-retries 后允许重跑', async () => {
  const root = tempRoot();
  try {
    const id = 'dc-20261222-090300-dddd';
    const task = createTaskState({
      id,
      params: { channel: 'snapshot', targets: ['win-x64'], ref: 'dev', runRetries: 2 },
    });
    task.phase = 'failed';
    task.github.runId = '901';
    task.github.url = 'https://github.com/o/r/actions/runs/901';
    task.github.attempt = 3;
    saveTaskState(root, task);

    let attempt = 3;
    let rerunCalled = false;
    const reruns = [];
    const downloads = [];
    const gh = createFakeGh({
      stateFor: () => {
        if (rerunCalled && attempt === 4) {
          return completedView(901, { attempt: 4, targets: ['win-x64'] });
        }
        return {
          status: 'completed',
          conclusion: 'failure',
          url: 'https://github.com/o/r/actions/runs/901',
          attempt,
          jobs: [
            {
              name: 'win-x64',
              status: 'completed',
              conclusion: 'failure',
              steps: [{ name: 'Pack', status: 'completed', conclusion: 'failure' }],
            },
          ],
        };
      },
      onRerun: (runId) => {
        reruns.push(runId);
        attempt = 4;
        rerunCalled = true;
      },
      onDownload: ({ dir, channel, target }) => {
        downloads.push(target);
        writeArtifact(dir, { channel, target });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const logs = collectLogger();
    const progress1 = fakeProgress();
    await assert.rejects(
      () =>
        runPackTask({
          root,
          resumeId: id,
          maxWaitMin: 0,
          spawnFn: gh.spawnFn,
          sleepFn: noSleep,
          logger: logs.logger,
          progress: progress1,
          pollMs: 1,
        }),
      /工作流重试 2 次后仍未成功（conclusion=failure）：https:\/\/github\.com\/o\/r\/actions\/runs\/901/,
    );
    assert.equal(reruns.length, 0);
    assert.equal(downloads.length, 0);
    assert.match(progress1.finishLines.join('\n'), /未完成，进度已保存；续跑：/);
    const failedState = loadTaskState(root, id);
    assert.equal(failedState.phase, 'failed');
    assert.match(failedState.lastError, /工作流重试 2 次后仍未成功/);
    assert.equal(failedState.github.attempt, 3);

    const logs2 = collectLogger();
    const progress2 = fakeProgress();
    const done = await runPackTask({
      root,
      resumeId: id,
      runRetries: 3,
      maxWaitMin: 0,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger: logs2.logger,
      progress: progress2,
      pollMs: 1,
    });
    assert.deepEqual(reruns, ['901']);
    assert.equal(attempt, 4);
    assert.equal(done.phase, 'completed');
    assert.equal(done.github.attempt, 4);
    assert.equal(done.params.runRetries, 3);
    assert.deepEqual(downloads, ['win-x64']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('触发阶段崩溃无 runId：续跑按 beforeRunIds 探测接续已创建的 run，不重复触发', async () => {
  const root = tempRoot();
  try {
    const id = 'dc-20261222-090400-eeee';
    const task = createTaskState({
      id,
      params: { channel: 'snapshot', targets: ['win-x64'], ref: 'dev', runRetries: 1 },
    });
    task.phase = 'dispatching';
    task.github.beforeRunIds = ['10'];
    saveTaskState(root, task);

    const gh = createFakeGh({
      runs: [
        runRow(10, { headBranch: 'dev', createdAt: '2026-12-22T00:59:00Z' }),
        runRow(555, { headBranch: 'dev', createdAt: '2026-12-22T01:00:01Z' }),
      ],
      stateFor: () => completedView(555, { targets: ['win-x64'] }),
      onDownload: ({ dir, channel, target }) => {
        writeArtifact(dir, { channel, target });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const { logger, lines } = collectLogger();
    const progress = fakeProgress();
    const done = await runPackTask({
      root,
      resumeId: id,
      maxWaitMin: 0,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger,
      progress,
      pollMs: 1,
    });
    assert.equal(gh.argsOf(['workflow', 'run']).length, 0);
    assert.equal(done.github.runId, '555');
    assert.deepEqual(done.github.beforeRunIds, []);
    assert.equal(done.phase, 'completed');
    assert.match(lines.join('\n'), /探测到已创建的 run 555，接续该 run/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--no-wait 只触发保存 runId，之后 --resume 接续等待与下载', async () => {
  const root = tempRoot();
  try {
    let state = {
      status: 'queued',
      conclusion: '',
      url: 'https://github.com/o/r/actions/runs/500',
      attempt: 1,
      jobs: [],
    };
    const downloads = [];
    const gh = createFakeGh({
      stateFor: () => state,
      onDownload: ({ dir, channel, target }) => {
        downloads.push(target);
        writeArtifact(dir, { channel, target });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const logs = collectLogger();
    const progress = fakeProgress();
    const first = await runPackTask({
      root,
      params: { channel: 'snapshot', targets: ['win-x64'], ref: 'dev', notes: '', runRetries: 1 },
      maxWaitMin: 0,
      noWait: true,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger: logs.logger,
      progress,
      pollMs: 1,
    });
    assert.equal(first.phase, 'waiting');
    assert.equal(first.github.runId, '500');
    assert.equal(gh.argsOf(['workflow', 'run']).length, 1);
    assert.equal(gh.argsOf(['run', 'view']).length, 0);
    assert.equal(downloads.length, 0);
    assert.match(logs.lines.join('\n'), /--no-wait：未等待结果/);
    const saved = loadTaskState(root, first.id);
    assert.equal(saved.github.runId, '500');
    assert.equal(saved.phase, 'waiting');

    state = completedView(500, { targets: ['win-x64'] });
    const logs2 = collectLogger();
    const progress2 = fakeProgress();
    const done = await runPackTask({
      root,
      resumeId: first.id,
      maxWaitMin: 0,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger: logs2.logger,
      progress: progress2,
      pollMs: 1,
    });
    assert.equal(gh.argsOf(['workflow', 'run']).length, 1);
    assert.deepEqual(downloads, ['win-x64']);
    assert.equal(done.phase, 'completed');
    assert.equal(gh.argsOf(['run', 'view', '500']).length >= 1, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('下载失败保留失败检查点并继续其他 target；续跑只重下失败项', async () => {
  const root = tempRoot();
  try {
    const id = 'dc-20261222-090500-ffff';
    const task = createTaskState({
      id,
      params: { channel: 'snapshot', targets: ['win-x64', 'linux-x64'], ref: 'dev', runRetries: 1 },
    });
    task.phase = 'waiting';
    task.github.runId = '800';
    task.github.url = 'https://github.com/o/r/actions/runs/800';
    task.github.attempt = 1;
    saveTaskState(root, task);

    const downloads = [];
    let failLinux = true;
    const gh = createFakeGh({
      stateFor: () => completedView(800, { targets: ['win-x64', 'linux-x64'] }),
      onDownload: ({ dir, channel, target }) => {
        downloads.push(target);
        writeArtifact(dir, { channel, target, tamper: target === 'linux-x64' && failLinux });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const logs = collectLogger();
    const progress = fakeProgress();
    await assert.rejects(
      () =>
        runPackTask({
          root,
          resumeId: id,
          maxWaitMin: 0,
          spawnFn: gh.spawnFn,
          sleepFn: noSleep,
          logger: logs.logger,
          progress,
          pollMs: 1,
        }),
      /有 1 个 target 下载失败（linux-x64）；可续跑只重试失败项/,
    );
    assert.deepEqual(downloads, ['win-x64', 'linux-x64']);
    const failed = loadTaskState(root, id);
    assert.equal(failed.phase, 'failed');
    assert.equal(failed.targets['win-x64'].status, 'downloaded');
    assert.equal(failed.targets['linux-x64'].status, 'download-failed');
    assert.match(failed.targets['linux-x64'].error, /校验失败/);
    assert.equal(
      verifyArtifactDir(join(root, 'dashcam', 'out', 'snapshot', 'win-x64'), {
        channel: 'snapshot',
        target: 'win-x64',
      }).ok,
      true,
    );
    assert.equal(existsSync(join(root, 'dashcam', 'out', 'snapshot', 'linux-x64')), false);

    failLinux = false;
    downloads.length = 0;
    const logs2 = collectLogger();
    const progress2 = fakeProgress();
    const done = await runPackTask({
      root,
      resumeId: id,
      maxWaitMin: 0,
      spawnFn: gh.spawnFn,
      sleepFn: noSleep,
      logger: logs2.logger,
      progress: progress2,
      pollMs: 1,
    });
    assert.deepEqual(downloads, ['linux-x64']);
    assert.equal(gh.argsOf(['workflow', 'run']).length, 0);
    assert.equal(done.phase, 'completed');
    assert.equal(done.targets['win-x64'].status, 'downloaded');
    assert.equal(done.targets['linux-x64'].status, 'downloaded');
    assert.equal(done.targets['linux-x64'].error, '');
    assert.match(progress2.logs.join('\n'), /win-x64 已下载且校验通过，跳过/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('任务状态文件损坏或缺失时续跑直接报错，不继续联网', async () => {
  const root = tempRoot();
  try {
    await assert.rejects(
      () =>
        runPackTask({
          root,
          resumeId: 'dc-20261222-090600-1111',
          maxWaitMin: 0,
          spawnFn: () => {
            throw new Error('不应联网');
          },
          logger: SILENT,
          progress: fakeProgress(),
        }),
      /找不到任务 dc-20261222-090600-1111/,
    );
    const id = 'dc-20261222-090600-2222';
    mkdirSync(join(root, 'dashcam', 'out', '.tasks'), { recursive: true });
    writeFileSync(taskStatePath(root, id), '{bad json', 'utf8');
    await assert.rejects(
      () =>
        runPackTask({
          root,
          resumeId: id,
          maxWaitMin: 0,
          spawnFn: () => {
            throw new Error('不应联网');
          },
          logger: SILENT,
          progress: fakeProgress(),
        }),
      /任务状态文件损坏或版本不兼容/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
