import {
  MAIL_GATEWAY,
  MAIL_HEADER,
  MAIL_SERVICE,
  MAIL_SETTINGS_EMBED_QUERY,
  MAIL_SETTINGS_PAGE,
  mailHostName,
  normalizeMailPreferences,
} from '../mail-gateway/contract.mjs';
import { FLOATS } from './core/activity-push.js';
import { ACTIVITY_MAIL_CONFIG_KEY } from './core/constants.js';

const gameOrigin = 'https://warh5.rivergame.net/';
const nativePermission = { permissions: ['nativeMessaging'] };
const activityLabels = new Map([
  ['titan', '泰坦藏宝图'],
  ...FLOATS.map(({ id, label }) => [id, `花车空投 · ${label}`]),
]);
let nativePort = null;
let startingGateway = null;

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

/** @param {typeof chrome} browser 当前扩展的存储和消息 API。 */
async function readSettings(browser) {
  const data = await browser.storage.local.get(ACTIVITY_MAIL_CONFIG_KEY);
  const settings = data[ACTIVITY_MAIL_CONFIG_KEY];
  if (!settings) return null;
  try {
    return normalizeMailPreferences(settings);
  } catch (error) {
    return null;
  }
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
  const settings = await readSettings(browser);
  if (!settings) return 'not-configured';
  if (!settings.recipients.some(({ enabled }) => enabled)) return 'no-enabled-recipients';
  if (!(await browser.permissions?.contains(nativePermission))) return 'permission-denied';
  return ensureGateway(browser, request);
}

/** @param {object} message 扩展自有设置页发送的配置操作。 */
async function settingsAction(message, browser, request) {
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
  if (message.action === 'clear') {
    await browser.storage.local.remove(ACTIVITY_MAIL_CONFIG_KEY);
    return { status: 'cleared' };
  }
  const current = await readSettings(browser);
  if (message.action === 'load') {
    const recipients = current?.recipients || [];
    return {
      from: current?.from || '',
      recipients,
      to: recipients.map(({ email }) => email),
      hasAuthCode: !!current?.smtpAuthCode,
    };
  }
  if (message.action === 'save') {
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
    await browser.storage.local.set({ [ACTIVITY_MAIL_CONFIG_KEY]: settings });
    startActivityMailGateway(browser, request).catch(() => {});
    return { status: 'saved' };
  }
  return { status: 'forbidden' };
}

/**
 * 游戏页只可打开设置或提交活动事件。收件人、QQ 授权码和邮件内容由后台提供。
 * @param {object} message 邮件消息
 * @param {chrome.runtime.MessageSender} sender 消息来源
 */
export async function handleActivityMail(message, sender, browser = chrome, request = fetch) {
  if (sender.id !== browser.runtime.id) return { status: 'forbidden' };
  const settingsUrl = browser.runtime.getURL(MAIL_SETTINGS_PAGE);
  if (sender.url === settingsUrl || sender.url === settingsUrl + MAIL_SETTINGS_EMBED_QUERY) {
    return settingsAction(message, browser, request);
  }
  if (sender.frameId !== 0 || !sender.url?.startsWith(gameOrigin)) return { status: 'forbidden' };
  if (message.action === 'open') {
    const page = await request(settingsUrl, { signal: AbortSignal.timeout(2000) }).catch(
      () => null,
    );
    if (!page?.ok) return { status: 'settings-file-missing' };
    await browser.tabs.create({ url: settingsUrl });
    return { status: 'opened' };
  }
  const label = activityLabels.get(message.kind);
  if (message.action !== 'send' || !label) return { status: 'forbidden' };
  const settings = await readSettings(browser);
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
