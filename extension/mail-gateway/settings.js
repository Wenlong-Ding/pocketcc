import {
  MAIL_MESSAGE,
  MAIL_SETTINGS_EMBED_QUERY,
  MAIL_SETTINGS_HEIGHT_MESSAGE,
} from './contract.mjs';

const form = document.getElementById('mail-form');
const fields = document.getElementById('mail-fields');
const from = document.getElementById('mail-from');
const authCode = document.getElementById('mail-code');
const recipients = document.getElementById('mail-recipients');
const rowTemplate = document.getElementById('recipient-row');
const emptyList = document.getElementById('empty-recipients');
const addButton = document.getElementById('mail-add');
const saveButton = document.getElementById('mail-save');
const clearButton = document.getElementById('mail-clear');
const formStatus = document.getElementById('mail-status');
const gatewayStatus = document.getElementById('gateway-status');
const gatewayInstall = document.getElementById('gateway-install');
const authLink = document.getElementById('gateway-auth-link');
const probeButton = document.getElementById('gateway-check');
const startButton = document.getElementById('gateway-start');

const embedded = window.parent !== window && location.search === MAIL_SETTINGS_EMBED_QUERY;
if (embedded) {
  document.documentElement.classList.add('embedded');
  const content = document.querySelector('main');
  let lastHeight = 0;
  new ResizeObserver(() => {
    const height = Math.ceil(content.getBoundingClientRect().height);
    if (height === lastHeight) return;
    lastHeight = height;
    window.parent.postMessage(
      { type: MAIL_SETTINGS_HEIGHT_MESSAGE, height },
      'https://warh5.rivergame.net',
    );
  }).observe(content);
}

const nativePermission = { permissions: ['nativeMessaging'] };
const recipientEmailSelector = 'input[type="email"]';
let canLaunch = false;
const gatewayMessages = {
  online: '已连接',
  'launcher-unavailable': '本机启动器不可用',
  'port-in-use': '网关端口已被占用',
  'start-timeout': '网关启动超时',
  'start-failed': '启动失败，请检查本机 Node.js',
  'permission-denied': '需要 Chrome 本机通信授权',
  'gateway-unavailable': '网关未运行',
};

/** @param {string} action 设置页支持的操作。 */
function send(action, settings) {
  return chrome.runtime.sendMessage({ type: MAIL_MESSAGE, action, settings });
}

/** @param {HTMLElement} element 接收状态文本的位置。 */
function show(element, text, error = false) {
  element.textContent = text;
  element.classList.toggle('error', error);
}

function updateRecipientControls() {
  const empty = recipients.childElementCount === 0;
  emptyList.hidden = !empty;
  saveButton.disabled = empty;
}

function makeRow({ email = '', enabled = true } = {}) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  row.querySelector('input[type="checkbox"]').checked = enabled;
  row.querySelector(recipientEmailSelector).value = email;
  row.querySelector('button').addEventListener('click', () => {
    const next = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    updateRecipientControls();
    (next?.querySelector(recipientEmailSelector) || addButton).focus();
  });
  return row;
}

function updateSavedCode(hasAuthCode) {
  authCode.value = '';
  authCode.required = !hasAuthCode;
  authCode.placeholder = hasAuthCode ? '同一发件邮箱可留空' : '填写 QQ 邮箱生成的授权码';
  clearButton.disabled = !hasAuthCode;
}

/** @param {{from:string,recipients:{email:string,enabled:boolean}[],hasAuthCode:boolean}} settings 脱敏配置。 */
function render(settings) {
  from.value = settings.from;
  updateSavedCode(settings.hasAuthCode);
  recipients.replaceChildren(
    ...(settings.recipients.length ? settings.recipients.map(makeRow) : [makeRow()]),
  );
  updateRecipientControls();
}

async function updateGateway(start = false) {
  if (probeButton.disabled) return;
  probeButton.disabled = true;
  startButton.disabled = true;
  show(gatewayStatus, start ? '正在启动网关…' : '正在检查网关…');
  let status;
  try {
    canLaunch = start
      ? canLaunch || (await chrome.permissions.request(nativePermission))
      : await chrome.permissions.contains(nativePermission);
    status =
      start && !canLaunch ? 'permission-denied' : (await send(start ? 'start' : 'probe'))?.status;
  } catch (error) {
    if (start && !canLaunch) status = 'permission-denied';
  } finally {
    const permissionDenied = status === 'permission-denied';
    if (permissionDenied) canLaunch = false;
    show(gatewayStatus, gatewayMessages[status] || '无法确认网关状态', status !== 'online');
    gatewayInstall.hidden = status !== 'launcher-unavailable';
    authLink.hidden = !embedded || !permissionDenied;
    startButton.hidden = status === 'online';
    startButton.textContent = canLaunch ? '重试启动' : '授权并启动';
    startButton.disabled = false;
    probeButton.disabled = false;
  }
}

addButton.addEventListener('click', () => {
  const row = makeRow();
  recipients.append(row);
  updateRecipientControls();
  row.querySelector(recipientEmailSelector).focus();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const draft = {
    from: from.value.trim(),
    smtpAuthCode: authCode.value,
    recipients: Array.from(recipients.children, (row) => ({
      email: row.querySelector(recipientEmailSelector).value.trim(),
      enabled: row.querySelector('input[type="checkbox"]').checked,
    })),
  };
  if (!draft.recipients.length) return;
  fields.disabled = true;
  try {
    const result = await send('save', draft);
    if (result?.status !== 'saved') throw new Error(result?.error || '邮箱配置保存失败');
    from.value = draft.from;
    updateSavedCode(true);
    show(formStatus, '邮箱配置已保存');
    updateGateway();
  } catch (error) {
    show(formStatus, error.message, true);
  } finally {
    fields.disabled = false;
  }
});

clearButton.addEventListener('click', async () => {
  fields.disabled = true;
  try {
    const result = await send('clear');
    if (result?.status !== 'cleared') throw new Error('邮箱配置清空失败');
    render({ from: '', recipients: [], hasAuthCode: false });
    show(formStatus, '邮箱配置已清空');
  } catch (error) {
    show(formStatus, error.message, true);
  } finally {
    fields.disabled = false;
  }
});

startButton.addEventListener('click', () => updateGateway(true));
probeButton.addEventListener('click', () => updateGateway());
updateGateway();
send('load')
  .then((settings) => {
    if (!Array.isArray(settings?.recipients)) throw new Error('邮箱配置读取失败');
    render(settings);
    fields.disabled = false;
  })
  .catch(() => show(formStatus, '邮箱配置读取失败，请重新打开设置页。', true));
