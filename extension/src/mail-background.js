import {
  MAIL_GATEWAY,
  MAIL_HEADER,
  MAIL_RECIPIENTS_RESTORED_MESSAGE,
  MAIL_SERVICE,
  MAIL_SETTINGS_EMBED_QUERY,
  MAIL_SETTINGS_PAGE,
  mailHostName,
  normalizeMailPreferences,
  normalizeMailRecipients,
} from '../mail-gateway/contract.mjs';
import { FLOATS } from './core/activity-push.js';
import { defaultName, listAccounts, normalizeDoc } from './core/accounts-io.js';
import {
  ACTIVITY_MAIL_ACCOUNTS_KEY,
  ACTIVITY_MAIL_CONFIG_KEY,
  CRED_KEY,
} from './core/constants.js';

const gameOrigin = 'https://warh5.rivergame.net/';
const nativePermission = { permissions: ['nativeMessaging'] };
const activityLabels = new Map([
  ['titan', '泰坦藏宝图'],
  ...FLOATS.map(({ id, label }) => [id, `花车空投 · ${label}`]),
]);
let nativePort = null;
let startingGateway = null;
let settingsWrites = Promise.resolve();

/** @param {typeof chrome} browser 扩展 API。保留 Native Messaging 端口，网关随连接运行。 */
function launchGateway(browser) {
  return new Promise((resolve) => {
    let port;
    try {
      nativePort?.disconnect();
      port = browser.runtime.connectNative(mailHostName(browser.runtime.id));
      nativePort = port;
    } catch (error) {
      resolve('launcher-unavailable');
      return;
    }
    let timer = setTimeout(() => finish('start-timeout', true), 6000);
    function finish(status, close = false) {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      resolve(status);
      if (close) {
        if (nativePort === port) nativePort = null;
        port.disconnect();
      }
    }
    port.onMessage.addListener((message) => {
      if (message?.service !== MAIL_SERVICE) return;
      const status = message.status;
      if (status === 'online') finish(status);
      if (status === 'port-in-use' || status === 'start-failed') finish(status, true);
    });
    port.onDisconnect.addListener(() => {
      // Chrome 只在 onDisconnect 期间提供本机主机未注册等错误。
      void browser.runtime.lastError;
      if (nativePort === port) nativePort = null;
      finish('launcher-unavailable');
    });
  });
}

function savedSettings(settings) {
  if (!settings) return null;
  try {
    return normalizeMailPreferences(settings, { allowEmpty: true });
  } catch (error) {
    return null;
  }
}

/** 没填发件信息的账号也可以先保存收件人。 */
function savedRecipients(entry) {
  if (entry === null) return [];
  if (!entry || !Object.hasOwn(entry, 'recipients')) return savedSettings(entry)?.recipients;
  try {
    return normalizeMailRecipients(entry.recipients);
  } catch (error) {
    return undefined;
  }
}

async function readMailAccounts(browser) {
  const data = await browser.storage.local.get(ACTIVITY_MAIL_ACCOUNTS_KEY);
  const accounts = data[ACTIVITY_MAIL_ACCOUNTS_KEY];
  return accounts && typeof accounts === 'object' && !Array.isArray(accounts) ? accounts : {};
}

/** 旧配置没有 UID，只为首次设置的账号预填发件邮箱及已有授权。 */
async function readLegacySender(browser) {
  const data = await browser.storage.local.get(ACTIVITY_MAIL_CONFIG_KEY);
  const settings = savedSettings(data[ACTIVITY_MAIL_CONFIG_KEY]);
  return settings && { from: settings.from, smtpAuthCode: settings.smtpAuthCode };
}

/** 两个标签可同时保存。每次在上一笔完成后读回账号表。 */
function writeSettings(task) {
  const next = settingsWrites.then(task);
  settingsWrites = next.catch(() => {});
  return next;
}

function isUid(uid) {
  return typeof uid === 'string' && /^\d+$/.test(uid);
}

/** 从发消息的游戏标签读取当前角色。登录 URL 可以比实际登录态更早变化。 */
async function readTabGameUid(sender, browser) {
  if (sender.tab?.id == null) return '';
  try {
    const [result] = await browser.scripting.executeScript({
      target: { tabId: sender.tab.id, frameIds: [0] },
      world: 'MAIN',
      func: () => {
        const dc = typeof __require === 'function' ? __require('DataCenter') : null;
        const uid = dc?.DATA?.UserData?.UID;
        return uid ? String(uid) : '';
      },
    });
    return isUid(result?.result) ? result.result : '';
  } catch (error) {
    return '';
  }
}

function settingsScope(sender, settingsUrl) {
  if (sender.url === settingsUrl + MAIL_SETTINGS_EMBED_QUERY && sender.frameId > 0) {
    return { embedded: true, uid: '' };
  }
  if (sender.frameId > 0) return null;
  if (sender.url === settingsUrl) return { embedded: false, uid: '' };
  const prefix = `${settingsUrl}?uid=`;
  if (!sender.url?.startsWith(prefix)) return null;
  const params = /^(\d+)(?:&restore=([0-9a-f-]{36}))?$/.exec(sender.url.slice(prefix.length));
  return params ? { embedded: false, uid: params[1], restore: params[2] } : null;
}

function pendingRestoreKey(uid) {
  return `${ACTIVITY_MAIL_ACCOUNTS_KEY}.restore.${uid}`;
}

async function openRecipientRestore(browser, settingsUrl, uid, value) {
  let recipients;
  try {
    recipients = normalizeMailRecipients(value);
  } catch (error) {
    return { status: 'invalid-settings', error: error.message };
  }
  const pending = { token: crypto.randomUUID(), recipients };
  const key = pendingRestoreKey(uid);
  return writeSettings(async () => {
    await browser.storage.session.set({ [key]: pending });
    try {
      await browser.tabs.create({ url: `${settingsUrl}?uid=${uid}&restore=${pending.token}` });
    } catch (error) {
      await browser.storage.session.remove(key);
      throw error;
    }
    return { status: 'opened' };
  });
}

async function recipientRestoreAction(action, scope, browser, request) {
  const { uid, restore } = scope;
  const key = pendingRestoreKey(uid);
  if (action === 'load') {
    const pending = (await browser.storage.session.get(key))[key];
    if (pending?.token !== restore) return { status: 'restore-unavailable', uid };
    return { uid, restoreRecipients: pending.recipients };
  }
  if (action !== 'backup-restore') return { status: 'forbidden' };

  return writeSettings(async () => {
    const pending = (await browser.storage.session.get(key))[key];
    if (pending?.token !== restore) return { status: 'restore-unavailable' };
    const accounts = await readMailAccounts(browser);
    const current = savedSettings(accounts[uid]);
    accounts[uid] = { ...current, recipients: pending.recipients };
    await browser.storage.session.remove(key);
    try {
      await browser.storage.local.set({ [ACTIVITY_MAIL_ACCOUNTS_KEY]: accounts });
    } catch (error) {
      await browser.storage.session.set({ [key]: pending });
      throw error;
    }
    startActivityMailGateway(browser, request).catch(() => {});
    browser.runtime.sendMessage?.({ type: MAIL_RECIPIENTS_RESTORED_MESSAGE, uid })?.catch(() => {});
    return { status: 'restored' };
  });
}

/** 向固定本机地址取网关状态或发邮件，拒绝跟随重定向。 */
async function contactGateway(request, path, body) {
  try {
    const options = {
      headers: { [MAIL_HEADER]: '1' },
      redirect: 'error',
      signal: AbortSignal.timeout(body ? 20_000 : 2_000),
    };
    if (body) {
      options.method = 'POST';
      options.headers['content-type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await request(`${MAIL_GATEWAY}${path}`, options);
    const result = await response.json();
    if (result?.service === MAIL_SERVICE) {
      if (response.ok) return result.status;
      if (result.status === 'smtp-failed') return 'smtp-failed';
    }
  } catch (error) {}
  return 'gateway-unavailable';
}

/** 先兼容独立运行的网关，离线时才通过 Native Messaging 启动。 */
async function probeAndStartGateway(browser, request) {
  if ((await contactGateway(request, '/health')) === 'online') return 'online';
  if ((await browser.permissions?.contains(nativePermission)) === false) return 'permission-denied';
  const status = await launchGateway(browser);
  if (status !== 'online' && status !== 'port-in-use') return status;
  if ((await contactGateway(request, '/health')) === 'online') return 'online';
  return status === 'online' ? 'gateway-unavailable' : status;
}

/** 自动启动、手动启动和首封邮件共用探测与启动过程。 */
function ensureGateway(browser, request) {
  if (!startingGateway) {
    startingGateway = probeAndStartGateway(browser, request).finally(() => {
      startingGateway = null;
    });
  }
  return startingGateway;
}

/** 后台只在已配置且用户已授权时自动启动网关。 */
export async function startActivityMailGateway(browser = chrome, request = fetch) {
  const accounts = await readMailAccounts(browser);
  const settings = Object.values(accounts).map(savedSettings).filter(Boolean);
  if (!settings.length) return 'not-configured';
  if (!settings.some(({ recipients }) => recipients.some(({ enabled }) => enabled))) {
    return 'no-enabled-recipients';
  }
  if (!(await browser.permissions?.contains(nativePermission))) return 'permission-denied';
  return ensureGateway(browser, request);
}

/** @param {object} message 扩展自有设置页发送的配置操作。 */
async function settingsAction(message, sender, scope, browser, request) {
  if (scope.restore) return recipientRestoreAction(message.action, scope, browser, request);
  if (message.action === 'probe') {
    const status = await (startingGateway || startActivityMailGateway(browser, request));
    if (['not-configured', 'no-enabled-recipients', 'permission-denied'].includes(status)) {
      return { status: await contactGateway(request, '/health') };
    }
    return { status };
  }
  if (message.action === 'start') {
    return { status: await ensureGateway(browser, request) };
  }
  if (message.action === 'accounts' && !scope.embedded) {
    const [data, mailAccounts] = await Promise.all([
      browser.storage.local.get(CRED_KEY),
      readMailAccounts(browser),
    ]);
    const records = listAccounts(normalizeDoc(data[CRED_KEY]));
    const accounts = new Map(records.map(({ uid, name }) => [uid, name]));
    for (const [uid, settings] of Object.entries(mailAccounts)) {
      if (
        isUid(uid) &&
        !accounts.has(uid) &&
        (savedSettings(settings) || savedRecipients(settings)?.length)
      ) {
        accounts.set(uid, defaultName(uid));
      }
    }
    return { accounts: Array.from(accounts, ([uid, name]) => ({ uid, name })) };
  }
  if (!['load', 'save', 'clear'].includes(message.action)) return { status: 'forbidden' };

  const uid = scope.embedded ? await readTabGameUid(sender, browser) : scope.uid;
  if (!uid || (scope.embedded && message.action !== 'load' && message.uid !== uid)) {
    return { status: 'account-unavailable' };
  }
  if (message.action === 'load') {
    const accounts = await readMailAccounts(browser);
    const current = savedSettings(accounts[uid]);
    const legacySender = Object.hasOwn(accounts, uid) ? null : await readLegacySender(browser);
    const mailSender = current || legacySender;
    const recipients = savedRecipients(accounts[uid]) || [];
    return {
      uid,
      from: mailSender?.from || '',
      recipients,
      to: recipients.map(({ email }) => email),
      hasAuthCode: !!mailSender?.smtpAuthCode,
      usesLegacySender: !!legacySender,
    };
  }

  return writeSettings(async () => {
    const accounts = await readMailAccounts(browser);
    if (message.action === 'clear') {
      // 保留清空标记，避免下次打开又恢复这个角色已放弃的旧发件邮箱和授权。
      accounts[uid] = null;
      await browser.storage.local.set({ [ACTIVITY_MAIL_ACCOUNTS_KEY]: accounts });
      return { status: 'cleared' };
    }

    const current = Object.hasOwn(accounts, uid)
      ? savedSettings(accounts[uid])
      : await readLegacySender(browser);
    let settings;
    try {
      const from = typeof message.settings?.from === 'string' ? message.settings.from.trim() : '';
      const code =
        typeof message.settings?.smtpAuthCode === 'string'
          ? message.settings.smtpAuthCode.trim()
          : '';
      const sameSender = current?.from.toLowerCase() === from.toLowerCase();
      settings = normalizeMailPreferences({
        from,
        recipients: message.settings?.recipients,
        to: message.settings?.to,
        smtpAuthCode: code || (sameSender ? current.smtpAuthCode : ''),
      });
    } catch (error) {
      return { status: 'invalid-settings', error: error.message };
    }
    accounts[uid] = settings;
    await browser.storage.local.set({ [ACTIVITY_MAIL_ACCOUNTS_KEY]: accounts });
    startActivityMailGateway(browser, request).catch(() => {});
    return { status: 'saved' };
  });
}

/**
 * 游戏页可打开邮箱设置、提交活动和备份请求，应用收件人备份须在扩展页确认。
 * @param {object} message 邮件消息
 * @param {chrome.runtime.MessageSender} sender 消息来源
 */
export async function handleActivityMail(message, sender, browser = chrome, request = fetch) {
  if (sender.id !== browser.runtime.id) return { status: 'forbidden' };
  const settingsUrl = browser.runtime.getURL(MAIL_SETTINGS_PAGE);
  const scope = settingsScope(sender, settingsUrl);
  if (scope) return settingsAction(message, sender, scope, browser, request);
  if (sender.frameId !== 0 || !sender.url?.startsWith(gameOrigin)) return { status: 'forbidden' };
  const label = activityLabels.get(message.kind);
  if (
    !['open', 'backup-export', 'backup-import'].includes(message.action) &&
    (message.action !== 'send' || !label)
  ) {
    return { status: 'forbidden' };
  }
  const uid = await readTabGameUid(sender, browser);
  if (!uid || message.uid !== uid) return { status: 'account-unavailable' };
  if (message.action === 'backup-import') {
    return openRecipientRestore(browser, settingsUrl, uid, message.recipients);
  }
  if (message.action === 'backup-export') {
    const recipients = savedRecipients((await readMailAccounts(browser))[uid]);
    return recipients === undefined ? { status: 'ready' } : { status: 'ready', recipients };
  }
  if (message.action === 'open') {
    const page = await request(settingsUrl, { signal: AbortSignal.timeout(2000) }).catch(
      () => null,
    );
    if (!page?.ok) return { status: 'settings-file-missing' };
    await browser.tabs.create({ url: `${settingsUrl}?uid=${uid}` });
    return { status: 'opened' };
  }
  const accounts = await readMailAccounts(browser);
  const settings = savedSettings(accounts[uid]);
  if (!settings) return { status: 'not-configured' };
  const to = settings.recipients.filter(({ enabled }) => enabled).map(({ email }) => email);
  if (!to.length) return { status: 'no-enabled-recipients' };
  if ((await ensureGateway(browser, request)) !== 'online')
    return { status: 'gateway-unavailable' };
  const eventId =
    typeof message.eventId === 'string' && message.eventId.length <= 384 && message.eventId
      ? `${message.kind}:${message.eventId}`
      : '';
  const receivedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  const { serverId } = message;
  const prefix = Number.isSafeInteger(serverId) && serverId > 0 ? `[S${serverId}] ` : '';
  const status = await contactGateway(request, '/send-email', {
    from: settings.from,
    smtpAuthCode: settings.smtpAuthCode,
    to,
    eventId,
    subject: `${prefix}PocketCC ${label}`,
    text: `收到新的${label}。\n收到时间 ${receivedAt}`,
  });
  return { status };
}
