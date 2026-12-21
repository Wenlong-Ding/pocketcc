# dashcam — pocketcc 行车记录仪（报文 + 日志双记录）

接收 [pocketcc 扩展](../extension/README.md) 上送的两类流并落盘，供离线逆向分析：

1. **网络报文**（「报文录制」开关，会话制，有业务标签）——玩游戏时协议报文自动流入，无需手动抓包。
2. **扩展日志**（「日志上送」开关，长期常开，无业务语义）——引擎决策的「内心独白」，与报文双轨对照。

> 属于 [pocketcc](../README.md) 仓库，是与扩展**并列的独立工程**：接收端为 Rust workspace（Tauri 2 桌面托盘 + 无界面 CLI，共享 `dashcam-core`），与扩展无运行时耦合（两个开关都关时无需运行本服务）。HTTP 协议、落盘格式与旧版 Node 服务保持兼容；离线分析、store 维护与打包脚本仍可用 Node.js 运行。

## 目录

- [架构与组成](#架构与组成)
- [启动与构建](#启动与构建)
- [桌面托盘与面板](#桌面托盘与面板)
- [CLI 用法](#cli-用法)
- [配置与运行路径](#配置与运行路径)
- [与扩展的链路](#与扩展的链路)
- [路由](#路由)
- [报文命名规范](#报文命名规范)
- [日志命名与轮转](#日志命名与轮转长期常开按天直写)
- [索引侧车](#索引侧车)
- [落盘格式](#落盘格式)
- [离线分析 CLI](#离线分析-cli)
- [store 维护脚本](#store-维护脚本写操作clijs-自身仍只读)
- [打包与更新](#打包与更新)
- [安全](#安全)

## 架构与组成

| 位置                    | 职责                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `crates/dashcam-core/`  | 与 GUI 无关的核心：loopback HTTP 接收、存储/命名/脱敏、配置与路径解析、构建元数据、更新校验与替换助手                        |
| `crates/dashcam-cli/`   | 无界面 CLI（二进制 `pocketcc-dashcam-cli`），不依赖 Tauri：`serve` / `status` / `config` / `update` / `version` / `build-info` |
| `app/src-tauri/`        | 桌面托盘程序（二进制 `pocketcc-dashcam`）：Tauri 2，内置 `app/ui` 面板、托盘图标（取自扩展图标）、单实例、开机自启、目录选择与退出替换更新 |
| `cli.js`、`lib/rec.js`  | Node.js 离线分析 CLI 与录制读取原语（只读，零三方依赖）                                                                     |
| `migrate-store.js` 等   | Node.js store 维护脚本（`repair-store.js`、`scrub-secrets.mjs`）                                                            |

桌面托盘程序与 CLI 共用同一份 `config.json`、数据目录与更新暂存目录，彼此不能同时作为接收端占用同一端口。仓库根的 `scripts/pack-dashcam-*.mjs` 与 `.github/workflows/dashcam-build.yml` 负责生成绿色包和 OSS 待上传件。

## 启动与构建

### 绿色包

打包产物是标准压缩包（Windows `.zip`、macOS/Linux `.tar.gz`，不是自解压 exe），解压即用，无需安装运行时或 Node.js：

- **归档名**：正式通道 `pocketcc-dashcam-<version>-<target>.<ext>`；快照通道 `pocketcc-dashcam-<version>-<build8>-<target>.<ext>`。
- **归档内顶层目录固定为 `pocketcc-dashcam/`**：
  - **Windows / Linux**：`pocketcc-dashcam`（Windows 为 `pocketcc-dashcam.exe`，桌面托盘）、`pocketcc-dashcam-cli`（`pocketcc-dashcam-cli.exe`，无界面 CLI）与 `README.txt`。
  - **macOS**：`pocketcc-dashcam.app`（Finder 显示名 `PocketCC Dashcam`）、同级 `pocketcc-dashcam-cli` 与 `README.txt`。

双击 `pocketcc-dashcam` 启动托盘程序；无图形界面的服务器可用 `pocketcc-dashcam-cli serve` 前台运行（或交给 systemd / launchd / 计划任务托管）。桌面托盘需要系统 WebView（Windows 的 WebView2、macOS 的 WKWebView、Linux 的 WebKitGTK），`pocketcc-dashcam-cli` 无 GUI 依赖。两个可执行文件均已内嵌 CC 图标。

> Windows 提示：请先在资源管理器中「全部解压缩」，再进入解压出的 `pocketcc-dashcam` 目录运行 `pocketcc-dashcam.exe`。资源管理器的压缩包预览不会读取 zip 内 exe 的内嵌图标（显示为通用图标），在预览里直接双击 exe 还会弹出「可能要靠这个文件夹中其他压缩文件才能运行」的提示并把 exe 临时解压到 `%TEMP%` 下运行——此时 Dashcam 会识别临时目录并回退到系统用户目录保存配置与数据，不会写入临时目录；完整解压后绿色模式从 exe 所在目录开始生效，图标也会正常显示。

### 从源码运行

需要 Rust 稳定工具链；构建桌面托盘还需要对应平台的 Tauri 依赖（Windows 的 MSVC BuildTools/Windows SDK、Linux 的 `libwebkit2gtk-4.1-dev` 等，CI 安装列表见 workflow）。

```bash
cd dashcam
cargo run -p dashcam-cli -- serve      # 前台运行接收服务（等价 npm start）
cargo run -p dashcam                   # 启动桌面托盘（等价 npm run start:gui）
cargo build --release -p dashcam -p dashcam-cli
cargo test --workspace
```

根目录的 Node.js（>= 18）只用于离线分析/维护脚本与打包脚本，接收服务本身不依赖 Node.js。workspace 包名仍为 `dashcam` / `dashcam-cli`，构建出的二进制分别为 `pocketcc-dashcam` 与 `pocketcc-dashcam-cli`（Windows 带 `.exe`）。

> 源码直接 `cargo run` 时按「绿色模式」解析路径，配置与数据默认落在可执行文件所在的构架输出目录（如 `dashcam/target/debug/`）。开发时如需沿用仓库内的 `dashcam/store` 供离线脚本读取，可显式指定：`DASHCAM_OUT=store npm start` 或 `cargo run -p dashcam-cli -- serve --out store`。

## 桌面托盘与面板

- **托盘状态**：图标与悬停提示随状态变化——运行中、启动/重启/停止处理中、启动失败、已停止；磁盘可用空间低于 2 GB 或存在已就绪新版本时给出提醒。
- **托盘交互**：左键切换面板显隐；右键菜单提供「打开 Dashcam」「启动服务 / 停止服务 / 重试启动」「重启服务」「打开数据目录」「退出 Dashcam」。
- **面板**：窗口固定 392×640（小屏按当前显示器工作区自动收缩，不覆盖任务栏/越出桌面边界），内容区内部滚动；标题栏可拖动窗口，右上角关闭按钮、底部「隐藏」按钮或 `Esc` 均可隐藏到托盘（服务继续运行）。面板显示服务状态、监听地址、数据目录、磁盘占用、本次运行统计、活动录制会话与最近运行事件；支持启动/停止/重启服务、检查更新、下载进度、应用更新并重启、忽略该版本提醒、打开数据目录。
- **设置**：端口（1024–65535）、数据目录（目录选择器，可恢复默认）、日志单段上限（1–1024 MB）、开机自启、启动时自动接收（默认开启）。修改端口、数据目录或日志上限会确认并自动重启接收服务，进行中的会话先定稿；开机自启会同步系统自启项（Windows 注册表 / macOS LaunchAgent / Linux autostart）。
- **生命周期**：关闭窗口只隐藏到托盘；面板底部「隐藏」仅收起面板，面板底部「退出」与托盘「退出 Dashcam」都会先确认，再定稿全部活动会话并退出进程。单实例运行，再次启动会唤起已有面板。带 `--autostart` 参数启动时静默驻留托盘，不弹出面板。

## CLI 用法

```text
pocketcc-dashcam-cli <命令> [选项]
pocketcc-dashcam-cli --apply-update <plan.json>   （内部更新助手入口）
```

| 命令                                 | 说明                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `serve`                              | 前台运行接收服务。`Ctrl+C` / `SIGINT` / `SIGTERM` 优雅退出并定稿活动会话。后台在启动 15 秒后检查更新、此后每 12 小时检查一次，发现新版会下载校验并暂存；优雅退出时由更新助手替换。 |
| `status [--json]`                    | 探测健康检查接口。服务在跑退出码 `0`；未运行或端口被其他服务占用退出码 `1`（`--json` 便于脚本读取，含 `running`、`url`、`port`、`out`、`activeSessions`、`configPath`）。 |
| `config show [--json]`               | 查看配置文件路径、生效数据目录与全部配置项。                                                                                                                             |
| `config set <key> <value>`           | 修改配置并写回 `config.json`：`port`、`out-dir`（传 `-` 恢复默认目录）、`log-max-seg-mb`、`auto-start`、`auto-receive`。运行中的服务需重启后生效。                         |
| `update check [--json]`              | 按当前构建通道/目标平台读取 OSS 清单并验签，输出 `available` / `upToDate` / `unsupported`。                                                                              |
| `update download [--json]`           | 下载、校验并解压暂存更新，生成 `plan.json`。                                                                                                                             |
| `update apply [--json]`              | 拉起更新助手，在当前进程退出后替换可执行文件；**不自动重启**服务。请先停止 `serve` 再执行，之后重新启动。                                                                 |
| `version [--json]` / `build-info`    | 查看版本、通道、目标平台、构建号、更新地址等构建元数据。                                                                                                                 |
| `help`                               | 显示命令与选项帮助。                                                                                                                                                     |

选项：

- `--config <path>`：指定配置文件（优先级高于 `DASHCAM_CONFIG`）。
- `--port <port>` / `--out <dir>` / `--log-max-seg-mb <1-1024>`：`serve` 本次运行的临时覆盖（也影响 `status` 的探测端口）。
- `--json`：`status` / `config` / `update` / `version` 输出 JSON。
- `--flag=value` 与 `--flag value` 两种写法均可。

无界面环境典型用法：

```bash
# 前台托管（systemd 等）或手动试跑
pocketcc-dashcam-cli --config /etc/dashcam/config.json serve

# 查询状态（脚本判断服务是否存活）
pocketcc-dashcam-cli --config /etc/dashcam/config.json status --json

# 修改配置
pocketcc-dashcam-cli --config /etc/dashcam/config.json config set port 17391
```

## 配置与运行路径

### 配置文件位置

路径解析优先级：`--config` > 环境变量 `DASHCAM_CONFIG` > 绿色模式（可执行文件目录，系统临时目录除外）> 系统用户目录。

- **Windows / Linux 绿色模式**：可执行文件不在系统临时目录（`%TEMP%`/`%TMP%`/`env::temp_dir()`，Linux 另含 `/tmp`、`/var/tmp`），且同目录存在 `config.json` 或该目录可写时启用。配置为 `<exe 目录>/config.json`，默认数据目录与更新暂存目录都在 `<exe 目录>` 下（`store/`、`.dashcam-update/`）。
- **临时目录回退**：从压缩包预览直接双击 exe 时，Windows 会把 exe 临时解压到 `%TEMP%\<guid>_<归档名>.zip.<后缀>\` 再运行；该目录会被识别为瞬态目录并跳过绿色模式，回退到系统用户目录（避免配置与录制数据随临时目录一起被清理）。
- **macOS**：固定使用 `~/Library/Application Support/PocketCC/Dashcam/config.json`，默认数据目录 `store/` 与 `.dashcam-update/` 也在该目录下。
- **系统用户目录回退**（程序目录不可写、位于临时目录或 macOS）：
  - Windows：配置 `%APPDATA%\PocketCC\Dashcam\config.json`，数据目录 `%LOCALAPPDATA%\PocketCC\Dashcam`（默认 `store/`、`.dashcam-update/`）。
  - Linux：配置 `$XDG_CONFIG_HOME/pocketcc/dashcam/config.json`（缺省 `~/.config/pocketcc/dashcam/config.json`），数据目录 `$XDG_DATA_HOME/pocketcc/dashcam`（缺省 `~/.local/share/pocketcc/dashcam`）。

显式指定 `--config` / `DASHCAM_CONFIG` 时，配置文件使用该路径，其中相对 `outDir` 相对配置文件所在目录解析；未配置 `outDir` 时默认数据目录仍走系统用户数据目录。

### config.json 字段

```json
{
  "port": 7391,
  "outDir": "",
  "logMaxSegMb": 32,
  "autoStart": false,
  "autoReceive": true,
  "updateDismissed": ""
}
```

| 字段              | 默认值  | 说明                                                                                           |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `port`            | `7391`  | 监听端口（1024–65535，非法值回退默认；仅绑 `127.0.0.1`）                                       |
| `outDir`          | `""`    | 落盘根目录；空为默认目录，支持 `~`，相对路径相对配置文件所在目录                              |
| `logMaxSegMb`     | `32`    | 日志单段上限（MB，1–1024），超限滚下一序号段                                                   |
| `autoStart`       | `false` | 托盘程序开机自启（由桌面程序同步到系统自启项）                                                 |
| `autoReceive`     | `true`  | 托盘程序启动时自动启动接收服务                                                                 |
| `updateDismissed` | `""`    | 托盘面板已忽略提醒的更新身份（仅隐藏该版本的提醒，不阻止退出时应用已就绪更新）                 |

配置文件缺失时使用默认值；解析失败或读取失败会打印告警并回退默认值。保存采用临时文件 + 原子重命名。

### serve 生效优先级

`serve` 的运行参数优先级为：**命令行选项 > 环境变量 > `config.json` > 默认值**。

| 参数         | 命令行                   | 环境变量                                              | 配置文件 / 默认                               |
| ------------ | ------------------------ | ----------------------------------------------------- | --------------------------------------------- |
| 配置文件     | `--config <path>`        | `DASHCAM_CONFIG`                                      | 绿色模式 / 系统用户目录                       |
| 监听端口     | `--port <port>`          | `DASHCAM_PORT`（默认 `7391`）                         | `port`（默认 `7391`）                         |
| 数据目录     | `--out <dir>`            | `DASHCAM_OUT`                                         | `outDir`，空则默认 `store`                    |
| 日志单段上限 | `--log-max-seg-mb <MB>`  | `DASHCAM_LOG_MAXSEG`（**只收数字字节数**，兼容旧版）   | `logMaxSegMb * 1 MiB`（默认 32 MB）           |

环境变量 `DASHCAM_LOG_MAXSEG` 写 `32MB` 这类字符串会被判非数并忽略，继续使用配置值/默认值。命令行与环境变量给出的相对 `outDir` 相对当前工作目录解析。

## 与扩展的链路

```
报文：MAIN(core/net-collect.js 缓冲 NDJSON)
        → postMessage → bridge.js(ISOLATED) → chrome.runtime → background.js(SW fetch)
        → POST /ingest
日志：MAIN(core/log.js sink tee → core/log-collect.js 缓冲+折叠)
        → 同一条 bridge/background 通道（op=dashcam-log-flush）
        → POST /log
```

扩展侧经 background service worker 代发 HTTP，以绕开游戏页的 CSP / 混合内容限制（扩展自带 `host_permissions: http://127.0.0.1/*`）。面板「系统设置 → 运行日志」卡头启用 checkbox（`dashcam.enabled`）统一驱动日志上送与报文录制；两者仍走两个独立端点 `/log` 与 `/ingest`，各自缓冲、互不影响，默认端点即 `/ingest` 与 `/log`。日志上送热路径极薄（一次判空+push，序列化/网络全部延迟到 flush），长期开着不拖慢游戏页。

## 路由

- `GET /`（`/health` 同义）— 健康检查，返回 `{ service, out, port, activeSessions }`，可在浏览器直接打开验证服务在跑。
- `POST /ingest` — 请求头 `x-session` / `x-uid` / `x-start` / `x-note`（percent 编码；`sanitizeNote` 去路径与控制字符后**截 40 字**）/ `x-done`，body 为 NDJSON（每行一条报文）。成功返回 `{"ok":1}`；body 超过 32 MB 或落盘失败返回 413。
- `POST /log` — 请求头 `x-uid`（决定落盘目录，缺省归 `anon`）；`x-run` 由扩展上送但**服务端当前不消费**（仅在 CORS 白名单里保留，为将来按 run 分段留位），body 为 NDJSON（每行一条日志 `{ts,lvl,mod,msg,n}`）。超过 32 MB 返回 413。
- 路由与开头的 `OPTIONS` 预检统一带 CORS 头；仅在请求 `Origin` 为 `chrome-extension://...` 时回显该 Origin，不返回通配符。

## 报文命名规范

一次「开 → 关」= 一次会话，落盘 **至少一个文件**（跨本地日自动分段）：

```
store/rec/<uid>/dashcam-rec-<segStartLocal>[-<note>][-<slug>].ndjson
例：store/rec/14179309129759/dashcam-rec-20260929T101432-芯片祝福STEP2.ndjson
    store/rec/14179309129759/dashcam-rec-20260929T103201-airdrop-info+chip-airdrop.ndjson   ← 无 note 时自动派生 slug
```

- **统一 `dashcam-rec-` 前缀 + `store/rec/` 目录**双保险，与日志侧 `dashcam-log-`/`store/log/` 互不误吞（任一侧 glob 都不会命中另一侧）。
- `<segStartLocal>`：**该段首条报文的**本地紧凑时间 `YYYYMMDDTHHMMSS`（可排序、可读；因此文件名日期 = 内容所属日）。
- `<note>`：面板「本次标签」预填（可空；**优先作主题词**，保留中文，仅去路径/控制字符）。
- `<slug>`：自动派生——本段 cmd 统计去掉噪声（心跳 / `GET_WORLD_INFO` 等高频轮询）与 `GET_` 等前缀后，取 top 请求名（无 note 时作主题）。
- 会话进行中先写 `dashcam-rec-*.part.ndjson`；收到 `x-done` 或空闲超时后**定稿**：算 slug → 重命名为最终名 → 追加索引。

### 跨天分段（文件名日期 = 内容所属日）

- 报文按**行内 `ts` 的本地日**切段：一批数据跨过 00:00 时，先定稿前一段，再以次日首条报文开新段（同一会话 `seg+1`）。
- 因此**一次会话可能对应两个及以上文件**（长挂机跨多天就多段）。分析时按 `dashcam-rec-index.ndjson` 聚合（或 `cli.js sessions`），不要假设「文件名前缀 = 整次会话」。
- 首段文件名时间 = `x-start`（与旧版一致）；首批已跨日时改用首条报文 ts，避免给前一天造空段；后续段用该段首条报文 ts。
- 历史跨天单文件不做迁移（旧数据保留原样）；分析旧文件时按行内 `ts` 过滤即可。

### 刷新续录

- 扩展把会话身份（`sessionId` / `startTs` / `last`）存进 **sessionStorage**：页面刷新保留、关标签即清（天然按标签隔离）。
- 刷新后 `start()` 在 **10 分钟窗口**内且 uid 相同 → 沿用原会话：服务端命中活动会话直接续写同一 `.part`；若旧会话已被空闲兜底定稿（或服务重启过），服务端在窗口内**重开最后一段文件继续 append**（名字不变，索引覆盖同一行）。
- 用户主动关掉「报文录制」会清凭据，重新开启即新会话；超窗刷新按新录制处理，绝不把隔夜两段拼进同一文件。
- 页面 `pagehide` 时会尽力 flush 一次余量，但页面销毁不保证送达——极端情况下丢失最后一个 `flushSec`（默认 2s）批次。

> 实现位置：`crates/dashcam-core/src/store.rs`（会话定稿/续录/跨天滚段/空闲清理）、`naming.rs`（`sanitize`/`decode_note`/`sanitize_note`/`slug_piece`/`derive_slug`）；扩展 `core/net-collect.js` 的 `readResume/writeResume/clearResume` 与 `pagehide` 监听。

## 日志命名与轮转（长期常开，按天直写）

```
store/log/<uid>/dashcam-log-<YYYYMMDD>[-NN].ndjson
例：store/log/14179309129759/dashcam-log-20261104.ndjson        ← 当天段
    store/log/14179309129759/dashcam-log-20261104-01.ndjson     ← 单段超日志上限的溢出序号段
```

> 早期无前缀的小时段 `20261104T15.ndjson`、按天段 `20261104.ndjson` 形式文件仍被分析 CLI（`logSegments`）兼容读取，历史数据不丢。

与报文流的本质差异：日志无业务语义，不分会话、不定稿、不建索引——**按行内 ts 归天段直接 append 最终文件名**（传统 logrotate 形态，崩溃不丢已写内容）。`store/log/` 与报文 `store/rec/` 目录分层，加上各自文件名前缀，glob 不会误吞。单段上限是滚段**触发阈值而非硬截断**（单批可整体超出后滚下一段）；本服务按**单实例**设计，多进程共用同一数据目录不保证并发安全。

**与报文会话的配对是查询时软引用**：报文定稿时 index 行写入 `logRef:{dir,from,to}`（日志自己不带业务标签，业务窗口由报文侧供给），CLI 能自动解析。

## 索引侧车

路径 `store/rec/<uid>/dashcam-rec-index.ndjson`。每定稿一个**段**追加一行（按 `start` 升序整体重写），作为「行程表」。固定机器友好名 `dashcam-rec-index.ndjson`（与同目录 `dashcam-rec-*.ndjson` 录制体共用前缀，但不带时间戳不会归入录制）：

```json
{"file":"rec/<uid>/dashcam-rec-<name>.ndjson","uid":...,"sessionId":...,"session":...,"seg":0,"start":...,"end":...,"durMs":...,"lines":...,"slug":"...","note":"...","finalized":true,"top":[["GET_WORLD_INFO",19]],"logRef":{"dir":"log/<uid>","from":...,"to":...}}
```

- `sessionId`：**段唯一键**——首段沿用原会话标识，其后为 `<sessionId>#1`、`#2`…；`session`：扩展侧的原始会话标识（跨段聚合用它，旧行无此字段时取 `sessionId` 的 `#` 前缀）。
- `seg`：段号（0 起）；`start/end/durMs/lines/top` 都是**该段**口径，`logRef` 也按段给窗口。
- 聚合一次完整会话：`node cli.js sessions store/rec/<uid>`（按 `session` 求和段数/行数），或自行按 `session` 分组。

> `file` / `logRef.dir` 均为相对数据目录（store 根）的路径：录制在 `rec/<uid>/…`，日志在 `log/<uid>/…`。
>
> `end` / `durMs` 取的是**服务端最后一批到达时刻**（`session.lastSeen`），不是末条报文的 `ts`——空闲兜底定稿时两者会差出一个静默期，跨源对时请以报文行的 `ts` 为准。

## 落盘格式

### 报文（/ingest）

每行是一条 net entry（扩展侧由 `core/net-observe.js` 的 `makeEntry` 构造，`core/net.js` 负责驱动与派发）：

```json
{
  "dir": "push",
  "cmd": 10912,
  "name": "XXX",
  "data": {},
  "raw": {},
  "ts": 1730000000000,
  "seq": 42,
  "rt": null
}
```

- `dir`：`req:send` | `req:sendPB` | `req:sendPBV2` | `resp` | `push`
- `cmd`：命令号；`name`：反查的可读常量名
- `data`：归一化业务数据；`raw`：原始报文/发送载荷快照
- `ts`：毫秒时间戳；`seq`：全局序号；`rt`：应答对应的发包时刻（非应答为 `null`）

### 日志（/log）

每行一条结构化日志（由扩展 `core/log.js` tee + `core/log-collect.js` 产出）：

```json
{ "ts": 1730000000000, "lvl": "warn", "mod": "SECRETM", "msg": "dispatch stall, retry 2", "n": 3 }
```

- `lvl`：`error`（确定性停摆/不变量违例）| `warn`（真异常但可恢复/已降级）| `info`（关键动作/可预期业务拒绝）| `debug`（调度细节）；面板可调最低档
- `mod`：`createLog` 的模块标记（如 NET / SECRETM / REC / LOGREC）；`msg`：printf 自拼后的完整单行文本
- `n`：**折叠重复计数**——连续同 `(lvl,mod,msg)` 合并成一条（缺省 1）；溢出时批头会插一条 `[dropped N]` 审计行
- ⚠️ 隐私：扩展同时开「网络日志」+「日志上送」时，req/resp 载荷会拼进 msg 落盘（含玩家名/坐标等），单行扩展侧截 2048 字符；日常只上送决策日志建议保持 minLvl=info 且关网络日志

## 离线分析 CLI

接收服务改为 Rust 后，离线分析入口仍是 `dashcam/cli.js`：录制读取原语（纯格式层，`lib/rec.js`）+ 七个子命令，零三方依赖（需要 Node >= 18）：

```bash
cd dashcam
node cli.js sessions store/rec/<uid>                        # 会话行程表：index 多段聚合成一次「开→关」
node cli.js index <file.ndjson>                          # 全局概览：cmd×dir 频次/首末 ts/name
node cli.js series <file> --cmd 8521 --dir req --fields x,y   # 时序抽取（自带间隔分位数）
node cli.js shape  <file> --cmd 901 --dir resp           # 字段形态：path→覆盖数+样例
node cli.js slice  <file> --from 1130 --to 1146          # 时间窗全事件流水
node cli.js push   <file> --cmd 21534 --field num --gt 0 # 推送标量分布/命中序列/脉冲间隔
node cli.js log    <目录|段文件|报文会话文件> --grep stall # 日志流/聚合（双轨对照）
```

分析脚本只认传入的目录/文件，不解析 `config.json`；如果服务用了自定义数据目录，先用 `pocketcc-dashcam-cli config show --json` 或健康检查的 `out` 字段确认 store 根目录，再把 `store/rec/<uid>` 路径传给脚本。

**跨天会话先跑 `sessions`**：它把 `sessionId` 的段 0 / `#1` / `#2` 聚合后列出所有文件路径，再拿具体文件跑 `index/slice/...`。例子：

```bash
node cli.js sessions ../dashcam/store/rec/14179309129759 --from=20261207 --to=20261209
```

通用旗标（`cli.js` 的 usage 为准）：`--cmd` 命令号、`--dir=req|resp|push`（req:* 归一为 req）、`--from/--to` 相对首行 ts 的秒（`--anchor` 改锚点）、`--limit`（缺省 200）、`--fields x,y` 抽字段、`--json`（机器可读）、`--width`（截断宽）。子命令专属：`sessions` 的 `--from/--to=YYYYMMDD` 按会话起始日过滤、`shape` 的 `--min`/`--all`（低覆盖字段默认折叠）、`push` 的 `--field` + `--eq/--ne/--gt` 标量过滤。大文件流式扫，153MB 单命令约 10s。

log 专属旗标：`--hour=20261104` 选段（天粒度；旧版 `--hour=20261104T15` 小时段仍兼容）、`--ms=from[,to]` 绝对毫秒窗（接 slice 窗口的双轨对照；缺 to 意为「此刻往后」，与软引用窗同时给则取**交集**）、`--lvl` 最低档（debug|info|warn|error 只升不降）、`--mod`/`--grep` 子串过滤、`--group=mod|lvl|modlvl` 聚合计数（诊断哪个模块在刷屏）。位置参数传**报文会话文件**时自动经 `dashcam-rec-index.ndjson` 的 `logRef` 解析日志目录并限定会话窗。

```bash
# 双轨对照：报文发现 t+600~640s 行为异常 → 拉同时刻引擎内心独白
node cli.js slice 录制.ndjson --from 600 --to 640
node cli.js log 录制.ndjson --lvl=info --grep stall
```

**边界（红线）**：本 CLI 只认落盘格式、不懂游戏业务——cmd 语义由调用方给，不 import `extension/src` 任何常量。依赖引擎的仿真/回放 harness（如秘境的 pilot 单引擎仿真）属于扩展验证工具，不在本工程。

## store 维护脚本（写操作，`cli.js` 自身仍只读）

两个 Node.js 维护脚本，命名与派生算法与 Rust 接收端（`crates/dashcam-core/src/store.rs`、`naming.rs`）保持一致；若落盘格式变更须同步：

- `migrate-store.js` —— 旧布局→新规范（rec/log 分层 + 前缀）一次性迁移，已执行完毕，保留备查。
- `repair-store.js` —— 修历史损坏：

```bash
cd dashcam
node repair-store.js merge    [--uid=<uid>] [--apply]              # 同会话被撞名拆成 base + base-NN → 合回单文件
node repair-store.js finalize <uid> [<startLocal|sessionId>] [--note=<note>] [--apply]  # 孤儿 .part → 转正名 + 补 index
```

纪律：默认 dry-run；`--apply` 前自动探测端口（服务在跑则拒绝）；merge 校验 seq 跨片从 1 连续铺满且 ts 单调才并（不满足=不同会话，拒绝、退码 2）；写出回读行数==源总和才删源；index tmp+rename 按 start 升序；x-note 不在 .part 文件名里，finalize 缺省留空不臆造。

脚本默认读取 `DASHCAM_OUT` 或 `dashcam/store`，探测端口取 `DASHCAM_PORT` 或默认 `7391`；若接收服务改了数据目录或端口，请显式传入对应环境变量（`--apply` 前仍建议先停止服务）。`--config` 指定的配置不会自动被维护脚本读取。

> 当前版本已无「跨天必须一个文件」的约束：跨天由服务端自动分段，刷新续录会把同一会话接回原文件——`merge` 只用于历史遗留的 base/base-NN 碎片；`finalize` 只用于确实无人接手的孤儿 `.part`。新版 `finalize` 生成的 index 行不带 `session/seg` 字段（旧格式），不影响 `sessions` 聚合（会回落到 `sessionId`）。

> 多段会话的 `index.lines` 是**服务端累加计数**：重开 `.part` 续写时会扫描已有部分恢复行数/cmd 统计（≤ `PART_SCAN_MAX` 16MB）；超过该上限或进程被杀前来不及统计时可能少算历史（文件名不变、数据不丢）。要权威行数就 `wc -l` / 逐行数文件。

也可逐行 `JSON.parse` 自写脚本统计：

```powershell
# PowerShell：统计某会话内各 cmd 出现次数
Get-Content store/rec/*/*.ndjson | ForEach-Object { ($_ | ConvertFrom-Json).cmd } | Group-Object | Sort-Object Count -Descending
```

## 打包与更新

### 打包脚本

本地与 GitHub Actions 两个入口都只生成/拉取待上传件，**不直连 OSS、不自动上传**；上传走 `npm run publish:dashcam -- --channel=<channel> [--targets=all]`（见根 README「发布与上传」）。产物在 `dashcam/out/<channel>/<target>/`：

- `oss/`：归档文件（Windows `.zip`、macOS/Linux `.tar.gz`）与签名清单 `latest.json`。
- `portable/`：解压后的绿色目录内容（Windows/Linux 为 `pocketcc-dashcam(.exe)`、`pocketcc-dashcam-cli(.exe)` 与 `README.txt`；macOS 为 `pocketcc-dashcam.app`、`pocketcc-dashcam-cli` 与 `README.txt`）；归档时会整体放入顶层目录 `pocketcc-dashcam/`。
- `upload-instructions.txt`：本次归档路径、sha256、OSS 地址与上传顺序。

**脚本 1：本地打包（仅当前系统/架构）**

```bash
# 仓库根目录执行
npm run pack:dashcam:local -- --channel=snapshot --notes="修复说明"
# 底层脚本：node scripts/pack-dashcam-local.mjs --channel=snapshot
```

只允许本机 target（`win-x64` / `win-arm64` / `mac-x64` / `mac-arm64` / `linux-x64` / `linux-arm64`）；其他选项：`--min=<version>`、`--build-id=<id>`、`--oss-base=<url>`、`--sign-key=<path>`、`--skip-remote-check`。

**脚本 2：GitHub Actions（任选平台与架构）**

在仓库根目录用 `gh` 一键触发远程构建，等待完成后自动下载各 target 产物：

```bash
npm run pack:dashcam:github -- --channel=snapshot --targets=all --notes="修复说明"
```

脚本会校验 `gh` 已登录，在任何网络请求前生成唯一任务编号（`dc-YYYYMMDD-HHmmss-xxxx`）并把进度保存到 `dashcam/out/.tasks/<编号>.json`（已 gitignore、不含密钥；同一任务用轻量锁文件防止并发续跑），触发 `.github/workflows/dashcam-build.yml` 的 `workflow_dispatch`，轮询运行状态并显示每个 target 的进度条直到完成后把每个 target 的 artifact 下载到 `dashcam/out/<channel>/<target>/`。网络中断或 GitHub 5xx 时自动按 `2s→5s→10s→20s→30s→60s` 退避重试：触发前先保存基线 run 列表，触发命令响应丢失时先探测是否已创建 run 再决定是否重发（避免重复触发），等待阶段轮询 `gh run view <id> --json status,conclusion,url,attempt,jobs` 而非长连接 `gh run watch`；工作流失败或被取消时自动执行 `gh run rerun <run-id> --failed` 重跑失败任务并等待新的 attempt，重跑预算按任务生命周期以 GitHub 的 `attempt - 1` 累计（最多 `--run-retries` 次），用尽后返回非零并打印续跑命令与 run 地址；仅工作流 `completed` 且 `conclusion` 为 `success` 才下载产物。下载以 target 为断点粒度（`gh run download` 不支持字节级续传）：已记录 `downloaded` 且 `oss/latest.json` 校验（channel/target 匹配、归档大小与 sha256 一致）通过的 target 跳过；其余下载到临时目录，校验通过后再用「旧目录改名备份 → 新目录到位 → 删除备份」（失败恢复旧目录）原子替换正式目录。上传 OSS 走 `npm run publish:dashcam -- --channel=<channel> --targets=all`（顺序同各 target 的 `upload-instructions.txt`：先归档，最后 `latest.json`）。

**任务续跑（`--resume=<编号>`）**：脚本开始即打印任务编号与续跑命令，断网、等待超时、Ctrl+C 或下载中断后执行 `npm run pack:dashcam:github -- --resume=<编号>` 即可续跑：已有 `runId` 只复用不重复触发；若触发阶段崩溃无 `runId`，按保存的 `beforeRunIds` 探测是否已创建 run，确认没有才重新触发；重跑按 `attempt` 判断不会重复发起；下载只补缺失或校验失败的 target。`--resume` 沿用保存的 `channel/targets/ref/notes`（不能同时指定这些参数、`--no-wait` 或 `--print-matrix`），`--max-wait-min` 按本次续跑重新计时，`--run-retries` 可按需调大总预算；已完成任务再次续跑会离线校验本地产物，通过则快速结束，产物损坏才重新下载。等待阶段的进度条：TTY 原地刷新（构建阶段按 job steps 完成比例占 0–80%，下载/校验/替换占 80–100%；下载中为不确定态并显示重试次数；失败/取消标红），非 TTY 或 `--no-progress` 自动降级为状态变化普通日志。

- `--targets`：`core`（缺省）= `win-x64,mac-arm64,mac-x64,linux-x64`；`all` = 全部 7 个（另含 `win-arm64`、`linux-arm64`、`mac-universal`）；也可填逗号分隔的子集。
- `--notes`：写入 `latest.json` 的更新说明。
- `--ref`：运行 workflow 的 branch/tag（缺省 `main`）。
- `--max-wait-min`：本次执行的网络异常重试与等待总时限（分钟，缺省 `180`；`0` 表示不限）。
- `--run-retries`：工作流失败或被取消后自动重跑失败任务的次数（缺省 `3`；`0` 表示不重试），总耗时同样受 `--max-wait-min` 约束；续跑时可显式调大。
- `--resume`：按任务编号续跑（`dc-YYYYMMDD-HHmmss-xxxx`），状态在任务完成后仍保留。
- `--no-progress`：关闭每 target 进度条，仅输出普通日志。
- `--print-matrix`：只在本地打印 Actions 矩阵，不触发网络。
- `--dry-run`：只打印将执行的 `gh` 命令或续跑计划，不触发。
- `--no-wait`：触发并确认 run 创建后立即返回，不等待也不下载产物；之后用 `--resume=<编号>` 续跑等待与下载。

前提：本机已安装并登录 `gh`（`gh auth login`）；工作流已提交到默认分支，且仓库 Secret `UPDATE_SIGN_KEY_PEM` 已配置。也可以在 GitHub Actions 页面手动 **Run workflow**（输入项与上面相同）。矩阵可在本地预览：

```bash
npm run pack:dashcam:github -- --print-matrix --targets=all
# 底层脚本：node scripts/pack-dashcam-ci.mjs --print-matrix --targets=core|all|win-x64,mac-arm64,...
```

CI 签名从 GitHub Secret `UPDATE_SIGN_KEY_PEM` 读取完整 PEM 文本。本地打包按以下顺序找私钥：环境变量 `UPDATE_SIGN_KEY_PEM` > `--sign-key` > 环境变量 `PCC_SIGN_KEY_FILE` > 仓库根 `.update-sign-key.pem`。脚本只打印来源与公钥指纹，不打印私钥；**私钥严禁提交、分发或贴到日志里**。

### 签名与 OSS 布局

- 复用扩展的 ECDSA P-256 密钥对：客户端内置公钥在构建时从 `extension/src/core/update-keys.js` 提取；打包脚本会用私钥推导公钥并校验一致，不匹配直接失败。
- OSS 根：`https://pocketcc.oss-cn-beijing.aliyuncs.com/dashcam`（与 extension、mobile/android 同节点）。
- 路径：`/dashcam/<channel>/<target>/latest.json` 与同目录归档文件。
- 清单字段：`latest`、`version`、`file`、`sha256`、`size`、`sig`、`sigAlg`（`ecdsa-p256-sha256`）、`notes`、`publishedAt`、`versions`。签名载荷为 `<latest>\n<sha256>`，签名为 P1363 Base64。
- 版本身份：`release` 为 `version`（如 `0.1.0`）；`snapshot` 为 `version@<build8>`（构建号前 8 位），用于区分同版本不同快照。
- 上传顺序固定：**先传归档，最后传 `latest.json`**。脚本会读取远端 `latest.json`：`release` 通道拒绝降级和同版本不同摘要（同版本重发需升版本）；`snapshot` 会合并远端 `versions` 列表。
- 本地开发构建（未注入打包变量）通道为 `dev`，更新功能关闭；仅打包脚本注入通道、更新基址、目标平台与构建号。

### 更新流程

客户端启动后 15 秒检查更新，此后每 12 小时检查一次（面板/CLI 也可手动触发）。更新包必须通过：清单 ECDSA 验签（内置公钥）、通道/目标平台匹配、版本号更高（或 snapshot 构建身份不同）以及下载后的字节数与 SHA-256 校验。校验通过后解压暂存到 `.dashcam-update/` 并生成 `plan.json`。

应用更新时由退出后的更新助手完成替换：主程序与伴随的 `pocketcc-dashcam-cli` 一起替换（macOS 为整个 `pocketcc-dashcam.app` + `pocketcc-dashcam-cli`），失败自动回滚并写 `apply.log`。更新包解压时兼容顶层目录（当前打包格式）与旧的扁平布局。

- **桌面托盘**：面板显示新版本并支持「应用更新并重启」；忽略某版本只写 `updateDismissed`，不阻止退出时应用已就绪更新。
- **CLI 无界面**：`serve` 自动检查、下载并暂存，优雅退出时拉起助手替换但**不自动重启**，由服务管理器/用户下次启动生效；也可手动 `update check` / `download` / `apply`（先停止运行中的 `serve` 再 `apply`）。
- dashcam 不采用扩展的「壳 + 远程体」架构，更新即完整绿色包替换。

### 平台注意事项

- **Windows**：`win-x64` / `win-arm64` 绿色 zip 解压即用；桌面托盘依赖系统 WebView2（Windows 10/11 通常已自带），CLI 不需要 WebView2。
- **Linux**：桌面托盘需要 WebKitGTK 4.1 及 AppIndicator 等桌面依赖（CI 已安装对应开发包，运行机器需具备相应运行库）；无图形界面可直接用 `pocketcc-dashcam-cli`，不依赖这些 GUI 库。CI 在 `ubuntu-22.04` 构建，需较新的 glibc。
- **macOS**：归档内 `pocketcc-dashcam.app` 与 `pocketcc-dashcam-cli` 做了本机 ad-hoc 签名，未做 Apple 开发者签名与公证；首次打开若被 Gatekeeper 拦截，需在「隐私与安全性」中允许或右键打开。
- **跨架构**：`mac-universal` 在 CI 上用 `lipo` 合并 x64/arm64；本地脚本只打当前机器架构。

## 安全

仅监听 `127.0.0.1`；HTTP 服务只接受 loopback `Host` 且 `Origin` 必须是 `chrome-extension://`（或无 Origin 的本机进程），其他来源返回 403 且不落盘、不回 CORS 通配符；被拒绝的请求会先有限读取并丢弃 body 再响应，避免复用连接被重置。uid / session 名经 `sanitize`（去非 `[\w.\-]`、强制剥离 `..`）防目录穿越，note 经 `sanitize_note`（允许中文，仅去路径/控制字符）；单批 body 上限 32MB。进程退出（`Ctrl+C` / `SIGINT` / `SIGTERM` / 托盘停止或退出）时定稿全部活跃会话。

接收端在落盘前会跑一次与扩展相同规则的脱敏（`crates/dashcam-core/src/redact.rs`，覆盖 `/ingest` 与 `/log`），因此旧版扩展即使自身还没带脱敏，只要接收端已升级，新写入文件也不会留明文 token。

扩展侧的上送端点已收口为「端口可配、主机不可配」：面板只填 `127.0.0.1` 的端口（默认 7391），bridge 只转端口，background 用 `http://127.0.0.1:<port>/ingest|log` 拼死目标。旧版配置里的 `ingestUrl`/`logUrl` 仅用于提取 loopback 端口，外部主机会被丢弃回落默认端口。

更新链路的安全约束：更新清单与包只信任内置扩展公钥验签且 SHA-256 匹配的内容；解压限制条目数与解压体积并拒绝越界路径/符号链接；替换失败回滚到备份。

### 历史凭证脱敏

落盘文件是明文 NDJSON，登录报文里可能含 `serverInfoToken`。扩展自本版起在序列化后、写入日志缓冲前统一把 token 字段替换为 `***`；此前已经落盘的文件需要手动清洗：

```bash
cd dashcam
npm run scrub                 # 只扫描，列出含敏感字段的文件
npm run scrub -- --apply      # 原地重写（建议先停掉接收服务）
```

脚本逐行流式处理 `store/**/*.ndjson`，临时文件 + rename 原子替换，不生成备份（备份本身会留下明文凭证）。

## 许可

[GNU GPLv3](../LICENSE) —— 衍生版本必须以同样许可开源。详见 [pocketcc README · 许可](../README.md#许可)。
