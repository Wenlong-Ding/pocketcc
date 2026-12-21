#!/usr/bin/env node
// 仓库统一发布打包入口：所有模块共用 `npm run pack:<模块>[:<变体>] -- --channel=<snapshot|release>`。
// pack 默认只产出本地待上传/分发件，不连接也不上传 OSS（上传走 npm run publish:*，见 scripts/oss-upload.mjs）；dev 调试构建不走这里。
//   npm run pack:extension:remote -- --channel=snapshot [--notes=...]        # 远程体 + latest.json（需签名密钥）
//   npm run pack:extension:shell  -- --channel=snapshot [--notes=...]        # 壳目录 + 壳 zip + shell.json（免密钥）
//   npm run pack:mobile:android   -- --channel=snapshot [--notes=...] [--offline]
//   npm run pack:dashcam:local    -- --channel=snapshot [--notes=...]
//   npm run pack:dashcam:github   -- --channel=snapshot --targets=all [--notes=...]
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHANNELS = ['snapshot', 'release'];

const MOBILE_PLATFORMS = {
  android: {
    script: 'mobile/scripts/build-android.mjs',
    options: '--notes=<text> --variant=debug|release --gradle=<path> --offline',
    outputs: 'mobile/out/android/<channel>/{pocketcc.apk,oss/{apk.bin,apk.json}}',
  },
};

/** 生成 mobile 平台入口帮助。 */
function mobileHelp(platform) {
  const spec = MOBILE_PLATFORMS[platform];
  return `mobile / ${platform} 发布打包

用法：
  npm run pack:mobile:${platform} -- [--channel=snapshot|release] [选项]

透传选项：${spec.options}
产物：${spec.outputs}
上传：npm run publish:mobile:${platform} -- --channel=<...>
本地调试包（非发布）仍需在 mobile/ 下运行 npm run apk:dev。`;
}

const HELP = {
  extension: `扩展发布打包（需指定变体）

用法：
  npm run pack:extension:remote -- [--channel=snapshot|release] [选项]
  npm run pack:extension:shell  -- [--channel=snapshot|release] [选项]

变体：
  :remote  只出远程体 + latest.json（需签名密钥）
  :shell   只出壳：壳目录 + 壳 zip + shell.json（不需要任何密钥，不碰 latest.json 与远程体正文）

产物：extension/out/<channel>/{oss,pocketcc-extension}`,
  'extension:remote': `扩展远程体打包

用法：
  npm run pack:extension:remote -- [--channel=snapshot|release] [选项]

产物：extension/out/<channel>/oss/{pocketcc-remote-<ver>.js, latest.json}
透传选项：--notes=<text> --dry-run --sign-key=<path> --oss-dir=<dir> 等 publish-oss 参数
上传：npm run publish:extension:remote -- --channel=<...>`,
  'extension:shell': `扩展壳打包

用法：
  npm run pack:extension:shell -- [--channel=snapshot|release] [选项]

产物：extension/out/<channel>/pocketcc-extension/ 与 oss/{pocketcc-extension-<ver>.zip, shell.json}
不需要任何密钥；不碰 latest.json 与远程体正文。
透传选项：--notes=<text> --shell-notes=<text> --dry-run --pkg-dir=<dir> 等 publish-oss 参数
上传：npm run publish:extension:shell -- --channel=<...>`,
  ...Object.fromEntries(
    Object.keys(MOBILE_PLATFORMS).map((platform) => [`mobile:${platform}`, mobileHelp(platform)]),
  ),
  'dashcam:local': `dashcam 本地打包（仅当前系统/架构）

用法：
  npm run pack:dashcam:local -- [--channel=snapshot|release] [选项]

选项：--notes=<text> --min=<ver> --oss-base=<url> --build-id=<id> --sign-key=<path> --skip-remote-check
产物：dashcam/out/<channel>/<target>/{oss,portable,upload-instructions.txt}
上传：npm run publish:dashcam -- --channel=<...> --targets=all`,
  'dashcam:github': `dashcam GitHub Actions 打包（本机触发远程构建并下载产物）

用法：
  npm run pack:dashcam:github -- [--channel=snapshot|release] [选项]
  npm run pack:dashcam:github -- --resume=<任务编号> [选项]

选项：--targets=core|all|<逗号分隔 target>（缺省 core） --notes=<text> --ref=<branch|tag>（缺省 main）
      --max-wait-min=<分钟> 本次网络异常重试与等待总时限（缺省 180；0 不限）
      --run-retries=<次数> 工作流失败后自动重跑失败任务的次数（缺省 3；0 不重试）
      --resume=<任务编号> 按任务保存的状态续跑（dc-YYYYMMDD-HHmmss-xxxx）
      --no-progress 关闭每 target 进度条，仅输出普通日志
      --print-matrix 仅打印矩阵 --dry-run 只打印 gh 命令/续跑计划
      --no-wait 只触发不等待不下载（之后用 --resume=<编号> 续跑）
说明：每次开始打印唯一任务编号并把进度保存到 dashcam/out/.tasks/<编号>.json；断网、超时、
      Ctrl+C 或下载中断后用 --resume=<编号> 续跑：不重复触发工作流，只重跑失败 job，
      只下载缺失或校验失败的 target（--resume 沿用保存的 channel/targets/notes/ref，不能与
      这些参数、--no-wait、--print-matrix 同用；--max-wait-min 重新计时，--run-retries 可调大预算）。
      经 gh 触发 .github/workflows/dashcam-build.yml，成功后下载产物到 dashcam/out/<channel>/<target>/；
      等待时显示每个 target 的进度条（非 TTY 自动降级为普通日志）；断网/超时自动退避重试
      （触发响应丢失先探测 run，避免重复触发）；工作流失败/取消时按 attempt 自动重跑失败任务
      （gh run rerun --failed）；下载先到临时目录，校验 latest.json 与归档 sha256 后原子替换正式目录；
      上传走 npm run publish:dashcam -- --channel=<...> --targets=all。前提：gh 已登录、工作流已在默认分支、
      Secret UPDATE_SIGN_KEY_PEM 已配置。`,
};

/** 打印入口用法。 */
function usage(mod) {
  console.log('统一发布打包入口（只产出待上传/分发件，不上传 OSS）');
  console.log('  npm run pack:extension:remote -- --channel=snapshot|release [选项]');
  console.log('  npm run pack:extension:shell  -- --channel=snapshot|release [选项]');
  for (const platform of Object.keys(MOBILE_PLATFORMS)) {
    console.log(`  npm run pack:mobile:${platform} -- --channel=snapshot|release [选项]`);
  }
  console.log('  npm run pack:dashcam:local  -- --channel=snapshot|release [选项]');
  console.log('  npm run pack:dashcam:github -- --channel=snapshot|release [选项]');
  if (mod && HELP[mod]) {
    console.log(`\n${HELP[mod]}`);
  } else {
    console.log('\n查看模块选项：npm run pack:<模块> -- --help');
  }
}

/** 报错退出。 */
function die(message) {
  console.error(`[pack] ${message}`);
  process.exit(1);
}

/** 取统一的 --channel（缺省 snapshot），返回通道与其余透传参数。 */
function splitChannel(args) {
  let channel = 'snapshot';
  const rest = [];
  for (const arg of args) {
    if (arg === '--channel') {
      die('--channel 需写成 --channel=snapshot 或 --channel=release');
    }
    if (arg.startsWith('--channel=')) {
      channel = arg.slice('--channel='.length).trim();
      continue;
    }
    rest.push(arg);
  }
  if (!CHANNELS.includes(channel)) {
    die(`--channel 只支持 snapshot / release，收到：${channel}（dev 调试不走 pack）`);
  }
  return { channel, rest };
}

/** 在仓库根目录运行子脚本并透传退出码。 */
function run(script, args) {
  const r = spawnSync(process.execPath, [resolve(root, script), ...args], {
    cwd: root,
    stdio: 'inherit',
  });
  if (r.error) die(`启动 ${script} 失败：${r.error.message}`);
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function main() {
  const [mod, ...rawArgs] = process.argv.slice(2);
  if (!mod || mod === '--help' || mod === '-h') {
    usage(mod);
    process.exit(mod ? 0 : 1);
  }
  if (mod === 'mobile') {
    const cmds = Object.keys(MOBILE_PLATFORMS).map((platform) => `npm run pack:mobile:${platform}`);
    if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
      console.log(`mobile 发布打包需指定平台：\n  ${cmds.join('\n  ')}`);
      process.exit(0);
    }
    die(`mobile 打包需指定平台：${cmds.join(' / ')}`);
  }
  if (mod === 'dashcam') {
    const cmds = ['npm run pack:dashcam:local', 'npm run pack:dashcam:github'];
    if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
      console.log(`dashcam 发布打包需指定模式：\n  ${cmds.join('\n  ')}`);
      process.exit(0);
    }
    die(`dashcam 打包需指定模式：${cmds.join(' / ')}`);
  }
  if (mod === 'extension') {
    if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
      usage(mod);
      process.exit(0);
    }
    die(
      'extension 发布打包需指定变体：npm run pack:extension:remote（远程体）或 npm run pack:extension:shell（壳）',
    );
  }
  if (mod.startsWith('extension:') && !HELP[mod]) {
    die(`未知 extension 变体：${mod.slice('extension:'.length) || '(空)'}（可用：remote / shell）`);
  }
  if (mod.startsWith('dashcam:') && !HELP[mod]) {
    die(`未知 dashcam 模式：${mod.slice('dashcam:'.length) || '(空)'}（可用：local / github）`);
  }
  const mobilePlatform = mod.startsWith('mobile:') ? mod.slice('mobile:'.length) : '';
  if (mod.startsWith('mobile:') && !MOBILE_PLATFORMS[mobilePlatform]) {
    die(
      `未知 mobile 平台：${mobilePlatform || '(空)'}（可用：${Object.keys(MOBILE_PLATFORMS).join(' / ')}）`,
    );
  }
  if (!HELP[mod]) {
    console.error(`[pack] 未知模块：${mod}`);
    usage();
    process.exit(1);
  }
  if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
    usage(mod);
    process.exit(0);
  }
  if (mod === 'dashcam:github') {
    const hasResume = rawArgs.some((arg) => arg === '--resume' || arg.startsWith('--resume='));
    if (hasResume) {
      run('scripts/pack-dashcam-github.mjs', rawArgs);
      return;
    }
  }
  const { channel, rest } = splitChannel(rawArgs);

  if (mod === 'extension:remote' || mod === 'extension:shell') {
    for (const arg of rest) {
      if (arg === '--no-shell' || arg === '--shell-only' || arg === '--shell') {
        die(
          `已移除 ${arg}：改用 npm run pack:extension:remote（原 --no-shell）或 npm run pack:extension:shell（原 --shell-only / 发壳）`,
        );
      }
    }
    const mode = mod === 'extension:remote' ? 'remote' : 'shell';
    run('scripts/publish-oss.mjs', [...rest, `--channel=${channel}`, `--mode=${mode}`]);
    return;
  }

  if (mobilePlatform) {
    run(MOBILE_PLATFORMS[mobilePlatform].script, [...rest, `--channel=${channel}`]);
    return;
  }

  if (mod === 'dashcam:local') {
    run('scripts/pack-dashcam-local.mjs', [...rest, `--channel=${channel}`]);
    return;
  }

  if (mod === 'dashcam:github') {
    run('scripts/pack-dashcam-github.mjs', [...rest, `--channel=${channel}`]);
    return;
  }
}

main();
