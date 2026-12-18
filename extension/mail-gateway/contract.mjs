export const MAIL_MESSAGE = 'pcc-activity-mail';
export const MAIL_SETTINGS_PAGE = 'mail-gateway/settings.html';
export const MAIL_SETTINGS_EMBED_QUERY = '?embed=1';
export const MAIL_SETTINGS_HEIGHT_MESSAGE = 'pcc-activity-mail-height';
export const MAIL_SERVICE = 'pocketcc-activity-mail';
export const MAIL_PORT = 17879;
export const MAIL_GATEWAY = `http://127.0.0.1:${MAIL_PORT}`;
export const MAIL_HEADER = 'x-pocketcc-mail';

/** @param {string} extensionId Chrome 扩展 ID，开发版和发布版分别注册。 */
export function mailHostName(extensionId) {
  return `net.pocketcc.mail_gateway.${extensionId}`;
}

const email = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const invalidRecipient = '请填写有效的收件邮箱';

/** @param {object} value QQ 发件邮箱和 SMTP 授权码。 */
function normalizeSender(value) {
  const from = typeof value?.from === 'string' ? value.from.trim() : '';
  const smtpAuthCode =
    typeof value?.smtpAuthCode === 'string' ? value.smtpAuthCode.replace(/\s+/g, '') : '';
  if (!email.test(from) || !/@(?:qq|foxmail)\.com$/i.test(from)) {
    throw new Error('请填写 QQ 发件邮箱');
  }
  if (!smtpAuthCode) throw new Error('请填写 QQ 邮箱的 SMTP 授权码');
  return { from, smtpAuthCode };
}

/** @param {object} value 发送给本机网关的邮箱配置。 */
export function normalizeMailSettings(value) {
  const sender = normalizeSender(value);
  const input = Array.isArray(value?.to) ? value.to.join(',') : value?.to;
  const to =
    typeof input === 'string' ? [...new Set(input.split(/[,，;；\s]+/).filter(Boolean))] : [];
  if (!to.length || to.some((item) => !email.test(item))) throw new Error(invalidRecipient);
  return { ...sender, to };
}

/** @param {object} value 扩展保存的邮箱配置，旧收件地址视为全部勾选。 */
export function normalizeMailPreferences(value) {
  if (value?.recipients === undefined) {
    const { from, smtpAuthCode, to } = normalizeMailSettings(value);
    return { from, smtpAuthCode, recipients: to.map((email) => ({ email, enabled: true })) };
  }
  const sender = normalizeSender(value);
  if (!Array.isArray(value.recipients) || !value.recipients.length) {
    throw new Error(invalidRecipient);
  }
  const recipients = Array.from(value.recipients, (row) => {
    const address = typeof row?.email === 'string' ? row.email.trim() : '';
    if (!email.test(address) || typeof row?.enabled !== 'boolean') {
      throw new Error(invalidRecipient);
    }
    return { email: address, enabled: row.enabled };
  });
  return { ...sender, recipients };
}
