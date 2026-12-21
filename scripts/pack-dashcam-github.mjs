#!/usr/bin/env node
// dashcam GitHub Actions 打包：本机经 gh 触发 workflow_dispatch → 等待运行 → 下载各 target artifact。
// 网络抖动自动退避重试（触发响应丢失先探测是否已创建 run 再决定重发，避免重复触发）。
// workflow 仍只在 runner 内直接调用 scripts/pack-dashcam-ci.mjs 构建单个 target；本脚本不直连 OSS。
// 用法：npm run pack:dashcam:github -- [--channel=snapshot|release] [--targets=core|all|...]
//       [--notes=...] [--ref=main] [--max-wait-min=180] [--no-wait] [--dry-run] [--print-matrix]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argVal, hasFlag, matrixFor, parseTargets, ROOT } from './lib/dashcam-pack.mjs';

const WORKFLOW = 'dashcam-build.yml';
export const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000, 60000];
export const DEFAULT_MAX_WAIT_MIN = 180;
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

const VALUE_OPTIONS = new Set(['channel', 'targets', 'notes', 'ref', 'max-wait-min']);
const FLAG_OPTIONS = new Set(['--help', '--print-matrix', '--dry-run', '--no-wait']);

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

选项：
  --targets=core|all|<逗号分隔 target>  目标平台（缺省 core）
  --notes=<text>                       更新说明（写入 latest.json）
  --ref=<branch|tag>                   运行 workflow 的 ref（缺省 main）
  --max-wait-min=<分钟>                网络异常重试与等待总时限（缺省 ${DEFAULT_MAX_WAIT_MIN}；0 表示不限）
  --print-matrix                       只在本地打印 Actions 矩阵，不触发
  --dry-run                            只打印将执行的 gh 命令，不触发
  --no-wait                            触发并确认 run 创建后立即返回，不等待也不下载产物

说明：
  通过 gh 触发 ${WORKFLOW}，等待完成后把每个 artifact 下载到
  dashcam/out/<channel>/<target>/{oss,portable,upload-instructions.txt}；
  网络中断时自动按 2s→5s→10s→20s→30s→60s 退避重试；触发响应丢失时先探测
  是否已创建 run 再决定是否重发，避免重复触发；等待阶段轮询状态，下载失败会重试。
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
    console.warn(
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
    { deadline, maxWaitMin, sleepFn, spawnFn },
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
    listRuns = (o) => listWorkflowRuns(o),
    nowFn = () => Date.now(),
  } = opts;
  let firstSeenAt = null;
  let announced = false;
  for (;;) {
    const runs = await listRuns({ ...opts, deadline, maxWaitMin, sleepFn });
    const chosen = pickNewRun(runs, beforeIds, ref);
    if (chosen) return chosen;
    if (announce && !announced) {
      console.log('[dashcam:github] 等待 Actions 创建运行记录…');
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
  } = opts;
  let attempt = 0;
  for (;;) {
    attempt++;
    checkDeadline(deadline, maxWaitMin, '触发工作流');
    console.log(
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
      console.log('[dashcam:github] 触发输出中未解析到 run id，正在查询最新运行…');
      const found = await waitForRun(beforeIds, ref, {
        deadline,
        maxWaitMin,
        sleepFn,
        spawnFn,
        nowFn,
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
    console.warn(
      `[dashcam:github] 触发请求网络异常（${ghFailureSummary(ret)}），无法确认 GitHub 是否已收到；` +
        '先等待网络恢复并探测是否已创建运行，避免重复触发…',
    );
    const probed = await waitForRun(beforeIds, ref, {
      deadline,
      maxWaitMin,
      sleepFn,
      spawnFn,
      nowFn,
      graceMs: DISPATCH_CONFIRM_GRACE_MS,
      pollMs: DISPATCH_PROBE_POLL_MS,
      announce: false,
    });
    if (probed) {
      console.log(`[dashcam:github] 探测到已提交的 run ${probed.id}，无需重复触发`);
      return probed;
    }
    console.warn('[dashcam:github] 网络恢复后仍未发现新 run，准备重新触发…');
  }
}

/** 轮询 run 状态直到 completed；网络错误持续重试，仅 completed 且非 success 才判失败。 */
export async function waitForRunCompletion(runId, opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    pollMs = RUN_STATUS_POLL_MS,
    spawnFn = spawnGh,
    fetchState = async (o) => {
      const ret = await ghWithRetry(
        `查询工作流 run ${runId} 状态`,
        ['run', 'view', String(runId), '--json', 'status,conclusion,url'],
        o,
      );
      if (ret.status !== 0) {
        throw new Error(`查询工作流状态失败（run ${runId}）：${ghFailureSummary(ret)}`);
      }
      try {
        return JSON.parse(ret.stdout || '{}');
      } catch (e) {
        throw new Error(`解析工作流状态失败（run ${runId}）：${e.message}`, { cause: e });
      }
    },
  } = opts;
  let lastStatus = '';
  for (;;) {
    checkDeadline(deadline, maxWaitMin, `等待工作流 run ${runId} 完成`);
    const info = await fetchState({ deadline, maxWaitMin, sleepFn, spawnFn });
    const status = String(info.status || 'unknown').toLowerCase();
    const conclusion = String(info.conclusion || '').toLowerCase();
    if (status !== lastStatus) {
      console.log(`[dashcam:github] run ${runId} 状态：${status}`);
      lastStatus = status;
    }
    if (status === 'completed') {
      if (conclusion === 'success') {
        return { id: String(runId), url: info.url || '', conclusion };
      }
      throw new Error(
        `工作流未成功（conclusion=${conclusion || 'unknown'}）：${info.url || `run ${runId}`}`,
      );
    }
    const wait = waitWithinDeadline(pollMs, deadline, maxWaitMin, `等待工作流 run ${runId} 完成`);
    await sleepFn(wait);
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

/** 下载单个 target 的 artifact，断网自动重试；每次重建临时目录，校验后再替换正式目录。 */
export async function downloadTarget(runId, channel, target, opts = {}) {
  const {
    deadline = Infinity,
    maxWaitMin = DEFAULT_MAX_WAIT_MIN,
    sleepFn = sleep,
    spawnFn = spawnGh,
    root = ROOT,
  } = opts;
  const artifact = `dashcam-${channel}-${target}`;
  const destDir = join(root, 'dashcam', 'out', channel, target);
  const tmpDir = join(root, 'dashcam', 'out', `.download-${runId}-${target}`);
  console.log(`[dashcam:github] 下载 ${artifact} → ${destDir}`);
  let failures = 0;
  for (;;) {
    checkDeadline(deadline, maxWaitMin, `下载 ${artifact}`);
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
    const ret = spawnFn(['run', 'download', String(runId), '--name', artifact, '--dir', tmpDir], {
      timeoutMs: GH_DOWNLOAD_TIMEOUT_MS,
    });
    if (!ret.error && ret.status === 0) {
      if (ret.stdout) process.stdout.write(ret.stdout);
      if (ret.stderr) process.stderr.write(ret.stderr);
      try {
        const sourceDir = locateArtifactRoot(tmpDir, artifact);
        rmSync(destDir, { recursive: true, force: true });
        mkdirSync(join(root, 'dashcam', 'out', channel), { recursive: true });
        renameSync(sourceDir, destDir);
        return { target, destDir };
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
    console.warn(
      `[dashcam:github] 下载 ${artifact} 网络异常（${ghFailureSummary(ret)}），` +
        `${formatWait(wait)} 后重试（第 ${failures} 次）…`,
    );
    await sleepFn(wait);
  }
}

/** 将 gh 参数格式化为可读命令（仅 dry-run 展示）。 */
function formatCommand(args) {
  return `gh ${args.map((arg) => (/[\s"]/u.test(arg) ? JSON.stringify(arg) : arg)).join(' ')}`;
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

  let maxWaitMin;
  try {
    maxWaitMin = parseMaxWaitMin(argVal(argv, 'max-wait-min'));
  } catch (e) {
    fail(e.message || String(e));
  }

  if (hasFlag(argv, 'print-matrix')) {
    console.log(`matrix=${JSON.stringify(matrixFor(targets))}`);
    return;
  }

  const noWait = hasFlag(argv, 'no-wait');
  if (hasFlag(argv, 'dry-run')) {
    console.log(
      `[dashcam:github] dry-run：channel=${channel} targets=${targetsArg} ref=${ref} ` +
        `notes=${notes || '(空)'} max-wait-min=${maxWaitMin}`,
    );
    console.log(`  ${formatCommand(workflowRunArgs(ref, channel, targetsArg, notes))}`);
    if (noWait) {
      console.log('  --no-wait：只触发并确认 run 创建，不等待也不下载');
    } else {
      const waitLabel = maxWaitMin > 0 ? `${maxWaitMin} 分钟` : '不限';
      console.log(
        `  gh run view <run-id> --json status,conclusion,url（轮询；网络异常自动重试，最长等待 ${waitLabel}）`,
      );
      for (const target of targets) {
        console.log(
          `  gh run download <run-id> --name dashcam-${channel}-${target} ` +
            `--dir dashcam/out/${channel}/${target}（失败自动重试并校验 oss/latest.json）`,
        );
      }
    }
    return;
  }

  const deadline = maxWaitMin > 0 ? Date.now() + maxWaitMin * 60_000 : Infinity;
  const retryOpts = { deadline, maxWaitMin };
  try {
    await ensureGhReady(retryOpts);
    const beforeRuns = await listWorkflowRuns(retryOpts);
    const beforeIds = new Set(beforeRuns.map((run) => String(run.databaseId)));
    const run = await dispatchWorkflow({
      beforeIds,
      ref,
      channel,
      targetsArg,
      notes,
      deadline,
      maxWaitMin,
    });
    console.log(`[dashcam:github] 已触发 run ${run.id}${run.url ? `：${run.url}` : ''}`);
    if (noWait) {
      console.log(
        '[dashcam:github] --no-wait：未等待结果；稍后用 gh run watch / gh run download 获取产物',
      );
      return;
    }
    console.log('[dashcam:github] 等待工作流完成…');
    const done = await waitForRunCompletion(run.id, { deadline, maxWaitMin });
    const finalUrl = done.url || run.url;
    console.log(`[dashcam:github] 工作流成功${finalUrl ? `：${finalUrl}` : ''}，下载产物…`);
    for (const target of targets) {
      const item = await downloadTarget(run.id, channel, target, { deadline, maxWaitMin });
      console.log(`[dashcam:github] ${item.target} → ${item.destDir}`);
    }
    console.log(
      '[dashcam:github] 完成；请按各 target 的 upload-instructions.txt 手动上传 OSS（先归档，最后 latest.json）',
    );
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((e) => fail(e && e.message ? e.message : String(e)));
}
