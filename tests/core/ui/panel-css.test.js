// 面板样式表完整性单测：注释必须规范闭合、字号刻度变量必须有定义、引用不得悬空。
// 背景：注释里写 `--pc-fs-s*/--pc-fs-l*` 时，中间的 `*/` 会提前闭合 CSS 注释，剩余文本
// （`--pc-fs-l* 派生…`）以 `--` 起头被当成一条自定义属性名，把紧随其后的 `--pc-fs:clamp(…)`
// 整条吞进伪声明 → `--pc-fs` 未定义 → 全面板 font-size:var(--pc-fs) 回落 16px（大小屏都一样大）。
// 检测口径：按 CSS 规范扫描注释（遇到 `/*` 跳到最近的 `*/`），剥完若还残留 `/*` 或 `*/`，
// 就说明某条注释被内层 `*/` 提前截断，后续垃圾文本被当成了代码。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { PANEL_CSS } = await import('../../../extension/src/core/ui/panel-css.js');
const { PANEL_W } = await import('../../../extension/src/core/ui/consts.js');

/**
 * 按 CSS 规范剥注释：每条注释截止到最近的一个注释结束符（星号斜线），不支持嵌套。
 * @param {string} css 原始样式文本
 * @returns {string} 去掉注释后的代码文本（注释处留一个空格，避免前后 token 粘连）
 */
function stripComments(css) {
  let out = '';
  let i = 0;
  for (;;) {
    const start = css.indexOf('/*', i);
    if (start < 0) return out + css.slice(i);
    out += css.slice(i, start);
    const end = css.indexOf('*/', start + 2);
    if (end < 0) return out + css.slice(start);
    out += ' ';
    i = end + 2;
  }
}

/** 剥注释后的纯代码，供后续断言复用 @type {string} */
const code = stripComments(PANEL_CSS);

test('注释规范闭合：剥注释后不残留 /* 或 */', () => {
  assert.ok(!code.includes('/*'), '存在未闭合的 /*（注释被内层 */ 截断后垃圾入代码）');
  assert.ok(!code.includes('*/'), '存在孤立的 */（注释被提前闭合，后续文本被当成了代码）');
  // 数量配平：残留不带结束符的截断注释也能被这里抓住
  const opens = (PANEL_CSS.match(/\/\*/g) || []).length;
  const closes = (PANEL_CSS.match(/\*\//g) || []).length;
  assert.equal(opens, closes, `注释开闭数量不配平：/* ${opens} 个 / */ ${closes} 个`);
});

test('大括号配平', () => {
  const open = (code.match(/\{/g) || []).length;
  const close = (code.match(/\}/g) || []).length;
  assert.equal(open, close, `CSS 大括号不配平：{ ${open} 个 / } ${close} 个`);
});

test('--pc-fs 基准字号有定义，且是 12–13px 的流体刻度', () => {
  const def = code.match(
    /--pc-fs:\s*clamp\(\s*([\d.]+)px\s*,\s*calc\(([\d.]+)px \+ ([\d.]+)vw\)\s*,\s*([\d.]+)px\s*\)/,
  );
  assert.ok(def, '缺少 --pc-fs:clamp(min, calc(base + kvw), max) 定义');
  const [, min, base, slope, max] = def.map(Number);
  assert.ok(min >= 11 && max <= 14, `字号上下限落在 11–14px 之外：${min}–${max}px`);
  assert.ok(min < max && slope > 0, '缺少流体段：vw 系数必须为正且上限大于下限');
  // 下限所在视口 ≤400px、上限所在视口 ≈500px：手机更小、桌面回到原字号
  const hitMinVw = (min - base) / slope;
  const hitMaxVw = (max - base) / slope;
  assert.ok(hitMinVw <= 400, `12px 下限要覆盖到 400px 窄屏，当前在 ${hitMinVw}px 才触底`);
  assert.ok(hitMaxVw <= PANEL_W, `上限要在面板定宽 ${PANEL_W} 内触顶，当前在 ${hitMaxVw}px 才触顶`);
  assert.ok(code.includes('font-size:var(--pc-fs)'), '.pc-panel 未以 --pc-fs 作为基准字号');
});

test('所有 var(--pc-fs…) 引用都能解析到定义', () => {
  const defs = new Set((code.match(/--pc-fs[\w-]*\s*:/g) || []).map((s) => s.replace(/\s*:$/, '')));
  const refs = new Set((code.match(/var\((--pc-fs[\w-]*)/g) || []).map((s) => s.slice(4)));
  assert.ok(refs.size > 0, '样式表里没有引用任何 --pc-fs 刻度变量');
  const missing = [...refs].filter((r) => !defs.has(r));
  assert.deepEqual(missing, [], `引用了未定义的刻度变量：${missing.join(', ')}`);
});

test('sortlist 行体不拦手势：touch-action/cursor:grab 只在拖拽手柄上', () => {
  // 整行设 touch-action:none 会让触摸设备上任何从行体开始的纵向拖动都被浏览器吞掉（面板无法滚动）
  const rowRule = code.match(/\.pc-srow\{[^}]*\}/);
  assert.ok(rowRule, '缺少 .pc-srow 规则');
  assert.ok(
    !/touch-action/.test(rowRule[0]),
    '.pc-srow 不得设置 touch-action（会卡死触摸纵向滚动）',
  );
  assert.ok(
    !/cursor:\s*grab/.test(rowRule[0]),
    '.pc-srow 不得设置 grab 光标（整行可拖会误导拖拽区域）',
  );
  const handleRule = code.match(/\.pc-shandle\{[^}]*\}/);
  assert.ok(handleRule, '缺少 .pc-shandle 规则');
  assert.ok(
    /touch-action:\s*none/.test(handleRule[0]),
    '.pc-shandle 需要 touch-action:none 才能稳定拿到 pointermove',
  );
});

test('聊天窗口快捷切换多选与时间戳格式下拉等宽（收窄到同一固定宽度）', () => {
  const msel = code.match(/\.pc-panel \.ms-mselrow > \.pc-msel\{[^}]*\}/);
  const sel = code.match(/\.pc-panel \.ms-chatcard \.pc-row select\.ms-chatsel\{[^}]*\}/);
  assert.ok(msel, '缺少 .ms-mselrow > .pc-msel 规则');
  assert.ok(sel, '缺少 .ms-chatcard select.ms-chatsel 规则');
  const widthOf = (rule) => {
    const m = rule.match(/(?:^|[;{])width:(\d+)px/);
    return m ? Number(m[1]) : NaN;
  };
  const wm = widthOf(msel[0]);
  const ws = widthOf(sel[0]);
  assert.ok(wm >= 100 && wm <= 130, `快捷切换下拉宽度应收窄到 100–130px，当前 ${wm}`);
  assert.equal(wm, ws, '快捷切换多选与时间戳格式下拉必须等宽');
  assert.ok(
    /flex:0 0 \d+px/.test(msel[0]) && /flex:0 0 \d+px/.test(sel[0]),
    '两枚下拉都不参与 flex 拉伸，保证窄屏右缘对齐且等宽',
  );
});

test('统一控件规则：token 齐全，基础选择器覆盖原生控件与伪下拉', () => {
  const tokenDefs = code.match(/--pc-ctl-[\w-]+\s*:/g) || [];
  assert.ok(tokenDefs.length >= 12, `统一控件 token 少于 12 个：${tokenDefs.length}`);
  const baseStart = code.indexOf('.pc-panel :where(input:not([type="checkbox"])');
  assert.ok(baseStart >= 0, '缺少统一控件基础规则');
  const base = code.slice(baseStart, code.indexOf('}', baseStart) + 1);
  for (const sel of [
    'input:not([type="checkbox"])',
    'select',
    'textarea',
    '.pc-msel-btn',
    '.pc-frkbtn',
    '.pc-udisp',
  ]) {
    assert.ok(base.includes(sel), `统一控件基础规则缺少 ${sel}`);
  }
  assert.ok(
    /height:calc\(var\(--pc-ctl-fs\) \* var\(--pc-ctl-lh\) \+ var\(--pc-ctl-py\) \* 2 \+ 2px\)/.test(
      base,
    ),
    '控件高度必须由 --pc-ctl-fs/lh/py 计算，不得写死 px',
  );
  assert.ok(/font-size:var\(--pc-ctl-fs\)/.test(base), '统一控件字号应走 --pc-ctl-fs');
  assert.ok(
    /border:1px solid var\(--pc-ctl-border\)/.test(base),
    '统一控件边框应走 --pc-ctl-border',
  );
  assert.ok(/background:var\(--pc-ctl-bg\)/.test(base), '统一控件背景应走 --pc-ctl-bg');
  assert.ok(/color:var\(--pc-ctl-fg\)/.test(base), '统一控件前景应走 --pc-ctl-fg');
  assert.ok(/padding:0 var\(--pc-ctl-px\)/.test(base), '统一控件内边距应走 --pc-ctl-px');
  assert.ok(
    code.includes('--pc-ctl-fs:var(--pc-fs)'),
    '--pc-ctl-fs 必须跟随面板流体字号 --pc-fs，不得写死 px',
  );
});

test('各上下文控件只保留布局与 token 覆盖，不重复视觉声明或写死高度', () => {
  const visual =
    /(?:^|[;{])(?:border|border-color|border-radius|background|color|font|font-size|line-height|padding):/;
  for (const sel of [
    '.pc-panel .pc-dashlvl',
    '.pc-panel .ms-portin',
    '.pc-dgroupsel',
    '.pc-dhkinput',
    '.pc-dgtitle',
    '.pc-dtarget',
    '.pc-panel .pc-msel-btn',
    '.pc-udisp',
  ]) {
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rules = code.match(new RegExp(escaped + '\\{[^}]*\\}', 'g')) || [];
    for (const rule of rules) {
      assert.ok(!visual.test(rule), `${sel} 不得重复声明视觉样式：${rule}`);
      assert.ok(!/\bheight:\s*\d+px/.test(rule), `${sel} 不得写死高度：${rule}`);
    }
  }
  for (const sel of [
    '.pc-panel .pc-dashlvl',
    '.pc-panel .ms-portin',
    '.pc-dhkinput',
    '.pc-dgtitle',
  ]) {
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.ok(new RegExp(escaped + '\\{[^}]*\\}').test(code), `缺少 ${sel} 布局规则`);
  }
  assert.ok(
    !/\.pc-dashlvl[^{]*\{[^}]*min-height:\s*40px/.test(code),
    '日志等级 select 不得被撑到 40px',
  );
  assert.ok(!/\.ms-portin[^{]*\{[^}]*min-height:\s*40px/.test(code), '端口 input 不得被撑到 40px');
  assert.ok(!/\.pc-dgroupsel[^{]*\{[^}]*height:\s*\d+px/.test(code), '分组 select 不得写死高度');
  assert.ok(
    !/\.pc-msel-btn[^{]*\{[^}]*min-height/.test(code),
    '聊天快捷切换按钮不得单独设最小高度',
  );
});

test('触控放大规则写在基础规则之后，避免同特异度被反向覆盖', () => {
  const baseOpt = code.indexOf('.pc-panel .pc-msel-opt{display:flex;');
  const touchOpt = code.indexOf('.pc-panel .pc-msel-opt{min-height:34px;}');
  assert.ok(baseOpt >= 0 && touchOpt > baseOpt, '多选选项 min-height 触控规则必须位于基础规则之后');
  const baseCheck = code.indexOf('.pc-panel .pc-msel-opt input[type=checkbox]{width:14px;');
  const touchCheck = code.indexOf('.pc-panel .pc-msel-opt input[type=checkbox]{width:18px;');
  assert.ok(
    baseCheck >= 0 && touchCheck > baseCheck,
    '多选选项 checkbox 触控规则必须位于基础规则之后',
  );
});

test('派生档位用 calc 跟着基准同步收敛，不写死 px', () => {
  const derived = code.match(/--pc-fs-[sl]\d\s*:\s*[^;]+;/g) || [];
  assert.ok(derived.length >= 8, `派生档位少于 8 个：${derived.length}`);
  for (const decl of derived) {
    assert.ok(decl.includes('var(--pc-fs)'), `派生档位没有跟随基准缩放：${decl.trim()}`);
  }
});

test('面板左右视觉边距对称：桌面右内边距 6 补 8px 滚动条槽，无槽位档恢复 14px', () => {
  const panelRule = code.match(/\.pc-panel\{[\s\S]*?\}/);
  assert.ok(panelRule, '缺少 .pc-panel 规则');
  assert.ok(
    /padding:14px 6px 14px 14px/.test(panelRule[0]),
    '桌面面板需用 14px 6px 14px 14px 内边距补偿右侧滚动条槽',
  );
  const titlebarRule = code.match(/\.pc-titlebar\{[^}]*\}/);
  assert.ok(titlebarRule, '缺少 .pc-titlebar 规则');
  assert.ok(
    /margin:-14px -6px 10px -14px/.test(titlebarRule[0]),
    '标题栏右负外边距应与面板右内边距 6px 匹配，避免压进滚动条槽',
  );
  assert.ok(
    code.includes('.pc-panel{padding-right:14px;}') &&
      code.includes('.pc-titlebar{margin-right:-14px;}'),
    '触屏/窄屏无滚动条槽时需恢复右内边距与标题栏负外边距 14px',
  );
  assert.ok(
    code.includes(
      '.pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]){scrollbar-width:none;scrollbar-gutter:auto;padding-right:14px;}',
    ),
    '窄档无滚动条槽时需恢复右内边距 14px',
  );
});
