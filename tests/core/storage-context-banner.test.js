// 扩展重载后旧页面存储桥失效：storage.js 首次识别到 'Extension context invalidated' 时置失效态并
// 发 EVT.STORAGE_CONTEXT_INVALIDATED；面板在既有 #pc-upd-banner 槽位渲染只读警示「扩展已重载，请刷新页面」，
// 不自动刷新、不打断游戏进程。覆盖：事件只播一次、失效后读写短路不碰 bridge、面板接线与只读横幅标记。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NS } from '../../extension/src/core/constants.js';

const messageHandlers = [];
/** @type {'ok'|'dead'} 假 bridge 模式：dead 模拟扩展重载后旧上下文调用 chrome.* 的报错回执 */
let bridgeMode = 'ok';
/** @type {number} 发往 bridge 的请求笔数（验证失效后读写短路） */
let bridgeOps = 0;

globalThis.window = globalThis.window || {
  addEventListener(type, fn) {
    if (type === 'message') messageHandlers.push(fn);
  },
  removeEventListener() {},
  location: { href: '' },
  document: {},
  postMessage(msg) {
    if (!msg || msg.__ns !== NS || msg.dir !== 'main->bridge') return;
    bridgeOps++;
    queueMicrotask(() => {
      const reply =
        bridgeMode === 'dead'
          ? {
              source: globalThis.window,
              data: {
                __ns: NS,
                dir: 'bridge->main',
                id: msg.id,
                error: 'Extension context invalidated.',
              },
            }
          : {
              source: globalThis.window,
              data: {
                __ns: NS,
                dir: 'bridge->main',
                id: msg.id,
                result: msg.op === 'set' || msg.op === 'remove' ? true : undefined,
              },
            };
      for (const h of messageHandlers) h(reply);
    });
  },
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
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

const { storage, setNamespace, isStorageContextInvalidated } =
  await import('../../extension/src/core/storage.js');
const { bus, EVT } = await import('../../extension/src/core/bus.js');

test('上下文失效：首次错误触发一次事件，之后读写短路不再碰 bridge', async () => {
  let events = 0;
  const off = bus.on(EVT.STORAGE_CONTEXT_INVALIDATED, () => {
    events++;
  });
  setNamespace('pocketcc.u7.');
  assert.equal(isStorageContextInvalidated(), false);

  bridgeMode = 'dead';
  assert.equal(await storage.slot.get('probe'), undefined);
  assert.equal(isStorageContextInvalidated(), true);
  assert.equal(events, 1, '首次识别到失效必须广播一次');
  const deadOps = bridgeOps;
  assert.ok(deadOps > 0, '失效那笔应经 bridge 拿到错误回执');

  assert.equal(await storage.slot.get('probe2'), undefined);
  await storage.slot.set('probe3', { x: 1 });
  await storage.data.set('probe4', { x: 1 });
  assert.equal(events, 1, '不可逆失效态只播报一次');
  assert.equal(bridgeOps, deadOps, '失效后的读写全部短路，不再发 postMessage');
  off();
});

test('面板接线：只读警示进既有顶栏槽位，订阅失效事件且不提供动作按钮', () => {
  const base = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../extension/src');
  const uiSrc = readFileSync(path.join(base, 'core/ui/index.js'), 'utf8');
  const panelSrc = readFileSync(path.join(base, 'core/ui/panel.js'), 'utf8');

  const banner = uiSrc.match(/const CTX_LOST_BANNER_HTML =[\s\S]*?;/);
  assert.ok(banner, '缺少 CTX_LOST_BANNER_HTML 声明');
  assert.ok(banner[0].includes('扩展已重载，请刷新页面'), '警示文案必须固定');
  assert.ok(banner[0].includes('data-tone="warn"'), '应为警告色横幅');
  assert.ok(banner[0].includes('role="alert"'), '应作为无障碍警报播报');
  assert.ok(!banner[0].includes('<button'), '只读提示，不提供刷新/关闭动作');

  assert.ok(uiSrc.includes('isStorageContextInvalidated()'), '面板须按失效态决定是否显示提示');
  assert.ok(
    uiSrc.includes('slot.innerHTML = ctxLost + buildUpdateBanner('),
    '警示与更新横幅共用 #pc-upd-banner 槽位且不被更新刷新抹掉',
  );
  assert.ok(
    uiSrc.includes('bus.on(EVT.STORAGE_CONTEXT_INVALIDATED, renderUpdateUI)'),
    '必须订阅扩展上下文失效事件即时重绘',
  );
  assert.equal(
    (panelSrc.match(/id="pc-upd-banner"/g) || []).length,
    2,
    'PC 主干与手机旧版都应保留顶部横幅槽位',
  );
});
