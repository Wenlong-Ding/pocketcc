import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  claimWechatEvent,
  retryWechatDelivery,
} from '../../extension/src/activity-wechat-delivery.js';
import { createWechatSender } from '../../extension/src/wechat.js';

const credentials = {
  appId: 'wx0123456789abcdef',
  appSecret: '0123456789abcdef0123456789abcdef',
};

function notification(now = Date.now()) {
  return {
    ...credentials,
    uid: '101',
    to: ['receiver-a', 'receiver-b'],
    templateId: 'parade-template',
    text: '测试消息',
    eventId: 'parade-1',
    deadline: now + 30_000,
  };
}

test('公众号等待保存历史时已过期，后续推送仍可声明同一事件', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const stored = {};
  const browser = {
    storage: {
      session: {
        get: async () => stored,
        set: async (value) => {
          Object.assign(stored, value);
          t.mock.timers.tick(2);
        },
      },
    },
  };

  assert.equal(await claimWechatEvent(browser, '101', 'event', now + 1), 'expired');
  assert.deepEqual(Object.values(stored), [[]]);
  const freshDeadline = Date.now() + 30_000;
  assert.equal(await claimWechatEvent(browser, '101', 'event', freshDeadline), 'claimed');
  assert.equal(await claimWechatEvent(browser, '101', 'event', freshDeadline), 'duplicate');
});

test('公众号直连按角色和接收人去重，部分失败时只补发失败的 OpenID', async () => {
  const attempts = [];
  let denied = true;
  const send = createWechatSender(async (url, options) => {
    assert.equal(url.origin, 'https://api.weixin.qq.com');
    if (url.pathname === '/cgi-bin/token') {
      return Response.json({ access_token: 'token', expires_in: 7200 });
    }
    assert.equal(url.pathname, '/cgi-bin/message/template/send');
    const { touser } = JSON.parse(options.body);
    attempts.push(touser);
    return Response.json({
      errcode: denied && touser === 'receiver-b' ? 43004 : 0,
      errmsg: '不向界面返回的微信诊断内容',
    });
  });
  const payload = notification();
  assert.deepEqual(await send({ ...payload, to: [...payload.to, 'receiver-a'] }), {
    status: 'wechat-partial',
    errorCode: 43004,
  });
  denied = false;
  assert.deepEqual(await send(payload), { status: 'sent' });
  assert.deepEqual(await send(payload), { status: 'duplicate' });
  assert.deepEqual(await send({ ...payload, uid: '202' }), { status: 'sent' });
  assert.deepEqual(attempts, [
    'receiver-a',
    'receiver-b',
    'receiver-b',
    'receiver-a',
    'receiver-b',
  ]);
});

test('公众号首发已受理但响应超时时，重试沿用微信防重入 ID', async () => {
  const ids = [];
  const send = createWechatSender(async (url, options) => {
    if (url.pathname === '/cgi-bin/token') {
      return Response.json({ access_token: 'token', expires_in: 7200 });
    }
    ids.push(JSON.parse(options.body).client_msg_id);
    if (ids.length === 1) throw new DOMException('Response timed out', 'TimeoutError');
    return Response.json({ errcode: 0, msgid: 1 });
  });
  const payload = { ...notification(), to: ['receiver-a'] };
  const result = await retryWechatDelivery(() => send(payload), payload.deadline);
  assert.deepEqual(result, { status: 'sent' });
  assert.equal(ids.length, 2);
  assert.match(ids[0], /^[0-9a-f]{32}$/);
  assert.equal(ids[0], ids[1]);

  for (const change of [
    { eventId: 'parade-2' },
    { uid: '202' },
    { appId: 'wx1111111111111111' },
    { templateId: 'titan-template' },
    { eventId: crypto.randomUUID() },
    { eventId: crypto.randomUUID() },
  ]) {
    assert.deepEqual(await send({ ...payload, ...change }), { status: 'sent' });
  }
  assert.equal(new Set(ids).size, 7);
});

test('并发公众号发送共用令牌，拒绝旧令牌后由上游控制重试', async () => {
  let tokenRequests = 0;
  const sends = [];
  const send = createWechatSender(async (url, options) => {
    assert.equal(url.origin, 'https://api.weixin.qq.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    if (url.pathname === '/cgi-bin/token') {
      assert.equal(url.searchParams.get('grant_type'), 'client_credential');
      assert.equal(url.searchParams.get('appid'), credentials.appId);
      assert.equal(url.searchParams.get('secret'), credentials.appSecret);
      return Response.json({ access_token: `token-${++tokenRequests}`, expires_in: 7200 });
    }
    assert.equal(url.pathname, '/cgi-bin/message/template/send');
    assert.equal(options.method, 'POST');
    const token = url.searchParams.get('access_token');
    sends.push([token, JSON.parse(options.body)]);
    return Response.json({ errcode: token === 'token-1' ? 42001 : 0 });
  });
  const payload = { ...notification(), templateId: 'titan-template' };
  assert.deepEqual(await send(payload), { status: 'wechat-failed', errorCode: 42001 });
  assert.equal(tokenRequests, 1);
  assert.equal(sends.length, 2);

  assert.deepEqual(await send(payload), { status: 'sent' });
  assert.equal(tokenRequests, 2);
  assert.equal(sends.length, 4);
  const messages = sends.filter(([token]) => token === 'token-2').map(([, body]) => body);
  const clientMessageId = messages[0].client_msg_id;
  assert.match(clientMessageId, /^[0-9a-f]{32}$/);
  assert.deepEqual(
    messages.sort((a, b) => a.touser.localeCompare(b.touser)),
    payload.to.map((touser) => ({
      touser,
      template_id: 'titan-template',
      appid: credentials.appId,
      client_msg_id: clientMessageId,
      data: { msg: { value: '测试消息' } },
    })),
  );
});

test('后台重启从扩展会话重用访问令牌，明确失效后换取新令牌', async () => {
  const storage = {};
  const session = {
    get: async (key) => ({ [key]: storage[key] }),
    set: async (entries) => Object.assign(storage, entries),
    remove: async (key) => {
      delete storage[key];
    },
  };
  let tokenRequests = 0;
  let acceptedToken = 'token-1';
  const request = async (url) => {
    if (url.pathname === '/cgi-bin/token') {
      return Response.json({ access_token: `token-${++tokenRequests}`, expires_in: 7200 });
    }
    return Response.json({
      errcode: url.searchParams.get('access_token') === acceptedToken ? 0 : 40014,
    });
  };
  const payload = { ...notification(), to: ['receiver-a'] };
  const first = createWechatSender(request, { session });
  assert.deepEqual(await first(payload), { status: 'sent' });
  assert.ok(!JSON.stringify(storage).includes(credentials.appSecret));

  const restarted = createWechatSender(request, { session });
  assert.deepEqual(await restarted({ ...payload, eventId: 'parade-2' }), { status: 'sent' });
  assert.equal(tokenRequests, 1);

  acceptedToken = 'token-2';
  const third = { ...payload, eventId: 'parade-3' };
  assert.deepEqual(await restarted(third), { status: 'wechat-failed', errorCode: 40014 });
  assert.deepEqual(await restarted(third), { status: 'sent' });
  assert.equal(tokenRequests, 2);
});

test('超过时限就停止，取到令牌时已过期也不提交模板消息', async () => {
  let now = 1000;
  const paths = [];
  const send = createWechatSender(
    async (url) => {
      paths.push(url.pathname);
      now = 2000;
      return Response.json({ access_token: 'token', expires_in: 7200 });
    },
    { now: () => now },
  );
  const payload = { ...notification(now), deadline: 2000 };
  assert.deepEqual(await send({ ...payload, deadline: now }), { status: 'expired' });
  assert.deepEqual(await send(payload), { status: 'expired' });
  assert.deepEqual(paths, ['/cgi-bin/token']);
});
