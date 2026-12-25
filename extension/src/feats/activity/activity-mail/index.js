/**
 * 活动通知：监听花车聊天分享和泰坦新箱广播，由扩展后台按渠道投递。
 * 两类推送在领取限制之前识别。两个渠道各自使用活动标识识别重复推送。
 */
import {
  MAIL_OPEN_SETTINGS_OP,
  MAIL_SEND_OP,
  WECHAT_SEND_OP,
} from '../../../../mail-gateway/contract.mjs';
import { CMD_PUSH_GIFT, readParadeShare } from '../../../core/activity-push.js';
import { ACTIVITY_MAIL_FEATURE_KEY, NS } from '../../../core/constants.js';
import { worldMap } from '../../../core/game-api.js';
import { hostKind } from '../../../core/host.js';
import { createLog } from '../../../core/log.js';
import { logCollectApi } from '../../../core/log-collect.js';
import { getUid } from '../../../core/player.js';
import { reactor } from '../../../core/reactor.js';
import { KIND } from '../../../core/world/contracts.js';

const log = createLog('ACTIVITY_MAIL');
const bridgeUnavailable = 'bridge-unavailable';
const failures = new Set([
  'account-unavailable',
  'not-configured',
  'gateway-unavailable',
  'smtp-failed',
  bridgeUnavailable,
  'failed',
]);
const wechatFailures = new Set([
  'account-unavailable',
  bridgeUnavailable,
  'failed',
  'invalid-settings',
  'expired',
  'wechat-secret-unavailable',
  'wechat-partial',
  'wechat-failed',
]);
let settingsRequestSequence = 0;
let legacyMailEnabled = false;

/** @param {object} message 通往扩展后台的通知或设置操作。 */
function post(message) {
  window.postMessage({ __ns: NS, dir: 'main->bridge', ...message }, window.location.origin);
}

/** 等待扩展确认打开。旧桥接脚本和失效的扩展上下文也要给出恢复提示。 */
function openSettings() {
  const uid = getUid();
  if (!uid) {
    window.alert('登录游戏后再打开活动提醒配置。');
    return;
  }
  const id = `${NS}-mail-open-${++settingsRequestSequence}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(bridgeUnavailable), 4000);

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
      else if (msg.error) finish(bridgeUnavailable);
    }

    window.addEventListener('message', onReply);
    post({ op: MAIL_OPEN_SETTINGS_OP, id, uid });
  }).then((status) => {
    if (status === 'opened') return;
    if (status === 'settings-file-missing') {
      window.alert('活动提醒设置页文件缺失。请覆盖完整的新版扩展目录，重新加载扩展后刷新游戏页。');
    } else if (status === 'account-unavailable') {
      window.alert('未能确认当前游戏账号，请进入主城后重新打开活动提醒配置。');
    } else {
      window.alert('无法打开活动提醒设置。请安装完整的新版 PocketCC，重新加载扩展后刷新游戏页。');
    }
  });
}

/**
 * @param {object} msg 来自 chatpush 的单条频道消息。
 * @param {(kind: string, eventId: string) => void} sendNotification 提交当前角色收到的活动通知。
 */
function onChatPush(msg, sendNotification) {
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

/**
 * @param {object} ev 已解包的 13226 新箱广播。
 * @param {(kind: string, eventId: string) => void} sendNotification 提交当前角色收到的活动通知。
 */
function onGiftPush(ev, sendNotification) {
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
    !logCollectApi?.isRunning()
  )
    return;
  if (failures.has(msg.status)) log.warn('activity mail delivery failed. reason=%s', msg.status);
  if (wechatFailures.has(msg.wechatStatus)) {
    log.warn('activity WeChat delivery failed. reason=%s', msg.wechatStatus);
  }
}

reactor.register({
  id: 'activityMail',
  label: '活动邮件提醒',
  storageKey: ACTIVITY_MAIL_FEATURE_KEY,
  // 仅监听推送，秘境和跨服也沿用相同的通知开关。
  kinds: Object.values(KIND),
  defaults: { enabled: false },
  startWhenDisabled: true,
  fields: [
    { type: 'note', text: '在下方配置中分别开启 QQ 邮件和公众号通知。泰坦藏宝图按箱发送。' },
    { key: '_mailSettingsFrame', type: 'mailsettings' },
    {
      key: '_mailSettings',
      type: 'button',
      label: '单独打开活动提醒配置',
      busyText: '正在打开…',
      onClick: openSettings,
    },
  ],
  toModuleCfg: (cfg) => ({
    enabled: hostKind() === 'ext' || !!cfg?.enabled,
    mailEnabled: !!cfg?.enabled,
  }),
  configure(cfg) {
    legacyMailEnabled = cfg.mailEnabled;
  },
  run(ctx) {
    let uid = getUid();

    function sendNotification(kind, eventId) {
      const currentUid = getUid();
      // 等首次登录识别角色。同一页切号时，让旧监听等到页面重建再恢复投递。
      uid ??= currentUid;
      if (!uid || uid !== currentUid) return;
      post({
        // 旧桥仍按本地旧开关路由。新版桥统一让后台决定投递渠道。
        op: legacyMailEnabled ? MAIL_SEND_OP : WECHAT_SEND_OP,
        uid,
        kind,
        eventId,
        receivedAt: Date.now(),
        serverId: worldMap.serverId(),
      });
    }

    ctx.on.chat('push', (msg) => onChatPush(msg, sendNotification));
    ctx.on.push(CMD_PUSH_GIFT, (ev) => onGiftPush(ev, sendNotification));
    window.addEventListener('message', onDeliveryResult, { signal: ctx.signal });
  },
});
