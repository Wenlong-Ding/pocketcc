# extension — pocketcc 浏览器扩展

口袋奇兵（Top War，`warh5.rivergame.net`）H5 页游的个人辅助 **Chrome MV3 扩展**。把重复性的日常/活动操作（祝福领取、联盟协作、采集派遣、限时活动、地图侦察、聊天）与登录/断线恢复自动化，全部跑在游戏页面自己的 **MAIN world** 里，复用游戏已登录的会话，不碰账号凭据的加解密。

> 属于 [pocketcc](../README.md) 仓库；配套可选的报文接收服务见 [`dashcam/`](../dashcam/README.md)。
> 个人逆向学习与自用项目。使用第三方辅助可能违反游戏用户协议，风险自负。

## 目录

- [特性](#特性)
- [架构](#架构)
- [目录结构](#目录结构)
- [构建与安装](#构建与安装)
- [打包与发版](#打包与发版)
- [使用](#使用)
- [控制台调试面](#控制台调试面)
- [开发约定](#开发约定)
- [路线图](#路线图)

## 特性

- **免扫码自动登录** — 缓存游戏自己的 `serverToken` 并在下次启动时重放，跳过扫码页；补一个「登出 / 换号」按钮（游戏在自动复用 token 后默认无法主动换号）。
- **自动重连** — 监听断线弹窗与流量停滞，按配置间隔调度整页重载恢复会话；会话恢复健康后自动清零计数。
- **后台保活** — `document_start` 的反节流补丁 + 帧驱动：标签页切到后台仍按 `idleHz` 跑引擎帧与定时器，隐藏页自动化不停摆（默认开启，可关回浏览器行为）。
- **泰坦祝福** — 推送驱动：活动推送一到即领取，零轮询。
- **联盟帮助** — 轮询各类帮助石头并自动协助/领取，按 kind 去重。
- **一键型日常** — 每日补给 / 广告领钻石 / 自动收取金币 / 军火库生产 / 秘密武器空投 / 一键领取 / 每日特惠 / 生日祝福：只出勾选，不带参数，一律走 descriptor 默认值。
- **采集与限时活动自动化** — 领域寻宝（挖矿）、海上夺宝、占领发射井、花车空投、自动下田、自动打野、雷达任务、遗迹奖励：以「推送 + 主动扫描 + 兜底定时」组合触发拉取目标，名额判定后逐条派遣；被服务器以「剩余时间不足以行军」拒派或撞限额的目标当日拉黑，等它从名单消失才解禁。
- **联盟协作** — 联盟集结（按战锤/惧星/难民营分段设置）、联盟礼物、联盟科技、联盟守卫、联盟保卫战、联盟机甲，覆盖捐赠/协助/出征的日常协作。
- **战争之源** — 限时世界 BOSS：以回包 `finishTime` 为在场窗口排表、慢扫补派，不轮询空跑。
- **次元矿洞** — 挖矿与盗窃封存双引擎，预算驱动（剩余次数 / 时间窗 / 冷热加权）规划动作。
- **城市技能 / 玩家点赞 / 异能兽培育 / 卡车争夺 / 惧星集结** — 日常一键与养成循环类自动化。
- **机械制药 / 快速修理** — 制药 lane 单飞排产；英雄免费快速修理 + 医院加速，支持「只开免费线」的灰度用法。
- **假面舞会** — 2026 万圣节基地宝箱：派对分享卡推送一到即领，只出勾选。
- **异能秘境** — 秘境世界（`kind='pab'`）内的多引擎协同：拍宠物（免费手拍打底 + 拖拽推送即拍 + 能量满放持续拍）、拾取（掉落箱/资源点三类合并，按道具 ID 聚合目标持有量）、增益井（队长三槽不重复分类）、编队治疗、BOSS 攻打与投喂、商店低保；自动驾驶（含攻击警告应对）为面板开关，默认关。
- **夺宝奇兵（CS-HUNT）** — 限时组队夺宝：建队/审批/入队一条引擎，探索回合的事件族场景机（选场景 → 拾奖 / 掷骰 / 码盒 / 择技）+ 技能池择优，P4 全自动默认开（保命盾、隐身闪现、末回合清空背包）。
- **CQ26印石（赛季类别）** — 11 个玩法成组：战区宝藏、遗失之箱、能量补充车队、急速解冻、雪原列车、霜之密所抢购、荒芜冰原矿区、猛犸突袭、冰原巨熊、保卫能量、巨兽盛宴。整个类别由活动闸门 `cq26Open` 门控——活动未开启（含符号投影不可得）时整个类别及其二级项不可点。
- **快捷战斗 / 奉旨出征 / 自动防御** — 战斗辅助：面板驱动的快捷攻击（`Shift+1-8` 三连：先派预设再最小出征；移动端无键盘，目标面板在场时浮出九宫格触屏快捷条——默认只放 1-3，按钮布局可在设置里拖拽排布（空行空列自动收起），单击发一波、长按三连，可拖动位置、拖右下角调按钮大小，均按账号记住）、奉旨出征批量发包、受袭自动防御。
- **全局地图** — Shadow DOM 浮层：分区扫描全图点位、按归属/等级/护盾筛选、色块底图，支持跳转/取点，几何与扫描数据落盘（`Ctrl+M` 开合；触屏无键盘时用面板「系统设置」行内「唤出」按钮）。
- **聊天窗口** — 半透明浮层：世界/联盟等多频道收发的独立视图，私聊/跨服侧栏可拖分隔条调宽、点分隔条中点按钮收起/展开；支持 @点名（私聊隐藏）、消息时间戳开关（默认关）、引用、坐标跳转、撤回、玩家信息卡；只读游戏态、经 `pocketcc.chat` 收发，不改写游戏任何状态（`Ctrl+K` 开合；触屏用行内「唤出」按钮）。
- **游戏内快捷键** — `Tab` 飞回基地、`H` 基地↔大世界、`B` 背包、`Esc` 关闭当前弹窗、`1-8`+`G` 在战斗面板选预设并出征；`F8` 切日常/战斗模式。全局输入层单监听统一分派（打字自动让位、修饰键放行、按场景门控）。
- **运行日志（系统日志 × 行为日志独立双子系统）** — 两套概念解耦，共用面板「系统设置 → 运行日志」卡片与独立 `Ctrl+L` 浮窗入口：
  - **系统日志**（`core/log.js`）面向研发/AI 排查：四级（`debug` / `info` / `warn` / `error`，默认 `debug`，`core/log-level.js` 单一真相），只输出到浏览器 Console 与本地 dashcam（日志上送 + 报文录制由卡头「实时上报」开关统一驱动，端口默认 7391）；面板不提供系统日志诊断视图、自动/手动导出与清空。
  - **行为日志**（`core/behavior-log.js` + `core/behavior-log-model.js`）面向玩家核对：业务代码显式 emit 中文短句与结构化字段（`ok` / `fail` / `notice`、当日 `once` 终态去重），不解析系统日志，不受系统日志等级与实时上报开关影响。内存保留最近 300 条并实时通知浮窗；持久化经现有 `storage.slot` 通道分块落本机（64 条 / 24KB / 500ms 封块，先块后 meta；总量超 1MB / 256 块 / 7 天 TTL 回收最旧块；最多 4 个待写块，溢出丢最旧并计数；存储不可用时静默降级为纯内存），刷新后恢复最近 300 条与当日 `once` 终态，并在 `pagehide` / `visibilitychange:hidden` 尽力刷盘。面板提供「清空行为日志」行内确认（同时清内存、`once` 状态与全部分块）。
  - **行为日志浮窗**：系统设置运行日志卡标题行带「唤出」与 `Ctrl+L` 说明，三端恒可用（不随系统日志开关或本机 dashcam 能力门控）；独立 Shadow DOM 浮窗只展示行为日志（标题、条数、关闭、拖拽/缩放并记忆几何、关闭后焦点归还；最多 300 行，超出裁剪最早行、连续同文案折叠），卡内不放系统日志诊断视图。
- **报文录制 / 系统日志上送（dashcam）** — 合并为运行日志卡头启用 checkbox（系统日志实时上报，默认关闭，端口默认 7391，仅 `127.0.0.1` 1–65535），`core/net-collect.js` 仅 tap 缓冲 + 定时批量落盘（落盘由 [`dashcam/`](../dashcam/README.md) 承接），`core/log-collect.js` 缓冲 + 连续同文案折叠后批量 POST；绝不阻断游戏真实收发，录制器自身 quiet 日志不外泄。系统日志仅走 Console 与该链路，行为日志不经过它。
- **设置备份** — 导出/导入配置 blob（不含运行数据），导入逐键并入、写完重读盘并全量重推，即时生效不必刷新页面。判据在 `core/settings-io.js`，口径见[使用 · 设置备份](#设置备份导出--导入)。
- **战斗模式总开关** — 面板上的全局开关（或热键 `F8`）：开启时派行军类的功能主动挂起，纯发包类与会话看门狗继续跑；浮动图标同步切换日常/战斗双态并带呼吸光晕。
- **在线自动升级** — 本地壳季度级换一次，日常只把新远程体传 OSS：后台每 4h 检查、下正文、校验（SHA-256 + ECDSA P-256 验签）后只落缓存，面板/角标/欢迎页脚提示「刷新页面即生效」；OSS 挂了照旧跑包内基线，零中断。
- **面板与菜单** — 三端共用同一套 6 个类别 TAB 面板骨架（**玩家设置 / 联盟设置 / 活动设置 / CQ26印石 / 战斗设置 / 系统设置**，与 `core/menu.js` 的 `CATEGORIES` 1:1，与 `feats/` 目录层级对齐），设计宽 `PANEL_W=570`（默认居中，标题栏可按住拖动并钳制在视口内，切 TAB 位置/尺寸不变；窄视口由 `max-width` 随视口收缩）：标题栏（标题 + 钻石胶囊 + 主题/收起）+ 类别 TAB（lg 左栏 128px 竖排，窄档顶部横滑）+ 右侧当前类别 pane；组卡片（基础设置等）子项全档单列网格（标签 + 内联状态 + 勾选）并带 `on/total` 计数组头，功能卡片带启用开关与详细字段（默认折叠）；不再存在 `.pc-legacy` 旧壳分支。支持深色/浅色/跟随系统主题。**系统设置** pane 顺序：聊天窗口 / 全局地图 / 镜头跳转 / 运行日志卡（默认折叠，卡头带启用 checkbox、「唤出」与快捷键说明，内含「系统日志」区〔等级/实时上报/端口〕与「行为日志」区〔清空行为日志行内确认〕；浮窗仅展示行为日志，不重复系统设置控件）→ 自动重连 / 定时刷新 / 后台保活 / 快捷键一览 → 软件更新卡 → 设置备份卡。软件更新与设置备份为**卡内联确认**（刷新/清除/导入覆盖与跨账号提醒都在卡内行内确认，不再弹独立对话框）；旧三格系统动作栏（更新/备份/退出）与退出确认弹窗 `#pc-sysdlg` 已移除。层级定义在 `core/menu.js`，字段/存储/默认值仍在各功能 descriptor。

## 架构

Chrome MV3。注入目标 `https://warh5.rivergame.net/*`，清单只声明**壳侧**五条产物（IIFE；dev 构建未压缩 + sourcemap 以保控制台栈可读，release 构建 minify 且去 sourcemap）：

| 入口                                | world          | 职责                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist/page-boot.js`                 | ISOLATED       | `document_start` 引导：把 `anti-throttle.js` / `shell.js` 送回页面世界。兜底不支持 manifest `world:"MAIN"` 的 Chromium 分支（如 Lemur/狐猴）；四级兜底（`<script src>`（WAR）→ SW `scripting.executeScript(world:MAIN)` → fetch 内联 → SW 代读内联），每级用 `data-pcc-at` / `data-pcc-shell` 标记确认已启动；支持 `world` 的浏览器上行为与加兜底前一致 |
| `dist/anti-throttle.js`             | MAIN           | `document_start` 就位：对抗后台标签页的定时器/RAF 节流，必须早于游戏与壳                                                                                                                                                                                                                                                                                |
| `dist/shell.js`                     | MAIN           | **本地壳**（`document_idle`）：向 bridge 取「本地已就绪的最优远程体」并 `new Function` 执行；不等网络，执行报错则当场降级跑包内基线                                                                                                                                                                                                                     |
| `dist/bridge.js`                    | ISOLATED       | 唯一持 `chrome.*` 的一侧（`document_idle`）：代理 `chrome.storage` 读写给 MAIN；把报文/日志转发给 background；中继升级命令与状态广播                                                                                                                                                                                                                    |
| `dist/background.js`                | Service Worker | 唯一出网口：代发 `fetch POST http://127.0.0.1:7391/ingest`、`/log` 到本地 dashcam；跑升级状态机（拉清单/下正文/验签/写缓存/`alarms` 定时复检），并经 `chrome.runtime.getURL` 读包内基线                                                                                                                                                                 |
| `dist/popup.html` + `dist/popup.js` | 扩展弹窗       | 登录凭证导入导出（`action.default_popup` 指 HTML，esbuild 只打包 JS、HTML 原样拷贝）                                                                                                                                                                                                                                                                    |

`dist/remote.js`（**远程体** = feats + core 全量，与游戏同域同上下文，hook 游戏网络层与控制器）**不出现在清单里**：同一个文件既上传 OSS、也由后台经 `BASELINE_URL` 读作包内基线，运行时由壳取到并 exec——不设第二份副本。

`manifest.json` 权限：`storage` / `unlimitedStorage` / `scripting` / `activeTab` / `alarms`；`host_permissions`：`http://127.0.0.1/*`、`http://localhost/*`（报文/日志 POST 到本地 dashcam）+ 升级域名（传 `--oss-base=` 时由构建把其 origin 补进数组，「基址与 host_permissions 同值」由构建保证而非人肉；dev 构建不动 manifest）。顶层 `key` 固定扩展 ID，供 OSS CORS 与长期身份复用；tracked 这份存的是 **dev key**，正式与快照的 key 在 `channel-keys.json`，打包时按通道注入（见「发布通道」）。

核心是 **EventBus + 两层 reactor**：

- **EventBus**（`core/bus.js`）— 单例、`emit` 恒同步。固定事件名收在导出的 `EVT` 字典里（`ui.refresh`、`mode.change`、`world.change`、`scene.change`、`player.ready`、`player.configs-reloaded`、`session.healthy`、`session.unhealthy`、`farm.skill-restore`、`update.state`）；动态类只有三条报文族：`net.<cmd>`（推送）、`net.resp.<cmd>`（应答）、`net.req.<cmd>`（本端发包），载荷是 `core/net-observe.js` 的 `Event`。**帧定时不进 bus**（`createCycle` 的 tick 由 reactor 合成，见下），**聊天推送也不进 bus**（`ctx.on.chat` 直连聊天 socket）。
- **reactor**（`core/reactor.js`）— 功能以「说明书」（spec）形态注册（`install`→`configure`→`run`→`pause`），排程靠三个 core 调度原语：A `createCycle`（`core/cycle.js`，电平调和循环）、B `createDrain`（`core/drain.js`，逐条串行消费）、D `createSnapshotPool`（`core/snapshot-pool.js`，边沿推送入池 + TTL + 一次性消耗）；分类里的 C（N 实例各自计时的堆排程）尚无 core 底座，目前只有 `feats/activity/floatcar/` 的局部实现；门控是**可注册集合**（`registerGate`，`shouldRun = installed && enabled && 所有 gate.ok(spec)`），今天只有两个：
  - **`mode` 门控**（`core/mode.js`）— `!(combat && spec.offInCombat)`：战斗模式下挂起派行军类功能。
  - **`world` 门控**（`core/scene-watcher.js` 安装，判据在 `core/world/state.js`）— spec 声明 `kinds` / `places`，对世界态快照（Kind × Place × Phase）求值；空/缺省列表一律放行。**旧的 `scene` 门控（`spec.scenes` 白名单）已退役**，等价迁移到 `places`（`Home`→`base`、`NWorldMap`→`world`）。秘境（`kind='pab'`）是隔离特例：必须显式声明 `kinds:['pab']` 才可能在秘境内运行。
    门控翻 false 走 pause（退订推送、停定时、在飞流程自然退出、保留队列与配置），翻回 true 走 resume 并补扫一轮。
- **底座自注册全局** — `net`/`chat`/`event`/`netCollect`/`logCollect` 五个底座在自己模块底部挂 `window.pocketcc.*`（reactor 功能则**不再**挂全局，`remote.entry.js` 只并入 core 工具）：
  - **net**（`core/net.js`）— `NetMgr` 的 promise 封装（`send`/`sendPB`/`sendPBV2`/`sendGuarded`/`isSending`/`Ret`，15s 应答超时防 await 挂死）+ `NetReciver.onMessage` 单点 hook，把游戏推送/应答派发到 bus；观测面（`collecting`/`stream`/报文归一）拆在 `core/net-observe.js`，载荷归一在 `core/net-payload.js`。
  - **event**（`core/event.js`）— `EventCenter` 的按需订阅封装（`ctx.on.event` 退订自动登记、pause 统一摘除）。
  - **chat**（`core/chat.js` + `core/chat/`）— 聊天底座装配薄壳，实际分五面：`client`（生命周期/连接态）、`send`（主 socket 发包）、`proxy`（签名 REST 读数据）、`receive`（直连 socket 收信 + 自愈重挂）、`normalize`（推送 schema 归一），另加 `context`（共享依赖叶子）与 `log`（日志面开关）。
  - **march / battle**（`core/march.js`、`core/battle.js`）— 行军的统一行为层（856 取列表 / 902·904·920 发撤加速 / 10019 生命周期单点订阅→边沿检测→内部复播）与发包载荷构造器（`plan().preset(n).adjust().build()`，只造数据不发包），均走 ESM import 直取，不挂全局。

报文录制链路（跨进程，绕页面 CSP）：

```
MAIN core/net-collect.js  ──postMessage──▶  bridge.js  ──chrome.runtime──▶  background.js  ──fetch POST──▶  dashcam /ingest
   (缓冲 NDJSON)                            (ISOLATED)                      (service worker)                (按会话定稿落盘 .ndjson)
```

日志上送链路（同一通道、不同 op/端点，与报文录制由同一「实时上报」开关驱动）：

```
MAIN core/log.js sink tee ──▶ core/log-collect.js（缓冲+折叠）──postMessage(op=dashcam-log-flush)──▶ bridge ──▶ background ──▶ dashcam /log（按天直写，超保险丝滚 -NN 段）
```

开关关闭时 dashcam 无需运行，扩展完全独立可用。

移动触控扩展宿主（iOS Orion 等，判定见 `core/host.js` 的 `isTouchMobileExtHost()`）仍是 `ext` 宿主，不伪造 `__pccNative`：面板走 legacy 形态，并在 `mountUI()` 安装与 Android 共用的触控层 `core/mobile-touch.js`（缩放、图标尺寸、自绘 `<select>`），不引入 `__pccMobileBack`、长按原生菜单等 Android 壳专有能力。该宿主没有本机 dashcam：系统设置「运行日志」卡的系统日志区只读降级（卡头实时上报开关与端口输入禁用并显示说明，`registry.js` 阻止启动 dashcam 采集），但行为日志仍独立保存、可清空，浮窗「唤出」与 `Ctrl+L` 三端恒可用；桌面扩展与 Android 的实时上报行与端口也不随卡头勾选置灰/禁用。

### 三端适配规范（PC / Android / iOS）

涉及 UI、交互、宿主能力、日志采集与查看或构建/升级的改动必须同时评估三端；宿主身份、界面形态与能力判据统一收口 `core/host.js`，跨端纯逻辑下沉共享模块（如 `core/mobile-touch.js`、`core/log-level.js`、`core/behavior-log.js`），禁止散落裸 UA 判断：

| 端              | 宿主判据                                        | 界面/触控                                                                      | 能力差异                                                                                                                                                                                    |
| --------------- | ----------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PC 扩展         | `hostKind()==='ext'` 且非移动触控               | 桌面新版固定窗口；快捷键/原生 `<select>`                                       | 本机 dashcam：系统日志走 Console + dashcam（无面板诊断视图）；行为日志分块落盘、浮窗查看、面板手动清空（三端一致）                                                                          |
| Android App     | `hostKind()==='android'`（`__pccNative`）       | legacy 面板 + 共享 `core/mobile-touch.js`；壳桥行为在 `mobile/js/mobile-ui.js` | 保留 dashcam 录制/上送；行为日志分块落盘、浮窗查看、面板手动清空（三端一致）                                                                                                                |
| iOS（Orion 等） | `hostKind()==='ext'` + `isTouchMobileExtHost()` | legacy 面板 + 同一份 `core/mobile-touch.js`；不依赖 Android 壳桥               | 无本机 dashcam：系统设置运行日志卡系统日志区只读降级（卡头实时上报/端口禁用，registry 阻止采集）；行为日志仍独立落盘、浮窗（`Ctrl+L`/唤出）与清空恒可用；实时上报行不随勾选置灰 |

新增能力须按端显式声明能力判据并在菜单、启动、导出层一致降级，同步补三端单测与 `ui-audit` 验证，不能用桌面通过代替三端适配。

### 目录结构

```
extension/
├─ docs/                     设计文档：核心 API（一模块一篇：职责边界/取舍/契约/降级）+ feat 台账 + `adr/` 架构决策记录，见 [docs/README](docs/README.md)
├─ manifest.json             MV3 清单（只引用壳侧 dist/*；顶层 key 存的是 dev 通道那一条）
├─ channel-keys.json         snapshot / release 两档的 manifest.key（仅公钥派生物、不含私钥），打包时按通道注入
├─ assets/                   图标 16/48/128 三档 PNG
├─ dist/                     esbuild 产物（gitignore，不入库）
└─ src/                      共 5 个壳侧入口 + 1 个远程体入口 + popup
   ├─ shell.js               MAIN 薄壳入口（document_idle）：取本地就绪的远程体 → exec → 报错即降级跑包内基线
   ├─ remote.entry.js        远程体入口（= dist/remote.js）；import 顺序即加载顺序：底座 → feats → boot；末段把 core 工具并入 window.pocketcc
   ├─ page-boot.js           ISOLATED 引导（document_start）：world:"MAIN" 不被支持时，把反节流与壳以 <script> 注入页面
   ├─ anti-throttle.js       document_start 反节流（MAIN，早于壳与游戏）；挂 window.pocketccAntiThrottle
   ├─ bridge.js              ISOLATED 入口（chrome.storage 代理 + 转发 background + 中继升级状态）
   ├─ background.js          service worker（代发 POST 到 dashcam、升级状态机、读包内基线，均绕开页面 CSP）
   ├─ popup.html / popup.js  扩展弹窗（凭证导入导出）
   ├─ boot.js                编排器（世界态监视/自动登录/重连 hook/启动闸/UI 挂载）
   ├─ core/                  跨玩法底座 + reactor 生命周期层（100 个 .js，按下面五组）
   │  ├─ 网络与调度
   │  │  ├─ net.js           网络底座（window.pocketcc.net：hook 装配 + 入站路由 + send/sendPB/sendPBV2/sendGuarded）
   │  │  ├─ net-observe.js   net 观测面切片：报文归一 Event 类、cmd 名表、采集 collecting/stream
   │  │  ├─ net-payload.js   应答载荷归一（收口旧 JSON 链路 Ret.data 的形态不对称）
   │  │  ├─ net-collect.js   报文黑匣子流式录制（window.pocketcc.netCollect）
   │  │  ├─ bus.js           EventBus（单例、emit 恒同步）+ 固定事件名字典 EVT
   │  │  ├─ reactor.js       说明书生命周期 + 可注册门控（register/setConfig/registerGate/list）
   │  │  ├─ feat-ctx.js      createCtx(entry, deps)：注入给 spec 的唯一接触面（零 import 工厂，单测可直驱）
   │  │  ├─ cycle.js         A 原语 createCycle（电平调和循环：单飞闸门 + 触发合并 + 看门狗）
   │  │  ├─ drain.js         B 原语 createDrain（逐条串行消费）
   │  │  ├─ snapshot-pool.js D 原语 createSnapshotPool（键控去重 + TTL + wake.at 一次性消耗）
   │  │  ├─ daily-stats.js   当日次数统计原语 createDailyLedger（跳日归零/落盘/按 id 去重）
   │  │  ├─ march.js         行军统一行为层（856 取列表 / 902·904·920 发撤加速 / 10019 边沿检测→复播）
   │  │  ├─ battle.js        行军发包载荷构造器（plan().preset/minimal().adjust().build()，只造数据不发包）
   │  │  └─ defense.js       自动防御行为层（道具选择 + 迁城落点四闸联合搜索 + 扇区轮换）
   │  ├─ 游戏接入（ACL）
   │  │  ├─ game.js          游戏模块 hub（__require 集中；缺失软失败返回 null）
   │  │  ├─ acl-engine.js    ACL 引擎核（SYM 共享表 / probe 惰性探测 / CAPS 自检 / createAcl 工厂 / 插槽注册）
   │  │  ├─ game-api.js      ACL 组装薄壳：import core/acl/* 切片并 re-export + 调试面 debug
   │  │  ├─ acl/             防腐层切片：l10n / bits（Int64 归一）/ session / mail / scene / ui / world（世界态原始信号）/
   │  │  │                   battle-preset / avatar / nav（跳转+镜头抑制）/ march / game-data / hero-icon
   │  │  ├─ event.js         EventCenter 封装（window.pocketcc.event，按需订阅/退订）
   │  │  ├─ chat.js          聊天底座装配薄壳（window.pocketcc.chat）
   │  │  ├─ chat/            聊天五面：client（生命周期/连接态）/ send / proxy（签名 REST 读数据）/ receive（收信自愈）/
   │  │  │                   normalize / context（共享叶子）/ log
   │  │  ├─ home-snap.js     HomeMap 离场景快照（钩 onSceneEnded 克隆冻结，供秘密武器空投原生选点）
   │  │  ├─ world/           世界态：contracts.js（KIND/PLACE/PHASE/GEN 纯词表 + 谓词）+ state.js（四路信号→快照、matchesKind/matchesPlace/actionable/dump）
   │  │  ├─ map.js           世界地图常量真相 + 坐标三系互转 + 只读查询（901 视口 / 906 搜索）
   │  │  ├─ resource.js      资源田「编号真相 + 纯查询」薄底座（family↔groupType↔itemId、遗迹判定）
   │  │  └─ item.js          物品查询/标识薄层（背包持有量、itemId→中文名、奖励 id→主道具）
   │  ├─ 引擎周边与生命周期
   │  │  ├─ registry.js      descriptor 单一真相（configs 读盘/存档、intent 补全、version/migrate 演化、INTERNAL_FEATURES）
   │  │  ├─ menu.js          面板菜单树（六类别→组/功能）单一真相，组闸门语义在此声明
   │  │  ├─ mode.js          战斗模式布尔 + `mode` 门控（不持久化，默认日常）
   │  │  ├─ scene-watcher.js 世界态采集驱动 + `world` 门控安装器（事件驱动 + 2s 兜底轮询）
   │  │  ├─ session.js       会话健康广播 + 自动重连（断线弹窗/流量停滞/启动看门狗）
   │  │  ├─ player.js        UID 侦测与切换（配置按 UID 隔离的源头）
   │  │  ├─ auto-login.js    token 缓存重放（免扫码）+ 补登出能力
   │  │  ├─ hotkeys.js       全局快捷键注册表（单监听统一分派：打字让位 / 修饰键放行 / scenes+kinds+places 三层门控）
   │  │  └─ constants.js     实例命名收口：两 world 的 postMessage 命名空间 NS、存储前缀根段、发布通道后缀
   │  ├─ 存储 / 升级 / 日志
   │  │  ├─ storage.js       MAIN→bridge 代理读写 chrome.storage（UID 前缀下 config/data 两个 blob + slot 分片 + raw 通道）
   │  │  ├─ settings-io.js   设置备份导出/导入判据纯函数（信封 schema/文件名/逐键取舍），不碰 DOM 与 storage
   │  │  ├─ update.js        升级通道判据单一真相（版本/清单/地址/就绪选择/下载决策/验签/提示口径），纯函数无 I/O；`BASELINE_URL` 声明处
   │  │  ├─ update-keys.js   验签公钥常量（SPKI base64 + 签名算法口径）：公开、随壳分发；私钥只在发布端
   │  │  ├─ update-client.js MAIN 侧只读镜像：向 bridge 取快照、订阅状态广播，供面板/角标/欢迎页脚消费
   │  │  ├─ log.js           统一日志 [POCKETCC://MODULE] + 唯一 sink tee 口（Console 与 dashcam）
   │  │  ├─ log-level.js     系统日志等级四档单一真相（首字母/归一化/等级过滤）
   │  │  ├─ log-collect.js   日志上送器（window.pocketcc.logCollect）：缓冲 + 折叠 + 批量 POST dashcam /log
   │  │  ├─ behavior-log.js  行为日志子系统（显式中文短句事件、内存最近 300 条、分块落盘/恢复/清空/降级）
   │  │  ├─ behavior-log-model.js 行为日志纯模型（归一化/NDJSON/元数据回收/尾块选取）
   │  │  └─ util.js          跨 feat 纯函数叶子（sleep/createWaker/parseData/todayStr/safeStringify/serverTimeSec…）
   │  └─ ui/                 表现层：Shadow DOM 浮动图标 + 面板（PC 固定窗口文字 TAB / 旧版编号分区；标题栏/勾选网格/深浅主题）+ 独立浮窗（聊天/地图/运行日志等；12 文件 + field-types/ 27）
   │     ├─ index.js         mountUI 编排（图标/面板/热态）
   │     ├─ panel.js         菜单树→卡片/pane 渲染、世界态与钻石读数、升级横幅；wire.js 绑事件
   │     ├─ fields.js        descriptor.fields[] → 面板行纯构建器（具体类型渲染已迁 field-types/）
   │     ├─ field-types/     字段类型 module 注册表：23 个类型各一文件（number/string/text/select/uid/uidlist/sortlist/
   │     │                   ranges/timeranges/multiopts/tripick/ctrlrow/infogrid/itemlist/huntlist/farmrules/minerules/
   │     │                   presetpool/rallygrid/queueskills/button/checkbox/note）+ index 注册表 + ctx/row-drag/uid-core 共享核
   │     ├─ welcome.js       启动署名告知页（非模态，不参与任何准入判定）
   │     └─ consts/dom/icon-pos/icon-svg/panel-css  零依赖叶子原语
   └─ feats/                 功能模块：目录层级对齐面板六类别，71 个 feat 注册点 = 69 个 index.js + system/map 簇的两个独立入口
      ├─ player/            玩家设置（29）：daily-supply / monthly-card / ad-diamond / bounty-quest / auto-coin-collect /
      │                     secret-weapon-drop / one-click-claim / daily-deal / limited-time-offer / shopping-cart /
      │                     vip-daily-gift / decoration-free-gift / birthday-bless / hero-recruit / mail-auto-read /
      │                     sandbox-drill / armory-material / potion-craft / player-like / source-of-war /
      │                     truck-intercept / auto-farm / auto-hunt / fear-star-rally / radar-task / mine-cave /
      │                     beast-breed / city-skill / gather-preset（采集编队解锁，隐藏默认项）
      ├─ alliance/          联盟设置（8）：alliance-help / alliance-gift / alliance-science / alliance-behemoth /
      │                     alliance-defender / alliance-rally / alliance-boss（联盟机甲）/ relic-reward
      ├─ activity/          活动设置（14）：sea-treasure / mecha-treasure / domain-treasure / mask-dance /
      │                     super-value-gift / red-bag / aureole-slot / city-award / bargain-shop / titan-blessing /
      │                     floatcar / launch-silo / secret-realm（异能秘境）/ cs-hunt（夺宝奇兵）
      ├─ cq26/              CQ26印石赛季（11）：excav（战区宝藏）/ wl-chest（遗失之箱）/ energy-convoy（能量补充车队）/
      │                     ice-shake（急速解冻）/ train（雪原列车）/ shop（霜之密所抢购）/ wl-mine（荒芜冰原矿区）/
      │                     mammoth（猛犸突袭）/ wl-beast（冰原巨熊）/ ark-energy（保卫能量）/ feast（巨兽盛宴）
      ├─ battle/            战斗设置（5）：quick-attack（快捷战斗）/ imperial-decree（奉旨出征）/ auto-defense（自动防御）/
      │                     quick-repair（快速修理）/ war-dock（战备坞）
      └─ system/            系统设置（4 个簇目录，簇内可含多个 feat 入口）
         ├─ chat/           聊天窗口：index / chat-overlay / channels / classify / constants / context / history / jump / normalize / send
         ├─ map/            全局地图与镜头跳转：global-map + quick-jump 两个 feat 入口（+ jump-overlay / map-meta / map-overlay / render / scanner / store / terrain）
         ├─ hotkey/         游戏内快捷键行为：fly-home / scene-toggle / open-bag / close-popup / battle-panel / aux-docs
         │                  （无 index.js：逐文件 bind() 自激活）
         └─ scheduled-refresh/ 定时刷新：index
```

feat 目录的固定形态是**目录 + `index.js` + `constants.js`**（40 个 feat 只有这两个文件）：`index.js` 是装配层（唯一 `reactor.register`，spec + 面板 descriptor + env 注入），`constants.js` 只收「服务器↔客户端契约号 + 内置调参」。复杂玩法在其上按「只读扫描 / 写动作 / 纯判据 / 引擎 / 共享叶子」分层（如 `cq26/wl-mine/` 的 survey+act+legs+items+march-loop、`player/mine-cave/` 的 mining+steal-pack+match），活动专属的游戏符号收在 `api.js`（`alliance-defender` / `auto-coin-collect` / `secret-weapon-drop`）。

## 构建与安装

前置：Node.js（开发用 esbuild，扩展无运行时依赖）。构建脚本在**仓库根**的 `package.json`。下面先给日常调试那一条（dev 档）；三档完整命令与产物目录见「[三档构建速查](#三档构建速查)」，版本号怎么抬见「[版本号规则](#版本号规则三段式-xyz)」：

```bash
# 在仓库根执行
npm install
npm run build     # 或 npm run watch（壳侧 + 远程体各入口并行监听）
```

加载到 Edge/Chrome：

1. 打开 `edge://extensions`（或 `chrome://extensions`），开启「开发人员模式」。
2. 「加载解压缩的扩展」选择 **`extension/` 这一层**（直接含 `manifest.json` 的目录；选仓库根或 `dist/` 会报清单缺失）。
3. 打开游戏页登录即可。**改完源码必须 `npm run build` 并 F5 刷新游戏页面**（不是只重载扩展）——MAIN world 的 monkey-patch 只有干净页面才清得掉。

### UI 窄屏审计（字段布局改动必跑）

```bash
npm run ui-snapshot          # 结构基线：全部字段类型的 render HTML 逐字一致
npm run ui-audit             # 窄屏布局：生成审计页并在 http://127.0.0.1:8141/ 提供服务
npm run ui-audit -- --check  # 无头 Chrome 自动跑审计并作 CI 闸门（FAIL 退码 1；可用 CHROME_PATH 指定浏览器）
```

`ui-audit` 把 `tests/fixtures/ui-snapshots` 的全部夹具塞进桌面/旧版两套真实面板骨架（共享标题栏 + 完整工具区），按 320/360/430/1000 四档视口 + 边界探针（含 560/561、719/720 等）+ 横屏矮视口（640×360、568×320）量横向溢出、标题栏按钮可见性、硬截断与容器档位布局；判据与定宽规则见 [docs/ui-width.md](docs/ui-width.md)。改了字段 render 或面板 CSS 后，至少过 `--check` 0 FAIL。

### 开发调试与升级通道

日常调试**不需要任何密钥**：dev 构建（`npm run build` / `watch`）把 `__OSS_BASE__` 注入空串，`configured()` 即为 false（基址或验签公钥任一为空都视为未配置），`runCheck` 开头就把状态归 `unconfigured` 直接返回——不发请求、不下载正文，跑的是磁盘上你刚构建出来的那份 `dist/remote.js`。dev 构建也不碰 `host_permissions`，不会撤销发布用的那条域名权限。

一个细节以前会咬人、现在不会了：`serveBundle` **不看 `configured()` 闸门**，它照样读升级缓存、与包内基线比个高并取高的那份执行。早期 dev 与发布壳共用一个 `manifest.key`（⇒ 同一个扩展 ID ⇒ 共用 `chrome.storage.local`），装过发布壳再回 dev 调试就会被那份旧缓存抢先。现在三档通道各持一组 key、各是独立实例（见下节「发布通道」），dev 读的是 `pccupd.dev:bundle`，与正式/快照的缓存天然分开，不需要再手动「清除已下载包」。

一句口诀：**调试不碰远程，发版才签名**——签名是「仓库里常驻的公钥 + 仓库外常驻的私钥」，不是每次构建现填的密钥。`UPDATE_BASES` 一旦填成真实地址，`esbuild.config.mjs` 那道「有基址、无验签公钥即退出」的 fail-fast 就对所有发布形态生效（`build:release` / `pack:extension:remote`、`pack:extension:shell`）；公钥已随 `core/update-keys.js` 入库，故这些构建本身零密钥，`pack:extension:shell` 出壳不需要任何密钥，只有 `pack:extension:remote` 生成签名清单需要签名私钥（见「发远程体」）。

两条与「壳 exec 远程体」这个注入方式绑定的调试事实：

- 代码跑在 eval 里，Sources 面板的落点是 `(eval)`；最省事的断法是**在想停的位置写一行 `debugger;`**。去 `Page → chrome-extension://…/dist/remote.js` 那个文件上打断点大概率不命中——那是包内资源实例，与被 eval 出来的那份不是同一个 script。`__DEVTOOLS__` 门控的调试探针在 dev 构建里照常保留。
- 跑完 `pack:extension:remote` / `pack:extension:shell`（任一发布模式），`extension/dist/` 会停在 release 形态（minify、无 sourcemap、通道开启）。回调试前补一句 `npm run build`；判断自己处在哪种形态，看 `dist/remote.js.map` 在不在最省事。

## 打包与发版

统一打包与上传命令（仓库根执行，缺省 `--channel=snapshot`；`dev` 调试不走这里）：

```bash
npm run pack:extension:remote -- --channel=snapshot [--notes="..."]   # 只出远程体 + latest.json（需签名密钥）
npm run pack:extension:shell  -- --channel=snapshot [--notes="..."]   # 只出壳：壳目录 + 壳 zip + shell.json（免密钥）
npm run publish:extension:remote -- --channel=snapshot                # 把上面 remote 的待上传件传到 OSS
npm run publish:extension:shell  -- --channel=snapshot                # 把上面 shell 的待上传件传到 OSS
```

两条线各自独立：`pack:extension:remote` 产出远程体 + `latest.json`（需签名密钥，不碰壳 zip/`shell.json`）；`pack:extension:shell` 产出壳目录 + 壳 zip + `shell.json`（不需要任何密钥，不碰 `latest.json` 与远程体正文）。`pack:*` 只产出待上传件，不连接也不上传 OSS；上传走 `publish:*`（`scripts/oss-upload.mjs`，见「上传到 OSS」）。

发版是两件事：**换壳**（季度级，朋友要重新加载一次目录）与**发远程体**（日常，朋友零动作、刷新页面即升级）。

| 层           | 内容                                                                                                                                                | 变更频率           | 朋友侧动作                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------ |
| 本地壳       | `manifest.json` + `dist/{page-boot,shell,bridge,background,anti-throttle,popup}.js` + `dist/popup.html` + `dist/remote.js`（兼离线基线）+ `assets/` | 季度级重发一次     | 一次性「加载解压缩的扩展」                 |
| OSS 远程体   | `pocketcc-remote-<ver>.js`（快照通道多一段摘要：`pocketcc-remote-<ver>-<sha8>.js`，见「快照通道的发布身份」）+ `latest.json`                        | 每次发版           | 无，刷新页面即升级                         |
| OSS 壳安装包 | `pocketcc-extension-<ver>.zip`（快照通道带内容摘要：`pocketcc-extension-<ver>-<id8>.zip`）+ `shell.json`（壳更新提醒清单，见「发壳」）              | 与壳同批（季度级） | 下载 zip → 解压覆盖原目录 → 扩展页重新加载 |

### 版本号规则（三段式 X.Y.Z）

**壳与远程体都遵循同一套规则**：

| 段  | 名称   | 什么时候抬                                                                        |
| --- | ------ | --------------------------------------------------------------------------------- |
| `X` | 主版本 | **架构上有重大调整**：注入机制/分层方式更换、存储结构不兼容、跨多个玩法的地基重构 |
| `Y` | 大版本 | **重大功能新增或删除**：新增一整个玩法大类、砍掉一块能力、面板信息架构重排        |
| `Z` | 小版本 | **小功能与漏洞修复**：单个玩法的行为修正、参数补全、崩溃或误判修复                |

四条硬约束：

- **只维护一处**：版本号的唯一真相源是仓库根 `package.json` 的 `version`。任何构建都会自动同步进 `extension/manifest.json`，出发布包时再覆写分发目录里那份——**不要手改 manifest 的版本**，改了也会被下次构建盖掉。
- **只允许三段纯数字**。Chrome 的 `manifest.version` 只接受 1–4 段纯数字，`publish-oss.mjs` 另按 `/^\d+(\.\d+)*$/` 拦一道。
- **通道名绝不进版本号**。`1.3.0-dev` 会被 `cmpVer` 判成与 `1.3.0` 同版（逐段 `parseInt` 把 `0-dev` 折叠成 0），后果是静默不更新；dev / snapshot / release 是版本号**之外**的独立维度，见下节与 [ADR-0003](docs/adr/0003-release-channels.md)。
- **正式通道内一号一正文**。`cmpVer` 相等即 `stay`，已拿到那一版的人永远不会重下；同号重发就 `Z++`（`publish-oss.mjs` 撞到同号摘要不同会 warn）。抬 `X` 若动了存储结构，须保证向后兼容，或在欢迎页/面板明说需要重新配置。
- **快照通道不看号看「发布身份」**（`版本号@摘要前 8 位`）：同号换正文照样会推更新，不必为了让客户端重下一份而抬号。详见下文「快照通道的发布身份」。

### 壳与远程体是两条各自递增的线

两者同源于一次构建、共用同一个 `package.json.version`，但发布节奏不同：

- **出壳**（`npm run pack:extension:shell -- --channel=<snapshot|release>`）时：壳号 = 远程体号 = 当时的 `version`。
- 之后**只发远程体**：远程体号随每次发版 `Z++` / `Y++`，壳号停在上次出壳那一刻。所以面板上出现「壳 v1.0.0 · 远程体 v1.0.5」**属正常，不是 bug**。
- **不变式：壳号永远 ≤ 远程体号**。壳的号只能靠重新出壳前进，而重新出壳用的就是当下的 `version`，没法让壳单独抬号。
- 只有壳侧文件（`shell.js` / `bridge.js` / `background.js` / `anti-throttle.js` / `page-boot.js` / `popup.js`）真变了才重发壳，那通常是一次 `Y` 或 `X` 级变更；清单里的 `shellMin`（发布时用 `--shell-min=` 设）就是「人手上那批壳的下限」，低于它的壳会被提示重新加载。
- 每发一版打 git tag `v<version>`；换壳另记一次。

### 发布通道（dev / snapshot / release）

同一份代码按**风险级别**出三个实例：各自一个扩展 ID、各自一份数据、各自一条更新源。通道与版本号是两个维度——`1.3.0` 可以先发快照、验过再发正式，两次都叫 `1.3.0`。为什么不能把通道写进版本号（`1.3.0-dev`）见 [ADR-0003](docs/adr/0003-release-channels.md)：`cmpVer` 会把 `1.3.0-dev` 判成与 `1.3.0` 同版，后果是静默不更新。

| 通道     | 干什么用             | 远程升级                       | 编译 + 打包命令                                            | 分发目录                                     | 扩展 ID                            |
| -------- | -------------------- | ------------------------------ | ---------------------------------------------------------- | -------------------------------------------- | ---------------------------------- |
| dev      | 日常改代码调试       | 关（注入空基址，整条通道短路） | `npm run build`                                            | 直接加载 `extension/`                        | `ogmdkmglhpmlgbjdmpionopdcbfbepbp` |
| snapshot | 自己先吃真实分发链路 | 开，指 `/extension/snapshot/`  | `npm run pack:extension:remote -- --channel=snapshot`；出壳用 `npm run pack:extension:shell -- --channel=snapshot` | `extension/out/snapshot/pocketcc-extension/` | `agagndkjekiamgceioibegbfbnhlmmkl` |
| release  | 发给所有人           | 开，指 `/extension/release/`   | `npm run pack:extension:remote -- --channel=release`；出壳用 `npm run pack:extension:shell -- --channel=release`   | `extension/out/release/pocketcc-extension/`  | `apdhbapmdnmbfcfcmknbclgbelcegapj` |

两条发布通道的产物统一收在 **`extension/out/`** 这个分发出口下，每个通道一层：「`extension/out/<通道>/pocketcc-extension/`」是壳、「`extension/out/<通道>/oss/`」是待上传件（正式即 `extension/out/release/pocketcc-extension/` + `extension/out/release/oss/`，快照即 `extension/out/snapshot/` 下那两份）。叶名一致、通道名在上一层分开，两批壳物理上不可能互相覆盖（dev 不出包、也不上传，直接加载 `extension/`）。

`out/` 与 `dashcam/store/` 同构：一个工程一个产物 sink，目录名不混进 `src`/`docs`/`assets` 这些工程名。它**只装分发件**，构建输出 `extension/dist/` 不在里面（那个路径写死在 tracked manifest 里、Chrome 直读，且与壳内那层 `dist/` 逐字节对应）。另提醒：别把本地 `extension/out/release/` 跟 OSS 上的远端前缀 `/extension/release/` 混了——后者是上传目标地址，与本地目录无关，改名不影响它。

三档在 `chrome://extensions` 里靠名字一眼分辨：**口袋控制中心（开发版）** / **口袋控制中心（快照版）** / **口袋控制中心**。名字在两处定：tracked 的 `extension/manifest.json` 写「（开发版）」（那个目录就是 dev 实体），出包时由 `package-release.mjs` 的 `PKG_NAMES` 按通道覆写分发目录那一份。名字与扩展 ID 无关（ID 只由 `manifest.key` 派生），改名字不换实例、不动数据，也不影响任何运行逻辑（源码只读 `getManifest().version`）。

三个 ID 由三组 `manifest.key` 派生。正式与快照的 key 存在 `extension/channel-keys.json`（只有公钥派生物、不含私钥，可入库），打包时按通道注入；tracked 的 `extension/manifest.json` 里那条是 **dev key**。这么放是为了把正式 ID 从定稿起冻结住：此后无论怎么改构建，朋友手上的实例与数据都不受影响。**换任何一条 key = 换一个全新实例**（数据从零开始），三条线定稿后别再动。

实例命名一律带通道后缀（`.dev` / `.snapshot`，正式刻意留空以便存量零迁移）：postMessage 协议名 `NS`、存储前缀 `pocketcc<后缀>.u{uid}.`、升级三键 `pccupd<后缀>:bundle|state|pref`。口径收口在 `core/constants.js` 一处，`tests/core/channel-isolation.test.js` 守这三处不漏一处。

**同时只启用一个通道。** 三套构建都往同一个游戏页注入，两套远程体并存等于同一个账号跑了两套自动化（重复出征、互相踩状态）。MAIN world 里两层各有守卫，但行为不一样，值得知道：

- **壳**：启动标志现在记的是通道名，后到的通道不执行远程体，并在控制台点名「本页已由哪个通道占用」——这是兜底，不是让你同时开着试。
- **anti-throttle**（`document_start`）：守卫仍是布尔，后加载的通道整套补丁直接跳过 ⇒ 它用的是**先加载那个通道**的补丁版本。两条通道版本不同步时，排查这段行为要按先加载者算。

ISOLATED world 的 `bridge` 每个扩展各自一份，不在此列。

### 快照通道的发布身份（版本号@摘要）

快照通道是作者自己先吃的那一条，一天可以出好几个包。若每个包都得 `Z++`，号会在一日之内从 `1.0.0` 涨到 `1.0.9`，等真要发正式时号已经被吃掉了。所以快照通道**不靠抬号来表达「换了一份正文」**，而是把发布身份做成二维：

- **release：身份就是版本号**（`1.4.0`）。上面的规则一字不变，仍是一号一正文、`cmpVer` 相等即 `stay`。
- **snapshot：身份是 `版本号@正文摘要前 8 位`**（`1.0.0@03b39054`）。版本号可以一直钉在 `1.0.0`，只要正文变了，客户端就认出这是另一份发布、照常下载并提示刷新。

摘要取的就是清单里那个 `sha256` 的前 8 位（小写十六进制），同源三处：**清单标签 / 正文文件名 / UI 展示**。于是 `pocketcc-remote-1.0.0-03b39054.js` 这个对象名自带摘要——同号换正文落在**不同对象名**上，`immutable` 永久缓存没有被违背，谁也不会被缓存挡在旧正文里；release 的对象名照旧只带版本号。

三条设计前提，改代码时别绕过：

- **摘要绝不并进版本号**。`cmpVer` 逐段 `parseInt`，`0@03b39054` 会被折叠成 `0`，那就又回到「同号判等 → 静默不更新」。身份是**版本号之外独立的一串**，只在需要回答「是哪一份正文」的地方出现。
- **分叉只由通道常量得出**：`core/update.js` 里 `DIGEST_IDENTITY = CHANNEL_NAME !== 'release'`，`identityOf(ver, sha)` 在未注入通道的构建里退化成纯版本号，所以 release 侧的行为与既有断言一字不变。`tests/core/channel-isolation.test.js` 把这个分叉也守成了源码级纪律（不许有人自己比通道字面量）。
- **人工位按身份记账**：「稍后」与隔离存的是身份串（`dismissedId` / `blockedId`）而不是版本号——快照通道里「稍后」掉的只是 `1.0.0@aa11bb22` 那一份，同号的另一份正文照旧会提示。旧键 `dismissedVer` / `blockedVer` 仍可读出（一次性兼容迁移，不抹存量配置）。

用户侧两处可见（只有快照通道带摘要，正式通道一个都不出现）：欢迎页页脚 `pocketcc v1.0.0@03b39054 · snapshot`；系统 tab 的软件更新区里「壳版本 / 远程体版本 / 本地已就绪 / 待生效」四行读数都挂身份——壳取壳包内容摘要前 8 位，远程体取正文 sha256 前 8 位，有壳更新时壳行追加「可升 v<目标身份>」。不再单列「就绪包摘要」行，完整 sha256 收在「远程体版本 / 本地已就绪」行的悬停提示里。判据与展示分别由 `tests/core/update-snapshot-identity.test.js`、`tests/core/ui/update-display-snapshot.test.js` 锁住。

### 三档构建速查

**dev：日常调试，零密钥、零上传**

```bash
npm install
npm run build        # 或 npm run watch（六入口并行监听）
```

在 `chrome://extensions` 加载 **`extension/`** 这一层。改完源码 → 再 `npm run build` → F5 刷新游戏页。不发请求、不读 OSS，跑的就是磁盘上刚构建出的 `dist/remote.js`。

dev 也**不出分发包**：`package-release.mjs --channel=dev` 会直接中断——另拷一份副本出去，每次 `watch` 后它就过期了，不如直接加载源码目录。

**snapshot：自己先吃真实分发链路**

```bash
# 两把密钥都缺省读仓库根文件（都已 gitignore、不随仓库分发）：
#   .update-hmac-key      HMAC 兼容钥（只给 1.0.0 旧壳生成 hmac 字段；PCC_UPDATE_KEY_FILE / --update-key= 可覆写）
#   .update-sign-key.pem  ECDSA 签名私钥（PCC_SIGN_KEY_FILE / --sign-key= 可覆写）
# 需要新版才改根 package.json 的 version（通常 Z++），然后：
npm run pack:extension:remote -- --channel=snapshot --notes="快照：改了行军回收"
```

产出：`pack:extension:remote` 只出待上传件 `extension/out/snapshot/oss/{pocketcc-remote-<ver>-<sha8>.js, latest.json}`（正文文件名里那段摘要就是发布身份的后半，见「快照通道的发布身份」；上传走 `npm run publish:extension:remote -- --channel=snapshot`）；要重装/换壳跑 `pack:extension:shell`，出分发壳 `extension/out/snapshot/pocketcc-extension/`（**只需装一次**，之后靠自动升级）以及壳 zip 与 `shell.json`（见「发壳」）。

快照通道不必为「让人重下一份」抬号：代码改了就发，正文摘要一变，客户端自然认出是新的一份发布（`package.json` 的 `version` 可以一直停在 `1.0.0`）。

**release：发给所有人**

```bash
# 密钥同快照：缺省读 .update-hmac-key 与 .update-sign-key.pem，无需每次 export（仓库根执行）
npm run pack:extension:remote -- --channel=release --notes="修了自动下田卡格"
```

`pack:extension:remote` 产出 `extension/out/release/oss/` 待上传件（上传走 `npm run publish:extension:remote -- --channel=release`）；`pack:extension:shell` 产出 `extension/out/release/pocketcc-extension/`（要压缩发朋友的那份壳）与壳 zip、`shell.json`（上传走 `npm run publish:extension:shell -- --channel=release`）。

**转正（快照 → 正式）不必升号**：同一批代码跑一次 `npm run pack:extension:remote -- --channel=release` 再 `npm run publish:extension:remote -- --channel=release`，朋友侧零动作。

**缺密钥时的表现**：`pack:extension:remote` 需要两样不同的东西——清单 `sig` 用的**签名私钥**（缺省 `.update-sign-key.pem`，或 `--sign-key=` / `PCC_SIGN_KEY_FILE`）与 `hmac` 兼容字段用的 **HMAC 兼容钥**（缺省 `.update-hmac-key`，或环境变量 `PCC_UPDATE_KEY` / `--update-key=`），缺一样都 fail-fast（私钥与内置公钥不是一对也会当场中止）；`pack:extension:shell` 出壳**不需要任何密钥**（壳里只嵌入公开的验签公钥）。只有 dev 不受影响（它靠空基址把整条远程通道短路掉）。

### 出壳：`npm run pack:extension:shell -- --channel=release`（快照：`--channel=snapshot`）

命令串两步：`esbuild --release` → 组装分发目录，输出到：

```
extension/out/release/pocketcc-extension/
├─ dist/          各入口产物（仅 *.js 与 popup.html，无 .map）；remote.js 既是被 exec 的正文也是包内基线；shell-id.json 是壳内容身份（见「发壳」）
├─ manifest.json  version 覆写为当前构建版本
└─ assets/        图标
```

目录名固定不带版本号，便于朋友按同一路径加载、下次换壳原地覆盖。快照通道走 `npm run pack:extension:shell -- --channel=snapshot`，输出到同构的 `extension/out/snapshot/pocketcc-extension/`（壳目录按「`extension/out/<通道>/pocketcc-extension/`」统一格式）——**两个目录的差别只有 `manifest.key`（⇒ 扩展 ID）与注入的基址**，其余逐字节同形。

release 构建相对开发包的差异：`minify: true` + **关闭 sourcemap** + 去 legal 注释。壳与远程体都只 minify、**不做二次混淆**（远程体执行的是你写的代码，可审计性优先）。

把整个 `extension/out/release/pocketcc-extension/` 文件夹压缩发过去，对方走 `chrome://extensions`（或 `edge://extensions`）→ 开「开发人员模式」→「加载解压缩的扩展」选这一层目录即可（是已解压扩展，不是 .crx）。提前告知：

- Chrome 会定期弹「请停用开发者扩展」，属正常现象。
- 不做 CRX 与 `update_url` 自托管更新：普通 Windows 设备上会被标 `[BLOCKED]`、sideload 的 CRX 会被自动禁用，故升级能力全走「壳内远程体」这一条路。
- 主城就绪后起功能与面板，并顺带弹一个署名欢迎页（非模态告知，不点也不影响使用；勾选「不再显示」后按浏览器记住，下次进入不再弹）。

### 发远程体：`npm run pack:extension:remote -- --channel=release`（快照：`--channel=snapshot`）

下面按正式通道写，快照走同一条流程、只是命令带 `--channel=snapshot`、目录换成各自那份（速查见上文「三档构建速查」）。

前提：`esbuild.config.mjs` 顶部的 `UPDATE_BASES` 已填成真实地址（按通道取；留空即该通道不启用，脚本会 fail-fast）；发布端另持签名私钥。清单现在是**双字段**：`sig`（ECDSA P-256 签名，新壳只认它）与 `hmac`（HMAC-SHA256，仅为已分发的 1.0.0 旧壳保留的兼容字段）。三样东西各管各的，都是「换一次→重发壳」级别：

| 组件                                                           | 管什么                                                                                                       | 换掉的代价                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `UPDATE_BASES[channel]`                                        | **去哪拿**。清单地址 = 基址 + `latest.json`；正文地址 = 基址 + 清单里的相对 `file`。它是客户端唯一的信任边界 | 地址烧在壳里、面板刻意不提供配置项 → 换基址等于重发所有人手上的壳     |
| `UPDATE_PUBKEY_SPKI`（公钥，`core/update-keys.js`）            | **拿到的是不是我签的那份**。运行侧先比 SHA-256，再验 `sig`；公钥是公开常量，谁都能验、只有私钥能签           | 换密钥对 = 存量新壳对上任意新清单验签失败（连续三次熔断），只能重发壳 |
| `PCC_UPDATE_KEY`（HMAC 兼容钥，`.update-hmac-key` 或环境变量） | 只为清单的 `hmac` 字段服务——1.0.0 旧壳还只认它                                                               | **1.0.0 壳清零前既不能停发 `hmac`、也不能换这把钥**；清零后即可退役   |

地址不是秘密（本来就在每个人手上），所以 `UPDATE_BASES` 写进仓库是设计使然；公钥同理。**私钥一旦入库，任何人 fork 就能自己签包**，所以它只在发布端（`.update-sign-key.pem`，已 gitignore），且发布前会用「私钥导出公钥 == 内置公钥」自检把错钥拦下。

#### HMAC 兼容钥：本地文件（推荐，与签名私钥同构）

仓库根 `.update-hmac-key`（已 gitignore）放这把钥。发布脚本的读取顺序：`--update-key=` > `--update-key-file=` / `PCC_UPDATE_KEY_FILE` 指向的文件 > 默认 `.update-hmac-key` > 环境变量 `PCC_UPDATE_KEY`（文件不存在时自动兜底，CI 可继续只用环境变量）。日常只需建一次文件，之后每次发版都不必再 export；发布日志会打印「来源：…/.update-hmac-key」（密钥本体绝不打印）。

```bash
# Git Bash：printf 不追加换行（尾换行会被 trim 掉，内部换行会直接拒收）
printf '%s' '<密钥>' > .update-hmac-key
```

```powershell
# PowerShell：-NoNewline 同理
Set-Content -NoNewline -Encoding ascii '.update-hmac-key' '<密钥>'
```

```cmd
:: CMD：<nul set /p 不加换行
<nul set /p "=<密钥>" > .update-hmac-key
```

建完确认长度对、又不把密钥打到屏幕上：`wc -c < .update-hmac-key`（bash）或 `(Get-Content .update-hmac-key -Raw).Length`（PowerShell）。三个坑：

- 文件里混进换行或首尾空白：脚本 `trim()` 后若仍含换行会直接报错；中间多一个字符就等于换了一把钥 → 1.0.0 旧壳全部 hmac 验不过并连续三次熔断（新壳只认 `sig`，不受影响）。
- 文件已在 gitignore 名单里（`.update-hmac-key`），别 `git add -f`；也不要把同一把钥再 `setx` 成永久环境变量——文件优先，但两处不一致时排查会很绕。
- 这把钥在 1.0.0 壳清零前不可换、不可丢，和 `.update-sign-key.pem` 一起备份进密码管理器；两者是不同的密钥，别混存成同一个文件。

#### 签名私钥（发布端独有）

首次使用（或换钥时）在仓库根跑：

```bash
node scripts/gen-update-sign-key.mjs          # 生成 .update-sign-key.pem，并把公钥写回 core/update-keys.js
node scripts/gen-update-sign-key.mjs --force  # 已有私钥时强制重生成（= 换钥，必须重发所有人的壳）
```

- 私钥 `.update-sign-key.pem`（PKCS#8，已 gitignore）**只在发布端**：别压缩进壳、别上传 OSS、别贴进任何仓库文件。丢了无从找回——`publish-oss.mjs` 会用「私钥导出公钥 vs 内置公钥」自检把你拦在发布前；泄露则立刻 `--force` 换钥并重发壳。
- 公钥 `UPDATE_PUBKEY_SPKI` 是公开常量，写进仓库不是泄露：它的全部意义就是「谁都能验、只有私钥持有者能签」。
- 生成脚本会打印公钥指纹（16 位十六进制，如 `00db5afc79628a16`）；发布日志与壳产物自检打的是同一个指纹，对得上才算一条链。

#### 兼容迁移纪律（顺序不能反）

清单双写 `hmac` + `sig` 覆盖过渡期，但**必须先发带 `sig` 的清单、再发内置公钥的新壳**：

1. 用新发布脚本发一次清单（旧壳看 `hmac` 照常升级；此时还没有新壳）；
2. 拿到 OSS 后浏览器直开 `latest.json`，确认 `sig`/`sigAlg` 已就位，再出壳/出 APK 分发；
3. 若反序（新壳先落地、清单还没 `sig`），新壳会以 `no-sig` 拒绝所有清单并连续三次熔断——只能等下一次带 `sig` 的清单发布后手动「检查更新」复活；
4. 1.0.0 旧壳全部换新之前，`hmac` 与 `PCC_UPDATE_KEY` 都不得停发/更换；旧壳清零后，`hmac` 字段可以留着不再维护（新壳忽略它）。

发版命令本身：

```bash
# 在仓库根执行；--notes 会进清单供面板展示
npm run pack:extension:remote -- --channel=release --notes="修了自动下田卡格"
```

脚本零第三方依赖，且**不直连 OSS**（AccessKey 不落脚本），只做四件事：跑一次 `esbuild --release --remote-only`（只重建 `dist/remote.js`，不跑壳打包、不组装壳目录）→ 对 `remote.js` 算 SHA-256、用私钥签 `sig`（并顺带算 `hmac` 兼容字段）→ 落 `extension/out/release/oss/pocketcc-remote-<ver>.js` 与 `extension/out/release/oss/latest.json` → 自检「地址同值 / 私钥公钥是一对」后打印上传清单与顺序，再跑 `npm run publish:extension:remote -- --channel=release` 把这两个文件传上去（见「上传到 OSS」）。

发壳走另一条构建路径：`pack:extension:shell` 由 `package-release.mjs` 同批构建壳目录与包内基线，另校验 `background.js` 内联基址与公钥、分发包 manifest，不碰 `latest.json`。

一次构建同时出「要上传的正文」与「分发包内基线」，两者逐字节一致、版本口径不分家。`extension/out/release/oss/` 里的旧版本正文不删：清单的 `versions[]` 留最近 5 条作回滚索引。

其余旋钮：`--channel=` 是主旋钮（一次定下基址、待上传目录与分发目录，见上节与「发布通道」）；`--min=<ver>` / `--shell-min=<ver>` 是人工吊销位（低于它的版本不再供下载，客户端横幅改口为「此版本已停止支持，请重新加载扩展」且不给刷新按钮），缺省从上一份清单继承、**脚本绝不自动上抬**；`--oss-base=` 临时覆写（试跑 `--oss-base=` 会把该域名追加进 `extension/manifest.json`，不想入库就记得删；同 origin 不重复追加）；`--sign-key=<path>` 临时点名签名私钥（缺省 `PCC_SIGN_KEY_FILE` → `.update-sign-key.pem`；只影响本次签名，不进任何产物）；`--oss-dir=` / `--pkg-dir=` 单独点名目录（只在绕开通道缺省时用）；`--dry-run` 只算摘要与自检、待上传件不落盘（发壳时**分发包只构建到 `.reviewtmp/dryrun-pkg-<通道>/`、绝不碰真实壳目录**（壳里只嵌入基址与公开公钥，任何私钥都不会进产物，试跑一把错钥也作废不了任何存量壳））。但**仍会跑一次 release 构建**，`extension/dist` 会变成发布形态，跑完记得 `npm run build` 回 dev。

### 发壳：`npm run pack:extension:shell -- --channel=release`（快照：`--channel=snapshot`）

Chrome 的已解压扩展**不能自更新**（不走 CRX/update_url，见「出壳」），所以壳只能提醒、不能代装：客户端拉 `shell.json`，比对发布身份与本机壳身份，有新版就在面板出横幅和下载按钮；用户下载 zip → 解压覆盖原目录 → 扩展页点重新加载。发壳就是 `pack:extension:shell`（只产出壳目录、壳 zip 与 `shell.json`；不碰远程体正文与 `latest.json`，壳号与远程体号各走各的线，不要求同批发远程体）：

```bash
npm run pack:extension:shell -- --channel=release --notes="壳：修任务栏图标对齐"
# 壳说明想与远程体说明分开写时：--shell-notes="..."（缺省复用 --notes）
```

产出两件待上传件（外加壳目录 `extension/out/<通道>/pocketcc-extension/`）：

1. `extension/out/release/oss/pocketcc-extension-<ver>.zip`（快照通道带摘要：`pocketcc-extension-<ver>-<id8>.zip`）——把本次构建的分发目录整包压缩，zip 内顶层就是 `pocketcc-extension/`（与手动安装步骤一致）；压缩走系统后端（Windows 用 PowerShell `Compress-Archive`，其他平台用 `zip`），失败即中止，可人工压缩后重跑。
2. `extension/out/release/oss/shell.json`——六键清单：`latest` / `id` / `file` / `sha256`（zip 文件的）/ `size` / `notes` + `publishedAt`。`id` 是壳安装包的**内容身份**（与包内 `dist/shell-id.json` 同一个值），`sha256` 是 zip 文件本身的摘要（手工核对下载件用）。无 `versions` 历史：旧的 zip 留在 OSS 供回滚，清单只指「当前最新」一份。`file` 只认相对路径，客户端用壳内基址拼地址（与 `latest.json` 同一套 `assertUrl` 纪律）。

**壳的发布身份与远程体同一套策略**：正式通道身份 = 版本号（发壳必须抬 `Z++`，同号重发谁都不会收到提醒，脚本当场告警）；快照通道身份 = `版本号@壳内容摘要前 8 位`，版本号可以钉住不动、**同号换包也算新发布**（zip 名带 `-<id8>`，不会覆盖 immutable 的旧对象）。壳身份来自包内 `dist/shell-id.json`：打包脚本对分发目录全部文件（除该文件自身）按路径序算 sha256 写进去，运行中的壳用 `chrome.runtime.getURL` 读它，与 `shell.json.id` 比对。所以快照通道日常重发壳不必抬号；但**第一个携带 `shell-id.json` 的壳仍需一次抬号送达**——更旧的壳没有这个文件，判据退化为只比版本号，摘要能力从装上它之后的下一次发壳开始生效。

日常只发远程体用 `pack:extension:remote` / `publish:extension:remote`，zip 与 `shell.json` 一个字不碰。

`shell.json` 与 `latest.json` 的分工：`latest.json` 的 `shellMin` 是**硬闸**（壳低于它直接断远程体，刷新无用）；`shell.json` 的 `latest` 是**软提醒**（提示可以去下载新壳，不拦当前使用）。另外提醒能力只能在「已经装了带此逻辑的壳」之后生效——旧壳压根不拉 `shell.json`，所以第一次真正弹出提醒，是在下一个壳版本发布之后（本版 `latest` 与本机壳号相等时不提示，属预期）。唯一的例外是 1.0.0 壳：它这一跳由正文内置提醒补上（见下段）。

**过渡：1.0.0 壳的提醒只能烧在正文里**。1.0.0 壳的 SW 不拉 `shell.json`、清单新字段也进不了它的快照，所以给这批用户的提醒以常量随远程体下发：`core/shell-remind.js` 只存目标版本与安装包相对路径（按本通道基址拼地址），判据 `shellRemindView` 是纯版本号比较（低于目标才提示，只提醒不阻断，`shellMin` 保持为空）。面板出同款横幅 +「下载」（这批提醒刻意不设「稍后」：升级前横幅常驻，但仍不阻断正文加载），系统 tab 的「可升 vX」读数与下载按钮常驻。内置提醒**只对浏览器扩展宿主生效**（`core/host.js`：安卓 App 由 MainActivity 注入 `__pccNative`，有它即安卓）：安卓的壳随 APK 冻结、更新走 APK，弹「解压替换扩展目录」是错误指引。同时系统 tab 多一行「运行环境」，安卓侧的壳号标注「（安卓）」——两条壳线同号不同物，报障时一眼分清。1.0.1 起壳自带 `shell.json` 检测，内置提醒对达标版本恒为 `null`；1.0.0 壳清零后删掉该常量与面板分支，长期只留 `shell.json` 一条提醒源。重发壳必须抬号并同步改常量里的文件名，再重发一版正文。

客户端侧：`background.js` 的 `runShellCheck()` 每 12h 最多拉一次（面板「检查更新」强制拉），失败完全静默——不写 `lastErr`、不计熔断、不改远程体状态，`shell.json` 缺失/损坏绝不能连累远程体升级；快照多五个字段 `shellLatest / shellLatestId / shellFile / shellNotes / shellCheckedAt`（本机身份 `shellId` 随快照输出）。「稍后」按发布身份记在 `shellDismissedId`（快照通道下同号换包会再次提醒），与远程体的 `dismissedId` 互不静默。

### 快照通道：先自己吃这一天构建

两档发布**不能共用一份 `latest.json`**——基址烧在壳里、客户端只认自己那一份清单，共用就等于把没验过的包推给所有人。一个 `--channel=snapshot` 旋钮一次定下三件事：基址（`/extension/snapshot/`）、待上传目录（`extension/out/snapshot/oss/`）、分发目录（`extension/out/snapshot/pocketcc-extension/`）。命令见上文「三档构建速查」，与正式发版只差一个 `snapshot`。

两条通道各读各的 `prev` 与 `versions[]` 回滚史，互不串味。上传照旧按下一节的两步顺序，只是本地目录换成 `extension/out/snapshot/`、OSS 上的目标前缀换成 `/extension/snapshot/`。

**同号双通道是故意支持的**：`1.3.0` 发过快照，转正就以 `--channel=release` 再发一次同一个 `1.3.0`，不必升号——两条通道各读各的 `prev`、各记各的版本史，一次发布不会拿另一档的正文来比摘要（`publish-oss.mjs` 的「同号摘要不同」告警也就只在 release 生效）。至于**同一条通道内能不能同号重发**，两档分道：release 仍是一号一正文（`cmpVer` 相等即 `stay`，已拿到的人不会重下），要重发就 `Z++`；snapshot 比的是发布身份（`版本号@摘要前 8 位`），同号只要正文不同就会推下去，不必为了「让人重下一份」而抬号（哪一段抬、为什么不能拿后缀当通道、为什么摘要不并进版本号，见上文「版本号规则」与「快照通道的发布身份」）。

> 早期本节写过「快照版本号只能走第四段（`1.1.0.1`）」，那是通道还没成为独立维度时的绕行办法，**现已作废**，别再照做（理由见 [ADR-0003](docs/adr/0003-release-channels.md)）。快照壳也是一次性人工动作：装 `extension/out/snapshot/pocketcc-extension/` 那一层，它与正式壳是**两个不同 ID**，能共存于浏览器，但记得只启用一个。快照稳定了转正：跑 `npm run pack:extension:remote -- --channel=release` 再 `npm run publish:extension:remote -- --channel=release`，朋友侧照旧无需任何动作。

dev 通道刻意没发布命令：`pack:extension:remote -- --channel=dev` / `pack:extension:shell -- --channel=dev` 会被入口直接拒绝——它没有基址也没有可签的正文，发布它没有意义。

### 上传到 OSS（顺序不能反）

打包产出后按 `publish:*` 上传（`scripts/oss-upload.mjs`，零第三方依赖直连 OSS REST API，不引 SDK、不 List、不 Delete）：

```bash
npm run publish:extension:remote -- --channel=release   # 远程体 js + latest.json
npm run publish:extension:shell  -- --channel=release   # 壳 zip + shell.json
npm run publish:mobile:android   -- --channel=release   # apk.bin + apk.json
npm run publish:dashcam          -- --channel=snapshot [--targets=all]  # dashcam 归档 + latest.json
```

**OSS AK 凭据（只在本地，绝不进 GitHub）**：与签名密钥同放仓库根 `.oss-credentials.json`（已 gitignore；`--ak-file=<path>` / `PCC_OSS_AK_FILE` 可覆写，兜底 `~/.pocketcc/oss.json`）。格式：

```json
{ "accessKeyId": "LTAI…", "accessKeySecret": "…" }
```

脚本只使用「创建目录（随 key 前缀自动完成）/ 上传 / 访问」三类权限，绝不调用 ListObjects / DeleteObject；升级基址若改用自有域名 CNAME，在凭据文件里补 `"bucket"` / `"endpoint"` 覆写。`npm run ci:fast` / `npm run ci` 内置 `scripts/ci/secret-scan.mjs` 密钥闸门，误把凭据或私钥 `git add` 会当场拦下。

脚本按清单顺序上传并逐项校验：数据文件（`Cache-Control: public, max-age=31536000, immutable` + `x-oss-forbid-overwrite: true` + `Content-MD5`）在前，清单（`Cache-Control: no-cache`）最后；每个对象上传后签名 GET 回读比对 sha256 才继续下一个；`--dry-run` 只做本地校验并打印上传计划（不联网、不需要 AK），非交互终端需 `--yes`。`409` 表示同名对象已存在且内容不同——release 同号重发先 `Z++`，snapshot 重新打包（文件名会带新摘要）。

手工上传（或排查时）对应的纪律不变：

1. 传 `extension/out/release/oss/pocketcc-remote-<ver>.js`，HTTP 头填 `Cache-Control: public, max-age=31536000, immutable`（文件名自带版本——快照通道还自带摘要段——可永久缓存）。
2. 浏览器直接打开该 URL，**能看到一大段 JS 文本才继续**。这一步没过就传清单，客户端会指向一个还不存在的文件，连续失败三次即熔断。
3. 传 `extension/out/release/oss/latest.json`，HTTP 头填 `Cache-Control: no-cache` —— 不设，新版会被缓存挡住，最长要等一轮 alarms（4h）才看得见。以后每次发版：正文是**新增**，清单是**覆盖**。
4. 传完别在控制台编辑这两个文件：字节一改摘要/签名就对不上。`Content-Type` 不用管（客户端只按文本读）；清单里的 `size` 仅展示，真校验认 `sha256` + `sig`（1.0.0 旧壳认 `hmac`，故两个字段都得在）。

发壳那批多两项，顺序同样「数据文件在前、清单最后」：先传 `pocketcc-extension-<ver>.zip`（同样 `immutable`，文件名带版本号），再传 `shell.json`（`no-cache`）。漏传 `shell.json` 只是没人收到壳提醒（静默降级），不会影响远程体升级。

发快照时步骤一字不改（`publish:* -- --channel=snapshot`），只把本地待上传目录 `extension/out/release/oss/` 换成 `extension/out/snapshot/oss/`、OSS 上的目标前缀换成 `/extension/snapshot/`（正文文件名多了一段摘要，不影响步骤）。**两个通道的文件绝不互抄**：清单里的 `hmac`/`sig` 虽同钥可算，但 `versions[]` 回滚史各自一份。

快照通道同号重发时记得：旧正文对象**别删也别盖**（immutable 缓存里已经存着它，删了会让旧机器回滚不了），只需覆盖清单。

清单请求带 `?_t=<时间戳>` 查询串：若前面套了 CDN，要么开「保留查询参数」，要么对 `latest.json` 显式不缓存。

### 装机与端到端自测

装壳是一次性人工动作：`chrome://extensions`（或 `edge://extensions`）→ 开发者模式 → 「加载解压缩的扩展」选 `extension/out/release/pocketcc-extension/` 这一层（快照通道则是 `extension/out/snapshot/pocketcc-extension/`；两个都能装，但**只启用一个**，见「发布通道」）。

**第一次装完什么都不会发生，这是对的**：包内基线的版本 = `manifest.version`，清单的 `latest` 也是同号、正文又同源于一次构建（快照通道连摘要也一致 ⇒ 同一个发布身份），`pickBundle` 走到「身份未变」→ `stay / uptodate`，既不下载也不出横幅。此时通道状态应为 `uptodate`，面板不给任何升级提示；出现 `unconfigured`（基址或验签公钥没吃到）、`failed`（校验未通过）或 `fused`（已熔断）才是问题。

要验整条下载链路：正式通道发一个真新版本，只把根 `package.json` 的 `version` 按上节规则抬一级（小修小补就 `1.0.0` → `1.0.1`，**代码一行不用改**——版本号会内联进远程体的 `__PCC_VERSION__`，正文天然与上一版字节不同，不撞同号禁忌），`npm run pack:extension:remote -- --channel=release` → `npm run publish:extension:remote -- --channel=release` → 游戏页**刷新一次**收到横幅「新版 v1.0.1 已下载完成，刷新页面即生效」→ **再刷新一次**才生效，面板转为「已下载的新版 · v1.0.1」。这两次刷新的分工就是整套设计：第一次只走「取清单 → 下正文 → 验签 → 落缓存」，第二次才由壳从缓存 handOff。

快照通道要验同一条链路不必抬号：代码改一处（或干脆不改，只等构建时间戳类字节变）再 `npm run pack:extension:remote -- --channel=snapshot`（再 `publish:extension:remote -- --channel=snapshot`），新正文摘要就与基线不同，客户端会把它当另一份发布拉下来——面板上两份正文会显示为 `v1.0.0@03b39054`（正在运行）与 `v1.0.0@aa11bb22`（本地已就绪）。

### OSS 一次性配置

1. 本仓库当前用的是裸 bucket 域名：`https://pocketcc.oss-cn-beijing.aliyuncs.com/extension/release/`（即 `UPDATE_BASES.release` 现值，快照另有其行）。更稳的做法是**自有域名 CNAME 到 bucket**（如 `pcc-update.<你的域>` → `bucket.oss-<region>.aliyuncs.com`）：地址烧在壳里且刻意不做成可配置项，将来换 bucket / 换 region / 套 CDN 只改 DNS 与这一行，不必重发所有人手上的壳——**壳还没发出去之前改是零成本**，一旦发出去就得按「换基址 = 换壳」计代价。
2. bucket 公共读；对象同放一个目录（**OSS 上的**前缀现为 `extension/release/`，跟本地 `extension/out/release/` 只是名字撞了、两者无关），布局扁平：`extension/release/latest.json`、`extension/release/pocketcc-remote-1.0.1.js`。
3. 两条粒度要知道：`host_permissions` 追加的是**整个 bucket 域名**（`https://<bucket>.oss-<region>.aliyuncs.com/*`）而不是那一条子路径，所以这个 bucket 里别放任何不想被读到的东西；公共读 ACL 同时允许匿名 GetObject **与匿名列举**，等于插件正文对全网可下载（本就是公开分发），别指望靠藏路径当访问控制。
4. CORS 允许 GET，两条来源：`chrome-extension://<固定ID>`（ID 由 manifest 顶层 `key` 固定）与 `https://warh5.rivergame.net`。配了 `host_permissions` 时 SW 的 GET 本就不受页面 CORS 约束，所以这一步不是硬前置，配上是为了免得日后改注入面时踩坑。
5. `latest.json` 设 `Cache-Control: no-cache`；正文文件名自带版本（快照通道另带摘要段），可长缓存 `public, max-age=31536000, immutable`。
6. 开 bucket 版本控制，误覆盖可回退。

清单里的 `file` 只允许是相对路径：客户端 `assertUrl` 禁掉协议头、协议相对、`..` 与查询串后才拼到壳内基址上。于是基址永远来自壳——一次 OSS 写权限失守也只能换正文，换不了源头。面板上**不提供「更新地址」配置项**；`ingest`/`log` 两个本地调试端点也只允许配置端口（主机固定 `127.0.0.1`，见 `core/dashcam-endpoint.js`），不再接受任意 URL。

### 检测与提示

触发四源：SW 唤醒即检（受 60s 最小间隔约束，MV3 下 worker 会被频繁回收）、`chrome.alarms` 每 4h、面板「检查更新」手动、壳执行远程体后一次例行补检（非强制，首装靠它把基线换成新版）。单次流程全程只写缓存、绝不碰正在运行的代码：拉 `latest.json`（1.5s 超时）→ 判发布身份新旧（正式看版本号，快照看 `版本号@摘要`）→ 下正文（6s 超时）→ `crypto.subtle` 过 SHA-256 + ECDSA 验签 → 写全局键 `pccupd<通道后缀>:bundle`（正式无后缀；**刻意绕开 `core/storage.js` 的 UID 前缀**：升级缓存是全局的，按 UID 存会换号即丢且重复占空间）→ 广播状态。

四层提示，打扰度递增、条件互斥：

| 层           | 出现条件             | 内容与动作                                                                                                                                                                                                                               |
| ------------ | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 浮动图标角标 | 有已下载待生效的新版 | 右上角小圆点，`title`「新版本已就绪」；点「稍后」不熄它（常驻低打扰提醒）                                                                                                                                                                |
| 面板横幅     | 同上                 | 「新版 v1.4.0 已下载完成，刷新页面即生效」（快照通道写成发布身份 `v1.0.0@aa11bb22`）+「立即刷新 / 稍后」                                                                                                                                 |
| 欢迎页脚     | 同上                 | `pocketcc v1.3.0 · 新版 v1.4.0 已就绪，刷新页面即生效`，纯告知不拦人；快照通道另在号后挂摘要与通道名                                                                                                                                     |
| 「系统」tab  | 常驻只读             | 壳版本（挂特征码，有更新时给出可升身份）、远程体版本与来源（已下载的新版 / 包内基线）、本地已就绪、待生效、最近检查时刻、「检查更新」、自动升级开关、「清除已下载包」；快照通道壳与远程体身份都挂摘要前 8 位，完整 sha256 见值行悬停提示 |

异常分路：网络失败/超时静默 + 系统 tab 记「最近检查失败」，下轮 alarms 自愈（连续 3 次即熔断停用远程通道）；验签失败必须可见——「更新包校验未通过，仍在使用 v<当前>」是**被篡改的唯一信号**；远程体执行抛错 → 壳当场降级跑包内基线并把那一版隔离（防「刷新即崩」循环）；被吊销 → 横幅不给「立即刷新」（刷新无用，必须换壳）。日志分级照项目约定：网络类 `info`、验签失败/熔断/执行降级 `warn`、逐轮细节 `debug`。

两条贯穿全案的语义纪律：**启动路径绝不阻塞网络**（壳只 exec 本地已就绪的最优版本，新版只落缓存 → 下次刷新生效；OSS 挂掉照旧跑基线）；**「已下载」不等于「已生效」**（运行期永不热替换，免得打断在途行军与 reactor 状态），所以提示口径统一为「刷新页面即生效」，且**默认不自动 reload**——朋友可能正在打 BOSS 或跨服夺宝。

## 使用

- 游戏页右下角浮动图标（可拖拽，位置记忆），点开呼出固定尺寸面板（设计宽 570，默认居中显示，可按住标题栏拖动且自动钳制在视口内，切 TAB 后位置/尺寸不变；窄视口随视口收缩）：三端共用 6 个类别（**玩家设置 / 联盟设置 / 活动设置 / CQ26印石 / 战斗设置 / 系统设置**，与 `core/menu.js` 的 `CATEGORIES` 1:1，也与 `feats/` 目录层级对齐）；结构为标题栏（标题 + 钻石胶囊 + 主题/收起）+ 类别 TAB（lg 左栏竖排，窄档顶部横滑）+ 当前类别 pane（组卡子项全档单列网格：标签 + 内联状态 + 勾选）：
  - **玩家设置** — 「基础设置」组（每日补给 / 广告领钻石 / 自动收取金币 / 军火库生产 / 秘密武器空投 / 一键领取 / 每日特惠 / 生日祝福，只出勾选，组内子项把当日次数内联到开关行）；机械制药、玩家点赞、战争之源、卡车争夺、自动下田、自动打野、惧星集结、雷达任务、次元矿洞、异能兽培育、城市技能各自为独立卡片（可展开详细参数）。
  - **联盟设置** — 「基础设置」组（联盟帮助 / 联盟礼物 / 联盟科技 / 联盟守卫 / 联盟保卫战，只出勾选）；联盟集结、联盟机甲、遗迹奖励为独立卡片。
  - **活动设置** — 「基础设置」组（海上夺宝 / 重装母舰 / 领域寻宝 / 假面舞会，只出勾选）；泰坦祝福、花车空投、活动邮件提醒、占领发射井、异能秘境、夺宝奇兵为独立卡片。
  - **CQ26印石** — 「基础设置」组（战区宝藏 / 遗失之箱 / 能量补充车队 / 急速解冻，只出勾选）；雪原列车、霜之密所抢购、荒芜冰原矿区、猛犸突袭、冰原巨熊、保卫能量、巨兽盛宴为独立功能项。**整个类别受活动闸门 `cq26Open` 管**：赛季未开启（含符号投影不可得）时该类别及其二级项置灰不可点，不误导玩家「开了却没跑」。
  - **战斗设置** — 快捷战斗（触屏快捷条显隐三态 + 按钮布局拖拽 + 城皮切换字段）、奉旨出征、自动防御、快速修理。
  - **系统设置** — 运行日志、聊天窗口、全局地图、镜头跳转、自动重连、定时刷新、后台保活、快捷键一览。四张浮层功能卡（聊天窗口/全局地图/镜头跳转/运行日志）标题行带「唤出」按钮与对应快捷键说明（`Ctrl+K`/`Ctrl+M`/`Ctrl+G`/`Ctrl+L`）：点一下直接开对应浮层并收起面板（手机无快捷键时的入口）；聊天窗口/全局地图/镜头跳转未启用时按钮置灰不可点、对应快捷键不响应且不消费事件，取消勾选会关闭已打开的对应浮层；行为日志浮窗（`Ctrl+L`/唤出）独立于系统日志开关与 dashcam 能力，三端恒可用。系统 pane 顺序为：聊天窗口 → 全局地图 → 镜头跳转 → 运行日志卡（默认折叠，卡头启用 checkbox 为系统日志实时上报开关：内含「系统日志」区〔等级四档默认 `debug`、实时上报与端口；实时上报行与端口不随勾选置灰/禁用，iOS 无 dashcam 保持禁用降级〕与「行为日志」区〔说明文案与「清空行为日志」按钮，点击切行内确认后清内存/once/已落盘分块；iOS 仍可用〕）→ 自动重连 → 定时刷新 → 后台保活 → 快捷键一览 → 软件更新卡 → 设置备份卡。软件更新与设置备份**不再弹独立对话框**：更新卡展示版本状态并可检查更新/清除已下载包/立即刷新，刷新与清除在卡内切行内确认；备份卡提供导出/导入入口，导入选文件后在卡内核对文件名、覆盖范围与跨账号提醒，取消/确认均在卡内完成；旧三格系统动作栏（更新/备份/退出）与退出确认弹窗 `#pc-sysdlg` 已移除。系统日志只走浏览器 Console 与 dashcam，不提供面板内诊断视图；行为日志由独立浮窗展示（300 行上限、连续同文案折叠、拖拽缩放几何记忆），与系统日志互不影响。
- 组开关是主闸门：关掉整组即停用全部子项，重新打开恢复各子项之前的勾选（意图存 `intentEnabled`，不丢失）；子项仍可单独勾选。改动即存即生效。新功能默认关闭（不未经同意发游戏包），只有会话层的自动重连与后台保活默认开启。
- 只出 checkbox 的功能（各组日常项）不展示详细参数，也就不把这些参数写入 local，一律用 descriptor 默认值（只持久化启用/意图两个开关态）；展示字段的功能（快捷战斗、联盟集结、次元矿洞、自动重连等）才全量持久化。
- 面板「战斗设置」中的「战斗模式」为全局开关（或热键 `F8` 直接切换日常/战斗）：开启后派行军类功能挂起、图标转红热态；关闭即恢复并补扫一轮。
- 快捷键一览见面板「系统设置」（读 `core/hotkeys.js` 注册表实时渲染），或直接记：`Tab` 飞回基地 / `H` 基地↔大世界 / `B` 背包 / `Esc` 关弹窗回退 / `1-8`+`G` 战斗面板选预设并出征 / `Shift+1-8` 快捷三连攻击 / `F8` 战斗模式 / `Ctrl+K` 聊天浮层 / `Ctrl+M` 全局地图浮层 / `Ctrl+G` 镜头跳转浮层 / `Ctrl+L` 行为日志浮窗（前四项浮层中的聊天/地图/跳转仅对已启用功能响应，行为日志浮窗三端恒可用，不随系统日志开关变化）。
- 配置存于扩展自己的 `chrome.storage.local`，**每个 UID 下固定两个配置键**：`pocketcc.config`（用户配置 blob：功能开关/参数/组闸门/图标位置/日志开关）与 `pocketcc.data`（运行期数据 blob：联盟集结当日计数、矿洞预算账本等，写入频繁）。两者互不干扰，「设置备份」只读前者、也只写前者。行为日志的元数据与分块同样走 UID 命名空间下的 `storage.slot`（`pocketcc.behaviorLog.meta` / `pocketcc.behaviorLog.c.<seq>`），不进配置备份。键统一 `pocketcc.` 前缀；**游戏自身的 LocalStorage 键（登录态等）原样不动**。

### 活动邮件提醒

1. 使用 QQ 邮件通知时，在部署 PocketCC 的电脑上，用 Node.js 18 或更高版本在 Chrome 加载的扩展目录运行 `node mail-gateway/register-native-host.mjs`。注册命令将网关运行文件安装到当前用户的应用数据目录。更新网关后重新运行注册命令。也可以在扩展目录用 `node mail-gateway/server.mjs` 从终端启动网关。
2. 在各账号的游戏标签页展开「活动设置 → 活动邮件提醒」，填写发件 QQ 邮箱和 SMTP 授权码，再逐行添加并勾选该账号的收件邮箱。邮箱配置按游戏角色 UID 保存在当前浏览器的扩展存储中。不同账号可以使用同一个发件邮箱，各自发送给本账号勾选的收件人。
3. 首次使用邮件通知时，点击「授权并启动」并允许 Chrome 与本机启动器通信。完成网关注册和授权后，PocketCC 会自动启动网关。网关监听 `127.0.0.1:17879`，随 Chrome 扩展的连接运行。
4. 勾选 QQ 邮箱配置中的「随活动推送自动发送 QQ 邮件」。收到花车分享卡或泰坦新箱推送时会发邮件，泰坦按箱发。启用系统内的「日志上送」后，投递失败会记录简短的故障状态。

公众号通知由 Chrome 扩展直接调用微信接口。在同一设置页的「公众号通知」卡填写 AppID、AppSecret、花车空投及泰坦藏宝图模板 ID，添加并勾选接收人的 OpenID。两个模板均使用 `msg` 字段。保存后可分别测试两个模板，测试会向已勾选的 OpenID 发送「测试消息」。勾选并保存「随活动推送自动发送」即可开启公众号活动提醒。公众号活动通知从收到游戏推送起有 30 秒发送时限，投递失败时最多在时限内重试一次。

按角色投递需要 1.0.2 或更新的扩展壳。请覆盖完整的新版扩展目录，重新加载扩展，再刷新游戏标签页。从旧版升级时，每个账号都要单独保存一份收件名单。设置页可以沿用旧版的发件邮箱及授权码，清空当前角色配置后该角色会使用空白表单。

公众号通知及其配置备份需要 1.0.3 或更新的扩展壳。通过 OSS 发布时，壳和远程体同批发布。远程体打包会将 `shellMin` 设为至少 1.0.3。同通道的 Android App 也读取这份远程体清单，其壳版本同样受这个门槛限制。

### 设置备份（导出 / 导入）

系统设置 pane 的「设置备份」卡（手机旧版同名卡片，位于「系统操作」分区之前；卡内提供导出 / 导入入口与状态行）：不再弹出独立对话框；导入选文件后在卡内切到行内确认视图，展示文件名、备份时间、项数、同名覆盖提示与跨账号提醒，取消/确认均在卡内完成且取消不落盘。两个动作都在**远程体侧**完成，不动壳文件：桌面导出用页面内 `<a download>`（`chrome.downloads` 要在壳侧加权限与消息通道），Android 走原生桥 `saveTextFile`，也不用系统保存框（那会让玩家改名，而文件名可预期正是这个功能要给的保证）。

- **只导设置，不导数据**：正文就是配置 blob `pocketcc.config` 的全部内容——功能开关与详细参数、菜单组闸门、图标位置、各浮窗几何。运行数据不带：`pocketcc.data` 与 `storage.slot` 下的分片（当日计数、矿洞账本、地图扫描缓存…）是引擎从服务器镜像出来的事实，搬去另一台机器只会以陈旧值参与决策。
- **活动邮件设置**随桌面扩展的设置备份导出，包含当前角色的邮件开关、收件邮箱和勾选状态。在打开的 QQ 邮箱配置页确认后，邮件开关和名单同时生效。发件邮箱和 SMTP 授权码仍由各角色在本机配置。旧备份没有名单字段时保留当前名单。
- **公众号通知配置**随桌面扩展的设置备份导出，包含当前角色的 AppID、两个模板 ID、OpenID 名单及勾选状态和自动发送开关。导入时，在打开的活动提醒配置页核对内容并确认覆盖。AppSecret 保存在本机，当前角色已有同一 AppID 的 AppSecret 时可继续使用，否则导入后在公众号通知卡填写。旧备份没有公众号配置时保留当前配置。
- **文件名** `pocketcc-<UID>-YYYYMMDD-HHMMSS.json`（本地时刻）：大端写使「按名称排序」就是「按时间排序」，UID 进名字是为了多账号备份混在一个文件夹里也分得开。不用 Unix 时间戳（`1795745428000` 得换算才认得哪天）。
- **正文是信封不是裸 map**：`{kind:'pocketcc.settings', schema:1, uid, exportedAt, from:{remote,channel}, settings:{…}}`。导入侧必须能分辨这是设置备份还是凭证导出件，`schema` 给将来的结构变更留切分缝（比当前程序新就整份拒收，宁拒不误解析）。
- **导入是逐键并入，不是整块替换**：文件里有的键覆盖同名键，没提到的键原样保留；跨账号导入允许，但二次确认会点明「备份来自账号 X，当前是 Y」。落盘走 `storage.mergeConfig`（N 项也只回写整块一次），写完立即重读盘并全量重推（`reloadConfigsAndApply`），所以**即时生效、不必刷新页面**。
- 判据（命名、信封、逐键取舍）全在 `core/settings-io.js` 的纯函数里，用例见 `tests/core/settings-io.test.js`；落盘那面（保留键拒收、命名空间未设必报错）见 `tests/core/storage-merge-config.test.js`。

### 控制台调试面

MAIN world 暴露 `window.pocketcc`，逆向时直接戳：

```js
pocketcc.game.get('DataCenter').DATA.UserData.UID; // 取游戏单例
pocketcc.bus.has('net.10912'); // 查某推送有无功能订阅
pocketcc.net.sendPBV2(8623, { activityId: 0, type: 2 }); // 手动发包看 Ret
pocketcc.reactor.list(); // 列出全部功能与运行态
pocketcc.reactor.isRunning('floatCar'); // 看某功能是否起
pocketcc.worldState.dump(); // 当前世界态快照（kind/place/phase/gen/watching）+ 一条 info 日志
pocketcc.worldState.refresh(); // 强制重采一轮（改完游戏侧状态后立刻验门控）
pocketcc.gameApi.march.flags(); // 战场判定器是否解析成功；march.resolve(13) 看基础行军类型在当前战场漂成哪个值
pocketcc.gameApi.probeStatus(); // 符号探测三态：ok / warned（解析失败且已警报）/ deferred（bundle 未加载而推迟）
pocketcc.gameApi.reprobe('TableManager.TABLE'); // 就地重探一个符号，不必刷页
pocketcc.chat.status(); // 聊天连接与房间；pocketcc.chat.on('push', fn) 收频道消息
pocketcc.storage.getAllConfig(); // 读当前 UID 的配置 blob 浅拷贝（设置备份的正文）
pocketcc.storage.get('pocketcc.feat.allianceRally'); // 读某一个功能的配置项
```

> 全局挂载面就是这些：`bus` / `game` / `gameApi` / `storage` / `reactor` / `defense` / `worldState` / `worldSignals`（`remote.entry.js` 并入）+ `net` / `chat` / `event` / `netCollect` / `logCollect`（各底座自挂）。feat 一律**不挂全局**（旧 `window.pocketcc.<feat>` 已废），`core/battle.js`、`core/march.js`、`core/map.js` 等也只走 ESM import——控制台上没有 `pocketcc.battle`。dev 构建另有 `exposeDebug()` 代挂的调试句柄（如 `pocketcc.secretRealmDrive`），release 构建被 `__DEVTOOLS__` 死代码消除。

## 开发约定

- 日志统一 `[POCKETCC://模块] 英文消息`；info=生命周期、debug=逐条调度、warn=异常/被拒。
- 加功能 = 建目录 `feats/<类别>/<name>/`，在 `index.js` 调 `reactor.register(spec)`（含面板 descriptor）、契约号收在 `constants.js`，**再在 `core/menu.js` 菜单树挂节点、`remote.entry.js` 加 import**（两处登记缺一则功能不出现/不加载）；UI 渲染与配置存取零改动。spec 靠 `kinds`/`places` 声明在哪个世界跑、靠 `offInCombat` 声明是否让位于战斗模式，配置结构要演化就加 `version` + `migrate(cfg, fromVersion)`。
- 判据不靠假设：新 feat 落地后用真人录制对拍核验写动作——`scripts/verify-manifests/<id>.mjs` + `npm run verify:<feat>`（见 [replay-conformance 技能](../skills/replay-conformance/SKILL.md)），协议号须与 `scripts/protocol/` 注册表同源，闸门由 `npm test` 断言。
- **壳文件禁改清单**：`shell.js` / `bridge.js` / `background.js` / `anti-throttle.js` / `popup.js` 属本地壳，改了就得让所有人重新加载扩展——新增玩法/面板能力一律只挂远程体侧（`remote.entry.js` 及其依赖），架构红线由 `.dependency-cruiser.cjs` 的禁边守住（壳不得 import `feats/**` 与 `core/ui/**`）。
- feat 只读游戏态、只发包，绝不调用游戏 Update/Delete 改写本地数据；生命周期完全让渡给 reactor（不手写 `off()`，一律 `ctx.on.*` 托管退订）。
- 判据/hook 点以游戏源码镜像与真机探针为准（逆向素材只在本机、不入库），不按假设设计。
- 不建第二个游戏消息总线（`core/net.js` 已是）；trigger API 保持极小，不加投机旋钮。

## 路线图

日常功能基本覆盖完（面板六个 TAB 共 60 个开关位，`feats/` 下 54 个注册点，含整条 CQ26印石赛季线）。剩下的不是待办清单，而是三类受外部条件约束的扩充：

- **等新活动开**：新增玩法的前提是先拿到那段真人录制——一场活动没开就得等（见 [pocketcc README · 参与](../README.md#参与)）。已建模、/但尚未落成 feat 的玩法台账见 [docs/README.md](docs/README.md)。
- **等账号进度**：部分判据要账号推进到能触发那个行为才验得了（秘境、跨服、赛季 BOSS 一类），这是项目节奏偏慢的直接原因。
- **工具侧收尾**：报文录制的落盘保留/清理策略（在 dashcam 侧）、`warroom/` 的战报复盘建模。

## 许可

[GNU GPLv3](../LICENSE) —— 衍生版本必须以同样许可开源。详见 [pocketcc README · 许可](../README.md#许可)。
