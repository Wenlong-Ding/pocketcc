// 桌面端运行日志导出纯函数层：把日志区当前保留的行展开为 NDJSON（每行一条日志：时间、中文描述、完整代码源）。
// 完整代码源保留原始模块标记、级别、英文模板与未消费尾参，落盘前统一脱敏。
import { redactJsonText } from '../redact.js';
import { safeUid } from '../settings-io.js';

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * 时间戳格式化为本地时间 YYYY-MM-DD HH:mm:ss
 * @param {number} ts 毫秒时间戳
 * @returns {string}
 */
export function formatExportTime(ts) {
  const d = new Date(Number.isFinite(ts) ? ts : Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * 尾参串化：字符串原样，对象 JSON，失败降级 String，绝不抛
 * @param {*} v
 * @returns {string}
 */
function stringifyArg(v) {
  if (typeof v === 'string') return v;
  if (v == null || typeof v !== 'object') return String(v);
  try {
    return JSON.stringify(v);
  } catch (e) {
    return String(v);
  }
}

/**
 * 由 log.js 订阅记录拼出完整代码源：`[POCKETCC://{mod}][{lvl}] {msg}` + 未消费尾参。
 * 必须在监听回调同步栈内调用（尾参可能是共享池化对象），并做敏感字段脱敏。
 * @param {{lvl?:string,mod?:string,msg?:string,rest?:Array}} rec
 * @returns {string}
 */
export function buildLogSource(rec) {
  const r = rec || {};
  const mod = String(r.mod == null ? '' : r.mod);
  const lvl = String(r.lvl == null ? '' : r.lvl);
  const msg = String(r.msg == null ? '' : r.msg);
  let text = `[POCKETCC://${mod}][${lvl}] ${msg}`;
  if (Array.isArray(r.rest) && r.rest.length) text += ' ' + r.rest.map(stringifyArg).join(' ');
  return redactJsonText(text);
}

/**
 * 构建日志导出 NDJSON 文本：每行一条 JSON，保留时间、中文描述、重复次数与完整代码源。
 * 行尾统一 \n；纯 NDJSON 不带 BOM，便于机读。
 * @param {Array<{ts:number,mod:string,msg:string,count?:number,sources?:string[]}>} rows 按日志区顺序（旧→新）
 * @returns {string}
 */
export function buildLogExportNdjson(rows) {
  const lines = [];
  for (const row of rows || []) {
    const ts = Number.isFinite(row.ts) ? row.ts : Date.now();
    lines.push(
      JSON.stringify({
        ts,
        time: formatExportTime(ts),
        mod: row.mod || '',
        msg: row.msg || '',
        count: row.count > 1 ? row.count : 1,
        sources: Array.isArray(row.sources) ? row.sources.filter(Boolean) : [],
      }),
    );
  }
  return lines.length ? lines.join('\n') + '\n' : '';
}

/**
 * 导出文件名：pocketcc-log-<uid>-YYYYMMDD-HHmmss.ndjson
 * @param {string|number|null|undefined} uid 当前账号 UID（缺失/畸形回落 anon）
 * @param {Date} [at] 导出时刻
 * @returns {string}
 */
export function logExportFileName(uid, at) {
  const d = at instanceof Date ? at : new Date();
  const date = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  const time = `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  return `pocketcc-log-${safeUid(uid)}-${date}-${time}.ndjson`;
}
