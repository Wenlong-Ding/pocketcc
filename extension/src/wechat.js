import { STORAGE_ROOT } from './core/constants.js';
import { isValidWechatDelivery } from './core/wechat-settings.js';

const apiOrigin = 'https://api.weixin.qq.com';
const requestTimeoutMs = 4_500;
const tokenRefreshMarginMs = 60_000;
const maxCachedApps = 32;
const maxRecentRecipients = 1024;
const expiredTokenCodes = new Set([40001, 40014, 42001]);

async function fetchJson(request, path, params, body, timeoutMs = requestTimeoutMs) {
  const url = new URL(path, apiOrigin);
  url.search = new URLSearchParams(params).toString();
  const options = {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body) {
    options.method = 'POST';
    options.headers = { 'content-type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await request(url, options);
  const result = await response.json();
  if (!response.ok || (Number.isInteger(result?.errcode) && result.errcode !== 0)) {
    // 微信的 errmsg 可能带出口 IP 等信息。设置页仅显示错误码。
    const error = new Error('WeChat API request failed');
    error.wechatCode = result?.errcode;
    throw error;
  }
  return result;
}

async function sha256Hex(value) {
  const input = new TextEncoder().encode(value);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function tokenKey(appId, appSecret) {
  const digest = await sha256Hex(`${appId}:${appSecret}`);
  return `${STORAGE_ROOT}.activityWechat.token.${digest}`;
}

function createTokenCache(request, session, now) {
  const tokens = new Map();

  async function loadToken(key, appid, secret, previous) {
    await previous?.eviction;
    if (!previous) {
      try {
        // service worker 休眠后，仍可在本次 Chrome 会话使用之前取得的令牌。
        const cached = (await session?.get(key))?.[key];
        if (typeof cached?.value === 'string' && cached.value && cached.expiresAt > now()) {
          return cached;
        }
      } catch (error) {}
    }
    const result = await fetchJson(request, '/cgi-bin/token', {
      grant_type: 'client_credential',
      appid,
      secret,
    });
    if (typeof result?.access_token !== 'string' || !result.access_token) {
      throw new Error('WeChat API returned no access token');
    }
    const expiresIn = Number(result.expires_in);
    const expiresAt =
      now() + (Number.isFinite(expiresIn) ? expiresIn * 1000 : 0) - tokenRefreshMarginMs;
    const token = { value: result.access_token, expiresAt };
    if (expiresAt > now()) {
      try {
        await session?.set({ [key]: token });
      } catch (error) {}
    }
    return token;
  }

  function get(key, appId, appSecret) {
    const previous = tokens.get(key);
    if (previous && previous.expiresAt > now()) return previous;
    const entry = { expiresAt: Infinity, token: null };
    entry.token = loadToken(key, appId, appSecret, previous)
      .then(({ value, expiresAt }) => {
        entry.expiresAt = expiresAt;
        return value;
      })
      .catch((error) => {
        if (tokens.get(key) === entry) tokens.delete(key);
        throw error;
      });
    tokens.delete(key);
    tokens.set(key, entry);
    if (tokens.size > maxCachedApps) tokens.delete(tokens.keys().next().value);
    return entry;
  }

  async function invalidate(key, entry) {
    if (tokens.get(key) !== entry || entry.eviction) return;
    entry.expiresAt = 0;
    entry.eviction = (async () => {
      try {
        await session?.remove(key);
      } catch (error) {}
    })();
    await entry.eviction;
  }
  return { get, invalidate };
}

/** 公众号模板消息由扩展后台直连微信。一次调用仅投递一次，重试由活动提醒调度。 */
export function createWechatSender(request = fetch, { session, now = Date.now } = {}) {
  const tokens = createTokenCache(request, session, now);
  const delivered = new Set();
  const sending = new Map();

  async function sendMessage(
    key,
    { appId, appSecret, templateId, text, deadline, clientMessageId },
    openId,
  ) {
    if (deadline <= now()) throw new Error('WeChat delivery expired');
    const entry = tokens.get(key, appId, appSecret);
    const accessToken = await entry.token;
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error('WeChat delivery expired');
    try {
      const result = await fetchJson(
        request,
        '/cgi-bin/message/template/send',
        { access_token: accessToken },
        {
          touser: openId,
          template_id: templateId,
          appid: appId,
          client_msg_id: clientMessageId,
          data: { msg: { value: text } },
        },
        Math.min(requestTimeoutMs, remaining),
      );
      if (result?.errcode !== 0) throw new Error('WeChat API did not confirm delivery');
    } catch (error) {
      if (expiredTokenCodes.has(error?.wechatCode)) await tokens.invalidate(key, entry);
      throw error;
    }
  }

  async function deliver(payload, openId, cacheKey) {
    const { uid, appId, templateId, eventId } = payload;
    const key = JSON.stringify([uid, appId, templateId, openId, eventId]);
    if (delivered.has(key)) return 'duplicate';
    if (sending.has(key)) {
      await sending.get(key);
      return 'duplicate';
    }
    const pending = sendMessage(cacheKey, payload, openId);
    sending.set(key, pending);
    try {
      await pending;
      delivered.add(key);
      if (delivered.size > maxRecentRecipients) delivered.delete(delivered.values().next().value);
      return 'sent';
    } finally {
      sending.delete(key);
    }
  }

  return async function sendWechat(payload) {
    if (payload.deadline <= now()) return { status: 'expired' };
    if (!isValidWechatDelivery(payload)) {
      return { status: 'invalid-settings', error: '公众号通知配置无效，请检查接收人和模板。' };
    }
    const { uid, appId, appSecret, templateId, eventId } = payload;
    const [cacheKey, eventHash] = await Promise.all([
      tokenKey(appId, appSecret),
      sha256Hex(JSON.stringify([uid, appId, templateId, eventId])),
    ]);
    // 微信在 10 分钟内对同一 OpenID 和防重入 ID 只发送一条消息。
    const notification = { ...payload, clientMessageId: eventHash.slice(0, 32) };
    const results = await Promise.allSettled(
      [...new Set(payload.to)].map((openId) => deliver(notification, openId, cacheKey)),
    );
    const failures = results.filter(({ status }) => status === 'rejected');
    if (!failures.length) {
      return { status: results.every(({ value }) => value === 'duplicate') ? 'duplicate' : 'sent' };
    }
    if (failures.length === results.length && payload.deadline <= now())
      return { status: 'expired' };
    const errorCode = failures
      .map(({ reason }) => reason?.wechatCode)
      .find((code) => Number.isSafeInteger(code) && code !== 0);
    const status = failures.length === results.length ? 'wechat-failed' : 'wechat-partial';
    return errorCode === undefined ? { status } : { status, errorCode };
  };
}
