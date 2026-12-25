import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import {
  MAIL_SEND_OP,
  MAIL_SETTINGS_EMBED_QUERY,
  MAIL_SETTINGS_HEIGHT_MESSAGE,
  MAIL_SETTINGS_PAGE,
  WECHAT_SEND_OP,
} from '../../extension/mail-gateway/contract.mjs';

globalThis.window = Object.assign(new EventTarget(), {
  location: { origin: 'https://warh5.rivergame.net' },
});
globalThis.document = { addEventListener() {} };
const uid = '101';
const dataCenter = { DATA: { UserData: { UID: uid } } };
globalThis.__require = (name) => (name === 'DataCenter' ? dataCenter : null);

before(async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { waitUid } = await import('../../extension/src/core/player.js');
  const ready = waitUid();
  t.mock.timers.tick(1000);
  assert.equal(await ready, uid);
});

async function captureNotifications(mailEnabled = true) {
  await import('../../extension/src/feats/activity/activity-mail/index.js');
  const { reactor } = await import('../../extension/src/core/reactor.js');
  const feature = reactor.list().find(({ id }) => id === 'activityMail');
  const messages = [];
  const chat = new Map();
  const pushes = new Map();
  globalThis.window.postMessage = (message) => messages.push(message);
  feature.configure(feature.toModuleCfg({ enabled: mailEnabled }));
  feature.run({
    signal: new AbortController().signal,
    on: {
      chat: (name, handler) => chat.set(name, handler),
      push: (cmd, handler) => pushes.set(cmd, handler),
    },
  });
  return { messages, chat, pushes, feature };
}

test('花车分享即使没有行军 ID 或已过期，仍按聊天消息投递', async () => {
  const { messages, chat } = await captureNotifications();
  const onChat = chat.get('push');
  dataCenter.DATA.UserData.ServerId = '4251';
  onChat({
    id: 'received-card-1',
    c: 2,
    m: 'link',
    llm: '{"t":38,"extra":{"marchType":"256","expirationTime":1}}',
  });
  dataCenter.DATA.UserData.ServerId = 4252;
  onChat({
    id: 'received-card-2',
    c: 2,
    m: 'link',
    llm: { t: 38, extra: { marchType: 287, marchId: '4857138598478209026' } },
  });
  onChat({ m: '普通聊天', llm: { t: 38, extra: { marchType: 256 } } });
  onChat({ m: 'link', llm: { t: 0, extra: { marchType: 256 } } });
  onChat({ m: 'link', llm: { t: 38, extra: { marchType: 285 } } });
  onChat({ m: 'link', llm: '{invalid json' });

  assert.deepEqual(
    messages.map(({ kind }) => kind),
    ['CHIP_BLESSING', 'NEWYEAR2026_PINBALL'],
  );
  assert.deepEqual(
    messages.map(({ serverId }) => serverId),
    [4251, 4252],
  );
  assert.ok(messages.every((message) => message.uid === uid));
  assert.ok(messages.every((message) => message.op === MAIL_SEND_OP));
  assert.ok(messages[0].eventId.includes('received-card-1'));
  assert.notEqual(messages[0].eventId, messages[1].eventId);
  assert.ok(!JSON.stringify(messages).includes('4857138598478209026'));
});

test('泰坦只监听新箱广播，同一箱保留相同的通知键', async () => {
  const { messages, pushes, feature } = await captureNotifications();
  assert.deepEqual([...pushes.keys()], [13226]);
  assert.equal(feature.defaults.enabled, false);
  assert.equal(feature.offInCombat, undefined);
  assert.ok(feature.kinds?.includes('pab'));

  dataCenter.DATA.UserData.ServerId = 4253;
  const box = { uid: 'self', x: 7, y: 12, endTime: 1 };
  pushes.get(13226)({ data: box });
  pushes.get(13226)({ data: { ...box } });
  pushes.get(13226)({ data: { ...box, x: 8 } });
  assert.deepEqual(
    messages.map(({ kind }) => kind),
    ['titan', 'titan', 'titan'],
  );
  assert.equal(messages[0].serverId, 4253);
  assert.ok(messages.every((message) => message.uid === uid));
  assert.equal(messages[0].eventId, messages[1].eventId);
  assert.notEqual(messages[0].eventId, messages[2].eventId);
});

test('活动请求保留旧桥接的邮件开关兼容，两种状态都监听公众号推送', async () => {
  const { messages, pushes, feature } = await captureNotifications(false);
  assert.equal(feature.startWhenDisabled, true);
  pushes.get(13226)({ data: { x: 7, y: 12, endTime: 1 } });
  feature.configure(feature.toModuleCfg({ enabled: true }));
  pushes.get(13226)({ data: { x: 8, y: 12, endTime: 1 } });
  assert.deepEqual(
    messages.map(({ op }) => op),
    [WECHAT_SEND_OP, MAIL_SEND_OP],
  );
});

test('旧桥接脚本拒绝新版设置操作时提示安装并重载扩展', async () => {
  const { messages, feature } = await captureNotifications();
  const currentWindow = globalThis.window;
  const notices = [];
  currentWindow.alert = (text) => notices.push(text);
  const opening = feature.fields.find(({ type }) => type === 'button').onClick();
  const request = messages[0];
  assert.ok(request.id);
  assert.equal(request.uid, uid);
  assert.equal(request.op, 'activity-mail-settings-v2');
  const reply = new Event('message');
  reply.source = currentWindow;
  reply.data = {
    __ns: request.__ns,
    dir: 'bridge->main',
    id: request.id,
    error: `unknown op: ${request.op}`,
  };
  currentWindow.dispatchEvent(reply);
  await opening;
  assert.match(notices[0], /安装完整的新版.*重新加载扩展后刷新游戏页/);
});

test('内嵌邮箱设置仅在角色配置就绪时隐藏独立页入口', async (t) => {
  const { mailSettingsType } =
    await import('../../extension/src/core/ui/field-types/mail-settings.js');
  const window = globalThis.window;
  const requests = [];
  window.postMessage = (message) => requests.push(message);
  const origin = `chrome-extension://${'a'.repeat(32)}`;
  const frame = {
    contentWindow: {},
    src: '',
    style: {},
    getAttribute: () => frame.src,
    hasAttribute: () => !!frame.src,
  };
  const classes = new Set();
  const box = {
    dataset: {},
    querySelector: () => frame,
    classList: {
      toggle(name, enabled) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
    },
  };
  mailSettingsType.mount({ querySelector: () => box });
  mailSettingsType.assemble(box);
  const request = requests[0];
  assert.equal(request.op, 'activity-mail-settings-frame-v2');

  function arrive(data, source, origin) {
    const event = Object.assign(new Event('message'), { data, source, origin });
    window.dispatchEvent(event);
  }

  arrive(
    {
      __ns: request.__ns,
      dir: 'bridge->main',
      ev: 'activity-mail-settings-frame',
      id: request.id,
      url: `${origin}/${MAIL_SETTINGS_PAGE}${MAIL_SETTINGS_EMBED_QUERY}`,
    },
    window,
    window.location.origin,
  );
  assert.equal(frame.src, '');
  arrive(
    {
      __ns: request.__ns,
      dir: 'bridge->main',
      ev: request.op,
      id: request.id,
      url: `${origin}/${MAIL_SETTINGS_PAGE}${MAIL_SETTINGS_EMBED_QUERY}`,
    },
    window,
    window.location.origin,
  );
  assert.ok(frame.src);

  const size = { type: MAIL_SETTINGS_HEIGHT_MESSAGE, height: 100 };
  arrive({ ...size, ready: false }, frame.contentWindow, origin);
  assert.equal(frame.style.height, '100px');
  assert.equal(classes.has('pc-mail-ready'), false);
  arrive({ ...size, ready: true }, frame.contentWindow, origin);
  assert.equal(classes.has('pc-mail-ready'), true);
  arrive({ ...size, ready: false }, frame.contentWindow, origin);
  assert.equal(classes.has('pc-mail-ready'), false);

  let reloads = 0;
  window.location.reload = () => reloads++;
  t.after(() => delete window.location.reload);
  const reload = { type: 'pcc-activity-mail-reload' };
  arrive(reload, window, origin);
  arrive(reload, frame.contentWindow, window.location.origin);
  assert.equal(reloads, 0);
  arrive(reload, frame.contentWindow, origin);
  assert.equal(reloads, 1);
});

test('扩展上下文失效时只提示刷新游戏并停止账号和网关重试', async (t) => {
  function element() {
    const handlers = new Map();
    return {
      handlers,
      hidden: true,
      disabled: false,
      textContent: '',
      classList: { toggle() {}, add() {} },
      addEventListener: (type, handler) => handlers.set(type, handler),
      getBoundingClientRect: () => ({ height: 154 }),
    };
  }

  const elements = new Map();
  function getElementById(id) {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }

  const error = new Error('Extension context invalidated.');
  const calls = [];
  const parentMessages = [];
  const gameOrigin = 'https://warh5.rivergame.net';
  const location = {
    search: MAIL_SETTINGS_EMBED_QUERY,
    origin: `chrome-extension://${'a'.repeat(32)}`,
  };
  const mocks = {
    window: { parent: { postMessage: (...args) => parentMessages.push(args) }, location },
    location,
    document: { getElementById, documentElement: element(), querySelector: () => element() },
    ResizeObserver: class {
      observe() {}
    },
    chrome: {
      runtime: {
        id: 'a'.repeat(32),
        sendMessage({ action }) {
          calls.push(action);
          throw error;
        },
      },
      permissions: {
        contains() {
          calls.push('permissions');
          throw error;
        },
      },
    },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }

  await import('../../extension/mail-gateway/settings.js');
  await new Promise(setImmediate);

  assert.match(getElementById('mail-status').textContent, /刷新(?:当前)?游戏/);
  assert.equal(getElementById('mail-account-retry').hidden, true);
  const reload = getElementById('mail-context-reload');
  assert.equal(reload.hidden, false);
  assert.deepEqual(calls, ['load']);

  reload.handlers.get('click')();
  assert.ok(
    parentMessages.some(
      ([message, origin]) => message.type === 'pcc-activity-mail-reload' && origin === gameOrigin,
    ),
  );
});
