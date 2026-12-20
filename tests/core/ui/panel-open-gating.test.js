// 浮层入口/快捷键门控回归：系统设置内四个「唤出」按钮未启用时置灰并带快捷键说明（行为日志浮窗独立，
// 不随 dashcam 开关置灰）、取消勾选同步关闭已打开浮层；行为日志浮窗 Ctrl+L 三端恒可用；
// 聊天/全局地图/镜头跳转快捷键未启用时不消费事件且不弹层；桌面/Android 实时上报行与端口不随运行日志开关置灰（iOS 仍降级）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const listeners = [];
globalThis.window = globalThis.window || {
  addEventListener(type, fn) {
    listeners.push({ type, fn });
  },
  removeEventListener() {},
  location: { href: '' },
  document: {},
  innerWidth: 1280,
  innerHeight: 900,
  matchMedia: () => ({ matches: false }),
};
globalThis.window.innerWidth = 1280;
globalThis.window.innerHeight = 900;
globalThis.window.matchMedia = () => ({ matches: false });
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

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
function setNavigator(ua, maxTouchPoints) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: ua, maxTouchPoints },
    configurable: true,
  });
}
function restoreNavigator() {
  if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
  else delete globalThis.navigator;
}

const { reactor } = await import('../../../extension/src/core/reactor.js');
const { configs, features, findFeature } = await import('../../../extension/src/core/registry.js');
const { runLogOverlayAvailable } = await import('../../../extension/src/core/host.js');
const { buildPanelHTML, syncCustomControls } =
  await import('../../../extension/src/core/ui/panel.js');

const OPEN_CASES = [
  ['chatWindow', 'Ctrl+K', '唤出聊天浮层并收起面板'],
  ['globalMap', 'Ctrl+M', '唤出全局地图浮层并收起面板'],
  ['quickJump', 'Ctrl+G', '唤出镜头跳转浮层并收起面板'],
  ['dashcam', 'Ctrl+L', '唤出行为日志浮窗并收起面板'],
];

const overlayCalls = {};
for (const [fid] of OPEN_CASES.slice(0, 3)) {
  const state = { open: 0, close: 0 };
  overlayCalls[fid] = state;
  reactor.register({
    id: fid,
    label: fid,
    panelHotkey: OPEN_CASES.find(([id]) => id === fid)[1],
    storageKey: `pocketcc.test.${fid}`,
    defaults: { enabled: false },
    fields: [],
    toModuleCfg: (c) => ({ enabled: !!(c && c.enabled) }),
    panelOpen() {
      state.open++;
    },
    panelClose() {
      state.close++;
    },
  });
}
for (const f of features()) configs[f.id] = Object.assign({}, f.defaults, { enabled: false });
const dashState = { open: 0, close: 0 };
overlayCalls.dashcam = dashState;
const dashFeature = findFeature('dashcam');
dashFeature.panelOpen = () => {
  dashState.open++;
};
dashFeature.panelClose = () => {
  dashState.close++;
};
configs.dashcam = { enabled: false, port: 7391, flushSec: 5, minLvl: 'debug' };
for (const [fid] of OPEN_CASES.slice(0, 3)) configs[fid] = { enabled: false };

function resetOverlayCalls() {
  for (const [fid] of OPEN_CASES) {
    overlayCalls[fid].open = 0;
    overlayCalls[fid].close = 0;
  }
}

function setAllEnabled(on) {
  configs.dashcam.enabled = on;
  for (const [fid] of OPEN_CASES.slice(0, 3)) configs[fid].enabled = on;
}

/** 截取简单单层函数体（onKeydown 等收尾为行首 `}`） */
function fnBody(src, name) {
  const start = src.indexOf(`function ${name}(e) {`);
  assert.ok(start >= 0, `应存在 ${name}`);
  const end = src.indexOf('\n}', start);
  return src.slice(start, end + 2);
}

test('行为日志浮窗可用性：与系统日志/dashcam 开关无关，三端始终可用', () => {
  try {
    setNavigator(DESKTOP_UA, 0);
    assert.equal(runLogOverlayAvailable({ enabled: false }), true);
    assert.equal(runLogOverlayAvailable({ enabled: true }), true);
    assert.equal(runLogOverlayAvailable(null), true);

    globalThis.window.__pccNative = {};
    try {
      setNavigator(IPHONE_UA, 5);
      assert.equal(
        runLogOverlayAvailable({ enabled: false }),
        true,
        'Android 宿主不依赖 dashcam 开关',
      );
      assert.equal(runLogOverlayAvailable({ enabled: true }), true);
    } finally {
      delete globalThis.window.__pccNative;
    }

    setNavigator(IPHONE_UA, 5);
    assert.equal(
      runLogOverlayAvailable({ enabled: false }),
      true,
      'iOS 无 dashcam 仍可打开行为日志',
    );
    assert.equal(runLogOverlayAvailable(null), true);
  } finally {
    restoreNavigator();
  }
});

test('「唤出」按钮：前三功能未启用时置灰并附快捷键说明，行为日志浮窗恒可用', () => {
  try {
    setNavigator(DESKTOP_UA, 0);
    setAllEnabled(false);
    for (const legacy of [false, true]) {
      const html = buildPanelHTML(legacy);
      for (const [fid, key] of OPEN_CASES.slice(0, 3)) {
        const off = `<span class="pc-sec-ops"><button type="button" class="pc-sec-open" data-fid="${fid}" title="需先启用本功能（${key}）" disabled>唤出</button><kbd class="pc-sec-key">${key}</kbd></span>`;
        assert.equal(
          html.split(off).length - 1,
          1,
          `${legacy ? '旧版' : 'PC'} 应有一个置灰的 ${fid} 唤出入口`,
        );
      }
      const dashBtn = `<span class="pc-sec-ops"><button type="button" class="pc-sec-open" data-fid="dashcam" title="唤出行为日志浮窗并收起面板（Ctrl+L）">唤出</button><kbd class="pc-sec-key">Ctrl+L</kbd></span>`;
      assert.equal(
        html.split(dashBtn).length - 1,
        1,
        `${legacy ? '旧版' : 'PC'} 行为日志唤出入口不应置灰`,
      );
    }
    setAllEnabled(true);
    for (const legacy of [false, true]) {
      const html = buildPanelHTML(legacy);
      for (const [fid, key, base] of OPEN_CASES) {
        const on = `<span class="pc-sec-ops"><button type="button" class="pc-sec-open" data-fid="${fid}" title="${base}（${key}）">唤出</button><kbd class="pc-sec-key">${key}</kbd></span>`;
        assert.equal(
          html.split(on).length - 1,
          1,
          `${legacy ? '旧版' : 'PC'} 应有一个可用的 ${fid} 唤出入口`,
        );
        assert.ok(!html.includes(`class="pc-sec-open" data-fid="${fid}" title="需先启用`));
      }
    }
  } finally {
    restoreNavigator();
  }
});

test('syncCustomControls：前三功能唤出按钮随开关同步置灰/关闭浮层，行为日志浮窗恒可用', () => {
  try {
    setNavigator(DESKTOP_UA, 0);
    const buttons = OPEN_CASES.map(([fid]) => ({
      dataset: { fid },
      disabled: false,
      title: '',
    }));
    const panel = {
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '.pc-sec-open[data-fid]' ? buttons : []),
    };
    setAllEnabled(false);
    resetOverlayCalls();
    syncCustomControls(panel);
    buttons.forEach((btn, i) => {
      const [fid, key] = OPEN_CASES[i];
      if (fid === 'dashcam') {
        assert.equal(btn.disabled, false, '行为日志唤出入口不受 dashcam 开关影响');
        assert.equal(btn.title, '唤出行为日志浮窗并收起面板（Ctrl+L）');
        assert.equal(overlayCalls[fid].close, 0, '不主动关闭行为日志浮窗');
        return;
      }
      assert.equal(btn.disabled, true, `${fid} 应置灰`);
      assert.equal(btn.title, `需先启用本功能（${key}）`);
      assert.equal(overlayCalls[fid].close, 1, `${fid} 停用应关闭浮层`);
    });

    configs.chatWindow.enabled = true;
    configs.quickJump.enabled = true;
    resetOverlayCalls();
    syncCustomControls(panel);
    const byFid = Object.fromEntries(OPEN_CASES.map(([fid], i) => [fid, buttons[i]]));
    assert.equal(byFid.chatWindow.disabled, false);
    assert.equal(byFid.chatWindow.title, '唤出聊天浮层并收起面板（Ctrl+K）');
    assert.equal(byFid.quickJump.disabled, false);
    assert.equal(byFid.quickJump.title, '唤出镜头跳转浮层并收起面板（Ctrl+G）');
    assert.equal(byFid.globalMap.disabled, true);
    assert.equal(byFid.globalMap.title, '需先启用本功能（Ctrl+M）');
    assert.equal(byFid.dashcam.disabled, false);
    assert.equal(byFid.dashcam.title, '唤出行为日志浮窗并收起面板（Ctrl+L）');
    assert.equal(overlayCalls.chatWindow.close, 0, '启用的功能不关闭浮层');
    assert.equal(overlayCalls.quickJump.close, 0);
    assert.equal(overlayCalls.globalMap.close, 1, '停用功能关闭浮层');
    assert.equal(overlayCalls.dashcam.close, 0, '行为日志浮窗不随系统日志开关关闭');

    resetOverlayCalls();
    configs.dashcam.enabled = true;
    syncCustomControls(panel);
    assert.equal(byFid.dashcam.disabled, false);
    assert.equal(byFid.dashcam.title, '唤出行为日志浮窗并收起面板（Ctrl+L）');
    assert.equal(overlayCalls.dashcam.close, 0);
  } finally {
    restoreNavigator();
  }
});

test('实时上报行与端口：桌面/Android 不随运行日志勾选置灰，iOS 无 dashcam 保持降级禁用', () => {
  const mkClassList = () => {
    const set = new Set();
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      toggle: (c, force) => {
        const on = force === undefined ? !set.has(c) : !!force;
        if (on) set.add(c);
        else set.delete(c);
        return on;
      },
      contains: (c) => set.has(c),
    };
  };
  const rtRow = { classList: mkClassList(), title: '' };
  const portRow = { classList: mkClassList() };
  const rt = { disabled: false, checked: false, title: '' };
  const port = {
    value: '',
    disabled: false,
    closest: (sel) => (sel === '.ms-portrow' ? portRow : null),
  };
  const lvlSel = { value: '' };
  const panel = {
    querySelector: (sel) =>
      ({
        '#pc-dash-lvl': lvlSel,
        '#pc-dash-realtime': rt,
        '#pc-dash-port': port,
        '.ms-dashfn[data-fn="realtime"]': rtRow,
      })[sel] || null,
    querySelectorAll: () => [],
  };
  try {
    setNavigator(DESKTOP_UA, 0);
    configs.dashcam = { enabled: false, port: 7391, flushSec: 5, minLvl: 'debug' };
    syncCustomControls(panel);
    assert.equal(rt.disabled, false, '桌面未勾选不改实时上报开关禁用态');
    assert.equal(rt.checked, false);
    assert.equal(rtRow.classList.contains('is-disabled'), false, '实时上报行不置灰');
    assert.equal(rtRow.classList.contains('is-off'), false);
    assert.equal(rtRow.title, '');
    assert.equal(port.disabled, false, '端口不随勾选禁用');
    assert.equal(port.value, 7391);
    assert.equal(portRow.classList.contains('is-disabled'), false);

    configs.dashcam.enabled = true;
    syncCustomControls(panel);
    assert.equal(rt.checked, true);
    assert.equal(rt.disabled, false);
    assert.equal(rtRow.classList.contains('is-disabled'), false);
    assert.equal(port.disabled, false);
    assert.equal(portRow.classList.contains('is-disabled'), false);

    setNavigator(IPHONE_UA, 5);
    configs.dashcam.enabled = false;
    syncCustomControls(panel);
    assert.equal(rt.disabled, true);
    assert.equal(rt.checked, false);
    assert.ok(rt.title.includes('当前宿主无本机 dashcam'));
    assert.equal(rtRow.classList.contains('is-disabled'), true);
    assert.equal(rtRow.classList.contains('is-off'), false);
    assert.equal(port.disabled, true);
    assert.equal(portRow.classList.contains('is-disabled'), true);
  } finally {
    restoreNavigator();
  }
});

test('行为日志浮窗 Ctrl+L：三端始终响应并消费快捷键，不依赖系统日志开关', async () => {
  const { RunLogOverlay } = await import('../../../extension/src/core/ui/run-log-overlay.js');
  const prevWindowAdd = globalThis.window.addEventListener;
  let keyHandler = null;
  globalThis.window.addEventListener = (type, fn) => {
    if (type === 'keydown') keyHandler = fn;
  };
  try {
    setNavigator(DESKTOP_UA, 0);
    configs.dashcam = { enabled: false, port: 7391, flushSec: 5, minLvl: 'debug' };
    const o = new RunLogOverlay();
    let toggled = 0;
    o.toggle = () => {
      toggled++;
      return true;
    };
    o.installHotkey();
    assert.ok(keyHandler, '应挂载 Ctrl+L keydown 监听');
    const fire = () => {
      const ev = {
        ctrlKey: true,
        altKey: false,
        key: 'l',
        code: 'KeyL',
        prevented: 0,
        stopped: 0,
        preventDefault() {
          this.prevented++;
        },
        stopPropagation() {
          this.stopped++;
        },
      };
      keyHandler(ev);
      return ev;
    };
    let ev = fire();
    assert.equal(toggled, 1, '桌面即使 dashcam 未启用也响应 Ctrl+L');
    assert.equal(ev.prevented, 1);
    assert.equal(ev.stopped, 1);

    configs.dashcam.enabled = true;
    ev = fire();
    assert.equal(toggled, 2);
    assert.equal(ev.prevented, 1);
    assert.equal(ev.stopped, 1);

    configs.dashcam.enabled = false;
    setNavigator(IPHONE_UA, 5);
    ev = fire();
    assert.equal(toggled, 3, 'iOS 无 dashcam 宿主仍可打开行为日志');
    assert.equal(ev.prevented, 1);
    assert.equal(ev.stopped, 1);

    const other = {
      ctrlKey: true,
      altKey: false,
      key: 'x',
      code: 'KeyX',
      preventDefault() {},
      stopPropagation() {},
    };
    keyHandler(other);
    assert.equal(toggled, 3, '其它按键不触发');
  } finally {
    globalThis.window.addEventListener = prevWindowAdd;
    restoreNavigator();
  }
});

test('行为日志浮窗几何对齐设备物理像素，拖动/缩放期间关闭毛玻璃合成层', async () => {
  const { RunLogOverlay } = await import('../../../extension/src/core/ui/run-log-overlay.js');
  const src = readFileSync(
    new URL('../../../extension/src/core/ui/run-log-overlay.js', import.meta.url),
    'utf8',
  );
  const o = new RunLogOverlay();
  o.win = { style: {} };
  const prevDpr = globalThis.window.devicePixelRatio;
  try {
    globalThis.window.devicePixelRatio = 1.25;
    o.geom = { x: 101, y: 80.3, w: 320.7, h: 219.1 };
    o.applyGeom();
    for (const [prop, css] of [
      ['left', '100.8px'],
      ['top', '80px'],
      ['width', '320.8px'],
      ['height', '219.2px'],
    ]) {
      assert.equal(o.win.style[prop], css, `${prop} 应落在物理像素网格上`);
    }
  } finally {
    if (prevDpr === undefined) delete globalThis.window.devicePixelRatio;
    else globalThis.window.devicePixelRatio = prevDpr;
  }
  assert.match(src, /\.pcl-win\.pcl-moving\{[^}]*backdrop-filter:none;[^}]*\}/);
  assert.ok(src.includes('classList.add(MOVING_CLASS)'), '拖动/缩放移动期间关闭毛玻璃');
  assert.ok(src.includes('classList.remove(MOVING_CLASS)'), '拖动/缩放结束后恢复毛玻璃');
  assert.ok(src.includes("addEventListener('lostpointercapture', end)"), '丢失捕获时清理交互态');
});

test('装配契约：四个浮层快捷键处理器未启用时不消费事件，panelOpen/panelClose 跟随开关', () => {
  const chat = readFileSync(
    new URL('../../../extension/src/feats/system/chat/index.js', import.meta.url),
    'utf8',
  );
  const map = readFileSync(
    new URL('../../../extension/src/feats/system/map/global-map.js', import.meta.url),
    'utf8',
  );
  const jump = readFileSync(
    new URL('../../../extension/src/feats/system/map/quick-jump.js', import.meta.url),
    'utf8',
  );
  const wire = readFileSync(
    new URL('../../../extension/src/core/ui/wire.js', import.meta.url),
    'utf8',
  );
  const index = readFileSync(
    new URL('../../../extension/src/core/ui/index.js', import.meta.url),
    'utf8',
  );

  for (const [src, fid, key, hotkey] of [
    [chat, 'chatWindow', 'k', 'Ctrl+K'],
    [map, 'globalMap', 'm', 'Ctrl+M'],
    [jump, 'quickJump', 'g', 'Ctrl+G'],
  ]) {
    assert.match(
      src,
      new RegExp(`import \\{ configs \\} from '\\.\\./\\.\\./\\.\\./core/registry\\.js';`),
    );
    const body = fnBody(src, 'onKeydown');
    const gate = body.indexOf(`configs.${fid} && configs.${fid}.enabled`);
    const prevent = body.indexOf('e.preventDefault()');
    assert.ok(gate >= 0, `${fid} Ctrl+${key.toUpperCase()} 应有启用闸`);
    assert.ok(prevent > gate, `${fid} 启用闸必须在 preventDefault 之前`);
    assert.ok(!body.includes('stopPropagation'), `${fid} 未启用不得拦截事件传播`);
    assert.ok(src.includes(`panelHotkey: '${hotkey}'`), `${fid} 应声明 ${hotkey}`);
    assert.ok(src.includes(`configs.${fid} && configs.${fid}.enabled`), `${fid} 应校验启用态`);
    assert.match(src, /panelClose:\s*function\s*\(\)\s*\{/);
    assert.match(src, /overlay\.hide\(\)/);
  }

  assert.ok(wire.includes('if (!btn || btn.disabled) return;'));
  const secOpenCount =
    wire.split('syncCustomControls(panel); // 子项级联停用时同步「唤出」置灰并关闭已打开浮层')
      .length - 1;
  assert.equal(secOpenCount, 1, '组级联停用应同步唤出按钮并关闭浮层');
  assert.ok(
    wire.includes(
      'syncCustomControls(panel); // 同步「唤出」置灰态，功能停用时关闭已打开浮层并刷新卡内控件',
    ),
  );
  assert.ok(
    index.includes('runLog.toggle()'),
    'dashcam panelOpen 应直接切换行为日志浮窗，不依赖 dashcam 开关',
  );
  assert.ok(!index.includes('runLogOverlayAvailable(configs.dashcam)'));
  assert.ok(!index.includes('panelClose'), 'dashcam 不再随停用关闭行为日志浮窗');
  assert.ok(!index.includes('runLog.hide()'));
});
