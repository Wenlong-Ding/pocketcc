/**
 * 夺宝飞船轮次账本的纯逻辑（无 IO）：TTL 老化、落盘快照、盘上快照回灌合并。
 *
 * 账本本体（shipEntryLedger / march139Ledger）挂在 global-map 模块内存：热路径只读写内存，
 * 变更后去抖落 storage.slot（UID 命名空间下的独立键）；场景 pause（切区重建 NWorldMap）保留内存，
 * 页面刷新/扩展重载后首次 activate 由盘上快照按 TTL 截断回灌。
 * 两个 TTL 与 ship-model 的锚点有效窗配合：21380 覆盖 t0→进入 max 442s + 往返余量；
 * 139 覆盖单船全生命周期（实测 9~13 分钟）。
 */

/** 21380 进入账本保留时长。 */
export const SHIP_ENTRY_TTL_MS = 10 * 60 * 1000;

/** 139 行军账本保留时长。 */
export const MARCH139_TTL_MS = 15 * 60 * 1000;

/** 落盘快照结构版本；格式不兼容时递增，旧版本快照整份丢弃。 */
const SNAPSHOT_VERSION = 1;

/**
 * 原地老化两个账本：21380 按接收时刻、139 按 seenMs 超出 TTL 即删。
 * @param {Map<number, number[]>} entryLedger 21380 账本：sid → 接收时刻数组（升序）
 * @param {Map<string, {arriveMs:number, seenMs:number}>} marchLedger 139 账本：marchId → 到达/最近观测时刻
 * @param {number} now 当前时刻（ms）
 * @returns {boolean} 是否删掉了过期条目
 */
export function pruneShipLedgers(entryLedger, marchLedger, now) {
  let changed = false;
  const entryFloor = now - SHIP_ENTRY_TTL_MS;
  for (const [sid, list] of entryLedger) {
    if (!Array.isArray(list)) {
      entryLedger.delete(sid);
      changed = true;
      continue;
    }
    while (list.length && !(Number(list[0]) >= entryFloor)) {
      list.shift();
      changed = true;
    }
    if (!list.length) {
      entryLedger.delete(sid);
      changed = true;
    }
  }
  for (const [id, v] of marchLedger) {
    const seenMs = Number(v && v.seenMs) || 0;
    if (!seenMs || now - seenMs > MARCH139_TTL_MS) {
      marchLedger.delete(id);
      changed = true;
    }
  }
  return changed;
}

/**
 * 生成落盘快照（先按 TTL 裁剪内存账本，快照只带未过期条目）。
 * 键名转字符串：对象键在 JSON 往返后会变字符串，读写两侧口径统一。
 * @param {Map<number, number[]>} entryLedger
 * @param {Map<string, {arriveMs:number, seenMs:number}>} marchLedger
 * @param {number} now
 * @returns {{v:number, entries:Object<string, number[]>, march139:Object<string, {arriveMs:number, seenMs:number}>}}
 */
export function snapshotShipLedgers(entryLedger, marchLedger, now) {
  pruneShipLedgers(entryLedger, marchLedger, now);
  const entries = {};
  for (const [sid, list] of entryLedger) entries[String(sid)] = list.slice();
  const march139 = {};
  for (const [id, v] of marchLedger) march139[id] = { arriveMs: v.arriveMs, seenMs: v.seenMs };
  return { v: SNAPSHOT_VERSION, entries, march139 };
}

/**
 * 把盘上快照并入内存账本：只收未过期条目，21380 去重后升序，139 以 seenMs 新者为准。
 * 坏快照/版本不符整份忽略（返回 false），不抛异常。
 * @param {Map<number, number[]>} entryLedger
 * @param {Map<string, {arriveMs:number, seenMs:number}>} marchLedger
 * @param {*} snap 盘上读回值
 * @param {number} now
 * @returns {boolean} 是否有新增或更新
 */
export function mergeShipLedgerSnapshot(entryLedger, marchLedger, snap, now) {
  if (!snap || typeof snap !== 'object' || snap.v !== SNAPSHOT_VERSION) return false;
  let changed = false;
  const entryFloor = now - SHIP_ENTRY_TTL_MS;
  const entries = snap.entries && typeof snap.entries === 'object' ? snap.entries : {};
  for (const key of Object.keys(entries)) {
    const sid = Number(key) || 0;
    const arr = Array.isArray(entries[key]) ? entries[key] : null;
    if (!sid || !arr) continue;
    let list = entryLedger.get(sid);
    for (const raw of arr) {
      const ts = Number(raw) || 0;
      if (ts <= 0 || ts < entryFloor) continue;
      if (!list) {
        list = [];
        entryLedger.set(sid, list);
      }
      if (list.indexOf(ts) !== -1) continue;
      list.push(ts);
      changed = true;
    }
    if (list && list.length > 1) list.sort((a, b) => a - b);
  }
  const march139 = snap.march139 && typeof snap.march139 === 'object' ? snap.march139 : {};
  for (const id of Object.keys(march139)) {
    const v = march139[id];
    const arriveMs = Number(v && v.arriveMs) || 0;
    const seenMs = Number(v && v.seenMs) || 0;
    if (!id || arriveMs <= 0 || seenMs <= 0 || now - seenMs > MARCH139_TTL_MS) continue;
    const old = marchLedger.get(id);
    if (old && old.seenMs >= seenMs) continue;
    marchLedger.set(id, { arriveMs, seenMs });
    changed = true;
  }
  return changed;
}
