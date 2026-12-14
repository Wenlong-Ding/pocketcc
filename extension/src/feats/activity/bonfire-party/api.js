/**
 * activity/bonfire-party · ACL 适配器（只读游戏镜像，不调任何 updateXxx / sendXxx）。
 *
 * 读两处游戏自有镜像（全部由服务器推送维护，本层只读）：
 *   - 篝火派对活动对象（841 快照 / 10904·10912 推送合并，activity-hub 统一管）：
 *     para3=捐的雪松道具 id、extra.fssc=当前燃烧值、atarget[0]=目标行（target/state）、endtime=结束秒；
 *   - UserData.GetMyBuildBoxDataById(buildId)：BuildBoxs 里 ItemId==buildId 且 Amount>0 的那条
 *     （源码 ChirstmasFirePanel.onBuildingUpdate 同口径，Amount 即「背包雪松数」）。
 */
import { createAcl } from '../../../core/acl-engine.js';
import { gameData } from '../../../core/game-api.js';

const { userData } = createAcl('BONFIREAPI');

/**
 * 篝火派对只读镜像组。
 */
export const bonfire = {
  /**
   * 当前服务器时间（秒）。
   * @returns {number}
   */
  serverTime() {
    return gameData.serverTime();
  },

  /**
   * BuildBox 里指定道具的持有量（Amount，0=没有）。
   * @param {number} buildId 道具 id（活动 para3）
   * @returns {number} 持有量；UserData/方法不可用返回 0
   */
  burnItemAmount(buildId) {
    var u = userData();
    if (!u || typeof u.GetMyBuildBoxDataById !== 'function') return 0;
    try {
      var box = u.GetMyBuildBoxDataById(+buildId);
      return box ? Number(box.Amount) || 0 : 0;
    } catch (e) {
      return 0;
    }
  },
};
