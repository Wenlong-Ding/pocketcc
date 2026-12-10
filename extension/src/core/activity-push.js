/** @type {number} 泰坦祝福新箱广播，载荷含 x/y/endTime。 */
export const CMD_PUSH_GIFT = 13226;

/** @type {{id:string, label:string, dropType:number, getType:number}[]} 花车投放类型与拾取类型配对表。 */
export const FLOATS = [
  { id: 'CHIP_BLESSING', label: '芯片祝福', dropType: 256, getType: 257 },
  { id: 'NEWYEAR2026_PINBALL', label: '2026新年弹珠', dropType: 287, getType: 288 },
];

/** @type {number} ChatShareLinkType.PARADE_FLOAT_MARCH_SHARE */
const PARADE_SHARE_TYPE = 38;
const floatsByDrop = new Map(FLOATS.map((float) => [String(float.dropType), float]));

/**
 * 识别 chatpush 上的花车分享卡。行军 ID、时效和额度由领取功能按需检查。
 * @param {object} msg 聊天 socket 的单条推送
 * @returns {{float:(typeof FLOATS)[number],extra:object}|null}
 */
export function readParadeShare(msg) {
  if (typeof msg?.m !== 'string' || !msg.m.startsWith('link')) return null;
  let card = msg.llm;
  if (typeof card === 'string') {
    try {
      card = JSON.parse(card);
    } catch (err) {
      return null;
    }
  }
  if (card?.t !== PARADE_SHARE_TYPE || !card.extra) return null;
  const float = floatsByDrop.get(String(card.extra.marchType));
  return float ? { float, extra: card.extra } : null;
}
