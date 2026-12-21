// 统一骨架回归：PC 与移动端共用同一套面板骨架、叶子卡片组装、内联更新/备份卡与运行日志卡 DOM hook
// （组卡统一为网格 + 计数，战斗模式卡在战斗设置首位；系统 pane 尾部依次为内联更新/备份卡，旧系统动作栏与退出弹窗壳已移除；运行日志收回系统设置内卡片）。
// 另锁住 wire/index/run-log-overlay 里旧版原生 confirm 分支、旧独立对话框、旧双壳分支与旧日志列表不再回归。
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

const HTML = buildPanelHTML();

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

test('统一叶子卡片：功能/组节点集合完整（含战斗模式卡与运行日志卡），组卡统一网格 + 计数组头，默认展开态一致', () => {
  const cards = extractCards(HTML);
  const m = byKey(cards);
  assert.ok(m.has('feat:dashcam'), '系统设置含运行日志卡');
  assert.ok(!m.has('feat:runLog'), '旧运行日志列表卡已移除');
  assert.ok(m.has('combat:combatMode'), '战斗设置应含战斗模式首项卡片');
  assert.equal(HTML.split('id="pc-combat"').length - 1, 1, '战斗模式开关唯一');
  const battle = paneOf(HTML, 'battle');
  assert.ok(
    battle.indexOf('pc-modecard') > 0 &&
      battle.indexOf('pc-modecard') <
        battle.indexOf('class="pc-sec', battle.indexOf('pc-modecard') + 1),
    '战斗模式卡位于战斗设置 pane 首位',
  );
  assert.ok(!HTML.includes('class="pc-mode"'), '不再有顶部战斗模式条');
  assert.ok(!HTML.includes('pc-legacy'), '不再有双壳标记');
  assert.ok(
    !HTML.includes('pc-secthead') && !HTML.includes('pc-sectnum'),
    '不再有 01/02/03 编号分段',
  );
  assert.equal(buildPanelHTML(true), HTML, 'buildPanelHTML 不再按参数产出第二套骨架');
  assert.ok(m.size > 40, '应覆盖全部功能卡片与系统卡片');
  const childIds = (card) =>
    [...card.matchAll(/class="pc-en" data-id="([^"]+)"/g)].map((x) => x[1]);
  for (const [key, card] of m) {
    if (!key.startsWith('group:')) continue;
    assert.match(card, /<div class="pc-grid">/, `${key} 组卡使用共享网格`);
    assert.match(card, /<label class="pc-cell">/, `${key} 子项使用 .pc-cell`);
    assert.match(card, /<span class="pc-clabel" title="/, `${key} 子项标签使用 .pc-clabel`);
    assert.match(
      card,
      new RegExp(
        `<span class="pc-gcount" data-gid="${key.slice(6)}" title="已启用 0/\\d+">0/\\d+</span>`,
      ),
      `${key} 组卡头带启用计数`,
    );
    assert.ok(childIds(card).length > 0, `${key} 应有可勾选子项`);
  }
  assert.match(
    HTML,
    /data-gid="playerBasics">[\s\S]*?<div class="pc-sec-body" hidden>[\s\S]*?<label class="pc-cell">/,
  );
  const hiddenCount = (HTML.match(/class="pc-sec-body" hidden>/g) || []).length;
  assert.ok(hiddenCount > 0, '功能/组卡与运行日志卡默认折叠');
  assert.equal((HTML.match(/class="pc-sec open(?: |")/g) || []).length, 1);
  assert.match(HTML, /class="pc-sec open" data-hk="1"[\s\S]*?<div class="pc-sec-body">/);
  assert.ok(!HTML.includes('data-fid="runLog"'));
  assert.match(HTML, /class="pc-sec ms-dashcard" data-fid="dashcam"/);
  const tabs = [...HTML.matchAll(/<span class="pc-tcount">(\d+)\/(\d+)<\/span>/g)];
  assert.equal(tabs.length, 6, '六个类别 TAB 均带启用计数');
  assert.ok(
    tabs.every((x) => x[1] === '0' && Number(x[2]) > 0),
    '默认全关时计数为 0/total',
  );
});

test('系统 pane 内联更新/备份卡：保留状态体与行内确认区，旧系统动作栏与退出弹窗壳已移除', () => {
  assert.ok(!HTML.includes('pc-sysactions'), '系统动作栏已移除');
  for (const id of ['pc-side-update', 'pc-side-backup', 'pc-side-logout']) {
    assert.ok(!HTML.includes(`id="${id}"`), `${id} 已移除`);
  }
  assert.ok(!HTML.includes('pc-sysdlg'), '退出确认弹窗壳已移除');
  assert.ok(!HTML.includes('id="pc-logout"'), '旧 PC 独立登出按钮已移除');
  assert.ok(HTML.includes('data-upd="1"'), '应内联软件更新卡');
  assert.ok(HTML.includes('data-upd-body="1"'), '更新卡应保留状态体');
  assert.ok(HTML.includes('data-cfg="1"'), '应内联设置备份卡');
  assert.ok(HTML.includes('data-cfg-confirm="1"'), '备份卡应保留行内确认区');
  assert.equal(HTML.split('data-upd="1"').length - 1, 1, '软件更新卡应唯一');
  assert.equal(HTML.split('data-cfg="1"').length - 1, 1, '设置备份卡应唯一');
});

test('运行日志区：系统 pane 内运行日志卡 + 内联更新/备份卡，旧列表/旧顶层类别/旧动作栏已移除', () => {
  assert.ok(!HTML.includes('class="pc-logbox"'));
  assert.ok(!HTML.includes('ms-logbody'));
  assert.ok(!HTML.includes('id="pc-loglist"'));
  assert.ok(!HTML.includes('id="pc-log-sum"'));
  assert.ok(!HTML.includes('id="pc-logauto"'), '旧工具栏自动导出控件已移除');
  assert.ok(!HTML.includes('id="pc-dash-auto"'), '自动导出开关已移除');
  assert.ok(!HTML.includes('data-fid="runLog"'));
  assert.ok(!HTML.includes('id="pc-pane-runLog"') && !HTML.includes('id="pc-tab-runLog"'));
  for (const id of ['pc-dash-lvl', 'pc-dash-realtime', 'pc-dash-port', 'pc-beh-clear']) {
    assert.equal(HTML.split(`id="${id}"`).length - 1, 1, `${id} 应唯一`);
  }
  for (const id of ['pc-log-dir', 'pc-logexport', 'pc-logclear']) {
    assert.ok(!HTML.includes(`id="${id}"`), `运行日志导出/清空/目录控件已移除：${id}`);
  }
  const dash = extractCards(HTML).find((c) => c.includes('data-fid="dashcam"'));
  assert.ok(dash, '应有运行日志卡');
  assert.match(dash, /class="pc-sec ms-dashcard" data-fid="dashcam"/);
  assert.match(
    dash,
    /aria-expanded="false"><span class="pc-chev">▶<\/span><span class="pc-sec-title">运行日志<\/span>/,
  );
  assert.match(
    dash,
    /<input type="checkbox" class="pc-en" id="pc-dash-realtime" data-id="dashcam" aria-label="启用 系统日志（实时上报）" title="开启后上送系统日志并录制报文到本机">/,
    '运行日志卡头有启用 checkbox',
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
  for (const oldFn of ['data-fn="dir"', 'data-fn="auto"', 'data-fn="export"', 'data-fn="clear"']) {
    assert.ok(!dash.includes(oldFn), `运行日志旧功能行已移除：${oldFn}`);
  }
  for (const id of ['pc-dash-realtime', 'pc-dash-port']) {
    assert.ok(dash.includes(`id="${id}"`), `运行日志卡缺 ${id}`);
  }
  for (const old of [
    'pc-log-dir',
    'pc-logexport',
    'pc-logclear',
    'ms-dashfn-dir',
    'ms-dirrow',
    'ms-dirinput',
  ]) {
    assert.ok(!dash.includes(old), `运行日志卡残留旧控件：${old}`);
  }
  assert.ok(
    dash.includes(
      '当前宿主无本机 dashcam 服务：系统日志实时上报不可用；行为日志仍保存在本机并可在浮窗查看。',
    ),
  );
  const sys = paneOf(HTML, 'system');
  assert.ok(!sys.includes('系统操作'), '不再渲染 03 系统操作编号分段');
  assert.ok(!sys.includes('pc-secthead'));
  for (const needle of [
    'data-fid="dashcam"',
    'id="pc-dash-lvl"',
    'data-hk="1"',
    'data-upd="1"',
    'data-cfg="1"',
  ]) {
    assert.ok(sys.includes(needle), `系统 pane 应含 ${needle}`);
  }
  assert.ok(!sys.includes('pc-sysactions'), '系统动作栏已移除');
  assert.ok(!sys.includes('pc-side-'));
  assert.ok(!sys.includes('id="pc-logout"'));
  assert.ok(!sys.includes('ms-logcard'));
  assert.ok(!sys.includes('id="pc-loglist"'));
  const dDash = sys.indexOf('data-fid="dashcam"');
  const dHk = sys.indexOf('data-hk="1"');
  const dUpd = sys.indexOf('data-upd="1"');
  const dCfg = sys.indexOf('data-cfg="1"');
  assert.ok(
    dDash > 0 && dDash < dHk && dHk < dUpd && dUpd < dCfg,
    '系统 pane 顺序：运行日志/快捷键一览/更新/备份',
  );
  assert.equal(HTML.split('id="pc-sysdlg"').length - 1, 0);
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
  assert.ok(!wire.includes('pc-sysdlg'), '退出弹窗交互已随系统动作栏移除');
  assert.ok(!wire.includes('data-sysact'), '系统动作栏交互已移除');
  assert.ok(!wire.includes('session.logout'), '退出登录入口随动作栏移除');
  assert.match(wire, /renderImportConfirm/);
  assert.match(wire, /data-upd-act/);
  assert.match(wire, /data-cfg-act/);
  assert.match(wire, /data-beh-act/);
  assert.match(wire, /clearBehaviorLog/);
  assert.ok(
    !panel.includes('renderUpdateDialog') && !panel.includes('renderBackupDialog'),
    '独立更新/备份对话框渲染函数应删除',
  );
  assert.ok(
    !panel.includes('renderLogoutDialog') && !panel.includes('pc-sysactions'),
    '退出确认弹窗与系统动作栏渲染应删除',
  );
  assert.ok(!index.includes('pc-sysdlg'), '面板关闭/Esc 分支不再引用退出弹窗');
  assert.ok(!index.includes('isLegacyUIHost'), '不再按宿主判断 UI 形态');
  assert.ok(!index.includes('legacyUI'), '不再保留旧版/PC 双壳分支');
  assert.match(index, /panel\.innerHTML = buildPanelHTML\(\);/);
  assert.ok(!panel.includes('pc-legacy'), 'panel.js 不再产出双壳标记');
  assert.ok(!panel.includes('pc-secthead'), 'panel.js 不再产出编号分段标题');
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
  const httpSrc = readFileSync(
    new URL('../../../dashcam/crates/dashcam-core/src/http.rs', import.meta.url),
    'utf8',
  );
  const storeSrc = readFileSync(
    new URL('../../../dashcam/crates/dashcam-core/src/store.rs', import.meta.url),
    'utf8',
  );
  for (const removed of ['/export-log', 'writeExportLog', 'x-name']) {
    assert.ok(!httpSrc.includes(removed), `dashcam 服务端残留导出路由：${removed}`);
    assert.ok(!storeSrc.includes(removed), `dashcam 存储层残留导出逻辑：${removed}`);
  }
  assert.match(httpSrc, /url == "\/log"/, 'dashcam 保留 /log 日志上送');
  assert.match(storeSrc, /redact_json_text\(/, 'dashcam 落盘前仍脱敏');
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
