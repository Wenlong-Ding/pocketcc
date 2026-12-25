// 移动端自绘 <select> 回归：轻点 touchstart 打开菜单后，兼容 mousedown 不得再 toggle 关掉菜单；
// 同时锁住宿主上的非 passive touchstart 监听（Blink 只认 light DOM 路径上的非 passive 监听，
// 缺失时 shadowRoot 内 touchstart 会以 cancelable=false 抵达，preventDefault 失效并补发兼容 mousedown）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** 记录监听器的极简事件总线 */
function listen(map, type, fn, opts) {
  if (!map.has(type)) map.set(type, []);
  map.get(type).push({ fn, opts: opts || {} });
}

function makeEvent(type, target, extra = {}) {
  return {
    type,
    target,
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopImmediatePropagation() {
      this.stopped = true;
    },
    ...extra,
  };
}

test('移动端 select：轻点打开后兼容 mousedown 不关闭菜单，真实鼠标仍可开合与选中', async () => {
  const rootListeners = new Map();
  const hostListeners = new Map();
  const docListeners = new Map();

  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      attrs: {},
      children: [],
      events: [],
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
      },
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      getAttribute(k) {
        return k in this.attrs ? this.attrs[k] : null;
      },
      removeAttribute(k) {
        delete this.attrs[k];
      },
      contains(node) {
        return node === this || this.children.includes(node);
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(type, fn) {
        if (!this.handlers) this.handlers = new Map();
        listen(this.handlers, type, fn);
      },
      remove() {
        this.removed = true;
      },
      querySelector(sel) {
        if (sel === '.pcc-mitem[data-on="1"]') {
          return (
            this.children.find((c) => c.className === 'pcc-mitem' && c.attrs['data-on'] === '1') ||
            null
          );
        }
        return null;
      },
      offsetWidth: 180,
      offsetHeight: 120,
      scrollIntoView() {},
    };
    return el;
  };

  const root = {
    host: null,
    nodes: [],
    addEventListener(type, fn, opts) {
      listen(rootListeners, type, fn, opts);
    },
    appendChild(node) {
      this.nodes.push(node);
      return node;
    },
    querySelector(sel) {
      if (sel.includes('data-pcc-select-menu-css')) {
        return this.nodes.find((n) => n.attrs && n.attrs['data-pcc-select-menu-css']) || null;
      }
      return null;
    },
  };
  const host = {
    shadowRoot: root,
    style: { setProperty() {} },
    addEventListener(type, fn, opts) {
      listen(hostListeners, type, fn, opts);
    },
  };
  root.host = host;

  const options = [
    { tagName: 'OPTION', value: 'a', textContent: 'A', disabled: false },
    { tagName: 'OPTION', value: 'b', textContent: 'B', disabled: false },
    { tagName: 'OPTION', value: 'c', textContent: 'C', disabled: false },
  ];
  const sel = {
    tagName: 'SELECT',
    value: 'a',
    disabled: false,
    multiple: false,
    options,
    children: options,
    events: [],
    closest(selector) {
      return selector === 'select' ? sel : null;
    },
    getRootNode() {
      return root;
    },
    getBoundingClientRect() {
      return { left: 20, top: 100, width: 120, height: 30, right: 140, bottom: 130 };
    },
    dispatchEvent(ev) {
      this.events.push(ev);
    },
  };

  globalThis.window = {
    innerWidth: 360,
    innerHeight: 640,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false }),
  };
  globalThis.document = {
    body: {},
    getElementById: (id) => (id === 'pocketcc-host' ? host : null),
    createElement: (tag) => makeEl(tag),
    addEventListener(type, fn, opts) {
      listen(docListeners, type, fn, opts);
    },
  };
  globalThis.localStorage = { getItem: () => null };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };

  const { installMobileTouchUI } = await import('../../../extension/src/core/mobile-touch.js');
  const ui = installMobileTouchUI({});

  const fire = (type, target, extra = {}) => {
    const ev = makeEvent(type, target, extra);
    for (const { fn } of rootListeners.get(type) || []) fn(ev);
    return ev;
  };

  assert.ok(
    (hostListeners.get('touchstart') || []).some((l) => l.opts.passive === false),
    '宿主上必须有非 passive touchstart 监听，ShadowRoot 内的 preventDefault 才能生效',
  );

  const start = fire('touchstart', sel);
  assert.equal(start.defaultPrevented, true, 'touchstart 必须阻止默认行为');
  assert.equal(start.stopped, true, '拦截后不再把触摸漏给游戏/系统 select');
  assert.equal(ui.isMenuOpen(), true, '轻点应打开自绘菜单');

  fire('touchend', sel);
  const compat = fire('mousedown', sel);
  assert.equal(compat.defaultPrevented, true, '兼容 mousedown 仍要拦掉系统弹窗默认行为');
  assert.equal(ui.isMenuOpen(), true, '兼容 mousedown 不得把刚打开的菜单 toggle 关掉');

  // 后续真实鼠标 mousedown 不应被去重窗口吞掉：同 select 再点一次应收起
  const real = fire('mousedown', sel);
  assert.equal(ui.isMenuOpen(), false, '同一 select 再次真实按下应正常收起');
  assert.equal(real.defaultPrevented, true);

  // 即使没有 touchend（某些 WebView 只带 firesTouchEvents 标记）也不能二次关闭
  fire('touchstart', sel);
  assert.equal(ui.isMenuOpen(), true);
  const marked = fire('mousedown', sel, { sourceCapabilities: { firesTouchEvents: true } });
  assert.equal(marked.defaultPrevented, true);
  assert.equal(ui.isMenuOpen(), true, 'firesTouchEvents 的 mousedown 必须忽略 toggle');
  fire('mousedown', sel, { sourceCapabilities: { firesTouchEvents: false } });
  assert.equal(ui.isMenuOpen(), false);

  // 打开后点菜单项仍能回写值并派发 change
  fire('touchstart', sel);
  const menu = root.nodes.filter((n) => n.attrs && n.attrs['data-pcc-select-menu'] === '1').at(-1);
  assert.ok(menu, '菜单应挂到 select 所在 shadowRoot');
  const itemB = menu.children[1];
  const click = itemB.handlers.get('click')[0];
  click.fn();
  assert.equal(sel.value, 'b', '点选菜单项应写入新值');
  assert.equal(sel.events.length, 1);
  assert.equal(sel.events[0].type, 'change');
  assert.equal(ui.isMenuOpen(), false, '选中后菜单收起');
});
