/**
 * pocketcc.event
 * 游戏 EventCenter（cc.EventTarget 单例，EventCenter 导出为 EVENT）的薄封装：
 * 订阅按需挂（不常驻包 EVENT.on）；每个订阅包一层只做异常隔离的 wrapper（回调抛错不打断游戏侧其余监听）。
 * 不挂全局 hook，只在有人订阅时调用 EVENT.on、退订时配对 EVENT.off。
 *
 * 生命周期约定（feat 侧）：
 *   feat 订阅一律走 ctx.on.event(name, fn)（reactor 注入，自动登记到 entry.triggers），
 *   pause/卸载时框架统一退订；不要直接 pocketcc.event.on 后不管——EVENT 是跨场景/跨会话单例，
 *   不退订回调会一直挂游戏上。
 *   event.uninstall() 是"拆卸整个封装层"的最后防线（reload/换号路径），不是 feat 卸载的常规路径。
 *
 * 池化对象告诫（同 net.js Event.raw）：部分游戏事件载荷是复用的 model 引用，
 * 信号/队列里只取纯值，别长期持有回调参数里的对象。
 */
import { createLog } from './log.js';
import { game } from './game.js';

/**
 * event 底座具名导出（供 reactor/feat 走 ESM import，替代 window.pocketcc.event 全局摸取）。
 * IIFE 内在 api 构造完成后回赋值；bundle 同步求值，importer 读取时必已就绪。
 * @type {object|null}
 */
export let eventApi = null;

(function () {
  'use strict';

  /** @type {ReturnType<createLog>} 模块日志器（tag=EVENT） */
  const log = createLog('EVENT');

  /** @type {object|null} EventCenter 单例（game.get('EventCenter').EVENT） */
  var EVENT = null;
  /** @type {boolean} 封装层是否已安装 */
  var installed = false;

  // 单表：subs: name -> Map<fn, wrapper>（去重、退订配对、uninstall 遍历都走它）。
  // EventCenter.off 按 callback 引用严格匹配，我们注册时从不传 target，
  // 故 off(name, wrapper) 省略 target 也不会误删游戏自己的监听。
  /** @type {Map<string, Map<Function, Function>>} name -> Map<fn, wrapper> */
  var subs = new Map();

  /** 对外接口面，挂到 window.pocketcc.event */
  var api = {
    install: install,
    uninstall: uninstall,
    on: on,
    off: off,
  };

  /**
   * 生成登记到游戏上的保护包装：只做一件事——调原回调；异常吞掉只记 warn，
   * 保证我们的回调抛错不会打断游戏在同一事件上的其余监听。
   * @param {string} name 事件名
   * @param {Function} fn 用户原回调
   * @returns {Function} wrapper
   */
  function makeWrapper(name, fn) {
    return function () {
      try {
        fn.apply(this, arguments);
      } catch (err) {
        log.warn('callback %s threw', name, err);
      }
    };
  }

  /**
   * 该事件名下是否还有我们的订阅
   * @param {string} name 事件名
   * @returns {boolean}
   */
  function hasSubs(name) {
    var m = subs.get(name);
    return !!(m && m.size);
  }

  /** 订阅清空后删掉该事件名的表项，防泄漏 */
  function pruneName(name) {
    if (!hasSubs(name)) subs.delete(name);
  }

  /**
   * 订阅游戏事件
   * @param {string} name 事件名（EventId 的值，直接传字符串即可）
   * @param {function} fn 回调，实参与游戏 EVENT.emit 的一致（≤5）
   * @returns {function} unsubscribe；重复订阅（同 name 同 fn）为 no-op，返回等价的退订函数
   */
  function on(name, fn) {
    if (typeof name !== 'string' || !name || typeof fn !== 'function') {
      log.warn('on: invalid args (name=%s, fn=%s)', name, typeof fn);
      return function () {};
    }
    if (!installed && !install()) {
      log.warn('on %s: not installed, EventCenter unavailable.', name);
      return function () {};
    }
    var m = subs.get(name);
    if (!m) subs.set(name, (m = new Map()));
    var wrapper = m.get(fn);
    if (!wrapper) {
      wrapper = makeWrapper(name, fn);
      m.set(fn, wrapper);
      EVENT.on(name, wrapper);
    }
    return function () {
      offWrapper(name, wrapper, fn);
    };
  }

  /**
   * 真正的退订执行：游戏 off + 表项剔除 + 空名清理。幂等：表里已无此配对时静默返回。
   * @param {string} name 事件名
   * @param {Function} wrapper 登记时的保护包装
   * @param {Function} fn 用户原回调
   */
  function offWrapper(name, wrapper, fn) {
    var m = subs.get(name);
    if (!m || m.get(fn) !== wrapper) return;
    if (EVENT) EVENT.off(name, wrapper);
    m.delete(fn);
    pruneName(name);
  }

  /**
   * 显式退订（unsubscribe 的语法糖）。fn 必须是 on() 时传的同一个引用；
   * 查不到配对时静默 no-op——绝不落到"省略 callback 即删整个事件名"的游戏路径上。
   * @param {string} name 事件名
   * @param {function} fn 注册时的原函数
   */
  function off(name, fn) {
    if (typeof name !== 'string' || typeof fn !== 'function') return;
    var m = subs.get(name);
    var wrapper = m && m.get(fn);
    if (wrapper) offWrapper(name, wrapper, fn);
  }

  /**
   * 安装：取 EVENT 单例并置位。EVENT 在模块加载期即创建（EventCenter），无登录时机依赖。
   * 不挂任何全局 hook。
   * @returns {boolean} 安装成功
   */
  function install() {
    if (installed) return true;
    var mod = game.get('EventCenter');
    EVENT = mod && mod.EVENT;
    if (!EVENT || typeof EVENT.on !== 'function') {
      log.warn('install failed, EventCenter is missing.');
      EVENT = null;
      return false;
    }
    installed = true;
    log.info('installed.');
    return true;
  }

  /**
   * 卸载：清掉所有还登记在表里的订阅（最后防线；feat 卸载只该退自己的订）。
   * @returns {boolean} 卸载成功
   */
  function uninstall() {
    if (!installed) return true;
    for (const [name, m] of [...subs]) {
      for (const fn of [...m.keys()]) off(name, fn);
    }
    subs.clear();
    installed = false;
    EVENT = null;
    log.info('uninstalled.');
    return true;
  }

  window.pocketcc = window.pocketcc || {};
  window.pocketcc.event = api;
  eventApi = api; // 具名导出：与 window 同源，供 import { eventApi } 使用
  // 扩展内不自启：由 boot.js 在场景就绪后调用 install()（与 net.install 同一时机）
})();
