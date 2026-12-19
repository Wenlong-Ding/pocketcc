// 桌面端运行日志导出单测：NDJSON 逐行结构、脱敏与文件名（含当前 UID 与 .ndjson 后缀）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { formatExportTime, buildLogSource, buildLogExportNdjson, logExportFileName } =
  await import('../../../extension/src/core/ui/log-export.js');
const { LOG_MAX_ROWS, LOG_AUTO_EXPORT_KEY } =
  await import('../../../extension/src/core/ui/consts.js');

test('桌面端日志区保留上限为 300 行，自动导出开关走独立设备偏好键', () => {
  assert.equal(LOG_MAX_ROWS, 300);
  assert.match(LOG_AUTO_EXPORT_KEY, /\.ui\.logAutoExport$/);
});

test('时间与文件名按本地时间格式化，含当前 UID 与 .ndjson 后缀', () => {
  const at = new Date(2026, 11, 19, 8, 5, 9);
  assert.equal(formatExportTime(at.getTime()), '2026-12-19 08:05:09');
  assert.equal(logExportFileName('12345', at), 'pocketcc-log-12345-20261219-080509.ndjson');
});

test('文件名 UID 缺失回落 anon，路径字符净化不越权', () => {
  const at = new Date(2026, 11, 19, 8, 5, 9);
  assert.equal(logExportFileName(undefined, at), 'pocketcc-log-anon-20261219-080509.ndjson');
  assert.equal(logExportFileName('', at), 'pocketcc-log-anon-20261219-080509.ndjson');
  assert.equal(logExportFileName('../../etc', at), 'pocketcc-log-etc-20261219-080509.ndjson');
});

test('完整代码源保留模块、级别、原始消息与尾参，并脱敏敏感字段', () => {
  const src = buildLogSource({
    lvl: 'warn',
    mod: 'AUTO-FARM',
    msg: 'farm march failed, code=1',
    rest: [{ x: 1 }, 'tail', 'token=abcdefabcdefabcdef'],
  });
  assert.equal(
    src,
    '[POCKETCC://AUTO-FARM][warn] farm march failed, code=1 {"x":1} tail token=***',
  );
});

test('导出 NDJSON 每行一条日志，保留时间、重复次数与多行代码源', () => {
  const ts = new Date(2026, 11, 19, 8, 5, 9).getTime();
  const ndjson = buildLogExportNdjson([
    {
      ts,
      mod: '功能开关',
      msg: '「自动下田」已启用',
      count: 1,
      sources: ['[POCKETCC://CORE][info] feature autoFarm enabled'],
    },
    {
      ts: ts + 1000,
      mod: '自动打野',
      msg: '操作未成功, "稍后重试"',
      count: 3,
      sources: [
        '[POCKETCC://AUTO-HUNT][warn] hunt failed, code=1',
        '[POCKETCC://AUTO-HUNT][warn] hunt failed, code=2',
      ],
    },
  ]);
  assert.ok(!ndjson.startsWith('\uFEFF'));
  assert.ok(ndjson.endsWith('\n'));
  const lines = ndjson.slice(0, -1).split('\n');
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0]), {
    ts,
    time: '2026-12-19 08:05:09',
    mod: '功能开关',
    msg: '「自动下田」已启用',
    count: 1,
    sources: ['[POCKETCC://CORE][info] feature autoFarm enabled'],
  });
  assert.deepEqual(JSON.parse(lines[1]), {
    ts: ts + 1000,
    time: '2026-12-19 08:05:10',
    mod: '自动打野',
    msg: '操作未成功, "稍后重试"',
    count: 3,
    sources: [
      '[POCKETCC://AUTO-HUNT][warn] hunt failed, code=1',
      '[POCKETCC://AUTO-HUNT][warn] hunt failed, code=2',
    ],
  });
});

test('导出 NDJSON 空列表返回空串', () => {
  assert.equal(buildLogExportNdjson([]), '');
  assert.equal(buildLogExportNdjson(null), '');
});
