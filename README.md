<div align="center">

<img src="assets/logo.png" width="120" alt="POCKETCC logo" />

# POCKETCC（口袋控制中心）

《口袋奇兵》（Top War，`warh5.rivergame.net`）H5 页游的**开源自动化辅助**，以 Chrome/Edge MV3 扩展或 Android 手机端的形式运行在玩家自己的设备上；另附可选的本地报文/日志接收端 **pocketcc-dashcam**。

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
![Platform](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Chrome%20%7C%20Edge%20%7C%20Android-4c8bf5)
![Price](https://img.shields.io/badge/%E4%BB%B7%E6%A0%BC-%E6%B0%B8%E4%B9%85%E5%85%8D%E8%B4%B9-brightgreen)
[![Download](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-%E5%BF%AB%E7%85%A7%E7%89%88-orange)](https://github.com/oldmanpushcart/pocketcc/releases)

</div>

> 三条承诺：**永不上传登录凭证** · **代码永远公开可查** · **永不收费**

| 你想做什么               | 直接看                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------ |
| 想下载最新版             | [Releases](https://github.com/oldmanpushcart/pocketcc/releases)                      |
| 装上就能用               | [快速开始](#快速开始)                                                                |
| 想知道它会不会动我的账号 | [我们的承诺](#我们的承诺) · [凭什么信这三条](#凭什么信这三条)                        |
| 想看有哪些功能           | [功能一览](#功能一览)                                                                |
| 想读代码 / 一起开发      | [工程构成](#工程构成) · [参与](#参与) · [extension/README.md](./extension/README.md) |

---

## 写在前面

口袋控制中心是网页游戏《口袋奇兵》的自动化辅助工具。

这个念头源自 2026 年 8 月那桩臭名昭著的「盗版外挂」投毒事件：一家外挂厂商为打压竞争对手，在自己的软件里埋了「毒」——毒发之时，受害账号会在世界频道反复播报「我使用盗版外挂，我要被封了」，继而受程序驱使做出大量违规操作，直到封禁落地。厂商之间的战争，最终由毫不知情的玩家用账号结清；普通玩家并没有分辨「正版」的能力。

所以这个项目只做一件事：**让《口袋奇兵》的玩家能安心使用一款辅助，不再被外挂厂商绑架。** 为此我花了三个月，用 Qoder 从协议报文开始从零写起。

## 我们的承诺

以下三条是立项前提，不设期限，也不接受任何形式的后续变更：

1. **永不上传玩家的登录凭证**——凭据只存在于玩家自己的设备中；
2. **永远保持代码开源公开**——任何人皆可审计、审查，并自行编译使用；
3. **永不向玩家收取使用费用**——不设会员，不做增值功能，不出售授权。

## 它不是什么

口袋控制中心不是市面上任何一款同类产品的复制品。它是一点一点逆向出来的：逐报文抓取，逐函数阅读，逐个玩法验证。有些判据必须等——等一场活动开启，等自己的账号推进到足以触发那个行为的进度，等上两周乃至一个月是常态。

它的功能面也不按「竞品有什么」来裁剪，而是依照我个人的游玩习惯设计，进度则受限于我当前账号的游戏进度。例如：

- 没有「4 国 / 8 国」相关功能，是因为动手时并无对应活动；
- 没有「补给获得」活动的拉箱子功能，是因为我的账号已不再需要拉箱子；
- 多数活动未做自动领取，是因为我自己用不上。

我不打算复刻一款成熟的商业产品，对既有的外挂市场也毫无兴趣。这个项目想做的，只是一件让自己和朋友都能安心使用的小事。

## 凭什么信这三条

承诺光嘴上说没用。下面把每一条都翻译成普通用户也能核对的事实：

**它碰不到你的账号密码。**

- 登录靠的是游戏自己存在你浏览器里的那份「已登录凭证」，扩展或手机端只是帮你记住它，就像浏览器帮你记住密码一样——**全程不出你的设备**；
- 你的所有设置都保存在你自己设备的本地存储里，项目没有账号系统、没有服务器存放任何玩家的信息；
- 它能访问的网络地址全部白纸黑字写在代码里，只有三处：两个是本机地址（电脑端可选功能用的），一个是从公开网盘下载更新（扩展正文与手机 APK 同一域名）。懂一点的朋友可以在浏览器扩展详情页或源码里亲自核对；
- 万一哪天网盘挂了，扩展与手机端照常运行，不会因此失灵。

**代码是公开的，任何人都能查。**

- 全部源码都在这个仓库里，免费查看；
- 发给你的程序只是做了压缩（让加载更快），**没有加壳、没有加密**——懂技术的朋友可以逐行核对它到底做了什么；
- 每个功能都是一个独立的小模块，看懂一个不需要看懂全部；
- 想要更保险？你可以自己下载源码亲手编译一份（见 [extension/README.md](./extension/README.md)），那样运行的每一行代码都经过你自己的手。

**永远免费，法律上也锁死了。**

- 代码里没有付费、激活码、会员这类东西，将来也永远不会加；
- 项目采用 GPL 开源协议：任何人拿这份代码去改造、分发，**都必须继续开源**——想闭源拿去卖钱，是被法律明确禁止的。

> 需要说明的是：使用任何第三方辅助都可能违反游戏用户协议，封号风险由使用者自行承担。这个项目能够担保的只是工具本身——不下毒、不窃凭证、不静默下发未经你审阅的行为。

## 快速开始

所有最新版本与安装包统一发布在 [Releases](https://github.com/oldmanpushcart/pocketcc/releases)，包括 Android 手机端、Chrome/Edge 扩展与 pocketcc-dashcam 绿色包；请以该页面的下载链接、版本说明与安装包指纹为准。三者互不影响，可以装在同一台设备上。

> 快照版说明：同一版本号可能对应多份更新，安装包指纹形如 `<版本号>@<摘要>`（扩展面板页脚、手机应用「系统 → 软件更新」可见）。正式版通道尚未开启。

### 安卓手机端

1. 前往 [Releases](https://github.com/oldmanpushcart/pocketcc/releases) 下载最新的 Android 安装包（`.apk.bin`），保存后把后缀改成 `.apk`（OSS 不允许直接分发 `.apk`，内容就是安装包）；
2. 安装时按系统提示允许当前来源「安装未知应用」；
3. 打开应用登录游戏，主城就绪后右下角出现浮动图标。

- 长按桌面图标（鸿蒙/卓易通没有 Android 桌面时，长按游戏内浮层图标）可导入/导出登录凭证、清除登录、导出排障记录、检查更新；
- 覆盖安装不会丢设置和登录——前提是**不要卸载**；换机、清缓存或必须卸载重装前，先「导出凭证」；
- 冷启动或回前台时自动检查更新（最多 12 小时一次），Wi-Fi 自动下载、流量先确认，校验通过才拉起系统安装器；
- 装过更早的调试签名包：签名不同，需先卸载（会清数据，卸载前先导出凭证）再装。

### Chrome / Edge 扩展

1. 前往 [Releases](https://github.com/oldmanpushcart/pocketcc/releases) 下载最新的扩展安装包并解压，得到 `pocketcc-extension/` 目录；
2. 地址栏进入 `edge://extensions`（或 `chrome://extensions`），打开「开发人员模式」，点「加载解压缩的扩展」，选择**解压出来的 `pocketcc-extension/` 目录**（误选压缩包外层目录会报清单缺失）；
3. 打开游戏页登录，主城就绪后右下角出现浮动图标。

> Chrome/Edge 会定期弹「请停用开发者扩展」提醒，属正常现象，保留即可。

装好后日常升级无需任何操作（**1.0.1 及以后**）：后台每 4 小时检查一次，新正文经校验（SHA-256 + ECDSA P-256 验签）后只写入缓存，面板提示「刷新页面即生效」——**运行期永不热替换**，不会打断进行中的行军。OSS 不可用时照旧运行包内基线。这套分发的设计缘由（含为何不发 CRX）见 [extension/README.md · 打包与发版](./extension/README.md#打包与发版)。

> 装的是 1.0.0 旧快照版：那个版本没有升级提醒，需手动前往 [Releases](https://github.com/oldmanpushcart/pocketcc/releases) 下载最新扩展包覆盖原目录，再到扩展页点「重新加载」。

想从源码自行编译的读者（面向贡献者与审计者）：请转 [extension/README.md · 构建与安装](./extension/README.md#构建与安装) 与 [mobile/README.md](./mobile/README.md)。

**可选：pocketcc-dashcam（报文录制 + 系统日志上送）**（仅在你需要自行逆向或核对协议时）：

绿色包（Windows / macOS / Linux，解压即用，无需安装 Rust 或 Node.js）请在 [Releases](https://github.com/oldmanpushcart/pocketcc/releases) 下载；也可在 `dashcam/` 源码目录直接运行：

```bash
cd dashcam
npm start        # 启动接收服务（Rust/Tauri 工程的无界面 CLI），监听 http://127.0.0.1:7391
```

绿色包内含桌面托盘程序 `pocketcc-dashcam` 与无界面 CLI `pocketcc-dashcam-cli`；托盘面板、CLI 用法、数据目录与配置见 [dashcam/README.md](./dashcam/README.md)。

### 本地质量闸门（贡献者）

仓库把 lint / 架构 / 单测 / UI 快照 / 构建串成本地 CI，**不依赖 GitHub 或任何远端服务**；提交时另对暂存文件做 prettier + eslint 增量检查。`npm install` 会通过 `prepare` 把 `core.hooksPath` 指到版本化的 `.githooks/`（也可手动 `npm run setup`）：

```bash
npm run verify      # 全量闸门，约 1 分钟，与 pre-push 等价
npm run ci:fast     # 只查暂存文件（prettier + eslint），pre-commit 自动执行
npm run ci:replay   # 历史录制对拍；本机缺录制的 manifest 自动跳过
npm run ci:report   # 查看最近一次报告
```

`git commit` 触发 fast 闸门，`git push` 触发全量闸门，失败即中止。报告与逐步日志写在 `.ci/reports/`（已忽略入库，默认保留最近 10 次）。确有需要可用 `git commit --no-verify` / `git push --no-verify` 绕过，但合并前请补跑 `npm run verify`。Linux 克隆若发现 `.githooks/` 没有可执行位（Windows 提交只记录 644），`npm install` 会自动 chmod；也可以提交一次 `git update-index --chmod=+x .githooks/pre-commit .githooks/pre-push` 把 755 写进仓库。

## 功能一览

面板是游戏页右下角的浮动图标（可拖拽），桌面端点开为固定尺寸窗口式面板（默认居中显示，可按住标题栏拖动且自动钳制在视口内，切功能项后位置/尺寸不变）：Shadow DOM 两栏 —— 左侧可展开两级树（一级类别 → 二级功能项，带各类别「已启用/总数」小计与启用状态灯），右侧为当前功能项的设置布局（组子项为勾选网格，桌面两列/窄屏单列），改动即存档生效；**手机端（安卓 App / 触屏 / 窄视口）保持旧版自动高度 + 顶部横滑 TAB + 分区卡片样式，标题栏同样可按住拖动并钳制在视口内**；标题栏可切**深色 / 浅色 / 跟随系统**三种主题（按设备记忆）。**所有玩法功能默认关闭**——未经你启用，扩展不会替你向游戏发送任何请求；只有会话层的「自动重连」与「后台保活」默认开启。层级定义在 [extension/src/core/menu.js](./extension/src/core/menu.js)，六个类别与实际面板 1:1：

| 类别         | 功能                                                                                                                                                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **玩家设置** | 每日补给 · 至尊月卡 · 广告奖励领取 · 悬赏任务领取 · 自动收取金币 · 秘密武器空投 · 一键领取 · 每日特惠 · 特惠礼包 · 购物车清空 · 军级宝箱 · 免费套装金币 · 生日祝福 · 英雄招募 · 邮件自动已读 · 沙盘演习 · 军火库生产 · 机械制药 · 玩家点赞 · 战争之源 · 卡车争夺 · 自动下田 · 自动打野 · 惧星集结 · 雷达任务 · 次元矿洞 · 异能兽培育 · 城市技能 |
| **联盟设置** | 联盟帮助 · 联盟礼物 · 联盟科技 · 联盟守卫 · 联盟保卫战 · 联盟集结 · 联盟机甲 · 遗迹奖励                                                                                                                                      |
| **活动设置** | 海上夺宝 · 重装母舰 · 领域寻宝 · 假面舞会 · 超值活动领取 · 红包自动领取 · 摇摇机 · 城市庆典宝箱 · 惊喜折扣砍价 · 泰坦祝福 · 花车空投 · 占领发射井 · 异能秘境 · 夺宝奇兵                                                                       |
| **CQ26印石** | 战区宝藏 · 遗失之箱 · 能量补充车队 · 急速解冻 · 雪原列车 · 霜之密所抢购 · 荒芜冰原矿区 · 猛犸突袭 · 冰原巨熊 · 保卫能量 · 巨兽盛宴（活动未开启时整个类别不可点）                                                            |
| **战斗设置** | 快捷战斗（`Shift+1-8` 三连） · 奉旨出征 · 自动防御 · 快速修理 · 战备坞                                                                                                                                                        |
| **系统设置** | 聊天窗口 · 全局地图 · 镜头跳转 · 运行日志 · 自动重连 · 定时刷新 · 后台保活 · 快捷键一览                                                                                                                                      |

Android 手机端运行同一套面板与玩法；额外的原生入口只有长按菜单：凭证导入导出、清除登录、导出排障记录、检查更新。

此外还有一批不经面板、始终在生效的会话层能力：**免扫码自动登录**（含游戏本体并不提供的登出／换号入口）、**断线自动重连**、**战斗模式总开关**（`F8`，一键挂起所有派行军类功能）、**游戏内快捷键**（`Tab` 飞回基地、`H` 基地↔大世界、`B` 背包、`Ctrl+K` 聊天、`Ctrl+M` 全局地图）。

功能的设计口径、门控语义与逐条实现细节见 [extension/README.md](./extension/README.md)。

## 工程构成

仓库并列四个**相互独立**的工程，各有自己的工程清单（`dashcam/` 另有 Rust `Cargo.toml` workspace），互不参与对方的构建：

| 工程                         | 类型                          | 说明                                                                                                                         | 文档                                         |
| ---------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| [`extension/`](./extension/) | Chrome MV3 扩展               | 发给玩家的那一份：注入游戏页 MAIN world 的自动化辅助主体——会话恢复、日常/活动/战斗自动化、地图与聊天浮层、报文录制           | [extension/README.md](./extension/README.md) |
| [`dashcam/`](./dashcam/)     | Rust/Tauri 2 托盘 + CLI       | 本地接收端：把扩展上送的 NDJSON 报文与引擎日志按会话/日期落盘，支持配置文件、桌面托盘、绿色包与 OSS 自更新；附 Node.js 离线分析/维护脚本，供逆向回放 | [dashcam/README.md](./dashcam/README.md)     |
| [`warroom/`](./warroom/)     | Node.js CLI + 静态工作台      | 战报复盘系统：按战报 ID 从游戏自己的报告 OSS 永久缓存原文，解码入库（SQLite），渲染成单文件、零 JavaScript 的战报工作台 HTML | [warroom/README.md](./warroom/README.md)     |
| [`mobile/`](./mobile/)       | Android 手机端宿主            | 把扩展的壳与远程体注入 WebView 游戏页，附 `bridge-mobile.js` 协议 shim、前台保活与 APK 自更新，发布快照 APK                  | [mobile/README.md](./mobile/README.md)       |

对外分发的玩家侧是 `extension/`（浏览器扩展）与 `mobile/`（Android 手机端）；`dashcam/` 是逆向与分析侧的接收工具，另以独立绿色包（桌面托盘 + CLI，自更新位于 OSS `/dashcam`）分发，不并入扩展/移动端发布件；`dashcam/` 与 `warroom/` 均不参与根 `esbuild` 构建。

扩展与 dashcam 之间只有单向的数据链路——扩展采集，dashcam 落盘——且链路上的采集开关默认关闭：

```
游戏页 MAIN world                        扩展自有进程                    本地服务
core/net-collect.js ──postMessage──▶ bridge.js ──runtime──▶ background.js ──fetch POST──▶ dashcam /ingest
   (缓冲 NDJSON)                      (ISOLATED)             (service worker, 绕页面 CSP)     (按会话落盘 .ndjson)
```

只要不开启「运行日志」卡头的「实时上报」开关，`dashcam/` 便无需运行，扩展可独立使用。`warroom/` 与扩展之间没有链路：它读的是游戏在战斗结算后自行上传的报告正文，输入只有一个战报 ID——而游戏侧的报告链接限时有效，所以本工程的第一要务是「抓到即永久留档」。

跑起 warroom（Node ≥ 18，唯一三方依赖是原生模块 `better-sqlite3`）：

```bash
cd warroom
npm install
cp config.example.json config.json        # config.json 与 data/、analysis/ 均已 gitignore
node cli.js fetch 4878890640079697925     # 下载原文并永久留档（幂等，本地已有则不走网络）
node cli.js parse && node cli.js html     # 解码入库 → 渲染 analysis/<id>.html，双击即开
```

四者的依赖面，审计时值得先知道：`extension/` 运行期零第三方依赖，只在构建期使用 esbuild；`dashcam/` 接收端是 Rust workspace（依赖锁定在 `dashcam/Cargo.lock`，桌面托盘使用系统 WebView，`pocketcc-dashcam-cli` 无 GUI 依赖），离线分析与维护脚本仍只用 Node 内置模块、零三方依赖；`mobile/` 运行期零第三方依赖（宿主只有 androidx），构建期用 esbuild 打协议 shim；`warroom/` 是唯一引入 Node 原生模块依赖的工程——`better-sqlite3`（含原生二进制）。根 `package.json` 的 `devDependencies` 只服务构建、检查与测试，不进入任何产物。

### 发布与上传

三个可发布模块统一在**仓库根目录**使用 `npm run pack:<模块> -- --channel=<snapshot|release>` 出本地待上传件，再用 `npm run publish:<模块> -- --channel=<snapshot|release>` 传到 OSS。mobile 模块按平台区分入口，写作 `npm run pack:mobile:<平台>` / `publish:mobile:<平台>`（当前为 `android`，未来扩展 `ios`、`harmony` 等）；扩展的远程体与壳是两条独立的线：`pack:extension:remote` / `publish:extension:remote`（远程体 + `latest.json`，需签名密钥）与 `pack:extension:shell` / `publish:extension:shell`（壳目录 + 壳 zip + `shell.json`，免密钥）；dashcam 按执行方式区分 `pack:dashcam:local`（本机）与 `pack:dashcam:github`（经 `gh` 触发 GitHub Actions 并下载产物），上传统一为 `publish:dashcam -- [--targets=all]`。缺省 `snapshot`，正式发版必须显式 `--channel=release`。所有 `pack` 命令都**不上传 OSS**；除 `pack:dashcam:github` 会经 GitHub API 触发远程构建外，其余只产出本地待上传/分发件；`dev` 调试构建不走统一入口。

`publish:*`（`scripts/oss-upload.mjs`，零三方依赖直连 OSS REST API）从仓库根 `.oss-credentials.json`（已 gitignore，与 `.update-sign-key.pem` / `.update-hmac-key` 同处；`--ak-file=<path>` / `PCC_OSS_AK_FILE` 可覆写，兜底 `~/.pocketcc/oss.json`）读阿里云 OSS AK，格式 `{"accessKeyId":"LTAI…","accessKeySecret":"…"}`，只使用创建目录/上传/访问权限，不 List 不 Delete；先传数据文件（`immutable` + `x-oss-forbid-overwrite` + `Content-MD5`）再传清单（`no-cache`），每个对象上传后签名 GET 回读校验 sha256。`--dry-run` 只做本地校验并打印上传计划。**凭据绝不进 GitHub**：`npm run ci:fast` / `npm run ci` 的 `secret-scan` 闸门会拦下误提交。

| 模块                     | 命令                                                                 | 产物与说明                                                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 浏览器扩展（远程体）     | `npm run pack:extension:remote -- --channel=snapshot`                | `extension/out/<通道>/oss/`：`pocketcc-remote-<ver>.js` + `latest.json`（需签名密钥）；上传 `publish:extension:remote`                                                                 |
| 浏览器扩展（壳）         | `npm run pack:extension:shell -- --channel=snapshot`                 | `extension/out/<通道>/pocketcc-extension/` 壳目录 + `oss/` 下壳 zip 与 `shell.json`（免密钥，不碰 `latest.json` 与远程体正文）；上传 `publish:extension:shell`                          |
| mobile / Android         | `npm run pack:mobile:android -- --channel=snapshot`                  | `mobile/out/android/<通道>/`：`pocketcc.apk` 与 `oss/`（`pocketcc-<ver>.apk.bin` + `apk.json`）；透传 `--notes`/`--variant`/`--gradle`/`--offline`；上传 `publish:mobile:android`     |
| dashcam / 本机           | `npm run pack:dashcam:local -- --channel=snapshot`                   | `dashcam/out/<通道>/<target>/`：本机当前 target 的绿色包与 `oss/` 待上传件；上传 `publish:dashcam`                                                                                    |
| dashcam / GitHub Actions | `npm run pack:dashcam:github -- --channel=snapshot --targets=all`    | 经 `gh` 触发 `.github/workflows/dashcam-build.yml`，等待并下载各 target 产物到 `dashcam/out/<通道>/<target>/`；每次打印唯一任务编号并落盘 `dashcam/out/.tasks/<编号>.json`，等待时显示每 target 进度条（`--no-progress` 关闭），断网自动退避重试（`--max-wait-min` 控本次总时限，`--run-retries` 控失败重跑次数）；中断后用 `--resume=<编号>` 续跑（不重复触发、只重跑失败 job、只下载缺失或校验失败的 target）；`--print-matrix` 仅预览矩阵，`--dry-run` 打印命令/续跑计划，`--no-wait` 只触发 |

各模块的调试命令保持原样：`npm run build`（扩展）、`cd mobile && npm run apk:dev`（手机端调试 APK）。

## 仓库布局

```
pocketcc/
├─ extension/            Chrome MV3 扩展工程：薄壳（本地）+ 远程体（OSS 分发），详见 extension/README.md
│  └─ docs/              核心模块设计文档 + adr/ 架构决策记录
├─ dashcam/              报文/日志接收端（Rust/Tauri 托盘 + 无界面 CLI）+ Node.js 离线分析脚本，详见 dashcam/README.md
├─ warroom/              战报下载·解码·复盘工作台（SQLite + 单文件 HTML），详见 warroom/README.md
├─ mobile/               Android 手机端宿主：扩展壳/远程体注入、bridge 协议 shim、前台保活与 APK 自更新，详见 mobile/README.md
├─ scripts/              构建发版、架构守卫、协议注册表抽取、录制对拍内核
├─ tests/                判据层单测（node:test）
├─ GLOSSARY.md           业务与架构术语表
└─ esbuild.config.mjs    六入口打包配置，升级基址的唯一真相
```

## 参与

若你恰好有兴趣、也有时间，欢迎一起来把它做完整。

这是一个逆向驱动的项目，所以「如何参与」与普通开源略有不同：

- **想加功能**：前提是先掌握那个玩法的真实协议。仓库的工作方式是：用 `dashcam` 录制真人报文 → 对照报文与游戏源码确定判据 → 编写 feat → `npm run verify:<feat>` 以录制回放对拍核验写动作。缺一段录制，就得先等那场活动开启——这也是项目节奏偏慢的原因（见[它不是什么](#它不是什么)）。
- **想一起做逆向或复盘**：报文侧是 `dashcam/`——录制、落盘、七个只读分析子命令（`sessions`/`index`/`series`/`shape`/`slice`/`push`/`log`）；战报侧是 `warroom/`——按 ID 永久留档原文、解码入库、渲染成可双击打开的工作台 HTML。两个工程的判据与建模口径各自成文，动手前请先读它们的 README。
- **想改代码**：从 [extension/README.md · 架构](./extension/README.md#架构) 与 [extension/docs/](./extension/docs/) 读起。架构红线（壳不得 import `feats/**`）由 `npm run arch` 守住，请勿绕过。
- **只想反馈问题**：提 issue 时请附上现象、大致时间点与能否复现。若你常开「运行日志」的实时上报，引擎的决策日志会落在 dashcam 数据目录的 `store/log/<uid>/`（可用 `pocketcc-dashcam-cli config show` 查看实际目录；源码 `DASHCAM_OUT=store npm start` 时为 `dashcam/store/log/<uid>/`），那份记录远比一张截图有用。
- 提交 PR 前请跑一遍 `npm run format:check && npm run lint && npm test && npm run arch`——这四条是本仓库的门禁。

## 许可

本项目以 **GNU GPLv3**（GNU General Public License v3.0）发布，全文见 [LICENSE](./LICENSE)。

```
口袋控制中心 (pocketcc) — 口袋奇兵 H5 页游开源自动化辅助
Copyright (C) 2026 oldmanpushcart <oldmanpushcart@gmail.com>
```

选择 GPL 而非 MIT，是为了让[我们的承诺](#我们的承诺)在法律层面同样成立：任何人基于这份代码做出的衍生版本——无论改名、换皮还是打包分发——**必须以同一许可继续开源**；将源码闭合后再分发给玩家，是被明确禁止的行为。换言之，2026 年 8 月那类「玩家被外挂厂商绑架」的局面，无法靠 fork 这个项目重演。

两点需要说明，以免日后产生歧义：

- 「永不收费」约束的是本项目自身，而非 GPL。GPL 允许任何人自由复制与再分发，也允许他在履行开源义务的前提下就分发行为收费；本项目保证的是自己永远免费、永远公开。
- 已按 GPLv3 发布的版本，其许可不可撤回。即便日后本项目的许可策略发生变化，此前流出的版本仍依 GPLv3 约束。

> 使用本软件不构成对游戏本体的任何权利主张，亦不能免除《口袋奇兵》用户协议的约束；风险由使用者自行承担（见[凭什么信这三条](#凭什么信这三条)末尾的说明）。
