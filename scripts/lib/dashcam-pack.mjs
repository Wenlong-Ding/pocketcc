// dashcam 跨平台绿色包打包核心（CI / 本地共用；仅构建期使用，零第三方依赖）。
// 产物布局与 updater 约定一一对应：
//   归档（Windows .zip / macOS、Linux .tar.gz）内顶层目录固定为 pocketcc-dashcam/：
//   Windows / Linux：pocketcc-dashcam(.exe) + pocketcc-dashcam-cli(.exe) + README.txt；
//   macOS：pocketcc-dashcam.app/ + 同级 pocketcc-dashcam-cli + README.txt
//   （更新时整个 .app 替换、CLI 一并伴随替换；updater 同时兼容扁平旧归档）。
// 本模块只负责构建与生成待上传件，不连接 OSS；上传由人工在控制台/ossutil 完成。
import { spawnSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { UPDATE_PUBKEY_SPKI, UPDATE_SIG_ALG } from '../../extension/src/core/update-keys.js';

/** @type {string} 仓库根目录（绝对路径） */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const DASHCAM_DIR = join(ROOT, 'dashcam');
export const OSS_BASE_DEFAULT = 'https://pocketcc.oss-cn-beijing.aliyuncs.com/dashcam';
const ARCHIVE_ROOT = 'pocketcc-dashcam';
const GUI_BIN = 'pocketcc-dashcam';
const CLI_BIN = 'pocketcc-dashcam-cli';
const MAC_APP = 'pocketcc-dashcam.app';

export const TARGETS = {
  'win-x64': {
    os: 'win32',
    arch: 'x64',
    archive: 'zip',
    runner: 'windows-latest',
    rustTargets: '',
  },
  'win-arm64': {
    os: 'win32',
    arch: 'arm64',
    archive: 'zip',
    runner: 'windows-11-arm',
    rustTargets: '',
  },
  'mac-x64': {
    os: 'darwin',
    arch: 'x64',
    archive: 'tar.gz',
    runner: 'macos-15-intel',
    rustTargets: '',
  },
  'mac-arm64': {
    os: 'darwin',
    arch: 'arm64',
    archive: 'tar.gz',
    runner: 'macos-15',
    rustTargets: '',
  },
  'mac-universal': {
    os: 'darwin',
    arch: 'universal',
    archive: 'tar.gz',
    runner: 'macos-15',
    rustTargets: 'x86_64-apple-darwin aarch64-apple-darwin',
  },
  'linux-x64': {
    os: 'linux',
    arch: 'x64',
    archive: 'tar.gz',
    runner: 'ubuntu-22.04',
    rustTargets: '',
  },
  'linux-arm64': {
    os: 'linux',
    arch: 'arm64',
    archive: 'tar.gz',
    runner: 'ubuntu-22.04-arm',
    rustTargets: '',
  },
};

/** 读取 --key=value 参数（同名多个时取第一个） */
export function argVal(argv, name) {
  const prefix = `--${name}=`;
  const hit = argv.find((a) => a.startsWith(prefix));
  return hit === undefined ? undefined : hit.slice(prefix.length);
}

export function hasFlag(argv, name) {
  return argv.includes(`--${name}`);
}

export function die(message) {
  console.error(`[dashcam-pack] ${message}`);
  process.exit(1);
}

export function hostTarget() {
  const { platform, arch } = process;
  if (platform === 'win32') {
    if (arch === 'x64') return 'win-x64';
    if (arch === 'arm64') return 'win-arm64';
  } else if (platform === 'darwin') {
    if (arch === 'x64') return 'mac-x64';
    if (arch === 'arm64') return 'mac-arm64';
  } else if (platform === 'linux') {
    if (arch === 'x64') return 'linux-x64';
    if (arch === 'arm64') return 'linux-arm64';
  }
  return '';
}

/**
 * 解析 CI targets 输入：逗号/空格分隔；all=全部，core=常用四平台。
 * @param {string} raw
 * @returns {string[]}
 */
export function parseTargets(raw) {
  const tokens = String(raw || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tokens.length) return [];
  const out = [];
  const add = (t) => {
    if (!out.includes(t)) out.push(t);
  };
  for (const token of tokens) {
    if (token === 'all') {
      for (const t of Object.keys(TARGETS)) add(t);
      continue;
    }
    if (token === 'core') {
      for (const t of ['win-x64', 'mac-arm64', 'mac-x64', 'linux-x64']) add(t);
      continue;
    }
    if (!TARGETS[token]) {
      throw new Error(
        `未知 target：${token}（可选：${Object.keys(TARGETS).join(', ')}；all / core）`,
      );
    }
    add(token);
  }
  return out;
}

export function matrixFor(targets) {
  return {
    include: targets.map((target) => ({
      target,
      runner: TARGETS[target].runner,
      rustTargets: TARGETS[target].rustTargets,
    })),
  };
}

function findCargo() {
  if (process.env.CARGO) return process.env.CARGO;
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const candidate = join(homedir(), '.cargo', 'bin', exe);
  return existsSync(candidate) ? candidate : 'cargo';
}

function envWithCargo(extra) {
  const env = { ...process.env, ...extra };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const cargoDir = dirname(findCargo());
  const current = env[pathKey] || '';
  if (
    cargoDir &&
    cargoDir !== '.' &&
    !current.split(process.platform === 'win32' ? ';' : ':').includes(cargoDir)
  ) {
    env[pathKey] = `${cargoDir}${process.platform === 'win32' ? ';' : ':'}${current}`;
  }
  return env;
}

function runChecked(cmd, args, opts = {}) {
  const ret = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (ret.error) {
    throw new Error(`执行失败：${basename(cmd)} ${args.join(' ')}：${ret.error.message}`);
  }
  if (ret.status !== 0) {
    throw new Error(`${basename(cmd)} ${args.join(' ')} 退出码 ${ret.status}`);
  }
  return ret;
}

function readVersion() {
  const toml = readFileSync(join(DASHCAM_DIR, 'Cargo.toml'), 'utf8');
  const m = /\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m.exec(toml);
  if (!m) throw new Error('dashcam/Cargo.toml 中找不到 [workspace.package] version');
  const version = m[1].trim();
  const confPath = join(DASHCAM_DIR, 'app/src-tauri/tauri.conf.json');
  const conf = JSON.parse(readFileSync(confPath, 'utf8'));
  if (conf.version !== version) {
    throw new Error(
      `版本不一致：dashcam/Cargo.toml=${version}，dashcam/app/src-tauri/tauri.conf.json=${conf.version}（请先对齐）`,
    );
  }
  return version;
}

function resolveBuildId(argBuildId) {
  const raw = String(
    argBuildId ?? process.env.DASHCAM_BUILD_ID ?? gitHead() ?? timestampId(),
  ).trim();
  if (!/^[A-Za-z0-9._-]{8,64}$/.test(raw)) {
    throw new Error(`build id 非法：${raw}（需 8-64 位字母数字 . _ -；可用 --build-id= 指定）`);
  }
  return raw;
}

function gitHead() {
  const ret = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const out = (ret.stdout || '').trim();
  return ret.status === 0 && /^[0-9a-f]{40}$/.test(out) ? out : '';
}

function timestampId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
  );
}

function resolveSignPem(argSignKey) {
  if (process.env.UPDATE_SIGN_KEY_PEM && process.env.UPDATE_SIGN_KEY_PEM.trim()) {
    return { pem: process.env.UPDATE_SIGN_KEY_PEM, source: '环境变量 UPDATE_SIGN_KEY_PEM' };
  }
  const candidates = [];
  if (argSignKey) candidates.push(resolve(ROOT, argSignKey));
  if (process.env.PCC_SIGN_KEY_FILE) candidates.push(resolve(ROOT, process.env.PCC_SIGN_KEY_FILE));
  candidates.push(join(ROOT, '.update-sign-key.pem'));
  for (const p of candidates) {
    if (existsSync(p)) {
      return { pem: readFileSync(p, 'utf8'), source: p };
    }
  }
  throw new Error(
    '读不到签名私钥：请提供仓库根 .update-sign-key.pem、--sign-key=<path>、' +
      '环境变量 PCC_SIGN_KEY_FILE，或 GitHub Secret UPDATE_SIGN_KEY_PEM',
  );
}

function keyFingerprint(spkiB64) {
  return createHash('sha256').update(spkiB64).digest('hex').slice(0, 16);
}

function compareSemver(a, b) {
  const parse = (s) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(s || '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function collectFiles(dir, base = '', out = []) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const ent of entries) {
    const abs = join(dir, ent.name);
    const rel = base ? `${base}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      collectFiles(abs, rel, out);
    } else if (ent.isFile()) {
      out.push({ name: rel, abs });
    }
  }
  return out;
}

function buildZip(files, rootPrefix = '') {
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime =
    ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  const dosDate =
    (((now.getFullYear() - 1980) & 127) << 9) |
    (((now.getMonth() + 1) & 15) << 5) |
    (now.getDate() & 31);
  for (const f of files) {
    const data = readFileSync(f.abs);
    const entryName = rootPrefix ? `${rootPrefix}/${f.name}` : f.name;
    const nameBuf = Buffer.from(entryName, 'utf8');
    const crc = crc32(data);
    const compressed = deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const body = useDeflate ? compressed : data;
    const method = useDeflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

function tarHeader(name, size, mode, type) {
  let nameBytes = Buffer.from(name, 'utf8');
  let prefixBytes = Buffer.alloc(0);
  if (nameBytes.length > 100) {
    const cut = name.lastIndexOf('/', name.length - 1);
    if (cut <= 0) throw new Error(`tar 路径过长：${name}`);
    prefixBytes = Buffer.from(name.slice(0, cut), 'utf8');
    nameBytes = Buffer.from(name.slice(cut + 1), 'utf8');
    if (nameBytes.length > 100 || prefixBytes.length > 155) {
      throw new Error(`tar 路径过长：${name}`);
    }
  }
  const header = Buffer.alloc(512);
  nameBytes.copy(header, 0);
  header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write(
    `${Math.floor(Date.now() / 1000)
      .toString(8)
      .padStart(11, '0')}\0`,
    136,
    12,
    'ascii',
  );
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write('root', 265, 32, 'ascii');
  header.write('root', 297, 32, 'ascii');
  prefixBytes.copy(header, 345);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function tarFileMode(name) {
  const base = name.slice(name.lastIndexOf('/') + 1);
  if (
    base === CLI_BIN ||
    base === `${CLI_BIN}.exe` ||
    base === GUI_BIN ||
    base === `${GUI_BIN}.exe` ||
    /(^|\/)Contents\/MacOS\//.test(name)
  ) {
    return 0o755;
  }
  return 0o644;
}

function buildTarGz(portableDir, rootPrefix = '') {
  const blocks = [];
  const dirs = new Set();
  const prefix = rootPrefix ? `${rootPrefix}/` : '';
  const files = collectFiles(portableDir).map((f) => ({ ...f, name: `${prefix}${f.name}` }));
  for (const f of files) {
    const parts = f.name.split('/');
    parts.pop();
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      dirs.add(cur);
    }
  }
  const entries = [];
  for (const d of dirs) entries.push({ name: `${d}/`, kind: 'dir' });
  for (const f of files) entries.push({ name: f.name, kind: 'file', abs: f.abs });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const ent of entries) {
    if (ent.kind === 'dir') {
      blocks.push(tarHeader(ent.name, 0, 0o755, '5'));
      continue;
    }
    const data = readFileSync(ent.abs);
    blocks.push(tarHeader(ent.name, data.length, tarFileMode(ent.name), '0'));
    blocks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
}

function infoPlist(version) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>PocketCC Dashcam</string>
  <key>CFBundleDisplayName</key><string>PocketCC Dashcam</string>
  <key>CFBundleIdentifier</key><string>com.pocketcc.dashcam</string>
  <key>CFBundleVersion</key><string>${esc(version)}</string>
  <key>CFBundleShortVersionString</key><string>${esc(version)}</string>
  <key>CFBundleExecutable</key><string>${GUI_BIN}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>LSMinimumSystemVersion</key><string>10.15</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`;
}

function portableReadme({ target, version, channel }) {
  const cfg = TARGETS[target];
  const win = cfg.os === 'win32';
  const gui = cfg.os === 'darwin' ? MAC_APP : win ? `${GUI_BIN}.exe` : GUI_BIN;
  const cli = win ? `${CLI_BIN}.exe` : CLI_BIN;
  const lines = [
    'PocketCC Dashcam 绿色版',
    `版本：v${version}（${channel} 通道）`,
    '',
    '使用步骤',
    '1. 请先将整个压缩包解压到普通可写目录，不要在压缩包预览中直接双击运行。',
    `2. 双击 ${gui} 启动桌面托盘程序。`,
    `3. 无图形界面环境可用 ${cli} 管理同一份配置：`,
    `   ${cli} serve`,
    `   ${cli} status`,
    `   ${cli} help`,
    '',
    '配置与数据',
    '- 解压到普通可写目录后，config.json、store/ 与 .dashcam-update/ 默认保存在程序所在目录（macOS 固定使用用户应用支持目录）。',
    '- 若从系统临时目录运行（例如在压缩包内直接双击），会自动回退到系统用户目录，不会把数据写入临时目录。',
    `- 请勿单独删除 ${cli}：自动更新会同时替换主程序与 CLI。`,
  ];
  return `${lines.join('\n')}\n`;
}

function copyExecutable(src, dst) {
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  if (process.platform !== 'win32') chmodSync(dst, 0o755);
}

function stagePortable({ target, version, channel, binaryDir, portableDir, env }) {
  const cfg = TARGETS[target];
  rmSync(portableDir, { recursive: true, force: true });
  mkdirSync(portableDir, { recursive: true });
  const win = cfg.os === 'win32';
  const guiName = win ? `${GUI_BIN}.exe` : GUI_BIN;
  const cliName = win ? `${CLI_BIN}.exe` : CLI_BIN;
  const guiSrc = join(binaryDir, guiName);
  const cliSrc = join(binaryDir, cliName);
  for (const p of [guiSrc, cliSrc]) {
    if (!statSync(p, { throwIfNoEntry: false })) {
      throw new Error(`构建产物缺失：${p}`);
    }
  }
  writeFileSync(
    join(portableDir, 'README.txt'),
    portableReadme({ target, version, channel }),
    'utf8',
  );
  if (cfg.os === 'darwin') {
    const appDir = join(portableDir, MAC_APP);
    const contents = join(appDir, 'Contents');
    const macos = join(contents, 'MacOS');
    const resources = join(contents, 'Resources');
    mkdirSync(macos, { recursive: true });
    mkdirSync(resources, { recursive: true });
    copyExecutable(guiSrc, join(macos, GUI_BIN));
    copyFileSync(join(DASHCAM_DIR, 'app/src-tauri/icons/icon.icns'), join(resources, 'icon.icns'));
    writeFileSync(join(contents, 'Info.plist'), infoPlist(version), 'utf8');
    copyExecutable(cliSrc, join(portableDir, CLI_BIN));
    if (process.platform === 'darwin') {
      runChecked('codesign', ['--force', '--deep', '--sign', '-', appDir], { env });
      runChecked('codesign', ['--force', '--sign', '-', join(portableDir, CLI_BIN)], { env });
    }
  } else {
    copyExecutable(guiSrc, join(portableDir, guiName));
    copyExecutable(cliSrc, join(portableDir, cliName));
  }
}

async function fetchRemoteManifest(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (res.status === 404) return { state: 'none' };
    if (!res.ok) return { state: 'error', reason: `HTTP ${res.status}` };
    const text = await res.text();
    try {
      return { state: 'ok', manifest: JSON.parse(text) };
    } catch {
      return { state: 'error', reason: '清单不是合法 JSON' };
    }
  } catch (e) {
    return { state: 'error', reason: e.message || String(e) };
  } finally {
    clearTimeout(timer);
  }
}

function verifyBuildInfo(cliPath, expected) {
  const ret = spawnSync(cliPath, ['version', '--json'], { encoding: 'utf8' });
  if (ret.error || ret.status !== 0) return;
  try {
    const info = JSON.parse(ret.stdout);
    for (const key of ['version', 'channel', 'target', 'identity']) {
      if (String(info[key]) !== String(expected[key])) {
        throw new Error(
          `构建产物 ${key}=${info[key]} 与打包参数 ${expected[key]} 不一致（检查 cargo 环境变量注入是否重建）`,
        );
      }
    }
  } catch (e) {
    if (String(e.message || e).includes('不一致')) throw e;
  }
}

/**
 * 打包单个 target（构建 → 组装 portable → 归档 → 签名清单 → 说明文件）。
 * @param {object} opts
 * @param {'release'|'snapshot'} opts.channel
 * @param {string} opts.target
 * @param {string} [opts.buildId]
 * @param {string} [opts.ossBase]
 * @param {string} [opts.notes]
 * @param {string} [opts.min]
 * @param {string} [opts.signKey]
 * @param {boolean} [opts.skipRemoteCheck]
 * @param {string} [opts.outRoot]
 * @param {(msg:string)=>void} [opts.log]
 */
export async function packDashcam(opts) {
  const log = opts.log || ((msg) => console.log(msg));
  const { channel, target } = opts;
  if (channel !== 'release' && channel !== 'snapshot') {
    throw new Error(`--channel 只支持 release / snapshot，收到：${channel}`);
  }
  const cfg = TARGETS[target];
  if (!cfg) {
    throw new Error(`未知 target：${target}`);
  }
  const version = readVersion();
  const buildId = resolveBuildId(opts.buildId);
  const shortId = buildId.slice(0, 8);
  const identity = channel === 'release' ? version : `${version}@${shortId}`;
  const ossBase = String(opts.ossBase ?? OSS_BASE_DEFAULT)
    .trim()
    .replace(/\/+$/, '');
  if (!/^https?:\/\//.test(ossBase)) {
    throw new Error(`OSS 基址非法：${ossBase}`);
  }
  const notes = String(opts.notes || '').trim();
  const outRoot = resolve(opts.outRoot || join(DASHCAM_DIR, 'out'));
  const outDir = join(outRoot, channel, target);
  const ossDir = join(outDir, 'oss');
  const portableDir = join(outDir, 'portable');
  const archiveExt = cfg.archive;
  const archiveName =
    channel === 'release'
      ? `${ARCHIVE_ROOT}-${version}-${target}.${archiveExt}`
      : `${ARCHIVE_ROOT}-${version}-${shortId}-${target}.${archiveExt}`;
  const archivePath = join(ossDir, archiveName);
  const manifestPath = join(ossDir, 'latest.json');

  const sign = resolveSignPem(opts.signKey);
  let pubKey;
  try {
    createPrivateKey(sign.pem);
    pubKey = createPublicKey(sign.pem).export({ type: 'spki', format: 'der' }).toString('base64');
  } catch {
    throw new Error(`签名私钥不是合法 PEM（来源：${sign.source}）`);
  }
  if (pubKey !== UPDATE_PUBKEY_SPKI) {
    throw new Error(
      '签名私钥与客户端内置公钥不是一对（extension/src/core/update-keys.js）：签出的清单会验签失败',
    );
  }
  log(
    `[dashcam-pack] 签名私钥已加载（来源：${sign.source}；公钥指纹 ${keyFingerprint(UPDATE_PUBKEY_SPKI)}）`,
  );

  mkdirSync(ossDir, { recursive: true });
  mkdirSync(portableDir, { recursive: true });
  for (const entry of readdirSync(portableDir)) {
    rmSync(join(portableDir, entry), { recursive: true, force: true });
  }
  for (const entry of readdirSync(ossDir)) {
    if (entry === 'latest.json' || entry.endsWith(`.${archiveExt}`)) {
      rmSync(join(ossDir, entry), { force: true });
    }
  }

  const buildEnv = envWithCargo({
    DASHCAM_CHANNEL: channel,
    DASHCAM_UPDATE_BASE: ossBase,
    DASHCAM_TARGET: target,
    DASHCAM_BUILD_ID: buildId,
  });
  const cargo = findCargo();
  const cargoTargetDir = process.env.CARGO_TARGET_DIR
    ? resolve(DASHCAM_DIR, process.env.CARGO_TARGET_DIR)
    : join(DASHCAM_DIR, 'target');
  const useUniversal = target === 'mac-universal';
  let binaryDir;

  if (useUniversal) {
    if (process.platform !== 'darwin') {
      throw new Error('mac-universal 只能在 macOS 上打包');
    }
    const triples = ['x86_64-apple-darwin', 'aarch64-apple-darwin'];
    const dirs = [];
    for (const triple of triples) {
      log(`[dashcam-pack] cargo build --release --locked --target ${triple}`);
      runChecked(
        cargo,
        [
          'build',
          '--release',
          '--locked',
          '-p',
          'dashcam',
          '-p',
          'dashcam-cli',
          '--target',
          triple,
        ],
        { cwd: DASHCAM_DIR, env: buildEnv },
      );
      dirs.push(join(cargoTargetDir, triple, 'release'));
    }
    const merged = join(tmpdir(), `pocketcc-dashcam-lipo-${process.pid}-${shortId}`);
    rmSync(merged, { recursive: true, force: true });
    mkdirSync(merged, { recursive: true });
    for (const bin of [GUI_BIN, CLI_BIN]) {
      runChecked(
        'lipo',
        ['-create', join(dirs[0], bin), join(dirs[1], bin), '-output', join(merged, bin)],
        { env: buildEnv },
      );
      chmodSync(join(merged, bin), 0o755);
    }
    binaryDir = merged;
  } else {
    log(
      `[dashcam-pack] cargo build --release --locked（channel=${channel} target=${target} identity=${identity}）`,
    );
    runChecked(cargo, ['build', '--release', '--locked', '-p', 'dashcam', '-p', 'dashcam-cli'], {
      cwd: DASHCAM_DIR,
      env: buildEnv,
    });
    binaryDir = join(cargoTargetDir, 'release');
  }

  const cliName = cfg.os === 'win32' ? `${CLI_BIN}.exe` : CLI_BIN;
  if (!existsSync(join(binaryDir, cliName))) {
    throw new Error(`构建产物缺失：${join(binaryDir, cliName)}`);
  }
  if (hostTarget() === target || (useUniversal && process.platform === 'darwin')) {
    verifyBuildInfo(join(binaryDir, cliName), {
      version,
      channel,
      target,
      identity,
    });
  }

  stagePortable({ target, version, channel, binaryDir, portableDir, env: buildEnv });
  if (useUniversal) {
    rmSync(binaryDir, { recursive: true, force: true });
  }

  const files = collectFiles(portableDir);
  const archiveBuf =
    cfg.archive === 'zip' ? buildZip(files, ARCHIVE_ROOT) : buildTarGz(portableDir, ARCHIVE_ROOT);
  writeFileSync(archivePath, archiveBuf);
  const size = archiveBuf.length;
  const sha256 = sha256Buffer(archiveBuf);
  log(`[dashcam-pack] 已归档：${archiveName}（${size} 字节，sha256=${sha256.slice(0, 12)}…）`);

  let remote = { state: 'none' };
  if (!opts.skipRemoteCheck) {
    const manifestUrl = `${ossBase}/${channel}/${target}/latest.json`;
    remote = await fetchRemoteManifest(manifestUrl);
    if (remote.state === 'error') {
      log(`[dashcam-pack] 提示：无法读取远端清单（${remote.reason}），跳过远端版本守卫`);
    }
    if (remote.state === 'ok' && remote.manifest) {
      const rm = remote.manifest;
      if (channel === 'release' && (rm.channel === 'release' || !rm.channel)) {
        if (rm.latest && compareSemver(rm.latest, version) > 0) {
          throw new Error(
            `远端 release 已发布更高版本 ${rm.latest}，本地 ${version} 属于降级发布，已中止（请先升版本）`,
          );
        }
        if (rm.latest === version && rm.sha256 && rm.sha256 !== sha256) {
          throw new Error(
            `远端 v${version} 已存在且摘要不同（远端 ${String(rm.sha256).slice(0, 12)}… ≠ 本地 ${sha256.slice(0, 12)}…）：` +
              '正式通道同版本重发请先升版本号（patch++）',
          );
        }
        if (rm.latest === version && rm.sha256 === sha256) {
          log(`[dashcam-pack] 提示：远端 v${version} 已是同一份包（摘要一致），本次为重打包同件`);
        }
      }
    }
  }

  const payload = `${identity}\n${sha256}`;
  const sig = cryptoSign('sha256', Buffer.from(payload, 'utf8'), {
    key: sign.pem,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  const verified = cryptoVerify(
    'sha256',
    Buffer.from(payload, 'utf8'),
    { key: createPublicKey(sign.pem), dsaEncoding: 'ieee-p1363' },
    Buffer.from(sig, 'base64'),
  );
  if (!verified) throw new Error('清单签名自检失败');

  const publishedAt = new Date().toISOString();
  const entry = {
    ver: version,
    latest: identity,
    file: archiveName,
    sha256,
    size,
    sig,
    sigAlg: UPDATE_SIG_ALG,
    notes,
    publishedAt,
  };
  const prevVersions =
    remote.state === 'ok' && Array.isArray(remote.manifest.versions)
      ? remote.manifest.versions.filter((v) => v && v.latest !== identity)
      : [];
  const manifest = {
    channel,
    target,
    latest: identity,
    version,
    ...(opts.min ? { min: String(opts.min) } : {}),
    file: archiveName,
    sha256,
    size,
    sig,
    sigAlg: UPDATE_SIG_ALG,
    ...(notes ? { notes } : {}),
    publishedAt,
    versions: [...prevVersions, entry],
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const manifestUrl = `${ossBase}/${channel}/${target}/latest.json`;
  const archiveUrl = `${ossBase}/${channel}/${target}/${archiveName}`;
  const instructions = [
    `PocketCC Dashcam 打包完成（channel=${channel} · target=${target}）`,
    `版本：v${version}（identity=${identity}）`,
    `构建 ID：${buildId}`,
    `便携目录：${portableDir}`,
    `归档：${archivePath}（${size} 字节）`,
    `sha256：${sha256}`,
    `签名：sigAlg=${UPDATE_SIG_ALG} 公钥指纹=${keyFingerprint(UPDATE_PUBKEY_SPKI)}`,
    '',
    'OSS 上传（本脚本不直连 OSS，请手动上传；顺序不可颠倒）：',
    `  1) ${archivePath}`,
    `     -> ${archiveUrl}`,
    `  2) ${manifestPath}`,
    `     -> ${manifestUrl}`,
    '',
    '先传归档，最后传 latest.json（它是客户端更新检查入口）。',
  ].join('\n');
  const instructionsPath = join(outDir, 'upload-instructions.txt');
  writeFileSync(instructionsPath, `${instructions}\n`, 'utf8');
  log(instructions);

  return {
    version,
    channel,
    target,
    buildId,
    identity,
    outDir,
    ossDir,
    portableDir,
    archivePath,
    archiveName,
    manifestPath,
    instructionsPath,
    sha256,
    size,
  };
}
