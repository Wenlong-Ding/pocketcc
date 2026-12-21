#!/usr/bin/env node
/**
 * 发布密钥闸门（零依赖、离线）：拦截误入版本库的 OSS AK / 签名私钥 / HMAC 密钥。
 *
 * 用法：
 *   node scripts/ci/secret-scan.mjs --staged   # 只查 git 暂存区内容（pre-commit / ci:fast）
 *   node scripts/ci/secret-scan.mjs            # 查全部已跟踪文件的工作区内容（ci / ci:full）
 *
 * 规则：
 *   - 文件名黑名单：.oss-credentials.json / .oss-ak(.json) / .update-sign-key.pem / .update-hmac-key
 *   - 内容：阿里云 AccessKey（LTAI…）、PEM 私钥块；命中在输出里打码，不回显完整密钥
 *   - 跳过二进制文件（前 8KiB 含 NUL）；只看仓库内的文本源文件，不扫 node_modules / 产物目录
 * 退出码：0 通过；1 命中（列出文件与打码片段）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const FORBIDDEN_NAMES = [
  { re: /^\.oss-credentials\.json$/i, label: 'OSS 凭据文件' },
  { re: /^\.oss-ak(\.json)?$/i, label: 'OSS AK 文件' },
  { re: /^\.update-sign-key\.pem$/i, label: '更新签名私钥' },
  { re: /^\.update-hmac-key$/i, label: '更新 HMAC 密钥' },
];

const CONTENT_RULES = [
  { re: /LTAI[0-9A-Za-z]{12,}/g, label: '阿里云 AccessKey', mask: maskKey },
  {
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
    label: 'PEM 私钥块',
    mask: () => '-----BEGIN … PRIVATE KEY-----',
  },
];

function maskKey(s) {
  return s.length <= 8 ? '****' : `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function git(args, { encoding = 'utf8' } = {}) {
  const ret = spawnSync('git', args, { cwd: ROOT, encoding, maxBuffer: 64 * 1024 * 1024 });
  if (ret.status !== 0) {
    const err = Buffer.isBuffer(ret.stderr) ? ret.stderr.toString('utf8') : ret.stderr || '';
    console.error(`[secret-scan] git ${args.join(' ')} 失败：${String(err).trim()}`);
    process.exit(2);
  }
  return ret.stdout;
}

function nulList(text) {
  return String(text || '')
    .split('\0')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 收集待扫清单：{ path, read(): Buffer|null }。 */
function collect(staged) {
  if (staged) {
    const paths = nulList(git(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']));
    return paths.map((path) => ({
      path,
      read: () => {
        const r = spawnSync('git', ['show', `:${path}`], {
          cwd: ROOT,
          maxBuffer: 64 * 1024 * 1024,
        });
        return r.status === 0 ? r.stdout : null;
      },
    }));
  }
  const paths = nulList(git(['ls-files', '-z']));
  return paths.map((path) => ({
    path,
    read: () => {
      const abs = join(ROOT, path);
      return existsSync(abs) ? readFileSync(abs) : null;
    },
  }));
}

function isBinaryText(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function scanContent(file, text) {
  const hits = [];
  for (const rule of CONTENT_RULES) {
    rule.re.lastIndex = 0;
    const m = rule.re.exec(text);
    if (!m) continue;
    rule.re.lastIndex = 0;
    let count = 0;
    while (rule.re.exec(text)) count++;
    rule.re.lastIndex = 0;
    const line = text.slice(0, m.index).split(/\r?\n/).length;
    hits.push(`${file}: 命中「${rule.label}」×${count}（第 ${line} 行，${rule.mask(m[0])}）`);
  }
  return hits;
}

function main() {
  const staged = process.argv.includes('--staged');
  const files = collect(staged);
  const hits = [];
  let scanned = 0;
  for (const f of files) {
    for (const rule of FORBIDDEN_NAMES) {
      if (rule.re.test(basename(f.path))) hits.push(`${f.path}: 文件名命中黑名单（${rule.label}）`);
    }
    const buf = f.read();
    if (!buf || isBinaryText(buf)) continue;
    scanned++;
    hits.push(...scanContent(f.path, buf.toString('utf8')));
  }
  const scope = staged ? '暂存区' : '已跟踪文件';
  if (hits.length) {
    console.error(
      `[secret-scan] FAIL（${scope} ${files.length} 个路径，命中 ${hits.length} 条）：`,
    );
    for (const h of hits) console.error(`  - ${h}`);
    console.error(
      '[secret-scan] 请移出版本库（git rm --cached <文件>）、把凭据放到仓库根 .oss-credentials.json（已 gitignore），并立即轮换已泄露的密钥。',
    );
    process.exit(1);
  }
  console.log(
    `[secret-scan] PASS（${scope} ${files.length} 个路径，扫描文本 ${scanned} 份，无密钥命中）`,
  );
}

main();
