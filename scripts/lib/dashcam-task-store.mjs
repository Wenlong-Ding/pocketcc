// dashcam GitHub Actions 打包任务账本：唯一编号、原子状态文件、并发锁与本地产物校验。
// 状态文件固定落在 dashcam/out/.tasks/<id>.json（dashcam/out/ 已 gitignore），不含任何密钥。
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const TASK_STATE_VERSION = 1;
export const TASK_ID_PATTERN = /^dc-\d{8}-\d{6}-[0-9a-f]{4}$/;
const CHANNELS = new Set(['snapshot', 'release']);

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 按本地时间与随机 hex 生成任务编号：dc-YYYYMMDD-HHmmss-xxxx。 */
export function formatTaskId(now = new Date(), randomHex = randomBytes(2).toString('hex')) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error('生成任务编号失败：时间非法');
  }
  const hex = String(randomHex).toLowerCase();
  if (!/^[0-9a-f]{4}$/.test(hex)) {
    throw new Error(`生成任务编号失败：随机段非法（${randomHex}）`);
  }
  const day = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `dc-${day}-${time}-${hex}`;
}

export function generateTaskId(opts = {}) {
  const { now = new Date(), randomHexFn = () => randomBytes(2).toString('hex') } = opts;
  return formatTaskId(now, randomHexFn());
}

export function assertTaskId(id) {
  if (typeof id !== 'string' || !TASK_ID_PATTERN.test(id)) {
    throw new Error(`任务编号非法：${id}（应形如 dc-20261222-004512-7f3a）`);
  }
  return id;
}

export function tasksDir(root) {
  return join(root, 'dashcam', 'out', '.tasks');
}

export function taskStatePath(root, id) {
  return join(tasksDir(root), `${assertTaskId(id)}.json`);
}

export function taskLockPath(root, id) {
  return join(tasksDir(root), `${assertTaskId(id)}.lock`);
}

export function createTaskState({ id, params = {}, now = new Date() } = {}) {
  assertTaskId(id);
  const targets = Array.isArray(params.targets) ? params.targets.map(String) : [];
  const runRetries =
    Number.isInteger(params.runRetries) && params.runRetries >= 0 ? params.runRetries : 0;
  return {
    version: TASK_STATE_VERSION,
    id,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    phase: 'preparing',
    params: {
      channel: String(params.channel || 'snapshot'),
      targets,
      ref: String(params.ref || 'main'),
      notes: String(params.notes || ''),
      runRetries,
    },
    github: {
      runId: null,
      url: '',
      attempt: 0,
      conclusion: '',
      beforeRunIds: [],
    },
    targets: Object.fromEntries(
      targets.map((target) => [
        target,
        { status: 'pending', attempt: 0, latest: '', sha256: '', error: '' },
      ]),
    ),
    lastError: '',
  };
}

/** 原子写入任务状态：先写临时文件再 rename 覆盖。 */
export function saveTaskState(root, state, opts = {}) {
  const { now = new Date() } = opts;
  assertTaskId(state?.id);
  state.updatedAt = now.toISOString();
  const file = taskStatePath(root, state.id);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return file;
}

/** 生成唯一编号并创建初始状态文件；碰撞时重新生成随机段。 */
export function createTask(root, params, opts = {}) {
  const { now = new Date(), randomHexFn = () => randomBytes(2).toString('hex') } = opts;
  mkdirSync(tasksDir(root), { recursive: true });
  for (let attempt = 0; attempt < 20; attempt++) {
    const id = generateTaskId({ now, randomHexFn });
    const file = taskStatePath(root, id);
    if (existsSync(file)) continue;
    const state = createTaskState({ id, params, now });
    saveTaskState(root, state, { now });
    return state;
  }
  throw new Error('生成任务编号失败：连续碰撞次数过多，请重试');
}

function corruptStateError(id, reason) {
  return new Error(`任务状态文件损坏或版本不兼容（${id}）：${reason}`);
}

function normalizeLoadedState(raw, expectedId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw corruptStateError(expectedId, '根节点不是对象');
  }
  if (raw.version !== TASK_STATE_VERSION) {
    throw corruptStateError(expectedId, `不支持的 version=${raw.version}`);
  }
  if (raw.id !== expectedId) {
    throw corruptStateError(expectedId, `文件内 id=${raw.id} 与请求不一致`);
  }
  if (!raw.params || typeof raw.params !== 'object' || !Array.isArray(raw.params.targets)) {
    throw corruptStateError(expectedId, '缺少 params.targets');
  }
  if (raw.params.targets.length === 0) {
    throw corruptStateError(expectedId, 'params.targets 为空');
  }
  if (!CHANNELS.has(raw.params.channel)) {
    throw corruptStateError(expectedId, `不支持的 channel=${raw.params.channel}`);
  }
  if (!raw.github || typeof raw.github !== 'object') {
    throw corruptStateError(expectedId, '缺少 github 字段');
  }
  if (!raw.targets || typeof raw.targets !== 'object' || Array.isArray(raw.targets)) {
    throw corruptStateError(expectedId, '缺少 targets 字段');
  }
  const targets = raw.params.targets.map(String);
  if (targets.some((target) => !/^[a-z0-9-]+$/.test(target))) {
    throw corruptStateError(expectedId, 'params.targets 含非法 target');
  }
  const runRetries = Number(raw.params.runRetries);
  raw.params = {
    channel: raw.params.channel,
    targets,
    ref: String(raw.params.ref || 'main'),
    notes: String(raw.params.notes || ''),
    runRetries: Number.isInteger(runRetries) && runRetries >= 0 ? runRetries : 0,
  };
  raw.github = {
    runId: raw.github.runId ? String(raw.github.runId) : null,
    url: String(raw.github.url || ''),
    attempt: Number(raw.github.attempt) || 0,
    conclusion: String(raw.github.conclusion || ''),
    beforeRunIds: Array.isArray(raw.github.beforeRunIds) ? raw.github.beforeRunIds.map(String) : [],
  };
  raw.targets = Object.fromEntries(
    targets.map((target) => {
      const entry =
        raw.targets[target] && typeof raw.targets[target] === 'object' ? raw.targets[target] : {};
      return [
        target,
        {
          status: String(entry.status || 'pending'),
          attempt: Number(entry.attempt) || 0,
          latest: String(entry.latest || ''),
          sha256: String(entry.sha256 || ''),
          error: String(entry.error || ''),
        },
      ];
    }),
  );
  raw.phase = String(raw.phase || 'preparing');
  raw.lastError = String(raw.lastError || '');
  return raw;
}

/** 读取并校验任务状态；不存在或损坏时抛错。 */
export function loadTaskState(root, id) {
  assertTaskId(id);
  const file = taskStatePath(root, id);
  if (!existsSync(file)) {
    throw new Error(`找不到任务 ${id}（状态文件不存在：dashcam/out/.tasks/${id}.json）`);
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw corruptStateError(id, e.message);
  }
  return normalizeLoadedState(raw, id);
}

function defaultIsPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

function releaseTaskLock(root, id, pid) {
  const file = taskLockPath(root, id);
  try {
    const holder = JSON.parse(readFileSync(file, 'utf8'));
    if (Number(holder?.pid) === Number(pid)) rmSync(file, { force: true });
  } catch {}
}

/** 同一任务同时只允许一个进程续跑；持锁进程已退出时自动清理陈旧锁。 */
export function acquireTaskLock(root, id, opts = {}) {
  const { pid = process.pid, now = () => Date.now(), isPidAlive = defaultIsPidAlive } = opts;
  const file = taskLockPath(root, id);
  mkdirSync(dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const body = { pid, acquiredAt: new Date(now()).toISOString() };
      writeFileSync(file, `${JSON.stringify(body)}\n`, { encoding: 'utf8', flag: 'wx' });
      return () => releaseTaskLock(root, id, pid);
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      let holder = null;
      try {
        holder = JSON.parse(readFileSync(file, 'utf8'));
      } catch {}
      const holderPid = Number(holder?.pid);
      if (Number.isInteger(holderPid) && holderPid > 0 && isPidAlive(holderPid)) {
        throw new Error(
          `任务 ${id} 正在被进程 ${holderPid} 使用（锁文件：dashcam/out/.tasks/${id}.lock）；` +
            '请等它退出，或确认没有其他进程后删除该锁文件',
          { cause: e },
        );
      }
      rmSync(file, { force: true });
    }
  }
  throw new Error(`无法获取任务 ${id} 的锁，请稍后重试`);
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * 校验本地 target 产物目录：latest.json 可解析、channel/target 匹配、
 * 归档存在且大小与 sha256 与清单一致。返回 { ok, reason, latest, sha256 }。
 */
export function verifyArtifactDir(destDir, opts = {}) {
  const { channel, target, verifyHash = true } = opts;
  const manifestPath = join(destDir, 'oss', 'latest.json');
  if (!existsSync(manifestPath)) {
    return { ok: false, reason: '缺少 oss/latest.json' };
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { ok: false, reason: `latest.json 无法解析：${e.message}` };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'latest.json 内容不是对象' };
  }
  if (manifest.channel !== channel) {
    return { ok: false, reason: `channel=${manifest.channel} 与预期 ${channel} 不符` };
  }
  if (manifest.target !== target) {
    return { ok: false, reason: `target=${manifest.target} 与预期 ${target} 不符` };
  }
  const archiveFile = String(manifest.file || '');
  if (!archiveFile || basename(archiveFile) !== archiveFile) {
    return { ok: false, reason: 'latest.json 的归档文件名非法' };
  }
  const archivePath = join(destDir, 'oss', archiveFile);
  if (!existsSync(archivePath)) {
    return { ok: false, reason: `缺少归档文件 ${archiveFile}` };
  }
  let stat;
  try {
    stat = statSync(archivePath);
  } catch (e) {
    return { ok: false, reason: `无法读取归档文件 ${archiveFile}：${e.message}` };
  }
  if (!stat.isFile()) {
    return { ok: false, reason: `归档路径不是文件：${archiveFile}` };
  }
  const declaredSize = Number(manifest.size);
  if (!Number.isSafeInteger(declaredSize) || stat.size !== declaredSize) {
    return {
      ok: false,
      reason: `归档大小不一致（期望 ${manifest.size ?? '缺失'}，实际 ${stat.size}）`,
    };
  }
  const declaredSha = String(manifest.sha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(declaredSha)) {
    return { ok: false, reason: 'latest.json 缺少合法 sha256' };
  }
  if (verifyHash) {
    let actualSha;
    try {
      actualSha = sha256File(archivePath);
    } catch (e) {
      return { ok: false, reason: `计算归档 sha256 失败：${e.message}` };
    }
    if (actualSha !== declaredSha) {
      return {
        ok: false,
        reason: `归档 sha256 不一致（期望 ${declaredSha.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…）`,
      };
    }
  }
  return {
    ok: true,
    latest: String(manifest.latest || ''),
    sha256: declaredSha,
    archiveFile,
  };
}
