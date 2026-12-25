const emptySettings = {
  enabled: false,
  appId: '',
  hasAppSecret: false,
  paradeTemplateId: '',
  titanTemplateId: '',
  recipients: [],
};
const restoreNote = '公众号配置已从设置备份更新。';

const actions = {
  'wechat-save': { pending: '正在保存…', expected: 'saved', success: '公众号配置已保存。' },
  'wechat-clear': { pending: '正在清空…', expected: 'cleared', success: '公众号配置已清空。' },
  'wechat-test': {
    pending: '正在发送测试消息…',
    expected: 'sent',
    success: '微信已受理测试消息。',
  },
};

const deliveryErrors = {
  'not-configured': '请先保存公众号配置。',
  'no-enabled-recipients': '请勾选接收人后保存。',
  'wechat-secret-unavailable': '无法使用本机保存的 AppSecret，请重新填写并保存。',
  'wechat-partial': '部分接收人投递失败。',
  'wechat-failed': '微信拒绝发送或请求失败。',
  expired: '已超过发送时限。',
};

export function bindWechatSettings({
  send,
  show,
  showContextInvalidated,
  resetAccount,
  bindRecipients,
}) {
  const card = document.getElementById('wechat-settings');
  const form = document.getElementById('wechat-form');
  const fields = document.getElementById('wechat-fields');
  const enabled = document.getElementById('wechat-enabled');
  const appId = document.getElementById('wechat-app-id');
  const appSecret = document.getElementById('wechat-app-secret');
  const paradeTemplate = document.getElementById('wechat-parade-template');
  const titanTemplate = document.getElementById('wechat-titan-template');
  const clear = document.getElementById('wechat-clear');
  const retry = document.getElementById('wechat-retry');
  const paradeTest = document.getElementById('wechat-test-parade');
  const titanTest = document.getElementById('wechat-test-titan');
  const status = document.getElementById('wechat-status');
  const recipients = bindRecipients('wechat', 'openId', onEdit);
  let current;

  function sync(scope) {
    fields.disabled = scope.busy || !scope.saved;
    const hasAppSecret = !!scope.saved?.hasAppSecret;
    const canReuseSecret = hasAppSecret && appId.value.trim() === scope.saved.appId;
    appSecret.required = !canReuseSecret;
    appSecret.placeholder = canReuseSecret ? '同一 AppID 可留空' : '';
    clear.disabled = !scope.saved?.appId;
    paradeTest.disabled = !hasAppSecret || scope.dirty;
    titanTest.disabled = paradeTest.disabled;
  }

  function onEdit() {
    if (!current?.saved) return;
    current.dirty = true;
    sync(current);
  }

  function render(scope, settings) {
    scope.saved = settings;
    scope.dirty = false;
    enabled.checked = settings.enabled;
    appId.value = settings.appId;
    appSecret.value = '';
    paradeTemplate.value = settings.paradeTemplateId;
    titanTemplate.value = settings.titanTemplateId;
    recipients.setRows(settings.recipients);
    sync(scope);
  }

  function isCurrent(scope, result) {
    if (scope !== current) return false;
    if (result?.status === 'account-unavailable' || (result?.uid && result.uid !== scope.uid)) {
      resetAccount();
      return false;
    }
    return true;
  }

  function finish(scope) {
    scope.busy = false;
    if (scope !== current) return;
    if (scope.restorePending) load(scope.uid, restoreNote);
    else sync(scope);
  }

  async function load(uid, note = '') {
    const scope = { uid, busy: true };
    current = scope;
    card.hidden = false;
    form.hidden = true;
    retry.hidden = true;
    appSecret.value = '';
    sync(scope);
    show(status, '正在读取公众号配置…');
    try {
      const result = await send('wechat-load');
      if (!isCurrent(scope, result)) return;
      if (result?.uid !== uid || !Array.isArray(result.recipients)) {
        throw new Error('公众号配置读取失败');
      }
      render(scope, result);
      form.hidden = false;
      const secretHint = result.appId && !result.hasAppSecret ? '填写 AppSecret 后保存。' : '';
      show(status, `${note}${secretHint}`);
    } catch (error) {
      if (scope !== current || showContextInvalidated(error)) return;
      show(status, '公众号配置读取失败，请重试。', true);
      retry.hidden = false;
    } finally {
      finish(scope);
    }
  }

  async function run(action, data) {
    const scope = current;
    if (!scope || fields.disabled) return;
    const { pending, expected, success } = actions[action];
    scope.busy = true;
    sync(scope);
    show(status, pending);
    try {
      const result = await send(action, {
        uid: scope.uid,
        revision: scope.saved.revision,
        ...data,
      });
      if (!isCurrent(scope, result)) return;
      if (result?.status === 'wechat-settings-changed') {
        load(scope.uid, '公众号配置已更新，请核对后重新操作。');
        return;
      }
      if (result?.status === expected) {
        if (expected === 'saved') {
          const saved = { ...data.settings, hasAppSecret: true, revision: result.revision };
          delete saved.appSecret;
          render(scope, saved);
        } else if (expected === 'cleared') {
          render(scope, { ...emptySettings, revision: result.revision });
        }
        show(status, success);
        return;
      }
      const reason =
        result?.status === 'invalid-settings' ? result.error : deliveryErrors[result?.status];
      const detail = Number.isSafeInteger(result?.errorCode)
        ? `（微信错误码 ${result.errorCode}）`
        : '';
      show(status, `${reason || '公众号操作失败，请重试。'}${detail}`, true);
    } catch (error) {
      if (scope === current && !showContextInvalidated(error)) {
        show(status, '公众号操作失败，请重试。', true);
      }
    } finally {
      finish(scope);
    }
  }

  function test(kind) {
    const saved = current?.saved;
    if (!saved?.hasAppSecret || current.dirty) return;
    run('wechat-test', { kind });
  }

  function invalidate() {
    current = null;
    fields.disabled = true;
    retry.hidden = true;
    appSecret.value = '';
    show(status, '刷新页面后重新读取公众号配置。');
  }

  form.addEventListener('input', onEdit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run('wechat-save', {
      settings: {
        enabled: enabled.checked,
        appId: appId.value.trim(),
        appSecret: appSecret.value.trim(),
        paradeTemplateId: paradeTemplate.value.trim(),
        titanTemplateId: titanTemplate.value.trim(),
        recipients: recipients.getRows(),
      },
    });
  });
  clear.addEventListener('click', () => run('wechat-clear'));
  retry.addEventListener('click', () => load(current.uid));
  paradeTest.addEventListener('click', () => test('parade'));
  titanTest.addEventListener('click', () => test('titan'));
  return {
    load,
    reloadAfterRestore(uid) {
      if (current?.uid === uid && current.busy) current.restorePending = true;
      else load(uid, restoreNote);
    },
    invalidate,
    hide() {
      invalidate();
      card.hidden = true;
    },
  };
}
