import {
  MAIL_MESSAGE,
  MAIL_RECIPIENTS_RESTORED_MESSAGE,
  MAIL_SETTINGS_EMBED_QUERY,
  MAIL_SETTINGS_HEIGHT_MESSAGE,
  MAIL_SETTINGS_RELOAD_MESSAGE,
} from './contract.mjs';

const form = document.getElementById('mail-form');
const fields = document.getElementById('mail-fields');
const accountScope = document.getElementById('mail-account-scope');
const accountLabel = document.getElementById('mail-account-label');
const accountPicker = document.getElementById('mail-account-picker');
const accountSelect = document.getElementById('mail-account');
const switchAccount = document.getElementById('mail-switch-account');
const retryAccount = document.getElementById('mail-account-retry');
const reloadPage = document.getElementById('mail-context-reload');
const restorePanel = document.getElementById('mail-restore-panel');
const restoreList = document.getElementById('mail-restore-list');
const restoreNote = document.getElementById('mail-restore-note');
const restoreButton = document.getElementById('mail-restore-confirm');
const restoreBack = document.getElementById('mail-restore-back');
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

const gameOrigin = 'https://warh5.rivergame.net';
const embedded = window.parent !== window && location.search === MAIL_SETTINGS_EMBED_QUERY;
const params = new URLSearchParams(location.search);
const requestedUid = params.get('uid');
const restoring = !embedded && params.has('restore');
const embeddedContent = embedded ? document.querySelector('main') : null;
let settingsUid = '';
let contextInvalidated = false;
let writingSettings = false;
let recipientRead = null;
let watchingRecipientRestores = false;
let lastHeight;
let lastReady;

function reportSize() {
  if (!embeddedContent) return;
  const height = Math.ceil(embeddedContent.getBoundingClientRect().height);
  const ready = !contextInvalidated && !!settingsUid && !form.hidden;
  if (height === lastHeight && ready === lastReady) return;
  lastHeight = height;
  lastReady = ready;
  window.parent.postMessage({ type: MAIL_SETTINGS_HEIGHT_MESSAGE, height, ready }, gameOrigin);
}

if (embedded) {
  document.documentElement.classList.add('embedded');
  new ResizeObserver(reportSize).observe(embeddedContent);
}
if (restoring) document.documentElement.classList.add('restoring');

const nativePermission = { permissions: ['nativeMessaging'] };
const recipientEmailSelector = 'input[type="email"]';
const accountUnavailable = '无法确认当前游戏账号。进入游戏后点「重新读取账号」。';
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

function send(action, data) {
  return chrome.runtime.sendMessage({ type: MAIL_MESSAGE, action, ...data });
}

function accountQuery(uid) {
  return `?uid=${encodeURIComponent(uid)}`;
}

/** @param {HTMLElement} element 接收状态文本的位置。 */
function show(element, text, error = false) {
  element.textContent = text;
  element.classList.toggle('error', error);
}

function showContextInvalidated(error) {
  if (contextInvalidated) return true;
  if (!/extension context invalidated/i.test(String(error?.message || error))) return false;
  contextInvalidated = true;
  fields.disabled = true;
  accountSelect.disabled = true;
  retryAccount.hidden = true;
  restoreButton.disabled = true;
  reloadPage.textContent = embedded ? '刷新游戏页' : '刷新配置页';
  reloadPage.hidden = false;
  startButton.hidden = true;
  probeButton.hidden = true;
  gatewayInstall.hidden = true;
  authLink.hidden = true;
  show(formStatus, `扩展连接已失效。请${reloadPage.textContent}后重新连接。`, true);
  show(gatewayStatus, '刷新页面后重新检查网关。');
  reportSize();
  return true;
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

function renderRecipients(settings) {
  clearButton.disabled = !settings.hasAuthCode && !settings.recipients.length;
  recipients.replaceChildren(
    ...(settings.recipients.length ? settings.recipients.map(makeRow) : [makeRow()]),
  );
  updateRecipientControls();
}

function render(settings) {
  from.value = settings.from;
  updateSavedCode(settings.hasAuthCode);
  renderRecipients(settings);
}

function syncFieldsAccess() {
  fields.disabled = contextInvalidated || writingSettings || !settingsUid || !!recipientRead;
}

async function refreshRestoredRecipients() {
  const uid = settingsUid;
  const read = {};
  recipientRead = read;
  syncFieldsAccess();
  try {
    const settings = await send('load');
    if (contextInvalidated || recipientRead !== read || uid !== settingsUid) return;
    if (settings?.uid !== uid || !Array.isArray(settings.recipients))
      throw new Error(accountUnavailable);
    renderRecipients(settings);
    show(formStatus, '收件名单已从设置备份更新。');
  } catch (error) {
    if (recipientRead !== read || showContextInvalidated(error)) return;
    settingsUid = '';
    retryAccount.hidden = false;
    show(formStatus, '收件名单已更新。请重新读取账号后再保存。', true);
  } finally {
    if (recipientRead === read) {
      recipientRead = null;
      syncFieldsAccess();
    }
  }
}

function watchRecipientRestores() {
  if (watchingRecipientRestores) return;
  chrome.runtime.onMessage?.addListener((message, sender) => {
    if (
      !contextInvalidated &&
      settingsUid &&
      sender.id === chrome.runtime.id &&
      message?.type === MAIL_RECIPIENTS_RESTORED_MESSAGE &&
      message.uid === settingsUid
    ) {
      refreshRestoredRecipients();
    }
  });
  watchingRecipientRestores = true;
}

function showRecipientRestore(settings) {
  const rows = settings.restoreRecipients;
  restoreBack.href = accountQuery(settings.uid);
  restorePanel.hidden = false;
  restoreButton.hidden = !Array.isArray(rows);
  if (!Array.isArray(rows)) {
    restoreNote.textContent = '此收件人导入已失效，请从设置备份重新导入。';
    return;
  }
  restoreNote.textContent = rows.length
    ? '导入将替换当前角色的收件名单。这个角色已有的发件邮箱和授权码会保留。'
    : '备份的收件名单为空。导入后将清空当前角色的收件人，保留发件邮箱和授权码。';
  restoreList.replaceChildren(
    ...rows.map(({ email, enabled }) => {
      const item = document.createElement('li');
      item.textContent = `${email}（${enabled ? '已勾选' : '未勾选'}）`;
      return item;
    }),
  );
}

async function updateGateway(start = false) {
  if (contextInvalidated || probeButton.disabled) return;
  probeButton.disabled = true;
  startButton.disabled = true;
  show(gatewayStatus, start ? '正在启动网关…' : '正在检查网关…');
  let status;
  try {
    canLaunch = start
      ? canLaunch || (await chrome.permissions.request(nativePermission))
      : await chrome.permissions.contains(nativePermission);
    if (contextInvalidated) return;
    status =
      start && !canLaunch ? 'permission-denied' : (await send(start ? 'start' : 'probe'))?.status;
  } catch (error) {
    if (showContextInvalidated(error)) return;
    if (start && !canLaunch) status = 'permission-denied';
  }
  if (contextInvalidated) return;
  const permissionDenied = status === 'permission-denied';
  if (permissionDenied) canLaunch = false;
  show(gatewayStatus, gatewayMessages[status] || '无法确认网关状态', status !== 'online');
  gatewayInstall.hidden = status !== 'launcher-unavailable';
  authLink.hidden = !embedded || !settingsUid || !permissionDenied;
  startButton.hidden = status === 'online';
  startButton.textContent = canLaunch ? '重试启动' : '授权并启动';
  startButton.disabled = false;
  probeButton.disabled = false;
}

function checkWrite(result, expected, failureMessage) {
  if (result?.status === 'account-unavailable') {
    settingsUid = '';
    authLink.hidden = true;
    form.hidden = true;
    accountLabel.textContent = '';
    if (embedded) accountScope.hidden = true;
    render({ from: '', recipients: [], hasAuthCode: false });
    retryAccount.hidden = false;
    reportSize();
    throw new Error(accountUnavailable);
  }
  if (result?.status !== expected) throw new Error(result?.error || failureMessage);
}

async function loadSettings() {
  if (!embedded && requestedUid === null) {
    const result = await send('accounts');
    if (contextInvalidated) return;
    if (!Array.isArray(result?.accounts)) throw new Error('游戏账号读取失败，请重试。');
    if (!result.accounts.length) {
      show(formStatus, '请先在账号管理中录入游戏账号，或从游戏内打开活动邮件设置。');
      return;
    }
    for (const { uid, name } of result.accounts) {
      const option = document.createElement('option');
      option.value = uid;
      option.textContent = name ? `${name} · UID ${uid}` : `UID ${uid}`;
      accountSelect.append(option);
    }
    accountPicker.hidden = false;
    show(formStatus, '');
    return;
  }

  if (!embedded) {
    switchAccount.hidden = false;
    accountScope.hidden = false;
  }
  const settings = await send('load');
  if (contextInvalidated) return;
  if (settings?.status === 'account-unavailable') throw new Error(accountUnavailable);
  if (!settings?.uid || (!restoring && !Array.isArray(settings.recipients))) {
    throw new Error('邮箱配置读取失败，请重试。');
  }

  settingsUid = settings.uid;
  accountLabel.textContent = `当前角色 UID ${settingsUid}`;
  accountScope.hidden = false;
  if (restoring) {
    showRecipientRestore(settings);
    show(formStatus, '');
    return;
  }
  authLink.href = accountQuery(settingsUid);
  render(settings);
  form.hidden = false;
  syncFieldsAccess();
  watchRecipientRestores();
  let note = '';
  if (settings.usesLegacySender) {
    note = '已带入旧版发件邮箱，请为当前角色添加收件人后保存。';
  } else if (!settings.hasAuthCode && settings.recipients.length) {
    note = '收件人已保存。填写发件邮箱和 SMTP 授权码后即可发送提醒。';
  }
  show(formStatus, note);
}

async function readAccount() {
  if (contextInvalidated || retryAccount.disabled) return;
  retryAccount.disabled = true;
  show(formStatus, '正在读取游戏账号…');
  try {
    await loadSettings();
    retryAccount.hidden = true;
  } catch (error) {
    if (!showContextInvalidated(error)) {
      retryAccount.hidden = false;
      show(formStatus, error.message || '邮箱配置读取失败，请重试。', true);
    }
  } finally {
    retryAccount.disabled = false;
    reportSize();
    if (!restoring) updateGateway();
  }
}

retryAccount.addEventListener('click', readAccount);
reloadPage.addEventListener('click', () => {
  if (!contextInvalidated) return;
  if (embedded) window.parent.postMessage({ type: MAIL_SETTINGS_RELOAD_MESSAGE }, gameOrigin);
  else window.location.reload();
});

restoreButton.addEventListener('click', async () => {
  if (contextInvalidated || !restoring || !settingsUid) return;
  restoreButton.disabled = true;
  try {
    const result = await send('backup-restore');
    if (contextInvalidated) return;
    if (result?.status === 'restore-unavailable') {
      restoreButton.hidden = true;
      show(formStatus, '此收件人导入已失效，请从设置备份重新导入。', true);
      return;
    }
    checkWrite(result, 'restored', '收件人导入失败，请重试。');
    window.location.replace(accountQuery(settingsUid));
  } catch (error) {
    if (!showContextInvalidated(error)) show(formStatus, error.message, true);
  } finally {
    restoreButton.disabled = contextInvalidated;
  }
});

accountSelect.addEventListener('change', () => {
  if (accountSelect.value) location.search = accountQuery(accountSelect.value);
});

addButton.addEventListener('click', () => {
  const row = makeRow();
  recipients.append(row);
  updateRecipientControls();
  row.querySelector(recipientEmailSelector).focus();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (fields.disabled) return;
  const draft = {
    from: from.value.trim(),
    smtpAuthCode: authCode.value,
    recipients: Array.from(recipients.children, (row) => ({
      email: row.querySelector(recipientEmailSelector).value.trim(),
      enabled: row.querySelector('input[type="checkbox"]').checked,
    })),
  };
  if (!draft.recipients.length) return;
  writingSettings = true;
  syncFieldsAccess();
  try {
    const result = await send('save', { uid: settingsUid, settings: draft });
    if (contextInvalidated) return;
    checkWrite(result, 'saved', '邮箱配置保存失败');
    from.value = draft.from;
    updateSavedCode(true);
    show(formStatus, '邮箱配置已保存');
    updateGateway();
  } catch (error) {
    if (!showContextInvalidated(error)) show(formStatus, error.message, true);
  } finally {
    writingSettings = false;
    syncFieldsAccess();
  }
});

clearButton.addEventListener('click', async () => {
  if (fields.disabled) return;
  writingSettings = true;
  syncFieldsAccess();
  try {
    const result = await send('clear', { uid: settingsUid });
    if (contextInvalidated) return;
    checkWrite(result, 'cleared', '邮箱配置清空失败');
    render({ from: '', recipients: [], hasAuthCode: false });
    show(formStatus, '邮箱配置已清空');
  } catch (error) {
    if (!showContextInvalidated(error)) show(formStatus, error.message, true);
  } finally {
    writingSettings = false;
    syncFieldsAccess();
  }
});

startButton.addEventListener('click', () => updateGateway(true));
probeButton.addEventListener('click', () => updateGateway());
readAccount();
