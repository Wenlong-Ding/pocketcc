#!/usr/bin/env node
// OSS 发布上传（零第三方依赖：Node 内置 https + crypto 直连 OSS REST API，不引 ali-oss SDK / 不依赖 ossutil）。
// 入口（仓库根执行，缺省 --channel=snapshot）：
//   npm run publish:extension:remote -- --channel=snapshot|release   # 远程体 js（immutable）→ latest.json（no-cache）
//   npm run publish:extension:shell  -- --channel=snapshot|release   # 壳 zip（immutable）→ shell.json（no-cache）
//   npm run publish:mobile:android   -- --channel=snapshot|release   # apk.bin（immutable）→ apk.json（no-cache）
//   npm run publish:dashcam          -- --channel=snapshot|release [--targets=all|<csv>]  # 归档（immutable）→ latest.json（no-cache）
// 上传计划从本地待上传目录里的清单反推（file 字段 + sha256），不维护第二套命名口径；
// 远端接口只用 PutObject / GetObject（公开读 + 签名回读），不 List、不 Delete：旧对象留在 OSS 供 immutable 缓存与回滚。
// 安全闸：数据文件 x-oss-forbid-overwrite + Content-MD5（已存在且内容不同 → 409 中止，同内容幂等跳过）；
//        每个对象上传后用签名 GET 回读比对 sha256，一致才继续下一个（清单永远最后上）。
// 凭据：本地文件（与 .update-sign-key.pem / .update-hmac-key 同放仓库根），查找顺序 --ak-file= > 环境变量 PCC_OSS_AK_FILE > 仓库根 .oss-credentials.json > ~/.pocketcc/oss.json；
//       格式 { "accessKeyId": "LTAI…", "accessKeySecret": "…" }（可选 bucket/endpoint 覆写自有域名场景）；绝不入库、绝不打印。
import { readFile } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertUrl, parseLatest, parseShell } from '../extension/src/core/update.js';
import { OSS_BASE_DEFAULT } from './lib/dashcam-pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IMMUTABLE_CC = 'public, max-age=31536000, immutable';
const NOCACHE_CC = 'no-cache';

/** 数据文件在前、清单最后：每个包/平台一组，组内顺序即上传顺序。 */
const TARGETS = ['extension:remote', 'extension:shell', 'mobile:android', 'dashcam'];

/** @param {string} message 说明 */
function die(message) {
  console.error(`[oss-upload] ${message}`);
  process.exit(1);
}

/** 读取 --key=value 参数。 */
function argVal(name) {
  const p = process.argv.find((a) => a.startsWith(`--${name}=`));
  return p === undefined ? undefined : p.slice(2 + name.length + 1);
}

function usage() {
  console.log(`OSS 发布上传（读本地待上传件 → 按清单顺序上传 → 签名回读校验；不 List / 不 Delete）

用法（仓库根执行，缺省 --channel=snapshot）：
  npm run publish:extension:remote -- --channel=snapshot|release
  npm run publish:extension:shell  -- --channel=snapshot|release
  npm run publish:mobile:android   -- --channel=snapshot|release
  npm run publish:dashcam          -- --channel=snapshot|release [--targets=all|win-x64,linux-x64]

选项：
  --channel=snapshot|release   发布通道（缺省 snapshot；dev 不发布）
  --targets=all|<csv>          dashcam 目标平台（缺省扫描 dashcam/out/<channel>/ 下已有 latest.json 的目录）
  --dry-run                    只做本地校验并打印上传计划（不联网、不需要 AK）
  --yes                        跳过交互确认
  --ak-file=<path>             OSS 凭据文件（缺省按仓库根 .oss-credentials.json → ~/.pocketcc/oss.json 查找）

凭据文件（JSON，**绝不能提交进 git**）：
  { "accessKeyId": "LTAI…", "accessKeySecret": "…" }
  可选 "bucket" / "endpoint" 覆写从升级基址派生出的 OSS 位置（升级基址改用自有域名 CNAME 时使用）。

纪律：数据文件 immutable + x-oss-forbid-overwrite（同键不同内容 409 即中止）；清单 no-cache 且永远最后上传；
      每个对象上传后签名 GET 回读比对 sha256；不删除任何远端对象。`);
}

/** 相对仓库根的显示路径。 */
function relToRoot(p) {
  return relative(ROOT, p).replace(/\\/g, '/');
}

function fmtBytes(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KiB`;
  return `${(n / 1024 / 1024).toFixed(2)}MiB`;
}

/** AK 掩码：日志/报错只出现这一段。 */
function maskAk(id) {
  const s = String(id || '');
  return s.length <= 8 ? '****' : `${s.slice(0, 4)}…${s.slice(-4)}`;
}

/** 把命令行/环境变量里的路径归一为绝对路径（支持 ~/，相对路径按仓库根展开）。 */
function resolveInputPath(raw) {
  const s = String(raw || '')
    .replace(/\\/g, '/')
    .trim();
  if (!s) return '';
  if (s === '~' || s.startsWith('~/')) return join(homedir(), s.slice(1));
  if (/^[A-Za-z]:\//.test(s) || s.startsWith('/')) return s;
  return join(ROOT, s);
}

/**
 * 拼 OSS V1 签名的 StringToSign：CanonicalizedOSSHeaders 只收 x-oss-*、键名小写并按字典序排列。
 * @param {{method:string, contentMd5:string, contentType:string, date:string, ossHeaders:Record<string,string>, bucket:string, key:string}} p
 * @returns {string} StringToSign
 */
export function ossStringToSign({
  method,
  contentMd5,
  contentType,
  date,
  ossHeaders,
  bucket,
  key,
}) {
  const canonOss = Object.entries(ossHeaders || {})
    .map(([k, v]) => [k.toLowerCase(), String(v).trim()])
    .filter(([k]) => k.startsWith('x-oss-'))
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}:${v}\n`)
    .join('');
  return `${method}\n${contentMd5}\n${contentType}\n${date}\n${canonOss}/${bucket}/${key}`;
}

/**
 * OSS V1 签名（HMAC-SHA1）。
 * @param {{method:string, contentMd5:string, contentType:string, date:string, ossHeaders:Record<string,string>, bucket:string, key:string, accessKeyId:string, accessKeySecret:string}} p
 * @returns {string} Authorization 头的值（OSS <id>:<sig>）
 */
export function signOssV1(p) {
  const signature = createHmac('sha1', p.accessKeySecret)
    .update(ossStringToSign(p), 'utf8')
    .digest('base64');
  return `OSS ${p.accessKeyId}:${signature}`;
}

/** 对象键转 URL 路径（逐段编码，保留 /）。 */
function encodeKeyPath(key) {
  return key.split('/').map(encodeURIComponent).join('/');
}

/**
 * 发一个 https 请求并收完整响应体（不跟随重定向；超时即销毁）。
 * @returns {Promise<{status:number, headers:Record<string,string|string[]|undefined>, body:Buffer}>}
 */
function httpsSend(urlStr, { method, headers = {}, body = null, timeoutMs = 180000 }) {
  const u = new URL(urlStr);
  if (u.protocol !== 'https:') {
    return Promise.reject(new Error(`只允许 https 地址：${urlStr}`));
  }
  return new Promise((resolveP, rejectP) => {
    const req = httpsRequest(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: `${u.pathname}${u.search}`,
        method,
        headers: { ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolveP({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`请求超时（${timeoutMs}ms）：${method} ${urlStr}`));
    });
    req.on('error', rejectP);
    if (body) req.write(body);
    req.end();
  });
}

function errorSnippet(body) {
  return String(body || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

function contentTypeOf(name) {
  const lower = String(name).toLowerCase();
  if (lower.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.zip')) return 'application/zip';
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'application/gzip';
  return 'application/octet-stream';
}

/** 读本地文本文件，读不到即给出「先跑哪条命令」的提示。 */
async function readLocalText(filePath, hint) {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    die(`读不到 ${relToRoot(filePath)}：${hint}`);
  }
}

function parseJsonText(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    die(`${label} 不是合法 JSON`);
  }
}

/** 构造一个待上传对象描述：本地绝对路径、OSS 键、公网地址、sha256、缓存头由 immutable 决定。 */
async function makeObject(base, dir, fileName, immutable) {
  if (!fileName || !assertUrl(fileName, base)) {
    die(`待上传文件名非法（清单 file 字段拼不出地址）：${String(fileName || '(空)')}`);
  }
  const local = join(dir, fileName);
  let buf;
  try {
    buf = await readFile(local);
  } catch {
    die(`待上传文件不存在：${relToRoot(local)}（先跑对应的 pack 命令）`);
  }
  const prefix = new URL(base).pathname.replace(/^\/+|\/+$/g, '');
  if (!prefix) die(`基址缺路径前缀：${base}`);
  return {
    local,
    fileName,
    key: `${prefix}/${fileName}`,
    base,
    url: `${base}${fileName}`,
    size: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
    immutable,
    cacheControl: immutable ? IMMUTABLE_CC : NOCACHE_CC,
    contentType: contentTypeOf(fileName),
  };
}

/** 清单里的 sha256 必须与本地待上传件逐一相符（防止把过期文件传上去）。 */
function assertDigest(obj, expected, label) {
  const want = String(expected || '')
    .trim()
    .toLowerCase();
  if (!want) die(`${label} 缺少 sha256，无法校验本地待上传件：${relToRoot(obj.local)}`);
  if (want !== obj.sha256) {
    die(
      `${label} 的 sha256 与本地文件不一致（本地文件过期或清单不配套，重跑对应 pack 命令）：` +
        `${obj.fileName} 清单 ${want.slice(0, 12)}… ≠ 本地 ${obj.sha256.slice(0, 12)}…`,
    );
  }
}

function probeExtensionConfig(channel) {
  const r = spawnSync(
    process.execPath,
    [resolve(ROOT, 'esbuild.config.mjs'), '--print-update-config', `--channel=${channel}`],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (r.status !== 0) {
    die(`读取升级配置失败：${String(r.stderr || r.stdout || '').trim() || `exit ${r.status}`}`);
  }
  const line = String(r.stdout || '')
    .trim()
    .split('\n')
    .pop();
  try {
    return JSON.parse(line || '{}');
  } catch {
    die(`解析升级配置失败：${line}`);
  }
}

/** 扩展通道基址（单一来源：esbuild.config.mjs 的 UPDATE_BASES）。 */
function extensionBase(channel) {
  const cfg = probeExtensionConfig(channel);
  const base = String(cfg.ossBase || '').trim();
  if (!base) die(`esbuild.config.mjs 的 UPDATE_BASES.${channel} 为空，没有可发布的升级基址`);
  if (!base.endsWith('/')) die(`升级基址必须以 / 结尾：${base}`);
  return base;
}

async function planExtensionRemote(channel) {
  const base = extensionBase(channel);
  const dir = join(ROOT, 'extension', 'out', channel, 'oss');
  const hint = `先跑 npm run pack:extension:remote -- --channel=${channel}`;
  const latest = parseLatest(await readLocalText(join(dir, 'latest.json'), hint));
  if (!latest || !latest.latest || !latest.file) {
    die(`latest.json 无法解析或缺 latest/file：${relToRoot(join(dir, 'latest.json'))}`);
  }
  const data = await makeObject(base, dir, latest.file, true);
  assertDigest(data, latest.sha256, 'latest.json');
  const manifest = await makeObject(base, dir, 'latest.json', false);
  return { groups: [{ label: `extension remote · ${channel}`, base, objects: [data, manifest] }] };
}

async function planExtensionShell(channel) {
  const base = extensionBase(channel);
  const dir = join(ROOT, 'extension', 'out', channel, 'oss');
  const hint = `先跑 npm run pack:extension:shell -- --channel=${channel}`;
  const shell = parseShell(await readLocalText(join(dir, 'shell.json'), hint));
  if (!shell || !shell.latest || !shell.file) {
    die(`shell.json 无法解析或缺 latest/file：${relToRoot(join(dir, 'shell.json'))}`);
  }
  const zip = await makeObject(base, dir, shell.file, true);
  assertDigest(zip, shell.sha256, 'shell.json');
  const manifest = await makeObject(base, dir, 'shell.json', false);
  return { groups: [{ label: `extension shell · ${channel}`, base, objects: [zip, manifest] }] };
}

async function planMobileAndroid(channel) {
  const extBase = extensionBase(channel);
  const base = extBase.replace('/extension/', '/mobile/android/');
  if (base === extBase || !base.includes('/mobile/android/')) {
    die(`无法从扩展基址派生 mobile 基址：${extBase}`);
  }
  const dir = join(ROOT, 'mobile', 'out', 'android', channel, 'oss');
  const hint = `先跑 npm run pack:mobile:android -- --channel=${channel}`;
  const manifestPath = join(dir, 'apk.json');
  const m = parseJsonText(await readLocalText(manifestPath, hint), relToRoot(manifestPath));
  const data = await makeObject(base, dir, String(m.apk || ''), true);
  assertDigest(data, m.sha256, 'apk.json');
  if (Number(m.size) && Number(m.size) !== data.size) {
    die(`apk.json 的 size 与本地文件不一致：清单 ${m.size} ≠ 本地 ${data.size}`);
  }
  const manifest = await makeObject(base, dir, 'apk.json', false);
  return { groups: [{ label: `mobile android · ${channel}`, base, objects: [data, manifest] }] };
}

async function planDashcam(channel) {
  const outBase = join(ROOT, 'dashcam', 'out', channel);
  const targetsArg = String(argVal('targets') ?? '').trim();
  let targets;
  if (targetsArg && targetsArg !== 'all') {
    targets = targetsArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  } else {
    targets = existsSync(outBase)
      ? readdirSync(outBase)
          .filter((t) => existsSync(join(outBase, t, 'oss', 'latest.json')))
          .sort()
      : [];
  }
  if (!targets.length) {
    die(
      `没有找到 dashcam 待上传件：dashcam/out/${channel}/<target>/oss/latest.json` +
        `（先跑 npm run pack:dashcam:local|github -- --channel=${channel}）`,
    );
  }
  const groups = [];
  for (const target of targets) {
    const dir = join(outBase, target, 'oss');
    const manifestPath = join(dir, 'latest.json');
    const m = parseJsonText(
      await readLocalText(manifestPath, `先跑 dashcam 打包（target=${target}）`),
      relToRoot(manifestPath),
    );
    if (m.channel && m.channel !== channel) {
      die(`dashcam ${target} 清单通道是 ${m.channel}，与 --channel=${channel} 不一致`);
    }
    if (m.target && m.target !== target) {
      die(`dashcam 清单 target=${m.target} 与目录 ${target} 不一致`);
    }
    const base = `${OSS_BASE_DEFAULT}/${channel}/${target}/`;
    const data = await makeObject(base, dir, String(m.file || ''), true);
    assertDigest(data, m.sha256, `dashcam ${target} latest.json`);
    if (Number(m.size) && Number(m.size) !== data.size) {
      die(`dashcam ${target} latest.json 的 size 与本地归档不一致：${m.size} ≠ ${data.size}`);
    }
    const manifest = await makeObject(base, dir, 'latest.json', false);
    groups.push({ label: `dashcam ${channel}/${target}`, base, objects: [data, manifest] });
  }
  return { groups };
}

async function buildPlan(target, channel) {
  if (target === 'extension:remote') return planExtensionRemote(channel);
  if (target === 'extension:shell') return planExtensionShell(channel);
  if (target === 'mobile:android') return planMobileAndroid(channel);
  return planDashcam(channel);
}

/** 加载本地 OSS 凭据（只认本地文件，不读环境变量里的 AK 本体）。 */
async function loadCredentials() {
  const explicit = argVal('ak-file') || process.env.PCC_OSS_AK_FILE;
  const candidates = explicit
    ? [resolveInputPath(explicit)]
    : [join(ROOT, '.oss-credentials.json'), join(homedir(), '.pocketcc', 'oss.json')];
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    die(
      `找不到 OSS 凭据文件（按顺序查找：${candidates.join('、')}）。` +
        '把凭据写进仓库根 .oss-credentials.json（已 gitignore，与签名密钥同处）或 ~/.pocketcc/oss.json，' +
        '也可传 --ak-file=<path>；内容格式：{"accessKeyId":"LTAI…","accessKeySecret":"…"}（不要提交进 git）。',
    );
  }
  let cfg;
  try {
    cfg = JSON.parse(await readFile(found, 'utf8'));
  } catch {
    die(`凭据文件不是合法 JSON：${found}`);
  }
  const accessKeyId = String(cfg.accessKeyId || '').trim();
  const accessKeySecret = String(cfg.accessKeySecret || '').trim();
  if (!accessKeyId || !accessKeySecret) {
    die(`凭据文件缺 accessKeyId / accessKeySecret：${found}`);
  }
  return {
    accessKeyId,
    accessKeySecret,
    bucket: String(cfg.bucket || '').trim(),
    endpoint: String(cfg.endpoint || '')
      .trim()
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, ''),
    source: found,
  };
}

/** 从升级基址派生 bucket/endpoint；自有域名场景由凭据文件里的 bucket/endpoint 覆写。 */
function resolveLocation(base, cred) {
  if (cred && cred.bucket && cred.endpoint) {
    return { bucket: cred.bucket, endpoint: cred.endpoint };
  }
  let host = '';
  try {
    host = new URL(base).hostname;
  } catch {
    die(`升级基址不是合法 URL：${base}`);
  }
  const m = host.match(/^([a-z0-9-]+)\.(oss-[a-z0-9-]+\.aliyuncs\.com)$/i);
  if (!m) {
    die(
      `无法从基址 ${base} 解析 OSS bucket/endpoint（非标准 OSS 域名）：` +
        '请在凭据文件里补 "bucket" 与 "endpoint" 字段',
    );
  }
  return { bucket: m[1], endpoint: m[2] };
}

async function putObject(cred, loc, obj, body) {
  const url = `https://${loc.bucket}.${loc.endpoint}/${encodeKeyPath(obj.key)}`;
  const md5b64 = createHash('md5').update(body).digest('base64');
  const date = new Date().toUTCString();
  const oss = obj.immutable ? { 'x-oss-forbid-overwrite': 'true' } : {};
  const headers = {
    Date: date,
    'Content-Type': obj.contentType,
    'Content-MD5': md5b64,
    'Content-Length': String(body.length),
    'Cache-Control': obj.cacheControl,
    ...oss,
  };
  headers.Authorization = signOssV1({
    method: 'PUT',
    contentMd5: md5b64,
    contentType: obj.contentType,
    date,
    ossHeaders: oss,
    bucket: loc.bucket,
    key: obj.key,
    accessKeyId: cred.accessKeyId,
    accessKeySecret: cred.accessKeySecret,
  });
  return httpsSend(url, { method: 'PUT', headers, body, timeoutMs: 180000 });
}

async function getObject(cred, loc, key) {
  const url = `https://${loc.bucket}.${loc.endpoint}/${encodeKeyPath(key)}`;
  const date = new Date().toUTCString();
  const headers = {
    Date: date,
    Authorization: signOssV1({
      method: 'GET',
      contentMd5: '',
      contentType: '',
      date,
      ossHeaders: {},
      bucket: loc.bucket,
      key,
      accessKeyId: cred.accessKeyId,
      accessKeySecret: cred.accessKeySecret,
    }),
  };
  return httpsSend(url, { method: 'GET', headers, timeoutMs: 180000 });
}

function sha256Of(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** 交互确认（非 TTY 必须显式 --yes）。 */
function confirmUpload() {
  if (process.argv.includes('--yes')) return Promise.resolve(true);
  if (!process.stdin.isTTY) {
    die('非交互终端无法确认上传：请加 --yes，或先用 --dry-run 查看计划');
  }
  return new Promise((resolveP) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question('[oss-upload] 确认上传以上对象？[y/N] ', (ans) => {
      rl.close();
      resolveP(/^y(es)?$/i.test(String(ans).trim()));
    });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const target = argv[0];
  if (!target || target === '--help' || target === '-h') {
    usage();
    process.exit(target ? 0 : 1);
  }
  if (argv.includes('--help')) {
    usage();
    return;
  }
  if (!TARGETS.includes(target)) {
    die(`未知 target：${target}（可用：${TARGETS.join(' / ')}）`);
  }
  const channel = String(argVal('channel') ?? 'snapshot').trim();
  if (channel !== 'snapshot' && channel !== 'release') {
    die(`--channel 只认 snapshot / release（dev 不发布），收到「${channel}」`);
  }
  const dryRun = argv.includes('--dry-run');

  const { groups } = await buildPlan(target, channel);
  const total = groups.reduce((n, g) => n + g.objects.length, 0);

  /** @type {{accessKeyId:string,accessKeySecret:string,bucket:string,endpoint:string,source:string}|null} */
  let cred = null;
  if (!dryRun) {
    cred = await loadCredentials();
    for (const g of groups) g.location = resolveLocation(g.base, cred);
  }

  console.log(
    `[oss-upload] ${target} · 通道 ${channel} · 共 ${total} 个对象${dryRun ? '（干跑，仅校验与打印）' : ''}`,
  );
  if (cred) {
    console.log(`[oss-upload] 凭据：${cred.source}（AK=${maskAk(cred.accessKeyId)}，密钥不打印）`);
  }
  let n = 0;
  for (const g of groups) {
    const loc = g.location || resolveLocation(g.base, cred);
    console.log(`[oss-upload] ${g.label} → bucket=${loc.bucket} endpoint=${loc.endpoint}`);
    for (const o of g.objects) {
      n++;
      console.log(`  ${n}) ${relToRoot(o.local)} → ${o.url}`);
      console.log(
        `     ${fmtBytes(o.size)} · sha256=${o.sha256.slice(0, 12)}… · Cache-Control: ${o.cacheControl}` +
          (o.immutable ? ' · x-oss-forbid-overwrite' : ''),
      );
    }
  }

  if (dryRun) {
    console.log('[oss-upload] 干跑结束：本地校验通过，未联网、未上传。');
    return;
  }
  if (!(await confirmUpload())) {
    console.log('[oss-upload] 已取消，未上传任何对象。');
    return;
  }

  let done = 0;
  for (const g of groups) {
    const loc = g.location;
    for (const o of g.objects) {
      done++;
      const tag = `[${done}/${total}]`;
      const body = await readFile(o.local);
      if (sha256Of(body) !== o.sha256) {
        die(`待上传文件在计划生成后被改动：${relToRoot(o.local)}（重跑即可）`);
      }
      const put = await putObject(cred, loc, o, body);
      if (put.status >= 200 && put.status < 300) {
        const got = await getObject(cred, loc, o.key);
        if (got.status !== 200) {
          die(`上传后回读失败（HTTP ${got.status}）：${o.url} ${errorSnippet(got.body)}`);
        }
        const gotSha = sha256Of(got.body);
        if (gotSha !== o.sha256) {
          die(
            `上传后回读校验不一致：${o.url}（远端 ${gotSha.slice(0, 12)}… ≠ 本地 ${o.sha256.slice(0, 12)}…）`,
          );
        }
        console.log(`[oss-upload] ${tag} 上传并校验通过 ${o.url}`);
      } else if (put.status === 409 && o.immutable) {
        const cur = await getObject(cred, loc, o.key);
        if (cur.status === 200 && sha256Of(cur.body) === o.sha256) {
          console.log(`[oss-upload] ${tag} 远端已有相同对象，跳过上传 ${o.url}`);
        } else {
          die(
            `对象已存在且内容不同（HTTP 409，x-oss-forbid-overwrite 拦下）：${o.url}。` +
              '正式通道同号重发请先升版本；快照通道请重新打包（文件名会带新摘要）',
          );
        }
      } else {
        die(`上传失败（HTTP ${put.status}）：${o.url} ${errorSnippet(put.body)}`);
      }
    }
  }
  console.log(
    `[oss-upload] 完成：${total} 个对象已上传/校验通过（AK=${maskAk(cred.accessKeyId)}，来源 ${cred.source}）`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => die(err && err.message ? err.message : String(err)));
}
