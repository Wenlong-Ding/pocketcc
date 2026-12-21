// Orion 形态移动扩展宿主集成回归：模拟 iPhone UA 下系统日志设置只读降级、行为日志仍可用，
// registry 不启动 dashcam 采集，以及远程体入口/Android 壳/共享触控层/行为日志浮窗的静态装配契约（不新增扩展 content script）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
  innerWidth: 390,
  innerHeight: 844,
  matchMedia: () => ({ matches: false }),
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

/** 截取某个类别 pane 的 HTML（从 id="pc-pane-<id>" 到下一个 pane 或弹窗壳前） */
function paneOf(html, id) {
  const start = html.indexOf(`id="pc-pane-${id}"`);
  assert.ok(start > 0, `应有 ${id} pane`);
  const rest = html.slice(start + 1);
  const next = rest.search(/<div class="pc-pane"|<dialog/);
  return html.slice(start, next >= 0 ? start + 1 + next : undefined);
}

test('Orion 形态移动扩展宿主：系统日志设置只读降级、行为日志清空与浮窗入口保留，旧日志四功能移除', async () => {
  setNavigator(IPHONE_UA, 5);
  try {
    const { configs, features, findFeature } =
      await import('../../../extension/src/core/registry.js');
    for (const f of features()) {
      configs[f.id] = Object.assign({}, f.defaults, { enabled: false });
    }
    // 真实装配由 index.js 在 buildPanelHTML 前挂 panelOpen；这里按同一契约挂桩验证「唤出」按钮。
    findFeature('dashcam').panelOpen = () => {};
    const { buildPanelHTML, findMenuNode } =
      await import('../../../extension/src/core/ui/panel.js?orion-host-test');
    assert.equal(findMenuNode('netRecord'), null);
    assert.equal(findMenuNode('logRecord'), null);
    assert.equal(findMenuNode('netLog'), null);
    assert.equal(findMenuNode('eventLog'), null);
    assert.equal(findMenuNode('runLog'), null, '顶层 runLog 类别已收回系统设置');
    const dash = findMenuNode('dashcam');
    assert.ok(dash);
    assert.equal(dash.label, '运行日志');
    const html = buildPanelHTML();
    {
      for (const old of ['netRecord', 'logRecord', 'netLog', 'eventLog']) {
        assert.ok(!html.includes(`data-fid="${old}"`), `不应渲染 ${old} 卡片`);
      }
      assert.ok(!html.includes('data-log="1"'), '旧系统设置内联日志卡已移除');
      assert.ok(!html.includes('id="pc-logauto"'), '旧工具栏自动导出控件已移除');
      assert.ok(!html.includes('报文录制'));
      assert.ok(!html.includes('日志上送'));
      assert.ok(!html.includes('data-fid="runLog"'), '旧运行日志列表卡已移除');
      assert.ok(!html.includes('pc-pane-runLog') && !html.includes('pc-tab-runLog'));
      assert.ok(!html.includes('id="pc-loglist"'));
      assert.ok(!html.includes('id="pc-log-sum"'));
      assert.ok(html.includes('data-fid="dashcam"'));
      assert.ok(html.includes('快捷键一览'));
      assert.match(
        html,
        /<span class="pc-sec-ops"><button type="button" class="pc-sec-open" data-fid="dashcam" title="唤出行为日志浮窗并收起面板（Ctrl\+L）">唤出<\/button><kbd class="pc-sec-key">Ctrl\+L<\/kbd><\/span>/,
      );
      for (const id of ['pc-dash-lvl', 'pc-dash-realtime', 'pc-dash-port', 'pc-beh-clear']) {
        assert.ok(html.includes(`id="${id}"`), `面板缺 ${id}`);
      }
      assert.ok(html.includes('data-dash-sec="system"'));
      assert.ok(html.includes('data-dash-sec="behavior"'));
      assert.match(
        html,
        /<button type="button" class="pc-btn pc-btn-danger ms-behclear" id="pc-beh-clear" data-beh-act="ask">清空行为日志<\/button>/,
      );
      assert.match(html, /<div class="ms-behconfirm" data-beh-confirm="1" hidden>/);
      assert.ok(html.includes('行为日志仍保存在本机并可在浮窗查看。'));
      for (const old of ['pc-log-dir', 'pc-logexport', 'pc-logclear']) {
        assert.ok(!html.includes(`id="${old}"`), `运行日志导出/清空/目录控件已移除：${old}`);
      }
      for (const oldFn of [
        'data-fn="dir"',
        'data-fn="export"',
        'data-fn="clear"',
        'data-fn="auto"',
      ]) {
        assert.ok(!html.includes(oldFn), `运行日志旧功能行已移除：${oldFn}`);
      }
      assert.ok(!html.includes('id="pc-dash-auto"'), '自动导出开关已移除');
      assert.match(
        html,
        /<select class="pc-dashlvl" id="pc-dash-lvl" aria-label="日志等级"><option value="debug" selected>调试<\/option><option value="info">信息<\/option><option value="warn">警告<\/option><option value="error">错误<\/option><\/select>/,
      );
      assert.ok(
        html.includes(
          '当前宿主无本机 dashcam 服务：系统日志实时上报不可用；行为日志仍保存在本机并可在浮窗查看。',
        ),
      );
      // iOS 宿主：卡头实时上报开关/端口禁用，行置 is-disabled；行为日志浮窗与清空保持可用
      assert.match(
        html,
        /<input type="checkbox" class="pc-en" id="pc-dash-realtime" data-id="dashcam" aria-label="启用 系统日志（实时上报）" title="当前宿主无本机 dashcam，系统日志实时上报不可用" disabled>/,
      );
      assert.match(html, /id="pc-dash-port"[^>]* disabled>/);
      assert.match(html, /class="ms-dashfn ms-dashfn-realtime is-disabled" data-fn="realtime"/);
      assert.match(html, /id="pc-beh-clear"[^>]*>清空行为日志<\/button>/);
      assert.ok(!/id="pc-beh-clear"[^>]*\sdisabled\b/.test(html), '行为日志清空不随 iOS 降级禁用');
      assert.ok(!html.includes('pc-dash-sum'), '运行日志卡头不再渲染状态摘要');
      assert.deepEqual(
        [...html.matchAll(/<button class="pc-tab[^"]*" id="pc-tab-([^"]+)"/g)].map((m) => m[1]),
        ['player', 'alliance', 'activity', 'cq26', 'battle', 'system'],
      );
    }
    // 统一系统 pane：菜单顺序含运行日志卡，尾部内联更新/备份卡
    const sys = paneOf(html, 'system');
    assert.ok(!sys.includes('系统操作'), '不再渲染系统操作编号分段');
    assert.ok(!sys.includes('pc-secthead'));
    for (const needle of [
      '运行日志',
      'data-fid="dashcam"',
      'id="pc-dash-lvl"',
      'data-upd="1"',
      'data-cfg="1"',
    ]) {
      assert.ok(sys.includes(needle), `系统 pane 应含 ${needle}`);
    }
    assert.ok(!html.includes('pc-sysactions'), '系统动作栏已移除');
    assert.ok(!sys.includes('pc-side-update'));
    assert.ok(!sys.includes('pc-side-backup'));
    assert.ok(!sys.includes('pc-side-logout'));
    assert.ok(!sys.includes('pc-logbox'));
    assert.ok(!sys.includes('id="pc-loglist"'));
    assert.ok(!sys.includes('id="pc-logout"'), '旧 PC 独立登出按钮已移除');
    assert.ok(!sys.includes('ms-logcard'));
    assert.ok(
      sys.indexOf('data-fid="dashcam"') < sys.indexOf('data-upd="1"') &&
        sys.indexOf('data-upd="1"') < sys.indexOf('data-cfg="1"'),
      '运行日志卡在内联更新卡之前，更新卡在备份卡之前',
    );
    assert.ok(!html.includes('pc-legacy'), '统一骨架不再有双壳标记');
    assert.ok(!html.includes('pc-sidefoot'));
    assert.ok(!html.includes('id="pc-pane-runLog"'));
  } finally {
    restoreNavigator();
  }
});

test('registry 启动保护：移动扩展宿主不启动 dashcam 采集，桌面扩展与 Android 保持启动', async () => {
  const { configs, findFeature, applyFeature } =
    await import('../../../extension/src/core/registry.js?orion-guard-test');
  const { netCollectApi } = await import('../../../extension/src/core/net-collect.js');
  const { logCollectApi } = await import('../../../extension/src/core/log-collect.js');
  assert.ok(netCollectApi && logCollectApi, '录制/上送 API 应已加载');
  const orig = {
    netStart: netCollectApi.start,
    netStop: netCollectApi.stop,
    logStart: logCollectApi.start,
    logStop: logCollectApi.stop,
  };
  const calls = { netStart: 0, netStop: 0, logStart: 0, logStop: 0 };
  netCollectApi.start = () => {
    calls.netStart++;
  };
  netCollectApi.stop = () => {
    calls.netStop++;
    return true;
  };
  logCollectApi.start = () => {
    calls.logStart++;
  };
  logCollectApi.stop = () => {
    calls.logStop++;
    return true;
  };
  const reset = () => {
    for (const k of Object.keys(calls)) calls[k] = 0;
  };
  try {
    configs.dashcam = { enabled: true, port: 7391, flushSec: 5, minLvl: 'debug' };
    const dashcam = findFeature('dashcam');
    assert.ok(dashcam);

    setNavigator(IPHONE_UA, 5);
    applyFeature(dashcam);
    assert.equal(calls.netStart, 0, 'Orion 不应启动报文录制');
    assert.equal(calls.logStart, 0, 'Orion 不应启动日志上送');
    assert.equal(calls.netStop, 1, '残留 enabled 配置应显式 stop');
    assert.equal(calls.logStop, 1, '残留 enabled 配置应显式 stop');

    reset();
    setNavigator(DESKTOP_UA, 0);
    applyFeature(dashcam);
    assert.equal(calls.netStart, 1, '桌面扩展保持报文录制启动');
    assert.equal(calls.logStart, 1, '桌面扩展保持日志上送启动');
    assert.equal(calls.netStop, 0);
    assert.equal(calls.logStop, 0);

    reset();
    globalThis.window.__pccNative = {};
    try {
      setNavigator(IPHONE_UA, 5);
      applyFeature(dashcam);
      assert.equal(calls.netStart, 1, 'Android 宿主保留报文录制');
      assert.equal(calls.logStart, 1, 'Android 宿主保留日志上送');
      assert.equal(calls.netStop, 0);
      assert.equal(calls.logStop, 0);
    } finally {
      delete globalThis.window.__pccNative;
    }
  } finally {
    netCollectApi.start = orig.netStart;
    netCollectApi.stop = orig.netStop;
    logCollectApi.start = orig.logStart;
    logCollectApi.stop = orig.logStop;
    restoreNavigator();
  }
});

test('装配契约：远程体安装共享触控层、行为日志浮窗独立查看、Android 复用共享源', () => {
  const index = readFileSync(
    new URL('../../../extension/src/core/ui/index.js', import.meta.url),
    'utf8',
  );
  const overlay = readFileSync(
    new URL('../../../extension/src/core/ui/run-log-overlay.js', import.meta.url),
    'utf8',
  );
  const panel = readFileSync(
    new URL('../../../extension/src/core/ui/panel.js', import.meta.url),
    'utf8',
  );
  const wire = readFileSync(
    new URL('../../../extension/src/core/ui/wire.js', import.meta.url),
    'utf8',
  );
  const mobileUi = readFileSync(
    new URL('../../../mobile/js/mobile-ui.js', import.meta.url),
    'utf8',
  );
  const bridgeMobile = readFileSync(
    new URL('../../../mobile/js/bridge-mobile.js', import.meta.url),
    'utf8',
  );
  const mainActivity = readFileSync(
    new URL(
      '../../../mobile/android/app/src/main/java/com/pocketcc/mobile/MainActivity.kt',
      import.meta.url,
    ),
    'utf8',
  );
  const touch = readFileSync(
    new URL('../../../extension/src/core/mobile-touch.js', import.meta.url),
    'utf8',
  );
  const selectMenu = readFileSync(
    new URL('../../../extension/src/core/select-menu.js', import.meta.url),
    'utf8',
  );
  const manifest = JSON.parse(
    readFileSync(new URL('../../../extension/manifest.json', import.meta.url), 'utf8'),
  );

  assert.ok(!index.includes('isLegacyUIHost'), 'PC 与移动端统一骨架，不再按宿主判据切壳');
  assert.match(index, /panel\.innerHTML = buildPanelHTML\(\);/);
  assert.ok(!index.includes('pc-legacy'), '不再按宿主切换旧版/PC 骨架类名');
  assert.ok(!index.includes('legacyUI'));
  assert.match(index, /if \(isMobileTouchExtHost\(\)\) installMobileTouchUI\(\);/);
  assert.match(index, /import \{ installSelectDropdown \} from '\.\.\/select-menu\.js';/);
  assert.match(index, /installSelectDropdown\(root\);/);
  assert.match(index, /mountRunLogOverlay\(\)/);
  assert.match(index, /findFeature\('dashcam'\)/);
  assert.match(index, /panelOpen\s*=\s*\(\)\s*=>/);
  assert.ok(!index.includes('logUI'), '旧面板日志闭包已移入浮窗控制器');
  assert.ok(!index.includes("panel.querySelector('#pc-loglist')"), '旧日志列表已移除');

  assert.match(overlay, /installHotkey\(\)/);
  assert.match(overlay, /KeyL/);
  assert.match(overlay, /subscribeBehaviorLog/);
  assert.match(overlay, /getBehaviorLogEntries/);
  assert.ok(!overlay.includes('runLogOverlayAvailable'), '行为日志浮窗不依赖系统日志可用性');
  assert.ok(!overlay.includes('configs.dashcam'), '行为日志浮窗不依赖系统日志开关');
  assert.match(panel, /id="pc-beh-clear"/);
  assert.match(panel, /data-beh-confirm="1"/);
  assert.match(wire, /data-beh-act/);
  assert.match(wire, /clearBehaviorLog/);
  for (const removed of [
    'autoExportIfFull',
    'exportLogs',
    'clearLogArea',
    'logExportChannel',
    'saveLogToDashcam',
    'saveLogToDownloads',
    'nativeBridge',
    'saveLogFile',
    'pc-log-dir',
  ]) {
    assert.ok(!overlay.includes(removed), `日志浮窗导出/清空/目录链路已移除：${removed}`);
  }
  assert.ok(
    !(manifest.permissions || []).includes('downloads'),
    'manifest 不再申请 downloads 权限',
  );

  assert.match(
    mobileUi,
    /import \{ installMobileTouchUI \} from '\.\.\/\.\.\/extension\/src\/core\/mobile-touch\.js';/,
  );
  assert.match(mobileUi, /installMobileTouchUI\(\{/);
  assert.match(mobileUi, /window\.__pccMobileBack = mobileBack/);
  assert.match(mobileUi, /openAppMenu/);
  assert.match(mobileUi, /notifyUiReady/);
  assert.match(mobileUi, /notifyLoginPage/);
  assert.ok(!mobileUi.includes('toggleMenu'), 'Android 壳不再自持一份自绘下拉实现');
  assert.ok(!mobileUi.includes('autoScale'), 'Android 壳不再自持一份缩放实现');

  // 同源子 iframe 回归：addDocumentStartJavaScript 按源匹配会把壳脚本注入同源子 iframe
  // （如传图 upload.html），子帧跑 mobile-ui.js 会 notifyUiReady(false) 污染宿主就绪态并
  // 重新放开「长按屏幕任意处」兜底菜单；壳脚本必须只在顶层帧执行，注入入口统一包裹。
  assert.match(mobileUi, /if \(window\.self !== window\.top\) return;/);
  assert.match(bridgeMobile, /if \(window\.self !== window\.top\) return;/);
  assert.match(mainActivity, /topFrameOnly\(script\)/);
  assert.match(mainActivity, /window\.self!==window\.top/);

  assert.match(touch, /export function installMobileTouchUI/);
  assert.match(touch, /installSelectDropdown\(root, \{ getScale: \(\) => uiScale \}\)/);
  assert.match(touch, /--pc-icon-size/);
  assert.match(selectMenu, /export function installSelectDropdown/);
  assert.match(selectMenu, /function interceptSelects/);
  assert.match(selectMenu, /touchstart/);
  assert.match(selectMenu, /function handleMenuKey/);
  assert.match(selectMenu, /--pc-pop-on-bg/);
  assert.match(selectMenu, /--pc-pop-hover-bg/);
  assert.match(selectMenu, /--pc-pop-shadow/);

  const injected = manifest.content_scripts.flatMap((c) => c.js || []);
  assert.ok(
    !injected.some((f) => /mobile-ui|mobile-touch/.test(f)),
    '不新增/不改扩展 content script，避免 Orion 对 MAIN world 支持差异',
  );
});
