import {
  MAIL_GATEWAY,
  MAIL_HEADER,
  MAIL_RECIPIENTS_RESTORED_MESSAGE,
  MAIL_SERVICE,
  MAIL_SETTINGS_EMBED_QUERY,
  MAIL_SETTINGS_PAGE,
  WECHAT_SETTINGS_RESTORED_MESSAGE,
  mailHostName,
  normalizeMailPreferences,
  normalizeMailRecipients,
} from '../mail-gateway/contract.mjs';
import {
  claimWechatEvent,
  retryWechatDelivery,
  wechatDeadline,
} from './activity-wechat-delivery.js';
import { FLOATS } from './core/activity-push.js';
import { defaultName, listAccounts, normalizeDoc } from './core/accounts-io.js';
import {
  ACTIVITY_MAIL_ACCOUNTS_KEY,
  ACTIVITY_MAIL_CONFIG_KEY,
  ACTIVITY_MAIL_FEATURE_KEY,
  ACTIVITY_WECHAT_ACCOUNTS_KEY,
  CRED_KEY,
  STORAGE_ROOT,
} from './core/constants.js';
import {
  normalizeWechatBackupSettings,
  normalizeWechatPreferences,
} from './core/wechat-settings.js';
import { decryptWechatSecret, encryptWechatSecret } from './wechat-secret.js';
import { createWechatSender } from './wechat.js';

const gameOrigin = 'https://warh5.rivergame.net/';
const nativePermission = { permissions: ['nativeMessaging'] };
const activityLabels = new Map([
  ['titan', '泰坦藏宝图'],
  ...FLOATS.map(({ id, label }) => [id, `花车空投 · ${label}`]),
]);
const wechatActions = new Set(['wechat-load', 'wechat-save', 'wechat-clear', 'wechat-test']);
const wechatVault = { decryptWechatSecret, encryptWechatSecret };
const wechatSenders = new WeakMap();
const gatewayUnavailable = 'gateway-unavailable';
const notConfigured = 'not-configured';
const noEnabledRecipients = 'no-enabled-recipients';
const invalidSettings = 'invalid-settings';
const activityLimits = new WeakMap();
const activityLimit = 60;
const activityWindowMs = 60_000;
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

function savedWechatBackup(entry) {
  if (!entry) return undefined;
  try {
    return normalizeWechatBackupSettings(entry);
  } catch (error) {
    return undefined;
  }
}

async function readActivityAccounts(browser, key = ACTIVITY_MAIL_ACCOUNTS_KEY) {
  const data = await browser.storage.local.get(key);
  const accounts = data[key];
  return accounts && typeof accounts === 'object' && !Array.isArray(accounts) ? accounts : {};
}

/** 旧配置没有 UID，只为首次设置的账号预填发件邮箱及已有授权。 */
async function readLegacySender(browser) {
  const data = await browser.storage.local.get(ACTIVITY_MAIL_CONFIG_KEY);
  const settings = savedSettings(data[ACTIVITY_MAIL_CONFIG_KEY]);
  return settings && { from: settings.from, smtpAuthCode: settings.smtpAuthCode };
}

/** 新开关只由扩展配置页写入。升级时沿用隔离桥保护的旧值。 */
async function mailEnabled(browser, uid, entry) {
  if (typeof entry?.enabled === 'boolean') return entry.enabled;
  const key = `${STORAGE_ROOT}.u${uid}.pocketcc.config`;
  return (await browser.storage.local.get(key))[key]?.[ACTIVITY_MAIL_FEATURE_KEY]?.enabled;
}

function canPrefillLegacySender(entry) {
  return (
    entry === undefined || (typeof entry?.enabled === 'boolean' && Object.keys(entry).length === 1)
  );
}

function withMailEnabled(entry, enabled) {
  return { ...(entry === null ? { recipients: [] } : entry), enabled };
}

/** 页面只能提供活动信号。限制每个角色在一分钟内触发的投递次数。 */
function allowActivity(browser, uid) {
  let limits = activityLimits.get(browser);
  if (!limits) {
    limits = new Map();
    activityLimits.set(browser, limits);
  }
  const now = Date.now();
  const current = limits.get(uid);
  if (current && now < current.until) {
    if (current.count >= activityLimit) return false;
    current.count += 1;
    return true;
  }
  for (const [key, limit] of limits) {
    if (now >= limit.until) limits.delete(key);
  }
  if (limits.size >= 256) return false;
  limits.set(uid, { count: 1, until: now + activityWindowMs });
  return true;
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

async function openNotificationRestore(browser, settingsUrl, uid, message) {
  const pending = { token: crypto.randomUUID() };
  try {
    if (message.action === 'backup-import-wechat') {
      pending.wechatSettings = normalizeWechatBackupSettings(message.wechatSettings);
    }
    if (message.recipients !== undefined) {
      pending.recipients = normalizeMailRecipients(message.recipients);
    }
    if (message.mailEnabled !== undefined) {
      if (typeof message.mailEnabled !== 'boolean') throw new Error('邮件开关无效');
      pending.mailEnabled = message.mailEnabled;
    }
    if (Object.keys(pending).length === 1) return { status: invalidSettings };
  } catch (error) {
    return { status: invalidSettings, error: error.message };
  }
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

function sameWechatSecret(current, appId) {
  return current?.appId === appId ? current?.encryptedAppSecret : undefined;
}

async function notificationRestoreAction(action, scope, browser, request) {
  const { uid, restore } = scope;
  const key = pendingRestoreKey(uid);
  if (action === 'load') {
    const pending = (await browser.storage.session.get(key))[key];
    if (pending?.token !== restore) return { status: 'restore-unavailable', uid };
    const preview = { uid };
    if (pending.recipients !== undefined) preview.restoreRecipients = pending.recipients;
    if (pending.mailEnabled !== undefined) preview.restoreMailEnabled = pending.mailEnabled;
    if (pending.wechatSettings !== undefined) {
      const accounts = await readActivityAccounts(browser, ACTIVITY_WECHAT_ACCOUNTS_KEY);
      preview.restoreWechatSettings = pending.wechatSettings;
      preview.wechatNeedsAppSecret = !sameWechatSecret(accounts[uid], pending.wechatSettings.appId);
    }
    return preview;
  }
  if (action !== 'backup-restore') return { status: 'forbidden' };

  return writeSettings(async () => {
    const pending = (await browser.storage.session.get(key))[key];
    if (pending?.token !== restore) return { status: 'restore-unavailable' };
    const [mailAccounts, wechatAccounts] = await Promise.all([
      pending.recipients === undefined && pending.mailEnabled === undefined
        ? null
        : readActivityAccounts(browser),
      pending.wechatSettings === undefined
        ? null
        : readActivityAccounts(browser, ACTIVITY_WECHAT_ACCOUNTS_KEY),
    ]);
    const patch = {};
    let wechatNeedsAppSecret;
    if (mailAccounts) {
      const current = mailAccounts[uid];
      let next = current;
      if (pending.recipients !== undefined) {
        next = { ...savedSettings(current), recipients: pending.recipients };
        if (typeof current?.enabled === 'boolean') next.enabled = current.enabled;
      }
      if (pending.mailEnabled !== undefined) next = withMailEnabled(next, pending.mailEnabled);
      mailAccounts[uid] = next;
      patch[ACTIVITY_MAIL_ACCOUNTS_KEY] = mailAccounts;
    }
    if (wechatAccounts) {
      const { appId } = pending.wechatSettings;
      const encryptedAppSecret = sameWechatSecret(wechatAccounts[uid], appId);
      wechatNeedsAppSecret = !encryptedAppSecret;
      wechatAccounts[uid] = {
        ...pending.wechatSettings,
        ...(encryptedAppSecret ? { encryptedAppSecret } : {}),
        revision: crypto.randomUUID(),
      };
      patch[ACTIVITY_WECHAT_ACCOUNTS_KEY] = wechatAccounts;
    }
    await browser.storage.session.remove(key);
    try {
      await browser.storage.local.set(patch);
    } catch (error) {
      await browser.storage.session.set({ [key]: pending });
      throw error;
    }
    if (mailAccounts) {
      startActivityMailGateway(browser, request).catch(() => {});
      browser.runtime
        .sendMessage?.({ type: MAIL_RECIPIENTS_RESTORED_MESSAGE, uid })
        ?.catch(() => {});
    }
    if (wechatAccounts) {
      browser.runtime
        .sendMessage?.({ type: WECHAT_SETTINGS_RESTORED_MESSAGE, uid })
        ?.catch(() => {});
    }
    return {
      status: 'restored',
      ...(wechatNeedsAppSecret === undefined ? {} : { wechatNeedsAppSecret }),
    };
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
  return gatewayUnavailable;
}

/** 先兼容独立运行的网关，离线时才通过 Native Messaging 启动。 */
async function probeAndStartGateway(browser, request) {
  if ((await contactGateway(request, '/health')) === 'online') return 'online';
  if ((await browser.permissions?.contains(nativePermission)) === false) return 'permission-denied';
  const status = await launchGateway(browser);
  if (status !== 'online' && status !== 'port-in-use') return status;
  if ((await contactGateway(request, '/health')) === 'online') return 'online';
  return status === 'online' ? gatewayUnavailable : status;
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

function enabledWechatRecipients(entry) {
  return Array.isArray(entry?.recipients)
    ? entry.recipients.filter((row) => row?.enabled === true).map(({ openId }) => openId)
    : [];
}

/** 后台只在已配置且用户已授权时自动启动网关。 */
export async function startActivityMailGateway(browser = chrome, request = fetch) {
  const accounts = await readActivityAccounts(browser);
  const settings = Object.values(accounts).map(savedSettings).filter(Boolean);
  if (!settings.length) return notConfigured;
  if (!settings.some(({ recipients }) => recipients.some(({ enabled }) => enabled))) {
    return noEnabledRecipients;
  }
  if (!(await browser.permissions?.contains(nativePermission))) return 'permission-denied';
  return ensureGateway(browser, request);
}

/** @param {object} message 扩展自有设置页发送的配置操作。 */
async function settingsAction(message, sender, scope, browser, request, vault) {
  if (scope.restore) return notificationRestoreAction(message.action, scope, browser, request);
  if (wechatActions.has(message.action)) {
    const deadline = wechatDeadline();
    const uid = scope.embedded ? await readTabGameUid(sender, browser) : scope.uid;
    if (!uid || (message.action !== 'wechat-load' && message.uid !== uid)) {
      return { status: 'account-unavailable' };
    }
    return wechatSettingsAction(message, uid, deadline, browser, request, vault);
  }
  if (message.action === 'probe') {
    const status = await (startingGateway || startActivityMailGateway(browser, request));
    if ([notConfigured, noEnabledRecipients, 'permission-denied'].includes(status)) {
      return { status: await contactGateway(request, '/health') };
    }
    return { status };
  }
  if (message.action === 'start') {
    return { status: await ensureGateway(browser, request) };
  }
  if (message.action === 'accounts' && !scope.embedded) {
    const [data, mailAccounts, wechatAccounts] = await Promise.all([
      browser.storage.local.get(CRED_KEY),
      readActivityAccounts(browser),
      readActivityAccounts(browser, ACTIVITY_WECHAT_ACCOUNTS_KEY),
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
    for (const [uid, settings] of Object.entries(wechatAccounts)) {
      if (isUid(uid) && !accounts.has(uid) && savedWechatBackup(settings)) {
        accounts.set(uid, defaultName(uid));
      }
    }
    return { accounts: Array.from(accounts, ([uid, name]) => ({ uid, name })) };
  }
  if (!['load', 'save', 'clear', 'mail-enabled'].includes(message.action)) {
    return { status: 'forbidden' };
  }

  const uid = scope.embedded ? await readTabGameUid(sender, browser) : scope.uid;
  if (!uid || (scope.embedded && message.action !== 'load' && message.uid !== uid)) {
    return { status: 'account-unavailable' };
  }
  if (message.action === 'load') {
    const accounts = await readActivityAccounts(browser);
    const entry = accounts[uid];
    const current = savedSettings(entry);
    const legacySender = canPrefillLegacySender(entry) ? await readLegacySender(browser) : null;
    const mailSender = current || legacySender;
    const recipients = savedRecipients(entry) || [];
    return {
      uid,
      mailEnabled: (await mailEnabled(browser, uid, entry)) === true,
      from: mailSender?.from || '',
      recipients,
      to: recipients.map(({ email }) => email),
      hasAuthCode: !!mailSender?.smtpAuthCode,
      usesLegacySender: !!legacySender,
    };
  }

  return writeSettings(async () => {
    const accounts = await readActivityAccounts(browser);
    const entry = accounts[uid];
    if (message.action === 'mail-enabled') {
      if (typeof message.enabled !== 'boolean') return { status: invalidSettings };
      accounts[uid] = withMailEnabled(entry, message.enabled);
      await browser.storage.local.set({ [ACTIVITY_MAIL_ACCOUNTS_KEY]: accounts });
      return { status: 'saved' };
    }
    if (message.action === 'clear') {
      // 保留清空标记，避免下次打开又恢复这个角色已放弃的旧发件邮箱和授权。
      accounts[uid] =
        typeof entry?.enabled === 'boolean' ? withMailEnabled(null, entry.enabled) : null;
      await browser.storage.local.set({ [ACTIVITY_MAIL_ACCOUNTS_KEY]: accounts });
      return { status: 'cleared' };
    }

    const current = canPrefillLegacySender(entry)
      ? await readLegacySender(browser)
      : savedSettings(entry);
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
      return { status: invalidSettings, error: error.message };
    }
    accounts[uid] =
      typeof entry?.enabled === 'boolean' ? withMailEnabled(settings, entry.enabled) : settings;
    await browser.storage.local.set({ [ACTIVITY_MAIL_ACCOUNTS_KEY]: accounts });
    startActivityMailGateway(browser, request).catch(() => {});
    return { status: 'saved' };
  });
}

/** 公众号配置按角色保存，设置页只读取 AppSecret 的保存状态。 */
async function wechatSettingsAction(message, uid, deadline, browser, request, vault) {
  const key = ACTIVITY_WECHAT_ACCOUNTS_KEY;
  if (message.action === 'wechat-load') {
    const settings = (await readActivityAccounts(browser, key))[uid];
    return {
      uid,
      appId: settings?.appId || '',
      hasAppSecret: !!settings?.encryptedAppSecret,
      paradeTemplateId: settings?.paradeTemplateId || '',
      titanTemplateId: settings?.titanTemplateId || '',
      recipients: settings?.recipients || [],
      enabled: settings?.enabled === true,
      revision: settings?.revision ?? null,
    };
  }
  if (message.action === 'wechat-test') {
    if (!['parade', 'titan'].includes(message.kind)) return { status: 'forbidden' };
    const settings = (await readActivityAccounts(browser, key))[uid];
    // 同一份配置用于校验和投递，其他页面的保存不会改变本次测试的模板或接收人。
    if (!settings?.appId || message.revision !== (settings.revision ?? null)) {
      return { status: 'wechat-settings-changed' };
    }
    const notification = { uid, kind: message.kind, text: '测试消息', eventId: '', deadline };
    return sendWechat(settings, notification, browser, request, vault);
  }

  return writeSettings(async () => {
    const accounts = await readActivityAccounts(browser, key);
    const current = accounts[uid];
    if (message.revision !== (current?.revision ?? null)) {
      return { status: 'wechat-settings-changed' };
    }
    if (message.action === 'wechat-clear') {
      // 清空后仍推进版本，防止保存过旧的空白表单。
      const revision = crypto.randomUUID();
      accounts[uid] = { revision };
      await browser.storage.local.set({ [key]: accounts });
      return { status: 'cleared', revision };
    }

    const input = message.settings;
    const appId = typeof input?.appId === 'string' ? input.appId.trim() : '';
    const appSecret = typeof input?.appSecret === 'string' ? input.appSecret.trim() : '';
    let encryptedAppSecret = appSecret ? null : sameWechatSecret(current, appId);
    let secret = appSecret;
    if (encryptedAppSecret) {
      try {
        secret = await vault.decryptWechatSecret(encryptedAppSecret, uid, appId);
      } catch (error) {
        return { status: 'wechat-secret-unavailable' };
      }
    }

    let preferences;
    try {
      preferences = normalizeWechatPreferences({ ...input, appId, appSecret: secret });
    } catch (error) {
      return { status: invalidSettings, error: error.message };
    }
    const { appSecret: validatedSecret, ...settings } = preferences;
    if (!encryptedAppSecret) {
      try {
        encryptedAppSecret = await vault.encryptWechatSecret(validatedSecret, uid, settings.appId);
      } catch (error) {
        return { status: 'wechat-secret-unavailable' };
      }
    }
    const revision = crypto.randomUUID();
    accounts[uid] = { ...settings, encryptedAppSecret, revision };
    await browser.storage.local.set({ [key]: accounts });
    return { status: 'saved', revision };
  });
}

async function sendWechat(
  settings,
  { uid, kind, text, eventId, deadline, canDeliver },
  browser,
  request,
  vault,
) {
  if (!settings?.encryptedAppSecret) return { status: notConfigured };
  const to = enabledWechatRecipients(settings);
  if (!to.length) return { status: noEnabledRecipients };
  if (Date.now() >= deadline) return { status: 'expired' };
  if (canDeliver && !canDeliver()) return { status: 'rate-limited' };
  const { appId, encryptedAppSecret } = settings;
  const templateId = kind === 'titan' ? settings.titanTemplateId : settings.paradeTemplateId;
  let appSecret;
  try {
    appSecret = await vault.decryptWechatSecret(encryptedAppSecret, uid, appId);
  } catch (error) {
    return { status: 'wechat-secret-unavailable' };
  }
  const claim = await claimWechatEvent(browser, uid, eventId, deadline);
  if (claim !== 'claimed') return { status: claim };
  const payload = {
    appId,
    appSecret,
    templateId,
    to,
    text,
    eventId: eventId || crypto.randomUUID(),
    uid,
    deadline,
  };
  let send = wechatSenders.get(request);
  if (!send) {
    send = createWechatSender(request, { session: browser.storage.session });
    wechatSenders.set(request, send);
  }
  return retryWechatDelivery(() => send(payload), deadline);
}

async function sendMail({ uid, eventId, subject, text, canDeliver }, browser, request) {
  const accounts = await readActivityAccounts(browser);
  const entry = accounts[uid];
  if ((await mailEnabled(browser, uid, entry)) !== true) return { status: 'skipped' };
  const settings = savedSettings(entry);
  if (!settings) return { status: notConfigured };
  const to = settings.recipients.filter(({ enabled }) => enabled).map(({ email }) => email);
  if (!to.length) return { status: noEnabledRecipients };
  if (!canDeliver()) return { status: 'rate-limited' };
  if ((await ensureGateway(browser, request)) !== 'online') return { status: gatewayUnavailable };
  const receivedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  const status = await contactGateway(request, '/send-email', {
    from: settings.from,
    smtpAuthCode: settings.smtpAuthCode,
    to,
    eventId,
    subject,
    text: `${text}\n收到时间 ${receivedAt}`,
  });
  return { status };
}

/**
 * 游戏页可打开通知设置、提交活动和备份请求，配置凭证和确认恢复仅允许扩展设置页调用。
 * @param {object} message 通知消息
 * @param {chrome.runtime.MessageSender} sender 消息来源
 */
export async function handleActivityMail(
  message,
  sender,
  browser = chrome,
  request = fetch,
  vault = wechatVault,
) {
  if (sender.id !== browser.runtime.id) return { status: 'forbidden' };
  const settingsUrl = browser.runtime.getURL(MAIL_SETTINGS_PAGE);
  const scope = settingsScope(sender, settingsUrl);
  if (scope) return settingsAction(message, sender, scope, browser, request, vault);
  if (sender.frameId !== 0 || !sender.url?.startsWith(gameOrigin)) return { status: 'forbidden' };
  const label = activityLabels.get(message.kind);
  const sendingMail = message.action === 'send';
  const sendingActivity = sendingMail || message.action === 'send-wechat';
  if (
    !['open', 'backup-export', 'backup-import', 'backup-import-wechat'].includes(message.action) &&
    (!sendingActivity || !label)
  ) {
    return { status: 'forbidden' };
  }
  const deadline = sendingActivity ? wechatDeadline(message.receivedAt) : 0;
  const uid = await readTabGameUid(sender, browser);
  if (!uid || message.uid !== uid) return { status: 'account-unavailable' };
  if (message.action === 'backup-import' || message.action === 'backup-import-wechat') {
    return openNotificationRestore(browser, settingsUrl, uid, message);
  }
  if (message.action === 'backup-export') {
    const [mailAccounts, wechatAccounts] = await Promise.all([
      readActivityAccounts(browser),
      readActivityAccounts(browser, ACTIVITY_WECHAT_ACCOUNTS_KEY),
    ]);
    const recipients = savedRecipients(mailAccounts[uid]);
    const enabled = await mailEnabled(browser, uid, mailAccounts[uid]);
    const wechatSettings = savedWechatBackup(wechatAccounts[uid]);
    return {
      status: 'ready',
      ...(recipients === undefined ? {} : { recipients }),
      ...(typeof enabled === 'boolean' ? { mailEnabled: enabled } : {}),
      ...(wechatSettings === undefined ? {} : { wechatSettings }),
    };
  }
  if (message.action === 'open') {
    const page = await request(settingsUrl, { signal: AbortSignal.timeout(2000) }).catch(
      () => null,
    );
    if (!page?.ok) return { status: 'settings-file-missing' };
    await browser.tabs.create({ url: `${settingsUrl}?uid=${uid}` });
    return { status: 'opened' };
  }
  const eventId =
    typeof message.eventId === 'string' && message.eventId.length <= 384 && message.eventId
      ? `${message.kind}:${message.eventId}`
      : '';
  const { kind, serverId } = message;
  const prefix = Number.isSafeInteger(serverId) && serverId > 0 ? `[S${serverId}] ` : '';
  const text = `收到新的${label}。`;
  // 同一推送的两个渠道共用一次额度，仅可投递的渠道才会占用额度。
  let allowed;
  const canDeliver = () => (allowed ??= allowActivity(browser, uid));
  const [mail, wechat] = await Promise.allSettled([
    sendingMail
      ? sendMail(
          { uid, eventId, subject: `${prefix}PocketCC ${label}`, text, canDeliver },
          browser,
          request,
        )
      : { status: 'skipped' },
    readActivityAccounts(browser, ACTIVITY_WECHAT_ACCOUNTS_KEY).then((accounts) => {
      const settings = accounts[uid];
      if (settings?.enabled === true) {
        const notification = { uid, kind, text: `${prefix}${text}`, eventId, deadline, canDeliver };
        return sendWechat(settings, notification, browser, request, vault);
      }
    }),
  ]);
  const result = mail.status === 'fulfilled' ? mail.value : { status: 'failed' };
  const wechatStatus = wechat.status === 'fulfilled' ? wechat.value?.status : 'wechat-failed';
  return wechatStatus ? { ...result, wechatStatus } : result;
}
