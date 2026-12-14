/**
 * ship-model.js —— 夺宝飞船个人奖励的纯状态投影（零 import，node 直测）。
 *
 * 口径逐项对齐公开客户端（game-subpack2：SnatchTreasureRewardNode / SnatchTreasureRewardItem）：
 *   档位可领：`myScore >= treasure_build_personal_score` 且 id 不在 7989 应答的 `receiveList`（本地已发账并入）；
 *   无限宝箱：`_maxScore = 档位表最大（按 id 排序后最后一行）treasure_build_personal_score`，
 *     `infinite_personal_box = "预览奖励|每档分 t|上限 o"`，可领次数 =
 *     `min(o, floor((myScore - _maxScore)/t)) - overReceive`（myScore 必须严格大于 _maxScore）。
 * 所有字段做严格数值校验：表行/应答畸形一律当不可领（fail-closed），绝不因 NaN 参与比较而误发 7991。
 */

/**
 * 个人奖励档位表行 → 规范档位（只收 id>0 且门槛 >=0 的行，按 id 升序，与服务端 specId 语义一致）。
 * @param {object[]} rows l10n.tableRows('treasure_build_personal_reward') 原始行
 * @returns {Array<{id:number, score:number}>}
 */
export function parseRewardTiers(rows) {
  const arr = Array.isArray(rows) ? rows : [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const r = arr[i] || {};
    const id = Number(r.id);
    const score = Number(r.treasure_build_personal_score);
    if (!(id > 0) || !(score >= 0)) continue;
    out.push({ id: id, score: score });
  }
  out.sort((a, b) => a.id - b.id);
  return out;
}

/**
 * treasure_ship_para[1].infinite_personal_box 配置串 → 无限宝箱参数。
 * 客户端只认三段 `"预览|t|o"`（3===e.length）；t>0 且 o>=0 才参与计算，否则当未配置。
 * @param {*} text 配置原值
 * @returns {{step:number, max:number}|null}
 */
export function parseInfiniteBox(text) {
  const parts = typeof text === 'string' ? text.split('|') : [];
  if (parts.length !== 3) return null;
  const step = Number(parts[1]);
  const max = Number(parts[2]);
  if (!(step > 0) || !(max >= 0)) return null;
  return { step: step, max: max };
}

/**
 * 运输时机（用户口径 2026-12-15：攒够当日获取上限后每天只运一批，避免有料就拉线）。
 *   配表缺失（limit<=0）退回旧口径「有材料就运」，保证功能不因表未就绪而哑火；
 *   当日批次闩按服务器日界判：同一 dayStart 已成功运过就等次日，dayStart<=0（时钟未知）时不设闩，
 *   仍由在途上限与 902 在途去重兜底。
 * @param {number} amount 背包当前材料数
 * @param {number} limitDay 配表 ship_material_limit_day（当日获取上限）
 * @param {number} dayStart 服务器当日 0 点绝对毫秒（gameData.serverDayStartMs()）
 * @param {number} lastSentDay 上一次成功运输所属 dayStart（0=本会话未运过）
 * @returns {boolean} 是否该发本次运输
 */
export function shouldShipTransport(amount, limitDay, dayStart, lastSentDay) {
  const n = Number(amount) || 0;
  if (!(n > 0)) return false;
  const limit = Number(limitDay) || 0;
  if (!(limit > 0)) return true;
  if (n < limit) return false;
  return !(dayStart > 0 && Number(lastSentDay) === dayStart);
}

/**
 * 由 7989 应答态 + 档位表 + 宝箱配置算本轮可领项。
 * @param {object|null} info 7989 应答（myScore/receiveList/overReceive；Int64 时间等字段不参与）
 * @param {Array<{id:number, score:number}>} tiers parseRewardTiers 产物（升序）
 * @param {{step:number, max:number}|null} box parseInfiniteBox 产物
 * @param {Set<number>|null} claimed 本会话已成功发出的档位 specId（应答的 receiveList 可能滞后）
 * @param {number} overSeen 无限宝箱已领次数下界（max(服务器 overReceive, 本地成功计数)）
 * @returns {{tiers:number[], boxes:number}} 待发 specId 列表（档位升序）与宝箱次数
 */
export function planShipClaims(info, tiers, box, claimed, overSeen) {
  const out = { tiers: [], boxes: 0 };
  if (!info || typeof info !== 'object' || Array.isArray(info)) return out;
  const myScore = Number(info.myScore);
  if (!(myScore >= 0)) return out;
  const received = new Set();
  const list = Array.isArray(info.receiveList) ? info.receiveList : [];
  for (let i = 0; i < list.length; i++) received.add(Number(list[i]));
  const list2 = Array.isArray(tiers) ? tiers : [];
  for (let j = 0; j < list2.length; j++) {
    const t = list2[j];
    if (!t || !(t.id > 0) || !(t.score >= 0)) continue;
    if (myScore < t.score) continue;
    if (received.has(t.id) || (claimed && claimed.has(t.id))) continue;
    out.tiers.push(t.id);
  }
  if (list2.length && box) {
    const maxScore = list2[list2.length - 1].score;
    if (myScore > maxScore) {
      const total = Math.min(box.max, Math.floor((myScore - maxScore) / box.step));
      const over = Number(overSeen) || 0;
      out.boxes = Math.max(0, total - over);
    }
  }
  return out;
}
