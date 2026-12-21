#!/usr/bin/env node
// 仓库统一发布打包入口：所有模块共用 `npm run pack:<模块>[:<平台|模式>] -- --channel=<snapshot|release>`。
// pack 默认只产出本地待上传/分发件，不连接也不上传 OSS；仅 dashcam:github 经 gh 触发 Actions 并下载产物；dev 调试构建不走这里。
//   npm run pack:extension -- --channel=snapshot [--shell-only|--no-shell] ...
//   npm run pack:mobile:android -- --channel=snapshot [--notes=...] [--offline] ...
//   npm run pack:dashcam:local -- --channel=snapshot [--notes=...]
//   npm run pack:dashcam:github -- --channel=snapshot --targets=all [--notes=...]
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
本地调试包（非发布）仍需在 mobile/ 下运行 npm run apk:dev。`;
}

const HELP = {
  extension: `扩展发布打包

用法：
  npm run pack:extension -- [--channel=snapshot|release] [选项]

模式：
  默认            远程体 + latest.json + 壳目录 + 壳 zip + shell.json（需签名密钥）
  --shell-only    只出壳目录（不需要任何密钥）
  --no-shell      只出远程体 + latest.json（不产壳 zip/shell.json，仍需签名密钥）

透传选项：--notes=<text> --dry-run --sign-key=<path> --oss-dir=<dir> 等 publish-oss 参数
产物：extension/out/<channel>/{oss,pocketcc-extension}`,
  ...Object.fromEntries(
    Object.keys(MOBILE_PLATFORMS).map((platform) => [`mobile:${platform}`, mobileHelp(platform)]),
  ),
  'dashcam:local': `dashcam 本地打包（仅当前系统/架构）

用法：
  npm run pack:dashcam:local -- [--channel=snapshot|release] [选项]

选项：--notes=<text> --min=<ver> --oss-base=<url> --build-id=<id> --sign-key=<path> --skip-remote-check
产物：dashcam/out/<channel>/<target>/{oss,portable,upload-instructions.txt}
本命令不直连 OSS；上传需手动执行，先传归档，最后传 latest.json。`,
  'dashcam:github': `dashcam GitHub Actions 打包（本机触发远程构建并下载产物）

用法：
  npm run pack:dashcam:github -- [--channel=snapshot|release] [选项]

选项：--targets=core|all|<逗号分隔 target>（缺省 core） --notes=<text> --ref=<branch|tag>（缺省 main）
      --print-matrix 仅打印矩阵 --dry-run 只打印 gh 命令 --no-wait 只触发不等待不下载
说明：经 gh 触发 .github/workflows/dashcam-build.yml，成功后下载产物到 dashcam/out/<channel>/<target>/；
      上传 OSS 仍手动（先归档，最后 latest.json）。前提：gh 已登录、工作流已在默认分支、Secret UPDATE_SIGN_KEY_PEM 已配置。`,
};

/** 打印入口用法。 */
function usage(mod) {
  console.log('统一发布打包入口（只产出待上传/分发件，不上传 OSS）');
  console.log('  npm run pack:extension -- --channel=snapshot|release [选项]');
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
  const { channel, rest } = splitChannel(rawArgs);

  if (mod === 'extension') {
    let shellOnly = false;
    let noShell = false;
    const passthrough = [];
    for (const arg of rest) {
      if (arg === '--shell-only') shellOnly = true;
      else if (arg === '--no-shell') noShell = true;
      else if (arg === '--shell') continue;
      else passthrough.push(arg);
    }
    if (shellOnly && noShell) die('--shell-only 与 --no-shell 不能同时使用');
    const base = [...passthrough, `--channel=${channel}`];
    if (shellOnly) run('scripts/package-release.mjs', base);
    else if (noShell) run('scripts/publish-oss.mjs', base);
    else run('scripts/publish-oss.mjs', ['--shell', ...base]);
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
