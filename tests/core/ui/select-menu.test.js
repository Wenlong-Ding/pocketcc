// PC 自绘下拉回归：原生 <select> 弹层改走面板主题弹层（深/浅 token 跟随），
// 鼠标 mousedown 打开且不二次关闭，键盘 ↑↓/Home/End 跳过 disabled，
// Enter 写值派发 change，Escape/Tab 收起，option/optgroup 结构保持。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    stopImmediatePropagation() {
      this.stopped = true;
    },
    ...extra,
  };
}

function makeEl(tag) {
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    attrs: {},
    children: [],
    handlers: new Map(),
    removed: false,
    style: {
      setProperty(k, v) {
        this[k] = v;
      },
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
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
      listen(this.handlers, type, fn);
    },
    remove() {
      this.removed = true;
    },
    querySelector() {
      return null;
    },
    offsetWidth: 180,
    offsetHeight: 120,
    scrollIntoView() {},
  };
  return el;
}

const DARK_TOKENS = {
  '--pc-surf-pop': 'rgba(24,30,42,.985)',
  '--pc-fg': '#e8eef7',
  '--pc-muted': '#8b97a8',
  '--pc-title': '#cfe8ff',
  '--pc-pop-on-bg': 'rgba(90,160,255,.24)',
  '--pc-pop-hover-bg': 'rgba(120,180,255,.18)',
  '--pc-w': '255,255,255',
  '--pc-pop-shadow': '0 10px 36px rgba(0,0,0,.55)',
};

const LIGHT_TOKENS = {
  '--pc-surf-pop': '#f6f9fd',
  '--pc-fg': '#12233b',
  '--pc-muted': '#5d6c82',
  '--pc-title': '#1a6fd0',
  '--pc-pop-on-bg': 'rgba(26,111,208,.14)',
  '--pc-pop-hover-bg': 'rgba(26,111,208,.08)',
  '--pc-w': '18,35,59',
  '--pc-pop-shadow': '0 10px 30px rgba(23,37,58,.22)',
};

function setup() {
  const rootListeners = new Map();
  const hostListeners = new Map();
  const docListeners = new Map();
  const winListeners = new Map();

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

  const panel = {
    attrs: { 'data-theme': 'dark' },
    closest() {
      return null;
    },
  };

  const option = (value, text, disabled = false) => ({
    tagName: 'OPTION',
    value,
    textContent: text,
    disabled,
  });
  const options = [
    option('a', '战斗 1'),
    option('b', '战斗 2'),
    {
      tagName: 'OPTGROUP',
      label: '海军',
      children: [option('c', '战斗 3'), option('d', '战斗 4', true), option('e', '战斗 5')],
    },
  ];

  const sel = {
    tagName: 'SELECT',
    value: 'a',
    disabled: false,
    multiple: false,
    events: [],
    focused: false,
    options: options.flatMap((o) => (o.tagName === 'OPTGROUP' ? o.children : [o])),
    children: options,
    closest(selector) {
      if (selector === 'select') return sel;
      if (selector === '.pc-panel') return panel;
      return null;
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
    focus() {
      this.focused = true;
    },
  };

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      listen(winListeners, type, fn);
    },
    removeEventListener() {},
    matchMedia: () => ({ matches: false }),
    getComputedStyle(el) {
      if (el === panel) {
        const tokens = panel.attrs['data-theme'] === 'light' ? LIGHT_TOKENS : DARK_TOKENS;
        return { getPropertyValue: (name) => tokens[name] || '' };
      }
      if (el === sel) {
        return {
          getPropertyValue: () => '',
          fontSize: '13px',
          fontFamily: '"Segoe UI", sans-serif',
        };
      }
      return { getPropertyValue: () => '' };
    },
  };
  globalThis.document = {
    body: {},
    head: makeEl('head'),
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

  const fire = (type, target, extra = {}) => {
    const ev = makeEvent(type, target, extra);
    for (const { fn } of rootListeners.get(type) || []) fn(ev);
    return ev;
  };
  const itemsOf = (menu) => menu.children.filter((c) => c.className === 'pcc-mitem');

  return { root, host, panel, sel, fire, itemsOf, rootListeners, hostListeners };
}

test('PC 自绘下拉：跟随面板深/浅主题，支持鼠标与键盘完整操作', async () => {
  const { root, panel, sel, fire, itemsOf } = setup();
  const { installSelectDropdown, isSelectMenuOpen, closeSelectMenu } =
    await import('../../../extension/src/core/select-menu.js');
  installSelectDropdown(root);

  // 鼠标按下：拦系统弹窗、聚焦 select、打开主题弹层
  const down = fire('mousedown', sel);
  assert.equal(down.defaultPrevented, true);
  assert.equal(down.stopped, true);
  assert.equal(sel.focused, true, '鼠标按下后应聚焦 select，键盘导航立即可用');
  assert.equal(isSelectMenuOpen(), true);

  const menu = root.nodes.at(-1);
  assert.equal(menu.attrs['data-pcc-select-menu'], '1');
  assert.equal(menu.attrs.role, 'listbox');
  assert.equal(menu.style['--u'], '1.000');
  assert.equal(menu.style['--fs-fl'], '13px');
  assert.equal(menu.style['--pcm-font'], '"Segoe UI", sans-serif');
  assert.equal(
    menu.style['--pcm-bg'],
    DARK_TOKENS['--pc-surf-pop'],
    '深色弹层底色取 --pc-surf-pop',
  );
  assert.equal(menu.style['--pcm-fg'], DARK_TOKENS['--pc-fg']);
  assert.equal(menu.style['--pcm-muted'], DARK_TOKENS['--pc-muted']);
  assert.equal(menu.style['--pcm-on-fg'], DARK_TOKENS['--pc-title']);
  assert.equal(menu.style['--pcm-on-bg'], DARK_TOKENS['--pc-pop-on-bg']);
  assert.equal(menu.style['--pcm-hover-bg'], DARK_TOKENS['--pc-pop-hover-bg']);
  assert.equal(menu.style['--pcm-w'], DARK_TOKENS['--pc-w']);
  assert.equal(menu.style['--pcm-shadow'], DARK_TOKENS['--pc-pop-shadow']);

  const items = itemsOf(menu);
  const groups = menu.children.filter((c) => c.className === 'pcc-mgroup');
  assert.equal(items.length, 5, 'optgroup 内选项应展平为可选项');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].textContent, '海军');
  assert.equal(groups[0].attrs.role, 'presentation');
  assert.ok(items.every((el) => el.attrs.role === 'option'));
  assert.equal(items[0].attrs['data-on'], '1');
  assert.equal(items[0].attrs['aria-selected'], 'true');
  assert.equal(items[0].attrs['data-act'], '1', '打开时高亮当前选中项');
  assert.equal(items[3].attrs['aria-disabled'], '1');
  assert.equal(items[3].handlers.get('click'), undefined, 'disabled 项不绑定点击');

  // 键盘导航跳过 disabled 项并可首尾循环
  fire('keydown', sel, { key: 'ArrowDown' });
  assert.equal(items[1].attrs['data-act'], '1');
  fire('keydown', sel, { key: 'ArrowDown' });
  assert.equal(items[2].attrs['data-act'], '1');
  fire('keydown', sel, { key: 'ArrowDown' });
  assert.equal(items[4].attrs['data-act'], '1', 'ArrowDown 跳过 disabled 的战斗 4');
  fire('keydown', sel, { key: 'ArrowDown' });
  assert.equal(items[0].attrs['data-act'], '1', '末项继续 ArrowDown 回到首项');
  fire('keydown', sel, { key: 'ArrowUp' });
  assert.equal(items[4].attrs['data-act'], '1', '首项 ArrowUp 回到末项可用项');
  fire('keydown', sel, { key: 'Home' });
  assert.equal(items[0].attrs['data-act'], '1');
  fire('keydown', sel, { key: 'End' });
  assert.equal(items[4].attrs['data-act'], '1');

  // 其余按键只拦冒泡不下发给游戏
  const other = fire('keydown', sel, { key: 'a' });
  assert.equal(other.defaultPrevented, false);
  assert.equal(other.stopped, true);
  assert.equal(isSelectMenuOpen(), true);

  // Enter 确认：写值、派发 change、收起
  fire('keydown', sel, { key: 'Home' });
  fire('keydown', sel, { key: 'ArrowDown' });
  const enter = fire('keydown', sel, { key: 'Enter' });
  assert.equal(enter.defaultPrevented, true);
  assert.equal(sel.value, 'b');
  assert.equal(sel.events.length, 1);
  assert.equal(sel.events[0].type, 'change');
  assert.equal(isSelectMenuOpen(), false);
  assert.equal(menu.removed, true);

  // 键盘打开：初始高亮当前值；Esc 收起不改值；Tab 收起且不拦默认聚焦
  const openKey = fire('keydown', sel, { key: 'ArrowDown' });
  assert.equal(openKey.defaultPrevented, true);
  assert.equal(isSelectMenuOpen(), true);
  const menu2 = root.nodes.at(-1);
  const items2 = itemsOf(menu2);
  assert.equal(items2[1].attrs['data-on'], '1');
  assert.equal(items2[1].attrs['data-act'], '1');
  const esc = fire('keydown', sel, { key: 'Escape' });
  assert.equal(esc.defaultPrevented, true);
  assert.equal(isSelectMenuOpen(), false);
  assert.equal(sel.value, 'b');
  fire('keydown', sel, { key: 'ArrowDown' });
  assert.equal(isSelectMenuOpen(), true);
  const tab = fire('keydown', sel, { key: 'Tab' });
  assert.equal(tab.defaultPrevented, false);
  assert.equal(isSelectMenuOpen(), false);

  // 浅色主题即时跟随同一套 token
  panel.attrs['data-theme'] = 'light';
  fire('mousedown', sel);
  const menuLight = root.nodes.at(-1);
  assert.equal(menuLight.style['--pcm-bg'], LIGHT_TOKENS['--pc-surf-pop']);
  assert.equal(menuLight.style['--pcm-fg'], LIGHT_TOKENS['--pc-fg']);
  assert.equal(menuLight.style['--pcm-on-fg'], LIGHT_TOKENS['--pc-title']);
  assert.equal(menuLight.style['--pcm-on-bg'], LIGHT_TOKENS['--pc-pop-on-bg']);
  assert.equal(menuLight.style['--pcm-hover-bg'], LIGHT_TOKENS['--pc-pop-hover-bg']);
  assert.equal(menuLight.style['--pcm-w'], LIGHT_TOKENS['--pc-w']);
  assert.equal(menuLight.style['--pcm-shadow'], LIGHT_TOKENS['--pc-pop-shadow']);

  // 点击选项：写值派发 change 并收起
  const itemsLight = itemsOf(menuLight);
  itemsLight[4].handlers.get('click')[0].fn();
  assert.equal(sel.value, 'e');
  assert.equal(sel.events.length, 2);
  assert.equal(sel.events[1].type, 'change');
  assert.equal(isSelectMenuOpen(), false);

  // 同一 select 再按一次可正常开合；选中值未变化不重复派发 change
  fire('mousedown', sel);
  assert.equal(isSelectMenuOpen(), true);
  fire('mousedown', sel);
  assert.equal(isSelectMenuOpen(), false);
  fire('mousedown', sel);
  const current = itemsOf(root.nodes.at(-1));
  current[4].handlers.get('click')[0].fn();
  assert.equal(sel.events.length, 2, '值未变化不派发 change');

  // closeSelectMenu 幂等
  fire('mousedown', sel);
  assert.equal(isSelectMenuOpen(), true);
  closeSelectMenu();
  assert.equal(isSelectMenuOpen(), false);
  closeSelectMenu();
});

test('PC 自绘下拉：弹层样式与面板 token 契约', () => {
  const css = readFileSync(
    new URL('../../../extension/src/core/ui/panel-css.js', import.meta.url),
    'utf8',
  );
  assert.ok(css.includes('--pc-pop-on-bg:rgba(90,160,255,.24);'));
  assert.ok(css.includes('--pc-pop-hover-bg:rgba(120,180,255,.18);'));
  assert.ok(css.includes('--pc-pop-shadow:0 10px 36px rgba(0,0,0,.55);'));
  assert.ok(css.includes('--pc-pop-on-bg:rgba(26,111,208,.14);'));
  assert.ok(css.includes('--pc-pop-hover-bg:rgba(26,111,208,.08);'));
  assert.ok(css.includes('--pc-pop-shadow:0 10px 30px rgba(23,37,58,.22);'));
  assert.ok(!css.includes('.pc-mmtx-sel option'), '旧的 option 原生弹层补丁已移除');

  const src = readFileSync(
    new URL('../../../extension/src/core/select-menu.js', import.meta.url),
    'utf8',
  );
  assert.ok(!/background:\s*#fff\b/.test(src), '自绘下拉不再写死浅色底，统一走 --pcm-* token');
  assert.ok(!/color:\s*#0f172a\b/.test(src), '自绘下拉不再写死深色字');
  assert.ok(!/background:\s*#eef5ff\b/.test(src), '自绘下拉不再写死浅色选中底');
});
