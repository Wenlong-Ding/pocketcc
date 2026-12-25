// 隔离世界脚本：扩展中唯一能访问 chrome.* API 的地方。
// MAIN world 的 boot.js 无法调用 chrome.storage，故通过 window.postMessage 代理读写。
import {
  MAIL_MESSAGE,
  MAIL_OPEN_SETTINGS_OP,
  MAIL_RECIPIENTS_FIELD,
  MAIL_RECIPIENTS_IMPORT_OP,
  MAIL_SEND_OP,
  MAIL_SETTINGS_EMBED_QUERY,
  MAIL_SETTINGS_EXPORT_OP,
  MAIL_SETTINGS_FRAME_OP,
  MAIL_SETTINGS_PAGE,
  NOTIFICATION_SETTINGS_IMPORT_OP,
  WECHAT_SEND_OP,
  WECHAT_SETTINGS_IMPORT_OP,
} from '../mail-gateway/contract.mjs';
import { ACTIVITY_MAIL_FEATURE_KEY, NS } from './core/constants.js';
import { exportFileName } from './core/settings-io.js';
import { isAllowedStorageKey, isUidConfigKey } from './core/storage-policy.js';
import { WECHAT_SETTINGS_FIELD } from './core/wechat-settings.js';

const replyDirection = 'bridge->main';

(() => {
  // 幂等守卫：同一 world 内 bridge 的 message 监听只允许绑定一次。
  // 陈旧实例与新注入并存时（场景③），两份监听会对同一条 main->bridge 各回一份同 id 的 bridge->main，
  // 造成 storage.js 侧 resolve/reject 竞态（往往是失效上下文那份先到 → 误报）；命中守卫即直接返回，不再叠加监听。
  if (window.__pocketccBridgeInited) return;
  window.__pocketccBridgeInited = true;

  /**
   * @type {boolean} 扩展上下文失效哨兵：MV3 重载/停用后 chrome.runtime.* 一律抛 'Extension context invalidated'，
   * 而 flush 旁路每批日志/报文都会触发 → 若逐次告警必刷屏。命中一次即置真，此后旁路转发静默跳过（与 storage.js
   * 的 contextInvalidated 同义、不可逆，需页面刷新重建）。
   */
  let contextDead = false;

  /**
   * 判别是否为「扩展上下文失效」抛错（重载/停用后 chrome.runtime 调用的统一报错）。
   * @param {unknown} e catch 到的异常
   * @returns {boolean}
   */
  function isContextGone(e) {
    return /Extension context invalidated/.test(String((e && e.message) || e));
  }

  /**
   * 升级通道请求中继：MAIN（壳 / 远程体）→ background 状态机，结果带同 id 以 dir='bridge->main' 回发。
   * 与 dashcam 两条 fire-and-forget 通道不同，这里必须给回执——壳拿不到远程体文本就无法启动。
   * @param {object} msg main->bridge 消息（op:'update-bundle' | 'update-cmd'）
   */
  function relayUpdate(msg) {
    /**
     * 统一回发包
     * @param {*} result 成功结果
     * @param {string} [error] 失败原因
     */
    const reply = (result, error) =>
      window.postMessage({ __ns: NS, dir: replyDirection, id: msg.id, result, error }, '*');
    if (contextDead) {
      reply(undefined, 'extension context invalidated');
      return;
    }
    try {
      chrome.runtime.sendMessage(
        {
          type: 'pcc-update',
          op: msg.op,
          prefer: msg.prefer,
          cmd: msg.cmd,
          ver: msg.ver,
          why: msg.why,
          value: msg.value,
        },
        (resp) => {
          // 必须读掉 lastError，否则 Chrome 就报 "Unchecked runtime.lastError"
          const le = chrome.runtime.lastError;
          if (le) reply(undefined, String(le.message || le));
          else if (resp && resp.ok === false) reply(undefined, String(resp.err || 'update failed'));
          else reply(resp && 'data' in resp ? resp.data : resp);
        },
      );
    } catch (e) {
      if (isContextGone(e)) contextDead = true;
      reply(undefined, String((e && e.message) || e));
    }
  }

  /** @param {object} msg 活动事件或打开 QQ 邮箱设置的请求。 */
  async function relayActivityMail(msg) {
    const opening = msg.op === MAIL_OPEN_SETTINGS_OP;
    let status = 'bridge-unavailable';
    let wechatStatus;
    try {
      if (!contextDead) {
        const reply = await chrome.runtime.sendMessage({
          type: MAIL_MESSAGE,
          action: opening ? 'open' : 'send',
          uid: msg.uid,
          kind: msg.kind,
          eventId: msg.eventId,
          serverId: msg.serverId,
          ...(msg.receivedAt === undefined ? {} : { receivedAt: msg.receivedAt }),
        });
        status = reply?.status || 'failed';
        wechatStatus = reply?.wechatStatus;
      }
    } catch (error) {
      if (isContextGone(error)) contextDead = true;
    }
    window.postMessage(
      {
        __ns: NS,
        dir: replyDirection,
        ev: opening ? 'activity-mail-settings-result' : 'activity-mail-result',
        id: opening ? msg.id : undefined,
        status,
        ...(wechatStatus ? { wechatStatus } : {}),
      },
      '*',
    );
  }

  /** 隔离世界在备份文件中附上当前角色的通知配置。游戏页只获得操作结果。 */
  async function relaySettingsBackup(msg) {
    const exporting = msg.op === MAIL_SETTINGS_EXPORT_OP;
    const importingWechat =
      msg.op === WECHAT_SETTINGS_IMPORT_OP ||
      (msg.op === NOTIFICATION_SETTINGS_IMPORT_OP && msg.wechatSettings !== undefined);
    let result;
    let error;
    try {
      if (contextDead) throw new Error('Extension context invalidated');
      const reply = await chrome.runtime.sendMessage({
        type: MAIL_MESSAGE,
        action: exporting
          ? 'backup-export'
          : importingWechat
            ? 'backup-import-wechat'
            : 'backup-import',
        uid: msg.uid,
        recipients: exporting ? undefined : msg.recipients,
        ...(msg.mailEnabled === undefined ? {} : { mailEnabled: msg.mailEnabled }),
        ...(importingWechat ? { wechatSettings: msg.wechatSettings } : {}),
      });
      if (exporting && reply?.status === 'ready') {
        const { envelope } = msg;
        if (!envelope || envelope.uid !== msg.uid) throw new Error('备份账号已变化，请重试。');
        const { kind, schema, uid, exportedAt, from } = envelope;
        const settings = { ...envelope.settings };
        delete settings[ACTIVITY_MAIL_FEATURE_KEY];
        if (reply.mailEnabled !== undefined) {
          settings[ACTIVITY_MAIL_FEATURE_KEY] = { enabled: reply.mailEnabled };
        }
        const backup = { kind, schema, uid, exportedAt, from, settings };
        if (reply.recipients !== undefined) backup[MAIL_RECIPIENTS_FIELD] = reply.recipients;
        const hasWechatSettings = reply.wechatSettings !== undefined;
        if (hasWechatSettings) backup[WECHAT_SETTINGS_FIELD] = reply.wechatSettings;

        const fileName = exportFileName(msg.uid, new Date(envelope.exportedAt));
        const text = JSON.stringify(backup, null, 2);
        const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        link.click();
        result = {
          status: 'exported',
          fileName,
          settingsCount: Object.keys(settings).length,
          recipientCount: reply.recipients?.length,
          ...(hasWechatSettings ? { hasWechatSettings } : {}),
        };
      } else {
        result = { status: !reply || reply.status === 'forbidden' ? 'unsupported' : reply.status };
      }
    } catch (err) {
      if (isContextGone(err)) contextDead = true;
      error = String(err?.message || err);
    }
    window.postMessage({ __ns: NS, dir: replyDirection, id: msg.id, result, error }, '*');
  }

  /** 旧的邮件开关可供后台兼容读取，游戏页保存其它配置时只保留其原值。 */
  async function writePageStorage(key, value, removing) {
    if (isUidConfigKey(key)) {
      const previous = (await chrome.storage.local.get(key))[key]?.[ACTIVITY_MAIL_FEATURE_KEY];
      if (previous !== undefined || Object.hasOwn(value ?? {}, ACTIVITY_MAIL_FEATURE_KEY)) {
        const next = removing ? {} : { ...value };
        if (previous === undefined) delete next[ACTIVITY_MAIL_FEATURE_KEY];
        else next[ACTIVITY_MAIL_FEATURE_KEY] = previous;
        await chrome.storage.local.set({ [key]: next });
        return;
      }
    }
    if (removing) await chrome.storage.local.remove(key);
    else await chrome.storage.local.set({ [key]: value });
  }

  /**
   * background 升级状态广播 → MAIN（EVT.UPDATE_STATE 的载体）。
   * 只转发本命名协议关心的那一条，其余消息不响应（包括自己刚发出的请求的回执方向）。
   */
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'pcc-update-state') return undefined;
    window.postMessage(
      { __ns: NS, dir: replyDirection, ev: 'update-state', state: msg.state },
      '*',
    );
    return undefined;
  });

  /**
   * 存储代理：只认本命名空间且 dir='main->bridge' 的消息，按 op 分发到 chrome.storage.local，
   * 结果带同 id 以 dir='bridge->main' 回发（get 回值，set/remove 回 true；异常回 error 字符串）
   * @param {MessageEvent} event window message 事件
   * @returns {Promise<void>}
   */
  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.__ns !== NS || msg.dir !== 'main->bridge') return;

    // 报文录制落盘转发：MAIN(net-collect) → bridge → background service worker 代发 POST（绕页面 CSP）。
    // fire-and-forget：不回发 MAIN（net-collect 不消费回执）；无接收器/后台错误只记一行，始终不阻断收发。
    if (msg.op === 'dashcam-flush') {
      if (contextDead) return; // 上下文失效后彻底静默（避免逐批抛错刷屏）
      try {
        chrome.runtime.sendMessage(
          {
            type: 'dashcam-flush',
            port: msg.port,
            url: msg.url,
            session: msg.session,
            ndjson: msg.ndjson,
            uid: msg.uid,
            startTs: msg.startTs,
            note: msg.note,
            done: msg.done,
          },
          () => {
            void chrome.runtime.lastError;
          },
        );
      } catch (e) {
        if (isContextGone(e)) {
          contextDead = true;
          return;
        }
        console.warn('[pocketcc bridge] dashcam-flush send failed', e);
      }
      return;
    }

    // 日志上送落盘转发：MAIN(log-collect) → bridge → background 代发 POST /log。同报文通道纪律：
    // fire-and-forget、失败只记一行不阻断。
    if (msg.op === 'dashcam-log-flush') {
      if (contextDead) return; // 上下文失效后彻底静默（避免逐批抛错刷屏）
      try {
        chrome.runtime.sendMessage(
          {
            type: 'dashcam-log-flush',
            port: msg.port,
            url: msg.url,
            run: msg.run,
            uid: msg.uid,
            ndjson: msg.ndjson,
          },
          () => {
            void chrome.runtime.lastError;
          },
        );
      } catch (e) {
        if (isContextGone(e)) {
          contextDead = true;
          return;
        }
        console.warn('[pocketcc bridge] dashcam-log-flush send failed', e);
      }
      return;
    }

    // 升级通道：壳取待执行文本、远程体与面板发命令，都转交 background 状态机（它才是唯一出网口）。
    if (msg.op === 'update-bundle' || msg.op === 'update-cmd') {
      relayUpdate(msg);
      return;
    }
    if (msg.op === MAIL_SETTINGS_FRAME_OP) {
      if (contextDead) return;
      try {
        const url = chrome.runtime.getURL(MAIL_SETTINGS_PAGE) + MAIL_SETTINGS_EMBED_QUERY;
        window.postMessage(
          { __ns: NS, dir: replyDirection, ev: msg.op, id: msg.id, url },
          window.location.origin,
        );
      } catch (error) {
        if (isContextGone(error)) contextDead = true;
      }
      return;
    }
    if (msg.op === MAIL_OPEN_SETTINGS_OP || msg.op === MAIL_SEND_OP || msg.op === WECHAT_SEND_OP) {
      await relayActivityMail(msg);
      return;
    }
    if (
      [
        MAIL_SETTINGS_EXPORT_OP,
        MAIL_RECIPIENTS_IMPORT_OP,
        WECHAT_SETTINGS_IMPORT_OP,
        NOTIFICATION_SETTINGS_IMPORT_OP,
      ].includes(msg.op)
    ) {
      await relaySettingsBackup(msg);
      return;
    }

    // 凭证回写：MAIN 只能「提交本次登录 token」，不能读库或改其它账号记录。
    // 落盘逻辑与格式校验都在 background（updateTokenInDoc），这里只做转发与回执。
    if (msg.op === 'cred-refresh') {
      const { id } = msg;
      const reply = (result, error) =>
        window.postMessage({ __ns: NS, dir: replyDirection, id, result, error }, '*');
      if (contextDead) {
        reply(undefined, 'extension context invalidated');
        return;
      }
      try {
        chrome.runtime.sendMessage({ type: 'pcc-cred-refresh', token: msg.token }, (resp) => {
          const le = chrome.runtime.lastError;
          if (le) reply(undefined, String(le.message || le));
          else if (resp && resp.ok === false)
            reply(undefined, String(resp.err || 'refresh failed'));
          else reply(resp && resp.data ? resp.data : undefined);
        });
      } catch (e) {
        if (isContextGone(e)) contextDead = true;
        reply(undefined, String((e && e.message) || e));
      }
      return;
    }

    const { id, op, key, value } = msg;
    let result;
    let error;
    try {
      if (!isAllowedStorageKey(key)) throw new Error(`storage key denied: ${key}`);
      if (op === 'get') {
        result = (await chrome.storage.local.get(key))[key];
      } else if (op === 'set' || op === 'remove') {
        await writePageStorage(key, value, op === 'remove');
        result = true;
      } else {
        throw new Error(`unknown op: ${op}`);
      }
    } catch (err) {
      error = String((err && err.message) || err);
    }
    window.postMessage({ __ns: NS, dir: replyDirection, id, result, error }, '*');
  });

  // 页面看门狗心跳：每 30s 向 background 报活（秘境标记与 webglcontextlost 时间戳均从 MAIN 侧
  // dataset 读取，DOM 跨 world 共享）。页面冻死时心跳随一切 timer 停止，由 SW 侧 pcc-watchdog
  // 判超时并 chrome.tabs.reload 兜底——这是保活 Worker 熔断后唯一的自愈通道。失败静默。
  const WD_BEAT_MS = 30 * 1000;
  setInterval(() => {
    if (contextDead) return;
    try {
      const root = document.documentElement;
      chrome.runtime.sendMessage(
        {
          type: 'pcc-wd-beat',
          realm: root.dataset.pccRealm === '1',
          webglLostAt: Number(root.dataset.pccWebglLost) || 0,
        },
        () => {
          void chrome.runtime.lastError;
        },
      );
    } catch (e) {
      if (isContextGone(e)) contextDead = true;
    }
  }, WD_BEAT_MS);
})();
