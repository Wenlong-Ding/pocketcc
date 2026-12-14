/**
 * bonfire-party · 协议号常量（B6 就近收编：CMD_ 定义从实现文件迁入）。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/** @type {number} ACTIVITY_CAMPFIRE_BURN：篝火派对捐雪松（V1 send，{aid,buildId}） */
export const CMD_BURN = 1714;
/** @type {number} GET_ACTIVITY_REWARD：领取活动单个已完成目标（V1 send，{aid,tid}） */
export const CMD_GET_ACTIVITY_REWARD = 842;

/** @type {string} 篝火派对活动的 showUiType（841 快照/10904 推送匹配键，源码 ChirstmasFirePanel 实证） */
export const SHOW_UI_TYPE = 'ActivityChirstmasFire';

/** @type {number} ActivityTargetState.UNFINISHED：目标未完成 */
export const TARGET_STATE_UNFINISHED = 0;
/** @type {number} ActivityTargetState.FINISHED：目标完成、奖励可领 */
export const TARGET_STATE_FINISHED = 1;
/** @type {number} ActivityTargetState.CLAIMED：奖励已领 */
export const TARGET_STATE_CLAIMED = 2;
