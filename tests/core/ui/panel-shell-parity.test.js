// 双壳回归：PC 主干单窗口与手机旧版共享叶子卡片组装、内联更新/备份卡、退出弹窗壳与运行日志卡 DOM hook，
// 布局按壳有意区分（PC 组卡单列行 + 顶部战斗模式条 + 系统 pane 内联更新/备份/登出；
// 旧版网格 + 系统操作栏 + 系统 pane 内联更新/备份卡；运行日志均收回系统设置内卡片）。
// 另锁住 wire/index/run-log-overlay 里旧版原生 confirm 分支、旧独立对话框与旧日志列表不再回归。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
  innerWidth: 1280,
  innerHeight: 900,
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

const { buildPanelHTML } = await import('../../../extension/src/core/ui/panel.js');
const { configs, features } = await import('../../../extension/src/core/registry.js');
for (const f of features()) configs[f.id] = Object.assign({}, f.defaults, { enabled: false });

const DESKTOP = buildPanelHTML(false);
const LEGACY = buildPanelHTML(true);

/** 截取顶层 <div class="pc-sec…"> 卡片（按 div 开闭配平，避免嵌套字段 div 被截断） */
function extractCards(html) {
  const cards = [];
  const finder = /<div class="pc-sec(?=[" ])/g;
  let pos = 0;
  for (;;) {
    finder.lastIndex = pos;
    const hit = finder.exec(html);
    if (!hit) break;
    let i = hit.index;
    let depth = 0;
    let end = -1;
    while (i < html.length) {
      const open = html.indexOf('<div', i);
      const close = html.indexOf('</div>', i);
      if (close < 0) break;
      if (open >= 0 && open < close) {
        depth++;
        i = open + 4;
      } else {
        depth--;
        i = close + 6;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    assert.ok(end > 0, '卡片 div 未配平');
    cards.push(html.slice(hit.index, end));
    pos = end;
  }
  return cards;
}

/** 归一化展开态差异：保留卡片内容与节点身份，只抹平 open/hidden 初始态 */
function normalizeCard(card) {
  return card
    .replace(/^<div class="pc-sec open"/, '<div class="pc-sec"')
    .replace(
      /class="pc-sec-toggle" aria-expanded="(?:true|false)"/,
      'class="pc-sec-toggle" aria-expanded="X"',
    )
    .replace(/<div class="pc-sec-body" hidden>/, '<div class="pc-sec-body">');
}

function cardKey(card) {
  const gid = card.match(/data-gid="([^"]+)"/);
  if (gid) return `group:${gid[1]}`;
  const fid = card.match(/data-fid="([^"]+)"/);
  if (fid) return `feat:${fid[1]}`;
  if (card.includes('pc-modecard')) return 'combat:combatMode';
  if (card.includes('data-upd="1"')) return 'system:update';
  if (card.includes('data-cfg="1"')) return 'system:backup';
  if (card.includes('data-hk="1"')) return 'hotkeys:1';
  throw new Error(`未知卡片: ${card.slice(0, 80)}`);
}

function byKey(cards) {
  const out = new Map();
  for (const c of cards) {
    const k = cardKey(c);
    assert.ok(!out.has(k), `重复卡片 ${k}`);
    out.set(k, c);
  }
  return out;
}

function extractByRe(html, re) {
  const m = html.match(re);
  assert.ok(m, `缺少片段 ${re}`);
  return m[0];
}

/** 截取某个类别 pane 的 HTML（从 id="pc-pane-<id>" 到下一个 pane 或弹窗壳前） */
function paneOf(html, id) {
  const start = html.indexOf(`id="pc-pane-${id}"`);
  assert.ok(start > 0, `应有 ${id} pane`);
  const rest = html.slice(start + 1);
  const next = rest.search(/<div class="pc-pane"|<dialog/);
  return html.slice(start, next >= 0 ? start + 1 + next : undefined);
}

test('双壳叶子卡片：功能/组节点集合一致（含系统内运行日志与更新/备份卡），组卡按壳分单列行与网格，默认展开态一致', () => {
  const desktop = extractCards(DESKTOP);
  const legacy = extractCards(LEGACY);
  const dm = byKey(desktop);
  const lm = byKey(legacy);
  assert.ok(dm.has('feat:dashcam'), 'PC 系统设置含运行日志卡');
  assert.ok(lm.has('feat:dashcam'), '旧版系统设置含运行日志卡');
  assert.ok(!dm.has('feat:runLog') && !lm.has('feat:runLog'), '旧运行日志列表卡已移除');
  const desktopNodes = [...dm.keys()];
  const legacyNodes = [...lm.keys()].filter((k) => k !== 'combat:combatMode');
  assert.deepEqual(legacyNodes.sort(), desktopNodes.sort());
  assert.ok(lm.has('combat:combatMode'), '旧版战斗设置应含战斗模式首项卡片');
  assert.ok(!dm.has('combat:combatMode'), 'PC 战斗模式已提到顶部 .pc-mode 条，不再占战斗设置卡片');
  assert.match(
    DESKTOP,
    /class="pc-mode"><span>战斗模式<\/span><input type="checkbox" id="pc-combat">/,
  );
  assert.equal(DESKTOP.split('id="pc-combat"').length - 1, 1);
  assert.equal(LEGACY.split('id="pc-combat"').length - 1, 1);
  assert.ok(dm.size > 40, '应覆盖全部功能卡片与系统卡片');
  for (const [key, dCard] of dm) {
    if (!lm.has(key) || key.startsWith('group:')) continue;
    assert.equal(
      normalizeCard(lm.get(key)),
      normalizeCard(dCard),
      `${key} 在双壳产出的卡片 DOM 不一致`,
    );
  }
  const childIds = (card) =>
    [...card.matchAll(/class="pc-en" data-id="([^"]+)"/g)].map((m) => m[1]);
  for (const [key, dCard] of dm) {
    if (!key.startsWith('group:')) continue;
    assert.deepEqual(childIds(lm.get(key)), childIds(dCard), `${key} 子项集合/顺序不一致`);
  }
  assert.match(
    DESKTOP,
    /data-gid="playerBasics">[\s\S]*?<div class="pc-sec-body" hidden>[\s\S]*?<label class="pc-row">/,
  );
  assert.match(
    LEGACY,
    /data-gid="playerBasics">[\s\S]*?<div class="pc-sec-body" hidden>[\s\S]*?<label class="pc-cell">/,
  );
  assert.ok(!DESKTOP.includes('class="pc-grid"'), 'PC 组卡走单列行，不再使用旧版网格');
  assert.ok(LEGACY.includes('class="pc-grid"'), '旧版组卡保持网格布局');
  const hiddenCount = (html) => (html.match(/class="pc-sec-body" hidden>/g) || []).length;
  assert.ok(hiddenCount(DESKTOP) > 0, 'PC 功能/组卡与运行日志卡默认折叠');
  assert.equal(hiddenCount(LEGACY), hiddenCount(DESKTOP));
  assert.equal((DESKTOP.match(/class="pc-sec open(?: |")/g) || []).length, 1);
  assert.match(DESKTOP, /class="pc-sec open" data-hk="1"[\s\S]*?<div class="pc-sec-body">/);
  assert.ok(!DESKTOP.includes('data-fid="runLog"'));
  assert.match(DESKTOP, /class="pc-sec ms-dashcard" data-fid="dashcam"/);
});

test('双壳系统动作与弹窗外壳：旧版三格动作，两壳系统 pane 内联更新/备份卡，弹窗仅保留退出确认', () => {
  const buttons = (html) =>
    [...html.matchAll(/<button type="button" class="pc-sysact[^"]*"[^>]*>[\s\S]*?<\/button>/g)].map(
      (m) => m[0],
    );
  assert.equal(buttons(DESKTOP).length, 0, 'PC 不再渲染旧版系统动作栏');
  const lButtons = buttons(LEGACY);
  assert.equal(lButtons.length, 3);
  for (const action of ['update', 'backup', 'logout']) {
    assert.ok(
      lButtons.some((b) => b.includes(`data-sysact="${action}"`)),
      action,
    );
  }
  const lUpdate = lButtons.find((b) => b.includes('data-sysact="update"'));
  const lBackup = lButtons.find((b) => b.includes('data-sysact="backup"'));
  const lLogout = lButtons.find((b) => b.includes('data-sysact="logout"'));
  assert.ok(!lUpdate.includes('aria-haspopup'), '更新动作只定位内联卡，不再弹窗');
  assert.ok(!lBackup.includes('aria-haspopup'), '备份动作只定位内联卡，不再弹窗');
  assert.ok(lLogout.includes('aria-haspopup="dialog"'), '退出仍保留确认弹窗');
  const dialogRe = /<dialog class="pc-dlg" id="pc-sysdlg"[^>]*><\/dialog>/;
  assert.equal(extractByRe(LEGACY, dialogRe), extractByRe(DESKTOP, dialogRe));
  assert.match(
    DESKTOP,
    /<button class="pc-btn pc-btn-danger" id="pc-logout" type="button" data-sysact="logout" aria-haspopup="dialog">登出 \/ 换号<\/button>/,
  );
  for (const [name, html] of [
    ['PC', DESKTOP],
    ['旧版', LEGACY],
  ]) {
    assert.ok(html.includes('data-upd="1"'), `${name} 应内联软件更新卡`);
    assert.ok(html.includes('data-upd-body="1"'), `${name} 更新卡应保留状态体`);
    assert.ok(html.includes('data-cfg="1"'), `${name} 应内联设置备份卡`);
    assert.ok(html.includes('data-cfg-confirm="1"'), `${name} 备份卡应保留行内确认区`);
    assert.equal(html.split('id="pc-sysdlg"').length - 1, 1, `${name} 仅一个系统弹窗壳`);
  }
  assert.ok(!LEGACY.includes('id="pc-logout"'));
  assert.ok(LEGACY.includes('id="pc-side-logout"'));
});

test('运行日志区：双壳仅系统设置内运行日志卡（系统日志设置 + 行为日志清空），旧列表/旧顶层类别已移除', () => {
  for (const html of [DESKTOP, LEGACY]) {
    assert.ok(!html.includes('class="pc-logbox"'));
    assert.ok(!html.includes('ms-logbody'));
    assert.ok(!html.includes('id="pc-loglist"'));
    assert.ok(!html.includes('id="pc-log-sum"'));
    assert.ok(!html.includes('id="pc-logauto"'), '旧工具栏自动导出控件已移除');
    assert.ok(!html.includes('id="pc-dash-auto"'), '自动导出开关已移除');
    assert.ok(!html.includes('data-fid="runLog"'));
    assert.ok(!html.includes('id="pc-pane-runLog"') && !html.includes('id="pc-tab-runLog"'));
    for (const id of ['pc-dash-lvl', 'pc-dash-realtime', 'pc-dash-port', 'pc-beh-clear']) {
      assert.equal(html.split(`id="${id}"`).length - 1, 1, `${id} 应唯一`);
    }
    for (const id of ['pc-log-dir', 'pc-logexport', 'pc-logclear']) {
      assert.ok(!html.includes(`id="${id}"`), `运行日志导出/清空/目录控件已移除：${id}`);
    }
  }
  for (const [name, html] of [
    ['PC', DESKTOP],
    ['旧版', LEGACY],
  ]) {
    const dash = extractCards(html).find((c) => c.includes('data-fid="dashcam"'));
    assert.ok(dash, `${name} 应有运行日志卡`);
    assert.match(dash, /class="pc-sec ms-dashcard" data-fid="dashcam"/);
    assert.match(
      dash,
      /aria-expanded="false"><span class="pc-chev">▶<\/span><span class="pc-sec-title">运行日志<\/span>/,
    );
    assert.match(
      dash,
      /<input type="checkbox" class="pc-en" id="pc-dash-realtime" data-id="dashcam" aria-label="启用 系统日志（实时上报）" title="开启后上送系统日志并录制报文到本机">/,
      `${name} 运行日志卡头有启用 checkbox`,
    );
    assert.match(dash, /<div class="pc-sec-body ms-dashbody" hidden>/);
    assert.match(
      dash,
      /id="pc-dash-lvl" aria-label="日志等级"><option value="debug" selected>调试<\/option><option value="info">信息<\/option><option value="warn">警告<\/option><option value="error">错误<\/option><\/select>/,
    );
    assert.ok(dash.includes('系统日志采集不低于所选等级，默认调试（含调度细节）'));
    assert.match(dash, /class="ms-dashfnlist" role="group" aria-label="系统日志设置"/);
    assert.ok(dash.includes('data-dash-sec="system"'));
    assert.ok(dash.includes('面向排查：仅输出到浏览器 Console 与 dashcam，不提供面板内诊断视图。'));
    assert.ok(dash.includes('上送系统日志并录制报文到本机 127.0.0.1（由卡片右上角开关控制）'));
    assert.ok(dash.includes('data-dash-sec="behavior"'));
    assert.ok(
      dash.includes(
        '独立记录业务动作，供人工核对；不受系统日志等级与实时上报开关影响，自动保存在本机并轮转回收，可在浮窗（Ctrl+L）查看。',
      ),
    );
    assert.match(
      dash,
      /<button type="button" class="pc-btn pc-btn-danger ms-behclear" id="pc-beh-clear" data-beh-act="ask">清空行为日志<\/button>/,
    );
    assert.match(dash, /<div class="ms-behconfirm" data-beh-confirm="1" hidden>/);
    assert.match(dash, /<button type="button" class="pc-btn" data-beh-act="cancel">取消<\/button>/);
    assert.match(
      dash,
      /<button type="button" class="pc-btn pc-btn-danger" data-beh-act="clear">确认清空<\/button>/,
    );
    assert.ok(dash.includes('data-fn="level"'));
    assert.ok(dash.includes('data-fn="realtime"'));
    for (const oldFn of [
      'data-fn="dir"',
      'data-fn="auto"',
      'data-fn="export"',
      'data-fn="clear"',
    ]) {
      assert.ok(!dash.includes(oldFn), `运行日志旧功能行已移除：${oldFn}`);
    }
    for (const id of ['pc-dash-realtime', 'pc-dash-port']) {
      assert.ok(dash.includes(`id="${id}"`), `${name} 运行日志卡缺 ${id}`);
    }
    for (const old of [
      'pc-log-dir',
      'pc-logexport',
      'pc-logclear',
      'ms-dashfn-dir',
      'ms-dirrow',
      'ms-dirinput',
    ]) {
      assert.ok(!dash.includes(old), `${name} 运行日志卡残留旧控件：${old}`);
    }
    assert.ok(
      dash.includes(
        '当前宿主无本机 dashcam 服务：系统日志实时上报不可用；行为日志仍保存在本机并可在浮窗查看。',
      ),
    );
  }
  const lSys = paneOf(LEGACY, 'system');
  assert.ok(lSys.includes('系统操作'));
  for (const needle of ['data-fid="dashcam"', 'id="pc-dash-lvl"', 'data-upd="1"', 'data-cfg="1"']) {
    assert.ok(lSys.includes(needle), `旧版系统 pane 应含 ${needle}`);
  }
  assert.ok(
    lSys.indexOf('data-fid="dashcam"') < lSys.indexOf('data-upd="1"'),
    '运行日志卡在系统操作区之前',
  );
  assert.ok(!lSys.includes('pc-logbox'));
  assert.ok(!lSys.includes('id="pc-loglist"'));
  const dSys = paneOf(DESKTOP, 'system');
  for (const needle of [
    'data-fid="dashcam"',
    'id="pc-dash-lvl"',
    'data-hk="1"',
    'data-upd="1"',
    'data-cfg="1"',
    'id="pc-logout"',
  ]) {
    assert.ok(dSys.includes(needle), `PC 系统 pane 应含 ${needle}`);
  }
  assert.ok(!dSys.includes('ms-logcard'));
  assert.ok(!dSys.includes('id="pc-loglist"'));
  const dDash = dSys.indexOf('data-fid="dashcam"');
  const dHk = dSys.indexOf('data-hk="1"');
  const dUpd = dSys.indexOf('data-upd="1"');
  const dCfg = dSys.indexOf('data-cfg="1"');
  const dLogout = dSys.indexOf('id="pc-logout"');
  assert.ok(
    dDash > 0 && dDash < dHk && dHk < dUpd && dUpd < dCfg && dCfg < dLogout,
    'PC 系统 pane 顺序：运行日志/快捷键一览/更新/备份/登出',
  );
  assert.equal(DESKTOP.split('id="pc-sysdlg"').length - 1, 1);
  assert.equal(LEGACY.split('id="pc-sysdlg"').length - 1, 1);
});

test('行为层：旧版原生 confirm 与独立更新/备份对话框已移除，内联确认与日志浮窗接管', () => {
  const wire = readFileSync(
    new URL('../../../extension/src/core/ui/wire.js', import.meta.url),
    'utf8',
  );
  const index = readFileSync(
    new URL('../../../extension/src/core/ui/index.js', import.meta.url),
    'utf8',
  );
  const panel = readFileSync(
    new URL('../../../extension/src/core/ui/panel.js', import.meta.url),
    'utf8',
  );
  const overlay = readFileSync(
    new URL('../../../extension/src/core/ui/run-log-overlay.js', import.meta.url),
    'utf8',
  );
  assert.ok(!wire.includes('window.confirm'), '系统弹窗交互不应再调用原生 confirm');
  assert.ok(!wire.includes('pc-logout'), '旧版登出按钮分支应删除');
  assert.ok(!wire.includes('renderUpdateDialog') && !wire.includes('renderBackupDialog'));
  assert.ok(!wire.includes('data-dlgact="import-ok"'));
  assert.ok(!wire.includes('data-dlgact="reload-ok"'));
  assert.match(wire, /#pc-sysdlg/);
  assert.match(wire, /data-sysact/);
  assert.match(wire, /renderImportConfirm/);
  assert.match(wire, /data-upd-act/);
  assert.match(wire, /data-cfg-act/);
  assert.match(wire, /data-beh-act/);
  assert.match(wire, /clearBehaviorLog/);
  assert.ok(
    !panel.includes('renderUpdateDialog') && !panel.includes('renderBackupDialog'),
    '独立更新/备份对话框渲染函数应删除',
  );
  assert.ok(!index.includes('legacyUI ? null'), '旧版不应再跳过日志区监听');
  assert.ok(!index.includes("panel.querySelector('#pc-loglist')"), '旧日志列表绑定应已移除');
  assert.match(index, /mountRunLogOverlay\(\)/);
  assert.match(index, /findFeature\('dashcam'\)/);
  assert.match(overlay, /subscribeBehaviorLog/);
  assert.match(overlay, /getBehaviorLogEntries/);
  assert.ok(!overlay.includes('addLogListener'), '行为日志浮窗不订阅系统日志');
  assert.ok(!overlay.includes('configs.dashcam'), '行为日志浮窗不依赖系统日志开关');
  for (const removed of [
    'autoExportIfFull',
    'exportLogs',
    'clearLogArea',
    'logExportChannel',
    'saveLogToDashcam',
    'saveLogToDownloads',
    'nativeBridge',
    'saveLogFile',
  ]) {
    assert.ok(!overlay.includes(removed), `日志浮窗导出/清空链路已移除：${removed}`);
  }
});

test('系统日志导出/清空/目录链路已移除：面板、浮窗、桥接、服务端与 Android 均无残留', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../../../extension/manifest.json', import.meta.url), 'utf8'),
  );
  assert.ok(!(manifest.permissions || []).includes('downloads'), 'manifest 移除 downloads 权限');
  const panelSrc = readFileSync(
    new URL('../../../extension/src/core/ui/panel.js', import.meta.url),
    'utf8',
  );
  for (const removed of [
    'pc-log-dir',
    'pc-logexport',
    'pc-logclear',
    'downloadDirAvailable',
    'LOG_EXPORT_DIR_DEFAULT',
    'LOG_DIR_TITLE',
  ]) {
    assert.ok(!panelSrc.includes(removed), `面板残留日志导出/清空代码：${removed}`);
  }
  const bridge = readFileSync(new URL('../../../extension/src/bridge.js', import.meta.url), 'utf8');
  for (const removed of ['dashcam-log-export', 'log-file-download']) {
    assert.ok(!bridge.includes(removed), `bridge 残留导出转发：${removed}`);
  }
  const bg = readFileSync(new URL('../../../extension/src/background.js', import.meta.url), 'utf8');
  for (const removed of [
    'dashcam-log-export',
    'log-file-download',
    'chrome.downloads',
    'saveLogExport',
    'saveLogDownload',
    'logExportDownloadPath',
  ]) {
    assert.ok(!bg.includes(removed), `background 残留导出实现：${removed}`);
  }
  assert.match(bg, /redactJsonText\(/, 'background 仍对写入 dashcam 的报文/日志兜底脱敏');
  const server = readFileSync(new URL('../../../dashcam/server.js', import.meta.url), 'utf8');
  for (const removed of ['/export-log', 'writeExportLog', 'x-name']) {
    assert.ok(!server.includes(removed), `dashcam 服务端残留导出路由：${removed}`);
  }
  assert.match(server, /url === '\/log'/, 'dashcam 保留 /log 日志上送');
  assert.match(server, /redactJsonText\(/, 'dashcam 落盘前仍脱敏');
  const kt = readFileSync(
    new URL(
      '../../../mobile/android/app/src/main/java/com/pocketcc/mobile/PccBridge.kt',
      import.meta.url,
    ),
    'utf8',
  );
  assert.ok(!kt.includes('saveLogFile'), 'Android 桥移除 saveLogFile');
  assert.ok(!kt.includes('MAX_LOG_EXPORT_BYTES'), 'Android 桥移除日志导出上限常量');
  assert.match(kt, /fun saveTextFile\(name: String, text: String\): Boolean/, '设置备份导出保留');
});
