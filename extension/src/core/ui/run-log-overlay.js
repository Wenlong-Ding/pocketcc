/**
 * 行为日志独立悬浮窗体（Ctrl+L 开关，Shadow DOM 与游戏样式双向隔离）。
 * 浮窗只展示行为日志（core/behavior-log.js）：标题/条数/关闭/列表与拖拽缩放，不含系统日志视图与设置；
 * 行为日志独立于 dashcam 开关与系统日志等级，桌面/Android 移动宿主（含 iOS Orion 等）均可打开。
 *
 * 展示规则：
 *   - 数据源为行为日志内存真源 getBehaviorLogEntries()，订阅增量事件（emit）按帧落 DOM；
 *   - 重置（恢复/清空）时从真源整表重建，隐藏期间不积压，重新打开时按真源恢复；
 *   - 300 条上限、连续同键合并、once 当日终态只播一次。
 *
 * 几何（位置+尺寸）存 UID 命名空间键 pocketcc.runLog.geom；拖拽/缩放后落盘，下次打开恢复。
 */
import { getBehaviorLogEntries, subscribeBehaviorLog } from '../behavior-log.js';
import { MENU } from '../menu.js';
import { storage } from '../storage.js';
import { LOG_MAX_ROWS } from './consts.js';

/** @type {string} 浮窗几何存储键（UID 命名空间） */
const GEOM_KEY = 'pocketcc.runLog.geom';
/** @type {number} 浮窗最小宽度（px） */
const MIN_W = 320;
/** @type {number} 浮窗最小高度（px） */
const MIN_H = 220;
/** @type {number} 默认宽度（px） */
const DEFAULT_W = 460;
/** @type {number} 默认高度（px） */
const DEFAULT_H = 420;
/** @type {string} 日志行选择器 */
const ROW_SEL = '.pc-logrow';
/** @type {string} 拖动/缩放交互态类名（临时关闭毛玻璃） */
const MOVING_CLASS = 'pcl-moving';

/** @type {string} Shadow DOM 样式（.pcl- 外壳 + 复用的日志行类） */
const CSS = `
  *{box-sizing:border-box;}
  .pcl-win{position:fixed;display:flex;flex-direction:column;overflow:hidden;
    border-radius:10px;background:rgba(18,22,30,.92);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
    border:1px solid rgba(255,255,255,.16);color:#e8eef7;
    font:13px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;
    box-shadow:0 10px 36px rgba(0,0,0,.55);z-index:2147483640;}
  .pcl-win.pcl-moving{backdrop-filter:none;-webkit-backdrop-filter:none;}
  .pcl-win[hidden]{display:none;}
  .pcl-head{flex:0 0 auto;border-bottom:1px solid rgba(255,255,255,.1);padding:6px 8px 6px;}
  .pcl-titlebar{display:flex;align-items:center;cursor:move;user-select:none;touch-action:none;gap:6px;}
  .pcl-grip{opacity:.5;font-size:12px;letter-spacing:2px;}
  .pcl-title{font-size:12px;font-weight:600;color:#cfe8ff;flex:1;min-width:0;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .pcl-count{flex:0 0 auto;font-size:11px;color:#9fb6d4;white-space:nowrap;font-variant-numeric:tabular-nums;}
  .pcl-close{border:none;background:transparent;color:#e8eef7;font:inherit;font-size:14px;
    cursor:pointer;padding:2px 5px;opacity:.7;}
  .pcl-close:hover{opacity:1;}
  .pc-loglist{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;
    padding:8px 10px;font-family:inherit;font-size:13px;line-height:1.6;
    user-select:text;-webkit-user-select:text;}
  .pc-loglist::-webkit-scrollbar{width:7px;}
  .pc-loglist::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:4px;}
  .pc-logrow{display:flex;align-items:baseline;gap:7px;min-width:0;flex:0 0 auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:1px 0;}
  .pc-logtime{flex:0 0 auto;opacity:.5;color:#a9b6c6;font-variant-numeric:tabular-nums;
    padding-right:9px;border-right:1px solid rgba(255,255,255,.32);}
  .pc-logmod{flex:0 0 6em;width:6em;opacity:.85;color:#7fc4ff;font-weight:600;text-align:right;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .pc-logmsg{flex:1 1 auto;min-width:0;overflow-wrap:anywhere;}
  .pc-logrow.tone-ok .pc-logmsg{color:#9be28f;}
  .pc-logrow.tone-notice .pc-logmsg{color:#ffd08a;}
  .pc-logrow.tone-fail .pc-logmsg{color:#ff8f80;}
  .pc-logempty{opacity:.5;padding:2px 0;}
  .pcl-rz{position:absolute;z-index:2;touch-action:none;}
  .pcl-rz[data-dir="l"]{left:0;top:8px;bottom:8px;width:5px;cursor:ew-resize;}
  .pcl-rz[data-dir="r"]{right:0;top:8px;bottom:8px;width:5px;cursor:ew-resize;}
  .pcl-rz[data-dir="b"]{bottom:0;left:22px;right:22px;height:5px;cursor:ns-resize;}
  .pcl-rz[data-dir="bl"]{left:0;bottom:0;width:16px;height:16px;cursor:nesw-resize;
    background:linear-gradient(45deg,transparent 50%,rgba(255,255,255,.35) 50%);
    border-radius:0 0 0 10px;}
  .pcl-rz.pcl-resize{right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;
    background:linear-gradient(135deg,transparent 50%,rgba(255,255,255,.35) 50%);
    border-radius:0 0 10px 0;}
`;

/**
 * 宽松钳制几何：宽高限制在 [min, 视口]；坐标保证标题栏至少 60×40px 可拖可点。
 * @param {{x:number,y:number,w:number,h:number}} g 原始几何
 * @returns {{x:number,y:number,w:number,h:number}}
 */
function clampGeom(g) {
  const w = Math.max(MIN_W, Math.min(Number(g.w) || DEFAULT_W, window.innerWidth));
  const h = Math.max(MIN_H, Math.min(Number(g.h) || DEFAULT_H, window.innerHeight));
  const x = Number.isFinite(g.x) ? g.x : Math.max(0, window.innerWidth - w - 24);
  const y = Number.isFinite(g.y) ? g.y : 80;
  return {
    w,
    h,
    x: Math.max(0, Math.min(x, window.innerWidth - Math.min(w, 60))),
    y: Math.max(0, Math.min(y, window.innerHeight - Math.min(h, 40))),
  };
}

/**
 * 将坐标对齐到设备物理像素，避免非整数 DPR（缩放/高分屏）下合成层移动时被重采样发虚。
 * @param {number} v CSS 像素值
 * @returns {number}
 */
function snapDevicePx(v) {
  const dpr = window.devicePixelRatio || 1;
  return Math.round(v * dpr) / dpr;
}

/** 菜单节点标签查找（功能/组 id → 中文标签，供日志行模块列展示） */
function findMenuLabel(id) {
  const walk = (list) => {
    for (const n of list || []) {
      if (n.id === id) return n.label || '';
      const hit = n.children && walk(n.children);
      if (hit) return hit;
    }
    return '';
  };
  return walk(MENU);
}

/**
 * 行为日志浮窗控制器（行为日志展示 + 浮窗视图）。
 */
export class RunLogOverlay {
  constructor() {
    /** @type {{x:number,y:number,w:number,h:number}} */
    this.geom = clampGeom({
      x: window.innerWidth - DEFAULT_W - 24,
      y: 80,
      w: DEFAULT_W,
      h: DEFAULT_H,
    });
    this.geomTouched = false;
    /** @type {HTMLElement|null} */
    this.host = null;
    /** @type {ShadowRoot|null} */
    this.root = null;
    /** @type {HTMLElement|null} */
    this.win = null;
    /** @type {HTMLElement|null} */
    this.list = null;
    /** @type {Element|null} 打开浮窗前的焦点元素（hide 时归还） */
    this.prevFocus = null;
    /** @type {Function|null} */
    this.onResize = null;
    /** @type {Function|null} */
    this.clearResizeTimer = null;
    this.listening = false;
    /** @type {Function|null} */
    this.unsubscribe = null;
    /** @type {Array<object>} 帧内待渲染行为事件 */
    this.pending = [];
    this.flushScheduled = false;
    /** @type {Map<string,{row:Element,time:Element,msg:Element,count:number}>} */
    this.logRows = new Map();
    /** @type {WeakMap<Element,string>} */
    this.rowKeys = new WeakMap();
    /** @type {WeakMap<Element,{tone:string,count:number}>} */
    this.rowMeta = new WeakMap();
    /** @type {Map<string,Element>} */
    this.onceRows = new Map();
    /** @type {Set<string>} */
    this.onceShown = new Set();
    this.onceDay = '';
    this.emptyEl = null;
  }

  /** 挂载浮窗（幂等）：Shadow DOM + 宿主 + 全局 Ctrl+L + 行为日志订阅。 */
  mount() {
    if (this.host) return;
    const host = document.createElement('div');
    host.id = 'pocketcc-runlog-host';
    host.style.cssText = 'all:initial;';
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    const win = document.createElement('div');
    win.className = 'pcl-win';
    win.innerHTML =
      `<div class="pcl-head">` +
      `<div class="pcl-titlebar"><span class="pcl-grip">⠿</span><span class="pcl-title">行为日志</span>` +
      `<span class="pcl-count" id="pc-log-sum">0 条</span>` +
      `<button class="pcl-close" type="button" title="关闭 (Ctrl+L)" aria-label="关闭行为日志">✕</button></div>` +
      `</div>` +
      `<div class="pc-loglist" id="pc-loglist" role="log" aria-live="off" aria-label="行为日志">` +
      `<div class="pc-logempty">暂无行为日志</div></div>` +
      `<div class="pcl-rz" data-dir="l"></div>` +
      `<div class="pcl-rz" data-dir="r"></div>` +
      `<div class="pcl-rz" data-dir="b"></div>` +
      `<div class="pcl-rz" data-dir="bl"></div>` +
      `<div class="pcl-rz pcl-resize" data-dir="br"></div>`;
    root.appendChild(win);
    document.body.appendChild(host);

    this.host = host;
    this.root = root;
    this.win = win;
    this.list = win.querySelector('#pc-loglist');
    this.emptyEl = this.list.querySelector('.pc-logempty');

    this.wireBlockEvents(win);
    this.wireChrome(win);
    this.wireDrag(win);
    this.wireResize(win);
    this.applyGeom();
    win.hidden = true;

    storage
      .get(GEOM_KEY)
      .then((saved) => {
        if (this.geomTouched || !saved || typeof saved !== 'object') return;
        this.geom = clampGeom(Object.assign({}, this.geom, saved));
        this.applyGeom();
      })
      .catch(() => {});

    this.wireViewportResize();
    this.installHotkey();
    this.installListener();
  }

  /** 阻止浮窗内交互冒泡到游戏页（不改默认行为）。 */
  wireBlockEvents(win) {
    const types = [
      'pointerdown',
      'pointerup',
      'pointermove',
      'mousedown',
      'mouseup',
      'click',
      'dblclick',
      'wheel',
      'keydown',
      'keyup',
      'keypress',
      'touchstart',
      'touchend',
      'contextmenu',
    ];
    for (const type of types) {
      win.addEventListener(type, (e) => e.stopPropagation());
    }
  }

  wireChrome(win) {
    win.querySelector('.pcl-close').addEventListener('click', () => this.hide());
  }

  /** 标题栏拖拽（pointer capture）；松手落盘几何。 */
  wireDrag(win) {
    const bar = win.querySelector('.pcl-titlebar');
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origX = 0;
    let origY = 0;
    let pid = null;
    const move = (e) => {
      if (!dragging) return;
      win.classList.add(MOVING_CLASS);
      this.geom = clampGeom({
        x: origX + e.clientX - startX,
        y: origY + e.clientY - startY,
        w: this.geom.w,
        h: this.geom.h,
      });
      this.geomTouched = true;
      this.applyGeom();
    };
    const end = () => {
      if (!dragging) return;
      dragging = false;
      win.classList.remove(MOVING_CLASS);
      if (pid != null && typeof bar.releasePointerCapture === 'function') {
        try {
          bar.releasePointerCapture(pid);
        } catch (e) {
          /* 已释放 */
        }
      }
      pid = null;
      this.persistGeom();
    };
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target && e.target.closest && e.target.closest('.pcl-close')))
        return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origX = this.geom.x;
      origY = this.geom.y;
      pid = e.pointerId;
      if (typeof bar.setPointerCapture === 'function') {
        try {
          bar.setPointerCapture(pid);
        } catch (e) {
          /* 合成事件无捕获 */
        }
      }
      e.preventDefault();
    });
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    bar.addEventListener('lostpointercapture', end);
  }

  /** 边/角缩放把手。 */
  wireResize(win) {
    win.querySelectorAll('.pcl-rz').forEach((handle) => {
      const dir = handle.dataset.dir || '';
      let resizing = false;
      let startX = 0;
      let startY = 0;
      let orig = null;
      let pid = null;
      const move = (e) => {
        if (!resizing) return;
        win.classList.add(MOVING_CLASS);
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const g = Object.assign({}, orig);
        if (dir.includes('r')) g.w = orig.w + dx;
        if (dir.includes('l')) {
          g.w = orig.w - dx;
          g.x = orig.x + dx;
        }
        if (dir.includes('b')) g.h = orig.h + dy;
        const next = clampGeom(g);
        if (dir.includes('l')) next.x = Math.max(0, Math.min(orig.x + orig.w - next.w, next.x));
        this.geom = next;
        this.geomTouched = true;
        this.applyGeom();
      };
      const end = () => {
        if (!resizing) return;
        resizing = false;
        win.classList.remove(MOVING_CLASS);
        if (pid != null && typeof handle.releasePointerCapture === 'function') {
          try {
            handle.releasePointerCapture(pid);
          } catch (e) {
            /* 已释放 */
          }
        }
        pid = null;
        this.persistGeom();
      };
      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        resizing = true;
        startX = e.clientX;
        startY = e.clientY;
        orig = Object.assign({}, this.geom);
        pid = e.pointerId;
        if (typeof handle.setPointerCapture === 'function') {
          try {
            handle.setPointerCapture(pid);
          } catch (e2) {
            /* 合成事件无捕获 */
          }
        }
        e.preventDefault();
        e.stopPropagation();
      });
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
      handle.addEventListener('lostpointercapture', end);
    });
  }

  /** 视口变化：右上锚定（保持右边距），钳回视口。 */
  wireViewportResize() {
    let timer = null;
    let lastVW = window.innerWidth;
    this.onResize = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!this.win) return;
        const nvw = window.innerWidth;
        const g = this.geom;
        const dispW = Math.min(g.w, lastVW);
        const rightGap = lastVW - (g.x + dispW);
        this.geom = clampGeom({
          x: nvw - rightGap - Math.min(g.w, nvw),
          y: g.y,
          w: g.w,
          h: g.h,
        });
        lastVW = nvw;
        this.applyGeom();
        this.persistGeom();
      }, 120);
    };
    this.clearResizeTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    window.addEventListener('resize', this.onResize);
  }

  /** 全局 Ctrl+L（捕获阶段）：行为日志浮窗独立可用，不依赖运行日志实时上报开关。 */
  installHotkey() {
    if (this._onKeydown) return;
    this._onKeydown = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key !== 'l' && e.key !== 'L' && e.code !== 'KeyL') return;
      e.preventDefault();
      e.stopPropagation();
      this.toggle();
    };
    window.addEventListener('keydown', this._onKeydown, true);
  }

  /** 订阅行为日志：增量事件帧内落 DOM；reset（恢复/清空）整表重建。 */
  installListener() {
    if (this.listening) return;
    this.listening = true;
    this.unsubscribe = subscribeBehaviorLog((msg) => {
      if (!msg) return;
      if (msg.type === 'reset') {
        if (this.isOpen()) this.rebuildFromEntries();
        return;
      }
      if (msg.type !== 'emit' || !msg.event) return;
      if (!this.isOpen()) return;
      this.pending.push(msg.event);
      if (this.pending.length > LOG_MAX_ROWS) {
        this.pending.splice(0, this.pending.length - LOG_MAX_ROWS);
      }
      if (this.flushScheduled) return;
      this.flushScheduled = true;
      this.scheduleFrame(() => {
        this.flushScheduled = false;
        if (this.isOpen()) this.flushLogsNow();
      });
    });
  }

  scheduleFrame(fn) {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn);
    else setTimeout(fn, 30);
  }

  /** 回写浮窗几何。 */
  applyGeom() {
    if (!this.win) return;
    this.win.style.left = `${snapDevicePx(this.geom.x)}px`;
    this.win.style.top = `${snapDevicePx(this.geom.y)}px`;
    this.win.style.width = `${snapDevicePx(this.geom.w)}px`;
    this.win.style.height = `${snapDevicePx(this.geom.h)}px`;
  }

  persistGeom() {
    storage.set(GEOM_KEY, this.geom).catch(() => {});
  }

  /** 当前可见态。 */
  isOpen() {
    return !!this.win && !this.win.hidden;
  }

  /** 显示浮窗（记录打开前焦点、从行为日志真源整表重建、滚到底部）。 */
  show() {
    if (!this.win) this.mount();
    if (this.win.hidden) {
      this.prevFocus = document.activeElement;
      this.win.hidden = false;
      this.rebuildFromEntries();
      this.scrollBottom();
    }
  }

  /** 隐藏浮窗并归还焦点。 */
  hide() {
    if (this.win && !this.win.hidden) {
      this.win.hidden = true;
      const pf = this.prevFocus;
      this.prevFocus = null;
      if (pf && pf.isConnected && typeof pf.focus === 'function') {
        try {
          pf.focus();
        } catch (e) {
          /* 元素不可聚焦则放弃归还 */
        }
      }
    }
  }

  /** 切换显隐，返回切换后的可见态。 */
  toggle() {
    if (!this.win) this.mount();
    const show = !this.isOpen();
    if (show) this.show();
    else this.hide();
    return show;
  }

  scrollBottom() {
    if (this.list) this.list.scrollTop = this.list.scrollHeight;
  }

  /** 写入空列表占位并复位展示索引（不清 pending；keepOnce 保留当日终态去重集合）。 */
  resetListArea(keepOnce = false) {
    if (!this.list) return;
    this.list.innerHTML = '<div class="pc-logempty">暂无行为日志</div>';
    this.emptyEl = this.list.querySelector('.pc-logempty');
    this.logRows.clear();
    this.onceRows.clear();
    if (!keepOnce) this.onceShown.clear();
    this.updateCount();
  }

  /** 日志区逻辑条数：连续同键合并行按重复计数累计（用于条数展示）。 */
  logEntryCount() {
    if (!this.list) return 0;
    let n = 0;
    for (const row of this.list.querySelectorAll(ROW_SEL)) {
      const meta = this.rowMeta.get(row);
      n += meta && meta.count > 1 ? meta.count : 1;
    }
    return n;
  }

  updateCount() {
    const el = this.win && this.win.querySelector('#pc-log-sum');
    if (!el || !this.list) return;
    el.textContent = `${this.logEntryCount()} 条`;
  }

  /** 标签列文案：优先事件自带 label，其次菜单中文名，最后 feature id。 */
  labelOf(ev) {
    if (ev.label) return ev.label;
    const menuLabel = findMenuLabel(ev.feature);
    if (menuLabel) return menuLabel;
    if (ev.feature === 'system') return '系统';
    return ev.feature || '系统';
  }

  /** 把一条行为日志落到日志区 DOM（重复合并 / 终态去重 / 超限裁剪）。 */
  renderLogEvent(ev) {
    if (!this.list || !ev || !ev.text) return;
    const ts = ev.ts || Date.now();
    const d = new Date(ts);
    const pad2 = (n) => String(n).padStart(2, '0');
    const timeText = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    const day = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    if (day !== this.onceDay) {
      this.onceDay = day;
      this.onceShown.clear();
    }
    const tone = ev.tone || 'notice';
    const mod = this.labelOf(ev);
    const msg = ev.text;
    const key = ev.once
      ? `once:${ev.onceKey || ev.key || `${mod}|${msg}`}`
      : ev.key || `${tone}|${mod}|${msg}`;
    if (ev.once) {
      if (this.onceShown.has(key)) return;
      this.onceShown.add(key);
    }
    if (this.emptyEl) {
      this.emptyEl.remove();
      this.emptyEl = null;
    }
    const prev = this.logRows.get(key);
    if (!ev.once && prev && prev.row.isConnected) {
      prev.count++;
      prev.time.textContent = timeText;
      prev.msg.textContent = `${msg}（重复 ${prev.count} 次）`;
      const meta = this.rowMeta.get(prev.row);
      if (meta) meta.count = prev.count;
      this.list.appendChild(prev.row);
      this.updateCount();
      return;
    }
    if (ev.once) {
      const old = this.onceRows.get(key);
      if (old && old.isConnected) old.remove();
    }
    const row = document.createElement('div');
    row.className = `pc-logrow tone-${tone}`;
    const time = document.createElement('span');
    time.className = 'pc-logtime';
    time.textContent = timeText;
    const modEl = document.createElement('span');
    modEl.className = 'pc-logmod';
    modEl.textContent = mod;
    const msgEl = document.createElement('span');
    msgEl.className = 'pc-logmsg';
    msgEl.textContent = msg;
    row.append(time, modEl, msgEl);
    this.list.appendChild(row);
    this.rowKeys.set(row, key);
    this.rowMeta.set(row, {
      tone,
      count: 1,
    });
    if (ev.once) {
      this.onceRows.set(key, row);
    } else {
      this.logRows.set(key, { row, time, msg: msgEl, count: 1 });
    }
    while (this.list.querySelectorAll(ROW_SEL).length > LOG_MAX_ROWS) {
      const first = this.list.querySelector(ROW_SEL);
      if (!first) break;
      first.remove();
      const k = this.rowKeys.get(first);
      if (k == null) continue;
      const entry = this.logRows.get(k);
      if (entry && entry.row === first) this.logRows.delete(k);
      if (this.onceRows.get(k) === first) this.onceRows.delete(k);
    }
    this.updateCount();
  }

  /** 从行为日志真源整表重建（打开浮窗/恢复/清空后调用）。 */
  rebuildFromEntries() {
    if (!this.list) return;
    this.pending.length = 0;
    this.onceDay = '';
    this.resetListArea(false);
    for (const ev of getBehaviorLogEntries()) {
      this.renderLogEvent(ev);
    }
    this.updateCount();
  }

  /** 渲染帧内积压事件，末尾只做一次滚动到底。 */
  flushLogsNow() {
    if (!this.pending.length || !this.list) return;
    const batch = this.pending.splice(0, this.pending.length);
    for (const ev of batch) this.renderLogEvent(ev);
    this.updateCount();
    this.scrollBottom();
  }
}

/** @type {RunLogOverlay|null} */
let instance = null;

/**
 * 取（必要时创建）行为日志浮窗单例（不挂载 DOM）。
 * @returns {RunLogOverlay}
 */
export function getRunLogOverlay() {
  if (!instance) instance = new RunLogOverlay();
  return instance;
}

/**
 * 挂载行为日志浮窗单例（幂等）。
 * @returns {RunLogOverlay}
 */
export function mountRunLogOverlay() {
  const o = getRunLogOverlay();
  o.mount();
  return o;
}
