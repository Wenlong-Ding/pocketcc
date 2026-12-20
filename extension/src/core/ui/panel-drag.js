// 面板标题栏拖动：按住标题栏空白/标题区移动面板，按钮等交互控件不拦截。
// 提供 anchor 回调时读写视觉锚点（panelAnchor），transform:scale 的换算由回调负责；
// 未提供时退回 left/top + .pc-panel-moved 模式（通用后备，供独立调用/单测使用）。
import { clampPanelPos } from './icon-pos.js';

/** 鼠标起拖阈值（px）：低于此值只当点按标题栏，避免轻微手抖把面板从居中切成已移动态 */
const DRAG_SLOP_PX = 3;
/** 触控起拖阈值（px）：与浮动图标拖拽阈值一致，吸收手指点按抖动 */
const TOUCH_DRAG_SLOP_PX = 8;

/**
 * @typedef {{ x: number, y: number }} PanelPoint
 * @typedef {{
 *   viewport: () => { x: number, y: number, w: number, h: number },
 *   anchor?: {
 *     read: () => (PanelPoint | null),
 *     write: (pos: PanelPoint) => void,
 *     zoom?: () => number,
 *   },
 * }} PanelDragOptions
 */

/**
 * 给面板绑定标题栏拖动。
 * @param {HTMLElement} panel 面板根
 * @param {PanelDragOptions} opts viewport=可视视口取值器；anchor 缺省走桌面 left/top 模式，提供则走视觉锚点模式
 * @returns {{ apply: () => void, moved: () => boolean }} apply：视口/尺寸变化时按已拖动位置重新钳制；moved：是否手动拖动过
 */
export function installPanelDrag(panel, opts) {
  const anchor = opts.anchor || null;
  /** @type {?PanelPoint} 桌面模式：拖动后的布局左上角（锚点模式以 anchor.read 为准） */
  let movedPos = null;
  /** 是否发生过拖动（据此不再随图标回锚） */
  let hasMoved = false;
  /** @type {?{pid:number, sx:number, sy:number, ox:number, oy:number, slop:number, moved:boolean}} */
  let drag = null;

  /**
   * 用当前可视视口钳制视觉坐标；锚点模式按 panel 的 transform 缩放把布局尺寸还原成视觉尺寸。
   * @param {PanelPoint} pos 期望视觉左上角
   * @returns {PanelPoint}
   */
  function clampCurrent(pos) {
    const zoom = anchor && anchor.zoom ? anchor.zoom() || 1 : 1;
    const w = panel.offsetWidth * zoom;
    const h = panel.offsetHeight * zoom;
    if (!w || !h) return pos;
    return clampPanelPos(pos, { w, h }, opts.viewport());
  }

  /**
   * 落位：无 anchor 时写 left/top 并切 moved 态；有 anchor 时交给调用方写视觉锚点（含 scale 换算）。
   * @param {PanelPoint} pos 视觉坐标
   * @returns {void}
   */
  function setMovedPos(pos) {
    if (anchor) {
      anchor.write(pos);
      return;
    }
    movedPos = pos;
    panel.style.left = `${pos.x}px`;
    panel.style.top = `${pos.y}px`;
    panel.classList.add('pc-panel-moved');
  }

  function apply() {
    if (!hasMoved || panel.hidden) return;
    const cur = anchor ? anchor.read() : movedPos;
    if (!cur) return;
    setMovedPos(clampCurrent(cur));
  }

  const titlebar = panel.querySelector('.pc-titlebar');
  if (!titlebar) return { apply, moved: () => hasMoved };

  titlebar.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0 || e.isPrimary === false) return;
    const target = /** @type {?Element} */ (e.target);
    if (
      target &&
      typeof target.closest === 'function' &&
      target.closest('button, a, input, select, textarea, [role="button"]')
    )
      return;
    const a = anchor && anchor.read();
    const rect = panel.getBoundingClientRect();
    const start = a || { x: rect.left, y: rect.top };
    drag = {
      pid: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      ox: start.x,
      oy: start.y,
      slop: e.pointerType === 'mouse' ? DRAG_SLOP_PX : TOUCH_DRAG_SLOP_PX,
      moved: false,
    };
    try {
      titlebar.setPointerCapture(e.pointerId);
    } catch {
      /* 合成事件或旧浏览器可能不支持捕获，仍可依赖冒泡内的 move/up */
    }
    e.preventDefault();
  });

  titlebar.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < drag.slop) return;
    if (!drag.moved) {
      drag.moved = true;
      hasMoved = true;
      panel.classList.add('pc-panel-dragging');
    }
    setMovedPos(clampCurrent({ x: drag.ox + dx, y: drag.oy + dy }));
  });

  const endDrag = (e) => {
    if (!drag || (e && e.pointerId !== drag.pid)) return;
    const pid = drag.pid;
    drag = null;
    panel.classList.remove('pc-panel-dragging');
    try {
      titlebar.releasePointerCapture(pid);
    } catch {
      /* 捕获可能已被系统释放 */
    }
  };
  titlebar.addEventListener('pointerup', endDrag);
  titlebar.addEventListener('pointercancel', endDrag);
  titlebar.addEventListener('lostpointercapture', endDrag);

  return { apply, moved: () => hasMoved };
}
