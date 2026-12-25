#!/usr/bin/env node
// dashcam 本地打包 —— 只构建当前系统 / CPU 架构的绿色包（跨平台/多架构请用 npm run pack:dashcam:github）。
// 统一入口（仓库根）：npm run pack:dashcam:local -- [--channel=snapshot|release] [--notes=...] ...
// 内部直调：node scripts/pack-dashcam-local.mjs [--channel=snapshot|release] [--notes=...]
//           [--oss-base=...] [--build-id=...] [--sign-key=...] [--skip-remote-check]
import { argVal, die, hasFlag, hostTarget, packDashcam, TARGETS } from './lib/dashcam-pack.mjs';

const argv = process.argv.slice(2);
if (hasFlag(argv, 'help') || argv.includes('-h')) {
  console.log(`dashcam 本地打包（只支持本机 target）

用法：npm run pack:dashcam:local -- [选项]
  （底层：node scripts/pack-dashcam-local.mjs [选项]）
  --channel=snapshot|release   发布通道（缺省 snapshot）
  --notes=<text>               更新说明（写进 latest.json）
  --min=<version>              最低可升级版本（可选）
  --oss-base=<url>             更新基址（缺省 ${'https://pocketcc.oss-cn-beijing.aliyuncs.com/dashcam'}）
  --build-id=<id>              构建号（缺省 git HEAD 或时间戳；snapshot 用前 8 位做身份）
  --sign-key=<path>            签名私钥（缺省 PCC_SIGN_KEY_FILE / .update-sign-key.pem）
  --skip-remote-check          跳过 release 远端同版本守卫
产物：dashcam/out/<channel>/<target>/{oss,portable,upload-instructions.txt}
说明：本脚本不直连 OSS；上传需手动执行，先传归档，最后传 latest.json。`);
  process.exit(0);
}

const local = hostTarget();
if (!local) die(`不支持的本机平台：${process.platform}/${process.arch}`);
const requested = argVal(argv, 'target');
if (requested !== undefined && requested !== local) {
  die(
    `本地打包只支持当前环境 target=${local}，收到 ${requested}；` +
      '跨平台/多架构请用 npm run pack:dashcam:github（经 gh 触发 GitHub Actions）。',
  );
}
const channel = String(argVal(argv, 'channel') || 'snapshot').trim();
if (channel !== 'snapshot' && channel !== 'release') {
  die(`--channel 只支持 snapshot / release，收到：${channel}`);
}
const cfg = TARGETS[local];
try {
  await packDashcam({
    channel,
    target: local,
    buildId: argVal(argv, 'build-id'),
    ossBase: argVal(argv, 'oss-base'),
    notes: argVal(argv, 'notes'),
    min: argVal(argv, 'min'),
    signKey: argVal(argv, 'sign-key'),
    skipRemoteCheck: hasFlag(argv, 'skip-remote-check'),
    log: (msg) => console.log(msg),
  });
  console.log(`[dashcam-pack] 本地 ${cfg.os}/${cfg.arch} 打包完成`);
} catch (e) {
  die(e.message || String(e));
}
