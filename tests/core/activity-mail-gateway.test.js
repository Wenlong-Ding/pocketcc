import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  MAIL_MESSAGE,
  MAIL_OPEN_SETTINGS_OP,
  MAIL_RECIPIENTS_IMPORT_OP,
  MAIL_SEND_OP,
  MAIL_SETTINGS_EXPORT_OP,
  NOTIFICATION_SETTINGS_IMPORT_OP,
  WECHAT_SEND_OP,
  WECHAT_SETTINGS_IMPORT_OP,
  WECHAT_SETTINGS_RESTORED_MESSAGE,
} from '../../extension/mail-gateway/contract.mjs';

const settingsUrl = 'chrome-extension://pocketcc/mail-gateway/settings.html';
const settingsHome = { id: 'pocketcc', url: settingsUrl, frameId: 0 };
const settingsPage = { ...settingsHome, url: `${settingsUrl}?uid=101` };
const secondSettingsPage = { ...settingsHome, url: `${settingsUrl}?uid=202` };
const embeddedSettingsPage = {
  ...settingsHome,
  url: `${settingsUrl}?embed=1`,
  frameId: 1,
  tab: { id: 1 },
};
const gamePage = {
  id: 'pocketcc',
  url: 'https://warh5.rivergame.net/',
  frameId: 0,
  tab: { id: 1 },
};
const secondGamePage = { ...gamePage, tab: { id: 2 } };
const settings = {
  from: '100000@qq.com',
  smtpAuthCode: 'testauthorization',
  to: 'receiver@example.test',
};
const sendTitan = { action: 'send', kind: 'titan', uid: '101' };

async function enableMail(handle, page = settingsPage) {
  assert.equal((await handle({ action: 'mail-enabled', enabled: true }, page)).status, 'saved');
}

const scripting = {
  async executeScript({ target, world, func }) {
    assert.equal(world, 'MAIN');
    assert.equal(typeof func, 'function');
    return [{ frameId: 0, result: { 1: '101', 2: '202' }[target.tabId] }];
  },
};

async function createDelivery(
  t,
  sendMail,
  stored = {},
  { sendWechat, vault, gatewayOffline, gatewayRequests, sessionStore } = {},
) {
  const { createQqMailGateway } = await import('../../extension/mail-gateway/server.mjs');
  const { handleActivityMail } = await import('../../extension/src/mail-background.js');
  const server = createQqMailGateway({ sendMail });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const browser = {
    runtime: { id: 'pocketcc', getURL: (path) => `chrome-extension://pocketcc/${path}` },
    permissions: { contains: async () => false },
    scripting,
    storage: {
      local: {
        get: async (key) => ({ [key]: structuredClone(stored[key]) }),
        set: async (data) => Object.assign(stored, structuredClone(data)),
        remove: async (key) => {
          delete stored[key];
        },
      },
      session: sessionStore && {
        get: async (key) => ({ [key]: structuredClone(sessionStore[key]) }),
        set: async (data) => Object.assign(sessionStore, structuredClone(data)),
      },
    },
  };
  const request = async (url, options) => {
    const target = new URL(url);
    assert.equal(options.redirect, 'error');
    if (target.origin === 'https://api.weixin.qq.com') {
      if (target.pathname === '/cgi-bin/token') {
        assert.equal(target.searchParams.get('grant_type'), 'client_credential');
        assert.equal(target.searchParams.get('appid'), wechatPreferences.appId);
        assert.equal(target.searchParams.get('secret'), wechatPreferences.appSecret);
        return Response.json({ access_token: 'test-wechat-token', expires_in: 7200 });
      }
      assert.equal(target.pathname, '/cgi-bin/message/template/send');
      assert.equal(target.searchParams.get('access_token'), 'test-wechat-token');
      assert.equal(options.method, 'POST');
      try {
        await sendWechat?.(JSON.parse(options.body));
      } catch (error) {
        if (error.wechatCode) return Response.json({ errcode: error.wechatCode });
        throw error;
      }
      return Response.json({ errcode: 0 });
    }
    assert.equal(target.origin, 'http://127.0.0.1:17879');
    assert.ok(['/health', '/send-email'].includes(target.pathname));
    gatewayRequests?.push(target.pathname);
    if (gatewayOffline) throw new Error('SMTP gateway is offline');
    if (target.pathname === '/send-email') {
      assert.deepEqual(Object.keys(JSON.parse(options.body)).sort(), [
        'eventId',
        'from',
        'smtpAuthCode',
        'subject',
        'text',
        'to',
      ]);
    }
    return fetch(`http://127.0.0.1:${server.address().port}${target.pathname}`, options);
  };
  return (message, sender) => handleActivityMail(message, sender, browser, request, vault);
}

const wechatPreferences = {
  enabled: false,
  appId: 'wx0123456789abcdef',
  appSecret: '1234567890abcdeffedcba0987654321',
  paradeTemplateId: 'parade-template',
  titanTemplateId: 'titan-template',
  recipients: [
    { openId: 'checked-user', enabled: true },
    { openId: 'unchecked-user', enabled: false },
  ],
};

function fakeVault() {
  let sequence = 0;
  const values = new Map();
  return {
    async encryptWechatSecret(value, uid, appId) {
      const id = ++sequence;
      values.set(id, { value, uid, appId });
      return { id };
    },
    async decryptWechatSecret(record, uid, appId) {
      const entry = values.get(record.id);
      assert.equal(entry.uid, uid);
      assert.equal(entry.appId, appId);
      return entry.value;
    },
  };
}

test('公众号配置按角色保存，测试使用已保存的模板、勾选的 OpenID 和密文授权', async (t) => {
  const { ACTIVITY_WECHAT_ACCOUNTS_KEY } = await import('../../extension/src/core/constants.js');
  const delivered = [];
  const stored = {};
  const handle = await createDelivery(t, () => {}, stored, {
    sendWechat: (options) => delivered.push(options),
    vault: fakeVault(),
  });
  const save = { action: 'wechat-save', uid: '101', revision: null, settings: wechatPreferences };
  assert.equal((await handle(save, gamePage)).status, 'forbidden');
  assert.equal((await handle(save, secondSettingsPage)).status, 'account-unavailable');
  const firstSave = await handle(save, embeddedSettingsPage);
  assert.equal(firstSave.status, 'saved');
  assert.equal(typeof firstSave.revision, 'string');
  const entry = stored[ACTIVITY_WECHAT_ACCOUNTS_KEY]['101'];
  assert.deepEqual(entry.encryptedAppSecret, { id: 1 });
  assert.ok(!JSON.stringify(stored).includes(wechatPreferences.appSecret));
  const preferences = { ...wechatPreferences };
  delete preferences.appSecret;
  assert.deepEqual(await handle({ action: 'wechat-load' }, embeddedSettingsPage), {
    uid: '101',
    hasAppSecret: true,
    ...preferences,
    revision: firstSave.revision,
  });
  const second = await handle({ action: 'wechat-load' }, secondSettingsPage);
  assert.equal(second.uid, '202');
  assert.equal(second.hasAppSecret, false);
  assert.deepEqual(second.recipients, []);

  const secondSave = await handle({ ...save, revision: firstSave.revision }, settingsPage);
  assert.equal(secondSave.status, 'saved');
  assert.equal(
    (
      await handle(
        {
          ...save,
          revision: secondSave.revision,
          settings: { ...preferences, appId: 'wx1111111111111111' },
        },
        settingsPage,
      )
    ).status,
    'invalid-settings',
  );
  const latestSave = await handle(
    { ...save, revision: secondSave.revision, settings: preferences },
    settingsPage,
  );
  assert.equal(latestSave.status, 'saved');
  assert.deepEqual(stored[ACTIVITY_WECHAT_ACCOUNTS_KEY]['101'].encryptedAppSecret, { id: 2 });

  const testMessage = {
    action: 'wechat-test',
    uid: '101',
    kind: 'parade',
    revision: latestSave.revision,
  };
  assert.equal((await handle(testMessage, gamePage)).status, 'forbidden');
  assert.equal(
    (await handle({ ...testMessage, uid: '202' }, embeddedSettingsPage)).status,
    'account-unavailable',
  );
  assert.equal(
    (
      await handle(
        { ...testMessage, appSecret: '', to: ['other'], templateId: 'other', text: 'other' },
        embeddedSettingsPage,
      )
    ).status,
    'sent',
  );
  assert.equal((await handle({ ...testMessage, kind: 'titan' }, settingsPage)).status, 'sent');
  assert.deepEqual(
    delivered.map(({ client_msg_id, ...payload }) => {
      assert.match(client_msg_id, /^[0-9a-f]{32}$/);
      return payload;
    }),
    [wechatPreferences.paradeTemplateId, wechatPreferences.titanTemplateId].map((templateId) => ({
      appid: wechatPreferences.appId,
      template_id: templateId,
      touser: 'checked-user',
      data: { msg: { value: '测试消息' } },
    })),
  );

  assert.equal(
    (
      await handle(
        { action: 'wechat-clear', uid: '101', revision: latestSave.revision },
        settingsPage,
      )
    ).status,
    'cleared',
  );
  assert.equal((await handle(testMessage, settingsPage)).status, 'wechat-settings-changed');
  assert.deepEqual(await handle({ action: 'backup-export', uid: '101' }, gamePage), {
    status: 'ready',
  });
});

test('公众号测试要求页面显示的配置版本，仍支持旧配置', async (t) => {
  const { ACTIVITY_WECHAT_ACCOUNTS_KEY } = await import('../../extension/src/core/constants.js');
  const delivered = [];
  const stored = {};
  const handle = await createDelivery(t, () => {}, stored, {
    sendWechat: (options) => delivered.push(options),
    vault: fakeVault(),
  });
  const save = { action: 'wechat-save', uid: '101', revision: null, settings: wechatPreferences };
  await handle(save, settingsPage);
  delete stored[ACTIVITY_WECHAT_ACCOUNTS_KEY]['101'].revision;
  const oldView = await handle({ action: 'wechat-load' }, embeddedSettingsPage);
  assert.equal(oldView.revision, null);
  const testMessage = {
    action: 'wechat-test',
    uid: '101',
    kind: 'parade',
    revision: oldView.revision,
  };
  assert.equal((await handle(testMessage, embeddedSettingsPage)).status, 'sent');

  const changed = {
    ...wechatPreferences,
    paradeTemplateId: 'new-parade-template',
    recipients: [{ openId: 'new-recipient', enabled: true }],
  };
  await handle({ ...save, settings: changed }, settingsPage);
  assert.equal((await handle(testMessage, embeddedSettingsPage)).status, 'wechat-settings-changed');
  assert.equal(delivered.length, 1);

  const refreshed = await handle({ action: 'wechat-load' }, embeddedSettingsPage);
  assert.equal(refreshed.paradeTemplateId, changed.paradeTemplateId);
  assert.deepEqual(refreshed.recipients, changed.recipients);
  const retest = { ...testMessage, revision: refreshed.revision };
  assert.equal((await handle(retest, embeddedSettingsPage)).status, 'sent');
  assert.equal(delivered[1].template_id, changed.paradeTemplateId);
  assert.equal(delivered[1].touser, changed.recipients[0].openId);
});

test('公众号保存、清空均拒绝旧配置页，清空后允许当前页面再次保存', async (t) => {
  const handle = await createDelivery(t, () => {}, {}, { vault: fakeVault() });
  const draft = { action: 'wechat-save', uid: '101', settings: wechatPreferences };
  const load = { action: 'wechat-load' };
  const original = await handle(load, settingsPage);
  const firstSave = await handle({ ...draft, revision: original.revision }, settingsPage);
  const recipients = [{ openId: 'new-recipient', enabled: true }];
  const newSave = await handle(
    { ...draft, revision: firstSave.revision, settings: { ...wechatPreferences, recipients } },
    embeddedSettingsPage,
  );
  const clear = { action: 'wechat-clear', uid: '101' };
  for (const action of [draft, clear]) {
    assert.deepEqual(await handle({ ...action, revision: firstSave.revision }, settingsPage), {
      status: 'wechat-settings-changed',
    });
  }
  assert.deepEqual((await handle(load, settingsPage)).recipients, recipients);

  const cleared = await handle({ ...clear, revision: newSave.revision }, embeddedSettingsPage);
  assert.equal(cleared.status, 'cleared');
  assert.notEqual(cleared.revision, newSave.revision);
  assert.equal((await handle(load, settingsPage)).hasAppSecret, false);
  assert.deepEqual(await handle({ ...draft, revision: original.revision }, settingsPage), {
    status: 'wechat-settings-changed',
  });
  assert.equal(
    (await handle({ ...draft, revision: cleared.revision }, embeddedSettingsPage)).status,
    'saved',
  );
});

test('活动邮件与公众号提醒各自投递，启用设置和投递失败互不影响', async (t) => {
  const mail = [];
  const wechat = [];
  let smtpFails = false;
  let wechatFails = false;
  const handle = await createDelivery(
    t,
    (options) => {
      if (smtpFails) throw new Error('SMTP unavailable');
      mail.push(options);
    },
    {},
    {
      sendWechat(options) {
        if (wechatFails)
          throw Object.assign(new Error('WeChat unavailable'), { wechatCode: 40037 });
        wechat.push(options);
      },
      vault: fakeVault(),
    },
  );
  await handle({ action: 'save', settings }, settingsPage);
  await enableMail(handle);
  const save = {
    action: 'wechat-save',
    uid: '101',
    revision: null,
    settings: { ...wechatPreferences },
  };
  const firstSave = await handle(save, settingsPage);
  assert.equal(firstSave.status, 'saved');
  assert.deepEqual(await handle(sendTitan, gamePage), { status: 'sent' });
  assert.equal(wechat.length, 0);

  save.settings.enabled = true;
  const { status, revision } = await handle(
    { ...save, revision: firstSave.revision },
    settingsPage,
  );
  assert.equal(status, 'saved');
  const parade = { ...sendTitan, kind: 'CHIP_BLESSING', eventId: 'same-card', serverId: 4251 };
  assert.deepEqual(await handle(parade, gamePage), { status: 'sent', wechatStatus: 'sent' });
  assert.deepEqual(await handle(parade, gamePage), {
    status: 'duplicate',
    wechatStatus: 'duplicate',
  });
  assert.equal(wechat[0].template_id, wechatPreferences.paradeTemplateId);
  assert.equal(wechat[0].data.msg.value, '[S4251] 收到新的花车空投 · 芯片祝福。');

  smtpFails = true;
  assert.deepEqual(await handle(sendTitan, gamePage), {
    status: 'smtp-failed',
    wechatStatus: 'sent',
  });
  assert.equal(wechat[1].template_id, wechatPreferences.titanTemplateId);
  smtpFails = false;
  wechatFails = true;
  assert.deepEqual(await handle(sendTitan, gamePage), {
    status: 'sent',
    wechatStatus: 'wechat-failed',
  });
  const testMessage = { action: 'wechat-test', uid: '101', kind: 'parade', revision };
  assert.deepEqual(await handle(testMessage, settingsPage), {
    status: 'wechat-failed',
    errorCode: 40037,
  });

  save.settings.recipients = [];
  assert.equal((await handle({ ...save, revision }, settingsPage)).status, 'saved');
  assert.deepEqual(await handle(sendTitan, gamePage), {
    status: 'sent',
    wechatStatus: 'no-enabled-recipients',
  });
  assert.equal(mail.length, 4);
  assert.equal(wechat.length, 2);
});

test('公众号设置与发送独立于本机邮件网关', async (t) => {
  const gatewayRequests = [];
  const handle = await createDelivery(
    t,
    () => {},
    {},
    {
      vault: fakeVault(),
      gatewayOffline: true,
      gatewayRequests,
    },
  );
  const { revision } = await handle(
    {
      action: 'wechat-save',
      uid: '101',
      revision: null,
      settings: { ...wechatPreferences, enabled: true },
    },
    settingsPage,
  );
  const testMessage = { action: 'wechat-test', uid: '101', kind: 'parade', revision };
  assert.equal((await handle(testMessage, settingsPage)).status, 'sent');
  assert.deepEqual(await handle(sendTitan, gamePage), {
    status: 'skipped',
    wechatStatus: 'sent',
  });
  assert.deepEqual(gatewayRequests, []);

  await handle({ action: 'save', settings }, settingsPage);
  await enableMail(handle);
  assert.deepEqual(await handle({ ...sendTitan, action: 'send-wechat' }, gamePage), {
    status: 'skipped',
    wechatStatus: 'sent',
  });
  assert.deepEqual(gatewayRequests, []);
  assert.deepEqual(await handle(sendTitan, gamePage), {
    status: 'gateway-unavailable',
    wechatStatus: 'sent',
  });
  assert.deepEqual(gatewayRequests, ['/health']);
});

test('公众号在 30 秒内失败只重试一次，邮件沿用原投递规则', async (t) => {
  const stored = {};
  const sessionStore = {};
  const vault = fakeVault();
  let sendAttempts = 0;
  const sendWechat = () => {
    sendAttempts += 1;
    if (sendAttempts !== 2) throw new Error('WeChat unavailable');
  };
  const mail = [];
  const handle = await createDelivery(t, (options) => mail.push(options), stored, {
    vault,
    sessionStore,
    sendWechat,
  });
  await handle({ action: 'save', settings }, settingsPage);
  await enableMail(handle);
  await handle(
    {
      action: 'wechat-save',
      uid: '101',
      revision: null,
      settings: { ...wechatPreferences, enabled: true },
    },
    settingsPage,
  );

  const recovered = { ...sendTitan, eventId: 'recovers' };
  assert.deepEqual(await handle(recovered, gamePage), { status: 'sent', wechatStatus: 'sent' });
  assert.equal(sendAttempts, 2);
  const failed = { ...sendTitan, eventId: 'always-fails' };
  assert.deepEqual(await handle(failed, gamePage), {
    status: 'sent',
    wechatStatus: 'wechat-failed',
  });
  assert.equal(sendAttempts, 4);
  assert.deepEqual(await handle(failed, gamePage), {
    status: 'duplicate',
    wechatStatus: 'duplicate',
  });
  assert.equal(sendAttempts, 4);
  const handleAfterRestart = await createDelivery(t, () => {}, stored, {
    vault,
    sessionStore,
    sendWechat,
  });
  assert.equal((await handleAfterRestart(failed, gamePage)).wechatStatus, 'duplicate');
  assert.equal(sendAttempts, 4);

  const expired = { ...sendTitan, eventId: 'expired', receivedAt: Date.now() - 31_000 };
  assert.deepEqual(await handle(expired, gamePage), { status: 'sent', wechatStatus: 'expired' });
  assert.equal(sendAttempts, 4);
  assert.equal(mail.length, 3);
});

test('公众号首发等到过期后不会重试，邮件正常投递', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let attempts = 0;
  const handle = await createDelivery(
    t,
    () => {},
    {},
    {
      vault: fakeVault(),
      sendWechat() {
        attempts += 1;
        t.mock.timers.tick(31_000);
        throw new Error('WeChat unavailable');
      },
    },
  );
  await handle({ action: 'save', settings }, settingsPage);
  await enableMail(handle);
  await handle(
    {
      action: 'wechat-save',
      uid: '101',
      revision: null,
      settings: { ...wechatPreferences, enabled: true },
    },
    settingsPage,
  );
  assert.deepEqual(await handle(sendTitan, gamePage), { status: 'sent', wechatStatus: 'expired' });
  assert.equal(attempts, 1);
});

test('过期或未能解密的公众号请求不拦截同一活动后续有效推送', async (t) => {
  const attempts = [];
  const vault = fakeVault();
  const decrypt = vault.decryptWechatSecret;
  let decryptUnavailable = true;
  let decrypts = 0;
  vault.decryptWechatSecret = (...args) => {
    decrypts += 1;
    if (decryptUnavailable) throw new Error('Local secret temporarily unavailable');
    return decrypt(...args);
  };
  const handle = await createDelivery(
    t,
    () => {},
    {},
    {
      vault,
      sessionStore: {},
      sendWechat: (payload) => attempts.push(payload),
    },
  );
  await handle(
    {
      action: 'wechat-save',
      uid: '101',
      revision: null,
      settings: { ...wechatPreferences, enabled: true },
    },
    settingsPage,
  );

  const event = { ...sendTitan, action: 'send-wechat', eventId: 'same-event' };
  const expired = { ...event, receivedAt: Date.now() - 31_000 };
  assert.equal((await handle(expired, gamePage)).wechatStatus, 'expired');
  assert.equal(decrypts, 0);
  assert.equal((await handle(event, gamePage)).wechatStatus, 'wechat-secret-unavailable');
  assert.equal(attempts.length, 0);
  decryptUnavailable = false;

  const concurrent = await Promise.all([handle(event, gamePage), handle(event, gamePage)]);
  assert.deepEqual(concurrent.map(({ wechatStatus }) => wechatStatus).sort(), [
    'duplicate',
    'sent',
  ]);
  assert.equal(attempts.length, 1);
});

test('公众号测试重试同一次点击的失败接收人，重新点击可再发', async (t) => {
  const attempts = [];
  const handle = await createDelivery(
    t,
    () => {},
    {},
    {
      vault: fakeVault(),
      sendWechat({ touser: to }) {
        const firstAttempt = !attempts.includes(to);
        attempts.push(to);
        if (firstAttempt && to === 'second-user') throw new Error('WeChat unavailable');
      },
    },
  );
  const { revision } = await handle(
    {
      action: 'wechat-save',
      uid: '101',
      revision: null,
      settings: {
        ...wechatPreferences,
        recipients: [wechatPreferences.recipients[0], { openId: 'second-user', enabled: true }],
      },
    },
    settingsPage,
  );
  const message = { action: 'wechat-test', uid: '101', kind: 'parade', revision };
  assert.equal((await handle(message, settingsPage)).status, 'sent');
  assert.equal((await handle(message, settingsPage)).status, 'sent');
  assert.equal(attempts.filter((to) => to === 'second-user').length, 3);
  assert.equal(attempts.filter((to) => to === 'checked-user').length, 2);
});

test('设置页保存 QQ 邮箱，游戏事件通过本机接口发送到配置的收件人', async (t) => {
  const delivered = [];
  const handle = await createDelivery(t, (options) => delivered.push(options));
  assert.equal((await handle(sendTitan, gamePage)).status, 'skipped');
  assert.equal((await handle({ action: 'save', settings }, gamePage)).status, 'forbidden');
  assert.equal((await handle({ action: 'save', settings }, settingsPage)).status, 'saved');
  assert.equal(
    (await handle({ action: 'mail-enabled', uid: '101', enabled: true }, gamePage)).status,
    'forbidden',
  );
  assert.equal((await handle(sendTitan, gamePage)).status, 'skipped');
  assert.equal(delivered.length, 0);
  await enableMail(handle);
  const view = await handle({ action: 'load' }, settingsPage);
  assert.equal(view.uid, '101');
  assert.equal(view.hasAuthCode, true);
  assert.equal(view.mailEnabled, true);
  assert.ok(!JSON.stringify(view).includes(settings.smtpAuthCode));
  const switchedSender = { ...settings, from: '200000@qq.com', smtpAuthCode: '' };
  assert.equal(
    (await handle({ action: 'save', settings: switchedSender }, settingsPage)).status,
    'invalid-settings',
  );
  assert.equal((await handle({ action: 'probe' }, settingsPage)).status, 'online');

  const result = await handle(
    {
      ...sendTitan,
      eventId: 'gift:7:12:1',
      serverId: 4251,
      to: 'substituted@example.test',
      text: 'raw game payload',
      url: 'https://example.test/',
    },
    gamePage,
  );
  assert.equal(result.status, 'sent');
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].from, settings.from);
  assert.equal(delivered[0].smtpAuthCode, settings.smtpAuthCode);
  assert.deepEqual(delivered[0].to, ['receiver@example.test']);
  assert.equal(delivered[0].subject, '[S4251] PocketCC 泰坦藏宝图');
  assert.ok(!JSON.stringify(delivered[0]).includes('raw game payload'));
  assert.ok(!JSON.stringify(delivered[0]).includes('gift:7:12:1'));
  assert.equal(
    (await handle({ action: 'mail-enabled', uid: '101', enabled: false }, embeddedSettingsPage))
      .status,
    'saved',
  );
  assert.equal((await handle(sendTitan, gamePage)).status, 'skipped');
  assert.equal(delivered.length, 1);
});

test('两个角色并发保存同一发件邮箱，分别发给各自勾选的收件人', async (t) => {
  const delivered = [];
  const handle = await createDelivery(t, (options) => delivered.push(options));
  const ignored = { email: 'unchecked@example.test', enabled: false };
  const alice = [{ email: 'alliance-a@example.test', enabled: true }, ignored];
  const bob = [ignored, { email: 'alliance-b@example.test', enabled: true }];
  const results = await Promise.all([
    handle(
      { action: 'save', uid: '101', settings: { ...settings, recipients: alice } },
      embeddedSettingsPage,
    ),
    handle({ action: 'save', settings: { ...settings, recipients: bob } }, secondSettingsPage),
  ]);
  assert.deepEqual(
    results.map(({ status }) => status),
    ['saved', 'saved'],
  );
  assert.deepEqual((await handle({ action: 'load' }, embeddedSettingsPage)).recipients, alice);
  assert.deepEqual((await handle({ action: 'load' }, secondSettingsPage)).recipients, bob);
  await enableMail(handle);
  await enableMail(handle, secondSettingsPage);

  const event = { ...sendTitan, eventId: 'same-box' };
  assert.equal((await handle(event, gamePage)).status, 'sent');
  assert.equal((await handle({ ...event, uid: '202' }, secondGamePage)).status, 'sent');
  assert.deepEqual(
    delivered.map(({ to }) => to),
    [['alliance-a@example.test'], ['alliance-b@example.test']],
  );
  assert.ok(delivered.every(({ from }) => from === settings.from));

  assert.equal((await handle({ ...event, uid: '202' }, gamePage)).status, 'account-unavailable');
  assert.equal(
    (await handle({ action: 'send', kind: 'titan' }, gamePage)).status,
    'account-unavailable',
  );
  assert.equal(
    (await handle({ action: 'clear', uid: '202' }, embeddedSettingsPage)).status,
    'account-unavailable',
  );
  assert.equal(
    (await handle({ action: 'clear', uid: '101' }, embeddedSettingsPage)).status,
    'cleared',
  );
  assert.equal((await handle(sendTitan, gamePage)).status, 'not-configured');
  assert.deepEqual((await handle({ action: 'load' }, secondSettingsPage)).recipients, bob);
  assert.equal(delivered.length, 2);
});

test('活动请求按角色共用额度，并在下一个窗口恢复', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const handle = await createDelivery(t, () => {}, {}, { vault: fakeVault(), gatewayOffline: true });
  for (let i = 0; i < 60; i += 1) {
    assert.equal((await handle(sendTitan, gamePage)).status, 'skipped');
  }
  await handle({ action: 'save', settings }, settingsPage);
  await enableMail(handle);
  await handle(
    {
      action: 'wechat-save',
      uid: '101',
      revision: null,
      settings: { ...wechatPreferences, enabled: true },
    },
    settingsPage,
  );
  for (let i = 0; i < 60; i += 1) {
    const event = { ...sendTitan, action: i % 2 ? 'send-wechat' : 'send' };
    assert.equal((await handle(event, gamePage)).wechatStatus, 'sent');
  }
  assert.deepEqual(await handle(sendTitan, gamePage), {
    status: 'rate-limited',
    wechatStatus: 'rate-limited',
  });
  assert.equal((await handle({ ...sendTitan, uid: '202' }, secondGamePage)).status, 'skipped');
  t.mock.timers.tick(60_000);
  assert.equal((await handle(sendTitan, gamePage)).wechatStatus, 'sent');
});

test('独立活动提醒页列出已录入角色及仅保存过邮件或公众号配置的角色', async (t) => {
  const { CRED_KEY, ACTIVITY_WECHAT_ACCOUNTS_KEY: wechatKey } =
    await import('../../extension/src/core/constants.js');
  const wechat = { ...wechatPreferences };
  delete wechat.appSecret;
  const handle = await createDelivery(t, () => {}, {
    [CRED_KEY]: {
      entries: { 101: { uid: '101', name: '主号', serverInfoToken: 'test-only-token' } },
    },
    [wechatKey]: { 101: wechat, 303: wechat },
  });
  await handle({ action: 'save', settings }, settingsPage);
  await handle({ action: 'save', settings }, secondSettingsPage);

  assert.deepEqual((await handle({ action: 'accounts' }, settingsHome)).accounts, [
    { uid: '101', name: '主号' },
    { uid: '202', name: '账号 202' },
    { uid: '303', name: '账号 303' },
  ]);
  await handle({ action: 'clear' }, secondSettingsPage);
  assert.deepEqual((await handle({ action: 'accounts' }, settingsHome)).accounts, [
    { uid: '101', name: '主号' },
    { uid: '303', name: '账号 303' },
  ]);
});

test('旧共享发件邮箱可以预填，但角色没有保存收件名单时不会发送', async (t) => {
  const { ACTIVITY_MAIL_CONFIG_KEY } = await import('../../extension/src/core/constants.js');
  const delivered = [];
  const handle = await createDelivery(t, (options) => delivered.push(options), {
    [ACTIVITY_MAIL_CONFIG_KEY]: settings,
    'pocketcc.u101.pocketcc.config': { 'pocketcc.feat.activityMail': { enabled: true } },
  });
  const account = await handle({ action: 'load' }, settingsPage);
  assert.equal(account.uid, '101');
  assert.equal(account.from, settings.from);
  assert.equal(account.hasAuthCode, true);
  assert.equal(account.mailEnabled, true);
  assert.deepEqual(account.recipients, []);
  assert.equal((await handle(sendTitan, gamePage)).status, 'not-configured');
  assert.equal((await handle({ action: 'load' }, settingsHome)).status, 'account-unavailable');
  assert.deepEqual(delivered, []);

  const recipient = 'new-recipient@example.test';
  const result = await handle(
    {
      action: 'save',
      settings: { from: account.from, recipients: [{ email: recipient, enabled: true }] },
    },
    settingsPage,
  );
  assert.equal(result.status, 'saved');
  assert.equal((await handle(sendTitan, gamePage)).status, 'sent');
  assert.deepEqual(
    delivered.map(({ to }) => to),
    [[recipient]],
  );
  assert.equal(delivered[0].smtpAuthCode, settings.smtpAuthCode);

  assert.equal((await handle({ action: 'clear' }, settingsPage)).status, 'cleared');
  const cleared = await handle({ action: 'load' }, settingsPage);
  assert.equal(cleared.from, '');
  assert.equal(cleared.hasAuthCode, false);
  assert.deepEqual(cleared.recipients, []);
  assert.equal(
    (
      await handle(
        { action: 'save', settings: { from: account.from, to: recipient } },
        settingsPage,
      )
    ).status,
    'invalid-settings',
  );
  assert.equal((await handle({ action: 'load' }, secondSettingsPage)).usesLegacySender, true);
  assert.equal((await handle(sendTitan, gamePage)).status, 'not-configured');
});

test('区号缺失或无效时按原标题投递活动邮件', async (t) => {
  const subjects = [];
  const handle = await createDelivery(t, ({ subject }) => subjects.push(subject));
  await handle({ action: 'save', settings }, settingsPage);
  await enableMail(handle);
  const event = { ...sendTitan, kind: 'CHIP_BLESSING' };
  assert.equal((await handle(event, gamePage)).status, 'sent');
  assert.equal((await handle({ ...event, serverId: 0 }, gamePage)).status, 'sent');
  assert.equal(
    (await handle({ ...event, serverId: '4251\r\nSubject: test' }, gamePage)).status,
    'sent',
  );
  assert.deepEqual(subjects, Array(3).fill('PocketCC 花车空投 · 芯片祝福'));
});

test('重复通知只发一次，SMTP 失败后的同一推送仍可投递', async (t) => {
  let sends = 0;
  const handle = await createDelivery(t, async () => {
    if (++sends === 1) throw new Error('SMTP unavailable');
  });
  await handle({ action: 'save', settings }, settingsPage);
  await enableMail(handle);
  const event = { ...sendTitan, kind: 'CHIP_BLESSING', eventId: 'same-card' };
  assert.equal((await handle(event, gamePage)).status, 'smtp-failed');
  const results = await Promise.all([handle(event, gamePage), handle(event, gamePage)]);
  assert.ok(results.every(({ status }) => status === 'sent' || status === 'duplicate'));
  assert.equal((await handle(event, gamePage)).status, 'duplicate');
  assert.equal(sends, 2);
  assert.equal((await handle({ ...event, eventId: 'new-card' }, gamePage)).status, 'sent');
  assert.equal(sends, 3);
});

test('只有扩展设置页可以启动网关，并发点击只启动一个本机进程', async () => {
  const { handleActivityMail } = await import('../../extension/src/mail-background.js');
  let started = false;
  const launches = [];
  const browser = {
    runtime: {
      id: 'pocketcc',
      getURL: (path) => `chrome-extension://pocketcc/${path}`,
      connectNative(name) {
        launches.push(name);
        return {
          onMessage: {
            addListener: (listener) =>
              setImmediate(() => {
                started = true;
                listener({ service: 'pocketcc-activity-mail', status: 'online' });
              }),
          },
          onDisconnect: { addListener() {} },
        };
      },
    },
    storage: { local: { get: async () => ({}) } },
  };
  const request = async () => {
    if (!started) throw new Error('Gateway offline');
    return Response.json({ service: 'pocketcc-activity-mail', status: 'online' });
  };
  const start = (sender) => handleActivityMail({ action: 'start' }, sender, browser, request);

  assert.equal((await start(gamePage)).status, 'forbidden');
  const results = await Promise.all([start(settingsHome), start(settingsPage)]);
  assert.deepEqual(results, [{ status: 'online' }, { status: 'online' }]);
  assert.deepEqual(launches, ['net.pocketcc.mail_gateway.pocketcc']);
  assert.equal((await start(settingsPage)).status, 'online');
  assert.equal(launches.length, 1);
});

test('打开设置时，设置页缺失会返回原因', async () => {
  const { handleActivityMail } = await import('../../extension/src/mail-background.js');
  const opened = [];
  const browser = {
    runtime: { id: 'pocketcc', getURL: (path) => `chrome-extension://pocketcc/${path}` },
    scripting,
    tabs: { create: async ({ url }) => opened.push(url) },
  };
  const open = (pageExists) =>
    handleActivityMail({ action: 'open', uid: '101' }, gamePage, browser, async (url) => {
      assert.equal(String(url).split('?')[0], settingsUrl);
      return new Response(null, { status: pageExists ? 200 : 404 });
    });
  assert.equal((await open(false)).status, 'settings-file-missing');
  assert.deepEqual(opened, []);
  assert.equal((await open(true)).status, 'opened');
  assert.deepEqual(opened, [settingsPage.url]);
});

test('游戏页存储代理保护邮箱配置，设置操作回传打开结果', async (t) => {
  assert.notEqual(MAIL_MESSAGE, 'pcc-activity-mail', '新版桥接应使用旧后台无法接收的消息类型');
  const { ACTIVITY_MAIL_ACCOUNTS_KEY, ACTIVITY_MAIL_CONFIG_KEY, ACTIVITY_WECHAT_ACCOUNTS_KEY, NS } =
    await import('../../extension/src/core/constants.js');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let receive;
  const posted = [];
  const forwarded = [];
  const reads = [];
  const blobKey = 'pocketcc.u101.pocketcc.config';
  const mailKey = 'pocketcc.feat.activityMail';
  const storage = { [blobKey]: { [mailKey]: { enabled: false } } };
  const recipient = { email: 'backup-recipient@example.test', enabled: false };
  const wechatSettings = { ...wechatPreferences };
  delete wechatSettings.appSecret;
  let includeWechat = false;
  const anchor = { click: t.mock.fn() };
  let backupBlob;
  t.mock.method(URL, 'createObjectURL', (blob) => {
    backupBlob = blob;
    return 'blob:private-backup';
  });
  globalThis.document = { createElement: () => anchor };
  globalThis.window = {
    addEventListener: (_type, listener) => {
      receive = listener;
    },
    postMessage: (reply) => posted.push(reply),
  };
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (payload) => {
        forwarded.push(payload);
        if (payload.action === 'backup-export') {
          return {
            status: 'ready',
            recipients: [recipient],
            mailEnabled: false,
            ...(includeWechat ? { wechatSettings } : {}),
          };
        }
        if (payload.eventId === 'wechat-only-box')
          return { status: 'skipped', wechatStatus: 'sent' };
        const opening = ['open', 'backup-import', 'backup-import-wechat'].includes(payload.action);
        return { status: opening ? 'opened' : 'sent' };
      },
    },
    storage: {
      local: {
        get: async (key) => {
          reads.push(key);
          return { [key]: key === blobKey ? storage[key] : true };
        },
        set: async (patch) => Object.assign(storage, patch),
      },
    },
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.chrome;
  });
  await import('../../extension/src/bridge.js');
  const pageMessage = (data) =>
    receive({ source: globalThis.window, data: { __ns: NS, dir: 'main->bridge', ...data } });

  await pageMessage({ op: 'get', id: 'public', key: 'pocketcc.u100.config' });
  await pageMessage({ op: 'get', id: 'private', key: ACTIVITY_MAIL_CONFIG_KEY });
  await pageMessage({ op: 'get', id: 'private-accounts', key: ACTIVITY_MAIL_ACCOUNTS_KEY });
  await pageMessage({ op: 'get', id: 'private-wechat', key: ACTIVITY_WECHAT_ACCOUNTS_KEY });
  await pageMessage({ op: 'get', id: 'private-array', key: [ACTIVITY_MAIL_CONFIG_KEY] });
  assert.deepEqual(reads, ['pocketcc.u100.config']);
  assert.equal(posted.find((entry) => entry.id === 'public').result, true);
  assert.ok(!JSON.stringify(posted).includes(settings.smtpAuthCode));
  await pageMessage({
    op: 'set',
    key: blobKey,
    value: { [mailKey]: { enabled: true }, 'pocketcc.feat.other': { enabled: true } },
  });
  assert.deepEqual(storage[blobKey], {
    [mailKey]: { enabled: false },
    'pocketcc.feat.other': { enabled: true },
  });
  await pageMessage({ op: 'remove', key: blobKey });
  assert.deepEqual(storage[blobKey], { [mailKey]: { enabled: false } });

  for (const op of [
    'activity-mail-send',
    'activity-mail-settings',
    'activity-mail-settings-frame',
  ]) {
    await pageMessage({ op, id: op, kind: 'titan' });
    assert.ok(posted.find((entry) => entry.id === op)?.error);
  }
  assert.deepEqual(forwarded, []);

  await pageMessage({
    op: MAIL_SEND_OP,
    uid: '101',
    kind: 'titan',
    eventId: 'a-new-box',
    serverId: 4251,
    receivedAt: 1_800_000_000_000,
    settings,
    url: 'https://example.test/',
  });
  assert.deepEqual(forwarded, [
    {
      type: MAIL_MESSAGE,
      action: 'send',
      uid: '101',
      kind: 'titan',
      eventId: 'a-new-box',
      serverId: 4251,
      receivedAt: 1_800_000_000_000,
    },
  ]);
  await pageMessage({ op: MAIL_OPEN_SETTINGS_OP, uid: '101', id: 'open-settings' });
  assert.equal(posted.find((entry) => entry.id === 'open-settings')?.status, 'opened');
  assert.equal(forwarded[1].uid, '101');
  await pageMessage({
    op: WECHAT_SEND_OP,
    uid: '101',
    kind: 'titan',
    eventId: 'wechat-only-box',
    receivedAt: 1_800_000_000_001,
  });
  assert.equal(forwarded.at(-1).action, 'send');
  assert.equal(forwarded.at(-1).eventId, 'wechat-only-box');
  assert.equal(forwarded.at(-1).receivedAt, 1_800_000_000_001);
  assert.equal(posted.at(-1).status, 'skipped');
  assert.equal(posted.at(-1).wechatStatus, 'sent');

  const envelope = {
    kind: 'pocketcc.settings',
    schema: 1,
    uid: '101',
    exportedAt: '2026-12-22T00:00:00.000Z',
    settings: { [mailKey]: { enabled: true } },
    mailRecipients: [{ email: 'old@example.test', enabled: true }],
  };
  await pageMessage({ op: MAIL_SETTINGS_EXPORT_OP, id: 'export-settings', uid: '101', envelope });
  assert.deepEqual(JSON.parse(await backupBlob.text()), {
    ...envelope,
    settings: { [mailKey]: { enabled: false } },
    mailRecipients: [recipient],
  });
  assert.equal(anchor.click.mock.callCount(), 1);
  assert.match(anchor.download, /^pocketcc-101-\d{8}-\d{6}\.json$/);
  assert.equal(posted.find((entry) => entry.id === 'export-settings')?.result.status, 'exported');
  assert.equal(JSON.stringify(posted).includes(recipient.email), false);
  assert.equal(JSON.stringify(posted).includes('blob:private-backup'), false);
  await pageMessage({
    op: MAIL_RECIPIENTS_IMPORT_OP,
    id: 'import-settings',
    uid: '101',
    recipients: [recipient],
  });
  assert.equal(forwarded.at(-1).action, 'backup-import');
  assert.equal(posted.find((entry) => entry.id === 'import-settings')?.result.status, 'opened');

  includeWechat = true;
  await pageMessage({
    op: MAIL_SETTINGS_EXPORT_OP,
    id: 'export-wechat',
    uid: '101',
    envelope: {
      ...envelope,
      wechatSettings: { appId: 'untrusted' },
      appSecret: 'untrusted-secret',
    },
  });
  assert.deepEqual(JSON.parse(await backupBlob.text()), {
    ...envelope,
    settings: { [mailKey]: { enabled: false } },
    mailRecipients: [recipient],
    wechatSettings,
  });
  const result = posted.find((entry) => entry.id === 'export-wechat')?.result;
  assert.equal(result.status, 'exported');
  assert.equal(result.hasWechatSettings, true);
  assert.ok(!JSON.stringify(result).includes(wechatSettings.appId));
  assert.ok(!JSON.stringify(result).includes(wechatSettings.recipients[0].openId));

  await pageMessage({
    op: WECHAT_SETTINGS_IMPORT_OP,
    id: 'import-wechat',
    uid: '101',
    recipients: [recipient],
    wechatSettings,
  });
  assert.deepEqual(forwarded.at(-1), {
    type: MAIL_MESSAGE,
    action: 'backup-import-wechat',
    uid: '101',
    recipients: [recipient],
    wechatSettings,
  });
  assert.equal(posted.find((entry) => entry.id === 'import-wechat')?.result.status, 'opened');
  await pageMessage({
    op: NOTIFICATION_SETTINGS_IMPORT_OP,
    id: 'import-switch',
    uid: '101',
    recipients: [recipient],
    mailEnabled: false,
  });
  assert.equal(forwarded.at(-1).action, 'backup-import');
  assert.equal(forwarded.at(-1).mailEnabled, false);
});

test('新邮件壳覆盖安装后，包内正文优先于 1.0.1 的旧缓存', async () => {
  const { chooseReady } = await import('../../extension/src/core/update.js');
  const { version } = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  assert.equal(
    chooseReady({
      cached: { ver: '1.0.1', text: 'activity-mail-send' },
      baseline: { ver: version, text: MAIL_SEND_OP },
    }).from,
    'baseline',
  );
});

test('收件人备份按 UID 导出，导入经扩展页确认，不复制发件信息', async () => {
  const { handleActivityMail } = await import('../../extension/src/mail-background.js');
  const { ACTIVITY_MAIL_CONFIG_KEY } = await import('../../extension/src/core/constants.js');
  const { MAIL_RECIPIENTS_RESTORED_MESSAGE, MAIL_SERVICE } =
    await import('../../extension/mail-gateway/contract.mjs');
  const opened = [];
  const delivered = [];
  const announced = [];
  function memory(data = {}) {
    return {
      get: async (key) => ({ [key]: structuredClone(data[key]) }),
      set: async (patch) => Object.assign(data, structuredClone(patch)),
      remove: async (key) => {
        delete data[key];
      },
    };
  }
  const browser = {
    runtime: {
      id: 'pocketcc',
      getURL: (path) => `chrome-extension://pocketcc/${path}`,
      sendMessage: async (message) => announced.push(message),
    },
    scripting,
    storage: { local: memory({ [ACTIVITY_MAIL_CONFIG_KEY]: settings }), session: memory() },
    tabs: { create: async ({ url }) => opened.push(url) },
  };
  const request = async (url, options) => {
    if (new URL(url).pathname === '/health')
      return { ok: true, json: async () => ({ service: MAIL_SERVICE, status: 'online' }) };
    delivered.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ service: MAIL_SERVICE, status: 'sent' }) };
  };
  const handle = (message, sender) => handleActivityMail(message, sender, browser, request);
  const recipients = [
    { email: 'alliance@example.test', enabled: true },
    { email: 'disabled@example.test', enabled: false },
  ];

  assert.equal(
    (await handle({ action: 'save', settings: { ...settings, recipients } }, settingsPage)).status,
    'saved',
  );
  assert.deepEqual(await handle({ action: 'backup-export', uid: '101' }, gamePage), {
    status: 'ready',
    recipients,
  });
  assert.deepEqual(await handle({ action: 'backup-export', uid: '202' }, secondGamePage), {
    status: 'ready',
  });
  assert.equal(
    (await handle({ action: 'backup-export', uid: '101' }, secondGamePage)).status,
    'account-unavailable',
  );
  assert.equal(
    (
      await handle(
        { action: 'backup-import', uid: '202', recipients: [{ email: 'invalid', enabled: true }] },
        secondGamePage,
      )
    ).status,
    'invalid-settings',
  );
  assert.deepEqual(opened, []);

  async function preview(page, uid, rows) {
    assert.equal(
      (await handle({ action: 'backup-import', uid, recipients: rows }, page)).status,
      'opened',
    );
    return { ...settingsHome, url: opened.at(-1) };
  }

  const oldPreview = await preview(secondGamePage, '202', []);
  const newPreview = await preview(secondGamePage, '202', recipients);
  assert.match(newPreview.url, /\?uid=202&restore=/);
  assert.deepEqual((await handle({ action: 'load' }, secondSettingsPage)).recipients, []);
  assert.deepEqual(await handle({ action: 'load' }, newPreview), {
    uid: '202',
    restoreRecipients: recipients,
  });
  assert.equal(
    (await handle({ action: 'backup-restore', uid: '202' }, secondGamePage)).status,
    'forbidden',
  );
  assert.equal(
    (await handle({ action: 'backup-restore' }, oldPreview)).status,
    'restore-unavailable',
  );
  const applied = await Promise.all([
    handle({ action: 'backup-restore' }, newPreview),
    handle({ action: 'backup-restore' }, newPreview),
  ]);
  assert.deepEqual(
    applied.map(({ status }) => status),
    ['restored', 'restore-unavailable'],
  );

  const destination = await handle({ action: 'load' }, secondSettingsPage);
  assert.deepEqual(destination.recipients, recipients);
  assert.equal(destination.from, '');
  assert.equal(destination.hasAuthCode, false);
  const secondSend = { ...sendTitan, uid: '202' };
  assert.equal((await handle(secondSend, secondGamePage)).status, 'skipped');
  assert.equal(
    (
      await handle(
        { action: 'save', settings: { from: settings.from, recipients } },
        secondSettingsPage,
      )
    ).status,
    'invalid-settings',
  );
  const newSender = { from: '200000@qq.com', smtpAuthCode: 'differentauthorization', recipients };
  assert.equal(
    (await handle({ action: 'save', settings: newSender }, secondSettingsPage)).status,
    'saved',
  );
  const newRecipients = [{ email: 'new@example.test', enabled: true }];
  assert.equal(
    (
      await handle(
        { action: 'backup-import', uid: '202', recipients: newRecipients, mailEnabled: true },
        secondGamePage,
      )
    ).status,
    'opened',
  );
  const enablePreview = { ...settingsHome, url: opened.at(-1) };
  assert.deepEqual(await handle({ action: 'load' }, enablePreview), {
    uid: '202',
    restoreRecipients: newRecipients,
    restoreMailEnabled: true,
  });
  assert.equal((await handle(secondSend, secondGamePage)).status, 'skipped');
  assert.deepEqual(delivered, []);
  assert.equal((await handle({ action: 'backup-restore' }, enablePreview)).status, 'restored');
  assert.equal((await handle(secondSend, secondGamePage)).status, 'sent');
  assert.deepEqual(
    delivered.map(({ from, to }) => [from, to]),
    [[newSender.from, ['new@example.test']]],
  );

  const emptyPreview = await preview(gamePage, '101', []);
  assert.equal((await handle({ action: 'backup-restore' }, emptyPreview)).status, 'restored');
  const clearedRecipients = await handle({ action: 'load' }, settingsPage);
  assert.equal(clearedRecipients.from, settings.from);
  assert.equal(clearedRecipients.hasAuthCode, true);
  assert.deepEqual(clearedRecipients.recipients, []);
  assert.deepEqual(await handle({ action: 'backup-export', uid: '101' }, gamePage), {
    status: 'ready',
    recipients: [],
  });
  assert.equal((await handle(sendTitan, gamePage)).status, 'skipped');
  assert.deepEqual(
    (await handle({ action: 'load' }, secondSettingsPage)).recipients,
    newRecipients,
  );
  assert.deepEqual(announced, [
    { type: MAIL_RECIPIENTS_RESTORED_MESSAGE, uid: '202' },
    { type: MAIL_RECIPIENTS_RESTORED_MESSAGE, uid: '202' },
    { type: MAIL_RECIPIENTS_RESTORED_MESSAGE, uid: '101' },
  ]);
});

test('公众号备份只保存配置，合并导入保留本角色同 AppID 的密钥', async () => {
  const { handleActivityMail } = await import('../../extension/src/mail-background.js');
  const { ACTIVITY_MAIL_ACCOUNTS_KEY: mailKey, ACTIVITY_WECHAT_ACCOUNTS_KEY: wechatKey } =
    await import('../../extension/src/core/constants.js');
  const { MAIL_RECIPIENTS_RESTORED_MESSAGE } =
    await import('../../extension/mail-gateway/contract.mjs');
  const originalMail = {
    from: settings.from,
    smtpAuthCode: settings.smtpAuthCode,
    recipients: [{ email: 'old@example.test', enabled: true }],
  };
  const wechatSettings = { ...wechatPreferences, enabled: true };
  delete wechatSettings.appSecret;
  const encryptedAppSecret = { marker: 'original-local-secret' };
  const local = {
    [mailKey]: { 101: originalMail },
    [wechatKey]: { 101: { ...wechatSettings, encryptedAppSecret } },
  };
  const session = {};
  const opened = [];
  const announced = [];
  const writes = [];
  let failWrite = false;
  const browser = {
    runtime: {
      id: 'pocketcc',
      getURL: (path) => `chrome-extension://pocketcc/${path}`,
      sendMessage: async (message) => announced.push(message),
    },
    scripting,
    storage: {
      local: {
        get: async (key) => ({ [key]: structuredClone(local[key]) }),
        set: async (patch) => {
          if (failWrite) throw new Error('Local write failed');
          writes.push(Object.keys(patch).sort());
          Object.assign(local, structuredClone(patch));
        },
      },
      session: {
        get: async (key) => ({ [key]: structuredClone(session[key]) }),
        set: async (patch) => Object.assign(session, structuredClone(patch)),
        remove: async (key) => {
          delete session[key];
        },
      },
    },
    tabs: { create: async ({ url }) => opened.push(url) },
  };
  const handle = (message, sender) =>
    handleActivityMail(message, sender, browser, async () => {
      throw new Error('Backup should never contact a service');
    });
  const backup = await handle({ action: 'backup-export', uid: '101' }, gamePage);
  assert.deepEqual(backup, {
    status: 'ready',
    recipients: originalMail.recipients,
    wechatSettings,
  });
  assert.equal(JSON.stringify(backup).includes(encryptedAppSecret.marker), false);

  const wx = { ...wechatSettings, recipients: [{ openId: 'restored-user', enabled: true }] };
  const recipients = [{ email: 'restored@example.test', enabled: false }];
  const importBackup = {
    action: 'backup-import-wechat',
    uid: '101',
    recipients,
    wechatSettings: {
      ...wx,
      appSecret: 'ignored-input-secret',
      encryptedAppSecret: { marker: 'ignored-input-ciphertext' },
    },
  };
  assert.equal((await handle(importBackup, secondGamePage)).status, 'account-unavailable');
  assert.equal(
    (await handle({ ...importBackup, wechatSettings: { ...wx, appId: 'invalid' } }, gamePage))
      .status,
    'invalid-settings',
  );
  assert.deepEqual(opened, []);

  assert.equal((await handle(importBackup, gamePage)).status, 'opened');
  const preview = { ...settingsHome, url: opened.at(-1) };
  assert.deepEqual(await handle({ action: 'load' }, preview), {
    uid: '101',
    restoreRecipients: recipients,
    restoreWechatSettings: wx,
    wechatNeedsAppSecret: false,
  });
  assert.equal(JSON.stringify(session).includes('ignored-input'), false);
  assert.deepEqual(writes, []);
  failWrite = true;
  await assert.rejects(handle({ action: 'backup-restore' }, preview), /Local write failed/);
  assert.deepEqual(local[mailKey]['101'], originalMail);
  assert.deepEqual(local[wechatKey]['101'], { ...wechatSettings, encryptedAppSecret });

  failWrite = false;
  assert.deepEqual(await handle({ action: 'backup-restore' }, preview), {
    status: 'restored',
    wechatNeedsAppSecret: false,
  });
  assert.deepEqual(writes, [[mailKey, wechatKey].sort()]);
  assert.deepEqual(local[mailKey]['101'], { ...originalMail, recipients });
  const { revision: restoredRevision, ...restoredSettings } = local[wechatKey]['101'];
  assert.equal(typeof restoredRevision, 'string');
  assert.deepEqual(restoredSettings, { ...wx, encryptedAppSecret });
  assert.deepEqual(announced, [
    { type: MAIL_RECIPIENTS_RESTORED_MESSAGE, uid: '101' },
    { type: WECHAT_SETTINGS_RESTORED_MESSAGE, uid: '101' },
  ]);

  const nextApp = { ...wx, appId: 'wx1111111111111111' };
  assert.equal(
    (
      await handle(
        { action: 'backup-import-wechat', uid: '101', wechatSettings: nextApp },
        gamePage,
      )
    ).status,
    'opened',
  );
  const nextPreview = { ...settingsHome, url: opened.at(-1) };
  assert.deepEqual(await handle({ action: 'load' }, nextPreview), {
    uid: '101',
    restoreWechatSettings: nextApp,
    wechatNeedsAppSecret: true,
  });
  assert.deepEqual(await handle({ action: 'backup-restore' }, nextPreview), {
    status: 'restored',
    wechatNeedsAppSecret: true,
  });
  const { revision: nextRevision, ...nextAppSettings } = local[wechatKey]['101'];
  assert.notEqual(nextRevision, restoredRevision);
  assert.deepEqual(nextAppSettings, nextApp);
  assert.deepEqual(local[mailKey]['101'], { ...originalMail, recipients });
  assert.deepEqual(writes.at(-1), [wechatKey]);
  assert.deepEqual(announced.at(-1), { type: WECHAT_SETTINGS_RESTORED_MESSAGE, uid: '101' });

  assert.equal(
    (await handle({ action: 'backup-import', uid: '101', recipients: [] }, gamePage)).status,
    'opened',
  );
  assert.deepEqual(
    await handle({ action: 'backup-restore' }, { ...settingsHome, url: opened.at(-1) }),
    { status: 'restored' },
  );
  assert.deepEqual(local[wechatKey]['101'], { ...nextApp, revision: nextRevision });
  assert.deepEqual(writes.at(-1), [mailKey]);
  assert.equal(
    (
      await handle(
        { action: 'wechat-test', uid: '101', kind: 'parade', revision: nextRevision },
        settingsPage,
      )
    ).status,
    'not-configured',
  );
});
