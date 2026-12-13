/**
 * ACL 域切片 · 采集编队本地托管（core/acl/gather-preset.js）
 *
 * 背景（真机探针 chain 2026-12-13，probe v1~v7）：
 *   - 战争大厅「编队」页签的战斗/采集两页签由 PresetMarchController 原型 getter
 *     `gatherPresetMarchOpen` 控制（面板 PresetMarchNode.UpdateView 逐字读它，无其它判据）；
 *     该 getter 数值口径 = `UserData.VipLevel >= _gatherConfig[0]`（实测配置 ["10","8","1"]，军10 开放）。
 *   - 采集槽位锁定由 PresetMarchItem.UpdateItem 判据 `e >= list.length` 触发（采集列表空 → 全锁；
 *     文案「指挥官等级XX级解锁」借自战斗口径，是假象），与等级无关。
 *   - 保存走 requestSavePresetMarchData(type=1) → RequestId.SaveGatherPreMarch；
 *     服务器硬校验军级，军10 以下返回「等级不足」——客户端无法绕过（实测）。
 *
 * 本切片只提供三件原语（不碰游戏写接口，compliance：只读 + 本地内存注入）：
 *   ① open()     —— 原型 getter 补丁，页签开放（幂等，返回对称还原函数）；
 *   ② inject()   —— 采集数据对象 _MarchList 补空槽位（UI 出「设置」按钮的前提），幂等；
 *   ③ interceptSave() —— 包 requestSavePresetMarchData：type=GATHER 时把请求体交给调用方
 *      本地托管（不发服务器），其余 type 原样透传（对称还原）。
 * 保存成功的游戏侧表现（tips + 关面板 + EventId.PresetMarchSaveSuccess）由调用方自行复刻，
 *   本切片只做请求旁路。
 *
 * 符号知识收口说明：PresetMarchController 模块名与实例取法走 CAPS.presetMarch 同源；
 *   GATHER 枚举值 1 来自源码 `o.GATHER`（battle.js PRESET_TYPE 同口径），此处就近定义常量。
 */
import { game } from '../game.js';
import { createLog } from '../log.js';

/** @type {ReturnType<createLog>} 模块日志器（沿用 ACL 口径 tag=GAMEAPI） */
const log = createLog('GAMEAPI');

/** @type {number} PresetMarchType.GATHER（源码枚举：0 DEFEAULT / 1 GATHER，与 battle.js PRESET_TYPE 一致） */
const PRESET_TYPE_GATHER = 1;
/** @type {number} 采集编队槽位数（getPresetMarchCount(GATHER) 实测恒 8，与军级无关） */
const GATHER_SLOT_COUNT = 8;
/** @type {string} 原型补丁登记键（保存原始 getter 描述符，供对称还原） */
const PATCH_KEY = '__pccGatherOrigGetters';

/**
 * 取 PresetMarchController 单例（模块信封多形态兜底，缺失返回 null）。
 * @returns {object|null}
 */
function presetCtl() {
  var m = game.get('PresetMarchController');
  return (
    m &&
    ((m.default && m.default.instance) ||
      m.instance ||
      (m.PresetMarchController && m.PresetMarchController.instance)) ||
    null
  );
}

/**
 * 构造一个空采集预设槽位（UI 走非锁定分支所需的最小形态）。
 * 形状对齐服务器下发条目：Armys/HeroIds/extraArmy 三个 getter 名 + 下划线私有名并存，
 * PresetMarchItem.InitHeroAndArmys 两套读法都能吃到（源码 Armys/HeroIds/extraArmy 为首选）。
 * @returns {object}
 */
function emptySlot() {
  var s = { icon: 0, _Armys: [], _extraArmy: [], _HeroIds: [] };
  Object.defineProperty(s, 'Armys', {
    enumerable: false,
    get: function () {
      return s._Armys;
    },
  });
  Object.defineProperty(s, 'HeroIds', {
    enumerable: false,
    get: function () {
      return s._HeroIds;
    },
  });
  Object.defineProperty(s, 'extraArmy', {
    enumerable: false,
    get: function () {
      return s._extraArmy;
    },
  });
  return s;
}

/**
 * 判定一个槽位条目是否为空（无兵无英雄无补位）。
 * @param {object|null} slot 槽位条目
 * @returns {boolean}
 */
function isSlotEmpty(slot) {
  if (!slot) return true;
  var armys = slot.Armys || slot._Armys || [];
  var heroes = slot.HeroIds || slot._HeroIds || [];
  var extra = slot.extraArmy || slot._extraArmy;
  var extraN = Array.isArray(extra) ? extra.length : extra ? 1 : 0;
  var armyN = 0;
  for (var i = 0; i < armys.length; i++) {
    if (armys[i] && Number(armys[i].ArmyId || armys[i].armyId) > 0) {
      armyN++;
      break;
    }
  }
  return !armyN && !heroes.length && !extraN;
}

export const gatherPreset = {
  /** @returns {object|null} PresetMarchController 单例（缺失为 null，调用方据此降级） */
  controller: presetCtl,
  /** @returns {boolean} 采集编队当前是否被客户端门控（页签可见性真相） */
  isOpen() {
    var pm = presetCtl();
    try {
      return !!(pm && pm.gatherPresetMarchOpen);
    } catch (e) {
      return false;
    }
  },
  /**
   * 页签解锁：把原型 getter gatherPresetMarchOpen / gatherPresetMarchBattleOpen 补丁为恒 true。
   * 幂等；返回对称还原函数（还原后重算 UI 由调用方负责）。
   * @returns {{ok:boolean, patched:string[], restore:function():void}|{ok:false, reason:string}}
   */
  open() {
    var pm = presetCtl();
    if (!pm) return { ok: false, reason: 'controller-unavailable' };
    var proto = Object.getPrototypeOf(pm);
    var patched = [];
    if (!proto[PATCH_KEY]) Object.defineProperty(proto, PATCH_KEY, { value: {}, enumerable: false });
    var names = ['gatherPresetMarchOpen', 'gatherPresetMarchBattleOpen'];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      var d = Object.getOwnPropertyDescriptor(proto, name);
      if (!d || typeof d.get !== 'function') continue;
      if (d.get.__pccPatched) continue;
      // 顺手清掉旧版实验脚本可能留下的实例 shadow（destroyed 实例上残留会遮蔽原型）
      if (Object.prototype.hasOwnProperty.call(pm, name)) {
        try {
          delete pm[name];
        } catch (e) {
          /* strict mode 下 delete 失败可忽略：shadow 本身就是 true 方向 */
        }
      }
      proto[PATCH_KEY][name] = d;
      var patchedGetter = function () {
        return true;
      };
      patchedGetter.__pccPatched = true;
      Object.defineProperty(proto, name, {
        configurable: true,
        enumerable: d.enumerable,
        get: patchedGetter,
      });
      patched.push(name);
    }
    if (!patched.length) {
      // 全部已是补丁态（或符号漂移）：前者属成功幂等，后者由下方 isOpen 复核
      var okNow = this.isOpen();
      return okNow
        ? {
            ok: true,
            patched: [],
            restore: this.makeRestore(proto),
          }
        : { ok: false, reason: 'getter-missing' };
    }
    log.info('gather preset gate patched: %s.', patched.join(','));
    return { ok: true, patched: patched, restore: this.makeRestore(proto) };
  },
  /**
   * 构造还原函数（只还原登记过的原始描述符；外部又包了一层时跳过，退化为直通）。
   * @param {object} proto PresetMarchController.prototype
   * @returns {function():void}
   */
  makeRestore(proto) {
    return function restore() {
      var orig = proto[PATCH_KEY];
      if (!orig) return;
      Object.keys(orig).forEach(function (name) {
        var cur = Object.getOwnPropertyDescriptor(proto, name);
        if (cur && cur.get && cur.get.__pccPatched) {
          Object.defineProperty(proto, name, orig[name]);
        }
        delete orig[name];
      });
    };
  },
  /**
   * 采集数据对象（readPresetData 宿主）。
   * @returns {object|null}
   */
  data() {
    var pm = presetCtl();
    return (pm && pm._gatherPresetMarchData) || null;
  },
  /**
   * 槽位注入：把采集 _MarchList 补齐到 GATHER_SLOT_COUNT 个空槽位（已有数据不动）。
   * formation 两张表同步补齐，防保存路径按索引越界。幂等。
   * @returns {{ok:boolean, injected?:number, len?:number, reason?:string}}
   */
  inject() {
    var d = this.data();
    if (!d) return { ok: false, reason: 'data-unavailable' };
    var ml = d._MarchList;
    if (!Array.isArray(ml)) return { ok: false, reason: 'march-list-not-array' };
    var before = ml.length;
    while (ml.length < GATHER_SLOT_COUNT) ml.push(emptySlot());
    ['_formationList', '_formationV2List'].forEach(function (k) {
      var arr = d[k];
      if (Array.isArray(arr)) {
        while (arr.length < GATHER_SLOT_COUNT) arr.push(0);
      }
    });
    var injected = ml.length - before;
    if (injected > 0) log.debug('gather preset slots padded: %d -> %d.', before, ml.length);
    return { ok: true, injected: injected, len: ml.length };
  },
  /**
   * 采集槽位快照（供面板/调试展示）。只读。
   * @returns {Array<{idx:number, armys:number, heroes:number, empty:boolean}>}
   */
  snapshot() {
    var d = this.data();
    var list = (d && d._MarchList) || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i] || {};
      var armys = it.Armys || it._Armys || [];
      var heroes = it.HeroIds || it._HeroIds || [];
      var armyN = 0;
      for (var j = 0; j < armys.length; j++) {
        if (armys[j] && Number(armys[j].ArmyId || armys[j].armyId) > 0) armyN++;
      }
      out.push({ idx: i, armys: armyN, heroes: heroes.length, empty: isSlotEmpty(it) });
    }
    return out;
  },
  /**
   * 保存拦截：包实例方法 requestSavePresetMarchData。
   *   type===GATHER 时**不发服务器**（服务器必拒），把 (presetType, body, a, c) 交给 onGatherSave
   *   （a=面板组件，c=游戏成功回调——调用方可复刻「关面板」表现）；
   *   其余 type 原样透传原函数。幂等；返回还原函数。
   * @param {function(number, object, object, function):void} onGatherSave 采集保存旁路回调
   * @returns {{ok:boolean, restore?:function():void, reason?:string}}
   */
  interceptSave(onGatherSave) {
    var pm = presetCtl();
    if (!pm || typeof pm.requestSavePresetMarchData !== 'function') {
      return { ok: false, reason: 'save-method-missing' };
    }
    var cur = pm.requestSavePresetMarchData;
    if (cur.__pccGatherIntercept) {
      cur.__pccOnSave = onGatherSave;
      return { ok: true };
    }
    var orig = cur;
    var wrapper = function (type, body, a, c) {
      if (Number(type) === PRESET_TYPE_GATHER) {
        var cb = wrapper.__pccOnSave;
        if (typeof cb === 'function') {
          try {
            cb(Number(type), body, a, c);
            return;
          } catch (e) {
            log.warn('gather save intercept callback threw: %s', e && e.message);
          }
        }
        // 无回调时的保守出口：调用方未装好就静默丢弃比误发被拒好——但明确打 debug 留痕
        log.debug('gather preset save dropped (no local handler attached).');
        return;
      }
      return orig.apply(this, arguments);
    };
    wrapper.__pccGatherIntercept = true;
    wrapper.__pccOnSave = onGatherSave;
    wrapper.__pccOrig = orig;
    pm.requestSavePresetMarchData = wrapper;
    log.info('gather preset save intercepted (type=%d goes local).', PRESET_TYPE_GATHER);
    return {
      ok: true,
      restore: function () {
        if (pm.requestSavePresetMarchData === wrapper) {
          if (orig === undefined) delete pm.requestSavePresetMarchData;
          else pm.requestSavePresetMarchData = orig;
        }
      },
    };
  },
  /**
   * 把本地托管的一份采集编队写回 _gatherPresetMarchData（登录/启动时恢复用）。
   * 只重写列表内容，不扩容、不新增槽位（槽位由 inject() 补齐）。
   * 空项（null）以空槽位对象填充——游戏 PresetMarchItem 渲染直接读 `slot.Armys`，列表里不得有 null。
   * @param {Array<object|null>} list 服务器/本地保存口径的槽位数组
   * @returns {boolean}
   */
  applyLocal(list) {
    var d = this.data();
    if (!d || !Array.isArray(d._MarchList) || !Array.isArray(list)) return false;
    d._MarchList.length = 0;
    for (var i = 0; i < list.length; i++) {
      d._MarchList.push(list[i] || emptySlot());
    }
    return true;
  },
  /**
   * 「采集队列出征时开启」开关拦截：包实例方法 requesetUseGatherMarch（游戏原实现发
   *   USE_EXTEND_PRE_MARCH pbv2，低军级服务器回「数据错误」，实测）。
   *   拦截后**不发服务器**，只本地写 useGatherMarch 并调成功回调；feat 侧负责持久化。
   * @param {function(number):void} onLocal 本地生效回调（收到 0/1，落盘用）
   * @returns {{ok:boolean, restore?:function():void, reason?:string}}
   */
  interceptUseGather(onLocal) {
    var pm = presetCtl();
    if (!pm || typeof pm.requesetUseGatherMarch !== 'function') {
      return { ok: false, reason: 'use-gather-method-missing' };
    }
    var cur = pm.requesetUseGatherMarch;
    if (cur.__pccGatherUseIntercept) {
      cur.__pccOnLocal = onLocal;
      return { ok: true };
    }
    var orig = cur;
    var wrapper = function (use, cb) {
      var v = Number(use) ? 1 : 0;
      try {
        this.useGatherMarch = v;
      } catch (e) {
        /* ignore */
      }
      if (typeof cb === 'function') {
        try {
          cb(v);
        } catch (e) {
          /* 游戏回调异常不外抛 */
        }
      }
      var h = wrapper.__pccOnLocal;
      if (typeof h === 'function') {
        try {
          h(v);
        } catch (e) {
          log.warn('gather use-toggle local callback threw: %s', e && e.message);
        }
      }
      log.debug('gather use-toggle applied locally: %d (USE_EXTEND_PRE_MARCH suppressed).', v);
    };
    wrapper.__pccGatherUseIntercept = true;
    wrapper.__pccOnLocal = onLocal;
    wrapper.__pccOrig = orig;
    pm.requesetUseGatherMarch = wrapper;
    log.info('gather use-toggle intercepted (server protocol suppressed).');
    return {
      ok: true,
      restore: function () {
        if (pm.requesetUseGatherMarch === wrapper) {
          if (orig === undefined) delete pm.requesetUseGatherMarch;
          else pm.requesetUseGatherMarch = orig;
        }
      },
    };
  },
  /** @returns {boolean} 「采集队列出征时开启」当前本地值 */
  isUseGather() {
    var pm = presetCtl();
    try {
      return !!(pm && Number(pm.useGatherMarch));
    } catch (e) {
      return false;
    }
  },
  /**
   * 直接写本地开关值（登录/启动回放本地持久化设置用；不发任何协议）。
   * @param {number} v 0/1
   * @returns {boolean}
   */
  setUseGather(v) {
    var pm = presetCtl();
    if (!pm) return false;
    try {
      pm.useGatherMarch = Number(v) ? 1 : 0;
      return true;
    } catch (e) {
      return false;
    }
  },
  /**
   * 图标保存拦截：包实例方法 requestSavePreMarchIcon。
   *   签名实证（v8 探针）：requestSavePreMarchIcon(type, index, icon)——三个**字符串**实参，
   *   type "1"=采集 / 其他=战斗。采集时服务器回 param error（低军级），故旁路为本地生效；
   *   战斗（type 非 "1"）原样透传，不影响正常图标保存。
   * @param {function(number, number):void} onIconLocal 采集图标本地生效回调 (index, icon)
   * @returns {{ok:boolean, restore?:function():void, reason?:string}}
   */
  interceptIcon(onIconLocal) {
    var pm = presetCtl();
    if (!pm || typeof pm.requestSavePreMarchIcon !== 'function') {
      return { ok: false, reason: 'icon-method-missing' };
    }
    var cur = pm.requestSavePreMarchIcon;
    if (cur.__pccGatherIconIntercept) {
      cur.__pccOnIconLocal = onIconLocal;
      return { ok: true };
    }
    var orig = cur;
    var wrapper = function () {
      var args = Array.prototype.slice.call(arguments);
      // 实参为字符串（v8 实证）；只在明确采集（"1"）时旁路，其余透传
      if (String(args[0]) === '1') {
        var index = Number(args[1]) || 0;
        var icon = Number(args[2]) || 0;
        var h = wrapper.__pccOnIconLocal;
        if (typeof h === 'function') {
          try {
            h(index, icon);
          } catch (e) {
            log.warn('gather icon local callback threw: %s', e && e.message);
          }
        }
        return;
      }
      return orig.apply(this, arguments);
    };
    wrapper.__pccGatherIconIntercept = true;
    wrapper.__pccOnIconLocal = onIconLocal;
    wrapper.__pccOrig = orig;
    pm.requestSavePreMarchIcon = wrapper;
    log.info('gather preset icon intercept installed (type="1" goes local).');
    return {
      ok: true,
      restore: function () {
        if (pm.requestSavePreMarchIcon === wrapper) {
          if (orig === undefined) delete pm.requestSavePreMarchIcon;
          else pm.requestSavePreMarchIcon = orig;
        }
      },
    };
  },
  /**
   * 直接写采集槽位图标（游戏数据对象 + 供本地存储回放）。
   * @param {number} index 槽位索引
   * @param {number} icon 图标 id
   * @returns {boolean}
   */
  setSlotIcon(index, icon) {
    var d = this.data();
    if (!d || !Array.isArray(d._MarchList) || !(index >= 0)) return false;
    var it = d._MarchList[index];
    if (!it) return false;
    try {
      it.icon = Number(icon) || 0;
      return true;
    } catch (e) {
      return false;
    }
  },
  /** 常量导出（面板侧展示/单测用） */
  PRESET_TYPE_GATHER: PRESET_TYPE_GATHER,
  GATHER_SLOT_COUNT: GATHER_SLOT_COUNT,
};
