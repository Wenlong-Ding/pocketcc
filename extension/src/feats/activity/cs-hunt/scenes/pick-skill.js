/**
 * feats/activity/cs-hunt/scenes/pick-skill.js —— 「奇妙新科技」(pickSkill, eventSpecId 1004xx/4004xx) 场景执行。
 *
 * 交互（用户口径 + §9.2 + 借鉴竞对 eventPickSkill/skillPrioritys）：本场景 `eventPickSkillInfo.skillSpecIdList` 是若干候选科技，玩家选一个入背包。
 *   1. **③ 回合剪枝**：先知(specId9)/幸运(specId18) 若「背包持有 + 当前回合 > ROUND_MAX(10)」——剩余回合已消化不完（=溢出，与
 *      引擎 #tryLuckyOverflow 判据 held > ROUND_MAX-round 同口径），本回合既不作命中候选、也不因缺它而逼刷新；
 *   2. **④ top-2 刷新**：按 cfg.skillPool 优先级取前 2 族（剔被③剪枝者），若候选里凑不进任一 top-2 族且背包有全量刷新(23，仅本场景可用）→ `7551{23}` 重洗候选（≤ 2 次）再回下一拍重判；
 *   3. 刷新不可用/刷满 2 次仍无 top-2 → 按池取第一个未排除命中位；再无则**两级兜底**（#6）：先在未排除（未被③剪枝/非 helper 排除）位里随机一位，
 *      仅当候选**全被排除**（池空/全剪）时才迫于「不留空」从全量位随机取一个（此时可能选中刚被剪者，但白给一个科技优于什么都不选）。全员发（陪跑也能拿科技）。
 *
 * 控制权：由 engine-flow.js 分派命中本模块，只吃注入的 ctx（背包/刷新次数计数/幂等闸由 ctx 提供）。
 */
import { bits } from '../../../../core/game-api.js';
import { createLog } from '../../../../core/log.js';
import {
  REQ_EVENT_PICK_SKILL,
  SKILL_REFRESH,
  HELPER_EXCLUDE_SKILLS,
  SKILL_PROPHET,
  SKILL_LUCKY,
  SKILL_SAME_ROUND_REPEATABLE,
  ROUND_MAX,
} from '../constants.js';
import { chooseByPool, skillGroupRep, skillName } from '../skills.js';

/** feat 日志器（与引擎同一 CS-HUNT 命名空间；只留 pickSkill 决策留痕，供实机复盘「有幸运为何没选」） */
const log = createLog('CSHUNT');

/**
 * 场景执行入口。
 * @param {object} ctx engine-flow 注入的运行上下文
 * @returns {Promise<void>}
 */
export async function handle(ctx) {
  var key = ctx.round + ':skill';
  if (ctx.done(key)) return;
  var psi = ctx.ei.eventPickSkillInfo;
  if (!psi || !Array.isArray(psi.skillSpecIdList) || !psi.skillSpecIdList.length) return;
  var candidates = psi.skillSpecIdList.map(Number);
  // 陪跑不选「只对领奖有意义」的科技（HELPER_EXCLUDE_SKILLS = 幸运降临18 + 安全锁定17）：两者一个翻倍奖励、一个保护奖励，
  //   而 rollDice/pickReward 两个领奖场景已对陪跑早退（不发 7534/7535）——陪跑选了纯属浪费科技槽位，
  //   故从「按池命中」与「随机兜底」双双排除（主跑不受影响，正常按池选）。
  var exclude = ctx.isMain() ? [] : HELPER_EXCLUDE_SKILLS.slice();
  // ③ 先知/幸运按「持有 + 本次选中(+1) + 回合」剪枝（借鉴竞对 skillPrioritys 选技 a=1）：选中后持有量 +1，
  //   若 held+1+round > ROUND_MAX 则剩余窗已消化不完（选中即成多余一张），既不作命中位、也不因缺它而逼 top-2 刷新。
  //   需背包张数→先保背包落地（ensureBackpack 幂等缓存，未就绪时 count=0、自然退化为不剪枝）。
  //   例：r9 已持 1 张幸运，再选一张将持 2 张（1+1+9>10），r9/r10 窗只能消化 1 张→剪；r8 持 1 张时 1+1+8=10 不剪。
  //   与 #tryLuckyOverflow/overflow-burn 的持有判据 held+round>ROUND_MAX 同源，差别仅在选技前 +1 计入本次入包。
  await ctx.ensureBackpack();
  var yieldPruned = [];
  if (ctx.backpackCount(SKILL_PROPHET) + 1 + ctx.round > ROUND_MAX) {
    if (exclude.indexOf(SKILL_PROPHET) < 0) exclude.push(SKILL_PROPHET);
    yieldPruned.push(SKILL_PROPHET);
  }
  if (ctx.backpackCount(SKILL_LUCKY) + 1 + ctx.round > ROUND_MAX) {
    if (exclude.indexOf(SKILL_LUCKY) < 0) exclude.push(SKILL_LUCKY);
    yieldPruned.push(SKILL_LUCKY);
  }
  // ③b 非可重复科技重复/溢出剪枝：候选会加入第 held+1 张，若超过剩余窗口容量（r<10: ROUND_MAX-round；r10 仍留 1 次终局/返程位）
  //   则剪掉，避免如 D 场 r9 已持 2:1 仍选候选 2 → r10 pending 2 阻塞残留；10/26 同回合可重复不剪，9/18 沿用上方既有判据。
  var dupPruned = [];
  var capacity = Math.max(1, ROUND_MAX - ctx.round);
  for (var qi = 0; qi < candidates.length; qi++) {
    var qid = candidates[qi];
    if (qid === SKILL_PROPHET || qid === SKILL_LUCKY) continue;
    if (SKILL_SAME_ROUND_REPEATABLE.indexOf(qid) >= 0) continue;
    if (exclude.indexOf(qid) >= 0) continue;
    var heldQ = ctx.backpackCount(qid);
    var occupiedQ = heldQ;
    if (ctx.round >= ROUND_MAX) occupiedQ += ctx.pendingCount(qid) + (ctx.usedInRound(qid) ? 1 : 0);
    if (occupiedQ + 1 > capacity) {
      exclude.push(qid);
      dupPruned.push(qid);
    }
  }
  // ③ 剪枝命中留痕（玩家反馈 r9 候选有幸运降临却没选）：幸运/先知就在候选位却因「持有+1+回合>10」被剪时写明判据，
  //   使「池序让位」与「剪枝让位」可远程区分（此前 pickSkill 择位零日志，warn「背包没幸运」无从对上决策依据）
  for (var pi = 0; pi < yieldPruned.length; pi++) {
    var pruned = yieldPruned[pi];
    if (candidates.indexOf(pruned) >= 0) {
      log.info(
        'pick-skill: pruned-yield round=%d candidate contains %s, held %d + 1 + round %d > %d (cannot digest the rest in remaining window)',
        ctx.round,
        skillName(pruned),
        ctx.backpackCount(pruned),
        ctx.round,
        ROUND_MAX,
      );
    }
  }
  for (var di = 0; di < dupPruned.length; di++) {
    var did = dupPruned[di];
    log.info(
      'pick-skill: pruned-duplicate/overflow round=%d candidate %s(%d) held %d + 1 > capacity %d (cannot digest extra copy in remaining window)',
      ctx.round,
      skillName(did),
      did,
      ctx.backpackCount(did),
      capacity,
    );
  }
  var pool = Array.isArray(ctx.cfg.skillPool) ? ctx.cfg.skillPool : [];
  // top-2 优先族代表 id（剔除被③剪枝的族——它们已不可选，不应因缺它而白刷）；池不足 2 族则有几个取几个。
  var topReps = [];
  for (var t = 0; t < pool.length && topReps.length < 2; t++) {
    var rep = skillGroupRep(pool[t]);
    if (exclude.indexOf(rep) >= 0 || topReps.indexOf(rep) >= 0) continue;
    topReps.push(rep);
  }
  // ④ 候选里是否存在未被排除、且归族命中 top-2 的位（借鉴竞对 eventPickSkill hasTopTwo）。
  var hasTop2 = false;
  if (topReps.length) {
    for (var c = 0; c < candidates.length; c++) {
      if (exclude.indexOf(candidates[c]) >= 0) continue;
      if (topReps.indexOf(skillGroupRep(candidates[c])) >= 0) {
        hasTop2 = true;
        break;
      }
    }
  }
  // 无 top-2 且可刷新（本回合刷新 <2）→ 重洗候选、下一拍重判（刷后无论有无 top-2 都会走下方择位/兜底）。
  if (
    topReps.length &&
    !hasTop2 &&
    ctx.canUse(SKILL_REFRESH) &&
    ctx.canPhase(SKILL_REFRESH) &&
    ctx.refreshCount(ctx.round) < 2
  ) {
    ctx.bumpRefresh(ctx.round);
    await ctx.useSkill(SKILL_REFRESH, 'refresh-skill');
    ctx.invalidateBackpack();
    return;
  }
  // 择位：按池优先级取第一个未排除命中位；无命中走**两级兜底**（#6，不留空）：
  //   一级：从「未排除」（未被③剪枝且非 helper 排除）候选位里随机取一位；
  //   二级：候选全被排除时（池空/全剪），迫于不留空从全量候选随机取一位（可能选中刚被剪的科技，但优于什么都不选）。
  var pos = chooseByPool(pool, candidates, exclude);
  if (pos === 0) {
    var slots = [];
    for (var i = 0; i < candidates.length; i++)
      if (exclude.indexOf(candidates[i]) < 0) slots.push(i + 1);
    if (!slots.length) {
      // 二级兜底：全被排除时优先选「非重复溢出」候选（即使因 helper/9/18 排除），避免无声随机选回重复科技；只有全为重复项才被迫任选并留痕
      for (var si = 0; si < candidates.length; si++)
        if (dupPruned.indexOf(candidates[si]) < 0) slots.push(si + 1);
      if (!slots.length) {
        log.info(
          'pick-skill: all candidates pruned/duplicate round=%d candidates[%s] exclude[%s], forced random pick',
          ctx.round,
          candidates.join(','),
          JSON.stringify(exclude),
        );
      }
    }
    pos = slots.length
      ? slots[Math.floor(Math.random() * slots.length)] // 一级：优先未排除位 / 二级：非重复候补
      : 1 + Math.floor(Math.random() * candidates.length); // 二级：全为重复项，不留空
  }
  ctx.markDone(key);
  // 择位决策留痕：候选/池序/背包持有/排除集/命中位一次记全（每跑仅数次，info 不刷屏），
  //   回看即可判定「候选有幸运却没选」是池序在前（诱敌等先命中）还是被③剪枝
  log.info(
    'pick-skill round=%d: candidates[%s]->pos=%d(%s) | pool=%s | held lucky%d/prophet%d | exclude=%s',
    ctx.round,
    candidates.join(','),
    pos,
    skillName(candidates[pos - 1]),
    pool,
    ctx.backpackCount(SKILL_LUCKY),
    ctx.backpackCount(SKILL_PROPHET),
    exclude,
  );
  await ctx.sendPB(
    REQ_EVENT_PICK_SKILL,
    { treasureId: bits.int64(ctx.treasureId), round: ctx.round, pos: pos },
    'pick-skill',
  );
  ctx.invalidateBackpack(); // 新选科技入包，背包缓存作废
}
