import {
  MAIL_SETTINGS_EMBED_QUERY,
  MAIL_SETTINGS_HEIGHT_MESSAGE,
  MAIL_SETTINGS_PAGE,
} from '../../../../mail-gateway/contract.mjs';
import { NS } from '../../constants.js';

const operation = 'activity-mail-settings-frame';
let sequence = 0;

/** 校验桥接只返回扩展自有的嵌入页，表单数据始终留在 iframe。 */
function settingsUrl(value) {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'chrome-extension:' &&
      /^[a-p]{32}$/.test(url.host) &&
      url.pathname === `/${MAIL_SETTINGS_PAGE}` &&
      url.search === MAIL_SETTINGS_EMBED_QUERY &&
      !url.username &&
      !url.password &&
      !url.hash
    )
      return url;
  } catch (error) {}
  return null;
}

export const mailSettingsType = {
  type: 'mailsettings',
  kind: 'box',
  cls: 'pc-mail-settings',
  render() {
    return '<iframe class="pc-mail-settings-frame" title="活动邮件配置" referrerpolicy="no-referrer"></iframe>';
  },
  assembleSel: '.pc-mail-settings',
  assemble(box) {
    const id = ++sequence;
    box.dataset.embedRequest = String(id);
    window.postMessage(
      { __ns: NS, dir: 'main->bridge', op: operation, id },
      window.location.origin,
    );
  },
  mount(panel) {
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg?.ev !== operation && msg?.type !== MAIL_SETTINGS_HEIGHT_MESSAGE) return;
      const box = panel.querySelector('.pc-mail-settings');
      const frame = box?.querySelector('iframe');
      if (!frame) return;

      if (msg.ev === operation) {
        if (
          event.source !== window ||
          msg.__ns !== NS ||
          msg.dir !== 'bridge->main' ||
          String(msg.id) !== box.dataset.embedRequest ||
          frame.hasAttribute('src')
        )
          return;
        const url = settingsUrl(msg.url);
        if (url) frame.src = url.href;
        return;
      }

      const url = settingsUrl(frame.getAttribute('src'));
      if (
        !url ||
        event.source !== frame.contentWindow ||
        event.origin !== `${url.protocol}//${url.host}` ||
        !Number.isFinite(msg.height) ||
        msg.height <= 0
      )
        return;
      frame.style.height = `${Math.ceil(msg.height)}px`;
      box.classList.add('pc-mail-ready');
    });
  },
};
