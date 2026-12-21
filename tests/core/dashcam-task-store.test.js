// dashcam 打包任务账本单测：编号、原子状态文件、损坏校验、并发锁与产物目录校验。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acquireTaskLock,
  assertTaskId,
  createTask,
  createTaskState,
  formatTaskId,
  generateTaskId,
  loadTaskState,
  saveTaskState,
  taskLockPath,
  taskStatePath,
  tasksDir,
  verifyArtifactDir,
} from '../../scripts/lib/dashcam-task-store.mjs';

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'pcc-task-store-'));
}

test('任务编号：格式、本地时间与随机段、非法值拒绝', () => {
  const now = new Date(2026, 11, 22, 4, 51, 2);
  assert.equal(formatTaskId(now, '7F3A'), 'dc-20261222-045102-7f3a');
  const generated = generateTaskId({ now, randomHexFn: () => 'ab12' });
  assert.equal(generated, 'dc-20261222-045102-ab12');
  assert.equal(assertTaskId(generated), generated);
  for (const bad of [
    '',
    'dc-2026122-045102-7f3a',
    'dc-20261222-045102-7F3A',
    '../x',
    'dc-20261222-045102-zzzz',
  ]) {
    assert.throws(() => assertTaskId(bad), /任务编号非法/);
  }
  assert.throws(() => formatTaskId(new Date('bad'), '7f3a'), /时间非法/);
  assert.throws(() => formatTaskId(now, 'xyz'), /随机段非法/);
});

test('createTask：生成唯一编号并写入初始状态；同秒碰撞时重试随机段', () => {
  const root = tempRoot();
  try {
    const now = new Date(2026, 11, 22, 5, 0, 0);
    const hexes = ['1111', '1111', '2222'];
    const params = {
      channel: 'release',
      targets: ['win-x64', 'linux-x64'],
      ref: 'dev-20261203',
      notes: '修复说明',
      runRetries: 2,
    };
    const task = createTask(root, params, {
      now,
      randomHexFn: () => hexes.shift(),
    });
    assert.equal(task.id, 'dc-20261222-050000-1111');
    assert.equal(task.phase, 'preparing');
    assert.deepEqual(task.params, params);
    assert.deepEqual(task.targets['win-x64'], {
      status: 'pending',
      attempt: 0,
      latest: '',
      sha256: '',
      error: '',
    });
    assert.equal(taskStatePath(root, task.id), join(tasksDir(root), `${task.id}.json`));
    assert.deepEqual(loadTaskState(root, task.id), task);

    const second = createTask(root, params, { now, randomHexFn: () => hexes.shift() });
    assert.equal(second.id, 'dc-20261222-050000-2222');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('saveTaskState：原子写入且不残留临时文件；loadTaskState 拒绝缺失与损坏状态', () => {
  const root = tempRoot();
  try {
    const now = new Date(2026, 11, 22, 6, 0, 0);
    const state = createTaskState({
      id: 'dc-20261222-060000-aaaa',
      params: { channel: 'snapshot', targets: ['win-x64'], ref: 'main', runRetries: 1 },
      now,
    });
    state.phase = 'waiting';
    state.github.runId = '123';
    state.targets['win-x64'].status = 'built';
    const file = saveTaskState(root, state, { now: new Date(now.getTime() + 5000) });
    assert.equal(file, taskStatePath(root, state.id));
    assert.equal(existsSync(`${file}.tmp`), false);
    const loaded = loadTaskState(root, state.id);
    assert.equal(loaded.phase, 'waiting');
    assert.equal(loaded.github.runId, '123');
    assert.equal(loaded.updatedAt, new Date(now.getTime() + 5000).toISOString());

    assert.throws(() => loadTaskState(root, 'dc-20261222-060000-bbbb'), /找不到任务/);
    writeFileSync(file, 'not json', 'utf8');
    assert.throws(() => loadTaskState(root, state.id), /任务状态文件损坏或版本不兼容/);

    writeFileSync(file, JSON.stringify({ ...state, version: 99 }), 'utf8');
    assert.throws(() => loadTaskState(root, state.id), /不支持的 version=99/);

    writeFileSync(file, JSON.stringify({ ...state, id: 'dc-20261222-060000-cccc' }), 'utf8');
    assert.throws(() => loadTaskState(root, state.id), /文件内 id=/);

    writeFileSync(
      file,
      JSON.stringify({ ...state, params: { ...state.params, targets: [] } }),
      'utf8',
    );
    assert.throws(() => loadTaskState(root, state.id), /params\.targets 为空/);

    writeFileSync(
      file,
      JSON.stringify({ ...state, params: { ...state.params, targets: ['../x'] } }),
      'utf8',
    );
    assert.throws(() => loadTaskState(root, state.id), /含非法 target/);

    writeFileSync(
      file,
      JSON.stringify({ ...state, params: { ...state.params, channel: 'beta' } }),
      'utf8',
    );
    assert.throws(() => loadTaskState(root, state.id), /不支持的 channel=beta/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('acquireTaskLock：存活 PID 持锁时拒绝，陈旧锁自动清理，释放只删自己的锁', () => {
  const root = tempRoot();
  const id = 'dc-20261222-070000-aaaa';
  try {
    const release = acquireTaskLock(root, id, { pid: 111 });
    assert.equal(existsSync(taskLockPath(root, id)), true);
    assert.throws(
      () => acquireTaskLock(root, id, { pid: 222, isPidAlive: () => true }),
      /正在被进程 111 使用/,
    );
    release();
    assert.equal(existsSync(taskLockPath(root, id)), false);

    const releaseA = acquireTaskLock(root, id, { pid: 333 });
    assert.equal(existsSync(taskLockPath(root, id)), true);
    const releaseStale = acquireTaskLock(root, id, { pid: 444, isPidAlive: () => false });
    const holder = JSON.parse(readFileSync(taskLockPath(root, id), 'utf8'));
    assert.equal(holder.pid, 444);
    releaseA();
    assert.equal(existsSync(taskLockPath(root, id)), true, '旧持有者释放不应删除新锁');
    releaseStale();
    assert.equal(existsSync(taskLockPath(root, id)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function writeManifest(dir, manifest, archiveContent = 'zip') {
  const sha256 = createHash('sha256')
    .update(archiveContent ?? '')
    .digest('hex');
  const body = manifest.sha256 === undefined ? { ...manifest, sha256 } : manifest;
  mkdirSync(join(dir, 'oss'), { recursive: true });
  if (archiveContent !== null) writeFileSync(join(dir, 'oss', manifest.file), archiveContent);
  writeFileSync(join(dir, 'oss', 'latest.json'), JSON.stringify(body));
  return sha256;
}

test('verifyArtifactDir：校验 channel/target/归档/size/sha256，支持跳过哈希', () => {
  const root = tempRoot();
  try {
    const dir = join(root, 'artifact');
    const base = {
      channel: 'snapshot',
      target: 'win-x64',
      latest: '1.2.3@12345678',
      file: 'pocketcc-dashcam-1.2.3-win-x64.zip',
      size: 3,
    };
    const sha256 = writeManifest(dir, base);
    const ok = verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' });
    assert.deepEqual(ok, {
      ok: true,
      latest: '1.2.3@12345678',
      sha256,
      archiveFile: base.file,
    });

    writeFileSync(join(dir, 'oss', base.file), 'bad');
    assert.match(
      verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' }).reason,
      /sha256 不一致/,
    );
    const skip = verifyArtifactDir(dir, {
      channel: 'snapshot',
      target: 'win-x64',
      verifyHash: false,
    });
    assert.equal(skip.ok, true);

    writeManifest(dir, { ...base, sha256, channel: 'release' });
    assert.match(
      verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' }).reason,
      /channel=release 与预期 snapshot 不符/,
    );

    writeManifest(dir, { ...base, sha256, target: 'linux-x64' });
    assert.match(
      verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' }).reason,
      /target=linux-x64 与预期 win-x64 不符/,
    );

    writeManifest(dir, { ...base, sha256, size: 4 });
    assert.match(
      verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' }).reason,
      /归档大小不一致/,
    );

    writeManifest(dir, { ...base, sha256: 'abc' });
    assert.match(
      verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' }).reason,
      /缺少合法 sha256/,
    );

    writeManifest(dir, { ...base, sha256, file: '../evil.zip' });
    assert.match(
      verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' }).reason,
      /归档文件名非法/,
    );

    writeManifest(dir, { ...base, sha256, file: 'missing.zip' }, null);
    assert.match(
      verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' }).reason,
      /缺少归档文件 missing\.zip/,
    );

    rmSync(join(dir, 'oss', 'latest.json'));
    assert.match(
      verifyArtifactDir(dir, { channel: 'snapshot', target: 'win-x64' }).reason,
      /缺少 oss\/latest\.json/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
