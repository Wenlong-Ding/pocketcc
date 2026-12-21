#!/usr/bin/env node
// CI runner 内部入口：由 .github/workflows/dashcam-build.yml 在对应原生 runner 上调用，构建单个 target；
// 本地用户触发请用 npm run pack:dashcam:github（经 gh 触发 workflow 并下载产物）。
// 另提供 --print-matrix 供 workflow 根据 inputs.targets 生成矩阵。
// 用法：node scripts/pack-dashcam-ci.mjs --print-matrix [--targets=core|all|win-x64,mac-arm64,...]
//       node scripts/pack-dashcam-ci.mjs --target=<target> [--channel=snapshot|release] [--notes=...] ...
import {
  argVal,
  die,
  hasFlag,
  matrixFor,
  packDashcam,
  parseTargets,
  TARGETS,
  hostTarget,
} from './lib/dashcam-pack.mjs';

const argv = process.argv.slice(2);
if (hasFlag(argv, 'help') || argv.includes('-h')) {
  console.log(`dashcam GitHub Actions 打包入口（runner 内部使用）

本地触发（仓库根）：npm run pack:dashcam:github -- --channel=snapshot --targets=core|all|...

用法：
  node scripts/pack-dashcam-ci.mjs --print-matrix [--targets=core|all|win-x64,mac-arm64,...]
      输出 GitHub Actions 矩阵（单行 matrix=<json>），供 workflow 的 $GITHUB_OUTPUT 使用
  node scripts/pack-dashcam-ci.mjs --target=<target> [--channel=snapshot|release]
      [--notes=<text>] [--min=<version>] [--oss-base=<url>] [--build-id=<id>]
      [--sign-key=<path>] [--skip-remote-check]
      在对应平台 runner 上打包单个 target；产物：dashcam/out/<channel>/<target>/

可用 target：${Object.keys(TARGETS).join(', ')}
  core = win-x64,mac-arm64,mac-x64,linux-x64
  all  = 全部 7 个（含 win-arm64、linux-arm64、mac-universal）
签名私钥：GitHub Secrets.UPDATE_SIGN_KEY_PEM（脚本从环境变量读取，不落盘）`);
  process.exit(0);
}

if (hasFlag(argv, 'print-matrix')) {
  try {
    const targets = parseTargets(
      argVal(argv, 'targets') ?? process.env.DASHCAM_PACK_TARGETS ?? 'core',
    );
    if (!targets.length) die('--targets 不能为空（可用 core / all / 具体 target 列表）');
    console.log(`matrix=${JSON.stringify(matrixFor(targets))}`);
    process.exit(0);
  } catch (e) {
    die(e.message || String(e));
  }
}

const target = argVal(argv, 'target') || process.env.DASHCAM_PACK_TARGET || '';
if (!target) die('缺少 --target=<target>（可用：' + Object.keys(TARGETS).join(', ') + '）');
const cfg = TARGETS[target];
if (!cfg) die(`未知 target：${target}（可用：${Object.keys(TARGETS).join(', ')}）`);
if (cfg.os !== process.platform) {
  die(`target ${target} 需要在 ${cfg.os} runner 上打包（当前平台 ${process.platform}）`);
}
if (cfg.arch !== 'universal' && cfg.arch !== process.arch) {
  die(
    `target ${target} 需要在 ${cfg.arch} runner 上打包（当前 ${process.arch}）；` +
      'macOS 双架构请用 mac-universal 或对应 mac runner',
  );
}
const channel = String(
  argVal(argv, 'channel') || process.env.DASHCAM_PACK_CHANNEL || 'snapshot',
).trim();
if (channel !== 'snapshot' && channel !== 'release') {
  die(`--channel 只支持 snapshot / release，收到：${channel}`);
}

try {
  await packDashcam({
    channel,
    target,
    buildId: argVal(argv, 'build-id'),
    ossBase: argVal(argv, 'oss-base'),
    notes: argVal(argv, 'notes') ?? process.env.DASHCAM_PACK_NOTES,
    min: argVal(argv, 'min'),
    signKey: argVal(argv, 'sign-key'),
    skipRemoteCheck: hasFlag(argv, 'skip-remote-check'),
    log: (msg) => console.log(msg),
  });
  console.log(
    `[dashcam-pack] CI 打包完成：target=${target}（host=${hostTarget() || process.platform + '/' + process.arch}）`,
  );
} catch (e) {
  die(e.message || String(e));
}
