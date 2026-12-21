#!/usr/bin/env node
// dashcam GitHub Actions 打包：本机经 gh 触发 workflow_dispatch → 等待运行 → 下载各 target artifact。
// 每次运行生成唯一任务编号并落盘到 dashcam/out/.tasks/，断网/超时/中断后用 --resume=<编号> 续跑：
// 复用已有 run、只重跑失败 job、只下载缺失或校验失败的 target。
// 网络抖动自动退避重试（触发响应丢失先探测是否已创建 run 再决定重发，避免重复触发）。
// workflow 仍只在 runner 内直接调用 scripts/pack-dashcam-ci.mjs 构建单个 target；本脚本不直连 OSS。
// 用法：npm run pack:dashcam:github -- [--channel=snapshot|release] [--targets=core|all|...]
//       [--notes=...] [--ref=main] [--max-wait-min=180] [--run-retries=3] [--no-progress] [--no-wait]
//       [--resume=<任务编号>] [--dry-run] [--print-matrix]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argVal, hasFlag, matrixFor, parseTargets, ROOT } from './lib/dashcam-pack.mjs';
import {
  acquireTaskLock,
  assertTaskId,
  createTask,
  loadTaskState,
  saveTaskState,
  taskStatePath,
  verifyArtifactDir,
} from './lib/dashcam-task-store.mjs';
import {
  buildProgressTitle,
  computeTargetRows,
  createProgressUI,
} from './lib/dashcam-progress.mjs';

const WORKFLOW = 'dashcam-build.yml';
export const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000, 60000];
export const DEFAULT_MAX_WAIT_MIN = 180;
export const DEFAULT_RUN_RETRIES = 3;
const DEFAULT_LOGGER = {
  log: (message) => console.log(message),
  warn: (message) => console.warn(message),
};
const GH_QUERY_TIMEOUT_MS = 60_000;
const GH_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const RUN_LIST_POLL_MS = 3000;
const RUN_STATUS_POLL_MS = 5000;
const RUN_DISCOVERY_GRACE_MS = 60_000;
const DISPATCH_CONFIRM_GRACE_MS = 20_000;
const DISPATCH_PROBE_POLL_MS = 4000;
const MAX_BUFFER = 64 * 1024 * 1024;

const TRANSIENT_GH_PATTERNS = [
  /error connecting to /i,
  /check your internet connection/i,
  /\bdial tcp\b/i,
  /\bno such host\b/i,
  /\bno such host is known\b/i,
  /\btemporary failure in name resolution\b/i,
  /\bnetwork is unreachable\b/i,
  /\bconnection (?:reset|refused|closed|timed out)\b/i,
  /\bconnection lost\b/i,
  /\btimeout\b/i,
  /\btimed out\b/i,
  /\bi\/o timeout\b/i,
  /\btls handshake timeout\b/i,
  /\bcontext deadline exceeded\b/i,
  /\bcontext canceled\b/i,
  /\bunexpected eof\b/i,
  /(?:^|[\s:])eof\s*$/im,
  /\bremote end closed connection\b/i,
  /\brecv failure\b/i,
  /\b(?:econnreset|econnrefused|etimedout|enotfound|eai_again|epipe)\b/i,
  /\bproxyconnect tcp\b/i,
  /\bstream error\b/i,
  /\bclient\.timeout\b/i,
  /\b(?:wsarecv|wsasend)\b/i,
  /forcibly closed by the remote host/i,
  /an established connection was aborted/i,
  /no connection could be made because the target machine actively refused/i,
  /the remote name could not be resolved/i,
  /getaddrinfo failed/i,
  /connected party did not properly respond/i,
  /connection attempt failed/i,
  /\bhttp(?: status| error)?[:\s]+(?:429|500|502|503|504)\b/i,
  /\bstatus code[:\s]+(?:429|500|502|503|504)\b/i,
  /\b(?:429|500|502|503|504)\s+(?:internal server error|bad gateway|service unavailable|gateway time-?out|too many requests)\b/i,
  /\b(?:secondary )?rate limit\b/i,
  /\bservice unavailable\b/i,
  /\bbad gateway\b/i,
  /\bgateway time-?out\b/i,
];

const VALUE_OPTIONS = new Set([
  'channel',
  'targets',
  'notes',
  'ref',
  'max-wait-min',
  'run-retries',
  'resume',
]);
const FLAG_OPTIONS = new Set([
  '--help',
  '--print-matrix',
  '--dry-run',
  '--no-wait',
  '--no-progress',
]);

export function assertKnownArgs(argv) {
  for (const arg of argv) {
    if (arg === '-h' || FLAG_OPTIONS.has(arg)) continue;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 2 && VALUE_OPTIONS.has(arg.slice(2, eq))) continue;
    if (arg.startsWith('-') && !arg.startsWith('--')) {
      throw new Error(`未知参数 ${arg}，是否想写 --${arg.slice(1)}？（--help 查看用法）`);
    }
    throw new Error(`未知参数 ${arg}（--help 查看用法）`);
  }
}

function printHelp() {
  console.log(`dashcam GitHub Actions 打包（本机触发并下载产物）

用法：
  npm run pack:dashcam:github -- [--channel=snapshot|release] [选项]
  npm run pack:dashcam:github -- --resume=<任务编号> [选项]

选项：
  --targets=core|all|<逗号分隔 target>  目标平台（缺省 core）
  --notes=<text>                       更新说明（写入 latest.json）
  --ref=<branch|tag>                   运行 workflow 的 ref（缺省 main）
  --max-wait-min=<分钟>                本次执行的网络异常重试与等待总时限（缺省 ${DEFAULT_MAX_WAIT_MIN}；0 不限）
  --run-retries=<次数>                 工作流失败后自动重跑失败任务的次数（缺省 ${DEFAULT_RUN_RETRIES}；0 不重试）
  --resume=<任务编号>                  按任务保存的参数续跑（dc-YYYYMMDD-HHmmss-xxxx）
  --no-progress                        关闭每 target 进度条，仅输出普通日志
  --print-matrix                       只在本地打印 Actions 矩阵，不触发
  --dry-run                            只打印将执行的 gh 命令/续跑计划，不触发
  --no-wait                            触发并确认 run 创建后立即返回，不等待也不下载产物

说明：
  每次开始会打印唯一任务编号并保存进度到 dashcam/out/.tasks/<编号>.json；断网、Ctrl+C、
  等待超时或下载中断后，用 --resume=<编号> 续跑（不重复触发工作流，只重跑失败 job、
  只下载缺失或校验失败的 target）。--resume 沿用保存的 channel/targets/notes/ref，
  不能与这些参数、--no-wait、--print-matrix 同用；--max-wait-min 按本次续跑重新计时，
  --run-retries 可按需调大总重跑预算。
  通过 gh 触发 ${WORKFLOW}，等待完成后把每个 artifact 下载到
  dashcam/out/<channel>/<target>/{oss,portable,upload-instructions.txt}；
  网络中断时自动按 2s→5s→10s→20s→30s→60s 退避重试；触发响应丢失时先探测
  是否已创建 run 再决定是否重发，避免重复触发；等待阶段轮询状态并显示每个 target
  的进度条（非 TTY 自动降级为普通日志）；下载失败会重试，通过 latest.json 与归档
  sha256 校验后原子替换正式目录；工作流失败或取消后自动重跑失败任务
  （gh run rerun --failed），重试次数见 --run-retries。
  上传 OSS 仍由人工执行（先归档，最后 latest.json）。
  前提：gh 已安装并登录（gh auth login）、工作流已在默认分支、
  Secret UPDATE_SIGN_KEY_PEM 已配置。`);
}

/** 报错退出。 */
function fail(message) {
  console.error(`[dashcam:github] ${message}`);
  process.exit(1);
}

/** 延时不阻塞主流程（用于退避与轮询）。 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatWait(ms) {
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  return `${Number.isInteger(sec) ? sec : sec.toFixed(1)}s`;
}

function timeoutError(label, maxWaitMin) {
  return new Error(
    `${label}超时：已超过等待上限 ${maxWaitMin} 分钟（可用 --max-wait-min 调整，0 表示不限）`,
  );
}

function checkDeadline(deadline, maxWaitMin, label) {
  if (deadline !== Infinity && Date.now() >= deadline) {
    throw timeoutError(label, maxWaitMin);
  }
}

function waitWithinDeadline(delay, deadline, maxWaitMin, label) {
  if (deadline === Infinity) return delay;
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw timeoutError(label, maxWaitMin);
  return Math.min(delay, remaining);
}

/** 识别 gh 输出中的临时网络/服务端错误（永久性认证、参数或业务错误不重试）。 */
export function isTransientGhText(text) {
  const s = String(text || '');
  if (!s) return false;
  return TRANSIENT_GH_PATTERNS.some((re) => re.test(s));
}

export function isTransientGhFailure(ret) {
  if (!ret) return false;
  if (ret.error) return String(ret.error.code || '') === 'ETIMEDOUT';
  return isTransientGhText(`${ret.stderr || ''}\n${ret.stdout || ''}`);
}

function ghFailureSummary(ret) {
  if (!ret) return '未知错误';
  if (ret.error) {
    if (ret.error.code === 'ENOENT') return '找不到 gh CLI';
    if (ret.error.code === 'ETIMEDOUT') return 'gh 命令超时';
    return String(ret.error.message || ret.error.code || 'spawn 失败');
  }
  const text = `${ret.stderr || ''}\n${ret.stdout || ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' | ');
  const oneLine = text || `exit ${ret.status}`;
  return oneLine.length > 200 ? `${oneLine.slice(0, 200)}…` : oneLine;
}

/** 第 failures+1 次重试前的等待时间（0 基）。 */
export function retryDelayMs(failures, delays = RETRY_DELAYS_MS) {
  if (!delays.length) return 0;
  return delays[Math.min(Math.max(0, failures), delays.length - 1)];
}

export function parseMaxWaitMin(value) {
  if (value === undefined || value === null) return DEFAULT_MAX_WAIT_MIN;
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) throw new Error(`--max-wait-min 需要非负整数（分钟），收到：${s}`);
  const n = Number(s);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`--max-wait-min 数值过大，收到：${s}`);
  }
  return n;
}

export function parseRunRetries(value) {
  if (value === undefined || value === null) return DEFAULT_RUN_RETRIES;
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) throw new Error(`--run-retries 需要非负整数（次），收到：${s}`);
  const n = Number(s);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`--run-retries 数值过大，收到：${s}`);
  }
  return n;
}

/** 执行 gh 并捕获输出（带超时，避免断网时空挂）。 */
function spawnGh(args, opts = {}) {
  return spawnSync('gh', args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: opts.timeoutMs ?? GH_QUERY_TIMEOUT_MS,
    maxBuffer: opts.maxBuffer ?? MAX_BUFFER,
  });
}

/** 临时网络错误按退避自动重试；成功或永久错误返回原结果。 */
async function ghWithRetry(label, args, opts = {}) {
  const {
    timeoutMs = GH_QUERY_TIMEOUT_MS,
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    logger = DEFAULT_LOGGER,
  } = opts;
  let failures = 0;
  for (;;) {
    checkDeadline(deadline, maxWaitMin, label);
    const ret = spawnFn(args, { timeoutMs });
    if (!ret.error && ret.status === 0) return ret;
    if (!isTransientGhFailure(ret)) return ret;
    const delay = retryDelayMs(failures);
    failures++;
    const wait = waitWithinDeadline(delay, deadline, maxWaitMin, label);
    logger.warn(
      `[dashcam:github] ${label} 网络异常（${ghFailureSummary(ret)}），` +
        `${formatWait(wait)} 后重试（第 ${failures} 次）…`,
    );
    await sleepFn(wait);
  }
}

/** 校验 gh 可用且已登录（auth status 遇断网会重试）。 */
async function ensureGhReady(opts = {}) {
  const { spawnFn = spawnGh } = opts;
  const version = spawnFn(['--version'], { timeoutMs: 15_000 });
  if (version.error?.code === 'ENOENT') {
    throw new Error('找不到 gh CLI：请安装 GitHub CLI 并执行 gh auth login');
  }
  if (version.error || version.status !== 0) {
    throw new Error(`gh CLI 不可用：${ghFailureSummary(version)}`);
  }
  const auth = await ghWithRetry('校验 gh 登录状态', ['auth', 'status'], opts);
  if (auth.status !== 0) {
    throw new Error(
      `gh 登录校验失败：${ghFailureSummary(auth)}（若尚未登录请先执行 gh auth login）`,
    );
  }
}

/** 读取最近的 workflow_dispatch 运行记录；失败抛错而非返回空列表，避免基线失真。 */
export async function listWorkflowRuns(opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    logger = DEFAULT_LOGGER,
  } = opts;
  const ret = await ghWithRetry(
    '读取 Actions 运行列表',
    [
      'run',
      'list',
      '--workflow',
      WORKFLOW,
      '--event',
      'workflow_dispatch',
      '--limit',
      '30',
      '--json',
      'databaseId,createdAt,headBranch,url',
    ],
    { deadline, maxWaitMin, sleepFn, spawnFn, logger },
  );
  if (ret.status !== 0) {
    throw new Error(`读取 Actions 运行列表失败：${ghFailureSummary(ret)}`);
  }
  let list;
  try {
    list = JSON.parse(ret.stdout || '[]');
  } catch (e) {
    throw new Error(`解析 Actions 运行列表失败：${e.message}`, { cause: e });
  }
  if (!Array.isArray(list)) throw new Error('解析 Actions 运行列表失败：返回不是数组');
  return list;
}

/** 从 gh 输出中解析 run URL 与 id。 */
export function parseRunUrl(text) {
  const hit = /(https?:\/\/[^\s]+\/actions\/runs\/(\d+))/.exec(text || '');
  return hit ? { id: hit[2], url: hit[1] } : null;
}

/** 构造 gh workflow run 参数。 */
export function workflowRunArgs(ref, channel, targetsArg, notes) {
  const args = [
    'workflow',
    'run',
    WORKFLOW,
    '--ref',
    ref,
    '-f',
    `channel=${channel}`,
    '-f',
    `targets=${targetsArg}`,
  ];
  if (notes) args.push('-f', `notes=${notes}`);
  return args;
}

/** 从基线之后新增的 run 中选出本次触发的记录（优先同 ref、最新创建）。 */
export function pickNewRun(runs, beforeIds, ref) {
  const fresh = (Array.isArray(runs) ? runs : []).filter(
    (run) => run && !beforeIds.has(String(run.databaseId)),
  );
  if (!fresh.length) return null;
  const sameRef = fresh.filter((run) => !run.headBranch || run.headBranch === ref);
  const pool = sameRef.length ? sameRef : fresh;
  pool.sort((a, b) => {
    const byTime = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    return byTime || Number(b.databaseId) - Number(a.databaseId);
  });
  const chosen = pool[0];
  return { id: String(chosen.databaseId), url: chosen.url || '' };
}

/**
 * 轮询新出现的 run。单次查询断网由 listWorkflowRuns 持续退避重试；
 * graceMs 只按「成功查询到无新 run」的时间累计，不把断网耗时算进去。
 */
export async function waitForRun(beforeIds, ref, opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    graceMs = RUN_DISCOVERY_GRACE_MS,
    pollMs = RUN_LIST_POLL_MS,
    announce = true,
    logger = DEFAULT_LOGGER,
    listRuns = (o) => listWorkflowRuns(o),
    nowFn = () => Date.now(),
  } = opts;
  let firstSeenAt = null;
  let announced = false;
  for (;;) {
    const runs = await listRuns({ ...opts, deadline, maxWaitMin, sleepFn, logger });
    const chosen = pickNewRun(runs, beforeIds, ref);
    if (chosen) return chosen;
    if (announce && !announced) {
      logger.log('[dashcam:github] 等待 Actions 创建运行记录…');
      announced = true;
    }
    const now = nowFn();
    if (firstSeenAt === null) firstSeenAt = now;
    const elapsed = now - firstSeenAt;
    if (elapsed >= graceMs) return null;
    const wait = waitWithinDeadline(
      Math.min(pollMs, graceMs - elapsed),
      deadline,
      maxWaitMin,
      '等待 Actions 创建运行记录',
    );
    await sleepFn(wait);
  }
}

/**
 * 触发 workflow_dispatch。gh workflow run 断网时无法确认 GitHub 是否已收到：
 * 先等网络恢复并探测新 run，确认 grace 内没有才重新触发，避免重复构建。
 */
export async function dispatchWorkflow(opts) {
  const {
    beforeIds,
    ref,
    channel,
    targetsArg,
    notes,
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    nowFn = () => Date.now(),
    logger = DEFAULT_LOGGER,
  } = opts;
  let attempt = 0;
  for (;;) {
    attempt++;
    checkDeadline(deadline, maxWaitMin, '触发工作流');
    logger.log(
      `[dashcam:github] 触发 ${WORKFLOW}（ref=${ref} channel=${channel} targets=${targetsArg}）` +
        `${attempt > 1 ? `（第 ${attempt} 次尝试）` : ''}…`,
    );
    const ret = spawnFn(workflowRunArgs(ref, channel, targetsArg, notes), {
      timeoutMs: GH_QUERY_TIMEOUT_MS,
    });
    if (!ret.error && ret.status === 0) {
      if (ret.stdout) process.stdout.write(ret.stdout);
      if (ret.stderr) process.stderr.write(ret.stderr);
      const parsed = parseRunUrl(`${ret.stdout || ''}\n${ret.stderr || ''}`);
      if (parsed) return parsed;
      logger.log('[dashcam:github] 触发输出中未解析到 run id，正在查询最新运行…');
      const found = await waitForRun(beforeIds, ref, {
        deadline,
        maxWaitMin,
        sleepFn,
        spawnFn,
        nowFn,
        logger,
      });
      if (found) return found;
      throw new Error(
        `已触发但未在 ${formatWait(RUN_DISCOVERY_GRACE_MS)} 内找到运行记录（${WORKFLOW} ref=${ref}）`,
      );
    }
    if (ret.error?.code === 'ENOENT') {
      throw new Error('找不到 gh CLI：请安装 GitHub CLI 并执行 gh auth login');
    }
    if (!isTransientGhFailure(ret)) {
      throw new Error(
        `触发工作流失败（exit ${ret.status ?? '?'}）：${ghFailureSummary(ret)}；` +
          `请确认 ${WORKFLOW} 已提交到默认分支、gh 具备 repo/workflow 权限且 Secret UPDATE_SIGN_KEY_PEM 已配置`,
      );
    }
    logger.warn(
      `[dashcam:github] 触发请求网络异常（${ghFailureSummary(ret)}），无法确认 GitHub 是否已收到；` +
        '先等待网络恢复并探测是否已创建运行，避免重复触发…',
    );
    const probed = await waitForRun(beforeIds, ref, {
      deadline,
      maxWaitMin,
      sleepFn,
      spawnFn,
      nowFn,
      logger,
      graceMs: DISPATCH_CONFIRM_GRACE_MS,
      pollMs: DISPATCH_PROBE_POLL_MS,
      announce: false,
    });
    if (probed) {
      logger.log(`[dashcam:github] 探测到已提交的 run ${probed.id}，无需重复触发`);
      return probed;
    }
    logger.warn('[dashcam:github] 网络恢复后仍未发现新 run，准备重新触发…');
  }
}

/** 构造 gh run rerun 参数（只重跑失败/被取消的 job，保留已成功产物）。 */
export function workflowRerunArgs(runId) {
  return ['run', 'rerun', String(runId), '--failed'];
}

async function fetchRunState(runId, opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    logger = DEFAULT_LOGGER,
  } = opts;
  const ret = await ghWithRetry(
    `查询工作流 run ${runId} 状态`,
    ['run', 'view', String(runId), '--json', 'status,conclusion,url,attempt,jobs'],
    { deadline, maxWaitMin, sleepFn, spawnFn, logger },
  );
  if (ret.status !== 0) {
    throw new Error(`查询工作流状态失败（run ${runId}）：${ghFailureSummary(ret)}`);
  }
  try {
    return JSON.parse(ret.stdout || '{}');
  } catch (e) {
    throw new Error(`解析工作流状态失败（run ${runId}）：${e.message}`, { cause: e });
  }
}

/** 轮询 run 状态直到 completed；minAttempt 用于跳过重跑前旧的 completed 状态。 */
export async function waitForRunResult(runId, opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    pollMs = RUN_STATUS_POLL_MS,
    spawnFn = spawnGh,
    logger = DEFAULT_LOGGER,
    minAttempt = 1,
    fetchState = (o) => fetchRunState(runId, o),
  } = opts;
  let lastStatus = '';
  for (;;) {
    checkDeadline(deadline, maxWaitMin, `等待工作流 run ${runId} 完成`);
    const info = await fetchState({ deadline, maxWaitMin, sleepFn, spawnFn, logger });
    const attempt = Number(info.attempt) || 1;
    if (attempt < minAttempt) {
      const wait = waitWithinDeadline(
        pollMs,
        deadline,
        maxWaitMin,
        `等待工作流 run ${runId} 第 ${minAttempt} 次尝试开始`,
      );
      await sleepFn(wait);
      continue;
    }
    const status = String(info.status || 'unknown').toLowerCase();
    const conclusion = String(info.conclusion || '').toLowerCase();
    if (status !== lastStatus) {
      logger.log(
        `[dashcam:github] run ${runId} 状态：${status}${attempt > 1 ? `（第 ${attempt} 次尝试）` : ''}`,
      );
      lastStatus = status;
    }
    if (status === 'completed') {
      return { id: String(runId), url: info.url || '', status, conclusion, attempt };
    }
    const wait = waitWithinDeadline(pollMs, deadline, maxWaitMin, `等待工作流 run ${runId} 完成`);
    await sleepFn(wait);
  }
}

/** 轮询 run 状态直到 completed；仅 completed 且 conclusion=success 才返回，否则抛错。 */
export async function waitForRunCompletion(runId, opts = {}) {
  const result = await waitForRunResult(runId, opts);
  if (result.conclusion !== 'success') {
    throw new Error(
      `工作流未成功（conclusion=${result.conclusion || 'unknown'}）：${result.url || `run ${runId}`}`,
    );
  }
  return result;
}

async function probeAttemptAbove(runId, previousAttempt, opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    graceMs = DISPATCH_CONFIRM_GRACE_MS,
    pollMs = DISPATCH_PROBE_POLL_MS,
    logger = DEFAULT_LOGGER,
    fetchState = (o) => fetchRunState(runId, o),
    nowFn = () => Date.now(),
  } = opts;
  const started = nowFn();
  for (;;) {
    checkDeadline(deadline, maxWaitMin, `确认重跑 run ${runId}`);
    const info = await fetchState({ deadline, maxWaitMin, sleepFn, spawnFn, logger });
    if ((Number(info.attempt) || 1) > previousAttempt) return info;
    const elapsed = nowFn() - started;
    if (elapsed >= graceMs) return null;
    const wait = waitWithinDeadline(
      Math.min(pollMs, graceMs - elapsed),
      deadline,
      maxWaitMin,
      `确认重跑 run ${runId}`,
    );
    await sleepFn(wait);
  }
}

/** 请求重跑失败任务；若请求响应丢失，先探测 attempt 是否已推进，避免重复重跑。 */
export async function rerunFailedRun(runId, previousAttempt, opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    logger = DEFAULT_LOGGER,
    fetchState = (o) => fetchRunState(runId, o),
    nowFn = () => Date.now(),
  } = opts;
  let failures = 0;
  for (;;) {
    checkDeadline(deadline, maxWaitMin, `重跑 run ${runId} 失败任务`);
    const ret = spawnFn(workflowRerunArgs(runId), { timeoutMs: GH_QUERY_TIMEOUT_MS });
    if (!ret.error && ret.status === 0) return;
    if (ret.error?.code === 'ENOENT') {
      throw new Error('找不到 gh CLI：请安装 GitHub CLI 并执行 gh auth login');
    }
    if (!isTransientGhFailure(ret)) {
      const info = await fetchState({ deadline, maxWaitMin, sleepFn, spawnFn, logger });
      if ((Number(info.attempt) || 1) > previousAttempt) return;
      throw new Error(`重跑失败任务失败（run ${runId}）：${ghFailureSummary(ret)}`);
    }
    logger.warn(
      `[dashcam:github] 重跑 run ${runId} 请求网络异常（${ghFailureSummary(ret)}），` +
        '先探测是否已受理，避免重复重跑…',
    );
    const info = await probeAttemptAbove(runId, previousAttempt, {
      deadline,
      maxWaitMin,
      sleepFn,
      spawnFn,
      logger,
      fetchState,
      nowFn,
    });
    if (info) {
      logger.log(
        `[dashcam:github] 探测到 run ${runId} 已进入第 ${Number(info.attempt)} 次尝试，无需重复重跑`,
      );
      return;
    }
    const delay = retryDelayMs(failures);
    failures++;
    const wait = waitWithinDeadline(delay, deadline, maxWaitMin, `重跑 run ${runId} 失败任务`);
    logger.warn(
      `[dashcam:github] 确认重跑请求未受理，${formatWait(wait)} 后重新发起（第 ${failures} 次）…`,
    );
    await sleepFn(wait);
  }
}

/** 等待工作流成功；失败/取消时按 retries 自动重跑失败任务并等待新 attempt。 */
export async function waitForRunSuccess(runId, opts = {}) {
  const { retries = DEFAULT_RUN_RETRIES, logger = DEFAULT_LOGGER, ...waitOpts } = opts;
  let retriesDone = 0;
  let minAttempt = 1;
  for (;;) {
    const result = await waitForRunResult(runId, { ...waitOpts, logger, minAttempt });
    if (result.conclusion === 'success') return result;
    const url = result.url || `run ${runId}`;
    if (retriesDone >= retries) {
      const prefix = retries > 0 ? `工作流重试 ${retries} 次后仍未成功` : '工作流未成功';
      throw new Error(`${prefix}（conclusion=${result.conclusion || 'unknown'}）：${url}`);
    }
    retriesDone++;
    logger.warn(
      `[dashcam:github] 工作流未成功（conclusion=${result.conclusion || 'unknown'}），` +
        `自动重跑失败任务（第 ${retriesDone}/${retries} 次重试）…`,
    );
    await rerunFailedRun(runId, result.attempt, { ...waitOpts, logger });
    minAttempt = result.attempt + 1;
  }
}

function locateArtifactRoot(tmpDir, artifact) {
  if (existsSync(join(tmpDir, 'oss', 'latest.json'))) return tmpDir;
  const nested = readdirSync(tmpDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(tmpDir, entry.name))
    .find((dir) => existsSync(join(dir, 'oss', 'latest.json')));
  if (!nested) throw new Error(`artifact ${artifact} 中找不到 oss/latest.json`);
  return nested;
}

/** 清理同 run/target 上次中断遗留的临时下载目录与备份目录。 */
function cleanupStaleDownloadDirs(root, runId, target) {
  const outRoot = join(root, 'dashcam', 'out');
  if (!existsSync(outRoot)) return;
  for (const entry of readdirSync(outRoot)) {
    if (
      entry.startsWith(`.download-${runId}-${target}-`) ||
      entry.startsWith(`.backup-${runId}-${target}-`)
    ) {
      rmSync(join(outRoot, entry), { recursive: true, force: true });
    }
  }
}

/** 原子替换正式目录：旧目录先改名为备份，新目录改名到位后再删备份；失败时恢复旧目录。 */
function replaceDirectoryAtomically(sourceDir, destDir, backupDir) {
  const hadExisting = existsSync(destDir);
  if (hadExisting) {
    rmSync(backupDir, { recursive: true, force: true });
    renameSync(destDir, backupDir);
  }
  try {
    renameSync(sourceDir, destDir);
  } catch (e) {
    if (hadExisting && !existsSync(destDir)) {
      try {
        renameSync(backupDir, destDir);
      } catch {}
    }
    throw e;
  }
  if (hadExisting) rmSync(backupDir, { recursive: true, force: true });
}

/** 下载单个 target 的 artifact，断网自动重试；校验 latest.json/归档 sha256 后原子替换正式目录。 */
export async function downloadTarget(runId, channel, target, opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    root = ROOT,
    logger = DEFAULT_LOGGER,
    onRetry = null,
    pid = process.pid,
  } = opts;
  const artifact = `dashcam-${channel}-${target}`;
  const outRoot = join(root, 'dashcam', 'out');
  const destDir = join(outRoot, channel, target);
  const tmpDir = join(outRoot, `.download-${runId}-${target}-${pid}`);
  const backupDir = join(outRoot, `.backup-${runId}-${target}-${pid}`);
  cleanupStaleDownloadDirs(root, runId, target);
  logger.log(`[dashcam:github] 下载 ${artifact} → ${destDir}`);
  let failures = 0;
  for (;;) {
    checkDeadline(deadline, maxWaitMin, `下载 ${artifact}`);
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
    const ret = spawnFn(['run', 'download', String(runId), '--name', artifact, '--dir', tmpDir], {
      timeoutMs: GH_DOWNLOAD_TIMEOUT_MS,
    });
    if (!ret.error && ret.status === 0) {
      if (ret.stdout && String(ret.stdout).trim()) logger.log(String(ret.stdout).trimEnd());
      if (ret.stderr && String(ret.stderr).trim()) logger.warn(String(ret.stderr).trimEnd());
      try {
        const sourceDir = locateArtifactRoot(tmpDir, artifact);
        const check = verifyArtifactDir(sourceDir, { channel, target });
        if (!check.ok) {
          throw new Error(`下载 artifact ${artifact} 校验失败：${check.reason}（run ${runId}）`);
        }
        mkdirSync(join(outRoot, channel), { recursive: true });
        replaceDirectoryAtomically(sourceDir, destDir, backupDir);
        return { target, destDir, latest: check.latest, sha256: check.sha256 };
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    }
    rmSync(tmpDir, { recursive: true, force: true });
    if (ret.error?.code === 'ENOENT') {
      throw new Error('找不到 gh CLI：请安装 GitHub CLI 并执行 gh auth login');
    }
    if (!isTransientGhFailure(ret)) {
      throw new Error(`下载 artifact ${artifact} 失败（run ${runId}）：${ghFailureSummary(ret)}`);
    }
    const delay = retryDelayMs(failures);
    failures++;
    const wait = waitWithinDeadline(delay, deadline, maxWaitMin, `下载 ${artifact}`);
    logger.warn(
      `[dashcam:github] 下载 ${artifact} 网络异常（${ghFailureSummary(ret)}），` +
        `${formatWait(wait)} 后重试（第 ${failures} 次）…`,
    );
    if (onRetry) onRetry({ retry: failures, delayMs: wait, error: ghFailureSummary(ret) });
    await sleepFn(wait);
  }
}

export function resumeCommand(taskId) {
  return `npm run pack:dashcam:github -- --resume=${taskId}`;
}

function persistedDownloadStates(task, opts = {}) {
  const { onlyDownloaded = false } = opts;
  const states = {};
  for (const target of task.params.targets) {
    const entry = task.targets?.[target];
    const status = entry?.status;
    if (status === 'downloaded') {
      states[target] = { status: 'downloaded' };
    } else if (!onlyDownloaded && status === 'downloading') {
      states[target] = { status: 'downloading' };
    } else if (!onlyDownloaded && status === 'download-failed') {
      states[target] = { status: 'download-failed', error: entry.error || '' };
    }
  }
  return states;
}

function refreshTaskProgress(task, run, downloadStates, progress) {
  const rows = computeTargetRows({
    targets: task.params.targets,
    run,
    downloadStates,
  });
  const view = { title: buildProgressTitle(task, run), rows };
  if (progress) progress.update(view);
  return view;
}

function formatCompletionLines(task) {
  const { channel, targets } = task.params;
  const done = targets.filter((target) => task.targets?.[target]?.status === 'downloaded').length;
  const lines = [`[dashcam:github] 任务 ${task.id} 完成（${done}/${targets.length}）：`];
  for (const target of targets) {
    lines.push(`  ${target.padEnd(14)} → dashcam/out/${channel}/${target}`);
  }
  lines.push(
    '[dashcam:github] 请按各 target 的 upload-instructions.txt 手动上传 OSS（先归档，最后 latest.json）',
  );
  return lines;
}

/**
 * 确保任务有对应 run：优先接续上次触发的 run；确认不存在才触发新的。
 * 触发前先把基线 run id 落盘，进程若在拿到响应前退出，续跑仍能探测并去重。
 */
async function ensureTaskRun(task, opts = {}) {
  const { deadline, maxWaitMin, spawnFn, sleepFn, nowFn, logger, root } = opts;
  const runOpts = { deadline, maxWaitMin, spawnFn, sleepFn, nowFn, logger };
  const { channel, ref, notes } = task.params;
  const targetsArg = task.params.targets.join(',');
  const savedBeforeIds = Array.isArray(task.github.beforeRunIds)
    ? task.github.beforeRunIds.map(String)
    : [];
  let latestRuns;
  if (savedBeforeIds.length) {
    latestRuns = await listWorkflowRuns(runOpts);
    const found = pickNewRun(latestRuns, new Set(savedBeforeIds), ref);
    if (found) return { id: found.id, url: found.url || '', adopted: true };
    logger.log('[dashcam:github] 未发现上次触发留下的 run，准备重新触发工作流…');
  } else {
    latestRuns = await listWorkflowRuns(runOpts);
  }
  const beforeIds = new Set((latestRuns || []).map((run) => String(run.databaseId)));
  task.github.beforeRunIds = [...beforeIds];
  task.phase = 'dispatching';
  saveTaskState(root, task);
  const run = await dispatchWorkflow({
    beforeIds,
    ref,
    channel,
    targetsArg,
    notes,
    deadline,
    maxWaitMin,
    sleepFn,
    spawnFn,
    nowFn,
    logger,
  });
  return { id: run.id, url: run.url || '', adopted: false };
}

/**
 * 等待任务对应 run 成功：失败/取消时按任务保存的 runRetries 自动重跑失败 job。
 * 重跑次数以 GitHub 的 attempt 为准（已用 = attempt - 1），因此进程在重跑请求后退出也不会重复重跑。
 * 每次轮询刷新每个 target 的构建进度并落盘检查点。
 */
export async function waitAndRetryTask(task, opts = {}) {
  const {
    root = ROOT,
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    nowFn = () => Date.now(),
    logger = DEFAULT_LOGGER,
    progress = null,
    pollMs = RUN_STATUS_POLL_MS,
    fetchState = (o) => fetchRunState(task.github.runId, o),
    saveState = (t) => saveTaskState(root, t),
  } = opts;
  const runId = String(task.github.runId);
  const retries = Number.isInteger(task.params.runRetries)
    ? task.params.runRetries
    : DEFAULT_RUN_RETRIES;
  let minAttempt = 1;
  let lastStatus = '';
  let lastSavedSig = '';
  for (;;) {
    checkDeadline(deadline, maxWaitMin, `等待工作流 run ${runId} 完成`);
    const info = await fetchState({ deadline, maxWaitMin, sleepFn, spawnFn, logger });
    const attempt = Number(info.attempt) || 1;
    if (attempt < minAttempt) {
      const wait = waitWithinDeadline(
        pollMs,
        deadline,
        maxWaitMin,
        `等待工作流 run ${runId} 第 ${minAttempt} 次尝试开始`,
      );
      await sleepFn(wait);
      continue;
    }
    const status = String(info.status || 'unknown').toLowerCase();
    const conclusion = String(info.conclusion || '').toLowerCase();
    const runView = {
      id: runId,
      url: info.url || task.github.url || '',
      status,
      conclusion,
      attempt,
      jobs: Array.isArray(info.jobs) ? info.jobs : [],
    };
    task.github.attempt = attempt;
    task.github.conclusion = conclusion;
    if (runView.url) task.github.url = runView.url;
    const view = refreshTaskProgress(
      task,
      runView,
      persistedDownloadStates(task, { onlyDownloaded: true }),
      progress,
    );
    for (const row of view.rows) {
      const entry = task.targets?.[row.target];
      if (!entry) continue;
      if (['downloaded', 'downloading', 'download-failed'].includes(entry.status)) continue;
      entry.status = row.status;
      entry.attempt = attempt;
      entry.error = row.status === 'failed' || row.status === 'cancelled' ? row.label : '';
    }
    const sig = JSON.stringify({
      attempt,
      status,
      conclusion,
      targets: Object.fromEntries(
        task.params.targets.map((target) => [target, task.targets?.[target]?.status || '']),
      ),
    });
    if (sig !== lastSavedSig) {
      saveState(task);
      lastSavedSig = sig;
    }
    if (status !== lastStatus) {
      logger.log(
        `[dashcam:github] run ${runId} 状态：${status}${attempt > 1 ? `（第 ${attempt} 次尝试）` : ''}`,
      );
      lastStatus = status;
    }
    if (status === 'completed') {
      if (conclusion === 'success') {
        return {
          id: runId,
          url: runView.url,
          status,
          conclusion,
          attempt,
          jobs: runView.jobs,
        };
      }
      const used = Math.max(0, attempt - 1);
      const url = runView.url || `run ${runId}`;
      if (used >= retries) {
        const prefix = retries > 0 ? `工作流重试 ${retries} 次后仍未成功` : '工作流未成功';
        throw new Error(`${prefix}（conclusion=${conclusion || 'unknown'}）：${url}`);
      }
      const retryNo = used + 1;
      logger.warn(
        `[dashcam:github] 工作流未成功（conclusion=${conclusion || 'unknown'}），` +
          `自动重跑失败任务（第 ${retryNo}/${retries} 次重试）…`,
      );
      task.phase = 'waiting';
      saveState(task);
      await rerunFailedRun(runId, attempt, {
        deadline,
        maxWaitMin,
        sleepFn,
        spawnFn,
        logger,
        fetchState,
        nowFn,
      });
      minAttempt = attempt + 1;
      continue;
    }
    const wait = waitWithinDeadline(pollMs, deadline, maxWaitMin, `等待工作流 run ${runId} 完成`);
    await sleepFn(wait);
  }
}

/**
 * 下载任务的全部 target：已下载且本地校验通过的跳过；其余逐个下载并记录检查点。
 * 某个 target 失败会继续下载后面的 target，最后汇总抛错，便于续跑只重试失败项。
 */
export async function downloadTaskTargets(task, opts = {}) {
  const {
    root = ROOT,
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    logger = DEFAULT_LOGGER,
    progress = null,
    runView = {
      id: task.github.runId,
      status: 'completed',
      conclusion: 'success',
      attempt: task.github.attempt || 1,
      jobs: [],
    },
  } = opts;
  const { channel } = task.params;
  const runId = String(task.github.runId);
  const downloadStates = persistedDownloadStates(task);
  const failures = [];
  const completed = [];
  for (const target of task.params.targets) {
    const entry = task.targets[target];
    const destDir = join(root, 'dashcam', 'out', channel, target);
    if (entry.status === 'downloaded') {
      const check = verifyArtifactDir(destDir, { channel, target });
      const recordedSha = String(entry.sha256 || '').toLowerCase();
      if (check.ok && (!recordedSha || recordedSha === check.sha256)) {
        downloadStates[target] = { status: 'downloaded' };
        refreshTaskProgress(task, runView, downloadStates, progress);
        logger.log(`[dashcam:github] ${target} 已下载且校验通过，跳过`);
        completed.push({ target, destDir, skipped: true });
        continue;
      }
      logger.warn(
        `[dashcam:github] ${target} 本地已下载记录校验未通过（${check.reason}），重新下载…`,
      );
    }
    entry.status = 'downloading';
    entry.error = '';
    downloadStates[target] = { status: 'downloading', retry: 0 };
    saveTaskState(root, task);
    refreshTaskProgress(task, runView, downloadStates, progress);
    try {
      const item = await downloadTarget(runId, channel, target, {
        root,
        deadline,
        maxWaitMin,
        sleepFn,
        spawnFn,
        logger,
        onRetry: ({ retry }) => {
          entry.status = 'downloading';
          downloadStates[target] = { status: 'downloading', retry };
          refreshTaskProgress(task, runView, downloadStates, progress);
        },
      });
      entry.status = 'downloaded';
      entry.latest = item.latest || '';
      entry.sha256 = item.sha256 || '';
      entry.error = '';
      downloadStates[target] = { status: 'downloaded' };
      saveTaskState(root, task);
      refreshTaskProgress(task, runView, downloadStates, progress);
      logger.log(`[dashcam:github] ${target} → ${item.destDir}`);
      completed.push(item);
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      entry.status = 'download-failed';
      entry.error = message;
      downloadStates[target] = { status: 'download-failed', error: message };
      saveTaskState(root, task);
      refreshTaskProgress(task, runView, downloadStates, progress);
      logger.warn(`[dashcam:github] ${target} 下载失败：${message}`);
      failures.push({ target, error: message });
    }
  }
  if (failures.length) {
    throw new Error(
      `有 ${failures.length} 个 target 下载失败（${failures.map((item) => item.target).join(', ')}）；` +
        '可续跑只重试失败项',
    );
  }
  return { completed };
}

function verifyCompletedTaskArtifacts(task, root, logger) {
  const { channel, targets } = task.params;
  let allOk = true;
  for (const target of targets) {
    const entry = task.targets?.[target];
    if (!entry || entry.status !== 'downloaded') {
      allOk = false;
      continue;
    }
    const destDir = join(root, 'dashcam', 'out', channel, target);
    const check = verifyArtifactDir(destDir, { channel, target });
    const recordedSha = String(entry.sha256 || '').toLowerCase();
    if (!check.ok || (recordedSha && recordedSha !== check.sha256)) {
      const reason = check.ok ? 'sha256 与任务记录不一致' : check.reason;
      logger.warn(`[dashcam:github] ${target} 本地产物校验未通过（${reason}），需要重新下载`);
      entry.status = 'pending';
      entry.error = `本地产物校验未通过：${reason}`;
      allOk = false;
      continue;
    }
    entry.latest = check.latest || entry.latest;
    entry.sha256 = check.sha256;
  }
  return allOk;
}

async function executeTask(task, ctx) {
  const { root, deadline, maxWaitMin, spawnFn, sleepFn, nowFn, logger, progress, noWait, pollMs } =
    ctx;
  if (task.phase === 'completed') {
    if (verifyCompletedTaskArtifacts(task, root, logger)) {
      saveTaskState(root, task);
      refreshTaskProgress(
        task,
        {
          id: task.github.runId,
          status: 'completed',
          conclusion: 'success',
          attempt: task.github.attempt || 1,
          jobs: [],
        },
        persistedDownloadStates(task),
        progress,
      );
      logger.log(`[dashcam:github] 任务 ${task.id} 已完成，本地产物校验通过`);
      progress.finish(formatCompletionLines(task));
      return;
    }
    saveTaskState(root, task);
  }
  const baseOpts = { deadline, maxWaitMin, spawnFn, sleepFn, nowFn, logger };
  await ensureGhReady(baseOpts);
  if (!task.github.runId) {
    const run = await ensureTaskRun(task, { ...baseOpts, root });
    task.github.runId = String(run.id);
    task.github.url = run.url || '';
    task.github.attempt = Math.max(1, Number(task.github.attempt) || 1);
    task.github.beforeRunIds = [];
    task.phase = 'waiting';
    saveTaskState(root, task);
    logger.log(
      run.adopted
        ? `[dashcam:github] 探测到已创建的 run ${run.id}，接续该 run${run.url ? `：${run.url}` : ''}`
        : `[dashcam:github] 已触发 run ${run.id}${run.url ? `：${run.url}` : ''}`,
    );
  } else {
    logger.log(
      `[dashcam:github] 复用已有 run ${task.github.runId}${task.github.url ? `：${task.github.url}` : ''}`,
    );
  }
  task.phase = 'waiting';
  task.lastError = '';
  saveTaskState(root, task);
  if (noWait) {
    logger.log(`[dashcam:github] --no-wait：未等待结果；稍后续跑：${resumeCommand(task.id)}`);
    return;
  }
  const activeLogger = {
    log: (message) => progress.log(String(message)),
    warn: (message) => progress.log(String(message)),
  };
  const initialRun = {
    id: task.github.runId,
    status: '',
    conclusion: task.github.conclusion || '',
    attempt: task.github.attempt || 1,
    jobs: [],
  };
  refreshTaskProgress(
    task,
    initialRun,
    persistedDownloadStates(task, { onlyDownloaded: true }),
    progress,
  );
  const waited = await waitAndRetryTask(task, {
    root,
    deadline,
    maxWaitMin,
    spawnFn,
    sleepFn,
    nowFn,
    logger: activeLogger,
    progress,
    pollMs,
  });
  task.github.attempt = waited.attempt;
  task.github.conclusion = 'success';
  task.github.url = waited.url || task.github.url;
  task.phase = 'downloading';
  saveTaskState(root, task);
  const runView = {
    id: task.github.runId,
    status: 'completed',
    conclusion: 'success',
    attempt: waited.attempt,
    url: task.github.url,
    jobs: waited.jobs || [],
  };
  await downloadTaskTargets(task, {
    root,
    deadline,
    maxWaitMin,
    spawnFn,
    sleepFn,
    logger: activeLogger,
    progress,
    runView,
  });
  task.phase = 'completed';
  task.lastError = '';
  saveTaskState(root, task);
  progress.finish(formatCompletionLines(task));
}

/**
 * 执行一次完整打包任务（新建或 --resume 续跑），供 CLI 与无网络单测共用。
 * 返回任务状态；失败时保存检查点并抛出带 reported 标记的错误。
 */
export async function runPackTask(opts = {}) {
  const {
    root = ROOT,
    resumeId = null,
    params = null,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    runRetries,
    noWait = false,
    progressEnabled = true,
    progress: injectedProgress,
    stream = process.stdout,
    isTTY = Boolean(stream?.isTTY),
    color,
    width,
    spawnFn = spawnGh,
    sleepFn = sleep,
    nowFn = () => Date.now(),
    logger = DEFAULT_LOGGER,
    pollMs = RUN_STATUS_POLL_MS,
  } = opts;
  const deadline = maxWaitMin > 0 ? Date.now() + maxWaitMin * 60_000 : Infinity;
  let task;
  let releaseLock;
  if (resumeId) {
    task = loadTaskState(root, resumeId);
    if (runRetries !== undefined) task.params.runRetries = runRetries;
    releaseLock = acquireTaskLock(root, task.id);
    logger.log(
      `[dashcam:github] 续跑任务 ${task.id}（channel=${task.params.channel} ` +
        `targets=${task.params.targets.join(',')} ref=${task.params.ref}）`,
    );
  } else {
    task = createTask(root, params, {});
    releaseLock = acquireTaskLock(root, task.id);
    logger.log(`[dashcam:github] 任务编号：${task.id}`);
    logger.log(`[dashcam:github] 续跑命令：${resumeCommand(task.id)}`);
  }
  const progress =
    injectedProgress ?? createProgressUI({ stream, isTTY, enabled: progressEnabled, color, width });
  try {
    await executeTask(task, {
      root,
      deadline,
      maxWaitMin,
      spawnFn,
      sleepFn,
      nowFn,
      logger,
      progress,
      noWait,
      pollMs,
    });
    return task;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    task.phase = 'failed';
    task.lastError = err.message;
    try {
      saveTaskState(root, task);
    } catch {}
    progress.finish([
      `[dashcam:github] ${err.message}`,
      `[dashcam:github] 任务 ${task.id} 未完成，进度已保存；续跑：${resumeCommand(task.id)}`,
    ]);
    err.reported = true;
    throw err;
  } finally {
    if (releaseLock) releaseLock();
  }
}

/** 将 gh 参数格式化为可读命令（仅 dry-run 展示）。 */
function formatCommand(args) {
  return `gh ${args.map((arg) => (/[\s"]/u.test(arg) ? JSON.stringify(arg) : arg)).join(' ')}`;
}

function printResumeDryRun(task, opts) {
  const { maxWaitMin, effectiveRetries } = opts;
  const { channel, targets, ref, notes } = task.params;
  const runId = task.github.runId || '<run-id>';
  const waitLabel = maxWaitMin > 0 ? `${maxWaitMin} 分钟` : '不限';
  console.log(
    `[dashcam:github] dry-run 续跑：任务 ${task.id} channel=${channel} ` +
      `targets=${targets.join(',')} ref=${ref} notes=${notes || '(空)'} ` +
      `max-wait-min=${maxWaitMin} run-retries=${effectiveRetries}`,
  );
  console.log(
    `  状态文件：${taskStatePath(ROOT, task.id)}（phase=${task.phase}，` +
      `runId=${task.github.runId || '(尚未创建)'}，attempt=${task.github.attempt || 0}）`,
  );
  if (!task.github.runId) {
    console.log('  尚未创建 run：先探测已保存基线中是否有新 run，确认没有才重新触发工作流');
  } else {
    console.log(`  复用 run ${task.github.runId}，不重复触发工作流`);
  }
  console.log(
    `  gh run view ${runId} --json status,conclusion,url,attempt,jobs` +
      `（轮询并显示每 target 进度；网络异常自动重试，最长等待 ${waitLabel}）`,
  );
  if (effectiveRetries > 0) {
    console.log(
      `  gh run rerun ${runId} --failed（失败/取消时按 attempt 自动重跑失败任务，最多 ${effectiveRetries} 次）`,
    );
  }
  for (const target of targets) {
    const status = task.targets?.[target]?.status || 'pending';
    const action =
      status === 'downloaded'
        ? '校验本地已下载产物，通过则跳过，否则重新下载'
        : 'gh run download 到临时目录，校验 latest.json 与 sha256 后原子替换正式目录';
    console.log(`  ${target}（当前 ${status}）：${action}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (hasFlag(argv, 'help') || argv.includes('-h')) {
    printHelp();
    return;
  }
  try {
    assertKnownArgs(argv);
  } catch (e) {
    fail(e.message || String(e));
  }

  let resumeId = null;
  const rawResume = argVal(argv, 'resume');
  if (rawResume !== undefined) {
    const value = String(rawResume).trim();
    if (!value) {
      fail('--resume 需要任务编号（例如 --resume=dc-20261222-004512-7f3a）');
    }
    try {
      resumeId = assertTaskId(value);
    } catch (e) {
      fail(e.message || String(e));
    }
    const conflicts = ['channel', 'targets', 'notes', 'ref'].filter(
      (key) => argVal(argv, key) !== undefined,
    );
    if (conflicts.length) {
      fail(
        `--resume 沿用保存的参数，不能同时指定 ${conflicts.map((key) => `--${key}`).join(' / ')}`,
      );
    }
    if (hasFlag(argv, 'no-wait')) {
      fail('--resume 不能与 --no-wait 同用（续跑用于等待、重跑与下载）');
    }
    if (hasFlag(argv, 'print-matrix')) {
      fail('--resume 不能与 --print-matrix 同用');
    }
  }

  let maxWaitMin;
  try {
    maxWaitMin = parseMaxWaitMin(argVal(argv, 'max-wait-min'));
  } catch (e) {
    fail(e.message || String(e));
  }
  const hasRunRetries = argVal(argv, 'run-retries') !== undefined;
  let runRetries;
  try {
    runRetries = parseRunRetries(argVal(argv, 'run-retries'));
  } catch (e) {
    fail(e.message || String(e));
  }
  const progressEnabled = !hasFlag(argv, 'no-progress');

  if (resumeId) {
    let task;
    try {
      task = loadTaskState(ROOT, resumeId);
    } catch (e) {
      fail(e.message || String(e));
    }
    const effectiveRetries = hasRunRetries ? runRetries : task.params.runRetries;
    if (hasFlag(argv, 'dry-run')) {
      printResumeDryRun(task, { maxWaitMin, effectiveRetries });
      return;
    }
    try {
      await runPackTask({
        resumeId: task.id,
        maxWaitMin,
        runRetries: hasRunRetries ? runRetries : undefined,
        noWait: false,
        progressEnabled,
      });
    } catch (e) {
      if (e?.reported) process.exit(1);
      fail(e && e.message ? e.message : String(e));
    }
    return;
  }

  const channel = String(argVal(argv, 'channel') || 'snapshot').trim();
  if (channel !== 'snapshot' && channel !== 'release') {
    fail(`--channel 只支持 snapshot / release，收到：${channel}`);
  }
  let targets;
  try {
    targets = parseTargets(argVal(argv, 'targets') ?? 'core');
  } catch (e) {
    fail(e.message || String(e));
  }
  if (!targets.length) fail('--targets 不能为空（可用 core / all / 具体 target 列表）');
  const targetsArg = targets.join(',');
  const notes = String(argVal(argv, 'notes') ?? '').trim();
  const ref = String(argVal(argv, 'ref') || 'main').trim();

  if (hasFlag(argv, 'print-matrix')) {
    console.log(`matrix=${JSON.stringify(matrixFor(targets))}`);
    return;
  }

  const noWait = hasFlag(argv, 'no-wait');
  if (hasFlag(argv, 'dry-run')) {
    console.log(
      `[dashcam:github] dry-run：channel=${channel} targets=${targetsArg} ref=${ref} ` +
        `notes=${notes || '(空)'} max-wait-min=${maxWaitMin} run-retries=${runRetries}`,
    );
    console.log(`  ${formatCommand(workflowRunArgs(ref, channel, targetsArg, notes))}`);
    console.log(
      '  任务状态将保存到 dashcam/out/.tasks/<任务编号>.json（开始时打印编号与续跑命令）',
    );
    if (noWait) {
      console.log(
        '  --no-wait：只触发并确认 run 创建，不等待也不下载；之后用 --resume=<编号> 续跑',
      );
    } else {
      const waitLabel = maxWaitMin > 0 ? `${maxWaitMin} 分钟` : '不限';
      console.log(
        `  gh run view <run-id> --json status,conclusion,url,attempt,jobs` +
          `（轮询并显示每 target 进度；网络异常自动重试，最长等待 ${waitLabel}）`,
      );
      if (runRetries > 0) {
        console.log(
          `  gh run rerun <run-id> --failed（工作流失败/取消时自动重跑失败任务，最多 ${runRetries} 次）`,
        );
      }
      for (const target of targets) {
        console.log(
          `  gh run download <run-id> --name dashcam-${channel}-${target} ` +
            `--dir 临时目录 → 校验 latest.json 与 sha256 → 原子替换 dashcam/out/${channel}/${target}`,
        );
      }
    }
    return;
  }

  try {
    await runPackTask({
      params: { channel, targets, ref, notes, runRetries },
      maxWaitMin,
      runRetries,
      noWait,
      progressEnabled,
    });
  } catch (e) {
    if (e?.reported) process.exit(1);
    fail(e && e.message ? e.message : String(e));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((e) => fail(e && e.message ? e.message : String(e)));
}
