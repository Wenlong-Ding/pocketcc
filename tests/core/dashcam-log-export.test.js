// 面板日志导出直达 dashcam 的请求-应答协议单测：op/端口归一/回执 resolve/reject。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const sent = [];
const listeners = [];
globalThis.window = {
  addEventListener(type, fn) {
    if (type === 'message') listeners.push(fn);
  },
  postMessage(msg) {
    sent.push(msg);
  },
};

const { NS } = await import('../../extension/src/core/constants.js');
const { saveLogToDashcam } = await import('../../extension/src/core/dashcam-log-export.js');

function reply(data) {
  for (const fn of listeners) fn({ source: globalThis.window, data });
}

test('日志导出请求经 bridge 发送并按 id 等待回执', async () => {
  const name = 'pocketcc-log-12345-20261219-080509.ndjson';
  const body = '{"msg":"a"}\n';
  const p = saveLogToDashcam({ name, ndjson: body, port: 7391 });
  assert.equal(sent.length, 1);
  const req = sent[0];
  assert.equal(req.__ns, NS);
  assert.equal(req.dir, 'main->bridge');
  assert.equal(req.op, 'dashcam-log-export');
  assert.equal(req.port, 7391);
  assert.equal(req.name, name);
  assert.equal(req.ndjson, body);
  reply({
    __ns: NS,
    dir: 'bridge->main',
    id: req.id,
    result: { file: name, out: 'store', bytes: 13 },
  });
  assert.deepEqual(await p, { file: name, out: 'store', bytes: 13 });
});

test('日志导出失败回执转为 reject，非法端口回落 7391', async () => {
  const p = saveLogToDashcam({
    name: 'pocketcc-log-anon-20261219-080509.ndjson',
    ndjson: '{"msg":"x"}\n',
    port: 'bad',
  });
  const req = sent[1];
  assert.equal(req.port, 7391);
  reply({
    __ns: NS,
    dir: 'bridge->main',
    id: req.id,
    error: 'extension context invalidated',
  });
  await assert.rejects(p, /extension context invalidated/);
});
