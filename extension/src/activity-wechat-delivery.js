import { STORAGE_ROOT } from './core/constants.js';

const notificationTtlMs = 30_000;
const recentLimit = 1_024;
const historyKey = `${STORAGE_ROOT}.activityWechat.attemptedEvents`;
const histories = new WeakMap();
const retryable = new Set(['wechat-failed', 'wechat-partial']);

/** 旧版游戏脚本尚未传回收到推送的时间时，从后台收到请求开始计时。 */
export function wechatDeadline(receivedAt) {
  const now = Date.now();
  const start =
    Number.isSafeInteger(receivedAt) && receivedAt > 0 ? Math.min(receivedAt, now) : now;
  return start + notificationTtlMs;
}

async function readHistory(session) {
  try {
    const data = await session?.get(historyKey);
    const events = data?.[historyKey];
    return new Set(Array.isArray(events) ? events.slice(-recentLimit) : []);
  } catch (error) {
    return new Set();
  }
}

async function saveHistory(session, events) {
  try {
    await session?.set({ [historyKey]: [...events] });
  } catch (error) {
    // 本次后台存活期间仍可用内存值识别重复推送。
  }
}

/** 推送重复时沿用首次投递的尝试次数，排队或写历史期间过期则不占用此事件。 */
export function claimWechatEvent(browser, uid, eventId, deadline) {
  if (Date.now() >= deadline) return 'expired';
  if (!eventId) return 'claimed';
  const session = browser.storage.session;
  let history = histories.get(browser);
  if (!history) {
    history = { events: readHistory(session), writing: Promise.resolve() };
    histories.set(browser, history);
  }
  const key = JSON.stringify([uid, eventId]);
  const claim = history.writing.then(async () => {
    const events = await history.events;
    if (Date.now() >= deadline) return 'expired';
    if (events.has(key)) return 'duplicate';
    const next = new Set(events);
    next.add(key);
    if (next.size > recentLimit) next.delete(next.values().next().value);
    await saveHistory(session, next);
    if (Date.now() >= deadline) {
      await saveHistory(session, events);
      return 'expired';
    }
    history.events = next;
    return 'claimed';
  });
  history.writing = claim.catch(() => {});
  return claim;
}

export async function retryWechatDelivery(send, deadline) {
  if (Date.now() >= deadline) return { status: 'expired' };
  const first = await send();
  if (!retryable.has(first.status)) return first;
  const second = Date.now() < deadline ? await send() : { status: 'expired' };
  if (
    first.status === 'wechat-partial' &&
    !['sent', 'duplicate', 'wechat-partial'].includes(second.status)
  ) {
    return first;
  }
  return second;
}
