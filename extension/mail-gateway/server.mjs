/** 本机 QQ 邮件网关。收件人和授权码随本机请求使用，进程只保留有限的通知去重键。 */
import { createServer } from 'node:http';
import { connect } from 'node:tls';
import { Buffer } from 'node:buffer';
import { pathToFileURL } from 'node:url';
import {
  MAIL_GATEWAY,
  MAIL_HEADER,
  MAIL_PORT,
  MAIL_SERVICE,
  normalizeMailSettings,
} from './contract.mjs';

const SMTP_HOST = 'smtp.qq.com';
const SMTP_TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 8192;
const RECENT_EVENT_LIMIT = 1024;

/** 读完一条 SMTP 响应，支持以连字符续行和拆成多段的 TLS 数据。 */
function expectReply(socket, expected) {
  if (socket.destroyed) return Promise.reject(new Error('SMTP connection closed'));
  return new Promise((resolve, reject) => {
    let buffer = '';
    function cleanup() {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    }
    function onError(error) {
      cleanup();
      reject(error);
    }
    function onClose() {
      onError(new Error('SMTP connection closed'));
    }
    function onData(chunk) {
      buffer += chunk.toString('utf8');
      const reply = /(?:^|\r\n)(\d{3}) [^\r\n]*\r\n/.exec(buffer);
      if (!reply) return;
      cleanup();
      const code = Number(reply[1]);
      if (expected.includes(code)) resolve();
      else reject(new Error(`SMTP returned ${code}`));
    }
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

/** @param {string} text 待编码的邮件内容或 SMTP AUTH LOGIN 字段。 */
function base64(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

/** @param {string} subject 邮件主题，按完整 Unicode 字符分段编码。 */
function encodeSubject(subject) {
  // 42 字节编码后最多 56 个字符，连同 MIME 标记和 Subject: 前缀不超过 78 列。
  const words = [];
  let word = '';
  let bytes = 0;
  for (const char of subject) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 42) {
      words.push(word);
      word = '';
      bytes = 0;
    }
    word += char;
    bytes += size;
  }
  words.push(word);
  return words.map((part) => `=?UTF-8?B?${base64(part)}?=`).join('\r\n ');
}

/** @param {{from:string,to:string[],subject:string,text:string}} options SMTP DATA 内容。 */
function mailData({ from, to, subject, text }) {
  const body = base64(text)
    .match(/.{1,76}/g)
    .join('\r\n');
  return [
    `From: <${from}>`,
    `To: ${to.map((recipient) => `<${recipient}>`).join(', ')}`,
    `Subject: ${encodeSubject(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '.',
  ].join('\r\n');
}

/** @param {object} options 只在当前投递期间使用的 QQ SMTP 配置和邮件。 */
async function sendViaQqSmtp(options) {
  const socket = connect({
    host: SMTP_HOST,
    port: 465,
    servername: SMTP_HOST,
    signal: AbortSignal.timeout(SMTP_TIMEOUT_MS),
  });
  // DATA 已获确认后的 QUIT 关闭属于会话收尾，连接错误不会撤销投递结果。
  socket.on('error', () => {});
  async function command(line, ...expected) {
    const reply = expectReply(socket, expected);
    socket.write(`${line}\r\n`);
    await reply;
  }
  try {
    await expectReply(socket, [220]);
    await command('EHLO localhost', 250);
    await command('AUTH LOGIN', 334);
    await command(base64(options.from), 334);
    await command(base64(options.smtpAuthCode), 235);
    await command(`MAIL FROM:<${options.from}>`, 250);
    for (const to of options.to) await command(`RCPT TO:<${to}>`, 250, 251);
    await command('DATA', 354);
    await command(mailData(options), 250);
    socket.end('QUIT\r\n');
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

/** @param {import('node:http').IncomingMessage} request 来自扩展后台的本机 HTTP 请求。 */
async function readBody(request) {
  request.setEncoding('utf8');
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new Error('Request body too large');
  }
  return JSON.parse(body);
}

/** @param {{sendMail?:function(object):Promise<void>}} [options] 邮件传输实现。 */
export function createQqMailGateway({ sendMail = sendViaQqSmtp } = {}) {
  const recent = new Set();
  const sending = new Map();

  async function deliver(key, options) {
    if (key && recent.has(key)) return 'duplicate';
    if (key && sending.has(key)) {
      await sending.get(key);
      return 'duplicate';
    }
    const task = Promise.resolve().then(() => sendMail(options));
    if (key) sending.set(key, task);
    try {
      await task;
      if (key) {
        recent.add(key);
        if (recent.size > RECENT_EVENT_LIMIT) recent.delete(recent.values().next().value);
      }
      return 'sent';
    } finally {
      if (key) sending.delete(key);
    }
  }

  return createServer({ requestTimeout: 10_000 }, async (request, response) => {
    const reply = (code, status) => {
      response.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ service: MAIL_SERVICE, status }));
    };
    if (request.headers[MAIL_HEADER] !== '1') return reply(404, 'not-found');
    if (request.method === 'GET' && request.url === '/health') return reply(200, 'online');
    if (request.method !== 'POST' || request.url !== '/send-email') return reply(404, 'not-found');

    let options;
    let key;
    try {
      const body = await readBody(request);
      const { subject, text, eventId } = body;
      if (
        typeof subject !== 'string' ||
        !subject.trim() ||
        typeof text !== 'string' ||
        !text.trim()
      ) {
        return reply(400, 'bad-request');
      }
      options = { ...normalizeMailSettings(body), subject, text };
      if (typeof eventId === 'string' && eventId) {
        key = JSON.stringify([
          options.from.toLowerCase(),
          options.to.map((to) => to.toLowerCase()).sort(),
          eventId,
        ]);
      }
    } catch (error) {
      return reply(400, 'bad-request');
    }
    try {
      reply(200, await deliver(key, options));
    } catch (error) {
      reply(502, 'smtp-failed');
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const native = process.argv[2] === '--native';
  const server = createQqMailGateway();

  function nativeStatus(status) {
    const body = Buffer.from(JSON.stringify({ service: MAIL_SERVICE, status }));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    process.stdout.write(Buffer.concat([header, body]));
  }

  if (native) {
    // Chrome 断开 Native Messaging 连接时收掉它启动的网关。
    process.stdin.once('end', () => server.close());
    process.stdin.resume();
  }
  server.on('error', (error) => {
    if (native) {
      nativeStatus(error.code === 'EADDRINUSE' ? 'port-in-use' : 'start-failed');
      process.stdin.pause();
    } else {
      console.error(`QQ 邮件网关启动失败（${error.code || 'unknown'}）`);
    }
    process.exitCode = 1;
  });
  server.listen(MAIL_PORT, '127.0.0.1', () => {
    if (native) nativeStatus('online');
    else console.info(`QQ 邮件网关已就绪 ${MAIL_GATEWAY}`);
  });
}
