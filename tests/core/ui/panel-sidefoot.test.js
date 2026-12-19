// 桌面端左下角工具区与系统弹窗回归：更新 / 备份 / 退出三格固定在左栏底部，更新/备份点击弹同窗模态确认窗；
// 左树与右侧 pane 不再含系统操作伪叶子；手机旧版保持「03 系统操作」原卡片。
// 同时锁 renderUpdateDialog / renderBackupDialog 纯函数的主态与二次确认态关键文案、动作与判据。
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

const { buildPanelHTML, renderUpdateDialog, renderBackupDialog, renderLogoutDialog } =
  await import('../../../extension/src/core/ui/panel.js');
const { configs, features } = await import('../../../extension/src/core/registry.js');
for (const f of features()) configs[f.id] = Object.assign({}, f.defaults, { enabled: false });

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

test('桌面端左下角工具区：三格齐全，更新/备份/退出均为弹窗动作，退出走危险色', () => {
  const html = buildPanelHTML();
  assert.match(html, /class="pc-sidefoot"/);
  assert.match(
    html,
    /class="pc-sysact" id="pc-side-update" data-sysact="update" aria-haspopup="dialog"[\s\S]*?<span class="pc-sysactlabel">更新<\/span>/,
  );
  assert.match(
    html,
    /class="pc-sysact" id="pc-side-backup" data-sysact="backup" aria-haspopup="dialog"[\s\S]*?<span class="pc-sysactlabel">备份<\/span>/,
  );
  assert.match(
    html,
    /class="pc-sysact pc-sysact-danger" id="pc-side-logout" data-sysact="logout" aria-haspopup="dialog"[\s\S]*?<span class="pc-sysactlabel">退出<\/span>/,
  );
  assert.ok(!html.includes('data-item="pcSysUpdate"'), '更新格不再导航右侧 pane');
  assert.ok(!html.includes('data-item="pcSysBackup"'), '备份格不再导航右侧 pane');
  assert.ok(!html.includes('data-item="pcSysLogout"'), '退出格不参与 pane 导航');
  assert.ok(!html.includes('pc-pane-pcSys'), '桌面端不再渲染系统卡片 pane');
  assert.ok(html.includes('id="pc-sysdlg"'), '桌面端挂载系统弹窗 dialog 壳');
});

test('桌面端：左树系统设置不再含系统伪叶子，快捷键一览保留，旧版升级/备份卡片不再进桌面 DOM', () => {
  const html = buildPanelHTML();
  const treeStart = html.indexOf('<nav class="pc-tree"');
  const treeEnd = html.indexOf('</nav>', treeStart);
  const tree = html.slice(treeStart, treeEnd);
  assert.ok(!tree.includes('pcSys'), '左树不应再出现 pcSys* 伪叶子');
  assert.ok(tree.includes('快捷键一览'), '系统设置原有功能项保持在左树');
  assert.ok(!html.includes('data-upd="1"'), '桌面端旧版软件更新卡片不再渲染');
  assert.ok(!html.includes('data-cfg="1"'), '桌面端旧版设置备份卡片不再渲染');
});

test('手机旧版保持原样：系统页签仍有「03 系统操作」与 #pc-logout、升级/备份卡片，不挂弹窗壳', () => {
  const legacy = buildPanelHTML(true);
  assert.ok(legacy.includes('id="pc-logout"'));
  assert.ok(legacy.includes('系统操作'));
  assert.ok(legacy.includes('data-upd="1"') && legacy.includes('data-cfg="1"'));
  assert.ok(!legacy.includes('pc-sidefoot'));
  assert.ok(!legacy.includes('pc-sysdlg'), '旧版不挂桌面弹窗壳');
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

test('更新弹窗主态（有新版）：绿条 + 版本行 + 立即刷新/稍后/清除入口 + 自动检查开关', () => {
  const { tone, html } = renderUpdateDialog(snap(), SRC, 'main');
  assert.equal(tone, 'ready');
  assert.match(html, /class="pc-dlgttl" id="pc-dlg-ttl">软件更新</);
  assert.match(html, /发现新版 v1\.4\.0/);
  assert.match(html, /新版 v1\.4\.0 已下载完成/);
  assert.match(html, /刷新页面即生效；在途任务会短暂中断。/);
  for (const label of ['壳版本', '远程体版本', '本地已就绪', '待生效', '最近检查']) {
    assert.ok(html.includes(label), label);
  }
  assert.ok(
    html.includes('待生效</span><span class="pc-uv"') && html.includes('v1.4.0（刷新即生效）'),
  );
  assert.ok(html.includes('data-dlgact="reload-ask"'), '立即刷新先切二次确认');
  assert.ok(html.includes('data-dlgact="later"'), '稍后关闭弹窗并记 dismissedId');
  assert.ok(html.includes('data-dlgact="clear-ask"'), '清除已下载包走二次确认');
  assert.match(html, /pc-upd-auto" checked/);
  assert.ok(!html.includes('data-dlgact="reload-ok"'), '主态不直接给确认执行按钮');
});

test('更新弹窗主态（无新版）：主按钮为检查更新，不出现立即刷新', () => {
  const { tone, html } = renderUpdateDialog(
    snap({ state: 'idle', pendingId: '', readyVer: '1.3.0', readySha: '' }),
    SRC,
    'main',
  );
  assert.equal(tone, 'info');
  assert.ok(html.includes('data-dlgact="check"'));
  assert.ok(!html.includes('data-dlgact="reload-ask"'));
  assert.ok(html.includes('待生效</span><span class="pc-uv"') && html.includes('>无<'));
});

test('更新弹窗主态（验签未过/已停用）：只给警示条不给立即刷新', () => {
  const bad = renderUpdateDialog(snap({ state: 'failed', reason: 'sig-mismatch' }), SRC, 'main');
  assert.equal(bad.tone, 'info');
  assert.ok(bad.html.includes('更新包校验未通过'));
  assert.ok(!bad.html.includes('data-dlgact="reload-ask"'));
  const revoked = renderUpdateDialog(snap({ revoked: true, pendingId: '' }), SRC, 'main');
  assert.ok(revoked.html.includes('此版本已停止支持'));
  assert.ok(!revoked.html.includes('data-dlgact="reload-ask"'));
});

test('更新确认态：刷新确认展示版本跳转与中断提示，清除确认走独立视图', () => {
  const reload = renderUpdateDialog(snap(), SRC, 'reload');
  assert.equal(reload.tone, 'info');
  assert.match(reload.html, /确认刷新页面？/);
  assert.ok(reload.html.includes('v1.3.0') || reload.html.includes('v1.4.0'));
  assert.ok(reload.html.includes('当前运行') && reload.html.includes('刷新后'));
  assert.ok(reload.html.includes('在途行军、自动任务与当前连接会短暂中断'));
  assert.ok(reload.html.includes('data-dlgact="reload-ok"'));

  const clear = renderUpdateDialog(snap(), SRC, 'clear');
  assert.equal(clear.tone, 'warn');
  assert.match(clear.html, /确认清除已下载包？/);
  assert.ok(clear.html.includes('下次检查更新会重新下载'));
  assert.ok(clear.html.includes('data-dlgact="clear-ok"'));
  assert.ok(!clear.html.includes('data-dlgact="clear-ask"'));
});

test('备份弹窗主态：导出/导入入口、文件选择器与状态行；导入确认态带覆盖与跨账号提醒', () => {
  const main = renderBackupDialog('main');
  assert.equal(main.tone, 'info');
  assert.match(main.html, /设置备份/);
  assert.ok(main.html.includes('data-dlgact="export"'));
  assert.ok(main.html.includes('data-dlgact="import"'));
  assert.ok(main.html.includes('class="pc-cfg-file"'));
  assert.ok(main.html.includes('data-cfg-status="1"'));
  assert.ok(!main.html.includes('确认导入设置'));

  const confirm = renderBackupDialog('importConfirm', {
    fileName: 'pocketcc-10086-20261218-1530.json',
    exportedAt: '2026-12-18T15:30:00.000Z',
    items: 24,
    crossUid: '10088',
    curUid: '10086',
  });
  assert.equal(confirm.tone, 'warn');
  assert.match(confirm.html, /确认导入设置？/);
  assert.ok(confirm.html.includes('pocketcc-10086-20261218-1530.json'));
  assert.ok(confirm.html.includes('备份于 2026-12-18 · 共 24 项设置'));
  assert.ok(confirm.html.includes('同名项将覆盖当前账号的对应设置'));
  assert.ok(confirm.html.includes('这份备份来自其他账号'));
  assert.ok(confirm.html.includes('备份账号 10088 · 当前账号 10086'));
  assert.ok(confirm.html.includes('data-dlgact="import-ok"'));
  assert.ok(confirm.html.includes('data-dlgact="cancel-import"'));

  const same = renderBackupDialog('importConfirm', {
    fileName: 'mine.json',
    exportedAt: '',
    items: 3,
    crossUid: '',
    curUid: '10086',
  });
  assert.ok(!same.html.includes('这份备份来自其他账号'), '同账号不弹跨账号提醒');
  assert.ok(same.html.includes('共 3 项设置'));
  assert.ok(!same.html.includes('备份于'));
});
