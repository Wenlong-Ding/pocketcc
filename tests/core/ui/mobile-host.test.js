// 移动扩展宿主判据与纯函数决策：Orion 等移动浏览器扩展仍属 ext 宿主，但按触屏移动形态走
// legacy UI/触控层，且无本机 dashcam（运行日志收回系统设置内只读卡片：实时上报禁用，
// 日志浮窗仍可经卡片「唤出」或 Ctrl+L 打开只读查看）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isTouchMobileDevice,
  isMobileTouchExtHost,
  dashcamAvailable,
  isLegacyUIHost,
} from '../../../extension/src/core/host.js';
import { MENU, menuForHost } from '../../../extension/src/core/menu.js';
import {
  autoScale,
  iconPx,
  installMobileTouchUI,
} from '../../../extension/src/core/mobile-touch.js';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const noMatch = () => ({ matches: false });
const coarseOnly = (q) => ({ matches: q === '(pointer: coarse)' });
const coarseWithFine = (q) => ({
  matches: q === '(pointer: coarse)' || q === '(any-pointer: fine)',
});
const desktopMatch = (q) => ({
  matches: q === '(pointer: fine)' || q === '(any-pointer: fine)',
});
const narrowMatch = (q) => ({ matches: q === '(max-width: 560px)' });

test('isTouchMobileDevice：识别 iOS/Android/iPadOS 与无细指针触屏，不误判桌面', () => {
  assert.equal(isTouchMobileDevice(null, noMatch), false);
  assert.equal(isTouchMobileDevice({ userAgent: DESKTOP_UA, maxTouchPoints: 0 }, noMatch), false);
  assert.equal(isTouchMobileDevice({ userAgent: IPHONE_UA, maxTouchPoints: 5 }, noMatch), true);
  assert.equal(isTouchMobileDevice({ userAgent: ANDROID_UA, maxTouchPoints: 5 }, noMatch), true);
  assert.equal(
    isTouchMobileDevice({ userAgent: IPAD_DESKTOP_UA, maxTouchPoints: 5 }, noMatch),
    true,
    'iPadOS 桌面 UA 靠 maxTouchPoints 识别',
  );
  assert.equal(
    isTouchMobileDevice({ userAgent: IPAD_DESKTOP_UA, maxTouchPoints: 0 }, noMatch),
    false,
    'Mac 桌面无多点触控不误判',
  );
  assert.equal(
    isTouchMobileDevice({ userAgent: DESKTOP_UA, maxTouchPoints: 0 }, coarseOnly),
    true,
    '粗指针且无细指针设备兜底识别为触屏移动形态',
  );
  assert.equal(
    isTouchMobileDevice({ userAgent: DESKTOP_UA, maxTouchPoints: 10 }, coarseWithFine),
    false,
    '带触屏的桌面（仍有细指针）不当作移动终端',
  );
});

test('isMobileTouchExtHost / dashcamAvailable：仅移动触控扩展宿主无本机 dashcam', () => {
  const iphone = { userAgent: IPHONE_UA, maxTouchPoints: 5 };
  const desktop = { userAgent: DESKTOP_UA, maxTouchPoints: 0 };
  assert.equal(isMobileTouchExtHost(iphone, noMatch, 'ext'), true);
  assert.equal(
    isMobileTouchExtHost(iphone, noMatch, 'android'),
    false,
    '安卓 App 不是移动扩展宿主',
  );
  assert.equal(isMobileTouchExtHost(desktop, noMatch, 'ext'), false);
  assert.equal(dashcamAvailable(iphone, noMatch, 'ext'), false);
  assert.equal(dashcamAvailable(iphone, noMatch, 'android'), true, 'Android 保留 dashcam 链路');
  assert.equal(dashcamAvailable(desktop, noMatch, 'ext'), true, '桌面扩展保留 dashcam 链路');
});

test('isLegacyUIHost：安卓/移动触屏/粗指针/窄视口走 legacy，桌面保持新版', () => {
  const desktop = { userAgent: DESKTOP_UA, maxTouchPoints: 0 };
  const iphone = { userAgent: IPHONE_UA, maxTouchPoints: 5 };
  assert.equal(isLegacyUIHost(desktop, desktopMatch), false);
  assert.equal(isLegacyUIHost(desktop, noMatch), false);
  assert.equal(isLegacyUIHost(iphone, noMatch), true);
  assert.equal(isLegacyUIHost(desktop, coarseOnly), true);
  assert.equal(isLegacyUIHost(desktop, narrowMatch), true);
  assert.equal(isLegacyUIHost(desktop, coarseWithFine), true, '现有粗指针判据保持兼容');
  const prevWindow = globalThis.window;
  try {
    globalThis.window = { __pccNative: {} };
    assert.equal(isLegacyUIHost(desktop, desktopMatch), true, 'Android 宿主始终 legacy');
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('menuForHost：运行日志收回系统设置内，桌面与 Android/移动扩展宿主菜单一致', () => {
  const visible = menuForHost(MENU, { dashcam: true });
  const hidden = menuForHost(MENU, { dashcam: false });
  assert.deepEqual(visible, MENU);
  assert.deepEqual(hidden, MENU, 'DASHCAM_ONLY_MENU_IDS 为空：无本机 dashcam 宿主保留日志入口');
  assert.deepEqual(
    MENU.map((c) => c.id),
    ['player', 'alliance', 'activity', 'cq26', 'battle', 'system'],
    '六个类别收敛，无顶层 runLog',
  );
  const sys = MENU.find((c) => c.id === 'system');
  assert.deepEqual(
    sys.children.map((n) => n.id),
    [
      'chatWindow',
      'globalMap',
      'quickJump',
      'dashcam',
      'reconnect',
      'scheduledRefresh',
      'keepAlive',
      'hotkeyGuide',
    ],
  );
  const dash = sys.children.find((n) => n.id === 'dashcam');
  assert.equal(dash.label, '运行日志');
  assert.equal(dash.showFields, true);
  const leafIds = [];
  const walk = (nodes) =>
    nodes.forEach((n) => {
      if (n.kind === 'feature') leafIds.push(n.id);
      if (n.children) walk(n.children);
    });
  walk(MENU);
  for (const old of ['netLog', 'eventLog', 'netRecord', 'logRecord']) {
    assert.ok(!leafIds.includes(old), `${old} 已移除`);
  }
  assert.ok(leafIds.includes('dashcam'), '运行日志保留在系统设置内');
});

test('共享触控层纯函数：缩放档位与图标直径与 Android 原实现一致', () => {
  assert.equal(autoScale(390), 1);
  assert.equal(autoScale(899), 1);
  assert.equal(autoScale(1712), 0.78);
  assert.equal(autoScale(2560), 0.78);
  assert.ok(Math.abs(autoScale(900) - (900 / 1712) * 0.78) < 1e-12);
  assert.equal(iconPx({ innerWidth: 360, innerHeight: 740 }), 24);
  assert.equal(iconPx({ innerWidth: 844, innerHeight: 390 }), 27);
  assert.equal(iconPx({ innerWidth: 320, innerHeight: 568 }), 24);
  assert.equal(iconPx({ innerWidth: 1024, innerHeight: 768 }), 44);
  assert.equal(iconPx({ innerWidth: 1920, innerHeight: 1080 }), 44);
  assert.equal(typeof installMobileTouchUI, 'function');
});
