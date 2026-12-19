// 面板运行日志导出直达本机 dashcam：MAIN → bridge → background → POST /export-log，落盘到 dashcam/store（NDJSON）。
// 请求-应答与 storage/update 通道一致，经 bridge->main 按 id 回执；超时兜底防扩展上下文失效时 Promise 永不落定。
import { NS } from './constants.js';
import { normalizePort } from './dashcam-endpoint.js';

const TIMEOUT_MS = 12000;
const pending = new Map();
let seq = 0;
let installed = false;

/** 首次调用时挂一次 bridge->main 回执监听（模块级单例，不重复绑定） */
function ensureListener() {
  if (installed) return;
  installed = true;
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.__ns !== NS || msg.dir !== 'bridge->main') return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(String(msg.error)));
    else entry.resolve(msg.result);
  });
}

/**
 * 把日志 NDJSON 交给本机 dashcam 的 /export-log 写入其 store 目录。
 * @param {{name:string, ndjson:string, port?:number}} opts 文件名、NDJSON 全文、dashcam 端口
 * @returns {Promise<{file?:string, out?:string, bytes?:number}>} dashcam 回执
 */
export function saveLogToDashcam(opts) {
  ensureListener();
  const o = opts || {};
  const id = `${NS}-lexp-${++seq}`;
  const port = normalizePort(o.port);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.delete(id)) reject(new Error('dashcam export timeout'));
    }, TIMEOUT_MS);
    pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    window.postMessage(
      {
        __ns: NS,
        dir: 'main->bridge',
        id,
        op: 'dashcam-log-export',
        port,
        name: String(o.name || ''),
        ndjson: String(o.ndjson || ''),
      },
      '*',
    );
  });
}
