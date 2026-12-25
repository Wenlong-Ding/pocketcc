export const WECHAT_SETTINGS_FIELD = 'wechatSettings';

const appIdPattern = /^wx[a-f0-9]{16}$/i;
const appSecretPattern = /^[a-f0-9]{32}$/i;
const openIdPattern = /^[a-z0-9_-]{1,128}$/i;
const templateIdPattern = /^[a-z0-9_-]{1,128}$/i;

/**
 * @typedef {object} WechatBackupSettings
 * @property {string} appId
 * @property {string} paradeTemplateId
 * @property {string} titanTemplateId
 * @property {{openId:string, enabled:boolean}[]} recipients
 * @property {boolean} enabled
 */

function requiredValue(value, pattern, error) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!pattern.test(normalized)) throw new Error(error);
  return normalized;
}

/** @returns {WechatBackupSettings} 备份字段白名单，凭证留在扩展后台。 */
export function normalizeWechatBackupSettings(value) {
  const appId = requiredValue(value?.appId, appIdPattern, '请填写有效的公众号 AppID');
  const paradeTemplateId = requiredValue(
    value.paradeTemplateId,
    templateIdPattern,
    '请填写有效的花车空投模板 ID',
  );
  const titanTemplateId = requiredValue(
    value.titanTemplateId,
    templateIdPattern,
    '请填写有效的藏宝图模板 ID',
  );
  if (!Array.isArray(value.recipients)) throw new Error('请填写有效的微信 OpenID');
  const recipients = Array.from(value.recipients, (row) => {
    if (typeof row?.enabled !== 'boolean') throw new Error('请选择微信收件人状态');
    return {
      openId: requiredValue(row.openId, openIdPattern, '请填写有效的微信 OpenID'),
      enabled: row.enabled,
    };
  });
  if (typeof value.enabled !== 'boolean') throw new Error('请选择公众号自动通知状态');
  return { appId, paradeTemplateId, titanTemplateId, recipients, enabled: value.enabled };
}

/** 保存公众号设置时，后台随后将 AppSecret 加密落盘。 */
export function normalizeWechatPreferences(value) {
  const settings = normalizeWechatBackupSettings({ ...value, enabled: value?.enabled === true });
  const appSecret = requiredValue(
    value?.appSecret,
    appSecretPattern,
    '请填写有效的公众号 AppSecret',
  );
  return { ...settings, appSecret };
}

export function isValidWechatDelivery({ appId, appSecret, templateId, to }) {
  return (
    appIdPattern.test(appId) &&
    appSecretPattern.test(appSecret) &&
    templateIdPattern.test(templateId) &&
    Array.isArray(to) &&
    to.length > 0 &&
    to.every((openId) => typeof openId === 'string' && openIdPattern.test(openId))
  );
}
