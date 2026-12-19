// 桌面端运行日志的「玩家视角」中文翻译层：
//   - 只保留玩家关心的任务动态（启用/停用、领取、派兵、协助、失败重试等），内部模块的安装/落盘/探测噪音直接过滤；
//   - 模块标签统一换成功能中文名，英文模板按语义转成带动作与结果的中文短句；
//   - 无法精确匹配的条目按级别给中文兜底，任何英文模板/代码标识符都不会出现在日志区。

/** 玩家可见模块标签（createLog 的 tag）→ 中文任务名；未登记的模块一律视为内部技术日志不展示 */
const TASK_ZH = {
  MODE: '战斗模式',
  DAILY: '每日任务',
  'CLAIM-RUNNER': '活动领取',
  'DAILY-SUPPLY': '每日补给',
  'MONTHLY-CARD': '至尊月卡',
  'MONTHLY-AD': '广告奖励领取',
  'AD-DIAMOND': '广告奖励领取',
  'BOUNTY-QUEST': '悬赏任务领取',
  'BOUNTY-FARM': '悬赏任务领取',
  'AUTO-COIN': '自动收取金币',
  'SECRET-WEAPON': '秘密武器空投',
  'ONE-CLICK': '一键领取',
  'DAILY-DEAL': '每日特惠',
  'LIMITED-OFFER': '特惠礼包',
  'SHOPPING-CART': '购物车清空',
  'VIP-DAILY-GIFT': '军级宝箱',
  'DECORATION-GIFT': '免费套装金币',
  'BIRTHDAY-BLESS': '生日祝福',
  'HERO-RECRUIT': '英雄招募',
  'MAIL-AUTO-READ': '邮件自动已读',
  'SANDBOX-DRILL': '沙盘演习',
  'ARMORY-MATERIAL': '军火库生产',
  'POTION-CRAFT': '机械制药',
  PLAYER_LIKE: '玩家点赞',
  'SOURCE-OF-WAR': '战争之源',
  'TRUCK-INTERCEPT': '卡车争夺',
  'AUTO-FARM': '自动下田',
  'AUTO-FARM-SKILL': '自动下田',
  'AUTO-HUNT': '自动打野',
  'FEAR-STAR': '惧星集结',
  RADAR: '雷达任务',
  'MINE-CAVE': '次元矿洞',
  'MINE-CAVE/MINE': '次元矿洞',
  'MINE-CAVE/STEAL': '次元矿洞',
  'BEAST-BREED': '异能兽培育',
  CITY_SKILL: '城市技能',
  ALLIANCE_HELP: '联盟帮助',
  ALLIANCE_GIFT: '联盟礼物',
  'ALLIANCE-SCIENCE': '联盟科技',
  'ALLIANCE-BEHEMOTH': '联盟守卫',
  ALLIANCE_DEFENDER: '联盟保卫战',
  ALLIANCE_RALLY: '联盟集结',
  'ALLIANCE-BOSS': '联盟机甲',
  'RELIC-REWARD': '遗迹奖励',
  'SEA-TREASURE': '海上夺宝',
  'MECHA-TREASURE': '重装母舰',
  'DOMAIN-TREASURE-MINER': '领域寻宝',
  'MASK-DANCE': '假面舞会',
  'SUPER-VALUE-GIFT': '超值活动',
  'RED-BAG': '红包自动领取',
  'AUREOLE-SLOT': '摇摇机',
  'CITY-AWARD': '城市庆典宝箱',
  BARGAIN: '惊喜折扣砍价',
  TITAN_BLESSING: '泰坦祝福',
  FLOAT_CAR: '花车空投',
  'LAUNCH-SILO': '占领发射井',
  SECRETM: '异能秘境',
  CSHUNT: '夺宝奇兵',
  'CQ26-EXCAV': '战区宝藏',
  'CQ26-CHEST': '遗失之箱',
  'CQ26-CONVOY': '能量补充车队',
  'CQ26-SHAKE': '急速解冻',
  'CQ26-TRAIN': '雪原列车',
  'CQ26-SHOP': '霜之密所抢购',
  'CQ26-MINE': '荒芜冰原矿区',
  'CQ26-MINE-ACT': '荒芜冰原矿区',
  'CQ26-MINE-MARCH': '荒芜冰原矿区',
  'CQ26-MINE-SURVEY': '荒芜冰原矿区',
  'CQ26-MAMMOTH': '猛犸突袭',
  'CQ26-BEAST': '冰原巨熊',
  'CQ26-ARK': '保卫能量',
  'CQ26-FEAST': '巨兽盛宴',
  QUICK_ATTACK: '快捷战斗',
  IMPERIAL_DECREE: '奉旨出征',
  AUTO_DEFENSE: '自动防御',
  'QUICK-REPAIR': '快速修理',
  MECHA_DOCK: '战备坞',
  'SCHEDULED-REFRESH': '定时刷新',
  'AUTO-LOGIN': '自动登录',
};

/** 模块默认动作：信息级日志命中「成功/完成」但无更具体动作词时展示 */
const DEFAULT_ACTION = {
  'DAILY-SUPPLY': '已领取今日补给',
  'MONTHLY-CARD': '已领取月卡奖励',
  'MONTHLY-AD': '已领取广告奖励',
  'AD-DIAMOND': '已领取广告奖励',
  'BOUNTY-QUEST': '已领取悬赏奖励',
  'AUTO-COIN': '已收取金币',
  'SECRET-WEAPON': '已投放秘密武器',
  'ONE-CLICK': '已一键领取奖励',
  'DAILY-DEAL': '已购买每日特惠',
  'LIMITED-OFFER': '已购买特惠礼包',
  'SHOPPING-CART': '已清空购物车',
  'VIP-DAILY-GIFT': '已领取军级宝箱',
  'DECORATION-GIFT': '已领取免费套装金币',
  'BIRTHDAY-BLESS': '已送上生日祝福',
  'HERO-RECRUIT': '已招募英雄',
  'MAIL-AUTO-READ': '已自动已读邮件',
  'AUTO-FARM': '已执行下田操作',
  'AUTO-FARM-SKILL': '已使用下田技能',
  'AUTO-HUNT': '已执行打野操作',
  'FEAR-STAR': '已执行惧星集结操作',
  RADAR: '已处理雷达任务',
  'MINE-CAVE': '已处理矿洞任务',
  'MINE-CAVE/MINE': '已采集矿洞',
  'MINE-CAVE/STEAL': '已执行矿洞窃取',
  'BEAST-BREED': '已处理异能兽培育',
  CITY_SKILL: '已释放城市技能',
  ALLIANCE_HELP: '已帮助盟友',
  ALLIANCE_GIFT: '已领取联盟礼物',
  'ALLIANCE-SCIENCE': '已捐献联盟科技',
  'ALLIANCE-BEHEMOTH': '已执行联盟守卫捐献',
  ALLIANCE_DEFENDER: '已参与联盟保卫战',
  ALLIANCE_RALLY: '已处理联盟集结',
  'ALLIANCE-BOSS': '已处理联盟机甲',
  'RELIC-REWARD': '已领取遗迹奖励',
  'SEA-TREASURE': '已领取海上夺宝奖励',
  'MECHA-TREASURE': '已领取重装母舰奖励',
  'DOMAIN-TREASURE-MINER': '已领取领域寻宝奖励',
  'MASK-DANCE': '已领取假面舞会奖励',
  'SUPER-VALUE-GIFT': '已领取超值活动奖励',
  'RED-BAG': '已领取红包奖励',
  'AUREOLE-SLOT': '已参与摇摇机',
  'CITY-AWARD': '已领取城市庆典宝箱',
  BARGAIN: '已处理惊喜折扣砍价',
  TITAN_BLESSING: '已处理泰坦祝福',
  FLOAT_CAR: '已参与花车空投',
  'LAUNCH-SILO': '已处理占领发射井',
  SECRETM: '已处理异能秘境',
  CSHUNT: '已处理夺宝奇兵',
  'CQ26-EXCAV': '已处理战区宝藏',
  'CQ26-CHEST': '已领取遗失之箱',
  'CQ26-CONVOY': '已处理能量补充车队',
  'CQ26-SHAKE': '已处理急速解冻',
  'CQ26-TRAIN': '已处理雪原列车',
  'CQ26-SHOP': '已抢购霜之密所商品',
  'CQ26-MINE': '已处理荒芜冰原矿区',
  'CQ26-MINE-ACT': '已处理荒芜冰原矿区',
  'CQ26-MINE-MARCH': '已派兵前往荒芜冰原矿区',
  'CQ26-MINE-SURVEY': '已探测荒芜冰原矿区',
  'CQ26-MAMMOTH': '已处理猛犸突袭',
  'CQ26-BEAST': '已处理冰原巨熊',
  'CQ26-ARK': '已处理保卫能量',
  'CQ26-FEAST': '已处理巨兽盛宴',
  QUICK_ATTACK: '已执行快捷攻击',
  IMPERIAL_DECREE: '已执行奉旨出征',
  AUTO_DEFENSE: '已执行自动防御',
  'QUICK-REPAIR': '已执行快速修理',
  MECHA_DOCK: '已执行战备坞操作',
  'SCHEDULED-REFRESH': '已执行定时刷新',
  'AUTO-LOGIN': '已完成自动登录',
  'CLAIM-RUNNER': '已执行活动领取',
  DAILY: '已完成每日操作',
};

/** 假面舞会/万圣节派对宝箱载体道具 id → 简洁中文名（游戏字典取不到时的界面兜底） */
const BOX_ITEM_ZH = {
  260617001: '假面舞会',
  260617002: '藏宝图',
  260617003: '机甲',
  260617004: '复合资源',
};

/** 花车空投类型 id → 中文名（FLOAT_CAR FLOATS 表同源兜底） */
const FLOAT_ZH = {
  CHIP_BLESSING: '芯片祝福',
  NEWYEAR2026_PINBALL: '2026新年弹珠',
};

/** 日志区模块名按类型细分：芯片祝福即玩家口头常说的「芯片空投」；其余类型沿用「花车空投」 */
const FLOAT_MOD_ZH = {
  CHIP_BLESSING: '芯片空投',
};

/** 邮件展示分组值 → 中文名（MailShowGroupType 1..7 = 联盟/活动/系统/战报/采集/战役/收藏） */
const MAIL_GROUP_ZH = {
  1: '联盟',
  2: '活动',
  3: '系统',
  4: '战报',
  5: '采集',
  6: '战役',
  7: '收藏',
};

/** 日志区「整组已读」点名的邮件标题上限（超出上限或未读更多时按未读总数概括） */
const MAIL_TITLE_MAX = 5;

/** 内部工程噪音：安装/落盘/探测/注册等不出现在玩家日志区 */
const NOISE_RE =
  /^(installed\.?|uninstalled\.?|register used|probe |activate:|pause:|setconfig|refreshing configs|reloading configs|capture: feeding|task (enqueued|stale)|unknown task kind|rally target (registered|catalog)|row\(s\) keep duplicated|drop ledger slot|rules migrated|legacy config keys|orphan data keys)|(persist|load|save).*(failed|pending|latch|ledger)|ledger|daily state|learned targets?|gate patched|uid refreshed|native (request capture|mvc)|request snapshot|payload unrecognized|symbol drift|missing=|not registered|install failed|duplicate id|spec missing|missing tomodulecfg|subscribe|listener|callback .* threw|handler .* threw|config migrate|learned new box itemId|mirror merged|trigger scan|next check at|gate\[.*\] (blocked|passed)|periodic scan tier|tower scan|store restored from disk/i;

/** @type {Object<string,string>} */
const LEVEL_FALLBACK = {
  error: '运行受阻，请检查相关设置后重新启用',
  warn: '操作未成功，稍后自动重试',
  info: '已完成一次操作',
};

/**
 * 去掉意外混入的拉丁标识符，避免界面露出英文/代码
 * @param {string} s 候选文本
 * @returns {string}
 */
function noLatin(s) {
  const str = String(s || '');
  const stripped = /[A-Za-z]/.test(str) ? str.replace(/[A-Za-z][A-Za-z0-9_./:-]*/g, '') : str;
  return stripped.replace(/\s{2,}/g, ' ').trim();
}

/**
 * 终态短语标记：已达上限 / 已全部完成等当日不再变化的状态，日志区只展示一次
 * @param {string} msg 中文短语
 * @returns {{msg:string, once:true}}
 */
function done(msg) {
  return { msg: msg, once: true };
}

/**
 * 宝箱/道具 id → 界面中文名：先问 resolve.itemLabel（UI 侧接游戏字典），再回退内置已知族映射
 * @param {string} id 宝箱载体道具 id
 * @param {{itemLabel?:Function}} [resolve] 名称解析回调
 * @returns {string} 取不到返回空串
 */
function boxNameOf(id, resolve) {
  const k = id == null ? '' : String(id).trim();
  if (!k) return '';
  let name = '';
  if (resolve && typeof resolve.itemLabel === 'function') {
    try {
      name = String(resolve.itemLabel(k) || '').trim();
    } catch (e) {
      name = '';
    }
  }
  name = noLatin(name);
  if (name && !/^[?\s]+$/.test(name)) return name;
  return BOX_ITEM_ZH[k] || '';
}

/**
 * 取 raw 日志 `key=value` 字段（值可含空格，读到下一个分号；末尾句点剔除）
 * @param {string} m 原始消息
 * @param {string} key 字段名
 * @returns {string} 取不到回空串
 */
const FIELD_RE = new Map();
function field(m, key) {
  let re = FIELD_RE.get(key);
  if (!re) {
    re = new RegExp('(?:^|[;\\s])' + key + '=([^;]*)', 'i');
    FIELD_RE.set(key, re);
  }
  const hit = re.exec(m);
  return hit ? hit[1].trim().replace(/\.$/, '') : '';
}

/**
 * 取非负整数字段（允许末尾带 s 秒单位）；缺失/非数字回空串
 * @param {string} m 原始消息
 * @param {string} key 字段名
 * @returns {string}
 */
function intField(m, key) {
  const hit = /^(\d+)s?$/.exec(field(m, key));
  return hit ? hit[1] : '';
}

/**
 * 进度短句：「已领 X，未领 Y」/「今日领取 X，还可领取 Y」，缺失项不拼
 * @param {string} m 原始消息
 * @param {string} cKey 已领字段名
 * @param {string} cLabel 已领文案
 * @param {string} lKey 未领字段名
 * @param {string} lLabel 未领文案
 * @returns {string}
 */
function quotaText(m, cKey, cLabel, lKey, lLabel) {
  const c = intField(m, cKey);
  const l = intField(m, lKey);
  const out = [];
  if (c !== '') out.push(`${cLabel} ${c}`);
  if (l !== '') out.push(`${lLabel} ${l}`);
  return out.join('，');
}

/**
 * 集结目标中文名：取 target 字段并过滤意外英文标识符
 * @param {string} m 原始消息
 * @returns {string}
 */
function targetZh(m) {
  return noLatin(field(m, 'target'));
}

/**
 * 联盟集结今日进度：「今日 2/4」/「今日第 2 次」，无 today 字段回空串
 * @param {string} m 原始消息
 * @returns {string}
 */
function rallyTodayText(m) {
  const today = intField(m, 'today');
  if (today === '') return '';
  const limit = intField(m, 'limit');
  return limit !== '' && +limit > 0 ? `今日 ${today}/${limit}` : `今日第 ${today} 次`;
}

/**
 * 邮件分组号 → 中文名
 * @param {string|number} g 分组号
 * @returns {string} 未知分组回空串
 */
function mailGroupZh(g) {
  return MAIL_GROUP_ZH[String(g == null ? '' : g).trim()] || '';
}

/**
 * 整组已读的邮件标题短句：「1、标题A；2、标题B」；超出标题上限或未读更多时补「…等共 N 封」
 * @param {string} raw 原始消息（取 titles / unread 字段）
 * @returns {string} 无标题回空串
 */
function mailTitlesText(raw) {
  const rawTitles = field(raw, 'titles');
  if (!rawTitles || rawTitles === '-') return '';
  const titles = rawTitles
    .split('|')
    .map((t) => t.trim())
    .filter(Boolean);
  if (!titles.length) return '';
  const shown = titles.slice(0, MAIL_TITLE_MAX);
  const list = shown.map((t, i) => `${i + 1}、${t}`).join('；');
  const unread = intField(raw, 'unread');
  const total = unread !== '' ? +unread : 0;
  const more = total > shown.length ? `…等共 ${total} 封` : '';
  return `${list}${more}`;
}

/**
 * 按模块 tag 先分派的专属动作规则表：命中返回结果（字符串 / {msg,once} / null=不展示），
 * 未命中返回 undefined 让下方通用链继续。这些规则都是各模块专属的锚定前缀，不与通用规则文案重叠；
 * 先按 tag 查表后，对应模块的日志不必逐条趟过前面几十条无关正则。
 * @type {Map<string, (m:string) => (string|{msg:string,once:true}|null|undefined)>}
 */
const TAG_HANDLERS = new Map([
  [
    'ALLIANCE_RALLY',
    (m) => {
      if (/^join ok\./i.test(m)) {
        const target = targetZh(m);
        const prog = rallyTodayText(m);
        return `已加入${target ? `「${target}」` : ''}集结${prog ? `（${prog}）` : ''}`;
      }
      if (/^join rejected\./i.test(m)) {
        const target = targetZh(m);
        const prog = rallyTodayText(m);
        const why = /world_130516/.test(field(m, 'data')) ? '行军队列已满' : '服务器未受理';
        return `加入${target ? `「${target}」` : ''}集结失败（${why}${prog ? `，${prog}` : ''}）`;
      }
      if (/^rally full, skip\b/i.test(m)) {
        const target = targetZh(m);
        return `${target ? `「${target}」` : ''}集结人数已满，本次已跳过`;
      }
      if (/^member cap reached, skip\b/i.test(m)) {
        const target = targetZh(m);
        const members = field(m, 'members');
        return `${target ? `「${target}」` : ''}集结人数已满${members ? `（${members}）` : ''}，本次已跳过`;
      }
      if (
        /^no free march slot, skip\b/i.test(m) ||
        /^no march slot \(recheck\), abandon\b/i.test(m)
      ) {
        const target = targetZh(m);
        return `${target ? `「${target}」` : ''}集结没有空闲行军队列，本次已跳过`;
      }
      if (/^not in an alliance, cannot join any rally\b/i.test(m)) {
        const target = targetZh(m);
        return `未加入联盟，已跳过${target ? `「${target}」` : ''}集结`;
      }
      if (/^rally expired, abandon\b/i.test(m)) {
        const target = targetZh(m);
        return `${target ? `「${target}」` : ''}集结已过期，本次已跳过`;
      }
      if (/^preset has no army, abandon\b/i.test(m)) {
        const target = targetZh(m);
        const preset = intField(m, 'preset');
        return `${target ? `「${target}」` : ''}编队 ${preset || '?'} 无可用部队，本次已跳过`;
      }
      if (/^preset heroes all out, abandon\b/i.test(m)) {
        const target = targetZh(m);
        const preset = intField(m, 'preset');
        return `${target ? `「${target}」` : ''}编队 ${preset || '?'} 英雄未回城，本次已跳过`;
      }
      if (/^no army available, abandon\b/i.test(m)) {
        const target = targetZh(m);
        return `${target ? `「${target}」` : ''}没有可派出的部队，本次已跳过`;
      }
      return undefined;
    },
  ],
  [
    'ALLIANCE_HELP',
    (m) => {
      let hit;
      if ((hit = /^helpAll done\b.*?honor=([^;\s]+)/i.exec(m))) {
        return `已一键帮助盟友（荣誉 ${hit[1]}）`;
      }
      if ((hit = /^receive done\b.*?progress=([^;\s]+)/i.exec(m))) {
        return `已领取互助奖励（进度 ${hit[1]}）`;
      }
      if ((hit = /^apply done\b.*?item=([^(;]+)\((\d+)\);helpNum=(\d+)/i.exec(m))) {
        const item = noLatin(hit[1]);
        return `已帮助盟友${item ? `「${item}」` : ''}（${hit[3]} 个）`;
      }
      return undefined;
    },
  ],
  [
    'ALLIANCE-SCIENCE',
    (m) => {
      const hit = /^(science|skill|relic) donate ok\./i.exec(m);
      if (!hit) return undefined;
      const kind = hit[1].toLowerCase();
      const name = kind === 'science' ? '联盟科技' : kind === 'skill' ? '联盟技能' : '联盟遗迹';
      const times = (/;x(\d+);/i.exec(m) || [])[1] || '';
      const honor = (/honor[+=](\d+)/i.exec(m) || [])[1] || '';
      const parts = [];
      if (times) parts.push(`${times} 次`);
      if (honor) parts.push(`荣誉 +${honor}`);
      return `已捐献${name}${parts.length ? `（${parts.join('，')}）` : ''}`;
    },
  ],
  [
    'ALLIANCE-BEHEMOTH',
    (m) => {
      if (!/^behemoth donate ok\b/i.test(m)) return undefined;
      const addExp = field(m, 'addExp');
      return `已捐献联盟守卫${addExp ? `（经验 +${addExp}）` : ''}`;
    },
  ],
  [
    'ALLIANCE-BOSS',
    (m) => {
      if (/^free donate ok\b/i.test(m)) {
        const donated = intField(m, 'donated');
        return `已免费捐献联盟机甲${donated !== '' ? `（今日已捐 ${donated} 次）` : ''}`;
      }
      if (/^donate ok\./i.test(m)) {
        const count = intField(m, 'count');
        const left = intField(m, 'left');
        const parts = [];
        if (count !== '') parts.push(`本次 ${count} 枚`);
        if (left !== '') parts.push(`今日还差 ${left} 枚`);
        return `已捐献联盟机甲${parts.length ? `（${parts.join('，')}）` : ''}`;
      }
      const hit = /^attack sent\b.*?hits=(\d+)/i.exec(m);
      if (!hit) return undefined;
      return `已派兵攻击联盟机甲（今日第 ${hit[1]} 次）`;
    },
  ],
  ['ALLIANCE_DEFENDER', (m) => (/^reward claimed\b/i.test(m) ? '已领取联盟保卫战奖励' : undefined)],
  [
    'RADAR',
    (m) => {
      if (!/^reward claimed\b/i.test(m)) return undefined;
      const today = intField(m, 'today');
      return `已领取雷达任务奖励${today !== '' ? `（今日第 ${today} 次）` : ''}`;
    },
  ],
  [
    'RELIC-REWARD',
    (m) => {
      const hit = /^relic claim ok\b.*?have=(\d+)\/(\d+)/i.exec(m);
      if (!hit) return undefined;
      return `已领取遗迹奖励（已领 ${hit[1]}/${hit[2]}）`;
    },
  ],
  [
    'LAUNCH-SILO',
    (m) => {
      const hit = /^claim ok\.\s*score=(\d+);total=(\d+)/i.exec(m);
      if (hit) return `已领取发射井 ${hit[1]} 分档奖励（当前积分 ${hit[2]}）`;
      if (/^garrison ok\b/i.test(m)) {
        const remaining = intField(m, 'remaining');
        return `已派驻发射井${remaining !== '' ? `（待驻 ${remaining} 处）` : ''}`;
      }
      return undefined;
    },
  ],
  // 超值活动的失败结果已由活动级短句表达，runner 的通用拒绝行不再重复展示
  ['SUPER-VALUE-GIFT', (m) => (/^cmd \d+ \S+ (rejected|transient)\b/i.test(m) ? null : undefined)],
]);

/**
 * 把一条英文日志转为玩家能看懂的中文短句（按「特定动作 → 失败/跳过 → 通用动作」顺序）
 * @param {string} raw 原始消息
 * @param {string} lvl info|warn|error
 * @param {string} tag 原始模块标签
 * @param {{itemLabel?:Function}} [resolve] 宝箱/道具名解析
 * @returns {string|{msg:string, once:true}|null} 返回中文短语；null 表示该条不值得展示
 */
function translateTask(raw, lvl, tag, resolve) {
  const m = String(raw || '').trim();
  const s = m.toLowerCase();
  if (!m) return lvl === 'info' ? null : LEVEL_FALLBACK[lvl];

  // 生命周期
  if (/^installed\.?$/i.test(m)) return null;
  if (/^started\b/i.test(m)) return '已开始运行';
  if (/^(paused|stopped)\.?$/i.test(m)) return '已暂停';
  if (/^uninstalled\.?$/i.test(m)) return null;

  // 模块专属动作先分派：命中即返，未命中继续走下方通用链
  const tagHandler = TAG_HANDLERS.get(tag);
  if (tagHandler) {
    const tagged = tagHandler(m);
    if (tagged !== undefined) return tagged;
  }

  let hit;

  // ── 精确前缀动作：结果 + 进度（先于下方通用失败/领取/上限规则，避免被「已领取奖励」等吞掉） ──
  // 泰坦祝福：领取成功/失败带本期进度（已领 X，未领 Y）
  if (/^reward received\b/i.test(m)) {
    const p = quotaText(m, 'claimed', '已领', 'left', '未领');
    return p ? `领取成功，${p}` : '领取成功';
  }
  if (/^pick up march started\b/i.test(m)) {
    const p =
      tag === 'TITAN_BLESSING' || /claimed=/i.test(m)
        ? quotaText(m, 'claimed', '已领', 'left', '未领')
        : quotaText(m, 'today', '今日领取', 'remain', '还可领取');
    return p ? `已派兵拾取，${p}` : '已派兵拾取';
  }
  if (/^pick up march rejected\b/i.test(m)) {
    const p =
      tag === 'TITAN_BLESSING' || /claimed=/i.test(m)
        ? quotaText(m, 'claimed', '已领', 'left', '未领')
        : quotaText(m, 'today', '今日领取', 'remain', '还可领取');
    const whyRaw = tag === 'FLOAT_CAR' ? noLatin(field(m, 'why')) : '';
    const why = whyRaw && whyRaw !== '-' ? `（${whyRaw}）` : '';
    return `${p ? `领取失败，${p}` : '领取失败'}${why}`;
  }
  if (/^claim quota refreshed\b/i.test(m)) {
    const p = quotaText(m, 'claimed', '已领', 'left', '未领');
    return p ? `领取额度已恢复，继续领取（${p}）` : '领取额度已恢复，继续领取';
  }
  if (/^coordinate blacklisted for this session\b/i.test(m)) {
    const streak = intField(m, 'streak');
    return `该坐标连续被拒${streak ? ` ${streak} 次` : ''}，本次会话不再尝试`;
  }
  // 花车/芯片空投：领取成功/失败带今日进度（今日领取 X，还可领取 Y）
  if (/^cmd 21653 lucky bag arrived\b/i.test(m)) {
    const p = quotaText(m, 'today', '今日领取', 'remain', '还可领取');
    return p ? `领取成功，${p}` : '领取成功';
  }
  if (/^parade flow started\b/i.test(m)) {
    const expect = intField(m, 'expect');
    return `发现可拾取的花车，开始自动拾取${expect && +expect > 0 ? `（预计 ${expect} 箱）` : ''}`;
  }
  if (/^flow end\b/i.test(m)) {
    const boxes = intField(m, 'boxes');
    const expect = intField(m, 'expect');
    const reason = field(m, 'reason');
    const reasonZh = /daily limit/i.test(reason)
      ? '今日已达上限'
      : /grid done/i.test(reason)
        ? '预计箱数已领完'
        : /window expired/i.test(reason)
          ? '活动窗口已结束'
          : /empty/i.test(reason)
            ? '连续多轮未发现新箱'
            : '拾取结束';
    const cnt =
      boxes !== '' ? `，领取 ${boxes}${expect && +expect > 0 ? `/${expect}` : ''} 箱` : '';
    return `本轮空投拾取结束（${reasonZh}${cnt}）`;
  }
  if (/^more boxes than card prediction\b/i.test(m)) {
    const got = intField(m, 'got');
    const expect = intField(m, 'expect');
    return `实际拾取箱数多于预期${got && expect ? `（${got}/${expect} 箱）` : ''}`;
  }
  if (/^new 8852 empty reason\b/i.test(m)) {
    const why = noLatin(field(m, 'why'));
    return `暂无可领空投箱${why ? `（${why}）` : ''}`;
  }
  // 行军加速（泰坦祝福 / 花车共用模板）
  if (/^speed up pickup march\b/i.test(m)) {
    const itemId = field(m, 'itemId');
    const itemName =
      itemId === '520002' ? '高级加速' : itemId === '520001' ? '普通加速' : '加速道具';
    const rem = intField(m, 'remain');
    const aft = intField(m, 'after~');
    return rem !== '' && aft !== ''
      ? `已使用${itemName}，剩余 ${rem} 秒 → 约 ${aft} 秒`
      : `已使用${itemName}`;
  }
  if (/^speed up rejected, stop\b/i.test(m)) return '加速未成功，已停止加速';
  // 联盟礼物：按普通/稀有/珍藏区分，成功带数量
  if ((hit = /^receive (normal|rare|big) gift (ok|rejected|error)\b/i.exec(m))) {
    const kind = hit[1].toLowerCase();
    const outcome = hit[2].toLowerCase();
    const name = kind === 'normal' ? '普通礼物' : kind === 'rare' ? '稀有礼物' : '珍藏礼物';
    if (outcome === 'ok') {
      const n = intField(m, 'wasPending');
      if (kind === 'big') {
        const left = n !== '' ? Math.max(0, +n - 1) : 0;
        return `已领取 1 箱珍藏礼物${left > 0 ? `（剩余 ${left} 箱）` : ''}`;
      }
      return `已领取${name}${n !== '' && +n > 0 ? ` ${n} 个` : ''}`;
    }
    if (outcome === 'rejected') return `领取${name}失败，稍后自动重试`;
    return `领取${name}出错，稍后自动重试`;
  }
  // 邮件自动已读：扫描/逐组结果（带分组名与邮件标题）/卡住冷却/失败
  if ((hit = /^scan:\s*(\d+)\s+group\(s\)\s+need read-all\b.*?unread=(\d+)/i.exec(m))) {
    const grp = (/need read-all\s*\(([^)]*)\)/i.exec(m) || [])[1] || '';
    const names = grp
      .split('/')
      .map((g) => mailGroupZh(g))
      .filter(Boolean)
      .join('、');
    return `发现 ${hit[1]} 个分组${names ? `（${names}）` : ''}有未读邮件（未读 ${hit[2]} 封），开始自动已读`;
  }
  if ((hit = /^read-all group\s+(\d+)\s+ok\b/i.exec(m))) {
    const g = hit[1];
    const gname = mailGroupZh(g);
    const who = `第 ${g} 组${gname ? `（${gname}）` : ''}`;
    const reward = field(m, 'reward');
    const tail = reward && reward !== '-' ? '（含奖励）' : '';
    const titles = mailTitlesText(m);
    return titles ? `已自动已读${who}邮件${tail}：${titles}` : `已自动已读${who}邮件${tail}`;
  }
  if ((hit = /^group\s+(\d+)\s+still has\s+(\d+)\s+unread\s*\/\s*(\d+)\s+unreward\b/i.exec(m))) {
    const cooldown = (/cooldown\s+(\d+)\s+min/i.exec(m) || [])[1] || '';
    const gname = mailGroupZh(hit[1]);
    return `第 ${hit[1]} 组${gname ? `（${gname}）` : ''}仍有 ${hit[2]} 封未读、${hit[3]} 封未领，暂缓${cooldown ? ` ${cooldown} 分钟` : '一段时间'}重试`;
  }
  if ((hit = /^cmd\s+\d+\s+read-all group\s+(\d+)\s+failed\b/i.exec(m))) {
    const gname = mailGroupZh(hit[1]);
    return `已读第 ${hit[1]} 组${gname ? `（${gname}）` : ''}邮件失败，稍后自动重试`;
  }
  if (/^cmd\s+\d+\s+unread probe failed\b/i.test(m)) return '查询未读邮件失败，稍后自动重试';
  if ((hit = /^daily-quest rewards claimed\b.*?tasks=(\d+)/i.exec(m))) {
    return `已领取悬赏任务奖励（${hit[1]} 个任务）`;
  }
  if ((hit = /^one-click-claim done:\s*(\d+)\/(\d+)/i.exec(m))) {
    return `已一键领取奖励（${hit[1]}/${hit[2]} 项）`;
  }
  if ((hit = /^super-value rewards confirmed\.\s*batches=(\d+)/i.exec(m))) {
    return `本轮共领取 ${hit[1]} 批奖励`;
  }
  if (/^super-value claim ok\./i.test(m)) {
    const act = noLatin(field(m, 'activity')) || '活动';
    const items = noLatin(field(m, 'items'));
    return items ? `成功领取${act}，${items}` : `成功领取${act}奖励`;
  }
  if (/^super-value claim failed\./i.test(m)) {
    const act = noLatin(field(m, 'activity')) || '活动';
    return `领取${act}奖励失败`;
  }
  if (/double receive confirmed/i.test(m)) return '已确认领取双倍奖励';
  if (/score rewards confirmed/i.test(m)) return '已确认领取积分档位奖励';
  if (/special rewards confirmed/i.test(m)) return '已确认领取特殊奖励';
  if (/^user red packet grabbed\b/i.test(m)) {
    const gold = intField(m, 'gold');
    const daily = field(m, 'daily');
    const parts = [];
    if (gold !== '') parts.push(`金币 +${gold}`);
    if (daily && daily.indexOf('?') < 0) parts.push(`今日 ${daily}`);
    return `已领取红包${parts.length ? `（${parts.join('，')}）` : ''}`;
  }
  if (/^cmd 9895 receive no reward\b/i.test(m)) return '红包已领取（无奖励）';
  if ((hit = /^bargain cut ok\b.*?total=(\d+)/i.exec(m))) {
    return `已砍价成功（累计 ${hit[1]} 次）`;
  }
  if (/^cmd 10264 reward mail arrived\b/i.test(m)) return '收到奖励邮件';
  if ((hit = /^refresh ok\.\s*todayRefreshNum=(\d+)/i.exec(m))) {
    return `已刷新矿洞列表（今日第 ${hit[1]} 次）`;
  }
  if (/^help request shared to alliance\b/i.test(m)) {
    const helped = field(m, 'helped');
    return `已分享互助请求${helped ? `（帮助 ${helped}）` : ''}`;
  }
  if (/^ship personal reward claimed\b/i.test(m)) return '已领取飞船个人奖励';
  if (/^breeding reward claimed\b/i.test(m)) return '已领取培育奖励';
  if ((hit = /^2373 base reward claimed\b.*?items=(\d+)/i.exec(m))) {
    return `已领取基础奖励（${hit[1]} 项）`;
  }
  if (/^like ok\b/i.test(m)) {
    const remain = intField(m, 'selfTodayCanLikeNum');
    return `已点赞${remain !== '' ? `（今日还可点 ${remain} 次）` : ''}`;
  }
  if (/^all attack-count rewards claimed\b/i.test(m)) return '已领取全部攻击次数奖励';
  if (/^attack started, marchType=\d+;dailyLimit=\d+/i.test(m)) {
    const dl = intField(m, 'dailyLimit');
    return `开始自动攻击战争之源${dl !== '' ? `（每日上限 ${dl} 次）` : ''}`;
  }

  // ── 上限 / 完成态：带明细（哪个宝箱/目标/档位 + 进度），并标记为当日终态只播一次 ──
  // 假面舞会：限额逐宝箱道具独立，必须点明是哪一个宝箱
  if (/item daily limit reached/i.test(m)) {
    const id = (/itemId=([^;\s]+)/i.exec(m) || [])[1] || '';
    const used = (/used=(\d+)/i.exec(m) || [])[1] || '';
    const limit = (/limit=(\d+)/i.exec(m) || [])[1] || '';
    const name = boxNameOf(id, resolve);
    const cnt = used && limit ? `（${used}/${limit}）` : '';
    return done(name ? `「${name}」宝箱今日已达上限${cnt}` : `宝箱今日已达上限${cnt}`);
  }
  if (/all party items capped today/i.test(m)) {
    return done('全部宝箱今日已达上限，等待次日重置');
  }
  if (/^box claimed\b/i.test(m)) {
    const id = (/itemId=([^;\s]+)/i.exec(m) || [])[1] || '';
    const today = (/today=(\d+\/\d+)/i.exec(m) || [])[1] || '';
    const name = boxNameOf(id, resolve);
    const who = name ? `「${name}」宝箱` : '宝箱';
    return `${who}已领取${today ? `（今日 ${today}）` : ''}`;
  }
  // 沙盘演习：1661 返回 0 的复核提示、完成态与每次挑战
  if ((hit = /sandbox 1661 returned time=0.*?stale retry (\d+)\/(\d+)/i.exec(m))) {
    return `今日挑战次数显示为 0，稍后复核（${hit[1]}/${hit[2]}）`;
  }
  if (/sandbox daily challenges complete/i.test(m)) {
    return done('今日挑战已全部完成（剩余 0 次）');
  }
  if (
    (hit = /sandbox silent challenge accepted:\s*attempts=(\d+).*?remainingAfter=(\d+)/i.exec(m))
  ) {
    return `已发起沙盘挑战（今日第 ${hit[1]} 次，剩余 ${hit[2]} 次）`;
  }
  // 花车/芯片空投：类型级日限额（带今日领取/还可领取）
  if (/float type daily pickup limit reached/i.test(m)) {
    const fid = field(m, 'float');
    const name = FLOAT_ZH[fid] || '';
    const p = quotaText(m, 'today', '今日领取', 'remain', '还可领取');
    return done(`${name ? `「${name}」` : ''}今日领取已达上限${p ? `（${p}）` : ''}`);
  }
  // 联盟集结：按集结目标限额
  if (/daily limit reached/i.test(m) && /target=/i.test(m)) {
    const target = noLatin((/target=([^;]+)/i.exec(m) || [])[1] || '') || '目标';
    const count = (/count=(\d+\/\d+)/i.exec(m) || [])[1] || '';
    return done(`「${target}」集结今日已达上限${count ? `（${count}）` : ''}`);
  }
  // 泰坦祝福 / 联盟机甲 / 联盟帮助 / 联盟科技：各自栏位的上限与进度
  if (/period claim limit reached/i.test(m)) {
    const left = (/left=([^;\s]+)/i.exec(m) || [])[1] || '';
    const total = (/totalNum=([^;\s]+)/i.exec(m) || [])[1] || '';
    const cnt = /^\d+$/.test(left) && /^\d+$/.test(total) ? `（已领 ${total}，未领 ${left}）` : '';
    return done(`本期领取已达上限${cnt}`);
  }
  if (/server donate quota used up today/i.test(m)) {
    const cur = (/todayTime=(\d+)/i.exec(m) || [])[1] || '';
    const limit = (/limit=(\d+)/i.exec(m) || [])[1] || '';
    return done(`今日捐献次数已达上限${cur && limit ? `（${cur}/${limit}）` : ''}`);
  }
  if (/server marked daily help limit reached/i.test(m)) return done('今日帮助次数已达上限');
  if (/skill: honor capped by server/i.test(m)) return done('技能捐献今日荣誉已达上限');
  if (/science: honor capped by server/i.test(m)) return done('科技捐献今日荣誉已达上限');
  if (/like daily limit reached|like accepted but no times left today/i.test(m)) {
    return done('今日点赞次数已达上限');
  }
  if ((hit = /daily supply capped at #(\d+)/i.exec(m))) {
    return done(`今日补给已达上限（已领 ${hit[1]} 档）`);
  }
  if (/daily supply capped/i.test(m)) return done('今日补给已达上限');
  if ((hit = /exchange done for today\.\s*tid=[^;]*;exchanged=(\d+);limit=(\d+)/i.exec(m))) {
    return done(`今日砍价兑换已达上限（${hit[1]}/${hit[2]}）`);
  }
  if (/all shareable items done/i.test(m)) {
    const total = (/total=(\d+)/i.exec(m) || [])[1] || '';
    const shared = (/shared=(\d+)/i.exec(m) || [])[1] || '';
    return done(`今日分享砍价商品已全部完成${total && shared ? `（${shared}/${total}）` : ''}`);
  }
  if (/score maxed/i.test(m)) {
    const total = (/total=(\d+)/i.exec(m) || [])[1] || '';
    const max = (/max=(\d+)/i.exec(m) || [])[1] || '';
    if (/wind-down settled/i.test(m)) return '积分已达上限，驻防队伍已全部召回';
    if (/recalling/i.test(m)) return '积分已达上限，正在召回驻防队伍';
    return done(`赛季积分已达上限${total && max ? `（${total}/${max}）` : ''}`);
  }
  if (/daily quota used up, skip attack/i.test(m)) return done('今日攻打次数已达上限，已跳过');
  if (/daily attack quota already used up today/i.test(m)) {
    const pair = /\((\d+)\/(\d+)\)/i.exec(m) || [];
    return done(
      `今日攻打次数已达上限${pair[1] ? `（${pair[1]}/${pair[2]}）` : ''}，仅继续领取奖励`,
    );
  }
  if ((hit = /quota full \(steal (\d+)\/(\d+), pack (\d+)\/(\d+)\)/i.exec(m))) {
    return done(`今日偷取与封存次数已达上限（偷取 ${hit[1]}/${hit[2]}，封存 ${hit[3]}/${hit[4]}）`);
  }
  if (/daily help exhausted today/i.test(m)) return done('今日协助次数已用完，明日继续');
  if (/daily apply exhausted today|daily apply quota used up/i.test(m)) {
    return done('今日培育申请次数已用完，仅继续领取和协助');
  }
  if (/cs-hunt count exhausted/i.test(m)) return done('夺宝次数已用完，已切换为助战模式');
  if (/all gather bounties done/i.test(m)) return done('今日采集悬赏已全部完成，明日继续');
  if (/free decoration coins claimed; server remaining=0/i.test(m)) {
    return done('免费套装金币已领取完毕');
  }
  // 其他带进度的上限/命中态
  if ((hit = /exchange ok\.\s*tid=[^;]*;num=(\d+);now=(\d+)\/(\d+)/i.exec(m))) {
    return `已兑换砍价商品（${hit[2]}/${hit[3]}）`;
  }
  if (/target march cap reached/i.test(m)) return '目标行军队伍数已达上限，本次已跳过';
  if (/target capacity full/i.test(m)) {
    const cur = (/now=(\d+)/i.exec(m) || [])[1] || '';
    const max = (/max=(\d+)/i.exec(m) || [])[1] || '';
    return `目标容量已满${cur && max ? `（${cur}/${max}）` : ''}，本次已跳过`;
  }
  if (/no troop room on target/i.test(m)) return '目标已无驻军空间，本次已跳过';

  // 失败 / 拒绝 / 跳过（放在具体动作之前，避免「召回被拒」被翻成成功）
  if (/rejected|denied|refused|not accepted|server said no/i.test(s)) {
    if (/refugee camp/i.test(s)) return '难民营集结未成功，稍后重试';
    if (/hero not home/i.test(s)) return '武将尚未回城，等待返回后重试';
    if (/already claimed/i.test(s)) return '奖励已领取过，本次已跳过';
    if (/daily.*limit|limit reached/i.test(s)) return '今日次数已达上限';
    return '服务器暂未受理，本次已跳过（可能已达上限）';
  }
  if (/rate.?limit|too frequent|back.?off/i.test(s)) return '操作过于频繁，稍后自动重试';
  if (tag === 'AUTO-HUNT' && /refugee camp.*(distress letter|10802 landing)/i.test(m))
    return '已前往难民营';
  if (/member cap reached/i.test(s)) return '集结人数已满，本次已跳过';
  if (/daily limit reached|limit reached|today.*limit/i.test(s)) return '今日已达上限';
  if (/no free march slot|no march slot|no available single army|no free|no selectable/i.test(s))
    return '没有空闲行军队列或可派队伍，本次已跳过';
  if (/\bfull\b/i.test(s)) return '目标已满，本次已跳过';
  if (/preset has no army|no army available|heroes all out|no army/i.test(s))
    return '没有可派出的队伍，本次已跳过';
  if (/cannot|not in an alliance|not enabled|abandon|expired/i.test(s))
    return '条件暂未满足，本次已跳过';
  if (
    /threw|failed|error|unavailable|missing|invalid|timeout|corrupt|unreadable|not sent/i.test(s)
  ) {
    return lvl === 'error' ? '运行受阻，请检查相关设置后重新启用' : '执行失败，稍后自动重试';
  }
  if (/skip|wait|not ready|busy|capped|nothing to do|no .*available|stale|dropped/i.test(s)) {
    if (/daily free quick-collect already used/i.test(s)) return '今日免费领取次数已用完';
    if (tag === 'AUTO-HUNT' && /refugee camp/i.test(s)) return '已前往难民营';
    if (/capped|limit/i.test(s))
      return tag === 'DAILY-SUPPLY' ? '今日补给已达上限' : '今日已达上限';
    if (/stale|dropped/i.test(s)) return '任务已过期，已跳过';
    return '条件暂未满足，本次已跳过';
  }

  // 具体任务动作（优先识别，保留玩家最关心的结果）
  if ((hit = /daily supply claimed\s*\(#(\d+)\)/i.exec(m))) return `已领取第 ${hit[1]} 档补给`;
  if (/daily supply capped/i.test(m)) return '今日补给已达上限';
  if (/coin harvest claimed/i.test(m)) return '已收取金币';
  if (/daily free quick-collect done/i.test(m)) return '已使用今日免费快速收取';
  if (/daily free quick-collect already used/i.test(m)) return '今日免费领取次数已用完';
  if (/^scan:/i.test(m)) return '正在检查未读邮件';
  if (/read-all group .* ok/i.test(m)) return '已自动已读邮件';
  if (/receive\b.*\bgift ok/i.test(m)) return '已领取联盟礼物';
  if (/helpall done/i.test(m)) return '已一键帮助盟友';
  if (/apply done/i.test(m)) return '已帮助盟友';
  if (/receive done/i.test(m)) return '已收取联盟礼物';
  if (/farm march ok/i.test(m)) return '已派兵采集资源田';
  if (/hunt march ok/i.test(m)) return '已派兵打野';
  if (/refugee camp.*(distress letter|10802 landing)/i.test(m)) return '已前往难民营';
  if (/out-of-window recall/i.test(m)) return '已召回超时队伍';
  if (/upgrade recall/i.test(m)) return '已召回队伍升级地块';
  if (/refugee camp.*(rally ok|open\+rally ok)/i.test(m)) return '已发起难民营集结';
  if (/speed up pickup march/i.test(m)) return '已使用加速并召回队伍';

  // 领取 / 收取类（带数量时展示数量）
  if ((hit = /claimed\s+(\d+)\s+rewards?/i.exec(m))) return `已领取 ${hit[1]} 份奖励`;
  if ((hit = /helped\s+(\d+)/i.exec(m))) return `已帮助 ${hit[1]} 名盟友`;
  if (/claim|collect|receive|pick|draw|reward|领取|harvest/i.test(s)) return '已领取奖励';
  if (/coin\b/i.test(s) && /(claim|harvest|collect|ok)/i.test(s)) return '已收取金币';

  // 其它高频动作
  if (/share/i.test(s)) return '已分享';
  if (/exchange|buy|purchase|shop/i.test(s)) return '已兑换或购买';
  if (/help|assist/i.test(s)) return '已帮助盟友';
  if (/donate|donation/i.test(s)) return '已捐献';
  if (/read/i.test(s)) return '已处理邮件';
  if (/repair|heal|speed.?up|accelerat/i.test(s)) return '已执行修复或加速';
  if (/potion|use.?item/i.test(s)) return '已使用道具';
  if (/scan|survey|refresh/i.test(s)) return '已刷新数据';
  if (/learn/i.test(s)) return '已记录新目标';
  if (/march ok/i.test(s)) return '已派兵出发';
  if (/attack/i.test(s)) return '已发起攻击';
  if (/join/i.test(s)) return '已加入队伍';
  if (/rally/i.test(s)) return '已发起集结';
  if (/dispatch|send/i.test(s)) return '已派发任务';
  if (/recommend|recall|cancel|stop/i.test(s)) return '已停止相关操作';

  // 带「成功/完成」但无具体动作：用该功能的默认动作短句
  if (/\b(ok|done|success|completed|finished)\b/i.test(s)) {
    return DEFAULT_ACTION[tag] || '已完成一次操作';
  }

  // 未命中：只给有意义的中文兜底，info 噪声直接丢弃
  if (lvl === 'error') return '运行受阻，请检查相关设置后重新启用';
  if (lvl === 'warn') return '操作未成功，稍后自动重试';
  return null;
}

/**
 * 格式化一条日志供桌面端运行日志区展示。
 * @param {{lvl:string, mod:string, msg:string, ts:number}} rec log.js 订阅记录
 * @param {{featureLabel?:Function, groupLabel?:Function, itemLabel?:Function}} [resolve] 功能/组中文名、宝箱道具名解析
 * @returns {{lvl:'info'|'warn'|'error', mod:string, msg:string, once?:true}|null} 不可展示（debug/内部噪音）返回 null；
 *   once=true 表示当日终态（已达上限/已全部完成），日志区只展示一次
 */
export function formatPanelLog(rec, resolve) {
  if (!rec || rec.lvl === 'debug') return null;
  const lvl = rec.lvl === 'error' ? 'error' : rec.lvl === 'warn' ? 'warn' : 'info';
  const raw = String(rec.msg == null ? '' : rec.msg);

  // 面板自身的开关操作（CORE 模块）：feature <id> enabled / group <id> disabled
  let hit = /^feature\s+(\S+)\s+(enabled|disabled)\b/i.exec(raw);
  if (hit) {
    const label = (resolve && resolve.featureLabel && resolve.featureLabel(hit[1])) || '功能';
    return {
      lvl: 'info',
      mod: '功能开关',
      msg: `「${label}」已${hit[2].toLowerCase() === 'enabled' ? '启用' : '停用'}`,
    };
  }
  hit = /^group\s+(\S+)\s+(enabled|disabled)\b/i.exec(raw);
  if (hit) {
    const label = (resolve && resolve.groupLabel && resolve.groupLabel(hit[1])) || '设置组';
    return {
      lvl: 'info',
      mod: '功能分组',
      msg: `「${label}」已${hit[2].toLowerCase() === 'enabled' ? '开启' : '关闭'}`,
    };
  }

  // 战斗/日常模式切换
  if (rec.mod === 'MODE') {
    if (/combat/i.test(raw)) return { lvl: 'info', mod: '战斗模式', msg: '已切换到战斗模式' };
    if (/daily/i.test(raw)) return { lvl: 'info', mod: '战斗模式', msg: '已切换到日常模式' };
    return null;
  }

  let modZh = TASK_ZH[rec.mod];
  if (!modZh) return null; // 非任务模块（网络/调度/存储/游戏接口等内部日志）不展示
  if (rec.mod === 'FLOAT_CAR') {
    const fid = field(raw, 'float');
    if (fid && FLOAT_MOD_ZH[fid]) modZh = FLOAT_MOD_ZH[fid];
  }
  if (lvl !== 'error' && NOISE_RE.test(raw)) return null;

  const tr = translateTask(raw, lvl, rec.mod, resolve);
  if (!tr) return null;
  const msg = typeof tr === 'string' ? tr : tr.msg;
  const cleanMsg = noLatin(msg) || LEVEL_FALLBACK[lvl];
  const out = { lvl, mod: modZh, msg: cleanMsg };
  if (typeof tr === 'object' && tr.once) out.once = true;
  return out;
}
