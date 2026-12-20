// Shadow DOM 内样式：与游戏样式双向隔离，图标/面板/TAB/卡片全部规则。
// 唯一依赖是 ICON_SIZE / PANEL_W 两个尺寸常量插值。
import { ICON_SIZE, PANEL_W } from './consts.js';

/* 面板窄屏宽度契约（完整版见 extension/docs/ui-width.md）：
   - 基准：360px 视口下面板 344（PANEL_W 被 max-width:100vw-16 收窄）、卡片内容宽 ~290；
     320px 视口下面板 304、卡片内容 ~250；PC 桌面回到主干 520 单窗口（TAB 88 + 内容列约 368）。
   - 多列行优先 `minmax(0,1fr)` + `clamp(min, Nvw, max)`：固定槽位总宽必须给文字列留余量，
     360 下不允许横向溢出（由 `npm run ui-audit` 的 panel/card 判据把关）。
   - 允许的降级只有两种：①整行换行（flex-wrap / 表头两行）；②显式声明卡内横滑
     （.pc-sec-body 的 overflow-x:auto，仅二维表；须在该字段注释写明）。
   - 新增/改动字段后跑 `npm run ui-audit`，320/360 两档确认 0 FAIL。 */

/** @type {string} */
export const PANEL_CSS = `
    /* 图标直径随视口短边收敛（consts.iconSize）：--pc-icon-size 由 mountUI 写入，缺省回桌面设计尺寸。
       svg 强制 100% 跟随按钮，改尺寸只需改 CSS 变量，不必重排 SVG 内容。 */
    .pc-icon{position:fixed;width:var(--pc-icon-size,${ICON_SIZE}px);height:var(--pc-icon-size,${ICON_SIZE}px);border-radius:50%;
      background:transparent;border:none;padding:0;
      display:flex;align-items:center;justify-content:center;
      cursor:pointer;user-select:none;touch-action:none;
      z-index:2147483647;}
    .pc-icon svg{position:relative;z-index:1;width:100%;height:100%;
      filter:drop-shadow(0 0 10px rgba(47,155,255,.7)) drop-shadow(0 2px 5px rgba(0,0,0,.55));transition:filter .15s;}
    @media (hover:hover){.pc-icon:hover svg{filter:drop-shadow(0 0 13px rgba(47,155,255,.9)) drop-shadow(0 2px 5px rgba(0,0,0,.55)) brightness(1.2);}}
    .pc-icon.combat svg{filter:drop-shadow(0 0 12px rgba(255,59,48,.95)) drop-shadow(0 2px 5px rgba(0,0,0,.55));}
    /* 光晕层必须明显大于图标：亮带半径要落在不透明圆盘（约直径的 48%）之外，否则整圈被圆盘盖住。 */
    .pc-halo{position:absolute;left:50%;top:50%;width:190%;height:190%;
      transform:translate(-50%,-50%);border-radius:50%;pointer-events:none;z-index:0;
      background:radial-gradient(circle closest-side,
        rgba(110,190,255,0) 0 50%, rgba(110,190,255,.7) 70%,
        rgba(140,205,255,1) 82%, rgba(110,190,255,0) 100%);
      filter:blur(6px);}
    .pc-icon.combat .pc-halo{
      background:radial-gradient(circle closest-side,
        rgba(255,95,65,0) 0 50%, rgba(255,95,65,.75) 70%,
        rgba(255,130,100,1) 82%, rgba(255,95,65,0) 100%);
      filter:blur(7px);}
    @keyframes pc-breathe-daily{
      0%{transform:translate(-50%,-50%) scale(.9);opacity:0;}
      18%{opacity:1;}
      100%{transform:translate(-50%,-50%) scale(1.3);opacity:0;}}
    @keyframes pc-breathe-combat{
      0%{transform:translate(-50%,-50%) scale(.9);opacity:0;}
      14%{opacity:1;}
      100%{transform:translate(-50%,-50%) scale(1.38);opacity:0;}}
    /* 光晕呼吸只在用户不排斥动效时运行（2.2.2 / prefers-reduced-motion）；reduced-motion 下停为静态光晕（元素仍在，用自身默认 opacity） */
    @media (prefers-reduced-motion: no-preference){
      .pc-halo{animation:pc-breathe-daily 3.4s ease-out infinite;}
      .pc-icon.combat .pc-halo{animation:pc-breathe-combat 1.1s ease-out infinite;}
      /* 折叠箭头/浮层箭头的 transform 过渡同样只在用户不排斥动效时启用；reduced-motion 下状态瞬时切换（旋转仍在，无动画） */
      .pc-chev{transition:transform .15s;}
      .pc-fsecchev{transition:transform .15s;}
      .pc-frkcaret{transition:transform .12s;}
    }
    /* 触屏/窄屏：光晕收成贴边软光。190% 的光晕再乘呼吸 1.3~1.38 倍，峰值直径近图标本体的 2.6 倍，
       盖住游戏 HUD、观感像图标被放大；只收光晕几何与亮度。
       150% 时亮环半径约 0.62×直径，仍落在圆盘半径（约 0.48×直径）之外，不会出现“半圈被圆盘盖住”。 */
    @media (pointer:coarse),(max-width:560px){
      .pc-halo{width:150%;height:150%;filter:blur(4px);
        background:radial-gradient(circle closest-side,
          rgba(110,190,255,0) 0 50%, rgba(110,190,255,.5) 70%,
          rgba(140,205,255,.8) 82%, rgba(110,190,255,0) 100%);}
      .pc-icon.combat .pc-halo{filter:blur(5px);
        background:radial-gradient(circle closest-side,
          rgba(255,95,65,0) 0 50%, rgba(255,95,65,.55) 70%,
          rgba(255,130,100,.85) 82%, rgba(255,95,65,0) 100%);}
    }
    /* 标题栏（仿窗口顶栏）：名称左，世界态/钻石胶囊与收起 × 右；负外边距铺满面板顶边。
       桌面与手机旧版均可按住标题栏拖动面板（按钮等交互控件除外），拖动中光标 grabbing；标题栏文字禁止选中。 */
    .pc-titlebar{display:flex;align-items:center;gap:10px;margin:-14px -14px 10px;padding:9px 12px;
      border-bottom:1px solid rgba(var(--pc-w),.12);background:rgba(var(--pc-w),.035);border-radius:12px 12px 0 0;
      user-select:none;-webkit-user-select:none;flex:0 0 auto;cursor:move;touch-action:none;}
    /* 标题栏左上角品牌 LOGO（桌面端菜单窗口）：24px 圆形，与右侧 24px 窗口按钮同高；细描边让深色圆盘在两套主题下都有清晰边缘 */
    .pc-tb-logo{flex:0 0 auto;width:24px;height:24px;display:block;border-radius:50%;-webkit-user-drag:none;
      box-shadow:0 0 0 1px rgba(var(--pc-w),.16);}
    .pc-tb-title{flex:1 0 auto;min-width:72px;font-size:var(--pc-fs-l1);font-weight:600;letter-spacing:.5px;color:var(--pc-title);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    /* 工具区允许收缩（标题优先保底 72px）：胶囊按剩余空间截断，主题/收起按钮始终保持 24px 可见 */
    .pc-tb-tools{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;cursor:default;}
    .pc-tbclose{appearance:none;border:none;background:transparent;color:var(--pc-muted);font:inherit;
      font-size:var(--pc-fs-l2);width:24px;height:24px;line-height:1;border-radius:6px;cursor:pointer;padding:0;flex:0 0 auto;}
    @media (hover:hover){.pc-tbclose:hover{background:rgba(255,95,95,.22);color:var(--pc-red-strong);}}
    /* 主题切换（标题栏）：图标随「跟随系统/浅色/深色」三态换形，悬停走蓝底（排在 tclose 红底之后覆盖） */
    .pc-tbtheme{display:inline-flex;align-items:center;justify-content:center;}
    .pc-tbtheme svg{width:15px;height:15px;}
    @media (hover:hover){.pc-tbtheme:hover{background:rgba(var(--pc-w),.12);color:var(--pc-title);}}
    /* 钻石胶囊：当前余额 + 背包钻石道具货值，悬停 title 看拆解。
       宽度紧张时可收缩并省略号截断（inline-block 才能让 text-overflow 作用于纯文本）。 */
    .pc-gem{display:inline-block;flex:0 1 auto;min-width:0;box-sizing:border-box;max-width:100%;padding:3px 10px;border-radius:999px;
      font-size:var(--pc-fs-s1);line-height:1.5;color:var(--pc-gem-fg);cursor:default;white-space:nowrap;
      overflow:hidden;text-overflow:ellipsis;vertical-align:middle;
      border:1px solid rgba(120,220,255,.30);background:rgba(70,190,220,.12);
      font-variant-numeric:tabular-nums;}
    /* 世界态胶囊：展示当前 Kind(场景)·Place(地图)，随 world.change 刷新；unknown/off 转警色。
       窄屏时优先截断 Place，Kind 与胶囊整体都可收缩，不再把右侧按钮挤出面板。 */
    .pc-world{display:inline-flex;align-items:center;gap:6px;margin:0;padding:3px 10px;min-width:0;max-width:100%;box-sizing:border-box;
      overflow:hidden;border-radius:999px;font-size:var(--pc-fs-s1);line-height:1.5;color:var(--pc-world-fg);cursor:default;
      border:1px solid rgba(120,190,255,.28);background:rgba(70,140,220,.12);}
    .pc-world .pc-wk{flex:0 0 auto;font-weight:600;white-space:nowrap;}
    .pc-world .pc-wp{flex:0 1 auto;min-width:0;opacity:.9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-world .pc-wdot{flex:0 0 auto;opacity:.45;}
    .pc-world.warn{color:var(--pc-warn-fg);border-color:rgba(255,150,90,.42);background:rgba(255,120,60,.14);}
    .pc-panel{
      /* 基准字号随视口宽度流体缩放：≤400px 手机取 12px，≥500px 回到 13px（面板定宽 520 的桌面原字号）。
         面板内文字一律用 --pc-fs-s1..s5 / --pc-fs-l1..l3 派生，整条层级跟着基准同步收敛，不再各写死 px。
         用 vw 而非 rem：面板活在游戏页 Shadow DOM 里，rem 会被游戏根字号污染。 */
      --pc-fs:clamp(12px, calc(8px + 1vw), 13px);
      /* 角标/折叠箭头贴在固定 36px 图标与行尾上，不跟基准继续缩：给最小两档可读下限（8/9px） */
      --pc-fs-s5:max(8px, calc(var(--pc-fs) - 5px));
      --pc-fs-s4:max(9px, calc(var(--pc-fs) - 4px));
      --pc-fs-s3:calc(var(--pc-fs) - 3px);
      --pc-fs-s2:calc(var(--pc-fs) - 2px);
      --pc-fs-s1:calc(var(--pc-fs) - 1px);
      --pc-fs-l1:calc(var(--pc-fs) + 1px);
      --pc-fs-l2:calc(var(--pc-fs) + 2px);
      --pc-fs-l3:calc(var(--pc-fs) + 3px);
      /* ── 主题 token（深色为默认；浅色见下方 [data-theme="light"] 覆盖块）──
         --pc-w 是叠层通道色：全文件 rgba(var(--pc-w),α) 的半透明叠层（边框/悬浮/键帽/输入底）
         在深色下=白色叠层，浅色下切深藏青通道——alpha 语义不变，明暗自动换向。 */
      --pc-w:255,255,255;
      --pc-bg:rgba(18,22,30,.86);
      --pc-surf-sel:rgba(20,26,38,.9);
      --pc-surf-pick:rgba(20,32,48,.9);
      --pc-surf-pop:rgba(24,30,42,.985);
      --pc-surf-lv:#232936;
      --pc-thumb:#162230;
      --pc-fg:#e8eef7;
      --pc-title:#cfe8ff;
      --pc-value:#9ecbff;
      --pc-soft:#cfe3ff;
      --pc-muted:#8b97a8;
      --pc-muted-2:#c9d4e2;
      --pc-active-fg:#dbeaff;
      --pc-accent:#7fc4ff;
      --pc-blue:#5eb3e8;
      --pc-blue-soft:#9fc9ef;
      --pc-gem-fg:#c9f3ff;
      --pc-world-fg:#bfe3ff;
      --pc-red:#ff9c9c;
      --pc-red-strong:#ff6b6b;
      --pc-warn-fg:#ffd0b8;
      --pc-gold:#f0c352;
      --pc-green-fg:#c8f5da;
      position:fixed;width:${PANEL_W}px;height:auto;
      max-width:calc(100vw - 16px - env(safe-area-inset-left) - env(safe-area-inset-right));
      max-height:calc(100vh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      max-height:calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      max-height:calc(var(--pc-vvh, 100dvh) - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      -webkit-text-size-adjust:100%;text-size-adjust:100%;
      display:block;overflow-y:auto;border-radius:12px;
      background:var(--pc-bg);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
      border:1px solid rgba(var(--pc-w),.16);color:var(--pc-fg);
      font-size:var(--pc-fs);line-height:1.6;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;
      -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
      box-shadow:0 10px 36px rgba(0,0,0,.55);padding:14px;z-index:2147483646;box-sizing:border-box;
      /* 主干单窗口（宽 520、自动高度）：整体随内容长高，视口矮时由 max-height 封顶并在面板自身滚动；
         右侧类别 pane 另有 56vh 限高内部滚动，保证长列表不把面板撑出视口。手机旧版定宽 640 由 .pc-legacy 覆盖。 */
      overscroll-behavior:contain;scrollbar-gutter:stable;}
    .pc-panel[hidden]{display:none;}
    /* 面板定位统一由 index.js 的 placePanel/clampPanelAnchor 写内联 left/top（PC 与手机旧版共用）：
       初始锚定浮动图标右缘、优先图标上方 12px（放不下改下方），内容高度变化经 ResizeObserver 重锚/钳边；
       手机旧版标题栏可拖动并读写 panelAnchor 视觉坐标，PC 无标题栏始终随图标。 */
    .pc-panel.pc-panel-dragging .pc-titlebar{cursor:grabbing;}
    /* PC 面板自身细滚动条（手机旧版由 .pc-legacy 段与触屏媒体查询隐藏） */
    .pc-panel:not(.pc-legacy)::-webkit-scrollbar{width:8px;}
    .pc-panel:not(.pc-legacy)::-webkit-scrollbar-track{background:transparent;}
    .pc-panel:not(.pc-legacy)::-webkit-scrollbar-thumb{background:rgba(var(--pc-w),.18);border-radius:4px;}
    /* 浅色主题：只重定义 token，全部规则自动跟随。
       叠层通道 --pc-w 切深藏青后，白色半透明边框/悬浮/输入底自动变为深色半透明；
       实底（面板/下拉/浮层/缩略图底）换成浅色纸面，前景与状态色换成深一档的同族色。
       注：图标、光晕、徽章数字、槽位角标等「贴在游戏画面/头像上的小装饰」不随主题翻转（本就不落在面板纸面上）。 */
    .pc-panel[data-theme="light"]{
      --pc-w:23,37,58;
      --pc-bg:rgba(246,248,252,.94);
      --pc-surf-sel:#ffffff;
      --pc-surf-pick:#f2f6fc;
      --pc-surf-pop:#f6f9fd;
      --pc-surf-lv:#f2f5fa;
      --pc-thumb:#e8edf4;
      --pc-fg:#1d2836;
      --pc-title:#14406e;
      --pc-value:#15619c;
      --pc-soft:#33506a;
      --pc-muted:#5d6e84;
      --pc-muted-2:#4a5a70;
      --pc-active-fg:#0c4a8c;
      --pc-accent:#1a6fd0;
      --pc-blue:#1a6fb5;
      --pc-blue-soft:#17629e;
      --pc-gem-fg:#0b5b6b;
      --pc-world-fg:#14507e;
      --pc-red:#c0392b;
      --pc-red-strong:#a11f1f;
      --pc-warn-fg:#9a3c14;
      --pc-gold:#9a6b00;
      --pc-green-fg:#11663a;
    }
    .pc-sub{margin-left:8px;font-size:var(--pc-fs-s2);font-weight:400;opacity:.6;letter-spacing:1.5px;}
    /* PC 桌面（主干单窗口）：标题 + 世界/钻石行 + 更新横幅 + 战斗模式条 + 88px 左文字 TAB + 右侧类别 pane。
       h3 只选面板直接子元素，避免命中系统弹窗里的 .pc-dlgttl。 */
    .pc-panel > h3{margin:0 0 8px;font-size:14px;font-weight:600;letter-spacing:.5px;color:var(--pc-title);}
    .pc-headrow{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 8px;}
    .pc-headrow .pc-world{flex:0 1 auto;}
    .pc-mode{display:flex;align-items:center;justify-content:space-between;gap:8px;
      margin:2px 0 10px;padding:8px 10px;border-radius:8px;cursor:pointer;
      border:1px solid rgba(255,120,90,.35);background:rgba(255,90,60,.10);}
    .pc-mode span{font-weight:600;font-size:var(--pc-fs);color:var(--pc-warn-fg);}
    .pc-mode input{width:16px;height:16px;cursor:pointer;}
    .pc-tabs{display:flex;gap:12px;align-items:stretch;}
    .pc-tabbar{flex:0 0 88px;display:flex;flex-direction:column;gap:4px;
      border-right:1px solid rgba(var(--pc-w),.12);padding-right:10px;}
    .pc-tab{appearance:none;text-align:left;border:none;background:transparent;color:var(--pc-fg);
      font:inherit;font-size:var(--pc-fs);padding:8px 10px;border-radius:8px;cursor:pointer;
      transition:background .15s,color .15s;white-space:nowrap;}
    @media (hover:hover){.pc-tab:hover{background:rgba(var(--pc-w),.08);}}
    .pc-tab.active{background:rgba(70,140,255,.24);color:var(--pc-active-fg);font-weight:600;}
    .pc-tab:disabled{opacity:.4;cursor:not-allowed;}
    @media (hover:hover){.pc-tab:disabled:hover{background:transparent;}}
    .pc-tabpanes{flex:1;min-width:0;}
    .pc-pane{display:block;max-height:56vh;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding-right:2px;}
    .pc-pane[hidden]{display:none;}
    /* PC 组卡单列开关行：标签弹性省略、状态值右聚限宽 50%，checkbox 不被长文案挤出卡片。
       排除 .pc-triolab/.pc-ftri：一行多控件（ctrlrow/tripick）的标签恒收内容宽、控件格等分（规则在下方 .pc-trio 段），
       否则同组行只要有的被列头包裹层包住、有的直挂 sec-body（如夺宝奇兵场次矩阵），标签就会一边撑宽一边不撑、列宽参差 */
    .pc-panel:not(.pc-legacy) .pc-sec-body > .pc-row:first-child{margin-top:2px;}
    .pc-panel:not(.pc-legacy) .pc-sec-body > .pc-row:last-child{margin-bottom:2px;}
    .pc-panel:not(.pc-legacy) .pc-sec-body > .pc-row > span:first-child:not(.pc-triolab){flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-panel:not(.pc-legacy) .pc-sec-body > .pc-row .pc-fval:not(.pc-ftri){flex:0 0 auto;max-width:50%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    /* 系统动作按钮（更新 / 备份 / 退出）：手机旧版「系统操作」分区使用；等宽三格，图标在上短标签在下 */
    .pc-sysactions{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin:2px 0 8px;}
    .pc-sysact{appearance:none;-webkit-appearance:none;display:flex;flex-direction:column;align-items:center;justify-content:center;
      gap:2px;min-width:0;padding:6px 2px 5px;border-radius:8px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.10);background:rgba(var(--pc-w),.025);color:var(--pc-soft);
      font:inherit;font-size:var(--pc-fs-s3);line-height:1.3;transition:background .15s,color .15s,border-color .15s;}
    .pc-sysact svg{width:16px;height:16px;flex:0 0 auto;}
    .pc-sysactlabel{white-space:nowrap;}
    @media (hover:hover){.pc-sysact:hover{background:rgba(var(--pc-w),.08);color:var(--pc-title);}}
    .pc-sysact-danger{color:var(--pc-red);border-color:rgba(255,95,65,.35);background:rgba(255,60,48,.06);}
    @media (hover:hover){.pc-sysact-danger:hover{background:rgba(255,60,48,.16);color:var(--pc-red-strong);border-color:rgba(255,95,65,.6);}}
    /* 手机旧版 TAB 图标 / 计数（PC 主干 TAB 只显示文字） */
    .pc-ticon{display:inline-flex;flex:0 0 auto;width:15px;height:15px;opacity:.85;}
    .pc-ticon svg{width:100%;height:100%;}
    .pc-tcount{flex:0 0 auto;font-size:var(--pc-fs-s3);opacity:.55;font-variant-numeric:tabular-nums;}
    /* 固定滚动条槽宽度 + 细滚动条：避免内容超高时滚动条出现/消失导致面板横向跳动 */
    .pc-pane::-webkit-scrollbar{width:8px;}
    .pc-pane::-webkit-scrollbar-track{background:transparent;}
    .pc-pane::-webkit-scrollbar-thumb{background:rgba(var(--pc-w),.18);border-radius:4px;}
    /* 竖屏/窄视口（≤560px）：空间紧张时隐去英文副标，让「口袋控制中心」不被省略（容器档位稳定后由 data-size 规则接管） */
    @media (max-width:560px){
      .pc-sub{display:none;}
    }
    /* 触屏/窄屏隐藏 pane 滚动条：常驻浅色滚动条在手机上很扎眼，触屏靠惯性滚动即可；
       同时撤掉 scrollbar-gutter 的常驻槽位，把 8px 还给内容列。桌面（细指针）保持现状。 */
    @media (pointer:coarse),(max-width:560px){
      .pc-pane,.pc-panel.pc-legacy{scrollbar-width:none;scrollbar-gutter:auto;}
      .pc-pane::-webkit-scrollbar,.pc-panel.pc-legacy::-webkit-scrollbar{display:none;}
    }
    /* 组子项勾选网格：桌面（≥720 视口）两列仿参考界面的勾选矩阵，窄屏一律单列；
       含详细字段的格子（.pc-cellwide）跨整行，避免参数区被切半宽 */
    .pc-grid{display:grid;grid-template-columns:minmax(0,1fr);column-gap:20px;padding:2px 0 4px;}
    @media (min-width:720px){.pc-grid{grid-template-columns:repeat(2,minmax(0,1fr));}}
    .pc-cell{display:flex;align-items:center;gap:8px;margin:5px 0;min-width:0;}
    .pc-clabel{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-cell .pc-fval{margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-cellwide{grid-column:1 / -1;}
    /* 卡片：组 / 功能共用外壳。 */
    .pc-sec{border:1px solid rgba(var(--pc-w),.12);border-radius:8px;margin:0 0 8px;overflow:hidden;}
    .pc-sec:last-child{margin-bottom:0;}
    .pc-sec-head{display:flex;align-items:center;gap:8px;padding:8px 10px;
      background:rgba(var(--pc-w),.04);transition:background .15s;}
    @media (hover:hover){.pc-sec-head:hover{background:rgba(var(--pc-w),.09);}}
    /* 可展开卡片的折叠标题做成 button：清掉 UA 按钮外观、铺满标题区（chev+标题走它），checkbox 作兄弟不被包住 */
    .pc-sec-toggle{appearance:none;-webkit-appearance:none;display:flex;align-items:center;gap:8px;flex:1;min-width:0;
      margin:0;padding:0;border:none;background:transparent;font:inherit;color:inherit;text-align:left;cursor:pointer;}
    .pc-chev{font-size:var(--pc-fs-s3);opacity:.65;}
    .pc-chev.invisible{visibility:hidden;}
    .pc-sec.open > .pc-sec-head .pc-chev{transform:rotate(90deg);}
    .pc-sec-title{flex:1;font-weight:600;font-size:var(--pc-fs);}
    /* 战斗设置首项：战斗模式总开关（全局面板态，不属 feat、不落盘）。暖色描边与功能卡区分语义：
       打开它代表日常任务暂停（战斗功能保留）；勾选后底色加深，扫一眼就知道当前处于战斗态。 */
    .pc-modecard{border-color:rgba(255,120,90,.30);}
    .pc-modecard > .pc-sec-head{background:rgba(255,90,60,.08);}
    @media (hover:hover){.pc-modecard > .pc-sec-head:hover{background:rgba(255,90,60,.14);}}
    .pc-modecard:has(input:checked){border-color:rgba(255,140,100,.60);}
    .pc-modecard:has(input:checked) > .pc-sec-head{background:rgba(255,90,60,.22);}
    .pc-modecard .pc-sec-title{color:var(--pc-warn-fg);}
    .pc-en,.pc-gen{width:16px;height:16px;cursor:pointer;flex:0 0 auto;}
    /* 行内「唤出」按钮 + 快捷键键帽（聊天窗口/全局地图/镜头跳转/运行日志）：浮层开合入口；
       未启用时按钮置灰不可点，键帽仍展示对应快捷键，便于核对 */
    .pc-sec-ops{flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;}
    /* 按钮与键帽各自定宽：四张卡片键帽文字宽度不同，定宽后整列左右缘纵向对齐（正文仍走系统比例字体） */
    .pc-sec-open{flex:0 0 48px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;
      width:48px;height:24px;padding:0;border:1px solid rgba(94,179,232,.45);
      border-radius:6px;background:rgba(94,179,232,.16);color:var(--pc-blue-soft);font:inherit;
      font-size:var(--pc-fs-s2);line-height:1;cursor:pointer;white-space:nowrap;}
    .pc-sec-open:not(:disabled):hover{background:rgba(94,179,232,.30);color:var(--pc-active-fg);}
    .pc-sec-open:not(:disabled):active{transform:scale(.96);}
    .pc-sec-open:disabled{opacity:.42;cursor:not-allowed;border-color:rgba(var(--pc-w),.16);
      background:rgba(var(--pc-w),.06);color:var(--pc-muted);}
    .pc-sec-key{flex:0 0 48px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;
      width:48px;padding:1px 0;border:1px solid rgba(var(--pc-w),.16);border-radius:4px;
      background:rgba(var(--pc-w),.06);color:var(--pc-muted);
      font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono","Courier New",monospace;
      font-size:var(--pc-fs-s3);font-variant-numeric:tabular-nums;line-height:1.3;text-align:center;white-space:nowrap;}
    /* 当前跑不起来的功能（活动未开 / 场景不适用 / 战斗模式停用）：整卡置灰提示；
       纯视觉，不禁用控件——活动没开也能先启用、先把参数配好，开启后自动生效 */
    .pc-sec.pc-off,.pc-row.pc-off{opacity:.5;}
    /* 窄视口（320px）下面板收窄，固定列数据表 min-content 会超出卡片：body 横向可滚使被裁控件仍可达（1.4.10 二维表豁免，但须可滚达） */
    .pc-sec-body{padding:4px 12px 10px;overflow-x:auto;overscroll-behavior-x:contain;}
    .pc-sec-body[hidden]{display:none;}
    /* 组内子项声明了 showFields 时展开的详细字段：左缩进一级、与子项开关行视觉从属，去掉重复上边框 */
    .pc-subfields{margin:0 0 6px 18px;padding:0 0 2px;border:0;}
    .pc-subfields .pc-fsec{margin-top:2px;padding-top:2px;border-top:0;}
    /* 字段行 / 子项行 */
    .pc-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:7px 0;}
    .pc-row > span{flex:1;min-width:0;}
    /* 紧凑字段行（fd.hint，城市技能）：技能名 + 弱化说明同排，行高 31px、行间 1px 细分隔线；
       UID 胶囊在行内弹性收缩（92–150px），320 视口也不换行、不横向溢出 */
    .pc-row.pc-frow{margin:0;min-height:31px;padding:0 2px;gap:8px;box-shadow:inset 0 1px 0 rgba(var(--pc-w),.06);}
    /* uid 行外层包了 .pc-uidwrap，首行判定要照顾包裹层（否则分隔线出现在第一行上方） */
    .pc-uidwrap:first-child > .pc-row.pc-frow,
    .pc-sec-body > .pc-row.pc-frow:first-child{box-shadow:none;}
    .pc-flab{display:flex;align-items:baseline;gap:6px;min-width:0;flex:1 1 auto;}
    .pc-flab .pc-fname{white-space:nowrap;}
    .pc-flab .pc-fhint{font-style:normal;font-size:var(--pc-fs-s2);color:var(--pc-muted);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-uidwrap .pc-row.pc-frow > .pc-flab{flex:1 1 auto;}
    .pc-row.pc-frow .pc-udisp,.pc-row.pc-frow input[type=text].pc-uinput{
      flex:1 1 auto;width:auto;min-width:92px;max-width:150px;}
    .pc-row input[type=number]{width:96px;flex:0 0 auto;padding:3px 6px;border-radius:6px;box-sizing:border-box;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.06);color:var(--pc-fg);font:inherit;
      font-variant-numeric:tabular-nums;}
    .pc-row input[type=number]:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);background:rgba(120,180,255,.10);}
    /* placeholder（如 0=不限 的「不限」提示）：与打野 .pc-hln 同款亮色，避免浏览器默认浅灰看不清；聚焦时隐去 */
    .pc-row input[type=number]::placeholder{color:var(--pc-soft);opacity:1;}
    .pc-row input[type=number]:focus::placeholder{color:transparent;}
    /* 数字字段的固定前后缀（fd.prefix / fd.suffix，端口字段：完整端点 http://127.0.0.1:<端口>/log|ingest 常显）。
       标签定宽不折行；输入框在端点簇内弹性收缩（56px 下限仍容得下 5 位端口）；320 档放不下时端点簇整段换行，
       靠 margin-left:auto 仍贴右，不横向溢出 */
    .pc-row.pc-affixrow{flex-wrap:wrap;row-gap:2px;}
    .pc-row.pc-affixrow > span:first-child{flex:0 0 auto;white-space:nowrap;}
    .pc-row > .pc-affixwrap{display:flex;align-items:center;justify-content:flex-end;gap:3px;flex:0 1 auto;min-width:0;margin-left:auto;}
    .pc-affixwrap .pc-affix{flex:0 0 auto;color:var(--pc-muted);font-size:var(--pc-fs-s1);white-space:nowrap;
      font-variant-numeric:tabular-nums;}
    .pc-row .pc-affixwrap input[type=number]{width:72px;min-width:56px;flex:0 1 72px;}
    .pc-row input[type=text].pc-fstr{width:140px;flex:0 0 auto;padding:3px 6px;border-radius:6px;box-sizing:border-box;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.06);color:var(--pc-fg);font:inherit;
      font-variant-numeric:tabular-nums;}
    .pc-row input[type=text].pc-fstr:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);background:rgba(120,180,255,.10);}
    /* UID 控件（城市技能）：显示态「✎ 玩家名」可点→输入态；失焦反查名字，失败留框+红字 */
    .pc-uidwrap{width:100%;}
    .pc-uidwrap .pc-row>span:first-of-type{flex:0 0 auto;}
    /* 显示态做成与输入态同宽同框的「字段」外观（150px 定宽 + 边框 + 内边距），切换不跳版 */
    .pc-udisp{flex:0 0 150px;width:150px;box-sizing:border-box;display:flex;align-items:center;justify-content:flex-start;gap:4px;
      padding:3px 6px;border-radius:6px;border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.06);cursor:pointer;
      color:var(--pc-value);white-space:nowrap;overflow:hidden;transition:border-color .15s,background .15s;
      appearance:none;-webkit-appearance:none;font-family:inherit;font-size:inherit;text-align:left;}
    /* display:flex 会盖过 UA 的 [hidden]{display:none}，enterEdit 里 disp.hidden=true 失效导致 ✎ Label 与输入框并存、行宽溢出：显式补一条 */
    .pc-udisp[hidden]{display:none;}
    @media (hover:hover){.pc-udisp:hover{border-color:rgba(120,180,255,.55);background:rgba(120,180,255,.10);}}
    .pc-udisp .pc-uedit{opacity:.85;font-size:var(--pc-fs-s2);flex:0 0 auto;}
    .pc-udisp .pc-uname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;text-align:left;}
    .pc-udisp .pc-uname.pc-uempty{opacity:.85;}
    .pc-row input[type=text].pc-uinput{width:150px;flex:0 0 auto;padding:3px 6px;border-radius:6px;box-sizing:border-box;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.06);color:var(--pc-fg);font:inherit;
      font-variant-numeric:tabular-nums;}
    .pc-row input[type=text].pc-uinput:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);background:rgba(120,180,255,.10);}
    .pc-row input[type=text].pc-uinput.pc-uerr{border-color:rgba(255,95,95,.85);}
    .pc-uhint{font-size:var(--pc-fs-s2);color:var(--pc-red);text-align:right;margin:1px 0 2px;}
    /* 好友清单字段（type:'uidlist'，玩家点赞）：动态增删的 UID 行列表，行本身复用上面的 .pc-uidwrap 视觉。
       行可增删故结构性改动走整块重刷 + 重绑（见 mountUidList），非区间规则那种纯委托。
       行间距统一交给容器 gap（=普通字段行间距）：行内 .pc-row 自带 margin:7px 0，作为 flex 子项不塌陷，
       会在 gap 之外再叠出 14px，行距会明显大于普通行。 */
    .pc-ulist{display:flex;flex-direction:column;gap:7px;width:100%;margin:2px 0 6px;}
    .pc-ulist .pc-uli > .pc-row{margin:0;}
    .pc-ulisttop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-ulistadd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-ulistadd:hover{background:rgba(var(--pc-w),.1);}}
    /* uidlist 行首勾选框（fd.itemCheck，夺宝玩家池）：勾中才入池，未勾行由 feat 侧自行排除 */
    .pc-ulichk{flex:0 0 auto;width:15px;height:15px;margin:0 2px 0 0;cursor:pointer;accent-color:#4aa3ff;}
    .pc-ulistadd:disabled{opacity:.4;cursor:default;}
    .pc-uli .pc-udel{flex:0 0 18px;width:18px;height:22px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l1);line-height:22px;cursor:pointer;}
    @media (hover:hover){.pc-uli .pc-udel:hover{color:var(--pc-red-strong);}}
    .pc-uli .pc-udisp{flex:1 1 auto;width:auto;min-width:0;}
    /* 桌面壳：好友行左聚、UID 字段限宽 280（不再被拉满整行）；手机旧版保持行内自适应全宽触控行 */
    .pc-panel:not(.pc-legacy) .pc-uli > .pc-row{justify-content:flex-start;}
    .pc-panel:not(.pc-legacy) .pc-uli > .pc-row .pc-udisp,
    .pc-panel:not(.pc-legacy) .pc-uli > .pc-row input[type=text].pc-uinput{flex:0 1 280px;width:280px;max-width:280px;min-width:92px;}
    /* 领取优先级清单字段（type:'sortlist'，遗迹奖励）：整池奖励摆出、行不可增删只能拖手柄调序。
       行体不拦手势（cursor/touch-action 只在手柄上）：按在名称/序号/空白处仍是面板纵向滚动与正常点击；
       无删除按钮（全员参与），松手才按 DOM 顺序回写（见 mountSortList）。 */
    .pc-slist{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    /* 标头「标题 + 右侧说明」：窄屏两者并排会互挤成两字一行，放不下时说明整段换行（标题 flex:0 0 auto 不收缩） */
    .pc-slisttop{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;row-gap:2px;}
    .pc-slisttop > .pc-rngtitle{flex:0 0 auto;}
    .pc-srows{display:flex;flex-direction:column;gap:4px;width:100%;}
    .pc-srow{display:flex;align-items:center;gap:6px;width:100%;-webkit-user-select:none;user-select:none;}
    .pc-shandle{flex:0 0 auto;width:12px;text-align:center;opacity:.8;font-size:var(--pc-fs-l1);line-height:1;letter-spacing:-2px;cursor:grab;touch-action:none;}
    .pc-srow.pc-sdragging{opacity:.35;}
    .pc-srows.pc-sgrabbing,.pc-srows.pc-sgrabbing .pc-shandle{cursor:grabbing;}
    .pc-srank{flex:0 0 auto;width:18px;text-align:right;opacity:.6;font-variant-numeric:tabular-nums;}
    .pc-sname{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;
      padding:3px 6px;border-radius:6px;border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.05);color:var(--pc-fg);}
    /* 行序 ↑↓ 按钮（拖拽之外的键盘/单指针替代，见 attachRowMove）：行尾两个小方块。
       gap=4px 使 20px 按钮 + 4px 间距 = 24px 节距，与 ::before 的 24px 命中区恰好边贴边不重叠（2.5.8） */
    .pc-rmvgrp{flex:0 0 auto;display:inline-flex;gap:4px;}
    .pc-rmv{appearance:none;-webkit-appearance:none;position:relative;flex:0 0 auto;width:20px;height:20px;padding:0;border-radius:5px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs);line-height:18px;}
    @media (hover:hover){.pc-rmv:hover{background:rgba(var(--pc-w),.1);}}
    .pc-rmv:disabled{opacity:.3;cursor:default;}
    /* checkable sortlist（卡车争夺）：每行行首一枚 checkbox 控制该物品是否参与匹配，取消勾选整行置灰但仍可拖拽排序 */
    .pc-scheck{flex:0 0 auto;width:15px;height:15px;margin:0;cursor:pointer;accent-color:#4aa3ff;}
    .pc-srow.pc-srowoff .pc-sname{opacity:.42;}
    .pc-srow.pc-srowoff .pc-srank{opacity:.3;}
    /* 槽位网格字段（type:'slotgrid'，快捷战斗触屏条的按钮布局）：左侧金色九宫格 = 已装配，
       右侧中性九宫格 = 未装配（无文字标签，全靠边框颜色区分）。项只能拖拽（pointer 绑定在
       type module 里，见 slotgrid.js）：右格拖进左格即启用、左格换位、左格拖回右侧即移除；
       格子/网格上 touch-action:none 防面板滚动抢手势。
       两栏之间一条实心浅蓝双向箭头（纯装饰，SVG 一条 path 填充，描边在窄尺寸下显细）：
       自身宽 clamp(15~18px)、两侧间距 5px，中缝 25~28px，整组居中，富余留白落在面板两侧；
       窄屏格子 40→36/32px 给它腾位，否则 320 视口两栏会横向溢出。 */
    .pc-slotgrid{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;
      --pc-sg-cell:clamp(32px,10vw,40px);}
    .pc-sgtitle{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-sgcols{display:flex;align-items:center;justify-content:center;gap:5px;width:100%;}
    .pc-sggrid,.pc-sgpoolgrid{flex:0 0 auto;display:grid;gap:3px;padding:2px;border-radius:10px;
      -webkit-user-select:none;user-select:none;}
    .pc-sggrid{border:1px solid rgba(232,197,106,.9);background:rgba(232,197,106,.07);}
    .pc-sgpoolgrid{border:1px dashed rgba(var(--pc-w),.3);}
    .pc-sgswap{flex:0 0 clamp(15px,3.6vw,18px);display:flex;align-items:center;pointer-events:none;
      color:rgba(127,196,255,.95);}
    .pc-sgvec{display:block;width:100%;height:18px;filter:drop-shadow(0 0 2.5px rgba(127,196,255,.38));}
    .pc-sgvec path{fill:currentColor;}
    .pc-sgcell{display:flex;align-items:center;justify-content:center;height:var(--pc-sg-cell);border-radius:7px;
      border:1px dashed rgba(var(--pc-w),.22);font-weight:700;font-size:var(--pc-fs-l1);color:var(--pc-fg);}
    .pc-sggrid .pc-sgcell{border-color:rgba(232,197,106,.45);}
    .pc-sgcell.pc-sgon{border-style:solid;border-color:#e8c56a;background:rgba(232,197,106,.16);cursor:grab;touch-action:none;}
    .pc-sgcell.pc-sgpon{border-style:solid;border-color:rgba(var(--pc-w),.45);background:rgba(var(--pc-w),.06);cursor:grab;touch-action:none;}
    .pc-sgcell.pc-sgon:active,.pc-sgcell.pc-sgpon:active{cursor:grabbing;}
    .pc-sgcell.pc-sgdrag{opacity:.35;}
    .pc-sgcell.pc-sghover{border-color:var(--pc-blue);background:rgba(94,179,232,.28);}
    .pc-sgpoolgrid.pc-sghover{outline:1px dashed var(--pc-blue);outline-offset:2px;}
    /* 领取优先级清单：整池奖励只能整行拖拽调序，无独立移动按钮（↑/↓ 已退役，见 mountSortList） */
    /* 物品清单字段（type:'itemlist'，秘境拾取）：行不可增删，每行 [拖拽 序号] 名称 [数字(0=占位显示上限/无上限)] [拾] [店]。
       容器不单独限高/滚动（整块随面板 .pc-pane 统一滞动），避免清单内嵌滞动条。 */
    .pc-ilist{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    /* 同 .pc-slisttop：窄屏标题与说明放不下时整段换行 */
    .pc-ilisttop{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;row-gap:2px;}
    .pc-ilisttop > .pc-rngtitle{flex:0 0 auto;}
    .pc-irows{display:flex;flex-direction:column;gap:2px;width:100%;padding-right:2px;}
    .pc-irow{display:flex;align-items:center;gap:4px;padding:2px 4px;border-radius:4px;background:rgba(var(--pc-w),.03);}
    /* 可拖拽排序的 itemlist（fd.sortable）：只手柄可起拖（行内有输入框，整行起拖会抢焦点/选字）；
       手柄的 touch-action:none 见 .pc-shandle（保证触摸上 pointermove 不被滚动抢走）。 */
    .pc-irow.pc-sdragging{opacity:.35;}
    .pc-irows.pc-sgrabbing,.pc-irows.pc-sgrabbing .pc-shandle{cursor:grabbing;}
    .pc-irank{flex:0 0 auto;width:18px;text-align:right;opacity:.6;font-variant-numeric:tabular-nums;}
    .pc-irow.pc-irowoff .pc-irank{opacity:.3;}
    .pc-irow.pc-irowoff{opacity:.5;}
    .pc-ichk{flex:0 0 auto;width:14px;height:14px;margin:0;cursor:pointer;accent-color:#4aa3ff;}
    /* 渠道勾选标签（[拾取]/[商店]）：勾选框+文字紧排，亮色文字避免整行发灰；置灰渠道（disabled）单独降透明+禁选光标 */
    .pc-ichklbl{flex:0 0 auto;display:inline-flex;align-items:center;gap:2px;cursor:pointer;color:var(--pc-fg);font-size:var(--pc-fs-s1);}
    .pc-ichklbl input:disabled{cursor:not-allowed;}
    .pc-ichklbl:has(input:disabled){opacity:.4;cursor:not-allowed;}
    /* 名称固定列宽（.pc-iname 66px）保证输入框左对齐；主勾选（拾取）靠 margin-left:auto 把「拾取/商店」整组推到行右侧对齐成列 */
    .pc-ichkpush{margin-left:auto;}
    .pc-ichk2{flex:0 0 auto;width:14px;height:14px;margin:0;cursor:pointer;accent-color:#4aa3ff;}
    .pc-ichklbl2{margin-left:14px;}
    .pc-iname{flex:0 0 66px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--pc-fs-s1);color:var(--pc-fg);}
    /* fd.nameGrow：名称列改弹性填充（长物品名不截断，同行数字/勾选仍右对齐成列）；类写在 .pc-iname 之后靠源码顺序决胜特异度 */
    .pc-iname.pc-namegrow{flex:1 1 auto;min-width:0;}
    /* 数量输入列：按视口比例定宽 clamp(48~56px)，border-box 让宽度即为实际占位（原 content-box 64px 实际占 74px）。
       一行固定开销（手柄12+名称66+两枚渠道勾选38×2+间距14+↑↓44+gap）已锁死 ~232px，360 视口行宽仅 286px，
       原 74px 把行尾 ↑↓ 挤出 26px（溢出被 .pc-sec 裁掉）；48px 容得下 3 字占位「无上限」（内容 38px）+ 四位数字。 */
    .pc-imax{flex:0 0 auto;box-sizing:border-box;width:clamp(48px,13vw,56px);padding:2px 4px;border-radius:4px;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(0,0,0,.25);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s1);
      appearance:textfield;-moz-appearance:textfield;}
    /* 窄屏（≤430px 视口）行内间距 4→3：5 道间隙省 5px，让 48px 数量列在 360 视口也留出行尾余量（↑↓ 不再贴边） */
    @media (max-width:430px){.pc-irow{gap:3px;}}
    /* 隐藏 number 聚焦/悬停时的上下微调箭头：窄列（30px）会被箭头吃掉一半宽；键盘 ↑↓ 仍按 step 调，change 委托不受影响 */
    .pc-imax::-webkit-inner-spin-button,.pc-imax::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
    /* 背包上限 placeholder（cap=0 时的「无上限」）：与打野 .pc-hln 同款亮色，不被浏览器默认浅灰吞掉 */
    .pc-imax::placeholder{color:var(--pc-soft);opacity:1;}
    /* fd.maxCol 的窄输入列（抢购类「本期总上限」，顶多两位数）：border-box 30px + 居中，
       把宽度让给名称列；placeholder 由 fd.maxPlaceholder 给短符号（如 ∞），「无上限」三字塞不下 */
    .pc-imax.pc-imaxcap{box-sizing:border-box;width:30px;padding:2px 2px;text-align:center;}
    /* itemlist 表头行（fd.head）：与数据行同 .pc-irow 骨架逐列对齐；去行底/输入框外观，淡蓝小字区别于数据 */
    .pc-ihead{background:none;color:var(--pc-value);font-size:var(--pc-fs-s2);}
    .pc-ihead .pc-iname,.pc-ihead .pc-fval,.pc-ihead .pc-icost,.pc-ihead .pc-ichklbl{color:var(--pc-value);}
    .pc-ihead .pc-imax{border:none;background:none;color:var(--pc-value);}
    /* 表头勾选格：隐藏 checkbox 占位保宽（与数据行 label 同宽，保像素对齐）；勾选列不出表头词（用户决策） */
    /* fd.noMax 的钻石价列（代替「购买上限」输入列）：纯红数字无图标，红色对齐游戏内钻石花费读数，表未加载时置灰破折号；
       min-width 34 容四位数字（~29px），更宽的价格自动撑开（flex:auto + nowrap） */
    .pc-icost{flex:0 0 auto;min-width:34px;text-align:left;font-variant-numeric:tabular-nums;
      font-size:var(--pc-fs-s1);color:var(--pc-red);white-space:nowrap;}
    .pc-icost.pc-icostunk{color:var(--pc-muted);}
    /* itemlist 的只读总数量列（fd.stockText，如密所「全部商店该商品剩余之和」）：居中成列（2026-11-12 排版决策：价左对齐、三数量居中）。
       双类选择器 (0-2-0) 压过上方 .pc-fval 的 flex:0 0 auto——那一条源码顺序在后，单类写会被它抢走宽度行为 */
    .pc-fval.pc-istock{flex:0 0 24px;text-align:center;font-size:var(--pc-fs-s1);white-space:nowrap;}
    /* itemlist 的只读已抢列（fd.boughtText，如密所「该商品本期已抢购次数」）：与总数量列同居中成列；
       24px 容得下三位数（Σ库存上限 280），再宽就挤名称列 */
    .pc-fval.pc-ibought{flex:0 0 24px;text-align:center;font-size:var(--pc-fs-s1);white-space:nowrap;}
    /* 战备坞槽位清单（type:'dockslots'）：A 布局 —— 顺序预览环 + 紧凑单行 + 点行展开编辑 + 全宽添加 + 页签选择器。
       窄屏（360 视口）靠「行内只留 更换/×、编辑项收进展开区」避免折行；任何宽度都不产生横向滚动。 */
    .pc-dslots .pc-irows{gap:3px;}
    .pc-drows{display:flex;flex-direction:column;gap:3px;width:100%;}
    /* 顺序预览环：横向一排（= 大地图坞槽顺序），超宽时自身横向滚动而不换行 */
    .pc-dpreview{display:flex;align-items:flex-start;gap:6px;width:100%;overflow-x:auto;padding:2px 0 4px;}
    .pc-dpv{flex:0 0 auto;display:flex;flex-direction:column;align-items:center;gap:1px;padding:0;border:none;
      background:transparent;cursor:pointer;color:var(--pc-title);font:inherit;}
    @media (hover:hover){.pc-dpv:hover .pc-dring{filter:brightness(1.18);}}
    .pc-dpvoff{opacity:.4;}
    .pc-dring{position:relative;display:block;width:30px;height:30px;border-radius:50%;padding:2px;box-sizing:border-box;
      background:conic-gradient(var(--dcol,var(--pc-blue)) var(--dp,100%),rgba(var(--pc-w),.12) 0);}
    .pc-dring > .pc-dthumb{width:100%;height:100%;border-radius:50%;border:none;background:var(--pc-thumb);}
    .pc-dt-ok{--dcol:#4fd18b;}
    .pc-dt-warn{--dcol:#e8b755;}
    .pc-dt-bad{--dcol:#e2665f;}
    .pc-dt-off{--dcol:#5b6a7d;}
    .pc-dpvnum{font-size:var(--pc-fs-s4);line-height:1;opacity:.65;font-style:normal;}
    /* 紧凑行：主体一行排开（手柄/序号/图标/名称+状态/更换/×），点主体展开编辑区 */
    .pc-drow{display:flex;flex-direction:column;gap:2px;padding:3px 4px;border-radius:6px;background:rgba(var(--pc-w),.03);}
    .pc-drow.pc-irowoff{opacity:.55;}
    .pc-drow.pc-sdragging{opacity:.35;}
    .pc-drows.pc-sgrabbing,.pc-drows.pc-sgrabbing .pc-shandle{cursor:grabbing;}
    .pc-drow.open{background:rgba(94,179,232,.12);}
    .pc-dmain{display:flex;align-items:center;gap:4px;min-width:0;cursor:pointer;border-radius:5px;}
    .pc-dmain:focus-visible{outline:1px solid var(--pc-blue);outline-offset:1px;}
    .pc-drank{flex:0 0 auto;width:14px;text-align:right;opacity:.6;font-style:normal;font-size:var(--pc-fs-s3);font-variant-numeric:tabular-nums;}
    .pc-dtext{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;line-height:1.25;}
    .pc-dtitle{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--pc-fs-s1);color:var(--pc-fg);}
    .pc-dmeta{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--pc-muted);font-style:normal;font-size:var(--pc-fs-s3);}
    .pc-dthumb{flex:0 0 auto;width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;
      border-radius:5px;border:1px solid rgba(var(--pc-w),.25);background:rgba(var(--pc-w),.06);
      overflow:hidden;font-size:var(--pc-fs-s3);color:var(--pc-value);line-height:1;}
    .pc-dthumb > img{width:100%;height:100%;object-fit:contain;display:block;}
    .pc-dring,.pc-dmini,.pc-dpicon{position:relative;}
    /* 预设槽编号：橙色圆底徽章 + 深棕数字（与坞内同口径） */
    .pc-dpnum{position:absolute;left:50%;top:auto;bottom:12%;transform:translateX(-50%);z-index:1;pointer-events:none;
      display:grid;place-items:center;border-radius:50%;font-style:normal;font-weight:800;line-height:1;
      color:#3a1a00;font-variant-numeric:tabular-nums;
      background:radial-gradient(circle at 36% 28%,#ffe08a 0%,#ffb23f 45%,#e88212 100%);
      border:1px solid rgba(28,13,0,.92);
      box-shadow:inset 0 1px 1px rgba(var(--pc-w),.55),inset 0 -1px 2px rgba(120,45,0,.35),
        0 1px 3px rgba(0,0,0,.65),0 0 0 1px rgba(255,180,60,.28);}
    .pc-dring > .pc-dpnum{width:11px;height:11px;font-size:7px;}
    .pc-dmini > .pc-dpnum{width:12px;height:12px;font-size:8px;}
    .pc-dpicon > .pc-dpnum{width:10px;height:10px;font-size:6px;}
    .pc-dring > .pc-dpnum.long,.pc-dmini > .pc-dpnum.long,.pc-dpicon > .pc-dpnum.long{
      width:auto;padding:0 2px;border-radius:999px;font-size:6px;}
    .pc-dnohero > .pc-dthumb{align-items:flex-start;padding-top:2px;}
    /* 圆形上下文内缩，与大世界 HUD 口径对齐（HUD：图/进度环直径 ≈ 63%，暗底留边 ≈ 19%）：
       坞槽进度环/详情小环 66%，选择器圆标 80%；立绘比例各异，满铺会顶到圆环被裁 */
    .pc-dring > .pc-dthumb > img,
    .pc-dmini > .pc-dthumb > img{width:66%;height:66%;}
    .pc-dpicon .pc-dthumb > img{width:80%;height:80%;}
    /* 行内类型小标签（机甲/兵种）：淡蓝底色，紧贴名称前 */
    .pc-dkind{flex:0 0 auto;margin-right:3px;padding:0 3px;border-radius:3px;background:rgba(94,179,232,.22);
      color:var(--pc-value);font-style:normal;font-size:var(--pc-fs-s3);line-height:14px;vertical-align:1px;}
    /* 行内等级（类型标签之后、名称之前） */
    .pc-dlv{flex:0 0 auto;margin-right:3px;color:var(--pc-muted-2);font-style:normal;font-size:var(--pc-fs-s3);
      line-height:14px;vertical-align:1px;font-variant-numeric:tabular-nums;}
    .pc-drep{flex:0 0 auto;height:20px;padding:0 6px;border-radius:5px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s3);line-height:18px;}
    @media (hover:hover){.pc-drep:hover{background:rgba(var(--pc-w),.1);}}
    .pc-ddel{flex:0 0 auto;width:18px;height:18px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-ddel:hover{color:var(--pc-red-strong);}}
    /* 展开编辑区：目标步进 + 快捷值 + 启用/排序/移出 */
    .pc-dedit{display:flex;flex-direction:column;gap:5px;margin:2px 0 1px;padding:6px;border-radius:6px;
      background:rgba(0,0,0,.2);border:1px solid rgba(var(--pc-w),.08);}
    .pc-dedit[hidden]{display:none;}
    .pc-deditrow{display:flex;align-items:center;flex-wrap:wrap;gap:6px;}
    .pc-deditlbl{flex:0 0 auto;color:var(--pc-soft);font-size:var(--pc-fs-s1);}
    .pc-dstepgrp{display:inline-flex;align-items:center;gap:2px;}
    /* 兵种保有量目标步进：[-][数字][+] 三段紧排，数字列 52px 容四位数 */
    .pc-dtarget{flex:0 0 auto;box-sizing:border-box;width:52px;padding:2px 2px;text-align:center;border-radius:4px;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(0,0,0,.25);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s1);
      appearance:textfield;-moz-appearance:textfield;}
    .pc-dtarget::-webkit-inner-spin-button,.pc-dtarget::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
    .pc-dstep{width:18px;height:20px;line-height:18px;font-size:var(--pc-fs-s2);}
    .pc-dchips{display:flex;flex-wrap:wrap;gap:4px;}
    .pc-dchip{flex:0 0 auto;height:22px;padding:0 8px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(94,179,232,.5);background:rgba(94,179,232,.12);color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s3);}
    @media (hover:hover){.pc-dchip:hover{background:rgba(94,179,232,.28);}}
    .pc-dactions{gap:6px;}
    .pc-dbtn{flex:0 0 auto;height:22px;padding:0 8px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.35);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s3);}
    @media (hover:hover){.pc-dbtn:hover{background:rgba(var(--pc-w),.1);}}
    .pc-dbtn:disabled{opacity:.35;cursor:default;}
    .pc-ddanger{margin-left:auto;color:var(--pc-red);border-color:rgba(255,120,120,.45);}
    @media (hover:hover){.pc-ddanger:hover{background:rgba(255,90,90,.15);}}
    /* 全宽添加按钮（已满时禁用并改文案） */
    .pc-dadd{width:100%;height:28px;border-radius:7px;cursor:pointer;border:1px dashed rgba(94,179,232,.6);
      background:rgba(94,179,232,.08);color:var(--pc-value);font:inherit;font-size:var(--pc-fs-s1);}
    @media (hover:hover){.pc-dadd:hover{background:rgba(94,179,232,.2);}}
    .pc-dadd:disabled{border-style:solid;border-color:rgba(var(--pc-w),.2);color:var(--pc-muted);background:transparent;cursor:default;}
    /* 选择器（瞬态，不入配置）：类别磁贴 →（可选军种二级磁贴）→ 两列单位网格 */
    .pc-dpick{width:100%;padding:6px;border-radius:8px;border:1px solid rgba(94,179,232,.45);
      background:var(--pc-surf-pick);box-sizing:border-box;}
    .pc-dpick[hidden]{display:none;}
    .pc-dpickhead{display:flex;align-items:center;gap:6px;margin-bottom:6px;}
    .pc-dpickttl{flex:1 1 auto;font-size:var(--pc-fs-s1);color:var(--pc-title);}
    .pc-dpickx{flex:0 0 auto;width:20px;height:20px;padding:0;border-radius:5px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s1);line-height:18px;}
    @media (hover:hover){.pc-dpickx:hover{background:rgba(var(--pc-w),.1);}}
    /* 选择器列表不内滚：整表撑开交给面板整体滚动（避免嵌套滚动条抢滚动/观感突兀） */
    .pc-dpickgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;}
    .pc-dpickitem{display:flex;align-items:center;gap:4px;min-width:0;padding:3px 4px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.3);background:rgba(var(--pc-w),.04);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s3);text-align:left;}
    @media (hover:hover){.pc-dpickitem:hover{border-color:var(--pc-blue);background:rgba(94,179,232,.18);}}
    .pc-dpickitem.pc-dpickused{opacity:.35;cursor:not-allowed;}
    .pc-dpicktxt{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px;line-height:1.2;}
    .pc-dpicknm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-dpickmeta{display:flex;align-items:baseline;gap:3px;overflow:hidden;white-space:nowrap;color:var(--pc-muted);font-size:var(--pc-fs-s4);}
    .pc-dlv{flex:0 0 auto;color:var(--pc-fg);font-size:var(--pc-fs-s3);} /* 与名称同色同字号，不做徽标 */
    .pc-dcmb{overflow:hidden;text-overflow:ellipsis;color:var(--pc-muted);}
    .pc-dsep{flex:0 0 auto;color:var(--pc-muted);}
    /* 坞槽图标网格（新交互）：圆形大图标 + 拖拽排序 + 角标删除 + 选中详情 */
    .pc-dghint{color:var(--pc-muted);font-size:var(--pc-fs-s3);}
    .pc-dgrid{display:flex;flex-wrap:wrap;align-items:flex-start;--dslot:clamp(36px,10vw,44px);gap:14px 8px;padding:18px 0 4px;}
    .pc-dslotwrap{position:relative;flex:0 0 auto;width:var(--dslot);height:var(--dslot);}
    .pc-dslot{display:block;width:100%;height:100%;padding:0;border:0;border-radius:50%;background:none;cursor:grab;
      touch-action:none;-webkit-tap-highlight-color:transparent;transition:transform .12s ease;}
    .pc-dslot:active{cursor:grabbing;}
    .pc-dslot:focus-visible{outline:none;}
    .pc-dslot:focus-visible .pc-dring{outline:2px solid var(--pc-value);outline-offset:3px;}
    .pc-dgrid .pc-dring{width:100%;height:100%;}
    /* 选中态不加第二层环：放大浮起 + 序号角标高亮，进度环保持唯一 */
    .pc-dslotwrap.sel .pc-dslot{transform:scale(1.08);}
    .pc-dslotwrap.sel .pc-dring{filter:brightness(1.1);box-shadow:0 5px 12px rgba(0,0,0,.5);}
    .pc-dslotwrap.sel .pc-dnum{background:#2f6ea8;border-color:#7cc0f5;color:#fff;}
    .pc-dslotwrap.pc-sdragging{opacity:.35;}
    .pc-dgrid.pc-sgrabbing .pc-dslot{cursor:grabbing;}
    .pc-dnum{position:absolute;left:-3px;bottom:-5px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;
      border:1px solid #33506a;background:#0a1219;color:#cfe0ef;font-size:var(--pc-fs-s4);font-style:normal;
      line-height:14px;text-align:center;pointer-events:none;box-sizing:border-box;}
    .pc-dx{position:absolute;right:-10px;top:-10px;display:grid;place-items:center;width:30px;height:30px;
      padding:0;border:0;background:none;cursor:pointer;-webkit-tap-highlight-color:transparent;}
    .pc-dxdot{display:grid;place-items:center;flex:none;box-sizing:border-box;width:20px;height:20px;min-width:20px;max-width:20px;
      min-height:20px;max-height:20px;aspect-ratio:1;border:1px solid #6b3036;border-radius:50%;
      background:#2a1317;box-shadow:0 0 0 2px #0d161f;color:var(--pc-red);line-height:1;pointer-events:none;}
    .pc-dxdot svg{display:block;width:9px;height:9px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;}
    @media (hover:hover){.pc-dx:hover .pc-dxdot{border-color:#b3454f;background:#451a20;color:#fff;}}
    .pc-daddslot{flex:0 0 auto;display:grid;place-items:center;width:var(--dslot);height:var(--dslot);padding:0;border-radius:50%;
      border:2px dashed rgba(94,179,232,.6);background:rgba(94,179,232,.06);color:var(--pc-value);cursor:pointer;
      -webkit-tap-highlight-color:transparent;}
    .pc-dplus{font-size:24px;line-height:1;pointer-events:none;}
    @media (hover:hover){.pc-daddslot:hover{border-color:var(--pc-gold);color:var(--pc-gold);background:rgba(240,195,82,.08);}}
    /* 分组卡片（一组一行）：标题栏（名称/槽数/上移/下移/删除）+ 组内图标网格；拖入空组时整格高亮 */
    .pc-dgroupstack{display:flex;flex-direction:column;gap:10px;}
    .pc-dgroup{padding:7px 7px 4px;border:1px solid rgba(94,179,232,.38);border-radius:8px;background:rgba(var(--pc-w),.045);box-shadow:0 1px 2px rgba(0,0,0,.2);}
    .pc-dghead{display:flex;align-items:center;gap:6px;}
    .pc-dgtitle{flex:1 1 auto;min-width:0;height:24px;padding:0 7px;border-radius:6px;box-sizing:border-box;
      border:1px solid rgba(var(--pc-w),.22);background:rgba(0,0,0,.22);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s1);}
    .pc-dgtitle:focus{outline:none;border-color:var(--pc-blue);background:rgba(0,0,0,.35);}
    .pc-dgcount{flex:0 0 auto;color:var(--pc-muted);font-size:var(--pc-fs-s3);white-space:nowrap;}
    .pc-dgactions{flex:0 0 auto;display:flex;gap:3px;}
    .pc-dgbtn{width:22px;height:22px;padding:0;border-radius:5px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.25);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s2);line-height:1;}
    @media (hover:hover){.pc-dgbtn:not(:disabled):hover{background:rgba(var(--pc-w),.1);}}
    .pc-dgbtn.del{color:var(--pc-red);border-color:rgba(255,140,120,.35);}
    .pc-dgbtn:disabled{opacity:.35;cursor:default;}
    .pc-dgrid.pc-ddrop{border-radius:7px;outline:2px dashed rgba(94,179,232,.65);outline-offset:2px;background:rgba(94,179,232,.07);}
    .pc-daddgroup{height:28px;border-radius:7px;cursor:pointer;border:1px dashed rgba(94,179,232,.5);
      background:transparent;color:var(--pc-value);font:inherit;font-size:var(--pc-fs-s2);}
    @media (hover:hover){.pc-daddgroup:hover{border-color:var(--pc-gold);color:var(--pc-gold);background:rgba(240,195,82,.07);}}
    /* 槽位快捷键：图标左上角角标 + 详情区捕获键帽（提示贴键帽下方，窄屏限宽防溢出） */
    .pc-dslotkhk{position:absolute;left:-4px;top:-6px;min-width:15px;height:15px;padding:0 3px;border-radius:5px;
      border:1px solid #3b5a76;background:#0c1a26;color:var(--pc-value);font-size:var(--pc-fs-s4);font-style:normal;
      line-height:13px;text-align:center;pointer-events:none;box-sizing:border-box;}
    .pc-dhk{flex:0 0 auto;display:flex;align-items:center;gap:4px;position:relative;margin-left:auto;}
    .pc-dhkcap{min-width:34px;height:26px;padding:0 7px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.28);background:rgba(var(--pc-w),.06);color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s2);}
    .pc-dhkcap.on{border-color:var(--pc-blue);background:rgba(94,179,232,.18);color:var(--pc-title);}
    @media (hover:hover){.pc-dhkcap:hover{border-color:var(--pc-value);}}
    .pc-dhkclr{width:20px;height:20px;padding:0;border-radius:5px;cursor:pointer;
      border:1px solid rgba(255,180,140,.35);background:transparent;color:var(--pc-red);font:inherit;line-height:1;}
    .pc-dhkinput{width:74px;height:26px;padding:0 6px;border-radius:6px;box-sizing:border-box;
      border:1px solid var(--pc-blue);background:rgba(0,0,0,.35);color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s2);}
    .pc-dhkinput:focus{outline:none;}
    .pc-dhkerr{position:absolute;right:0;top:30px;z-index:3;max-width:min(220px,72vw);padding:3px 6px;border-radius:5px;
      border:1px solid rgba(255,140,120,.5);background:rgba(42,19,23,.96);color:var(--pc-red);
      font-size:var(--pc-fs-s4);line-height:1.35;}
    .pc-dgrouprow{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:8px;}
    .pc-dgroupsel{height:24px;padding:0 6px;border-radius:6px;border:1px solid rgba(var(--pc-w),.3);
      background:rgba(0,0,0,.25);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s3);}
    .pc-ddetail{margin-top:4px;}
    .pc-dempty{padding:14px 12px;border:1px dashed rgba(var(--pc-w),.16);border-radius:8px;color:var(--pc-muted);
      font-size:var(--pc-fs-s3);text-align:center;}
    .pc-dpanel{padding:8px 9px;border:1px solid rgba(var(--pc-w),.1);border-radius:8px;background:rgba(0,0,0,.2);}
    .pc-dhead{display:flex;align-items:center;gap:8px;}
    .pc-dmini{flex:0 0 auto;display:grid;place-items:center;width:34px;height:34px;padding:2px;box-sizing:border-box;
      border-radius:50%;background:conic-gradient(var(--dcol,var(--pc-blue)) var(--dp,100%),rgba(var(--pc-w),.12) 0);}
    .pc-dmini > .pc-dthumb{width:100%;height:100%;border:none;border-radius:50%;background:var(--pc-thumb);}
    .pc-dmeta{flex:1 1 auto;min-width:0;}
    .pc-dname{font-size:var(--pc-fs-s1);color:var(--pc-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-dsub{color:var(--pc-muted);font-size:var(--pc-fs-s3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-dstatrow{display:flex;flex-wrap:wrap;align-items:baseline;gap:3px 10px;margin-top:7px;
      font-size:var(--pc-fs-s3);color:var(--pc-muted);}
    .pc-dstatrow b{font-weight:500;color:var(--pc-fg);}
    .pc-dgap{color:var(--pc-red);}
    .pc-dbar{height:5px;margin-top:4px;border-radius:3px;background:rgba(var(--pc-w),.12);overflow:hidden;}
    .pc-dbar i{display:block;height:100%;border-radius:3px;background:linear-gradient(90deg,#e8b755,#ffd97a);}
    .pc-dbar.ok i{background:linear-gradient(90deg,#4fd18b,#8fe0b0);}
    .pc-dtargetrow{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:8px;}
    .pc-dstep{width:22px;height:22px;padding:0;border-radius:5px;border:1px solid rgba(var(--pc-w),.35);
      background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s1);line-height:1;cursor:pointer;}
    @media (hover:hover){.pc-dstep:hover{background:rgba(var(--pc-w),.1);}}
    .pc-dchips{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;}
    .pc-dactions{display:flex;align-items:center;gap:6px;margin-top:7px;}
    /* 添加器第一段：类别磁贴（机甲/陆/海/空，后续分组由描述符扩展）；不内滚，随面板撑开 */
    .pc-dpickgroups{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;}
    .pc-dgrouptile{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-height:54px;padding:7px 9px;
      border-radius:7px;cursor:pointer;border:1px solid rgba(94,179,232,.35);background:rgba(94,179,232,.08);
      color:var(--pc-fg);font:inherit;text-align:left;}
    .pc-dgname{font-size:var(--pc-fs-s1);}
    .pc-dgsub{font-size:var(--pc-fs-s4);color:var(--pc-muted);}
    .pc-dgrouptile.off{opacity:.4;cursor:not-allowed;}
    @media (hover:hover){.pc-dgrouptile:not(.off):hover{border-color:var(--pc-blue);background:rgba(94,179,232,.2);}}
    .pc-dback{flex:0 0 auto;width:24px;height:24px;padding:0;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.3);background:transparent;color:var(--pc-title);font:inherit;
      font-size:var(--pc-fs-l1);line-height:1;}
    @media (hover:hover){.pc-dback:hover{background:rgba(var(--pc-w),.1);}}
    .pc-dpickitem{min-height:48px;padding:6px 7px;}
    .pc-dpickused{opacity:.35;cursor:not-allowed;}
    .pc-dpicon{display:grid;place-items:center;flex:0 0 auto;width:28px;height:28px;border-radius:50%;
      border:1px solid rgba(var(--pc-w),.25);background:radial-gradient(circle at 34% 26%,#2b4053,#131e28);overflow:hidden;}
    .pc-dpicon .pc-dthumb{width:28px;height:28px;border:none;border-radius:50%;background:transparent;}
    .pc-dtag{flex:0 0 auto;padding:0 2px;border:1px solid rgba(var(--pc-w),.2);border-radius:4px;
      color:var(--pc-muted);font-size:var(--pc-fs-s4);}
    .pc-dcheck{flex:0 0 auto;color:#e8b755;font-size:var(--pc-fs-l2);line-height:1;}
    /* 只读信息表格（type:'infogrid'，如密所状态：归属区/等级/状态/倒计时）：一行一条记录，
       行包 div 用 display:contents 把格子直接挂到父栅格，列宽由内联 grid-template-columns:repeat(N,max-content) 给出
       ——所有行共用同一套列宽，因此「上下严格对齐」不依赖等宽字体（CJK/数字混排下靠空格填充会错位） */
    .pc-igraph{display:grid;gap:2px 10px;width:100%;margin:2px 0 6px;font-size:var(--pc-fs-s1);
      align-items:center;justify-content:start;}
    .pc-igrow{display:contents;}
    .pc-igcell{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
      font-variant-numeric:tabular-nums;color:var(--pc-fg);}
    .pc-igright{text-align:right;}
    .pc-ighead-cell{color:var(--pc-value);font-size:var(--pc-fs-s2);opacity:.85;}
    .pc-ignone{grid-column:1/-1;color:var(--pc-muted);}
    .pc-row input[type=checkbox]{width:16px;height:16px;cursor:pointer;flex:0 0 auto;}
    /* 联盟集结目标紧凑表（type:'rallygrid'）：一行一目标的多行表 [目标名][编队下拉][延迟入队(秒)输入][每日上限输入][今日已打文本][启用checkbox]，
       列头与数据行共用同一 6 列 CSS Grid（行包 div 靠 display:contents 将子格直接挂到父栅格），窄面板下输入框弹性收缩、标签只占必要宽度；
       目标名列取 minmax(38px,1.6fr)：行集由运行时目录给出，学习行的标签（如「雷达集结怪#94」）比旧手写三行长，定宽会跨列溢出；
       320/360 必须整行单行不折行（实测 320 卡内容 250px：输入 ~36px、编队下拉 52px；360：输入 ~44px、下拉 57px） */
    .pc-rg{display:grid;grid-template-columns:minmax(38px,1.6fr) clamp(52px,16vw,58px) minmax(0,1fr) minmax(0,1fr) clamp(22px,6.5vw,32px) 30px;
      gap:clamp(3px,1vw,6px);align-items:center;width:100%;margin:6px 0 10px;font-size:var(--pc-fs-s1);}
    .pc-rghead{display:contents;}
    .pc-rghead > .pc-rgcell{color:var(--pc-value);font-size:var(--pc-fs-s2);opacity:.85;text-align:center;white-space:nowrap;
      overflow:hidden;text-overflow:ellipsis;}
    .pc-rghead > .pc-rgc-0{text-align:left;}
    /* 窄屏（≤430px）表头允许两行：6 列固定模板下长表头保持 nowrap 会被省略号
       硬切（320/360 实测），表头比数据行多占一行高度可接受；桌面档保持单行，title 悬停看全文 */
    @media (max-width:430px){
      .pc-rghead > .pc-rgcell{white-space:normal;line-height:1.25;overflow:visible;text-overflow:clip;}
    }
    .pc-rgrow{display:contents;}
    .pc-rgrow > .pc-rgcell{display:flex;align-items:center;justify-content:center;gap:2px;min-width:0;}
    .pc-rgrow > .pc-rgc-0{justify-content:flex-start;color:var(--pc-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    /* 行内战斗预设下拉（单兵 / 战斗1~8）：固定窄列，文字居中；选项弹层由原生 select 撑到内容宽，不受列宽限制 */
    .pc-rgrow > .pc-rgcell select.pc-rgsel{width:100%;min-width:0;box-sizing:border-box;padding:2px 0;border-radius:5px;
      border:1px solid rgba(var(--pc-w),.4);background:var(--pc-surf-sel);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s2);
      text-align:center;cursor:pointer;}
    .pc-rgrow > .pc-rgcell select.pc-rgsel:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);}
    .pc-rgrow > .pc-rgcell input[type=number].pc-rgin{width:100%;min-width:0;padding:2px 4px;border-radius:5px;
      box-sizing:border-box;border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.06);
      color:var(--pc-fg);font:inherit;font-variant-numeric:tabular-nums;}
    /* 窄列（320 下约 36px）隐藏数字框 spinner：否则原生箭头吃掉近半宽度、三位数被裁 */
    .pc-rgrow > .pc-rgcell input[type=number].pc-rgin::-webkit-inner-spin-button,
    .pc-rgrow > .pc-rgcell input[type=number].pc-rgin::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
    .pc-rgrow > .pc-rgcell input[type=number].pc-rgin:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);
      background:rgba(120,180,255,.10);}
    .pc-rgrow > .pc-rgcell input[type=number].pc-rgin::placeholder{color:var(--pc-soft);opacity:1;}
    .pc-rgrow > .pc-rgcell input[type=number].pc-rgin:focus::placeholder{color:transparent;}
    .pc-rgrow > .pc-rgcount{width:100%;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-rgchk{width:15px;height:15px;cursor:pointer;flex:0 0 auto;}
    /* 自学习行的×删除按钮（仅学习行出现，在勾选格的 checkbox 右侧）：与勾选同格共存，靠上边 grid 末列 30px 撑开；
       宽度收在 12px 使末格内容（15 checkbox + 2 gap + 12）不超 30px 列宽（24px 命中区由下方伪元素扩，不占布局） */
    .pc-rgdel{flex:0 0 auto;width:12px;height:18px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l2);line-height:18px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-rgdel:hover{color:var(--pc-red-strong);}}
    /* 非学习行的隐形删除槽：与 .pc-rgdel 同宽同高占位，使每行末格内容宽恒为 checkbox+gap+槽，
       checkbox 的 x 不随×有无逐行偏移（条件性内容错列教训，同异能秘境角标占位方案） */
    .pc-rgdelna{flex:0 0 auto;width:12px;height:18px;visibility:hidden;}
    /* 单下拉与数字输入同宽对齐（二轮收口 UI 反馈）：number 固定 96px border-box，select intrinsic 宽随选项文本
       伸缩会出现「select 比 input 窄、左缘参差」→ min-width 抬到同档 96px + border-box 同口径；
       长选项面板仍允许长到 150px（不截断），tripick/ctrlrow 的等分收缩规则在下方覆盖本 min-width */
    .pc-row select.pc-fsel{box-sizing:border-box;min-width:96px;max-width:150px;flex:0 0 auto;padding:3px 6px;border-radius:6px;
      border:1px solid rgba(var(--pc-w),.4);background:var(--pc-surf-sel);color:var(--pc-fg);font:inherit;}
    /* 行内多下拉（type:'tripick'，如异能兽培育属相/品种/品质同一行）与一行多控件（type:'ctrlrow'，
       如惧星集结「等级/方式/战斗预设/今日已打」）共用：标签只占文字宽，控件在剩余空间里等分收缩。
       用 .pc-row > 提升特异度，压过通用的 .pc-row > span{flex:1}（否则两个 span 各占一半、控件会撑破右边界） */
    .pc-row > .pc-triolab{flex:0 0 auto;}
    .pc-row > .pc-trio{display:flex;gap:4px;flex:1 1 auto;min-width:0;}
    .pc-trio select.pc-fsel{flex:1 1 0;min-width:0;width:auto;max-width:none;padding:3px 4px;font-size:var(--pc-fs-s1);}
    /* ctrlrow 可选列头（fd.head，如夺宝奇兵各场模式矩阵）：头行与数据行同构（标签格隐藏复刻等宽），
       列 span 等分居中，字号/色同 infogrid 列头口径；margin 收紧贴住数据行 */
    .pc-crihead{margin:2px 0 0;}
    .pc-crihead .pc-trio > span{flex:1 1 0;min-width:0;font-size:var(--pc-fs-s2);color:var(--pc-value);text-align:center;}
    /* ctrlrow 里的只读格（.pc-fval）：同样等分收缩，靠右对齐与其他只读值一致。
       必须写在下方 .pc-fval 之后：两条同为 (0-2-1) 特异度，靠源码顺序决胜，否则 .pc-fval 的 flex:0 0 auto 会赢 */
    .pc-fval{font-variant-numeric:tabular-nums;color:var(--pc-value);opacity:.9;flex:0 0 auto;
      text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-trio span.pc-ftri{flex:1 1 0;min-width:0;width:auto;text-align:right;}
    /* 只读 text 字段的多行变体（fd.multiline，如次元矿洞今日进度）：标签在上、值整行，pre-line 保留换行不截断 */
    .pc-rowcol{flex-direction:column;align-items:flex-start;gap:2px;}
    .pc-fvalml{white-space:pre-line;overflow:visible;text-overflow:clip;text-align:left;flex:0 0 auto;width:100%;line-height:1.6;}
    /* 只读 text 的「同行多行」变体（fd.multiline + fd.inline）：标签与值同行，值靠右 pre-line 换行，顶对齐使首行与标签齐平 */
    .pc-rowtop{align-items:flex-start;}
    .pc-fvalhl{white-space:pre-line;text-align:right;overflow:visible;text-overflow:clip;line-height:1.6;}
    /* 区间规则字段（type:'ranges'，如联盟机甲按召唤所需碎片数分段配代捐枚数）：
       行可动态增删，因此交互走事件委托（见 wirePanel），不能逐个绑控件。
       行的视觉语法就是区间记法「[ 0 ~ 300 ) → 3」；列头与数据行共用同一套格子模板，所以括号类占位符在列头里只是隐藏而非删掉 */
    .pc-rng{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    .pc-rngtop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-rngtitle{font-size:var(--pc-fs-s1);opacity:.9;font-weight:600;}
    /* 中文小字下限 11px：再小就没有 hinting，在深色底上会发灰发虚；弱化靠颜色而不是缩字号 */
    .pc-rnghint{font-size:var(--pc-fs-s2);opacity:.62;line-height:1.5;}
    .pc-rngrow{display:flex;align-items:center;gap:4px;}
    /* 列宽用 flex 均分而非固定 px：卡片内容区只有两百多 px，固定宽会把行撑到面板外 */
    .pc-rngrow input[type=number]{flex:1 1 0;min-width:0;width:auto;padding:3px 5px;border-radius:6px;box-sizing:border-box;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.06);color:var(--pc-fg);font:inherit;
      font-variant-numeric:tabular-nums;text-align:right;appearance:textfield;-moz-appearance:textfield;}
    .pc-rngrow input[type=number]:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);background:rgba(120,180,255,.10);}
    .pc-rngrow input[type=number]::-webkit-inner-spin-button,
    .pc-rngrow input[type=number]::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
    /* 括号 / 波浪号 / 箭头：不参与伸缩，也不给数字框抢宽 */
    .pc-rngop{flex:0 0 auto;min-width:7px;text-align:center;font-size:var(--pc-fs-s1);opacity:.7;}
    .pc-rnghead .pc-rngop{visibility:hidden;}
    .pc-rnglbl{flex:1 1 0;min-width:0;font-size:var(--pc-fs-s2);opacity:.72;text-align:center;letter-spacing:.2px;}
    .pc-rngdelcol{flex:0 0 18px;}
    .pc-rngdel{flex:0 0 18px;width:18px;height:22px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l1);line-height:22px;cursor:pointer;}
    @media (hover:hover){.pc-rngdel:hover{color:var(--pc-red-strong);}}
    /* 多选开关组字段（type:'multiopts'，次元矿洞矿种）：标题行（左标题 + 右全选/清空）+ 下方紧凑网格。
       网格用 auto-fill 小盒，窄卡片下一行排几个自适应；选项由配置表运行时枚举，数量不定。 */
    .pc-mopts{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    .pc-mopstop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-mopttitle{font-size:var(--pc-fs-s1);opacity:.9;font-weight:600;}
    .pc-moptacts{display:flex;align-items:center;gap:6px;flex:0 0 auto;}
    /* 已选/上限计数（fd.maxSelect）：与全选/清空同组靠右 */
    .pc-moptcount{font-size:var(--pc-fs-s2);opacity:.7;font-variant-numeric:tabular-nums;}
    .pc-moptall,.pc-moptnone{padding:1px 8px;border-radius:6px;cursor:pointer;font:inherit;font-size:var(--pc-fs-s2);
      border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);}
    @media (hover:hover){.pc-moptall:hover,.pc-moptnone:hover{background:rgba(var(--pc-w),.1);}}
    .pc-moptgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(72px,1fr));gap:4px 8px;width:100%;}
    .pc-mopt{display:flex;align-items:flex-start;gap:4px;font-size:var(--pc-fs-s1);min-width:0;cursor:pointer;line-height:1.3;}
    /* checkbox 左右外边距收窄到 2px（浏览器默认 4/3px 会白吃掉窄列宽度，间距统一交给 gap） */
    .pc-mopt input[type=checkbox]{width:14px;height:14px;cursor:pointer;flex:0 0 auto;margin:1px 2px 0;}
    /* 达勾选上限后的未选项（fd.maxSelect）：置灰不可点，与已选项拉开对比 */
    .pc-mopt.pc-moptdis{opacity:.42;cursor:default;}
    .pc-mopt input[type=checkbox]:disabled{cursor:default;}
    /* 选项名超列宽时换行完整显示，不截断（机甲/场地等长名）；anywhere 让 min-content 可收缩，窄列也能断行 */
    .pc-mopt span,.pc-mopt{white-space:normal;overflow-wrap:anywhere;}
    /* 短标签字段（fd.nowrap）：禁止折字，列宽不够时由 grid track 的 min-content 撑开列而不是把两字拆两行 */
    .pc-mopt.pc-moptnw{white-space:nowrap;overflow-wrap:normal;}
    /* 矩阵布局（fd.matrix）：原生 table，border-spacing:0 + 单侧边框避免双线，圆角生效 */
    table.pc-mmtx{width:100%;border-collapse:separate;border-spacing:0;font-size:var(--pc-fs-s2);
      border:1px solid rgba(var(--pc-w),.15);border-radius:6px;overflow:hidden;}
    .pc-mmtx th,.pc-mmtx td{padding:5px 8px;text-align:center;
      border-right:1px solid rgba(var(--pc-w),.08);border-bottom:1px solid rgba(var(--pc-w),.08);}
    .pc-mmtx th:last-child,.pc-mmtx td:last-child{border-right:none;}
    .pc-mmtx tr:last-child td{border-bottom:none;}
    .pc-mmtx-corner{width:36px;}
    .pc-mmtx-col{font-weight:600;opacity:.85;}
    .pc-mmtx thead th{border-bottom:1px solid rgba(var(--pc-w),.13);}
    .pc-mmtx-row{font-weight:500;opacity:.85;white-space:nowrap;}
    .pc-mmtx-cell .pc-mopt{justify-content:center;}
    .pc-mmtx-sel{width:100%;max-width:80px;padding:2px 4px;border-radius:4px;font:inherit;font-size:var(--pc-fs-s2);
      background:rgba(var(--pc-w),.08);color:var(--pc-title);border:1px solid rgba(var(--pc-w),.2);cursor:pointer;}
    /* 下拉展开列表由浏览器以浅色底渲染，option 需显式深色字，否则继承面板浅色字不可读 */
    .pc-mmtx-sel option{color:#12233b;background:#fff;}
    .pc-rngadd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-rngadd:hover{background:rgba(var(--pc-w),.1);}}
    /* 字段分组小标题（如联盟集结按目标分段） */
    .pc-fsec{margin:10px 0 2px;padding-top:8px;border-top:1px dashed rgba(var(--pc-w),.14);
      font-size:var(--pc-fs-s1);font-weight:600;color:var(--pc-title);letter-spacing:.5px;}
    .pc-fsec:first-child{margin-top:2px;padding-top:0;border-top:none;}
    /* 可折叠子分组（如卡车拦截「拦截判定」默认收起）：标题行带箭头可点展开/收起，箭头随开合旋转 */
    .pc-fsectoggle{display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;
      appearance:none;-webkit-appearance:none;width:100%;text-align:left;background:transparent;font-family:inherit;color:inherit;box-sizing:border-box;
      border-right:0;border-bottom:0;border-left:0;}
    @media (hover:hover){.pc-fsectoggle:hover{color:var(--pc-title);}}
    .pc-fsecchev{font-size:var(--pc-fs-s4);opacity:.6;}
    .pc-fsectoggle.open .pc-fsecchev{transform:rotate(90deg);}
    /* 折叠头计数摘要（fd.secSummary）：右对齐 muted 小字，收起状态也能看到「已用/总数」 */
    .pc-fsecsum{margin-left:auto;font-size:var(--pc-fs-s2);font-weight:400;color:var(--pc-muted);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-fsec-body{margin:0;}
    /* 纯说明横幅字段（type:'note'）：整行 muted 小字，配合其 section 标题切分相邻字段块 */
    .pc-fnote{font-size:var(--pc-fs-s2);line-height:1.5;color:var(--pc-muted);opacity:.9;margin:0 0 2px;padding:0 2px;}
    /* 字段条件显隐（fd.showIf(cfg)）：行根打 data-dep 标记，由 refreshFieldVisibility 就地切 hidden、不重建 DOM。
       双属性选择器特异度高于 .pc-row/.pc-mopts 等作者类规则，故 hidden 能真生效（同 .pc-sec-body[hidden] 的写法原因）；
       分组小标题同理：其下字段全隐时一起收起，不留「光杆标题」 */
    [data-dep][hidden]{display:none;}
    .pc-fsec[data-sec][hidden]{display:none;}
    .pc-empty{opacity:.7;font-size:var(--pc-fs-s1);padding:4px 0;}
    /* 快捷键一览卡（方案 C：分组 + 键帽精修）：不复用 .pc-row（其 >span{flex:1} 会抢宽导致换行/错位）。
       行内负外边距 + padding 让 hover 高亮能铺到卡片内边沿；键帽立体（渐变+底边阴影）、键名列右对齐贴齐功能名、场景做小胶囊 */
    .pc-hkrow{display:flex;align-items:center;gap:10px;margin:0 -6px;padding:5px 6px;border-radius:6px;transition:background .12s;}
    @media (hover:hover){.pc-hkrow:hover{background:rgba(var(--pc-w),.06);}}
    .pc-hkrow .pc-hkk{flex:0 0 80px;text-align:right;}
    .pc-hkrow .pc-hkk kbd{display:inline-block;padding:2px 7px;border-radius:6px;font:inherit;font-size:var(--pc-fs-s1);white-space:nowrap;color:var(--pc-fg);
      background:linear-gradient(180deg,rgba(var(--pc-w),.18),rgba(var(--pc-w),.05));
      border:1px solid rgba(var(--pc-w),.24);border-bottom-width:2px;box-shadow:0 1px 0 rgba(0,0,0,.35);}
    .pc-hkrow .pc-hkl{flex:1 1 auto;min-width:0;}
    .pc-hkrow .pc-hkw{flex:0 0 auto;font-size:var(--pc-fs-s2);opacity:.7;text-align:right;background:rgba(var(--pc-w),.06);border-radius:10px;padding:1px 8px;}
    .pc-hkgrp{font-size:var(--pc-fs-s2);opacity:.7;letter-spacing:.5px;margin:8px 0 2px;padding:0 6px;}
    .pc-hkgrp:first-child{margin-top:2px;}
    .pc-btn{margin-top:10px;width:100%;padding:7px 0;border-radius:8px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.08);color:var(--pc-fg);
      font:inherit;transition:background .15s;}
    @media (hover:hover){.pc-btn:hover{background:rgba(var(--pc-w),.16);}}
    /* 账号级破坏性动作（登出/换号）：危险色区分（红边 + 红字），与常规 .pc-btn 拉开 */
    .pc-btn-danger{border-color:rgba(255,95,65,.85);background:rgba(255,60,48,.16);color:var(--pc-red);}
    @media (hover:hover){.pc-btn-danger:hover{background:rgba(255,60,48,.28);}}
    /* 主操作按钮（内联二次确认的确认项）：蓝底白字；warn 变体用琥珀色，对应清除包/覆盖设置等破坏性确认 */
    .pc-btn-primary{border-color:#5f96e8;background:#3f7fd4;color:#fff;font-weight:600;}
    @media (hover:hover){.pc-btn-primary:hover{background:#4d8ee2;}}
    .pc-btn-primary[data-variant="warn"]{border-color:#c99a2e;background:#a87c1f;color:#fff;}
    @media (hover:hover){.pc-btn-primary[data-variant="warn"]:hover{background:#bb8c23;}}
    /* 采集规则字段（type:'minerules'，次元矿洞：每条=矿种下拉 + 等级下拉 + 星级下拉，可动态增删）。
       每条规则单行：盒子 flex:1 撑满整行（三个下拉依次横排），× 删除按钮留在最右与标题行的＋对齐，盒与×靠 row gap 拉开固定间隔。行可增删，交互走面板级事件委托（见 wirePanel）。 */
    .pc-mrule{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .pc-mruletop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-mradd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-mradd:hover{background:rgba(var(--pc-w),.1);}}
    .pc-mrrow{display:flex;align-items:center;justify-content:space-between;gap:10px;}
    .pc-mrbox{display:flex;flex:1 1 auto;align-items:center;gap:9px;min-width:0;padding:6px 9px;
      border:1px solid rgba(var(--pc-w),.12);border-radius:8px;background:rgba(var(--pc-w),.03);}
    .pc-mrsel{padding:3px 5px;border-radius:6px;border:1px solid rgba(var(--pc-w),.4);
      background:var(--pc-surf-sel);color:var(--pc-fg);font:inherit;min-width:0;}
    .pc-mrtype{flex:0 1 auto;}
    .pc-mrlv{flex:0 0 auto;}
    /* 星级下拉：固定占一个 select 位（旧★点选「标签+5星」在窄卡里会把行撑爆） */
    .pc-mrstarsel{flex:0 0 auto;}
    .pc-mrdel{flex:0 0 auto;width:22px;height:24px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:24px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-mrdel:hover{color:var(--pc-red-strong);}}
    /* 队列技能字段（type:'queueskills'，自动下田：逐预设分节，节内逐英雄 chip + 技能徽章链，只读）。
       英雄 chip=名字+等级角标；技能徽章=名称+等级角标，稀有度着色（稀=金 / 主动=蓝）；旧档无结构化
       items 时该英雄降级为一行文本。只读无事件，刷新走 feat 侧 UI_REFRESH{rebuild} 重绘本卡。 */
    .pc-fqsk{display:flex;flex-direction:column;gap:8px;width:100%;margin:2px 0 6px;}
    /* 收起头（默认收起 + 展开时才经 ctx.fd.get 懒读取，见 queueskills.js）：可点击行 + ▶ 旋转，同 .pc-fsectoggle 风格 */
    .pc-fqhead{display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;
      font-size:var(--pc-fs-s1);color:var(--pc-soft);padding:2px 0;}
    @media (hover:hover){.pc-fqhead:hover{color:var(--pc-title);}}
    .pc-fqchev{font-size:var(--pc-fs-s4);opacity:.6;transition:transform .15s;}
    .pc-fqhead.open .pc-fqchev{transform:rotate(90deg);}
    .pc-fqheadtxt{font-weight:600;}
    .pc-fqsub{font-size:var(--pc-fs-s3);color:var(--pc-muted);font-weight:400;}
    .pc-fqgrp{display:flex;flex-direction:column;gap:4px;}
    .pc-fqsec{display:flex;align-items:center;gap:6px;font-size:var(--pc-fs-s1);color:var(--pc-muted);letter-spacing:.5px;}
    .pc-fqoff{font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    .pc-fqrow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;}
    /* 英雄 chip：右侧竖线分隔英雄组与技能链（视觉分组；legacy 文本行同样生效） */
    .pc-fqhero{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;
      padding-right:7px;margin-right:3px;border-right:1px solid rgba(var(--pc-w),.16);}
    /* 技能徽章：图标即徽章本体（无边框；角标统一深底白字不着色，rare/plain/act 类仅作语义标记）；无图标回退 lv 文字 */
    .pc-fqskill{display:inline-flex;align-items:center;}
    .pc-fqsklv{font-size:var(--pc-fs-s3);color:var(--pc-soft);opacity:.85;}
    .pc-fqlegacy{font-size:var(--pc-fs-s2);color:var(--pc-muted);white-space:normal;}
    .pc-fqnone{font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    /* 图标（三期）：英雄头像与技能图标统一 36px 无边框满铺（角标恒深底白字，星级/稀有度不着色，
       名字/编号 hover title 展示，不占版面）；data-iconload 占位由 queueskills assemble 钩子
       走 acl/hero-icon 补 dataURL，失败保持 hidden 露占位 */
    .pc-fqavwrap{position:relative;flex:0 0 auto;width:36px;height:36px;border-radius:6px;
      background:#fff;}
    .pc-fqav{position:absolute;inset:0;width:36px;height:36px;border-radius:6px;object-fit:cover;object-position:center;}
    .pc-fqav:not([hidden])+.pc-fqavph{display:none;}
    .pc-fqavph{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
      border-radius:6px;background:rgba(216,222,240,.25);font-size:var(--pc-fs-l1);color:#2b3550;}
    /* 角标浮在图右下角上（无边框可占，right/bottom=2px 贴角） */
    .pc-fqlv{position:absolute;right:2px;bottom:2px;padding:0 3px;border-radius:999px;
      background:#1c2740;border:1px solid rgba(var(--pc-w),.4);font-size:var(--pc-fs-s4);font-weight:700;
      line-height:12px;color:#fff;box-shadow:0 1px 3px rgba(0,0,0,.5);}
    .pc-fqicowrap{position:relative;flex:0 0 auto;width:36px;height:36px;border-radius:6px;}
    .pc-fqico{position:absolute;inset:0;width:36px;height:36px;border-radius:6px;object-fit:cover;}
    .pc-fqicolv{position:absolute;right:2px;bottom:2px;padding:0 3px;border-radius:999px;
      background:#1c2740;border:1px solid rgba(var(--pc-w),.35);font-size:var(--pc-fs-s5);font-weight:700;
      line-height:11px;color:#fff;box-shadow:0 1px 3px rgba(0,0,0,.5);}
    /* 下田规则字段（type:'farmrules'，自动下田：每行=一个田位，行存在即生效）。
       每行单排五段：[战斗5▾] [金-油-田-雷▾] [遗-机-普▾] [☑技能] [×]——摘要单字缩略语 +「-」分隔（渲染口径见 farmrules.js），
       五段各有固定槽位，不再分「谁去/采什么」两级；宽度不够时整行才换行（降级档流内展开也靠 wrap 独占一行）。 */
    .pc-frule{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .pc-fruletop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-frtopbtns{display:inline-flex;align-items:center;gap:6px;}
    /* 归还技能组2（动作型按钮，非数据行）：文案式，点击发 bus 全局事件由 feat 侧执行；
       面板不拿 feat 运行态（core/ui 不反查 feat），无快照/在借时点击在 feat 侧 log 后 no-op */
    .pc-frrestore{flex:0 0 auto;height:20px;padding:0 8px;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s1);line-height:18px;}
    @media (hover:hover){.pc-frrestore:hover{background:rgba(var(--pc-w),.1);}}
    .pc-fradd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-fradd:hover{background:rgba(var(--pc-w),.1);}}
    .pc-frbox{display:flex;flex-direction:column;min-width:0;padding:6px 7px;
      border:1px solid rgba(var(--pc-w),.12);border-radius:8px;background:rgba(var(--pc-w),.03);}
    /* 行内五段单排：预设（定宽）/两个多选（等分剩余宽度）/技能/删除；
       wrap 只为降级档流内展开（.pc-frkinds.pc-open 占满整行）留出口 */
    .pc-frline{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;}
    .pc-frline .pc-frdel{margin-left:auto;}
    /* 预设下拉按视口比例定宽（64~80px）：战斗5 在最小档也放得下，宽屏不抢家族宽度 */
    .pc-frsel{flex:0 0 auto;width:clamp(64px,15vw,80px);box-sizing:border-box;padding:3px 4px;border-radius:6px;border:1px solid rgba(var(--pc-w),.4);
      background:var(--pc-surf-sel);color:var(--pc-fg);font:inherit;}
    /* 采集技能装载位（v3）：行级布尔 checkbox，观感对齐 .pc-frkopt；独立 class 与 .pc-frkin 事件分流隔离。
       窄屏文案退成「技」（.pc-frskabbr），全称「技能」只留宽屏，详见下方窄屏覆盖块 */
    .pc-frskill{display:inline-flex;align-items:center;gap:4px;font-size:var(--pc-fs-s1);color:var(--pc-soft);cursor:pointer;white-space:nowrap;flex:0 0 auto;}
    .pc-frskabbr{display:none;}
    .pc-frskillin{width:13px;height:13px;margin:0;cursor:pointer;accent-color:#4a9eff;flex:0 0 auto;}
    /* 资源种类多选下拉（type:'farmrules'：遗迹/机械/普通）——按钮就是下拉触发器（观感对齐 .pc-frsel，只显示已选摘要），
       选项列表每项一个 checkbox。主路径（面板带 .pc-kindpop = 浏览器有 Popover API）：列表进 top layer 浮在按钮下方，
       不撑高卡片，也不被 .pc-panel/.pc-pane 的 overflow:auto、.pc-sec 的 overflow:hidden 和面板的 backdrop-filter 裁切
       （fixed 子元素会被这些困住）；位置由 farmrules.js mount 的 beforetoggle 按按钮 rect 写行内 style，
       开/关（popovertarget）与点外/Esc 收起（auto light dismiss）都交给浏览器。
       降级（老 Chrome 无 popover 属性）：同一条列表改走流内撑开，独占一行。全不勾 = 该行不下田。 */
    .pc-frkinds{display:inline-flex;flex-direction:column;align-items:flex-start;gap:3px;flex:0 1 auto;min-width:0;}
    /* 行内两个多选等分剩余宽度：整行被填满，摘要长短只影响省略号，不改控件宽度；
       展开中的 .pc-open 仍走整行撑开（降级档）或 popover 覆盖档（见下），不参与等分 */
    .pc-frline .pc-frkinds:not(.pc-open){flex:1 1 0;min-width:0;}
    .pc-frline .pc-frkbtn{width:100%;max-width:none;justify-content:space-between;}
    .pc-frkinds.pc-open{flex:1 0 100%;align-items:flex-start;}
    .pc-frkbtn{display:inline-flex;align-items:center;gap:5px;max-width:150px;padding:3px 6px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:var(--pc-surf-sel);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s1);}
    @media (hover:hover){.pc-frkbtn:hover{border-color:rgba(74,158,255,.6);}}
    .pc-frksum{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-frkcaret{flex:0 0 auto;font-size:var(--pc-fs-s3);line-height:1;opacity:.7;}
    .pc-frkinds.pc-open .pc-frkcaret{transform:rotate(180deg);}
    .pc-frkpop{display:none;flex-wrap:wrap;align-items:center;gap:3px 14px;width:100%;padding:4px 7px;
      border:1px solid rgba(var(--pc-w),.4);border-radius:7px;background:rgba(var(--pc-w),.05);}
    .pc-frkinds.pc-open .pc-frkpop{display:flex;}
    /* popover 模式：收起时由 UA 的 :not(:popover-open) 隐藏，声明顺序要压过上面那条「展开才 flex」；
       .pc-kindpopfail = 流内撑开的防御性兜底档（主路径走 popovertarget 后不再主动置位），两类名不同时存在所以不冲突 */
    .pc-panel.pc-kindpop .pc-frkpop{display:none;}
    .pc-panel.pc-kindpop .pc-frkinds.pc-open{flex:1 1 0;}
    /* 行内两个多选不等分：种类按视口比例收窄（66~78px），余宽全给资源类型（金-油-田-雷），
       窄屏下三段随视口一起缩，不再出现「定宽控件把家族挤成一个点」；
       定宽同样不随摘要/展开态变化（避免开合浮层时整行位移）。
       pc-kindpop 前缀是把降级档排除在外：无 Popover 时展开仍要整行撑开列表。 */
    .pc-panel.pc-kindpop .pc-frline .pc-frkinds[data-grp="kind"]{flex:0 0 clamp(66px,14vw,78px);min-width:0;}
    .pc-panel.pc-kindpopfail .pc-frkinds.pc-open{flex:1 0 100%;}
    .pc-panel.pc-kindpopfail .pc-frkinds.pc-open .pc-frkpop{display:flex;}
    .pc-panel.pc-kindpop .pc-frkpop:popover-open{display:flex;flex-direction:column;align-items:stretch;gap:2px;
      width:max-content;max-width:240px;padding:5px 7px;border:1px solid rgba(var(--pc-w),.22);border-radius:8px;
      background:var(--pc-surf-pop);box-shadow:0 8px 22px rgba(0,0,0,.5);}
    .pc-frkopt{display:inline-flex;align-items:center;gap:5px;font-size:var(--pc-fs-s1);color:var(--pc-soft);cursor:pointer;white-space:nowrap;}
    .pc-frkoptdis{opacity:.35;cursor:not-allowed;}
    .pc-frkin{width:13px;height:13px;margin:0;cursor:pointer;accent-color:#4a9eff;flex:0 0 auto;}
    .pc-frkopt input[type=checkbox]:disabled{cursor:not-allowed;}
    .pc-frdel{flex:0 0 auto;width:22px;height:24px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:24px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-frdel:hover{color:var(--pc-red-strong);}}
    /* 窄屏（≤430px 视口，面板贴边约 344px）：五段按比例收紧——两侧下拉只收内边距与间距、不动字号，
       技能位文案退成「技」，换来的宽度全给家族摘要，保证「金-油-田-雷」在 360 视口也是整串可见。 */
    @media (max-width:430px){
      .pc-frline{gap:3px;}
      .pc-frbox{padding:6px 5px;}
      .pc-frsel{width:66px;padding:3px 2px;}
      .pc-panel.pc-kindpop .pc-frline .pc-frkinds[data-grp="kind"]{flex:0 0 68px;}
      .pc-frline .pc-frkbtn{padding:3px 4px;gap:4px;}
      .pc-frskill{gap:3px;}
      .pc-frskfull{display:none;}
      .pc-frskabbr{display:inline;}
      .pc-frdel{width:18px;}
    }
    /* 下田时段字段（type:'timeranges'，自动下田：每行=一个时段，原生 time 选时:分，× 删除，行存在即生效）。
       骨架同 minerules/ranges，行盒单行：[起始 ~ 结束 ×]；交互走面板级事件委托（见 wirePanel）。 */
    .pc-trule{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .pc-trtop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-tradd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-tradd:hover{background:rgba(var(--pc-w),.1);}}
    .pc-trow{display:flex;align-items:center;gap:8px;}
    .pc-tinp{flex:0 1 auto;min-width:0;padding:3px 6px;border-radius:6px;border:1px solid rgba(var(--pc-w),.4);
      background:var(--pc-surf-sel);color:var(--pc-fg);font:inherit;font-variant-numeric:tabular-nums;}
    .pc-tinp:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);}
    .pc-tdash{flex:0 0 auto;opacity:.7;font-size:var(--pc-fs-s1);}
    .pc-tdel{flex:0 0 auto;width:22px;height:24px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:24px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-tdel:hover{color:var(--pc-red-strong);}}
    /* 扫描时段字段（type:'scansched'，卡车争夺：默认/全天固定/自定义三策略）。
       时段行单行：[起 ~ 止 ▶ 间隔 秒 ×]；time 输入等分剩余宽度、间隔定宽，窄屏隐藏日历按钮（仍可键盘/点击输入）。
       与下田时段的区别：多一列间隔与 ▶ 图标，行内不允许换行（360/320 视口也只占一行）。 */
    .pc-sch{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .pc-sch-modes{display:flex;gap:6px;}
    .pc-sch-mode{flex:1 1 0;min-width:0;padding:4px 6px;border-radius:6px;cursor:pointer;font:inherit;
      font-size:var(--pc-fs-s1);border:1px solid rgba(var(--pc-w),.28);background:rgba(var(--pc-w),.05);color:var(--pc-active-fg);}
    .pc-sch-mode.active{border-color:rgba(74,158,255,.75);background:rgba(70,140,255,.24);color:#fff;font-weight:600;}
    @media (hover:hover){.pc-sch-mode:not(.active):hover{background:rgba(var(--pc-w),.1);}}
    .pc-sch-frow{display:flex;align-items:center;gap:6px;}
    .pc-sch-flab{font-size:var(--pc-fs-s1);opacity:.9;}
    .pc-sch-rows{display:flex;flex-direction:column;gap:4px;}
    .pc-sch-row{display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0;}
    .pc-sch-row input[type=time]{flex:1 1 0;min-width:0;padding:3px 4px;text-align:center;
      font-size:var(--pc-fs-s1);font-variant-numeric:tabular-nums;}
    .pc-sch-ico{flex:0 0 auto;font-size:var(--pc-fs-s2);line-height:1;color:var(--pc-value);}
    .pc-sch-iv{flex:0 0 38px;width:38px;box-sizing:border-box;padding:3px 2px;border-radius:6px;text-align:center;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.06);color:var(--pc-fg);font:inherit;
      font-size:var(--pc-fs-s1);font-variant-numeric:tabular-nums;appearance:textfield;-moz-appearance:textfield;}
    .pc-sch-iv:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);}
    .pc-sch-iv::-webkit-inner-spin-button,.pc-sch-iv::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
    .pc-sch-unit{flex:0 0 auto;font-size:var(--pc-fs-s2);opacity:.8;}
    .pc-sch-del{flex:0 0 auto;width:20px;height:24px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:24px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-sch-del:hover{color:var(--pc-red-strong);}}
    .pc-sch-add{align-self:flex-start;padding:3px 8px;border-radius:6px;cursor:pointer;font:inherit;
      font-size:var(--pc-fs-s1);border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);}
    @media (hover:hover){.pc-sch-add:hover{background:rgba(var(--pc-w),.1);}}
    /* 全天扫描热力条（scansched 内）：0:00–24:00 按段间隔着色，暖色=高频、深蓝=低频、空底=不扫描；
       白竖线=当前时刻游标（mountTrackTicker 每 30s 一拍、面板展开瞬间补一拍；优先实时求值
       fd.track(c).nowSec，求值不可用才按渲染快照+时钟差外推，不带拖动）。
       色带由 .pc-sch-bar 上的单条 linear-gradient 画（段退化为透明热区），四档色变量兼作图例色源。 */
    .pc-sch-track{--pc-sch-hot:#ff5d5d;--pc-sch-warm:#f09a3e;--pc-sch-mid:#4da3e8;--pc-sch-low:#2b5f9e;
      display:flex;flex-direction:column;gap:3px;margin:8px 0 4px;}
    /* 1.5px 金框把整条轮廓锚定在同一高度（高饱和红/橙段不再显得比深蓝段「凸」）；
       金色框线同时压住夜色差异带来的视觉高低错觉；border-box 保证加框不改变 26px 总高。 */
    .pc-sch-bar{position:relative;height:26px;border-radius:5px;overflow:hidden;box-sizing:border-box;
      border:1.5px solid #e2be6e;background:rgba(var(--pc-w),.08);}
    .pc-sch-seg{position:absolute;top:0;bottom:0;min-width:2px;}
    .pc-sch-k.tone-hot{background:var(--pc-sch-hot);}
    .pc-sch-k.tone-warm{background:var(--pc-sch-warm);}
    .pc-sch-k.tone-mid{background:var(--pc-sch-mid);}
    .pc-sch-k.tone-low{background:var(--pc-sch-low);}
    /* 当前时刻游标：跟随主题前景色（深色=白线，浅色=深色线），保证两种底色上都可见 */
    .pc-sch-cur{position:absolute;top:-2px;bottom:-2px;width:2px;margin-left:-1px;border-radius:1px;
      background:var(--pc-fg);box-shadow:0 0 4px rgba(var(--pc-w),.9);}
    .pc-sch-axis{display:flex;justify-content:space-between;font-size:var(--pc-fs-s2);opacity:.55;
      font-variant-numeric:tabular-nums;}
    .pc-sch-legend{display:flex;flex-wrap:wrap;gap:2px 8px;font-size:var(--pc-fs-s2);opacity:.75;}
    .pc-sch-lgi{display:inline-flex;align-items:center;gap:3px;}
    .pc-sch-k{width:8px;height:8px;border-radius:2px;flex:0 0 auto;box-sizing:border-box;}
    .pc-sch-k.tone-none{background:rgba(var(--pc-w),.06);border:1px solid rgba(var(--pc-w),.4);}
    /* 窄屏（≤430px 视口，字段区约 250~290px）：时段行再收一档，时间控件隐藏日历按钮把宽度让给时分本身 */
    @media (max-width:430px){
      .pc-sch-row{gap:3px;}
      .pc-sch-row input[type=time]{padding:3px 2px;font-size:var(--pc-fs-s2);}
      .pc-sch-row input[type=time]::-webkit-calendar-picker-indicator{display:none;}
      .pc-sch-iv{flex:0 0 34px;width:34px;}
      .pc-sch-del{width:18px;font-size:var(--pc-fs-l1);}
    }
    /* 怪物清单字段（type:'huntlist'，自动打野）：固定行（每种怪一行）的表格，列头与数据行共用同一 grid 模板逐列对齐。
       列：怪物 | 方式 | 数量 | 已打 | ⚙等级 | 参与☑。行不可增删，交互走面板级事件委托（见 wirePanel）。
       后四列按视口比例定宽（clamp：320 视口下限 54/42/34，宽屏上限 72/54/44），齿轮/勾选固定 24/22px；
       行内间距同步收窄，怪名列吃剩余宽度——三列曾写死 84/64/52，360 视口怪名只剩 ~26px，被截成「黑…」。 */
    .pc-hl{display:flex;flex-direction:column;width:100%;margin:2px 0 6px;}
    .pc-hltop{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:2px;}
    .pc-hlrow{display:grid;grid-template-columns:minmax(0,1fr) clamp(52px,15vw,72px) clamp(40px,11.5vw,54px) clamp(30px,9.5vw,44px) 24px 22px;
      align-items:center;gap:clamp(4px,1.25vw,8px);padding:6px 0;}
    .pc-hlhead{padding:2px 0 4px;border-bottom:1px solid rgba(var(--pc-w),.16);font-size:var(--pc-fs-s2);opacity:.62;}
    .pc-hlhead .pc-hlmode,.pc-hlhead .pc-hlcnt,.pc-hlhead .pc-hldone,.pc-hlhead .pc-hlon{text-align:center;}
    /* ctrlrow 表格式变体（fd.table，惧星集结）：与怪物清单同一套 .pc-hl/.pc-hlrow/.pc-hlhead 外观（表头小字 + 表头/表身分隔线，数据行无分隔线），
       列数由内联 grid-template-columns 决定（等分），故不沿用 .pc-hlrow 的 5 列固定模板 */
    .pc-cthd{text-align:center;}
    .pc-ct select.pc-hlmode{max-width:none;}
    .pc-ct .pc-hlstat{font-size:var(--pc-fs-s1);}
    .pc-hlname{display:flex;align-items:center;gap:5px;min-width:0;font-size:var(--pc-fs-s1);text-align:left;}
    .pc-hllabel{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-hln{width:100%;min-width:0;box-sizing:border-box;padding:3px 2px;border-radius:5px;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.06);color:var(--pc-fg);font:inherit;
      font-size:var(--pc-fs-s1);font-variant-numeric:tabular-nums;text-align:center;appearance:textfield;-moz-appearance:textfield;}
    .pc-hln:focus{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);background:rgba(120,180,255,.10);}
    .pc-hln::-webkit-inner-spin-button,.pc-hln::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
    .pc-hln::placeholder{color:var(--pc-soft);opacity:1;font-size:var(--pc-fs-s2);}
    .pc-hln:focus::placeholder{color:transparent;}
    .pc-hldone{font-size:var(--pc-fs-s2);text-align:center;color:var(--pc-value);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;}
    /* 「已打」只读数据格：做成居中胶囊，与相邻的 方式/数量 输入框同高同列宽，避免无样式裸值把行拽得左挤右空 */
    .pc-hlstat{box-sizing:border-box;width:100%;min-width:0;padding:3px 2px;border-radius:5px;
      border:1px solid rgba(var(--pc-w),.09);background:rgba(158,203,255,.07);color:var(--pc-value);opacity:1;
      font-size:var(--pc-fs-s1);font-variant-numeric:tabular-nums;text-align:center;white-space:nowrap;overflow:hidden;}
    .pc-hlon{grid-column:6;width:15px;height:15px;margin:0;cursor:pointer;accent-color:#4aa3ff;justify-self:center;}
    /* 等级齿轮（第 5 列，不另占一行）：24px 命中区，当前区间只在 title/弹层里；自定义端点时转蓝表示已脱离系统默认区间。
       无等级入口的行（难民营）不渲染该格，勾选固定在末列不跟着左移。行距沿用 6px 上下内边距，不再叠加块间距。 */
    .pc-lvline{grid-column:5;display:flex;align-items:center;justify-content:center;min-width:0;padding:0;}
    .pc-lvbtn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;
      border-radius:6px;border:1px solid rgba(var(--pc-w),.16);background:rgba(var(--pc-w),.04);color:var(--pc-muted);
      cursor:pointer;flex:none;}
    .pc-lvbtn svg{display:block;width:14px;height:14px;}
    @media (hover:hover){.pc-lvbtn:hover{border-color:rgba(120,180,255,.55);background:rgba(120,180,255,.10);color:var(--pc-value);}}
    .pc-lvbtn.pc-lvcustom{border-color:rgba(106,167,255,.55);background:rgba(63,127,212,.16);color:var(--pc-value);}
    /* 等级区间弹层：原生 dialog 进 top layer，避开面板/卡片的 overflow 裁切与 backdrop-filter；
       模态遮罩由 ::backdrop 画，点外/Esc 由浏览器收起（取消不落盘）。 */
    .pc-lvdlg{width:min(300px,calc(100vw - 28px));max-width:none;padding:0;margin:auto;border:0;background:transparent;color:inherit;font:inherit;}
    .pc-lvdlg::backdrop{background:rgba(6,8,12,.62);}
    .pc-lvbox{box-sizing:border-box;width:100%;background:var(--pc-surf-lv);border:1px solid rgba(var(--pc-w),.16);
      border-radius:12px;padding:12px 13px;box-shadow:0 14px 34px rgba(0,0,0,.55);color:var(--pc-fg);}
    .pc-lvttl{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;margin-bottom:10px;min-width:0;}
    .pc-lvname{font-size:var(--pc-fs-l2);font-weight:600;white-space:nowrap;}
    .pc-lvsub{font-size:var(--pc-fs-s2);opacity:.5;margin-left:auto;min-width:0;}
    .pc-lvinputs{display:flex;align-items:center;gap:8px;}
    .pc-lvinputs .pc-hln{width:68px;height:30px;padding:2px 4px;font-size:var(--pc-fs-l2);}
    .pc-lvinputs span{opacity:.45;}
    .pc-lvhint{font-size:var(--pc-fs-s2);opacity:.5;margin-top:7px;}
    .pc-lvnote{font-size:var(--pc-fs-s2);opacity:.4;margin-top:3px;}
    .pc-lvacts{display:flex;align-items:center;gap:8px;margin-top:14px;}
    .pc-lvacts .sp{flex:1;}
    .pc-lvacts button{height:28px;padding:0 12px;border-radius:7px;font:inherit;font-size:var(--pc-fs-s1);cursor:pointer;}
    .pc-lvreset{border:1px solid rgba(var(--pc-w),.18);background:transparent;color:var(--pc-muted);}
    .pc-lvcancel{border:1px solid rgba(var(--pc-w),.24);background:rgba(var(--pc-w),.07);color:var(--pc-fg);}
    .pc-lvok{border:1px solid #5f96e8;background:#3f7fd4;color:#fff;}
    /* 打野预设池字段（type:'presetpool'，自动打野）：动态增删的单选行，每行一枚下拉选战斗预设（1~8）+ × 移除，跨行去重。
       增删/改选整块重刷以重算其它行可选项，交互走面板级事件委托（见 wirePanel）。 */
    .pc-pp{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    .pc-pptop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-ppadd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-ppadd:hover{background:rgba(var(--pc-w),.1);}}
    .pc-ppadd:disabled{opacity:.4;cursor:default;}
    .pc-pprow{display:flex;align-items:center;gap:6px;}
    .pc-ppslot{flex:0 0 auto;font-size:var(--pc-fs-s2);opacity:.6;font-variant-numeric:tabular-nums;}
    .pc-ppdel{flex:0 0 auto;width:22px;height:22px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:22px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-ppdel:hover{color:var(--pc-red-strong);}}
    /* 下田清单/预设池下拉共用外观（限定 select.：表头同名 span 不能继承下拉的边框/背景，否则表头「方式」格会与其他表头不一致） */
    select.pc-hlmode,.pc-ppsel{padding:2px 4px;border-radius:6px;border:1px solid rgba(var(--pc-w),.4);
      background:var(--pc-surf-sel);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s1);min-width:0;width:100%;box-sizing:border-box;}
    .pc-ppsel{flex:1 1 auto;}
    /* 2.5.8 最小命中区：把 <24px 的图标按钮（增/删档、删除行、＋添加）用居中伪元素扩到 24×24，
       视觉尺寸与占位不变（flex 基宽不动），扩出的 3px 落在行间 gap 内，不抢相邻目标 */
    .pc-rngdel,.pc-rngadd,.pc-udel,.pc-rgdel,.pc-ppdel,.pc-ulistadd,.pc-mradd,.pc-fradd,.pc-tradd,.pc-ppadd,.pc-mrdel,.pc-frdel,.pc-tdel,.pc-rmv,.pc-sch-del{position:relative;}
    .pc-rngdel::before,.pc-rngadd::before,.pc-udel::before,.pc-rgdel::before,.pc-ppdel::before,.pc-ulistadd::before,.pc-mradd::before,.pc-fradd::before,.pc-tradd::before,.pc-ppadd::before,.pc-mrdel::before,.pc-frdel::before,.pc-tdel::before,.pc-rmv::before,.pc-sch-del::before{content:'';position:absolute;left:50%;top:50%;width:24px;height:24px;transform:translate(-50%,-50%);}
    /* ── 升级通道（四层提示之三：图标角标 / 面板横幅 / 系统 tab 只读行；第四层欢迎页脚见 welcome.js）── */
    /* 图标右上角小圆点：只在「新版已下载待刷新」时存在；pointer-events:none 不抢图标点击，z-index 压在光晕之上 */
    .pc-badge{position:absolute;top:1px;right:1px;width:11px;height:11px;box-sizing:border-box;
      border-radius:50%;background:#3ddc84;border:2px solid rgba(12,16,22,.85);
      pointer-events:none;z-index:2;}
    /* 面板顶部横幅：tone=ready 绿（已就绪待刷新），tone=warn 黄（需人工介入：校验未过 / 版本已停用 / 壳有新版）
       窄面板下文字与按钮横排会互相挤压（文字被按钮挤成多行碎字），故固定两行：文字独占整行，按钮下一行靠右。 */
    .pc-upd{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;margin:0 0 8px;padding:8px 10px;border-radius:8px;
      font-size:var(--pc-fs-s1);line-height:1.5;border:1px solid rgba(var(--pc-w),.16);background:rgba(var(--pc-w),.05);}
    .pc-upd-msg{flex:1 1 100%;min-width:0;}
    .pc-upd-acts{display:flex;flex-wrap:wrap;gap:6px;flex:0 0 auto;margin-left:auto;}
    .pc-upd-acts .pc-btn{margin-top:0;width:auto;padding:4px 10px;font-size:var(--pc-fs-s1);}
    .pc-upd[data-tone="ready"]{border-color:rgba(80,220,140,.45);background:rgba(60,200,120,.12);color:var(--pc-green-fg);}
    .pc-upd[data-tone="warn"]{border-color:rgba(255,170,80,.45);background:rgba(255,150,60,.13);color:var(--pc-warn-fg);}
    /* 系统 tab 升级区只读行：左标签定宽、右值单行省略（sha / 失败原因看 title）*/
    .pc-urow{display:flex;align-items:baseline;gap:12px;margin:6px 0;}
    .pc-ulab{flex:0 0 84px;font-size:var(--pc-fs-s1);opacity:.65;}
    .pc-uv{flex:1;min-width:0;font-size:var(--pc-fs-s1);font-variant-numeric:tabular-nums;
      overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    /* 更新说明：notes 是一整句话（可含换行），与只读值行的单行省略相反，这里允许换行展开 */
    .pc-unote{flex:1;min-width:0;font-size:var(--pc-fs-s1);line-height:1.5;opacity:.85;
      white-space:pre-wrap;word-break:break-word;}
    .pc-upd-btns{display:flex;gap:8px;flex-wrap:wrap;}
    .pc-upd-btns .pc-btn{margin-top:10px;width:auto;flex:1;padding:6px 0;}
        /* 壳更新是主操作：独占一整行置顶，检查/清除两个次要按钮留在下一行平分宽度 */
    .pc-upd-btns .pc-upd-shell{flex:1 1 100%;}
    /* 卡内二次确认（更新刷新/清除、设置导入）：不再弹独立对话框，原位展开并在确认区里给出取消/确认 */
    .pc-inlineconfirm{margin-top:10px;padding:10px 11px;border-radius:10px;
      border:1px solid rgba(var(--pc-w),.14);background:rgba(var(--pc-w),.03);}
    .pc-inlineq{margin:0 0 8px;font-size:var(--pc-fs-l2);font-weight:600;color:var(--pc-title);line-height:1.4;}
    .pc-inlineconfirm .pc-dlgver{margin-bottom:10px;}
    .pc-inlineconfirm .pc-dlgbanner:last-child{margin-bottom:0;}
    .pc-inlineconfirm .pc-inlineacts{margin-top:10px;}
    .pc-inlineconfirm .pc-inlineacts .pc-btn{margin-top:0;}
    .pc-cfg-confirm[hidden]{display:none;}
    /* 设置备份卡（沿用 .pc-upd-btns 的并排按钮）：说明行弱一点，状态行回显文件名与项数；
       文件名一串不短，word-break 保证窄面板里也能看完；失败态转红（与 .pc-btn-danger 同族色）*/
    .pc-cfg-hint{font-size:var(--pc-fs-s1);line-height:1.5;opacity:.65;}
    .pc-cfg-status{margin-top:8px;font-size:var(--pc-fs-s1);line-height:1.5;opacity:.85;word-break:break-all;}
    .pc-cfg-status:empty{display:none;}
    .pc-cfg-status[data-cfg-err="1"]{color:var(--pc-red);opacity:1;}
    .pc-cfg-status[data-cfg-ok="1"]{color:var(--pc-green-fg);opacity:1;}
    /* ── 通用系统弹窗（桌面端 / 手机旧版更新、备份与退出确认共用）：原生 dialog 进 top layer，避让面板 overflow 与 backdrop-filter ── */
    .pc-dlg{width:min(460px,calc(100vw - 32px));max-width:none;padding:0;margin:auto;border:0;background:transparent;color:inherit;font:inherit;}
    .pc-dlg::backdrop{background:rgba(6,8,12,.58);}
    .pc-dlgbox{box-sizing:border-box;width:100%;max-height:calc(100vh - 40px);display:flex;flex-direction:column;overflow:hidden;
      max-height:calc(100dvh - 40px);max-height:calc(var(--pc-vvh, 100dvh) - 40px);
      background:var(--pc-surf-pop);border:1px solid rgba(var(--pc-w),.18);border-radius:14px;color:var(--pc-fg);
      box-shadow:0 18px 50px rgba(0,0,0,.62),0 0 0 1px rgba(0,0,0,.22);font-size:var(--pc-fs);line-height:1.6;}
    .pc-dlghead{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:12px 14px;
      border-bottom:1px solid rgba(var(--pc-w),.10);background:rgba(var(--pc-w),.035);}
    .pc-dlgico{flex:0 0 auto;width:26px;height:26px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;
      color:var(--pc-accent);background:rgba(94,179,232,.14);border:1px solid rgba(94,179,232,.30);}
    .pc-dlgico svg{width:15px;height:15px;}
    .pc-dlg[data-tone="ready"] .pc-dlgico{color:var(--pc-green-fg);background:rgba(79,209,139,.14);border-color:rgba(79,209,139,.34);}
    .pc-dlg[data-tone="warn"] .pc-dlgico{color:var(--pc-gold);background:rgba(240,195,82,.15);border-color:rgba(240,195,82,.36);}
    .pc-dlg[data-tone="danger"] .pc-dlgico{color:var(--pc-red);background:rgba(255,60,48,.14);border-color:rgba(255,95,65,.40);}
    .pc-dlgttl{flex:1 1 auto;min-width:0;margin:0;font-size:var(--pc-fs-l2);font-weight:600;color:var(--pc-title);
      letter-spacing:.4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-dlgsub{flex:0 0 auto;font-size:var(--pc-fs-s2);color:var(--pc-muted);white-space:nowrap;}
    .pc-dlgx{appearance:none;flex:0 0 auto;width:24px;height:24px;padding:0;border:none;border-radius:6px;background:transparent;
      color:var(--pc-muted);font:inherit;font-size:var(--pc-fs-l2);line-height:1;cursor:pointer;}
    @media (hover:hover){.pc-dlgx:hover{background:rgba(255,95,95,.22);color:var(--pc-red-strong);}}
    .pc-dlgbody{min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:14px 16px 4px;font-size:var(--pc-fs-s1);line-height:1.6;}
    .pc-dlgfoot{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:12px 16px 14px;}
    .pc-dlggap{flex:1 1 auto;}
    .pc-dlgbtn{appearance:none;height:30px;padding:0 14px;border-radius:8px;cursor:pointer;font:inherit;font-size:var(--pc-fs-s1);
      border:1px solid rgba(var(--pc-w),.22);background:rgba(var(--pc-w),.06);color:var(--pc-fg);transition:background .15s,border-color .15s;}
    @media (hover:hover){.pc-dlgbtn:hover{background:rgba(var(--pc-w),.13);}}
    .pc-dlgbtn-primary{border-color:#5f96e8;background:#3f7fd4;color:#fff;font-weight:600;}
    @media (hover:hover){.pc-dlgbtn-primary:hover{background:#4d8ee2;}}
    .pc-dlgbtn-primary[data-variant="warn"]{border-color:#c99a2e;background:#a87c1f;color:#fff;}
    .pc-dlgbtn-primary[data-variant="danger"]{border-color:rgba(255,95,65,.9);background:#c9362b;color:#fff;}
    @media (hover:hover){.pc-dlgbtn-primary[data-variant="danger"]:hover{background:#dc4538;}}
    .pc-dlgbtn-link{border-color:transparent;background:transparent;color:var(--pc-muted);padding:0 6px;}
    @media (hover:hover){.pc-dlgbtn-link:hover{background:rgba(255,60,48,.10);color:var(--pc-red);}}
    .pc-dlgbanner{display:flex;align-items:flex-start;gap:8px;padding:9px 11px;border-radius:9px;margin:0 0 10px;
      border:1px solid rgba(var(--pc-w),.14);background:rgba(var(--pc-w),.04);}
    .pc-dlgbanner > svg{flex:0 0 auto;width:16px;height:16px;margin-top:2px;}
    .pc-dlgbanner b{display:block;font-weight:600;font-size:var(--pc-fs);}
    .pc-dlgbanner small{display:block;margin-top:1px;font-size:var(--pc-fs-s2);line-height:1.55;opacity:.88;}
    .pc-dlgbanner[data-tone="ready"]{border-color:rgba(80,220,140,.42);background:rgba(60,200,120,.12);color:var(--pc-green-fg);}
    .pc-dlgbanner[data-tone="warn"]{border-color:rgba(255,170,80,.42);background:rgba(255,150,60,.12);color:var(--pc-warn-fg);}
    .pc-dlgbanner[data-tone="danger"]{border-color:rgba(255,95,65,.48);background:rgba(255,60,48,.12);color:var(--pc-red);}
    .pc-dlgrows{margin-top:2px;padding:2px 11px;border:1px solid rgba(var(--pc-w),.10);border-radius:10px;background:rgba(var(--pc-w),.025);}
    .pc-dlgbody .pc-urow{align-items:baseline;gap:12px;margin:0;padding:5px 0;border-bottom:1px dashed rgba(var(--pc-w),.08);}
    .pc-dlgrows .pc-urow:last-child{border-bottom:none;}
    .pc-dlgbody .pc-ulab{flex:0 0 88px;font-size:var(--pc-fs-s1);opacity:.62;}
    .pc-dlgbody .pc-uv{flex:1;min-width:0;font-size:var(--pc-fs-s1);color:var(--pc-fg);opacity:.94;
      font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-dlgauto{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;padding:9px 11px;
      border:1px solid rgba(var(--pc-w),.10);border-radius:10px;background:rgba(var(--pc-w),.025);}
    .pc-dlgauto label{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;cursor:pointer;color:var(--pc-fg);}
    .pc-dlgauto input[type=checkbox]{width:16px;height:16px;margin:0;cursor:pointer;accent-color:#4aa3ff;}
    .pc-dlgver{display:flex;align-items:center;justify-content:center;gap:16px;margin:0 0 12px;padding:12px 14px;
      border:1px solid rgba(var(--pc-w),.12);border-radius:10px;background:rgba(var(--pc-w),.03);}
    .pc-dlgver-item{display:flex;flex:1 1 0;flex-direction:column;align-items:center;gap:1px;min-width:0;}
    .pc-dlgver-item small{font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    .pc-dlgver-item b{font-size:var(--pc-fs-l2);font-weight:600;color:var(--pc-title);font-variant-numeric:tabular-nums;}
    .pc-dlgver-arr{flex:0 0 auto;color:var(--pc-accent);font-size:var(--pc-fs-l3);line-height:1;}
    .pc-dlghint{margin:0 0 10px;color:var(--pc-muted);font-size:var(--pc-fs-s1);line-height:1.6;}
    .pc-dlgopts{display:flex;flex-direction:column;gap:8px;}
    .pc-dlgopt{appearance:none;display:flex;align-items:center;gap:10px;width:100%;padding:10px 11px;border-radius:10px;text-align:left;
      border:1px solid rgba(var(--pc-w),.14);background:rgba(var(--pc-w),.035);color:var(--pc-fg);font:inherit;cursor:pointer;
      transition:background .15s,border-color .15s;}
    @media (hover:hover){.pc-dlgopt:hover{border-color:rgba(94,179,232,.55);background:rgba(94,179,232,.12);}}
    .pc-dlgopt-ico{flex:0 0 auto;width:30px;height:30px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;
      color:var(--pc-accent);background:rgba(94,179,232,.12);border:1px solid rgba(94,179,232,.26);}
    .pc-dlgopt-ico svg{width:16px;height:16px;}
    .pc-dlgopt-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px;}
    .pc-dlgopt-t{display:block;font-weight:600;font-size:var(--pc-fs);color:var(--pc-title);}
    .pc-dlgopt-d{display:block;font-size:var(--pc-fs-s2);line-height:1.5;color:var(--pc-muted);}
    .pc-dlgopt-chev{flex:0 0 auto;width:14px;height:14px;color:var(--pc-muted);opacity:.65;}
    .pc-dlgopt-chev svg{width:100%;height:100%;}
    .pc-dlgfile{display:flex;align-items:center;gap:10px;margin:0 0 10px;padding:10px 11px;border-radius:10px;
      border:1px solid rgba(var(--pc-w),.12);background:rgba(var(--pc-w),.03);}
    .pc-dlgfile-ico{flex:0 0 auto;width:30px;height:30px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;
      color:var(--pc-accent);background:rgba(94,179,232,.12);border:1px solid rgba(94,179,232,.26);}
    .pc-dlgfile-ico svg{width:16px;height:16px;}
    .pc-dlgfile-main{flex:1 1 auto;min-width:0;}
    .pc-dlgfile-name{font-weight:600;font-size:var(--pc-fs);color:var(--pc-title);overflow-wrap:anywhere;}
    .pc-dlgfile-meta{margin-top:1px;font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    /* 窄屏弹窗：副标让位给标题，版本对照与键值行收窄，按钮区可换行 */
    @media (max-width:380px){
      .pc-dlghead{gap:8px;padding:10px 12px;}
      .pc-dlgsub{display:none;}
      .pc-dlgbody{padding:12px 12px 4px;}
      .pc-dlgbody .pc-ulab{flex-basis:72px;}
      .pc-dlgfoot{padding:10px 12px 12px;}
      .pc-dlgver{gap:8px;padding:10px 8px;}
    }
    /* ── 手机端旧版布局（.pc-legacy）：自动高度面板 + 类别 TAB + 编号分区卡片（系统 pane 与桌面共用动作按钮/日志区/弹窗） ── */
    .pc-panel.pc-legacy{display:block;width:640px;height:auto;
      max-width:calc(100vw - 16px - env(safe-area-inset-left) - env(safe-area-inset-right));
      max-height:calc(100vh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      max-height:calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      max-height:calc(var(--pc-vvh, 100dvh) - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:14px;}
    .pc-panel.pc-legacy[hidden]{display:none;}
    .pc-panel.pc-legacy .pc-tabs{display:flex;gap:12px;align-items:stretch;}
    .pc-panel.pc-legacy .pc-tabscroll{position:relative;flex:0 0 auto;min-width:128px;}
    .pc-panel.pc-legacy .pc-tabbar{display:flex;flex-direction:column;gap:4px;
      border-right:1px solid rgba(var(--pc-w),.12);padding-right:10px;}
    .pc-panel.pc-legacy .pc-tab{appearance:none;text-align:left;border:none;background:transparent;color:var(--pc-fg);
      font:inherit;font-size:var(--pc-fs);padding:8px 9px;border-radius:8px;cursor:pointer;
      display:flex;align-items:center;gap:7px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
      transition:background .15s,color .15s;}
    .pc-panel.pc-legacy .pc-tab.active .pc-ticon{opacity:1;}
    .pc-panel.pc-legacy .pc-tlabel{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;}
    .pc-panel.pc-legacy .pc-tcount{flex:0 0 auto;font-size:var(--pc-fs-s3);opacity:.55;font-variant-numeric:tabular-nums;}
    .pc-panel.pc-legacy .pc-tab.active .pc-tcount{opacity:.85;}
    @media (hover:hover){.pc-panel.pc-legacy .pc-tab:hover{background:rgba(var(--pc-w),.08);}}
    .pc-panel.pc-legacy .pc-tab.active{background:rgba(70,140,255,.24);color:var(--pc-active-fg);font-weight:600;}
    .pc-panel.pc-legacy .pc-tab:disabled{opacity:.4;cursor:not-allowed;}
    @media (hover:hover){.pc-panel.pc-legacy .pc-tab:disabled:hover{background:transparent;}}
    .pc-panel.pc-legacy .pc-tabpanes{flex:1;min-width:0;}
    .pc-panel.pc-legacy .pc-pane{display:block;flex:none;max-height:56vh;max-height:56dvh;overflow-y:auto;overscroll-behavior:contain;
      scrollbar-gutter:stable;padding-right:2px;min-height:0;}
    .pc-panel.pc-legacy .pc-pane[hidden]{display:none;}
    /* 旧版系统 pane：动作按钮放大为易点三格 */
    .pc-panel.pc-legacy .pc-sysactions .pc-sysact{min-height:56px;padding:8px 4px;border-radius:10px;font-size:var(--pc-fs-s2);}
    /* 旧版移动面板按形态兜底触控规格：iPad/模拟器 primary pointer 可能被判为 fine，不能只靠 coarse 媒体查询 */
    .pc-panel.pc-legacy input[type="text"],.pc-panel.pc-legacy input[type="number"],.pc-panel.pc-legacy input[type="time"],
    .pc-panel.pc-legacy select,.pc-panel.pc-legacy textarea{font-size:16px;}
    .pc-panel.pc-legacy button,.pc-panel.pc-legacy input,.pc-panel.pc-legacy select,.pc-panel.pc-legacy textarea,.pc-panel.pc-legacy label{touch-action:manipulation;}
    .pc-panel.pc-legacy .pc-tab,.pc-panel.pc-legacy .pc-sysact{min-height:44px;}
    .pc-panel.pc-legacy .pc-btn,.pc-panel.pc-legacy .pc-dlgbtn,.pc-panel.pc-legacy .pc-dadd,.pc-panel.pc-legacy .pc-daddgroup,
    .pc-panel.pc-legacy .pc-dchip,.pc-panel.pc-legacy .pc-dbtn,.pc-panel.pc-legacy .pc-dback,.pc-panel.pc-legacy .pc-dlgopt,
    .pc-panel.pc-legacy .pc-sch-mode,.pc-panel.pc-legacy .pc-sch-add,.pc-panel.pc-legacy .pc-lvacts button{min-height:44px;}
    /* 编号分区标题行（旧版 01 基础开关 / 02 功能参数 / 03 系统操作）：序号 + 分区名 + 右注 */
    .pc-secthead{display:flex;align-items:baseline;gap:8px;margin:10px 2px 6px;}
    .pc-pane > .pc-secthead:first-child{margin-top:2px;}
    .pc-secthead + .pc-sec{margin-top:0;}
    .pc-sectnum{font-size:var(--pc-fs-s2);font-weight:700;color:var(--pc-accent);letter-spacing:.5px;font-variant-numeric:tabular-nums;}
    .pc-sectname{font-weight:600;color:var(--pc-title);font-size:var(--pc-fs);}
    .pc-sectside{margin-left:auto;font-size:var(--pc-fs-s2);color:var(--pc-muted);font-variant-numeric:tabular-nums;white-space:nowrap;}
    /* 手机端旧版：竖屏时 TAB 条移到顶部单行横滑，两端小箭头提示还能滑 */
    @media (max-width:560px){
      .pc-panel.pc-legacy .pc-tabs{flex-direction:column;gap:8px;align-items:stretch;}
      .pc-panel.pc-legacy .pc-tabscroll{flex:0 0 auto;width:100%;}
      .pc-panel.pc-legacy .pc-tabbar{flex-direction:row;gap:4px;overflow-x:auto;overflow-y:hidden;
        -webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;scrollbar-width:none;
        border-right:none;border-bottom:1px solid rgba(var(--pc-w),.12);padding:0 0 8px;}
      .pc-panel.pc-legacy .pc-tabbar::-webkit-scrollbar{display:none;}
      .pc-panel.pc-legacy .pc-tab{flex:0 0 auto;white-space:nowrap;padding:6px 10px;gap:6px;}
      .pc-panel.pc-legacy .pc-tcount{display:none;}
      .pc-panel.pc-legacy .pc-sub{display:none;}
      .pc-panel.pc-legacy .pc-tabscroll::before,.pc-panel.pc-legacy .pc-tabscroll::after{content:'';position:absolute;top:calc(50% - 4px);
        width:7px;height:7px;margin-top:-5px;border-top:2px solid var(--pc-accent);border-right:2px solid var(--pc-accent);
        opacity:0;pointer-events:none;z-index:1;filter:drop-shadow(0 0 3px rgba(6,10,16,.95));}
      .pc-panel.pc-legacy .pc-tabscroll::before{left:-2px;transform:rotate(-135deg);}
      .pc-panel.pc-legacy .pc-tabscroll::after{right:-2px;transform:rotate(45deg);}
      .pc-panel.pc-legacy .pc-tabscroll.pc-more-l::before,.pc-panel.pc-legacy .pc-tabscroll.pc-more-r::after{opacity:.95;}
      .pc-panel.pc-legacy .pc-tabpanes{flex:1 1 auto;}
    }
    /* 触屏/窄视口下旧版面板与内容区撤掉滚动条槽（放在旧版基样式之后才能盖住 scrollbar-gutter:stable） */
    @media (pointer:coarse),(max-width:560px){
      .pc-panel.pc-legacy,.pc-panel.pc-legacy .pc-pane{scrollbar-width:none;scrollbar-gutter:auto;}
      .pc-panel.pc-legacy::-webkit-scrollbar,.pc-panel.pc-legacy .pc-pane::-webkit-scrollbar{display:none;}
    }
    /* ── 容器宽度档位（panel[data-size] 由 ResizeObserver 按面板实际宽度写入）──
       PC 单窗口（520 设计宽）：xs <340、sm 340–430、md 431–480（顶部横滑 TAB）、lg ≥481（88px 左 TAB）；
       手机旧版（定宽 640）：xs <340、sm 340–544、md 545–639、lg ≥640。
       媒体查询保留作首次开面板前的兜底；稳定后以容器宽度为准：同一套 DOM 在窄分屏/横竖屏/放大缩放下自动重排。 */
    .pc-panel[data-size="xs"] .pc-tb-logo{display:none;}
    .pc-panel[data-size="xs"] .pc-titlebar,.pc-panel[data-size="sm"] .pc-titlebar{gap:6px;padding:8px 10px;}
    .pc-panel[data-size="xs"] .pc-tb-tools{gap:4px;}
    .pc-panel[data-size="xs"] .pc-world,.pc-panel[data-size="xs"] .pc-gem{padding:2px 7px;}
    .pc-panel[data-size="xs"] .pc-sub,.pc-panel[data-size="sm"] .pc-sub{display:none;}
    .pc-panel[data-size="xs"] .pc-grid,.pc-panel[data-size="sm"] .pc-grid,.pc-panel[data-size="md"] .pc-grid{grid-template-columns:minmax(0,1fr);}
    .pc-panel[data-size="lg"] .pc-grid{grid-template-columns:repeat(2,minmax(0,1fr));}
    .pc-panel[data-size="xs"] .pc-pane,
    .pc-panel[data-size="sm"] .pc-pane,
    .pc-panel:not(.pc-legacy)[data-size="md"] .pc-pane,
    .pc-panel[data-size="xs"].pc-legacy,.pc-panel[data-size="sm"].pc-legacy{scrollbar-width:none;scrollbar-gutter:auto;}
    .pc-panel[data-size="xs"] .pc-pane::-webkit-scrollbar,
    .pc-panel[data-size="sm"] .pc-pane::-webkit-scrollbar,
    .pc-panel:not(.pc-legacy)[data-size="md"] .pc-pane::-webkit-scrollbar,
    .pc-panel[data-size="xs"].pc-legacy::-webkit-scrollbar,.pc-panel[data-size="sm"].pc-legacy::-webkit-scrollbar,
    .pc-panel[data-size="xs"].pc-legacy .pc-pane::-webkit-scrollbar,.pc-panel[data-size="sm"].pc-legacy .pc-pane::-webkit-scrollbar{display:none;}
    /* PC 窄档（xs/sm/md）：TAB 条移到顶部单行横滑，内容 pane 独占整宽；面板自身滚动条隐藏并把槽位还给内容 */
    .pc-panel:not(.pc-legacy)[data-size="xs"],.pc-panel:not(.pc-legacy)[data-size="sm"],.pc-panel:not(.pc-legacy)[data-size="md"]{scrollbar-width:none;scrollbar-gutter:auto;}
    .pc-panel:not(.pc-legacy)[data-size="xs"]::-webkit-scrollbar,.pc-panel:not(.pc-legacy)[data-size="sm"]::-webkit-scrollbar,
    .pc-panel:not(.pc-legacy)[data-size="md"]::-webkit-scrollbar{display:none;}
    .pc-panel:not(.pc-legacy)[data-size="xs"] .pc-tabs,
    .pc-panel:not(.pc-legacy)[data-size="sm"] .pc-tabs,
    .pc-panel:not(.pc-legacy)[data-size="md"] .pc-tabs{flex-direction:column;gap:8px;align-items:stretch;}
    .pc-panel:not(.pc-legacy)[data-size="xs"] .pc-tabbar,
    .pc-panel:not(.pc-legacy)[data-size="sm"] .pc-tabbar,
    .pc-panel:not(.pc-legacy)[data-size="md"] .pc-tabbar{flex:0 0 auto;flex-direction:row;gap:4px;
      overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;scrollbar-width:none;
      border-right:none;border-bottom:1px solid rgba(var(--pc-w),.12);padding:0 0 8px;}
    .pc-panel:not(.pc-legacy)[data-size="xs"] .pc-tabbar::-webkit-scrollbar,
    .pc-panel:not(.pc-legacy)[data-size="sm"] .pc-tabbar::-webkit-scrollbar,
    .pc-panel:not(.pc-legacy)[data-size="md"] .pc-tabbar::-webkit-scrollbar{display:none;}
    .pc-panel:not(.pc-legacy)[data-size="xs"] .pc-tab,
    .pc-panel:not(.pc-legacy)[data-size="sm"] .pc-tab,
    .pc-panel:not(.pc-legacy)[data-size="md"] .pc-tab{flex:0 0 auto;white-space:nowrap;padding:6px 10px;}
    .pc-panel:not(.pc-legacy)[data-size="xs"] .pc-tabpanes,
    .pc-panel:not(.pc-legacy)[data-size="sm"] .pc-tabpanes,
    .pc-panel:not(.pc-legacy)[data-size="md"] .pc-tabpanes{flex:1 1 auto;}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabs,.pc-panel.pc-legacy[data-size="sm"] .pc-tabs{flex-direction:column;gap:8px;align-items:stretch;}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabscroll,.pc-panel.pc-legacy[data-size="sm"] .pc-tabscroll{flex:0 0 auto;width:100%;}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabbar,.pc-panel.pc-legacy[data-size="sm"] .pc-tabbar{flex-direction:row;gap:4px;
      overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;scrollbar-width:none;
      border-right:none;border-bottom:1px solid rgba(var(--pc-w),.12);padding:0 0 8px;}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabbar::-webkit-scrollbar,.pc-panel.pc-legacy[data-size="sm"] .pc-tabbar::-webkit-scrollbar{display:none;}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tab,.pc-panel.pc-legacy[data-size="sm"] .pc-tab{flex:0 0 auto;white-space:nowrap;padding:6px 10px;gap:6px;}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tcount,.pc-panel.pc-legacy[data-size="sm"] .pc-tcount{display:none;}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabscroll::before,.pc-panel.pc-legacy[data-size="xs"] .pc-tabscroll::after,
    .pc-panel.pc-legacy[data-size="sm"] .pc-tabscroll::before,.pc-panel.pc-legacy[data-size="sm"] .pc-tabscroll::after{content:'';position:absolute;top:calc(50% - 4px);
      width:7px;height:7px;margin-top:-5px;border-top:2px solid var(--pc-accent);border-right:2px solid var(--pc-accent);
      opacity:0;pointer-events:none;z-index:1;filter:drop-shadow(0 0 3px rgba(6,10,16,.95));}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabscroll::before,.pc-panel.pc-legacy[data-size="sm"] .pc-tabscroll::before{left:-2px;transform:rotate(-135deg);}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabscroll::after,.pc-panel.pc-legacy[data-size="sm"] .pc-tabscroll::after{right:-2px;transform:rotate(45deg);}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabscroll.pc-more-l::before,.pc-panel.pc-legacy[data-size="sm"] .pc-tabscroll.pc-more-l::before,
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabscroll.pc-more-r::after,.pc-panel.pc-legacy[data-size="sm"] .pc-tabscroll.pc-more-r::after{opacity:.95;}
    .pc-panel.pc-legacy[data-size="xs"] .pc-tabpanes,.pc-panel.pc-legacy[data-size="sm"] .pc-tabpanes{flex:1 1 auto;}
    /* 横屏矮视口：给内容让出高度，旧版 pane 限高同步收紧 */
    @media (orientation:landscape) and (max-height:480px){
      .pc-titlebar{padding-top:6px;padding-bottom:6px;}
      .pc-panel.pc-legacy .pc-pane{max-height:50dvh;}
    }
    /* 触屏输入控件 ≥16px：避免 iOS/WebView 聚焦输入时自动放大页面（放大后布局被推走、按钮跑出屏幕） */
    @media (pointer:coarse){
      .pc-panel input[type="text"],.pc-panel input[type="number"],.pc-panel input[type="time"],
      .pc-panel select,.pc-panel textarea{font-size:16px;}
      .pc-panel button,.pc-panel input,.pc-panel select,.pc-panel textarea,.pc-panel label{touch-action:manipulation;}
      /* 主操作与窗格/页签类按钮加大到便于触控的尺寸；标题栏 24px 按钮保持紧凑但已有独立热区 */
      .pc-tab,.pc-sysact{min-height:44px;}
      .pc-panel .pc-btn,.pc-panel .pc-dlgbtn,.pc-panel .pc-dadd,.pc-panel .pc-daddgroup,
      .pc-panel .pc-dchip,.pc-panel .pc-dbtn,.pc-panel .pc-dback,.pc-panel .pc-dlgopt,
      .pc-panel .pc-sch-mode,.pc-panel .pc-sch-add,.pc-panel .pc-lvacts button{min-height:44px;}
    }
    /* ── 运行日志一级类别 / 聊天窗口 / 全局地图（菜单改版）外部宿主与卡片样式 ── */
    /* 宿主能力态（桌面/Android vs iOS 仅查看） */
    .pc-panel[data-host="desktop"] .ms-host-ios{display:none!important;}
    .pc-panel[data-host="ios"] .ms-host-desktop{display:none!important;}
    .pc-pane > .ms-host-desktop > .pc-secthead:first-child,
    .pc-pane > .ms-host-ios > .pc-secthead:first-child{margin-top:2px;}
    .pc-pane > .ms-host-desktop > .pc-secthead + .pc-sec,
    .pc-pane > .ms-host-ios > .pc-secthead + .pc-sec{margin-top:0;}
    /* 日志设置：功能列表（日志等级 / 实时上报与端口），默认收起 */
    .pc-panel .ms-dashcard{border-color:rgba(94,179,232,.28);}
    .pc-panel .ms-dashcard > .pc-sec-head{background:rgba(94,179,232,.08);}
    @media (hover:hover){.pc-panel .ms-dashcard > .pc-sec-head:hover{background:rgba(94,179,232,.13);}}
    .pc-panel .ms-dashcard > .ms-dashbody{padding:8px 10px 10px;}
    .pc-panel .ms-dash-iosnote{background:rgba(240,195,82,.10);border:1px solid rgba(240,195,82,.28);
      color:var(--pc-warn-fg);border-radius:8px;padding:8px 10px;font-size:var(--pc-fs-s2);line-height:1.55;margin:0 0 8px;}
    .pc-panel .ms-dashfnlist{display:flex;flex-direction:column;gap:6px;}
    .pc-panel .ms-dashfn{display:flex;align-items:center;justify-content:space-between;gap:10px;
      padding:8px 10px;border:1px solid rgba(var(--pc-w),.10);border-radius:8px;background:rgba(var(--pc-w),.025);min-width:0;}
    .pc-panel .ms-dashfn.is-disabled{opacity:.5;}
    .pc-panel .ms-dashfn-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto;}
    .pc-panel .ms-dashfn-title{font-size:var(--pc-fs-s1);font-weight:600;color:var(--pc-title);line-height:1.35;}
    .pc-panel .ms-dashfn-hint{font-size:var(--pc-fs-s3);color:var(--pc-muted);line-height:1.4;overflow-wrap:anywhere;}
    .pc-panel .ms-dashfn-ctrl{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:flex-end;min-width:48px;max-width:100%;}
    .pc-panel .pc-dashlvl{box-sizing:border-box;max-width:100%;border-radius:6px;border:1px solid rgba(var(--pc-w),.4);
      background:var(--pc-surf-sel);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s1);line-height:1.35;
      padding:4px 6px;cursor:pointer;}
    .pc-panel .pc-dashlvl:focus-visible{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);}
    .pc-panel .ms-dashfn-realtime{flex-direction:column;align-items:stretch;gap:6px;}
    .pc-panel .ms-dashfn-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0;}
    .pc-panel .ms-portrow{display:flex;align-items:center;gap:8px;min-width:0;padding-top:6px;
      border-top:1px dashed rgba(var(--pc-w),.10);font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    .pc-panel .ms-portrow > span{flex:1 1 auto;min-width:0;}
    .pc-panel .ms-portrow.is-disabled{opacity:.55;}
    .pc-panel .ms-portin{flex:0 0 auto;width:88px;box-sizing:border-box;text-align:right;
      border-radius:6px;border:1px solid rgba(var(--pc-w),.4);background:var(--pc-surf-sel);color:var(--pc-fg);
      font:inherit;font-size:var(--pc-fs-s1);line-height:1.35;padding:4px 7px;}
    .pc-panel .ms-portin:disabled{cursor:not-allowed;opacity:.6;}
    .pc-panel .ms-portin:focus-visible{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);}
    .pc-panel .ms-dashsec{display:flex;flex-direction:column;gap:6px;min-width:0;}
    .pc-panel .ms-dashsec + .ms-dashsec{margin-top:10px;padding-top:10px;border-top:1px dashed rgba(var(--pc-w),.14);}
    .pc-panel .ms-dashsec-title{font-size:var(--pc-fs-s2);font-weight:600;color:var(--pc-title);line-height:1.35;}
    .pc-panel .ms-dashsec-hint{font-size:var(--pc-fs-s3);color:var(--pc-muted);line-height:1.45;overflow-wrap:anywhere;}
    .pc-panel .ms-dashbeh{display:flex;flex-direction:column;min-width:0;}
    .pc-panel .ms-behclear{margin-top:2px;}
    .pc-panel .ms-behconfirm{padding:9px 10px;border-radius:8px;border:1px solid rgba(255,95,65,.35);
      background:rgba(255,60,48,.08);display:flex;flex-direction:column;gap:8px;min-width:0;}
    .pc-panel .ms-behconfirm[hidden]{display:none;}
    .pc-panel .ms-behconfirm-text{font-size:var(--pc-fs-s2);color:var(--pc-fg);line-height:1.45;overflow-wrap:anywhere;}
    .pc-panel .ms-behconfirm-acts{display:flex;gap:8px;min-width:0;}
    .pc-panel .ms-behconfirm-acts .pc-btn{margin-top:0;width:auto;flex:1 1 0;padding:6px 0;}
    .pc-panel.pc-legacy .ms-dashfn{padding:9px 10px;}
    .pc-panel.pc-legacy .ms-portin{min-height:40px;padding:4px 8px;}
    .pc-panel.pc-legacy .pc-dashlvl{min-height:40px;padding:4px 8px;font-size:16px;}
    .pc-panel .ms-runlogbox{padding:0;}
    .pc-panel .ms-mapnote{margin-top:8px!important;}
    .pc-panel .pc-fbtn.is-armed{border-color:rgba(255,95,65,.85);background:rgba(255,60,48,.16);color:var(--pc-red);}
    /* 聊天窗口：快捷切换栏多选下拉（流内展开，避免被卡片 overflow-x 裁剪） */
    .pc-panel .ms-mselrow{align-items:flex-start;flex-wrap:wrap;row-gap:4px;}
    .pc-panel .ms-mselrow > span:first-child{flex:0 0 auto;padding-top:3px;}
    .pc-panel .ms-mselrow > .pc-msel{flex:0 0 112px;width:112px;max-width:112px;min-width:0;margin-left:auto;}
    .pc-panel .ms-chatcard .pc-row select.ms-chatsel{flex:0 0 112px;width:112px;min-width:0;max-width:112px;margin-left:auto;}
    .pc-panel .pc-msel{position:relative;box-sizing:border-box;}
    .pc-panel .pc-msel-btn{box-sizing:border-box;width:100%;display:flex;align-items:center;gap:4px;padding:3px 6px;
      border-radius:6px;border:1px solid rgba(var(--pc-w),.4);background:var(--pc-surf-sel);color:var(--pc-fg);
      font:inherit;line-height:1.35;cursor:pointer;text-align:left;min-width:0;}
    .pc-panel .pc-msel-btn:focus-visible{outline:none;border-color:rgba(150,205,255,.95);box-shadow:0 0 0 2px rgba(90,160,255,.5);}
    .pc-panel .pc-msel-sum{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-panel .pc-msel-caret{flex:0 0 auto;font-size:var(--pc-fs-s3);opacity:.7;transition:transform .15s;}
    .pc-panel .pc-msel[data-open="1"] .pc-msel-caret{transform:rotate(180deg);}
    .pc-panel .pc-msel-panel{margin-top:4px;padding:5px 7px;border:1px solid rgba(var(--pc-w),.22);border-radius:7px;
      background:var(--pc-surf-sel);display:flex;flex-direction:column;gap:3px;box-shadow:0 4px 12px rgba(0,0,0,.28);}
    .pc-panel .pc-msel-panel[hidden]{display:none!important;}
    .pc-panel .pc-msel-opt{display:flex;align-items:center;gap:6px;font-size:var(--pc-fs-s1);line-height:1.45;cursor:pointer;white-space:nowrap;}
    .pc-panel .pc-msel-opt input[type=checkbox]{width:14px;height:14px;margin:0;cursor:pointer;accent-color:#4aa3ff;flex:0 0 auto;}
    .pc-panel.pc-legacy .pc-msel-btn,.pc-panel.pc-legacy .pc-msel-opt{font-size:16px;}
    .pc-panel.pc-legacy .pc-msel-btn{min-height:38px;padding:4px 8px;}
    .pc-panel.pc-legacy .pc-msel-opt{min-height:34px;}
    .pc-panel.pc-legacy .pc-msel-opt input[type=checkbox]{width:18px;height:18px;}
    .pc-panel.pc-legacy .ms-mselrow > span:first-child{padding-top:9px;}
  `;
