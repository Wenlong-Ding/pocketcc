#!/usr/bin/env node
// dashcam GitHub Actions 打包：本机经 gh 触发 workflow_dispatch → 等待运行 → 下载各 target artifact。
// workflow 仍只在 runner 内直接调用 scripts/pack-dashcam-ci.mjs 构建单个 target；本脚本不直连 OSS。
// 用法：npm run pack:dashcam:github -- [--channel=snapshot|release] [--targets=core|all|...]
//       [--notes=...] [--ref=main] [--no-wait] [--dry-run] [--print-matrix]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { argVal, hasFlag, matrixFor, parseTargets, ROOT } from './lib/dashcam-pack.mjs';

const WORKFLOW = 'dashcam-build.yml';
const argv = process.argv.slice(2);

if (hasFlag(argv, 'help') || argv.includes('-h')) {
  console.log(`dashcam GitHub Actions 打包（本机触发并下载产物）

用法：
  npm run pack:dashcam:github -- [--channel=snapshot|release] [选项]

选项：
  --targets=core|all|<逗号分隔 target>  目标平台（缺省 core）
  --notes=<text>                       更新说明（写入 latest.json）
  --ref=<branch|tag>                   运行 workflow 的 ref（缺省 main）
  --print-matrix                       只在本地打印 Actions 矩阵，不触发
  --dry-run                            只打印将执行的 gh 命令，不触发
  --no-wait                            触发后立即返回，不等待也不下载产物

说明：
  通过 gh 触发 ${WORKFLOW}，等待完成后把每个 artifact 下载到
  dashcam/out/<channel>/<target>/{oss,portable,upload-instructions.txt}；
  上传 OSS 仍由人工执行（先归档，最后 latest.json）。
  前提：gh 已安装并登录（gh auth login）、工作流已在默认分支、
  Secret UPDATE_SIGN_KEY_PEM 已配置。`);
  process.exit(0);
}

/** 报错退出。 */
function fail(message) {
  console.error(`[dashcam:github] ${message}`);
  process.exit(1);
}

/** 延时不阻塞主流程（用于轮询新创建的 workflow run）。 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 执行 gh 并捕获输出。 */
function ghCapture(args) {
  const ret = spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8' });
  if (ret.error) {
    if (ret.error.code === 'ENOENT') {
      throw new Error('找不到 gh CLI：请安装 GitHub CLI 并执行 gh auth login');
    }
    throw new Error(`执行 gh 失败：${ret.error.message}`);
  }
  return ret;
}

/** 校验 gh 可用且已登录。 */
function ensureGhReady() {
  const version = ghCapture(['--version']);
  if (version.status !== 0) throw new Error('gh CLI 不可用：请重新安装 GitHub CLI');
  const auth = ghCapture(['auth', 'status']);
  if (auth.status !== 0) throw new Error('gh 尚未登录：请先执行 gh auth login');
}

/** 读取最近的 workflow_dispatch 运行记录。 */
function listWorkflowRuns() {
  const ret = ghCapture([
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
  ]);
  if (ret.status !== 0) return [];
  try {
    const list = JSON.parse(ret.stdout || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** 从 gh 输出中解析 run URL 与 id。 */
function parseRunUrl(text) {
  const hit = /(https?:\/\/[^\s]+\/actions\/runs\/(\d+))/.exec(text || '');
  return hit ? { id: hit[2], url: hit[1] } : null;
}

/** 构造 gh workflow run 参数。 */
function workflowRunArgs(ref, channel, targetsArg, notes) {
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

/** 在触发后轮询新出现的 run。 */
async function waitForRun(beforeIds, ref) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const fresh = listWorkflowRuns().filter((run) => !beforeIds.has(String(run.databaseId)));
    if (fresh.length) {
      const sameRef = fresh.filter((run) => !run.headBranch || run.headBranch === ref);
      const pool = sameRef.length ? sameRef : fresh;
      pool.sort((a, b) => {
        const byTime = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
        return byTime || Number(b.databaseId) - Number(a.databaseId);
      });
      const chosen = pool[0];
      return { id: String(chosen.databaseId), url: chosen.url || '' };
    }
    if (attempt === 0) console.log('[dashcam:github] 等待 Actions 创建运行记录…');
    await sleep(2000);
  }
  return null;
}

/** 触发 workflow_dispatch，返回可直接解析到的 run 信息（可能为空）。 */
function dispatchWorkflow(ref, channel, targetsArg, notes) {
  const ret = ghCapture(workflowRunArgs(ref, channel, targetsArg, notes));
  if (ret.stdout) process.stdout.write(ret.stdout);
  if (ret.stderr) process.stderr.write(ret.stderr);
  if (ret.status !== 0) {
    throw new Error(
      `触发工作流失败（exit ${ret.status}）：请确认 ${WORKFLOW} 已提交到默认分支、` +
        'gh 具备 repo/workflow 权限且 Secret UPDATE_SIGN_KEY_PEM 已配置',
    );
  }
  return parseRunUrl(`${ret.stdout || ''}\n${ret.stderr || ''}`);
}

/** 下载单个 target 的 artifact 到 dashcam/out/<channel>/<target>/。 */
function downloadTarget(runId, channel, target) {
  const artifact = `dashcam-${channel}-${target}`;
  const destDir = join(ROOT, 'dashcam', 'out', channel, target);
  const tmpDir = join(ROOT, 'dashcam', 'out', `.download-${runId}-${target}`);
  rmSync(tmpDir, { recursive: true, force: true });
  mkdirSync(tmpDir, { recursive: true });
  try {
    console.log(`[dashcam:github] 下载 ${artifact} → ${destDir}`);
    const ret = spawnSync(
      'gh',
      ['run', 'download', String(runId), '--name', artifact, '--dir', tmpDir],
      { cwd: ROOT, stdio: 'inherit' },
    );
    if (ret.error) throw new Error(`执行 gh run download 失败：${ret.error.message}`);
    if (ret.status !== 0) throw new Error(`下载 artifact ${artifact} 失败（run ${runId}）`);
    let sourceDir = tmpDir;
    if (!existsSync(join(tmpDir, 'oss', 'latest.json'))) {
      const nested = readdirSync(tmpDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(tmpDir, entry.name))
        .find((dir) => existsSync(join(dir, 'oss', 'latest.json')));
      if (!nested) throw new Error(`artifact ${artifact} 中找不到 oss/latest.json`);
      sourceDir = nested;
    }
    rmSync(destDir, { recursive: true, force: true });
    mkdirSync(join(ROOT, 'dashcam', 'out', channel), { recursive: true });
    renameSync(sourceDir, destDir);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  return { target, destDir };
}

/** 将 gh 参数格式化为可读命令（仅 dry-run 展示）。 */
function formatCommand(args) {
  return `gh ${args.map((arg) => (/[\s"]/u.test(arg) ? JSON.stringify(arg) : arg)).join(' ')}`;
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
  process.exit(0);
}

const noWait = hasFlag(argv, 'no-wait');
if (hasFlag(argv, 'dry-run')) {
  console.log(
    `[dashcam:github] dry-run：channel=${channel} targets=${targetsArg} ref=${ref} notes=${notes || '(空)'}`,
  );
  console.log(`  ${formatCommand(workflowRunArgs(ref, channel, targetsArg, notes))}`);
  if (noWait) {
    console.log('  --no-wait：只触发，不等待也不下载');
  } else {
    console.log('  gh run watch <run-id> --exit-status');
    for (const target of targets) {
      console.log(
        `  gh run download <run-id> --name dashcam-${channel}-${target} --dir dashcam/out/${channel}/${target}`,
      );
    }
  }
  process.exit(0);
}

try {
  ensureGhReady();
  const beforeIds = new Set(listWorkflowRuns().map((run) => String(run.databaseId)));
  console.log(
    `[dashcam:github] 触发 ${WORKFLOW}（ref=${ref} channel=${channel} targets=${targetsArg}）…`,
  );
  let run = dispatchWorkflow(ref, channel, targetsArg, notes);
  if (!run || !run.id) {
    console.log('[dashcam:github] 触发输出中未解析到 run id，正在查询最新运行…');
    run = await waitForRun(beforeIds, ref);
  }
  if (!run || !run.id) throw new Error(`已触发但 60 秒内未找到运行记录（${WORKFLOW} ref=${ref}）`);
  console.log(`[dashcam:github] 已触发 run ${run.id}${run.url ? `：${run.url}` : ''}`);
  if (noWait) {
    console.log(
      '[dashcam:github] --no-wait：未等待结果；稍后用 gh run watch / gh run download 获取产物',
    );
    process.exit(0);
  }
  console.log('[dashcam:github] 等待工作流完成…');
  const watch = spawnSync('gh', ['run', 'watch', String(run.id), '--exit-status'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (watch.error) throw new Error(`执行 gh run watch 失败：${watch.error.message}`);
  if (watch.status !== 0) {
    throw new Error(`工作流未成功（exit ${watch.status}）：${run.url || `run ${run.id}`}`);
  }
  console.log('[dashcam:github] 工作流成功，下载产物…');
  const downloaded = targets.map((target) => downloadTarget(run.id, channel, target));
  for (const item of downloaded) {
    console.log(`[dashcam:github] ${item.target} → ${item.destDir}`);
  }
  console.log(
    '[dashcam:github] 完成；请按各 target 的 upload-instructions.txt 手动上传 OSS（先归档，最后 latest.json）',
  );
} catch (e) {
  fail(e.message || String(e));
}
