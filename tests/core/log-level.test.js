// 运行日志等级与链路回归：globalThis 统一默认 debug（共享档位序/中文标签/越权防护）、
// 系统日志 log.js 仅走 console + 唯一外运 sink（quiet 不进 sink）、log-collect 按 shared 阈值采集与折叠、
// registry dashcam 版本迁移（旧默认 info→debug，显式选择保留）、行为日志浮窗独立于系统日志开关。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const posted = [];
globalThis.window = {
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false }),
  postMessage(msg) {
    posted.push(msg);
    return true;
  },
  pocketcc: {},
};
globalThis.document = {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const { LOG_LEVELS, LOG_LEVEL_LABELS, normalizeLogLevel, logLevelAllows } =
  await import('../../extension/src/core/log-level.js');
const { createLog, setSink } = await import('../../extension/src/core/log.js');
const { LOG_MAX_ROWS } = await import('../../extension/src/core/ui/consts.js');

function silenceConsole() {
  const saved = {
    debug: console.debug,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  for (const k of Object.keys(saved)) console[k] = () => {};
  return () => Object.assign(console, saved);
}

test('日志等级单一真相：四档中文标签、归一化默认 debug、阈值矩阵（未知记录按 info、error 档拒绝越权）', () => {
  assert.deepEqual(LOG_LEVELS, ['debug', 'info', 'warn', 'error']);
  assert.deepEqual(LOG_LEVEL_LABELS, {
    debug: '调试',
    info: '信息',
    warn: '警告',
    error: '错误',
  });
  assert.equal(normalizeLogLevel(undefined), 'debug');
  assert.equal(normalizeLogLevel(null), 'debug');
  assert.equal(normalizeLogLevel(''), 'debug');
  assert.equal(normalizeLogLevel('verbose'), 'debug');
  assert.equal(normalizeLogLevel('DEBUG'), 'debug');
  assert.equal(normalizeLogLevel('Info'), 'info');
  assert.equal(normalizeLogLevel('warn'), 'warn');
  assert.equal(normalizeLogLevel('ERROR'), 'error');
  assert.equal(LOG_MAX_ROWS, 300, '运行日志区最多保留 300 行');

  for (const lvl of ['debug', 'info', 'warn', 'error', 'unknown']) {
    assert.equal(logLevelAllows(lvl, 'debug'), true, `debug 档应收 ${lvl}`);
  }
  assert.equal(logLevelAllows('debug', 'info'), false);
  assert.equal(logLevelAllows('info', 'info'), true);
  assert.equal(logLevelAllows('warn', 'info'), true);
  assert.equal(logLevelAllows('error', 'info'), true);
  assert.equal(logLevelAllows('debug', 'warn'), false);
  assert.equal(logLevelAllows('info', 'warn'), false);
  assert.equal(logLevelAllows('warn', 'warn'), true);
  assert.equal(logLevelAllows('error', 'warn'), true);
  assert.equal(logLevelAllows('debug', 'error'), false);
  assert.equal(logLevelAllows('info', 'error'), false);
  assert.equal(logLevelAllows('warn', 'error'), false);
  assert.equal(logLevelAllows('error', 'error'), true);
  assert.equal(logLevelAllows('unknown', 'error'), false, '未知级别不得越过 error 阈值');
  assert.equal(logLevelAllows('warn', 'bogus'), true, '非法阈值回退 debug 全收');
});

test('log.js 系统日志出口：仅 console + 唯一外运 sink，quiet 不进 sink，sink 异常静默', () => {
  const restoreConsole = silenceConsole();
  const sinkGot = [];
  try {
    const log = createLog('TEST');
    const quiet = createLog('QUIET', { quiet: true });
    setSink((r) => sinkGot.push(r));
    try {
      log.debug('sink debug');
      log.info('sink info');
      log.warn('sink warn');
      log.error('sink error');
      quiet.debug('sink quiet');
      quiet.error('sink quiet error');
      assert.deepEqual(
        sinkGot.map((r) => `${r.lvl}:${r.msg}`),
        ['debug:sink debug', 'info:sink info', 'warn:sink warn', 'error:sink error'],
      );
      assert.equal(sinkGot[0].mod, 'TEST');
      assert.equal(sinkGot[0].rest.length, 0);

      setSink(() => {
        throw new Error('sink boom');
      });
      assert.doesNotThrow(() => log.info('sink throws'), 'sink 抛错不影响业务调用');
    } finally {
      setSink(null);
    }
    const count = sinkGot.length;
    log.debug('no sink');
    assert.equal(sinkGot.length, count, '摘除 sink 后不再外运');
  } finally {
    restoreConsole();
  }
  const logSrc = readFileSync(new URL('../../extension/src/core/log.js', import.meta.url), 'utf8');
  assert.ok(!logSrc.includes('addLogListener'), '系统日志不再向面板/浮窗本地观察者分发');
});

test('log-collect：默认 debug 采集 debug/info/warn/error，按 minLvl 收窄且连续重复折叠', async () => {
  const restoreConsole = silenceConsole();
  const { logCollectApi } = await import('../../extension/src/core/log-collect.js');
  const log = createLog('COL');
  const flushLines = () => {
    logCollectApi.flush();
    const msg = posted.filter((m) => m && m.op === 'dashcam-log-flush').pop();
    assert.ok(msg, '应有 dashcam-log-flush 报文');
    return msg.ndjson.split('\n').map((s) => JSON.parse(s));
  };
  try {
    logCollectApi.start({ enabled: true, port: 7391, flushSec: 30, minLvl: 'debug' });
    posted.length = 0;
    log.debug('d1');
    log.info('dup');
    log.info('dup');
    log.warn('w1');
    log.error('e1');
    let lines = flushLines();
    assert.deepEqual(
      lines.map((l) => l.lvl),
      ['debug', 'info', 'warn', 'error'],
    );
    assert.equal(lines[1].n, 2, '连续同文案折叠计数');
    assert.equal(lines[0].msg, 'd1');

    logCollectApi.start({ enabled: true, port: 7391, flushSec: 30, minLvl: 'warn' });
    posted.length = 0;
    log.debug('d2');
    log.info('i2');
    log.warn('w2');
    log.error('e2');
    lines = flushLines();
    assert.deepEqual(
      lines.map((l) => l.lvl),
      ['warn', 'error'],
    );

    logCollectApi.start({ enabled: true, port: 7391, flushSec: 30, minLvl: 'error' });
    posted.length = 0;
    log.debug('d3');
    log.info('i3');
    log.warn('w3');
    log.error('e3');
    lines = flushLines();
    assert.deepEqual(
      lines.map((l) => l.lvl),
      ['error'],
    );

    logCollectApi.start({ enabled: true, port: 7391, flushSec: 30, minLvl: 'invalid' });
    posted.length = 0;
    log.debug('d4');
    lines = flushLines();
    assert.equal(lines[0].lvl, 'debug', '非法 minLvl 回退默认 debug');
  } finally {
    logCollectApi.stop();
    restoreConsole();
  }
});

test('registry dashcam：默认 debug、版本 4，旧默认 info 迁移 debug 且保留用户显式选择', async () => {
  const { findFeature, configs } = await import('../../extension/src/core/registry.js');
  for (const f of [findFeature('dashcam')]) {
    assert.ok(f, '应存在 dashcam descriptor');
    assert.equal(f.label, '运行日志');
    assert.equal(f.storageKey, 'pocketcc.logRecord.config');
    assert.equal(f.version, 4);
    assert.deepEqual(f.defaults, {
      enabled: false,
      port: 7391,
      flushSec: 5,
      minLvl: 'debug',
    });
    assert.equal(typeof f.migrate, 'function');
    assert.equal(
      f.migrate({ enabled: false, minLvl: 'info', port: 7391 }, 0).minLvl,
      'debug',
      '旧版默认 info 升级迁移为 debug',
    );
    assert.equal(f.migrate({ enabled: false, minLvl: 'info', port: 7391 }, 3).minLvl, 'debug');
    assert.equal(
      f.migrate({ enabled: false, minLvl: 'warn', port: 7391 }, 0).minLvl,
      'warn',
      '非默认的显式选择保持不动',
    );
    assert.equal(f.migrate({ enabled: false, minLvl: 'error', port: 7391 }, 0).minLvl, 'error');
    assert.equal(
      f.migrate({ enabled: false, minLvl: 'info', port: 7391 }, 4).minLvl,
      'info',
      '已是新版本后的显式 info 不再迁移',
    );
  }
  assert.ok(configs, 'registry configs 对象存在');
});

test('行为日志浮窗：只订阅行为日志、无面板操作与系统日志等级耦合，保留 300 行与 term DOM 结构', async () => {
  const { findFeature } = await import('../../extension/src/core/registry.js');
  const overlaySrc = readFileSync(
    new URL('../../extension/src/core/ui/run-log-overlay.js', import.meta.url),
    'utf8',
  );
  assert.ok(findFeature('dashcam'));
  for (const needle of [
    'pcl-toolbar',
    'pc-runlog-level',
    'data-act="export"',
    'data-act="clear"',
    'syncLevel',
    'setLevel',
    'addLogListener',
    'log-level',
    'log-i18n',
    'configs.dashcam',
  ]) {
    assert.ok(
      !overlaySrc.includes(needle),
      `行为日志浮窗不应残留系统日志/面板控件（发现 ${needle}）`,
    );
  }
  assert.ok(overlaySrc.includes('class="pcl-close"'), '浮窗保留关闭按钮');
  assert.ok(overlaySrc.includes('id="pc-loglist"'), '浮窗保留日志列表');
  assert.ok(overlaySrc.includes('行为日志'), '浮窗标题/空态使用行为日志语义');
  assert.ok(overlaySrc.includes('subscribeBehaviorLog'), '浮窗订阅行为日志子系统');
  assert.ok(overlaySrc.includes('getBehaviorLogEntries'), '打开/重置时从行为日志真源重建');
  assert.ok(overlaySrc.includes('font:13px/1.55 system-ui'), '浮窗正文字体与聊天一致');
  assert.match(overlaySrc, /\.pc-loglist\{[^}]*font-size:13px;line-height:1\.6;/);
  assert.match(
    overlaySrc,
    /\.pc-logtime\{[^}]*padding-right:9px;border-right:1px solid rgba\(255,255,255,\.32\);/,
  );
  assert.match(overlaySrc, /\.pc-logmod\{[^}]*flex:0 0 6em;width:6em;[^}]*text-align:right;/);
  assert.match(overlaySrc, /\.pc-logrow\.tone-ok\b/);
  assert.match(overlaySrc, /\.pc-logrow\.tone-fail\b/);
  assert.match(overlaySrc, /onceShown/, '浮窗继续按当日终态去重');
  assert.match(overlaySrc, /LOG_MAX_ROWS/, '浮窗继续受 300 条上限约束');
});

test('registry dashcam 生命周期日志：开启/切换端口/停止仅状态翻转播报，重复 apply 不刷屏', async () => {
  const restoreConsole = silenceConsole();
  const { netCollectApi } = await import('../../extension/src/core/net-collect.js');
  const { logCollectApi } = await import('../../extension/src/core/log-collect.js');
  const { configs, findFeature, applyFeature } =
    await import('../../extension/src/core/registry.js');
  const orig = {
    netStart: netCollectApi.start,
    netStop: netCollectApi.stop,
    logStart: logCollectApi.start,
    logStop: logCollectApi.stop,
  };
  const calls = { start: 0, stop: 0 };
  netCollectApi.start = () => {
    calls.start++;
    return true;
  };
  netCollectApi.stop = () => {
    calls.stop++;
    return true;
  };
  logCollectApi.start = () => {
    calls.start++;
    return true;
  };
  logCollectApi.stop = () => {
    calls.stop++;
    return true;
  };
  const recs = [];
  setSink((rec) => {
    if (rec.mod === 'DASHCAM') recs.push(rec);
  });
  try {
    const f = findFeature('dashcam');
    assert.ok(f);
    configs.dashcam = { enabled: false, port: 7391, flushSec: 5, minLvl: 'debug' };
    applyFeature(f);
    recs.length = 0;
    applyFeature(f);
    assert.equal(recs.length, 0, '已停止态重复 apply 不播报');

    configs.dashcam.enabled = true;
    applyFeature(f);
    assert.deepEqual(
      recs.map((r) => r.msg),
      ['real-time capture started. port=7391'],
    );
    applyFeature(f);
    assert.equal(recs.length, 1, '开启态重复 apply 不重复播报');

    configs.dashcam.port = 7392;
    applyFeature(f);
    assert.equal(recs.at(-1).msg, 'real-time capture restarted. port=7392');

    configs.dashcam.enabled = false;
    applyFeature(f);
    assert.equal(recs.at(-1).msg, 'real-time capture stopped.');
    const total = recs.length;
    applyFeature(f);
    assert.equal(recs.length, total, '停止后重复 apply 不重复播报');
    assert.ok(calls.start >= 4 && calls.stop >= 4, '采集器起停语义不变');
  } finally {
    netCollectApi.start = orig.netStart;
    netCollectApi.stop = orig.netStop;
    logCollectApi.start = orig.logStart;
    logCollectApi.stop = orig.logStop;
    setSink(null);
    restoreConsole();
  }
});

test('会话重连与后台保活使用独立日志标签，反节流壳文件不承载播报', async () => {
  const { readFileSync } = await import('node:fs');
  const sessionSrc = readFileSync(
    new URL('../../extension/src/core/session.js', import.meta.url),
    'utf8',
  );
  const bootSrc = readFileSync(new URL('../../extension/src/boot.js', import.meta.url), 'utf8');
  assert.match(sessionSrc, /createLog\('RECONNECT'\)/);
  assert.ok(!sessionSrc.includes("createLog('NET')"), '重连日志不再复用内部网络标签');
  assert.match(bootSrc, /createLog\('KEEP-ALIVE'\)/);
  assert.match(
    bootSrc,
    /logKeepAlive\.warn\(\s*'anti-throttle heartbeat ticker is broken; keep-alive inactive until reload\.'/,
  );
  assert.ok(
    !/logCore\.warn\([\s\S]{0,80}anti-throttle heartbeat/.test(bootSrc),
    '反节流熔断迁出 CORE 内部标签',
  );
});
