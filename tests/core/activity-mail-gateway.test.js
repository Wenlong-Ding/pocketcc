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

const scripting = {
  async executeScript({ target, world, func }) {
    assert.equal(world, 'MAIN');
    assert.equal(typeof func, 'function');
    return [{ frameId: 0, result: { 1: '101', 2: '202' }[target.tabId] }];
  },
};

async function createDelivery(t, sendMail, stored = {}) {
  const { createQqMailGateway } = await import('../../extension/mail-gateway/server.mjs');
  const { handleActivityMail } = await import('../../extension/src/mail-background.js');
  const server = createQqMailGateway({ sendMail });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const browser = {
    runtime: { id: 'pocketcc', getURL: (path) => `chrome-extension://pocketcc/${path}` },
    scripting,
    storage: {
      local: {
        get: async (key) => ({ [key]: structuredClone(stored[key]) }),
        set: async (data) => Object.assign(stored, structuredClone(data)),
        remove: async (key) => {
          delete stored[key];
        },
      },
    },
  };
  const request = (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, 'http://127.0.0.1:17879');
    assert.equal(options.redirect, 'error');
    return fetch(`http://127.0.0.1:${server.address().port}${target.pathname}`, options);
  };
  return (message, sender) => handleActivityMail(message, sender, browser, request);
}

test('设置页保存 QQ 邮箱，游戏事件通过本机接口发送到配置的收件人', async (t) => {
  const delivered = [];
  const handle = await createDelivery(t, (options) => delivered.push(options));
  assert.equal((await handle(sendTitan, gamePage)).status, 'not-configured');
  assert.equal((await handle({ action: 'save', settings }, gamePage)).status, 'forbidden');
  assert.equal((await handle({ action: 'save', settings }, settingsPage)).status, 'saved');
  const view = await handle({ action: 'load' }, settingsPage);
  assert.equal(view.uid, '101');
  assert.equal(view.hasAuthCode, true);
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

test('工具栏列出已录入的角色及只在游戏内保存了邮箱配置的角色', async (t) => {
  const { CRED_KEY } = await import('../../extension/src/core/constants.js');
  const handle = await createDelivery(t, () => {}, {
    [CRED_KEY]: {
      entries: { 101: { uid: '101', name: '主号', serverInfoToken: 'test-only-token' } },
    },
  });
  await handle({ action: 'save', settings }, settingsPage);
  await handle({ action: 'save', settings }, secondSettingsPage);

  assert.deepEqual((await handle({ action: 'accounts' }, settingsHome)).accounts, [
    { uid: '101', name: '主号' },
    { uid: '202', name: '账号 202' },
  ]);
  await handle({ action: 'clear' }, secondSettingsPage);
  assert.deepEqual((await handle({ action: 'accounts' }, settingsHome)).accounts, [
    { uid: '101', name: '主号' },
  ]);
});

test('旧共享发件邮箱可以预填，但角色没有保存收件名单时不会发送', async (t) => {
  const { ACTIVITY_MAIL_CONFIG_KEY } = await import('../../extension/src/core/constants.js');
  const delivered = [];
  const handle = await createDelivery(t, (options) => delivered.push(options), {
    [ACTIVITY_MAIL_CONFIG_KEY]: settings,
  });
  const account = await handle({ action: 'load' }, settingsPage);
  assert.equal(account.uid, '101');
  assert.equal(account.from, settings.from);
  assert.equal(account.hasAuthCode, true);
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
  const { ACTIVITY_MAIL_ACCOUNTS_KEY, ACTIVITY_MAIL_CONFIG_KEY, NS } =
    await import('../../extension/src/core/constants.js');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let receive;
  const posted = [];
  const forwarded = [];
  const reads = [];
  const recipient = { email: 'backup-recipient@example.test', enabled: false };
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
        if (payload.action === 'backup-export') return { status: 'ready', recipients: [recipient] };
        return { status: ['open', 'backup-import'].includes(payload.action) ? 'opened' : 'sent' };
      },
    },
    storage: {
      local: {
        get: async (key) => {
          reads.push(key);
          return { [key]: key === ACTIVITY_MAIL_CONFIG_KEY ? settings : true };
        },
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
  await pageMessage({ op: 'get', id: 'private-array', key: [ACTIVITY_MAIL_CONFIG_KEY] });
  assert.deepEqual(reads, ['pocketcc.u100.config']);
  assert.equal(posted.find((entry) => entry.id === 'public').result, true);
  assert.ok(!JSON.stringify(posted).includes(settings.smtpAuthCode));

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
    },
  ]);
  await pageMessage({ op: MAIL_OPEN_SETTINGS_OP, uid: '101', id: 'open-settings' });
  assert.equal(posted.find((entry) => entry.id === 'open-settings')?.status, 'opened');
  assert.equal(forwarded[1].uid, '101');

  const envelope = {
    kind: 'pocketcc.settings',
    schema: 1,
    uid: '101',
    exportedAt: '2026-12-22T00:00:00.000Z',
    settings: {},
    mailRecipients: [{ email: 'old@example.test', enabled: true }],
  };
  await pageMessage({ op: MAIL_SETTINGS_EXPORT_OP, id: 'export-settings', uid: '101', envelope });
  assert.deepEqual(JSON.parse(await backupBlob.text()), {
    ...envelope,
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
  assert.equal((await handle(secondSend, secondGamePage)).status, 'not-configured');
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
  assert.equal((await handle(secondSend, secondGamePage)).status, 'sent');
  assert.deepEqual(
    delivered.map(({ from, to }) => [from, to]),
    [[newSender.from, ['alliance@example.test']]],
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
  assert.equal((await handle(sendTitan, gamePage)).status, 'no-enabled-recipients');
  assert.deepEqual((await handle({ action: 'load' }, secondSettingsPage)).recipients, recipients);
  assert.deepEqual(announced, [
    { type: MAIL_RECIPIENTS_RESTORED_MESSAGE, uid: '202' },
    { type: MAIL_RECIPIENTS_RESTORED_MESSAGE, uid: '101' },
  ]);
});
