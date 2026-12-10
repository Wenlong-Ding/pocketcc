/** 一次性注册当前安装目录的 QQ 邮件网关，由 Chrome 启动指定 Node 入口。 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mailHostName } from './contract.mjs';

const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
if (!manifest.key) throw new Error('请从 PocketCC 的扩展部署目录注册网关启动器');

const digest = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex');
const extensionId = digest
  .slice(0, 32)
  .replace(/./g, (hex) => String.fromCharCode(97 + parseInt(hex, 16)));
const name = mailHostName(extensionId);
const windows = process.platform === 'win32';
const option = '--chrome-user-data-dir=';
const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !args[0].startsWith(option))) {
  throw new Error('参数格式为 --chrome-user-data-dir=目录');
}
const customProfile = args[0]?.slice(option.length);
if (customProfile === '') throw new Error('请填写 Chrome 用户数据目录');

const home = homedir();
const localAppData = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local');
let hostDir;
if (customProfile) {
  hostDir = join(resolve(customProfile), 'NativeMessagingHosts');
} else if (windows) {
  hostDir = join(localAppData, 'PocketCC', 'NativeMessagingHosts');
} else {
  const defaultProfile =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'Google', 'Chrome')
      : join(
          process.env.CHROME_CONFIG_HOME || process.env.XDG_CONFIG_HOME || join(home, '.config'),
          'google-chrome',
        );
  hostDir = join(defaultProfile, 'NativeMessagingHosts');
}

const appData = windows
  ? localAppData
  : process.platform === 'darwin'
    ? join(home, 'Library', 'Application Support')
    : process.env.XDG_DATA_HOME || join(home, '.local', 'share');
const profileSuffix = customProfile
  ? '-' + createHash('sha256').update(resolve(customProfile)).digest('hex').slice(0, 12)
  : '';
// 运行文件放在用户应用数据目录，Chrome 启动时无需访问扩展所在的外接盘。
const runtimeDir = join(appData, 'PocketCC', 'MailGateway', `${extensionId}${profileSuffix}`);
const server = join(runtimeDir, 'server.mjs');
const launcher = join(runtimeDir, `launch${windows ? '.cmd' : '.sh'}`);
const registration = join(hostDir, `${name}.json`);

const shArgument = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const cmdArgument = (value) => '"' + value.replaceAll('%', '%%') + '"';
const command = windows
  ? `@echo off\r\nsetlocal DisableDelayedExpansion\r\nchcp 65001 >nul\r\n${cmdArgument(process.execPath)} ${cmdArgument(server)} --native\r\n`
  : `#!/bin/sh\nexec ${shArgument(process.execPath)} ${shArgument(server)} --native\n`;

mkdirSync(hostDir, { recursive: true });
mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
for (const file of ['server.mjs', 'contract.mjs']) {
  copyFileSync(fileURLToPath(new URL(file, import.meta.url)), join(runtimeDir, file));
}
writeFileSync(launcher, command);
if (!windows) chmodSync(launcher, 0o700);
writeFileSync(
  registration,
  JSON.stringify(
    {
      name,
      description: 'PocketCC QQ 邮件网关',
      path: launcher,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${extensionId}/`],
    },
    null,
    2,
  ) + '\n',
);
if (windows) {
  execFileSync(
    join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'),
    [
      'add',
      `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${name}`,
      '/ve',
      '/t',
      'REG_SZ',
      '/d',
      registration,
      '/f',
    ],
    { stdio: 'inherit' },
  );
}
console.info('QQ 邮件网关启动器已注册，可以在 PocketCC 设置页启动网关。');
