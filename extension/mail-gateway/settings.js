import { MAIL_GATEWAY, MAIL_MESSAGE } from './contract.mjs';

const form = document.getElementById('mail-form');
const from = document.getElementById('mail-from');
const to = document.getElementById('mail-to');
const authCode = document.getElementById('mail-code');
const saveButton = document.getElementById('mail-save');
const clearButton = document.getElementById('mail-clear');
const formStatus = document.getElementById('mail-status');
const gatewayStatus = document.getElementById('gateway-status');
const probeButton = document.getElementById('gateway-check');
const startButton = document.getElementById('gateway-start');

const gatewayMessages = {
  online: `网关在线 ${MAIL_GATEWAY}`,
  'launcher-unavailable': '启动器不可用，请在扩展目录运行上方注册命令。',
  'port-in-use': '网关端口已被占用，请释放端口后重试。',
  'start-timeout': '网关启动超时，请重试。',
  'start-failed': '网关启动失败，请检查本机 Node.js。',
  'permission-denied': '需要允许 Chrome 与本机启动器通信。',
  'gateway-unavailable': '网关未运行，可以点击启动网关。',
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

/** @param {{from:string,to:string[],hasAuthCode:boolean}} settings 脱敏配置。 */
function render(settings) {
  from.value = settings.from;
  to.value = settings.to.join(', ');
  authCode.value = '';
  authCode.placeholder = settings.hasAuthCode
    ? '留空沿用已保存的授权码'
    : '填写 QQ 邮箱生成的授权码';
  clearButton.disabled = !settings.hasAuthCode;
  saveButton.disabled = false;
}

async function updateGateway(start) {
  probeButton.disabled = true;
  startButton.disabled = true;
  show(gatewayStatus, start ? '正在启动网关…' : '正在检查网关…');
  let status;
  try {
    if (start && !(await chrome.permissions.request({ permissions: ['nativeMessaging'] }))) {
      status = 'permission-denied';
    } else {
      status = (await send(start ? 'start' : 'probe'))?.status;
    }
    show(
      gatewayStatus,
      gatewayMessages[status] || '无法确认网关状态，请重试。',
      status !== 'online',
    );
  } catch (error) {
    show(gatewayStatus, '无法操作网关，请重新打开设置页。', true);
  } finally {
    probeButton.disabled = false;
    startButton.disabled = status === 'online';
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const clearWasDisabled = clearButton.disabled;
  const draft = { from: from.value, to: to.value, smtpAuthCode: authCode.value };
  saveButton.disabled = true;
  clearButton.disabled = true;
  try {
    const result = await send('save', draft);
    if (result?.status !== 'saved') throw new Error(result?.error || '邮箱配置保存失败');
    render({
      from: draft.from.trim(),
      to: draft.to.split(',').map((item) => item.trim()),
      hasAuthCode: true,
    });
    show(formStatus, '邮箱配置已保存');
  } catch (error) {
    show(formStatus, error.message, true);
    saveButton.disabled = false;
    clearButton.disabled = clearWasDisabled;
  }
});

clearButton.addEventListener('click', async () => {
  saveButton.disabled = true;
  clearButton.disabled = true;
  try {
    const result = await send('clear');
    if (result?.status !== 'cleared') throw new Error('邮箱配置清空失败');
    render({ from: '', to: [], hasAuthCode: false });
    show(formStatus, '邮箱配置已清空');
  } catch (error) {
    show(formStatus, error.message, true);
    saveButton.disabled = false;
    clearButton.disabled = false;
  }
});

startButton.addEventListener('click', () => updateGateway(true));
probeButton.addEventListener('click', () => updateGateway(false));
updateGateway(false);
send('load')
  .then((settings) => {
    if (!Array.isArray(settings?.to)) throw new Error('邮箱配置读取失败');
    render(settings);
  })
  .catch(() => show(formStatus, '邮箱配置读取失败，请重新打开设置页。', true));
