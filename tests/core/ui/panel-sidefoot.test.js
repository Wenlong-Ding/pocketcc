// PC 主干单窗口与系统卡片回归：标题 + 世界/钻石行 + 战斗模式条 + 左侧文字 TAB + 右侧 pane；
// 运行日志收回系统设置内卡片（默认日志等级调试），软件更新/设置备份卡两壳内联（更新/备份确认在卡内完成，
// 仅退出/换号保留确认弹窗）；手机旧版系统 pane 保留系统动作栏并内联更新/备份/运行日志卡。
// 同时锁 updateSysBody / renderImportConfirm / renderLogoutDialog 纯函数的关键文案、动作与判据。
import { test } from 'node:test';
import assert from 'node:assert/strict';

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

const {
  buildPanelHTML,
  buildUpdateSys,
  updateSysBody,
  updateCanReload,
  buildSettingsSys,
  renderImportConfirm,
  renderLogoutDialog,
  setUpdateSysView,
} = await import('../../../extension/src/core/ui/panel.js');
const { configs, features, findFeature } = await import('../../../extension/src/core/registry.js');
for (const f of features()) configs[f.id] = Object.assign({}, f.defaults, { enabled: false });

/** 截取某个类别 pane 的 HTML（从 id="pc-pane-<id>" 到下一个 pane 或弹窗壳前） */
function paneOf(html, id) {
  const start = html.indexOf(`id="pc-pane-${id}"`);
  assert.ok(start > 0, `应有 ${id} pane`);
  const rest = html.slice(start + 1);
  const next = rest.search(/<div class="pc-pane"|<dialog/);
  return html.slice(start, next >= 0 ? start + 1 + next : undefined);
}

/** 合成「新版已下载待生效」快照（字段形状同后台 snapshot） */
function snap(over) {
  return Object.assign(
    {
      state: 'ready',
      reason: 'newer',
      runningVer: '1.3.0',
      runningFrom: 'baseline',
      runningSha: '11aa22bb33cc44dd55ee66ff77aa88bb99cc00dd11ee22ff33aa44bb55cc66dd',
      readyVer: '1.4.0',
      readySha: '9f2c1b7ad4e80635f1cc07e2b83a4d6e5f70a9c1b2d3e4f506172839a0b1c2d3',
      pendingId: '1.4.0',
      checkedAt: Date.UTC(2026, 3, 18, 9, 30),
      failCount: 0,
      lastErr: '',
      notes: '',
      shellVer: '1.3.0',
      autoCheck: true,
      dismissedId: '',
      blockedId: '',
      fuseTripped: false,
      revoked: false,
    },
    over || {},
  );
}
const SRC = { ver: '1.3.0', from: 'baseline', degraded: false, shellVer: '1.3.0' };

test('PC 主干骨架：标题 + 状态行 + 顶部战斗模式 + 六个文字分类 TAB，无旧版左树/系统动作栏', () => {
  const html = buildPanelHTML();
  assert.match(html, /<h3>口袋控制中心<span class="pc-sub">POCKETCC<\/span><\/h3>/);
  assert.match(
    html,
    /<div class="pc-headrow">\s*<div class="pc-world" id="pc-world"><\/div>\s*<div class="pc-gem" id="pc-gem"><\/div>\s*<\/div>/,
  );
  assert.match(
    html,
    /<label class="pc-mode"><span>战斗模式<\/span><input type="checkbox" id="pc-combat"><\/label>/,
  );
  const tabs = [...html.matchAll(/<button class="pc-tab[^"]*" id="pc-tab-([^"]+)"/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(tabs, ['player', 'alliance', 'activity', 'cq26', 'battle', 'system']);
  assert.match(html, /class="pc-tabbar" role="tablist" aria-orientation="vertical"/);
  assert.ok(!html.includes('pc-sidefoot'), 'PC 不再有左下角系统动作栏');
  assert.ok(!html.includes('pc-tree'), 'PC 不再使用两级左树');
  assert.ok(!html.includes('pc-sysactions'), 'PC 不再渲染旧版系统动作按钮组');
  assert.ok(!html.includes('pc-side-update'), 'PC 不再使用旧版系统动作按钮');
  assert.ok(!html.includes('pc-pane-pcSys'), 'PC 不再渲染系统伪叶子 pane');
  assert.ok(!html.includes('id="pc-pane-runLog"'), '顶层运行日志 pane 已移除');
  assert.ok(html.includes('id="pc-sysdlg"'), 'PC 挂载系统弹窗 dialog 壳');
});

test('PC 系统 pane：运行日志卡收回系统设置（默认调试等级），尾部仍为快捷键/更新/备份/登出', () => {
  const html = buildPanelHTML();
  const sys = paneOf(html, 'system');
  assert.ok(sys.includes('快捷键一览'), '系统设置保留快捷键一览');
  for (const needle of [
    'pc-loglist',
    'pc-log-sum',
    'pc-logbox',
    'pc-logauto',
    'ms-logcard',
    'ms-logbody',
    'data-fid="runLog"',
  ]) {
    assert.ok(!sys.includes(needle), `系统 pane 不应含旧日志结构 ${needle}`);
  }
  assert.match(sys, /class="pc-sec ms-dashcard" data-fid="dashcam"/);
  assert.match(
    sys,
    /<button type="button" class="pc-sec-toggle" aria-expanded="false"><span class="pc-chev">▶<\/span><span class="pc-sec-title">运行日志<\/span><\/button><input type="checkbox" class="pc-en" id="pc-dash-realtime" data-id="dashcam" aria-label="启用 系统日志（实时上报）" title="开启后上送系统日志并录制报文到本机">/,
  );
  assert.ok(!sys.includes('pc-dash-sum'), '运行日志卡头不再使用状态摘要文本');
  assert.match(sys, /<div class="pc-sec-body ms-dashbody" hidden>/);
  assert.ok(sys.includes('class="ms-dashfnlist" role="group" aria-label="系统日志设置"'));
  assert.match(
    sys,
    /<div class="ms-dashfn" data-fn="level">[\s\S]*?id="pc-dash-lvl" aria-label="日志等级"><option value="debug" selected>调试<\/option><option value="info">信息<\/option><option value="warn">警告<\/option><option value="error">错误<\/option><\/select>/,
  );
  assert.ok(sys.includes('系统日志采集不低于所选等级，默认调试（含调度细节）'));
  assert.ok(sys.includes('data-dash-sec="system"'));
  assert.ok(sys.includes('面向排查：仅输出到浏览器 Console 与 dashcam，不提供面板内诊断视图。'));
  assert.ok(sys.includes('class="ms-dashfn ms-dashfn-realtime" data-fn="realtime"'));
  assert.ok(!sys.includes('class="ms-dashfn ms-dashfn-realtime is-off"'));
  assert.ok(!sys.includes('ms-dashfn-realtime is-off'), '实时上报行不随运行日志勾选置灰');
  assert.ok(sys.includes('<label class="ms-portrow">'), '端口行不随运行日志勾选置灰');
  assert.ok(!sys.includes('ms-portrow is-disabled'));
  assert.equal(sys.split('id="pc-dash-realtime"').length - 1, 1, '实时上报开关只在卡头出现一次');
  assert.ok(!sys.includes('id="pc-dash-auto"'), '自动导出开关已移除');
  assert.ok(!sys.includes('data-fn="auto"'), '自动导出行已移除');
  const portTag = sys.match(/<input[^>]*id="pc-dash-port"[^>]*>/);
  assert.ok(portTag, '运行日志卡应有端口输入');
  assert.match(
    portTag[0],
    /data-id="dashcam" data-key="port" min="1" max="65535" step="1" value="7391" inputmode="numeric" aria-label="实时上报端口" title="本机 dashcam 端口（1-65535，默认 7391）">/,
  );
  assert.ok(!/\sdisabled\b/.test(portTag[0]), '有本机 dashcam 时端口输入不随勾选禁用');
  for (const removed of [
    'pc-logexport',
    'pc-logclear',
    'pc-log-dir',
    'data-fn="dir"',
    'data-fn="export"',
    'data-fn="clear"',
    'ms-dashfn-dir',
    'ms-dirinput',
  ]) {
    assert.ok(!sys.includes(removed), `运行日志导出/清空/目录控件已移除：${removed}`);
  }
  assert.ok(sys.includes('上送系统日志并录制报文到本机 127.0.0.1（由卡片右上角开关控制）'));
  assert.ok(sys.includes('data-dash-sec="behavior"'));
  assert.ok(
    sys.includes(
      '独立记录业务动作，供人工核对；不受系统日志等级与实时上报开关影响，自动保存在本机并轮转回收，可在浮窗（Ctrl+L）查看。',
    ),
  );
  assert.ok(sys.includes('<div class="ms-dashbeh" data-beh="1">'));
  assert.match(
    sys,
    /<button type="button" class="pc-btn pc-btn-danger ms-behclear" id="pc-beh-clear" data-beh-act="ask">清空行为日志<\/button>/,
  );
  assert.match(sys, /<div class="ms-behconfirm" data-beh-confirm="1" hidden>/);
  assert.ok(sys.includes('将清空本机已保存的行为日志与当日去重状态，无法恢复。'));
  assert.match(sys, /<button type="button" class="pc-btn" data-beh-act="cancel">取消<\/button>/);
  assert.match(
    sys,
    /<button type="button" class="pc-btn pc-btn-danger" data-beh-act="clear">确认清空<\/button>/,
  );
  assert.equal(sys.split('id="pc-beh-clear"').length - 1, 1, '行为日志清空入口唯一');
  assert.ok(
    sys.includes(
      '当前宿主无本机 dashcam 服务：系统日志实时上报不可用；行为日志仍保存在本机并可在浮窗查看。',
    ),
  );
  const pos = (needle) => sys.indexOf(needle);
  const dashPos = pos('data-fid="dashcam"');
  const hkPos = pos('data-hk="1"');
  const updPos = pos('data-upd="1"');
  const cfgPos = pos('data-cfg="1"');
  const logoutPos = pos('id="pc-logout"');
  assert.ok(
    dashPos > 0 && dashPos < hkPos && hkPos < updPos && updPos < cfgPos && cfgPos < logoutPos,
    '系统 pane 顺序：运行日志/快捷键一览/更新/备份/登出',
  );
  assert.ok(sys.includes('data-upd-body="1"'), '软件更新卡保留状态体');
  assert.match(sys, /id="pc-logout"[^>]*data-sysact="logout" aria-haspopup="dialog"/);
  assert.ok(!html.includes('data-item="pcSysUpdate"'), '更新不再走旧 pane 导航');
  assert.ok(!html.includes('data-item="pcSysBackup"'), '备份不再走旧 pane 导航');
  assert.ok(!html.includes('data-item="pcSysLogout"'), '退出不参与 pane 导航');
});

test('旧版系统 pane：系统操作栏 + 内联更新/备份卡 + 运行日志卡，无独立日志 pane', () => {
  const legacy = buildPanelHTML(true);
  assert.ok(!legacy.includes('id="pc-tab-runLog"'));
  assert.ok(!legacy.includes('id="pc-pane-runLog"'));
  assert.ok(!legacy.includes('data-fid="runLog"'));
  const lSys = paneOf(legacy, 'system');
  assert.ok(lSys.includes('系统操作'));
  assert.match(lSys, /class="pc-sysactions"/);
  for (const id of ['pc-side-update', 'pc-side-backup', 'pc-side-logout']) {
    assert.ok(lSys.includes(`id="${id}"`), `旧版系统操作应含 ${id}`);
  }
  for (const needle of [
    '运行日志',
    'data-fid="dashcam"',
    'id="pc-dash-lvl"',
    'data-upd="1"',
    'data-cfg="1"',
  ]) {
    assert.ok(lSys.includes(needle), `旧版系统 pane 应含 ${needle}`);
  }
  assert.match(lSys, /class="pc-sec ms-dashcard" data-fid="dashcam"/);
  assert.match(lSys, /<div class="pc-sec-body ms-dashbody" hidden>/);
  assert.ok(legacy.includes('id="pc-sysdlg"'), '旧版挂载共享系统弹窗壳');
  for (const needle of ['pc-logbox', 'pc-loglist', 'pc-log-sum', 'ms-logbody', 'pc-logauto']) {
    assert.ok(!lSys.includes(needle), `旧版系统 pane 不应含 ${needle}`);
  }
  assert.ok(!legacy.includes('id="pc-logout"'), '旧版使用系统动作栏退出按钮');
  assert.ok(!legacy.includes('pc-sidefoot'));
});

test('聊天窗口卡：标签改为时间戳格式，快捷切换多选与格式下拉共用等宽类', () => {
  const sys = paneOf(buildPanelHTML(), 'system');
  assert.ok(sys.includes('<span>时间戳格式</span>'));
  assert.ok(!sys.includes('消息显示'));
  assert.match(
    sys,
    /<select class="pc-fsel ms-chatsel" id="chatTimeFmt" aria-label="消息时间戳显示格式" title="消息时间戳格式">/,
  );
});

test('运行日志卡「唤出」：feature 挂 panelOpen 后双壳始终渲染行为日志浮窗入口（不随系统日志开关置灰）', () => {
  const f = findFeature('dashcam');
  assert.ok(f);
  const prev = f.panelOpen;
  const prevHotkey = f.panelHotkey;
  const prevEnabled = configs.dashcam.enabled;
  f.panelOpen = () => {};
  f.panelHotkey = prevHotkey || 'Ctrl+L';
  try {
    for (const enabled of [false, true]) {
      configs.dashcam.enabled = enabled;
      for (const legacy of [false, true]) {
        const html = buildPanelHTML(legacy);
        assert.equal(
          html.split('class="pc-sec-open" data-fid="dashcam"').length - 1,
          1,
          `${legacy ? '旧版' : 'PC'} 应有一个行为日志浮窗唤出按钮`,
        );
        assert.match(
          html,
          /<span class="pc-sec-ops"><button type="button" class="pc-sec-open" data-fid="dashcam" title="唤出行为日志浮窗并收起面板（Ctrl\+L）">唤出<\/button><kbd class="pc-sec-key">Ctrl\+L<\/kbd><\/span>/,
        );
        assert.ok(!html.includes('需先启用本功能（Ctrl+L）'), '行为日志入口不随系统日志开关置灰');
      }
    }
  } finally {
    configs.dashcam.enabled = prevEnabled;
    if (prev === undefined) delete f.panelOpen;
    else f.panelOpen = prev;
    if (prevHotkey === undefined) delete f.panelHotkey;
    else f.panelHotkey = prevHotkey;
  }
});

test('退出确认弹窗：危险色样式 + 取消/确认退出按钮，确认才执行登出', () => {
  const { tone, html } = renderLogoutDialog();
  assert.equal(tone, 'danger');
  assert.match(html, /class="pc-dlgttl" id="pc-dlg-ttl">确认退出 \/ 换号？</);
  assert.ok(html.includes('将退出当前账号并返回登录界面'));
  assert.ok(html.includes('退出后当前账号的所有自动化任务随之停止'));
  assert.ok(html.includes('data-dlgact="close"'));
  assert.ok(html.includes('data-dlgact="logout-ok"'));
  assert.ok(html.includes('data-variant="danger"'));
});

test('更新卡片主态（有新版）：状态绿条 + 版本行 + 检查/清除/立即刷新入口 + 自动检查开关', () => {
  assert.equal(updateCanReload(snap()), true);
  assert.equal(updateCanReload(snap({ pendingId: '' })), false);
  assert.equal(updateCanReload(snap({ revoked: true })), false);
  assert.equal(updateCanReload(snap({ reason: 'sha-mismatch' })), false);
  const html = buildUpdateSys(snap(), SRC);
  assert.match(html, /class="pc-sec" data-upd="1"/);
  assert.match(html, /data-upd-body="1" data-upd-view="main"/);
  assert.match(html, /发现新版 v1\.4\.0/);
  assert.match(html, /新版 v1\.4\.0 已下载完成，刷新页面即生效；在途任务会短暂中断。/);
  for (const label of ['壳版本', '远程体版本', '本地已就绪', '待生效', '最近检查']) {
    assert.ok(html.includes(label), label);
  }
  assert.ok(
    html.includes('待生效</span><span class="pc-uv"') && html.includes('v1.4.0（刷新即生效）'),
  );
  assert.match(html, /id="pc-upd-check"[^>]*>检查更新<\/button>/);
  assert.match(html, /id="pc-upd-clear"[^>]*data-upd-act="clear-ask"[^>]*>清除已下载包<\/button>/);
  assert.match(html, /id="pc-upd-reload"[^>]*data-upd-act="reload-ask"[^>]*>立即刷新<\/button>/);
  assert.match(html, /pc-upd-auto" checked/);
  assert.ok(!html.includes('data-upd-act="reload-ok"'), '主态不直接给确认执行按钮');
  assert.ok(!html.includes('data-dlgact='), '更新卡片不再产生独立对话框动作');
});

test('更新卡片主态（无新版）：主按钮为检查更新，不出现立即刷新', () => {
  const html = buildUpdateSys(
    snap({ state: 'idle', pendingId: '', readyVer: '1.3.0', readySha: '' }),
    SRC,
  );
  assert.match(html, /id="pc-upd-check"/);
  assert.ok(!html.includes('id="pc-upd-reload"'));
  assert.ok(!html.includes('data-upd-act="reload-ask"'));
  assert.match(html, /待生效<\/span><span class="pc-uv"[^>]*>无<\/span>/);
});

test('更新卡片主态（验签未过/已停用）：只给警示条不给立即刷新', () => {
  const bad = buildUpdateSys(snap({ state: 'failed', reason: 'sig-mismatch' }), SRC);
  assert.ok(bad.includes('更新包校验未通过'));
  assert.ok(!bad.includes('data-upd-act="reload-ask"'));
  const revoked = buildUpdateSys(snap({ revoked: true, pendingId: '' }), SRC);
  assert.ok(revoked.includes('此版本已停止支持'));
  assert.ok(!revoked.includes('data-upd-act="reload-ask"'));
});

test('更新确认态：刷新确认展示版本跳转与中断提示，清除确认走独立行内视图', () => {
  const reload = updateSysBody(snap(), SRC, 'reload');
  assert.match(reload, /data-upd-view="reload"/);
  assert.match(reload, /确认刷新页面？/);
  assert.ok(reload.includes('v1.3.0') && reload.includes('v1.4.0'));
  assert.ok(reload.includes('当前运行') && reload.includes('刷新后'));
  assert.ok(reload.includes('在途行军、自动任务与当前连接会短暂中断'));
  assert.ok(reload.includes('data-upd-act="reload-ok"'));
  assert.ok(reload.includes('data-upd-act="cancel"'));

  const clear = updateSysBody(snap(), SRC, 'clear');
  assert.match(clear, /data-upd-view="clear"/);
  assert.match(clear, /确认清除已下载包？/);
  assert.ok(clear.includes('下次检查更新会重新下载'));
  assert.ok(clear.includes('data-upd-act="clear-ok"'));
  assert.ok(clear.includes('data-variant="warn"'));
  assert.ok(!clear.includes('data-upd-act="clear-ask"'));

  const body = { dataset: {}, innerHTML: '' };
  const fakePanel = { querySelector: (sel) => (sel === '[data-upd-body]' ? body : null) };
  assert.equal(setUpdateSysView(fakePanel, 'reload'), true);
  assert.equal(body.dataset.updView, 'main', '无快照时 reload 确认态失效回退主态');
  assert.match(body.innerHTML, /id="pc-upd-check"/);
  assert.ok(!body.innerHTML.includes('data-upd-act="reload-ok"'));
  assert.equal(setUpdateSysView(fakePanel, 'clear'), true);
  assert.equal(body.dataset.updView, 'clear');
  assert.match(body.innerHTML, /data-upd-view="clear"/);
});

test('设置备份卡：导出/导入入口、文件选择器、行内确认容器与状态行；导入确认带覆盖与跨账号提醒', () => {
  const main = buildSettingsSys();
  assert.match(main, /class="pc-sec" data-cfg="1"/);
  assert.match(main, /设置备份/);
  assert.ok(main.includes('id="pc-cfg-export"'));
  assert.ok(main.includes('id="pc-cfg-import"'));
  assert.ok(main.includes('class="pc-cfg-file"'));
  assert.ok(main.includes('<div class="pc-cfg-confirm" data-cfg-confirm="1" hidden></div>'));
  assert.ok(main.includes('data-cfg-status="1"'));
  assert.ok(!main.includes('确认导入设置'));
  assert.equal(renderImportConfirm(null), '');

  const confirm = renderImportConfirm({
    fileName: 'pocketcc-10086-20261218-1530.json',
    exportedAt: '2026-12-18T15:30:00.000Z',
    items: 24,
    crossUid: '10088',
    curUid: '10086',
  });
  assert.match(confirm, /class="pc-inlineconfirm" data-import-confirm="1"/);
  assert.match(confirm, /确认导入设置？/);
  assert.ok(confirm.includes('pocketcc-10086-20261218-1530.json'));
  assert.ok(confirm.includes('备份于 2026-12-18 · 共 24 项设置'));
  assert.ok(confirm.includes('同名项将覆盖当前账号的对应设置'));
  assert.ok(confirm.includes('导入后即时生效；备份中不存在的设置保持不动。'));
  assert.ok(confirm.includes('这份备份来自其他账号'));
  assert.ok(confirm.includes('备份账号 10088 · 当前账号 10086，请确认不是误选文件。'));
  assert.ok(confirm.includes('data-cfg-act="import-ok"'));
  assert.ok(confirm.includes('data-cfg-act="cancel-import"'));
  assert.ok(confirm.includes('data-variant="warn"'));

  const same = renderImportConfirm({
    fileName: 'mine.json',
    exportedAt: '',
    items: 3,
    crossUid: '',
    curUid: '10086',
  });
  assert.ok(!same.includes('这份备份来自其他账号'), '同账号不弹跨账号提醒');
  assert.ok(same.includes('共 3 项设置'));
  assert.ok(!same.includes('备份于'));
});
