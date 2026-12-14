/**
 * feats/activity/cs-hunt/ship.js —— 夺宝飞船（SnatchTreasureShip）：材料建造 + 个人奖励自动领取。
 *
 * 玩法链路（公开客户端 CSHuntController/SnatchTreasureRewardNode 逐字 + 真机报文实证）：
 *   7989 拉飞船信息（x/y 所在地块、canMarch、myScore 个人积分、receiveList 已领档、overReceive 已领宝箱数）；
 *   902 marchType=160（CROSS_TREASURE_SHIP）零部队运输，`ext.treasureShipNum=N` = 本次运往飞船的材料数
 *     （客户端运输滑条默认拉满 = 背包全部材料；单次在途上限 treasure_ship_para[1].material_march_num）；
 *   7991 `{specId}` 领取个人奖励档位（specId = treasure_build_personal_reward 行 id）与无限宝箱（specId=-1）。
 *   21454 `{redCount}` 可领个人奖励红点推送（客户端 updateRewardRed），本模块仅作唤醒。
 *
 * 报文实证（dashcam-rec-20261214T181200/181312/181423，同名录制「夺宝材料运输」）：
 *   - 7989 req 恒 `{}`，resp 无 rtype 包裹、直接是信息体；
 *   - 902 体与客户端 onStartDeliveryBtnClick 逐键同形（pickUp 九键分支）；
 *   - 运 14/33 材料后 myScore 4→18→51，随后推 21454 redCount=2（个人奖励变为可领）。
 *
 * 边界：
 *   - 只读配置（treasure_ship_para / treasure_build_personal_reward）+ 只发 7989/902/7991，不调游戏写方法；
 *   - 运输节奏：背包材料攒够 treasure_ship_para[1].ship_material_limit_day（当日获取上限）才发，
 *     同一服务器日只运一批；配表缺失时退回「有料就运」。材料获取本身受日上限约束，攒满后当日不再掉料；
 *   - 本服图闸：客户端仅在 `ServerId === OriginServerId` 时开放飞船面板与运输，本模块同口径
 *     （取不到任一侧时降级放行，与 ACL 三态惯例一致）；
 *   - 7989 被拒（活动未开/已结束）按 5min 退避，期间不发任何飞船写包；
 *   - 7991 应答以 `reward` 字段判成功（客户端同判据），拒因退避 60s，本地已发账防重复。
 *
 * 分层：本文件只管流程与发包；可领判据在 ship-model.js（纯函数，node 直测）。
 */
import { createLog } from '../../../core/log.js';
import { gameData, worldMap, l10n } from '../../../core/game-api.js';
import { march } from '../../../core/march.js';
import { CODE_NOT_SENT, rejectText, sleep } from '../../../core/util.js';
import {
  CMD_MARCH_WORLD_POINT,
  CMD_SHIP_REWARD,
  MARCH_TYPE_SNATCH_SHIP,
  PUSH_SHIP_RED,
  CMD_SHIP_INFO,
  TABLE_TREASURE_BUILD_PERSONAL_REWARD,
  TABLE_TREASURE_SHIP_PARA,
} from './constants.js';
import {
  parseInfiniteBox,
  parseRewardTiers,
  planShipClaims,
  shouldShipTransport,
} from './ship-model.js';

/** @type {ReturnType<createLog>} feat 日志器（tag 与 engine-team 同命名空间） */
const log = createLog('CSHUNT');

/** @type {number} 飞船信息（7989）刷新周期：运输/领奖都以此快照决策，1min 足够跟上材料与红点节奏 */
const INFO_TTL_MS = 60 * 1000;
/** @type {number} 功能未开/无信息时的兜底拍间隔（毫秒） */
const IDLE_TICK_MS = 60 * 1000;
/** @type {number} 空闲退避：0 材料 / 不可运输 / 今日批次已完成时的兜底拍（红点与到货/领奖回查仍会提前唤醒） */
const IDLE_BACKOFF_MS = 10 * 60 * 1000;
/** @type {number} 7989 业务拒（活动未开/已结束）后的退避（毫秒）：期间不碰任何飞船写包 */
const INFO_FAIL_BACKOFF_MS = 5 * 60 * 1000;
/** @type {number} 902/7991 业务拒后的退避（毫秒） */
const REJECT_BACKOFF_MS = 60 * 1000;
/** @type {number} 成功领奖后回查 7989 的快速续拍（毫秒）：确认 receiveList/overReceive 推进 */
const CLAIM_FOLLOWUP_MS = 10 * 1000;
/** @type {number} 运输发出后的回查续拍（毫秒）：运输约 40s 到货，到货后 7989 的 myScore/材料才更新 */
const BUILD_FOLLOWUP_MS = 45 * 1000;
/** @type {number} 逐条 7991 之间的最小间隔（毫秒）：防服务端写频控 */
const CLAIM_GAP_MS = 500;
/** @type {number} 单拍最多领取次数：剩余可领项留到续拍，避免一次性轰炸 */
const MAX_CLAIMS_PER_TICK = 6;

/**
 * 夺宝飞船流程（run 建、pause 收；与 TeamEngine 并列，共用 reactor ctx 的订阅/生命周期）。
 */
export class ShipFlow {
  /** @type {object} TeamEnv 同位面（alive/cfg/net/onWake） */
  #env;
  /** @type {object|null} 最近一次 7989 应答（服务端权威态） */
  #info = null;
  /** @type {number} 最近一次 7989 应答落地时刻 */
  #infoAt = 0;
  /** @type {number} 7989 拒后解禁时刻 */
  #infoFailAt = 0;
  /** @type {Set<number>} 本会话已成功发出的档位 specId（7989 的 receiveList 可能滞后） */
  #claimed = new Set();
  /** @type {number} 无限宝箱已领次数下界（服务器 overReceive 与本地成功计数的较大值） */
  #overSeen = 0;
  /** @type {number} 902 拒后解禁时刻 */
  #buildRetryAt = 0;
  /** @type {number} 上一次成功运输所属服务器日界（dayStart；0=本会话未运过） */
  #lastShipDay = 0;
  /** @type {number} 7991 拒后解禁时刻 */
  #claimRetryAt = 0;
  /** @type {boolean} treasure_ship_para 缺失只告警一次（周期拍不刷屏） */
  #paraWarned = false;
  /** @type {boolean} treasure_build_personal_reward 缺失只告警一次 */
  #tiersWarned = false;
  /** @type {boolean} 引擎已停（在飞 await 回来后不再发包） */
  #stopped = false;

  /**
   * @param {object} env {alive(), cfg(), net(), onWake()}
   */
  constructor(env) {
    this.#env = env || {};
  }

  /**
   * 装配订阅：7989 应答（含游戏 UI 自己请求的回包）吸收为最新态；21454 红点唤醒领取。
   * @param {object} ctx reactor 上下文
   * @returns {ShipFlow}
   */
  start(ctx) {
    ctx.on.resp(CMD_SHIP_INFO, (ev) => this.#absorb(ev && ev.data));
    ctx.on.push(PUSH_SHIP_RED, (ev) => {
      const red = Number(ev && ev.data && ev.data.redCount) || 0;
      if (red > 0) {
        // 红点先于 7989 的 myScore 更新（dashcam 20261214T041603：红点 t+127s，分数 t+234s 才可见）：
        // 只唤醒会拿旧快照算出空计划，必须让下一拍强拉 7989 再决策
        this.#infoAt = 0;
        this.#wake();
      }
    });
    return this;
  }

  /** 收引擎（幂等）：在飞 await 回来后自查 #stopped 不再发包。 */
  stop() {
    this.#stopped = true;
  }

  /**
   * 面板状态行（只读，零发包）：当前背包材料持有量（游戏运输滑条的「持有」口径）。
   * @returns {{itemAmount:number}|null} 无快照回 null
   */
  snapshot() {
    if (!this.#info) return null;
    const row = this.#shipCfg();
    const itemId = row ? Number(row.ship_material_item) || 0 : 0;
    return { itemAmount: itemId > 0 ? gameData.itemAmount(itemId) : 0 };
  }

  /**
   * 调和拍：按需拉 7989 → 建造（902 运材料）→ 领个人奖励（7991）。
   * @returns {Promise<number>} 下一次兜底拍间隔（毫秒）
   */
  async tick() {
    if (this.#stopped || !this.#env.alive()) return IDLE_TICK_MS;
    const cfg = this.#env.cfg() || {};
    // 一个总开关：运材料与领个人奖励同开同关（旧存档两开关由 index.js v2 迁移合并）
    if (!cfg.shipAuto) return IDLE_TICK_MS;
    const net = this.#env.net();
    if (!net) return IDLE_TICK_MS;
    // 功能开关关（客户端 FunctionOn(mix_treasure_ship_switch)）：整块不动作
    if (!gameData.functionOn('mix_treasure_ship_switch')) return IDLE_TICK_MS;

    const now = Date.now();
    if ((!this.#info || now - this.#infoAt >= INFO_TTL_MS) && now >= this.#infoFailAt) {
      const ok = await this.#refresh(net);
      if (this.#stopped || !this.#env.alive()) return IDLE_TICK_MS;
      // 本次拉态被业务拒（活动未开/已结束）：本拍不拿陈旧快照发任何写包
      if (ok === false) return IDLE_TICK_MS;
    }
    let next = IDLE_TICK_MS;
    if (!this.#info || Date.now() < this.#infoFailAt) return next;
    const built = await this.#tryBuild(net);
    if (this.#stopped || !this.#env.alive()) return IDLE_TICK_MS;
    if (built) {
      this.#infoAt = 0; // 到货后 myScore/材料变化：按到货节奏回查
      next = BUILD_FOLLOWUP_MS;
    }
    const claimed = await this.#claimRewards(net);
    if (this.#stopped || !this.#env.alive()) return IDLE_TICK_MS;
    if (claimed > 0) {
      this.#infoAt = 0; // 领后回查：以服务器 receiveList/overReceive 收口
      next = CLAIM_FOLLOWUP_MS;
    }
    // 无事可做（0 材料 / 不可运输 / 今日已运）且无待重试领奖：拉长兜底拍，减少空转 7989
    if (!built && claimed === 0 && Date.now() >= this.#claimRetryAt && this.#shouldIdle()) {
      next = IDLE_BACKOFF_MS;
    }
    return next;
  }

  /**
   * 吸收一份 7989 应答（本端请求或游戏 UI 请求的回包）：只认飞船信息体（带 x/y），并同步宝箱已领下界。
   * @param {*} d 应答 data
   */
  #absorb(d) {
    if (this.#stopped) return;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return;
    if (d.x == null || d.y == null) return;
    this.#info = d;
    this.#infoAt = Date.now();
    const over = Number(d.overReceive) || 0;
    if (over > this.#overSeen) this.#overSeen = over;
  }

  /** @returns {object|null} treasure_ship_para 主键 "1" 行（表未就绪回 null） */
  #shipCfg() {
    return l10n.tableRow(TABLE_TREASURE_SHIP_PARA, '1');
  }

  /** @returns {number} 服务器当日 0 点绝对毫秒；服务器时钟不可用退回本地 UTC 日界 */
  #dayStart() {
    const t = gameData.serverDayStartMs();
    return t > 0 ? t : Math.floor(Date.now() / 86400000) * 86400000;
  }

  /** @returns {boolean} 当前没有可期待的运输动作：0 材料、不可运输或今日批次已完成 */
  #shouldIdle() {
    const info = this.#info;
    if (!info || !info.canMarch) return true;
    if (this.#lastShipDay > 0 && this.#lastShipDay === this.#dayStart()) return true;
    const row = this.#shipCfg();
    const itemId = row ? Number(row.ship_material_item) || 0 : 0;
    return !(itemId > 0) || !(gameData.itemAmount(itemId) > 0);
  }

  /** 唤醒兜底循环（红点推送/领后回查）。 */
  #wake() {
    if (this.#env && typeof this.#env.onWake === 'function') this.#env.onWake();
  }

  /**
   * 拉 7989 并吸收：业务拒（活动未开/已结束）按 5min 退避；在途去重交 net.isSending。
   * @param {object} net 网络底座
   * @returns {Promise<boolean|undefined>} false=本次拉态被拒（本拍不得动作）；true/undefined=可继续沿用快照
   */
  async #refresh(net) {
    if (net.isSending(CMD_SHIP_INFO)) return true;
    let threw = false;
    const ret = await net.sendGuarded(
      CMD_SHIP_INFO,
      {},
      {
        gate: false,
        onError: (err) => {
          threw = true;
          log.warn('7989 send threw. %s', err && err.message);
        },
      },
    );
    if (threw || this.#stopped) return false;
    if (ret && ret.ok) {
      this.#absorb(ret.data);
      return true;
    }
    this.#infoFailAt = Date.now() + INFO_FAIL_BACKOFF_MS;
    log.debug(
      '7989 rejected code=%s;data=%s (backoff %ds)',
      ret ? ret.code : CODE_NOT_SENT,
      rejectText(ret) || '-',
      INFO_FAIL_BACKOFF_MS / 1000,
    );
  }

  /**
   * 建造：攒够当日获取上限后每天只运一批；可运输 + 本服图 + 在途船运未满时，把全部材料一次性运往飞船（marchType 160）。
   * @param {object} net 网络底座
   * @returns {Promise<boolean>} 是否已发出（调用方据此安排到货回查拍）
   */
  async #tryBuild(net) {
    const info = this.#info;
    if (!info || !info.canMarch) return false;
    const now = Date.now();
    if (now < this.#buildRetryAt) return false;
    // 本服图闸：UserData.ServerId === UserData.OriginServerId（客户端不在跨服图开放飞船）；任一侧未知降级放行
    const origin = gameData.cq26OriginServerId();
    const cur = worldMap.serverId() | 0;
    if (origin > 0 && cur > 0 && origin !== cur) return false;
    const row = this.#shipCfg();
    const itemId = row ? Number(row.ship_material_item) || 0 : 0;
    if (!(itemId > 0)) {
      if (!this.#paraWarned) {
        this.#paraWarned = true;
        log.warn('treasure_ship_para row 1 unavailable; ship build paused.');
      }
      return false;
    }
    // 等级闸（客户端运输按钮同判据：Level < level_condition 时只弹提示不发包）
    const minLv = Number(row.level_condition) || 0;
    if (minLv > 0 && gameData.level() < minLv) return false;
    const amount = gameData.itemAmount(itemId);
    const dayStart = this.#dayStart();
    const limitDay = Number(row.ship_material_limit_day) || 0;
    // 攒够日上限才发、同一服务器日只发一批（配表缺失时退回有料就运）
    if (!shouldShipTransport(amount, limitDay, dayStart, this.#lastShipDay)) return false;
    const maxMarch = Number(row.material_march_num) || 1;
    const marches = await march.list();
    if (this.#stopped || !this.#env.alive()) return false;
    let inFlight = 0;
    for (let i = 0; i < marches.length; i++) {
      const m = marches[i];
      // 只计在途（不含返程/已到家）：运输到位后即允许下一批，与客户端运满再派语义一致
      if (m && Number(m.type) === MARCH_TYPE_SNATCH_SHIP && m.isOccupying) inFlight++;
    }
    if (inFlight >= maxMarch) return false;
    if (net.isSending(CMD_MARCH_WORLD_POINT)) return false;
    const x = Number(info.x) | 0;
    const y = Number(info.y) | 0;
    if (!(x > 0) || !(y > 0)) return false;
    const ret = await march.pickUp({
      marchType: MARCH_TYPE_SNATCH_SHIP,
      target: { x: x, y: y },
      ext: { treasureShipNum: amount },
    });
    if (this.#stopped) return false;
    if (ret && ret.ok) {
      this.#lastShipDay = dayStart;
      log.info('ship transport sent. x=%d;y=%d;materials=%d', x, y, amount);
      return true;
    }
    this.#buildRetryAt = Date.now() + REJECT_BACKOFF_MS;
    log.info(
      'ship transport rejected code=%s;data=%s',
      ret ? ret.code : CODE_NOT_SENT,
      rejectText(ret) || '-',
    );
    return false;
  }

  /**
   * 领个人奖励：档位（specId 行 id）+ 无限宝箱（specId=-1）逐条 7991，单拍上限 MAX_CLAIMS_PER_TICK。
   * @param {object} net 网络底座
   * @returns {Promise<number>} 本拍成功领取次数
   */
  async #claimRewards(net) {
    if (Date.now() < this.#claimRetryAt) return 0;
    const info = this.#info;
    const tiers = parseRewardTiers(l10n.tableRows(TABLE_TREASURE_BUILD_PERSONAL_REWARD));
    if (!tiers.length) {
      if (!this.#tiersWarned) {
        this.#tiersWarned = true;
        log.warn('treasure_build_personal_reward unavailable; personal reward claim paused.');
      }
      return 0;
    }
    const row = this.#shipCfg();
    const box = parseInfiniteBox(row && row.infinite_personal_box);
    const plan = planShipClaims(info, tiers, box, this.#claimed, this.#overSeen);
    if (!plan.tiers.length && plan.boxes <= 0) return 0;
    const queue = plan.tiers.slice();
    for (let i = 0; i < plan.boxes; i++) queue.push(-1);
    let sent = 0;
    for (let k = 0; k < queue.length && sent < MAX_CLAIMS_PER_TICK; k++) {
      if (this.#stopped || !this.#env.alive()) break;
      const specId = queue[k];
      let threw = false;
      const ret = await net.sendGuarded(
        CMD_SHIP_REWARD,
        { specId: specId },
        {
          gate: false,
          onError: (err) => {
            threw = true;
            log.warn('7991 send threw. %s', err && err.message);
          },
        },
      );
      if (threw || this.#stopped) break;
      const reward =
        ret && ret.ok && ret.data && typeof ret.data === 'object' ? ret.data.reward : null;
      if (reward) {
        sent++;
        if (specId === -1) {
          this.#overSeen = Math.max(this.#overSeen, Number(info.overReceive) || 0) + 1;
        } else {
          this.#claimed.add(specId);
        }
        log.info('ship personal reward claimed. specId=%s', specId);
        if (k + 1 < queue.length && sent < MAX_CLAIMS_PER_TICK) await sleep(CLAIM_GAP_MS);
        continue;
      }
      if (ret && ret.code === CODE_NOT_SENT) break; // 在途/未发：下一拍再试，不算业务退避
      this.#claimRetryAt = Date.now() + REJECT_BACKOFF_MS;
      this.#infoAt = 0; // 拒因可能是本地快照滞后（receiveList 已含该档）：退避后强拉 7989 对账再试
      log.info(
        'ship reward claim rejected specId=%s code=%s;data=%s',
        specId,
        ret ? ret.code : CODE_NOT_SENT,
        rejectText(ret) || '-',
      );
      break;
    }
    return sent;
  }
}
