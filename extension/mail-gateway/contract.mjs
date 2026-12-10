export const MAIL_MESSAGE = 'pcc-activity-mail';
export const MAIL_SETTINGS_PAGE = 'mail-gateway/settings.html';
export const MAIL_SERVICE = 'pocketcc-activity-mail';
export const MAIL_PORT = 17879;
export const MAIL_GATEWAY = `http://127.0.0.1:${MAIL_PORT}`;
export const MAIL_HEADER = 'x-pocketcc-mail';

/** @param {string} extensionId Chrome 扩展 ID，开发版和发布版分别注册。 */
export function mailHostName(extensionId) {
  return `net.pocketcc.mail_gateway.${extensionId}`;
}

const email = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/** @param {object} value QQ 发件邮箱、SMTP 授权码和收件邮箱。 */
export function normalizeMailSettings(value) {
  const from = typeof value?.from === 'string' ? value.from.trim() : '';
  const smtpAuthCode =
    typeof value?.smtpAuthCode === 'string' ? value.smtpAuthCode.replace(/\s+/g, '') : '';
  const input = Array.isArray(value?.to) ? value.to.join(',') : value?.to;
  const to =
    typeof input === 'string' ? [...new Set(input.split(/[,，;；\s]+/).filter(Boolean))] : [];
  if (!email.test(from) || !/@(?:qq|foxmail)\.com$/i.test(from)) {
    throw new Error('请填写 QQ 发件邮箱');
  }
  if (!smtpAuthCode) throw new Error('请填写 QQ 邮箱的 SMTP 授权码');
  if (!to.length || to.some((item) => !email.test(item))) throw new Error('请填写有效的收件邮箱');
  return { from, smtpAuthCode, to };
}
