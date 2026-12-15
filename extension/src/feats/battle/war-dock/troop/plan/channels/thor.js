/**
 * 渠道：雷神特训（仅雷神规格；消耗普通兵换雷神，额度受 canUse/保护量约束）。
 */
import { channel, emptyCost } from '../shared.js';

export const ROUTE = 'thor';
export const KEY = 'thor';

/**
 * @param {object} ctx 计划上下文
 * @returns {object[]} 渠道行
 */
export function evaluate(ctx) {
  if (ctx.tier !== 'thor') {
    return [channel(KEY, 'skip', 'exact', '非雷神规格')];
  }
  var th = ctx.snap.thor;
  if (!th) {
    return [channel(KEY, 'skip', 'blocked', '雷神特训数据未就绪')];
  }
  var kThor = Math.min(
    Math.max(0, ctx.need - ctx.covered),
    Math.max(0, Number(th.maxNum) || 0),
    typeof ctx.snap.protect === 'function'
      ? Math.max(0, ctx.snap.protect(th.needArmyId))
      : Math.max(0, Number(th.needArmyAvailable) || 0),
  );
  var hc = channel(
    KEY,
    kThor > 0 ? 'use' : 'skip',
    'exact',
    kThor > 0 ? '' : '特训额度/消耗兵不足',
  );
  hc.take = kThor;
  hc.timeSec = (Number(th.timeSecPerUnit) || 0) * kThor;
  hc.cost = emptyCost();
  var resKeys = Object.keys(th.costRes || {});
  for (var r = 0; r < resKeys.length; r++) {
    hc.cost.res[resKeys[r]] = (Number(th.costRes[resKeys[r]]) || 0) * kThor;
  }
  if (kThor > 0) ctx.covered += kThor;
  return [hc];
}
