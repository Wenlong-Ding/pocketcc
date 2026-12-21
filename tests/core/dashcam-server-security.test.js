// dashcam 本机服务安全边界：拒绝网页 Origin / 非 loopback Host，日志落盘前脱敏。
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const exe = process.platform === 'win32' ? 'pocketcc-dashcam-cli.exe' : 'pocketcc-dashcam-cli';

function findCli() {
  const candidates = [
    process.env.DASHCAM_BIN,
    join(root, 'dashcam', 'target', 'debug', exe),
    join(root, 'dashcam', 'target', 'release', exe),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

const cliPath = findCli();

describe(
  'dashcam Rust 服务安全边界',
  { skip: cliPath ? false : `未找到 ${exe}，请先执行 cargo build -p dashcam-cli` },
  () => {
    let child;
    let port;
    let outDir;

    function freePort() {
      return new Promise((resolvePort, reject) => {
        const s = net.createServer();
        s.once('error', reject);
        s.listen(0, '127.0.0.1', () => {
          const p = s.address().port;
          s.close(() => resolvePort(p));
        });
      });
    }

    function request(method, path, { headers = {}, body } = {}) {
      return new Promise((resolveReq, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolveReq({
              status: res.statusCode,
              headers: res.headers,
              text: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        });
        req.on('error', reject);
        if (body != null) req.write(body);
        req.end();
      });
    }

    before(async () => {
      port = await freePort();
      outDir = mkdtempSync(join(tmpdir(), 'dashcam-test-'));
      child = spawn(cliPath, ['serve', '--config', join(outDir, 'config.json')], {
        cwd: root,
        env: {
          ...process.env,
          DASHCAM_PORT: String(port),
          DASHCAM_OUT: outDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      await new Promise((resolveStart, reject) => {
        const timer = setTimeout(() => reject(new Error('dashcam start timeout')), 5000);
        let buf = '';
        let err = '';
        child.stderr.on('data', (c) => {
          err += c.toString();
        });
        child.stdout.on('data', (c) => {
          buf += c.toString();
          if (buf.includes('listening')) {
            clearTimeout(timer);
            resolveStart();
          }
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`dashcam exited early: ${code} ${err}`));
        });
      });
    });

    after(async () => {
      if (child && !child.killed) {
        const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
        child.kill();
        await Promise.race([exited, new Promise((r) => setTimeout(r, 1500))]);
      }
      if (outDir) rmSync(outDir, { recursive: true, force: true });
    });

    test('dashcam：本机健康检查正常且不返回通配 CORS', async () => {
      const res = await request('GET', '/');
      assert.equal(res.status, 200);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
      assert.equal(JSON.parse(res.text).service, 'dashcam');
    });

    test('dashcam：网页 Origin 的预检与实际写入一律 403，不落盘', async () => {
      const pre = await request('OPTIONS', '/log', {
        headers: { origin: 'https://evil.example' },
      });
      assert.equal(pre.status, 403);
      assert.equal(pre.headers['access-control-allow-origin'], undefined);

      const post = await request('POST', '/log', {
        headers: {
          origin: 'https://evil.example',
          'content-type': 'application/x-ndjson',
          'x-uid': 'evil',
          'x-run': 'r1',
        },
        body: '{"ts":1700000000000,"lvl":"info","mod":"T","msg":"x"}\n',
      });
      assert.equal(post.status, 403);
      assert.equal(readdirSync(outDir).length, 0);
    });

    test('dashcam：非 loopback Host 被拒绝（防 DNS rebinding）', async () => {
      const res = await request('GET', '/', {
        headers: { host: `evil.example:${port}` },
      });
      assert.equal(res.status, 403);
    });

    test('dashcam：扩展 Origin 可写日志且服务端兜底脱敏', async () => {
      const ts = new Date(2026, 11, 20, 12, 0, 0).getTime();
      const d = new Date(ts);
      const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
        d.getDate(),
      ).padStart(2, '0')}`;
      const body =
        JSON.stringify({
          ts,
          lvl: 'info',
          mod: 'TEST',
          serverInfoToken: 'secret-value-123456',
          msg: 'password: abcdefabcdefabcdef',
        }) + '\n';
      const res = await request('POST', '/log', {
        headers: {
          origin: 'chrome-extension://abcdefghijklmnop',
          'content-type': 'application/x-ndjson',
          'x-uid': 'u42',
          'x-run': 'r1',
        },
        body,
      });
      assert.equal(res.status, 200);
      assert.equal(
        res.headers['access-control-allow-origin'],
        'chrome-extension://abcdefghijklmnop',
      );
      assert.deepEqual(JSON.parse(res.text), { ok: 1 });
      const file = join(outDir, 'log', 'u42', `dashcam-log-${day}.ndjson`);
      const content = readFileSync(file, 'utf8');
      assert.ok(!content.includes('secret-value-123456'));
      assert.ok(!content.includes('abcdefabcdefabcdef'));
    });
  },
);
