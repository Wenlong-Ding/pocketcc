// 掉落建筑「今日已领取次数」权威投影（gameData.itemDropReceivedNum）离线单测：
//   ① 读 UserData.getItemDropReceivedNumData()[entityType]（登录全量 + 10053 增量，与 WorldItemDropPop.getInfoLimit 同源）；
//      缺键按 0、数值归一为非负整数；每次现读，不缓存旧 UserData/旧 map。
//   ② 任一环不可读（无 UserData / 无方法 / 抛错 / 返回非对象 / entityType 非法）必须回 null（调用方据此整组回退本地日账）。
// 符号桩法同 tests/core/acl/coin-machine-free.test.js：__require 桩 + reprobe() 前后清探针缓存。
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '', reload() {} },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { gameData } = await import('../../../extension/src/core/game-api.js');
const { reprobe } = await import('../../../extension/src/core/acl-engine.js');

/**
 * 挂 __require 桩跑一次被测方法，前后清探针缓存。
 * @param {{userData?:object|null, noDataCenter?:boolean}} opt 可变信号
 * @param {function():*} run 被测调用
 * @returns {*} 调用结果
 */
function withStub(opt, run) {
  const modules = opt.noDataCenter
    ? {}
    : { DataCenter: { DATA: { ServerTime: 1763000000, UserData: opt.userData } } };
  reprobe();
  globalThis.__require = (name) => modules[name] || null;
  try {
    return run(modules);
  } finally {
    delete globalThis.__require;
    reprobe();
  }
}

/** 造一个带 getItemDropReceivedNumData 的 UserData 桩 */
function userWith(map) {
  return {
    getItemDropReceivedNumData() {
      return map;
    },
  };
}

test('权威计数：按实体类型读取（259 芯片祝福 / 287 新年弹珠）', () => {
  const map = { 259: 10, 287: 0 };
  withStub({ userData: userWith(map) }, () => {
    assert.equal(gameData.itemDropReceivedNum(259), 10);
    assert.equal(gameData.itemDropReceivedNum(287), 0);
  });
});

test('权威计数：缺键按 0；数值归一为非负整数（小数向下取整、负数/非数归 0、数字串可读）', () => {
  const map = { 259: 3.9, 287: -2, 255: '7', 256: 'abc' };
  withStub({ userData: userWith(map) }, () => {
    assert.equal(gameData.itemDropReceivedNum(259), 3);
    assert.equal(gameData.itemDropReceivedNum(287), 0);
    assert.equal(gameData.itemDropReceivedNum(255), 7);
    assert.equal(gameData.itemDropReceivedNum(256), 0);
    assert.equal(gameData.itemDropReceivedNum(999), 0);
  });
});

test('权威计数：每次现读（10053 增量换了新 map 立刻可见，不缓存旧读数）', () => {
  const first = { 259: 8 };
  withStub({ userData: userWith(first) }, (modules) => {
    assert.equal(gameData.itemDropReceivedNum(259), 8);
    modules.DataCenter.DATA.UserData = userWith({ 259: 10 });
    assert.equal(gameData.itemDropReceivedNum(259), 10);
  });
});

test('权威计数：无 UserData / 缺 DataCenter 模块 → null（不谎报 0）', () => {
  withStub({ userData: null }, () => {
    assert.equal(gameData.itemDropReceivedNum(259), null);
  });
  withStub({ noDataCenter: true }, () => {
    assert.equal(gameData.itemDropReceivedNum(259), null);
  });
});

test('权威计数：UserData 缺 getItemDropReceivedNumData → null', () => {
  withStub({ userData: {} }, () => {
    assert.equal(gameData.itemDropReceivedNum(259), null);
  });
});

test('权威计数：getItemDropReceivedNumData 抛错 → null（不冒泡）', () => {
  const user = {
    getItemDropReceivedNumData() {
      throw new Error('boom');
    },
  };
  withStub({ userData: user }, () => {
    assert.equal(gameData.itemDropReceivedNum(259), null);
  });
});

test('权威计数：返回 null / 字符串等非对象 → null', () => {
  withStub({ userData: userWith(null) }, () => {
    assert.equal(gameData.itemDropReceivedNum(259), null);
  });
  withStub({ userData: userWith('bad') }, () => {
    assert.equal(gameData.itemDropReceivedNum(259), null);
  });
});

test('权威计数：entityType 为空/非数 → null（不拿 map[0]/map[NaN] 冒充读数）', () => {
  const map = { 0: 5, NaN: 5 };
  withStub({ userData: userWith(map) }, () => {
    assert.equal(gameData.itemDropReceivedNum(null), null);
    assert.equal(gameData.itemDropReceivedNum(undefined), null);
    assert.equal(gameData.itemDropReceivedNum(''), null);
    assert.equal(gameData.itemDropReceivedNum('abc'), null);
  });
});
