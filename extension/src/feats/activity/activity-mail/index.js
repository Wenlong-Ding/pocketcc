/**
 * 活动邮件提醒：监听花车聊天分享和泰坦新箱广播，由扩展后台投递。
 * 两类推送在领取限制之前识别。通知键仅供本机网关识别重复推送。
 */
import { CMD_PUSH_GIFT, readParadeShare } from '../../../core/activity-push.js';
import { NS } from '../../../core/constants.js';
import { worldMap } from '../../../core/game-api.js';
import { createLog } from '../../../core/log.js';
import { logCollectApi } from '../../../core/log-collect.js';
import { reactor } from '../../../core/reactor.js';
import { KIND } from '../../../core/world/contracts.js';

const log = createLog('ACTIVITY_MAIL');
const failures = new Set([
  'not-configured',
  'gateway-unavailable',
  'smtp-failed',
  'bridge-unavailable',
  'failed',
]);
let settingsRequestSequence = 0;

/** @param {object} message 通往扩展后台的通知或设置操作。 */
function post(message) {
  window.postMessage({ __ns: NS, dir: 'main->bridge', ...message }, window.location.origin);
}

/**
 * @param {string} kind 活动类型
 * @param {string} eventId 通知键
 */
function sendNotification(kind, eventId) {
  post({ op: 'activity-mail-send', kind, eventId, serverId: worldMap.serverId() });
}

/** 等待扩展确认打开。旧桥接脚本和失效的扩展上下文也要给出恢复提示。 */
function openSettings() {
  const id = `${NS}-mail-open-${++settingsRequestSequence}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish('bridge-unavailable'), 4000);

    function finish(status) {
      clearTimeout(timer);
      window.removeEventListener('message', onReply);
      resolve(status);
    }

    function onReply(event) {
      const msg = event.data;
      if (
        event.source !== window ||
        msg?.__ns !== NS ||
        msg.dir !== 'bridge->main' ||
        msg.id !== id
      )
        return;
      if (msg.ev === 'activity-mail-settings-result') finish(msg.status);
      else if (msg.error) finish('bridge-unavailable');
    }

    window.addEventListener('message', onReply);
    post({ op: 'activity-mail-settings', id });
  }).then((status) => {
    if (status === 'opened') return;
    if (status === 'settings-file-missing') {
      window.alert('邮箱设置页文件缺失。请覆盖完整的新版扩展目录，重新加载扩展后刷新游戏页。');
    } else {
      window.alert(
        '无法打开 QQ 邮箱设置。请在 chrome://extensions 重新加载 PocketCC，然后刷新游戏页。',
      );
    }
  });
}

/** @param {object} msg 来自 chatpush 的单条频道消息。 */
function onChatPush(msg) {
  const share = readParadeShare(msg);
  if (!share) return;
  let eventId = '';
  if (msg.id != null && msg.id !== '') {
    eventId = JSON.stringify(['chat', msg.c, String(msg.id)]);
  } else if (msg.seq != null && msg.t != null) {
    eventId = JSON.stringify(['seq', msg.c, String(msg.seq), msg.t]);
  }
  sendNotification(share.float.id, eventId);
}

/** @param {object} ev 已解包的 13226 新箱广播。 */
function onGiftPush(ev) {
  const box = ev?.data;
  if (!box || typeof box !== 'object') return;
  const { x, y, endTime } = box;
  const eventId =
    x != null && y != null && endTime != null
      ? JSON.stringify(['gift', String(x), String(y), String(endTime)])
      : '';
  sendNotification('titan', eventId);
}

/** @param {MessageEvent} event 只接收扩展后台返回的固定失败类型。 */
function onDeliveryResult(event) {
  const msg = event.data;
  if (
    event.source !== window ||
    msg?.__ns !== NS ||
    msg.dir !== 'bridge->main' ||
    msg.ev !== 'activity-mail-result' ||
    !failures.has(msg.status)
  )
    return;
  if (logCollectApi?.isRunning()) log.warn('activity mail delivery failed. reason=%s', msg.status);
}

reactor.register({
  id: 'activityMail',
  label: '活动邮件提醒',
  storageKey: 'pocketcc.feat.activityMail',
  // 仅监听推送，秘境和跨服也沿用相同的通知开关。
  kinds: Object.values(KIND),
  defaults: { enabled: false },
  fields: [
    { type: 'note', text: '收到新的花车分享或泰坦藏宝图时提醒。泰坦每个箱子发一封。' },
    { key: '_mailSettingsFrame', type: 'mailsettings' },
    {
      key: '_mailSettings',
      type: 'button',
      label: '单独打开邮箱配置',
      busyText: '正在打开…',
      onClick: openSettings,
    },
  ],
  toModuleCfg: (cfg) => ({ enabled: !!cfg?.enabled }),
  run(ctx) {
    ctx.on.chat('push', onChatPush);
    ctx.on.push(CMD_PUSH_GIFT, onGiftPush);
    window.addEventListener('message', onDeliveryResult, { signal: ctx.signal });
  },
});
