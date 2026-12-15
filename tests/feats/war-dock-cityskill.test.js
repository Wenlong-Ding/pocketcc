// 城皮技能投影：图标走游戏 changePic 口径（SKIN.pic_new 优先、pic 兜底），
// 效果文本走 SkinSkillDetailNode 同源字段（city_skill_desc + skill_desc_para）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { createCitySkill } from '../../extension/src/feats/battle/war-dock/cityskill/index.js';
import { ringView, statusLine } from '../../extension/src/feats/battle/war-dock/gear/view.js';
import { gameData, l10n, mecha } from '../../extension/src/core/game-api.js';

const real = {
  tableRows: l10n.tableRows,
  tableRow: l10n.tableRow,
  text: l10n.text,
  castleFaces: gameData.castleFaces,
  citySkillState: gameData.citySkillState,
  citySkillBuff: gameData.citySkillBuff,
  nextDailyResetTs: gameData.nextDailyResetTs,
  serverNow: mecha.serverNow,
};

after(() => {
  l10n.tableRows = real.tableRows;
  l10n.tableRow = real.tableRow;
  l10n.text = real.text;
  gameData.castleFaces = real.castleFaces;
  gameData.citySkillState = real.citySkillState;
  gameData.citySkillBuff = real.citySkillBuff;
  gameData.nextDailyResetTs = real.nextDailyResetTs;
  mecha.serverNow = real.serverNow;
});

function stubTables(skinOver, cfgOver) {
  const skin = Object.assign(
    {
      id: 9001,
      name: 'skin_name_9001',
      city_skill_id: 501,
      pic: 'image/old/9001',
      pic_new: 'image/new/9001',
    },
    skinOver,
  );
  const cfg = Object.assign(
    {
      id: 501,
      name: 'city_skill_501',
      city_skill_desc: 'city_skill_desc_501',
      skill_desc_para: '20|30',
      times_perday: 2,
      cd_time: 1800,
      skill_type: 1,
      object_type: 1,
    },
    cfgOver,
  );
  l10n.tableRows = (t) => (t === 'skill_table' ? [{ type: 1, function_id: 9001 }] : []);
  l10n.tableRow = (t, id) => {
    if (t === 'SKIN' && Number(id) === 9001) return skin;
    if (t === 'City_Skill' && Number(id) === 501) return cfg;
    return null;
  };
  l10n.text = (k, a, b) => {
    if (k === 'city_skill_desc_501') return '攻击 +' + a + '%，持续 ' + b + ' 秒';
    if (k === 'city_skill_501') return '能量矩阵';
    if (k === 'skin_name_9001') return '测试城皮';
    return String(k);
  };
  gameData.castleFaces = () => [{ skinId: 9001 }];
  gameData.citySkillState = () => null;
  gameData.citySkillBuff = () => null;
  gameData.nextDailyResetTs = () => 5000;
  mecha.serverNow = () => 1000;
}

test('城皮技能图标：pic_new 优先，缺失回落 pic（游戏 changePic 同口径）', () => {
  stubTables();
  const ctl = createCitySkill({});
  assert.equal(ctl.projectSlot({ ref: 9001 }).iconPath, 'image/new/9001');
  assert.equal(ctl.candidates()[0].iconPath, 'image/new/9001');

  stubTables({ pic_new: '' });
  assert.equal(ctl.projectSlot({ ref: 9001 }).iconPath, 'image/old/9001');
  assert.equal(ctl.candidates()[0].iconPath, 'image/old/9001');
});

test('城皮技能效果：city_skill_desc 带模板参数，缺键回落城市主动技能', () => {
  stubTables();
  const ctl = createCitySkill({});
  assert.equal(ctl.projectSlot({ ref: 9001 }).effect, '攻击 +20%，持续 30 秒');

  stubTables(null, { city_skill_desc: '', desc: '' });
  assert.equal(ctl.projectSlot({ ref: 9001 }).effect, '城市主动技能');
});

test('城皮技能可用态：每日次数用尽锁到次日 0 点，环走冷却倒计时', () => {
  stubTables();
  gameData.citySkillState = () => ({ cdTime: 0, count: 2 });
  const ctl = createCitySkill({});
  const m = ctl.projectSlot({ ref: 9001 });
  assert.equal(m.usable, false);
  assert.equal(m.dailyLock, true);
  assert.equal(m.cdEnd, 5000);
  assert.equal(m.remainSec, 4000);
  assert.match(m.note, /今日次数已用完，次日 0 点恢复/);
  assert.equal(ctl.metaOf({ ref: 9001 }), '今日已用完');
  assert.equal(ringView(m, 1000).badgeText, 'CD');
  assert.match(statusLine(m, 1000), /次日 0 点恢复/);
});

test('城皮技能每日次数型冷却：有 cd_time 时按施放时刻反推总长，环从满圈递减到次日 0 点', () => {
  stubTables(null, { cd_time: 1800, times_perday: 1 });
  gameData.citySkillState = () => ({ cdTime: 2800, count: 1 }); // 1000 施放 → CD 到 2800，但次数用尽锁到 5000
  const ctl = createCitySkill({});
  const m = ctl.projectSlot({ ref: 9001 });
  assert.equal(m.cdEnd, 5000);
  assert.equal(m.durationSec, 4000);
  assert.equal(ringView(m, 1000).ratio, 1);
  assert.equal(ringView(m, 3000).ratio, 0.5);
});

test('城皮技能生效期：环走效果持续倒计时，冷却目标仍在副标题后段生效', () => {
  stubTables(null, { cd_time: 0, times_perday: 1, buff_time: 300 });
  gameData.citySkillState = () => ({ cdTime: 0, count: 1 });
  gameData.citySkillBuff = () => ({ startTime: 1000, endTime: 1250 });
  const ctl = createCitySkill({});
  const m = ctl.projectSlot({ ref: 9001 });
  assert.equal(m.effectActive, true);
  assert.equal(m.effectRemainSec, 250);
  assert.equal(m.effectSec, 250);
  assert.equal(m.usable, false);
  assert.equal(ringView(m, 1000).badgeText, '效');
  assert.equal(ringView(m, 1000).ratio, 1);
  assert.equal(ringView(m, 1125).ratio, 0.5);
  assert.match(statusLine(m, 1000), /生效中 · 剩余/);
  assert.equal(ringView(m, 1300).badgeText, 'CD');
  assert.match(statusLine(m, 1300), /次日 0 点恢复/);
});

test('城皮技能可叠加：效果生效中但仍可再次释放时，环留效果倒计时、副标题标可再次释放', () => {
  stubTables(); // times_perday=2
  gameData.citySkillState = () => ({ cdTime: 0, count: 1 });
  gameData.citySkillBuff = () => ({ startTime: 1000, endTime: 1600 });
  const ctl = createCitySkill({});
  const m = ctl.projectSlot({ ref: 9001 });
  assert.equal(m.usable, true);
  assert.equal(m.effectActive, true);
  assert.equal(ringView(m, 1000).badgeText, '效');
  assert.match(statusLine(m, 1000), /今日还可释放 1 次/);
});

test('城皮技能冷却环：按配置冷却时长从满圈递减，缺失时长保持满圈', () => {
  stubTables(null, { cd_time: 3600 });
  gameData.citySkillState = () => ({ cdTime: 4600, count: 0 }); // now=1000 → 刚用完，剩 3600
  const ctl = createCitySkill({});
  const just = ctl.projectSlot({ ref: 9001 });
  assert.equal(just.remainSec, 3600);
  assert.equal(just.durationSec, 3600);
  assert.equal(ringView(just, 1000).ratio, 1);
  assert.equal(ringView(just, 1000).badgeText, 'CD');

  gameData.citySkillState = () => ({ cdTime: 2800, count: 0 }); // 剩 1800 / 总 3600
  const half = ctl.projectSlot({ ref: 9001 });
  assert.equal(ringView(half, 1000).ratio, 0.5);

  stubTables(null, { cd_time: 0 });
  gameData.citySkillState = () => ({ cdTime: 2800, count: 0 });
  const unknown = ctl.projectSlot({ ref: 9001 });
  assert.equal(unknown.remainSec, 1800);
  assert.equal(ringView(unknown, 1000).ratio, 1);
});

test('城皮技能候选：未拥有城皮对应的技能不进入选择器', () => {
  stubTables();
  gameData.castleFaces = () => [];
  const ctl = createCitySkill({});
  assert.deepEqual(ctl.candidates(), []);
  // 已配置的旧槽仍保留投影，便于配置页发现并移除，不因候选过滤而报错
  assert.equal(ctl.projectSlot({ ref: 9001 }).owned, false);

  gameData.castleFaces = () => [{ skinId: 9001 }];
  assert.equal(ctl.candidates()[0].ref, 9001);
});
