---
name: pocketcc-dashcam
description: pocketcc dashcam 报文录制服务（Rust workspace + Tauri 2 桌面托盘 + 无界面 CLI）工程规范，覆盖模块分层、配置优先级、NDJSON 会话落盘与定稿时序、ingest 协议头编码、文件名净化安全、更新签名与绿色打包。当修改 dashcam/crates、app/src-tauri、打包脚本、新增路由或会话存储逻辑、分析 store 下报文文件、或用户提到 dashcam、ingest、NDJSON、会话定稿、托盘、CLI 时使用。
---

# pocketcc dashcam 工程规范

## 架构分层

- `crates/dashcam-core/`：与 GUI 无关的核心（tiny_http 接收、存储/命名/脱敏、配置与路径、构建元数据、更新校验与替换助手）。`http.rs`/`store.rs`/`naming.rs`/`redact.rs`/`settings.rs`/`update.rs`。
- `crates/dashcam-cli/`：无界面 CLI（二进制 `pocketcc-dashcam-cli`；`serve`/`status`/`config`/`update`/`version`/`build-info`/`help` 与内部 `--apply-update`），**不得依赖 Tauri**。
- `app/src-tauri/`：Tauri 2 桌面托盘程序（二进制 `pocketcc-dashcam`；内置 `app/ui`、托盘图标取自扩展、单实例、自启、目录选择、退出替换更新）；与 CLI 共享同一份 `config.json`、数据目录与 `.dashcam-update`。
- Node.js 仅保留给离线只读分析 `cli.js`/`lib/rec.js`、维护脚本 `migrate-store.js`/`repair-store.js`/`scrub-secrets.mjs` 与打包脚本；旧 `server.js` 已删除，不要恢复或把接收服务改回 Node。
- 未来多账号桌面形态以 `dashcam-core` 无 GUI 依赖为边界，不要把业务/窗口逻辑塞进核心。

## 运行与验证

- 无界面服务：`cd dashcam; npm start`（= `cargo run -p dashcam-cli -- serve`）；托盘开发：`npm run start:gui`；构建：`npm run build`（`cargo build --release -p dashcam -p dashcam-cli`，产出二进制 `pocketcc-dashcam` / `pocketcc-dashcam-cli`）。workspace 包名仍是 `dashcam` / `dashcam-cli`，不要混淆。
- 源码直接运行默认走绿色模式，配置/数据落在构架输出目录（如 `target/debug/`）；要沿用仓库 `dashcam/store` 时传 `DASHCAM_OUT=store` 或 `--out store`。
- 健康检查：`GET http://127.0.0.1:<port>/`（`/health` 同义）→ `{ service, out, port, activeSessions }`；`pocketcc-dashcam-cli status --json` 未运行退码 1。
- 校验：`(cd dashcam && cargo test --workspace)`；根目录 `npm run format:check && npm run lint && npm test`（大改再跑 `npm run arch`）。改动落盘/路由后用真实 `POST /ingest`、`POST /log` 验证落盘、脱敏与索引。
- `cargo clippy` 在部分环境未安装，不要假称跑过；用 `cargo test` + 根门禁为准。

## 硬性红线

- **仅绑定 `127.0.0.1`**，任何情况下不得改成 `0.0.0.0`；HTTP 只接受 loopback `Host`，`Origin` 为空或 `chrome-extension://`，否则 403、不落盘、不回 CORS 通配符；拒绝请求也要先有限排空 body（避免 keep-alive 连接被重置）。
- 用户可控字符串（uid/sessionId/note）进文件路径前**必须过 `sanitize`/`sanitize_note`**：`sanitize` 只留 `[\w.\-]`、剥离 `..`、折叠下划线并按 UTF-16 截断；note 允许中文，仅去路径/控制字符、`..`→`_`、截 40 字，且 `x-note` 先 percent 解码（非法编码回退原文）。
- 单批 body 上限 `MAX_BODY = 32MB`，超限 413；不得放开。
- 服务响应、CORS 头、脱敏正则、落盘字段与旧版一致；新增头/字段前先核对扩展侧 `background.js`、`bridge.js`、`net-collect.js`、`log-collect.js`。
- 更新签名私钥`.update-sign-key.pem`严禁提交、分发、打印；GitHub 用 Secret `UPDATE_SIGN_KEY_PEM`。客户端公钥构建期从 `extension/src/core/update-keys.js` 提取（`dashcam-core/build.rs`），打包脚本只生成待上传件，不直连 OSS、不自动上传。

## 配置与路径优先级

- 配置路径：`--config` > `DASHCAM_CONFIG` > 绿色模式（Windows/Linux 可执行文件目录可写或已有 `config.json`，且**不在系统临时目录**；macOS 除外）> 系统用户目录（Windows `%APPDATA%\PocketCC\Dashcam`，Linux `~/.config/pocketcc/dashcam`，macOS `~/Library/Application Support/PocketCC/Dashcam`）。
- 绿色模式默认数据目录 `<exe 目录>/store`（更新暂存 `<exe 目录>/.dashcam-update`）；系统回退用平台数据目录下 `store`。
- 从 zip 预览直接双击 exe 时 Windows 会临时解压到 `%TEMP%\...zip.xxx\` 运行：`resolve_paths` 识别临时目录（`%TEMP%`/`%TMP%`/`env::temp_dir()`，Linux `/tmp` 等）并跳过绿色模式，回退系统用户目录，避免配置与数据落进临时目录。
- 图标与归档：`pocketcc-dashcam.exe`（Tauri 资源）与 `pocketcc-dashcam-cli.exe`（`dashcam-cli/build.rs` 经 `tauri-winres` 嵌入 `app/src-tauri/icons/icon.ico`）均带 CC 图标；归档是普通 zip/tar.gz（非自解压 exe），内含顶层目录 `pocketcc-dashcam/`（两个可执行文件 + `README.txt`，macOS 为 `pocketcc-dashcam.app` + CLI）。Explorer 的 zip 预览不读取包内 exe 图标、显示通用图标且直接双击会弹出先解压提示，解压后正常，文档需提示先「全部解压缩」再运行。updater `resolve_stage_targets` 同时识别顶层目录与旧的扁平归档。
- `config.json` 字段：`port`(默认 7391, 1024-65535)、`outDir`(空默认，支持 `~`，相对配置文件目录)、`logMaxSegMb`(默认 32, 1-1024)、`autoStart`(默认 false)、`autoReceive`(默认 true)、`updateDismissed`。保存用 tmp+rename；非法/损坏回退默认并告警。
- `serve` 参数优先级：**命令行 > 环境变量 > config.json > 默认**。`--port`/`DASHCAM_PORT`、`--out`/`DASHCAM_OUT`、`--log-max-seg-mb`(MB)/`DASHCAM_LOG_MAXSEG`（仅数字字节数，兼容旧版）。命令行/环境变量的相对 outDir 相对 cwd。
- GUI 面板修改端口/数据目录/日志上限会先定稿活动会话再重启服务；CLI `config set` 只写配置，运行中服务需重启。

## 落盘模型（改动前必须先理解）

```
会话进行中：store/rec/<uid>/dashcam-rec-<segStartLocal>-<sessionId>.part.ndjson   只 append，稳定
定稿触发：  x-done=1 ∥ 空闲超 IDLE_FINALIZE_MS(3min)（sweeper 每 30s）∥ 跨本地日滚段前先定稿当前段
定稿动作：  算 slug → .part 重命名为最终名 → dashcam-rec-index.ndjson 写入该段一行（按 start 升序整体重写）→ 出 active 表
最终命名：  store/rec/<uid>/dashcam-rec-<segStartLocal>[-<note>][-<slug>].ndjson
  segStartLocal = 该段首条报文的本地紧凑时间 YYYYMMDDTHHMMSS（文件名日期 = 内容所属日）
  slug          = cmd 统计剥噪声(NOISE_NAMES)与 GET_ 等前缀后的 top 请求名（无 note 时作主题）
```

- **一次会话 ≥ 一个文件（跨天分段）**：`ingest` 按行内 ts 的本地日切段，跨 00:00 先定稿再以次日首条报文开新段（`seg+1`）；索引键段 0 沿用原 `sessionId`、其后 `sessionId#N`，行内另有 `session`（原会话）/`seg` 字段，分析侧按 `session` 聚合（`cli.js sessions`）。
- **刷新/重启续录**：扩展 sessionStorage 带原 sessionId/x-start 回来；按 `-<sessionId>.part.ndjson` 后缀扫盘续写（重启后段号从 index 同会话 maxSeg 推断，不能无脑归 0 否则覆盖已定稿段行）；否则在 `RESUME_WINDOW_MS`(10min) 内重开 index 最后一段（名字不变、覆盖同一行）；`.part` ≤ `PART_SCAN_MAX`(16MB) 时恢复行数/cmd 统计，超限少算历史（权威行数以文件为准）。
- **存储分层 + 文件名前缀**：报文→`store/rec/<uid>/`、日志→`store/log/<uid>/`，前缀分别强制 `dashcam-rec-`/`dashcam-log-`；索引固定名 `dashcam-rec-index.ndjson`。日志按行内 ts 归天段直写 `dashcam-log-<YYYYMMDD>[-NN].ndjson`，单段超过字节上限滚下一序号（触发阈值非硬截断，最大 `-99`）。
- 会话状态只在内存（`active` 与按 uid 的 index 缓存），不引入持久队列/数据库；会话态带段字段，改段化逻辑要同时维护这些字段与 index 行口径；定稿重命名失败保留 `.part` 交下次 sweep 重试。
- 进程退出（`Ctrl+C`/`SIGINT`/`SIGTERM`/托盘停止或退出）时收尾全部活跃会话——新增会话态时要同步保证能被收尾。
- 接收端落盘前必须对 `/ingest` 与 `/log` 跑 `redact::redact_json_text`（JSON 键名、转义 JSON 字符串、裸 `token=`、`Bearer` 均覆盖）。

## ingest 协议（与扩展的契约）

- 链路：`MAIN(net-collect 缓冲) → postMessage → bridge → chrome.runtime → background fetch POST /ingest`，改协议要同时核对扩展侧。
- 请求头：`x-session` / `x-uid` / `x-start` / `x-note` / `x-done`。**HTTP 头只能 Latin-1**——含中文的 note 必须扩展侧 `encodeURIComponent`、本侧解码，这条互锁不可破坏。
- `POST /log` 头：`x-uid`（缺省 `anon`），`x-run` 仍在 CORS 白名单但不消费。
- body 为 NDJSON，每行一条 net entry：`{dir,cmd,name,data,raw,ts,seq,rt}`；`dir` 取值 `req:send|req:sendPB|req:sendPBV2|resp|push`，`rt` 非应答为 `null`。
- 落盘按行原样存储（机读友好），人读检索走 `dashcam-rec-index.ndjson`，不要在文件名里塞语义（前缀 `dashcam-rec-` 是硬规范，主题靠 note/slug）。

## 容错与日志风格

- 容错式处理：单行报文/日志解析失败跳过该条、不杀整个请求；磁盘写失败记日志/运行事件，会话循环自愈。
- `NOISE_NAMES` 噪声名单（心跳/高频轮询）允许按真机反馈增补，是唯一常态可增的数据表；自动 slug 只从非噪声里选，但索引 `top` 统计仍含噪声。
- 面向运维者的 stderr/stdout 日志：启动打印监听地址、数据目录与配置路径；定稿打印文件名与行数；CLI 错误走 stderr + 非零退码；不用第三方 logger。

## 更新与打包

- 脚本：根目录统一入口 `npm run pack:dashcam:local -- [--channel=snapshot|release]`（本机 target，缺省 snapshot）；GitHub Actions 用 `npm run pack:dashcam:github -- --channel=... --targets=core|all|...`（经 gh 触发 workflow、等待并下载产物到 `dashcam/out/<channel>/<target>/`；启动即生成唯一任务编号 `dc-YYYYMMDD-HHmmss-xxxx` 并原子落盘 `dashcam/out/.tasks/<id>.json`（已 gitignore，轻量锁防并发），打断后用 `--resume=<id>` 续跑：沿用保存参数、复用已有 run 不重复触发（触发崩溃按 `beforeRunIds` 探测）、按 attempt 累计重跑预算、已校验通过的本地产物跳过（下载 target 粒度，临时目录校验 `latest.json` 与 sha256 后原子替换，失败恢复旧目录），已完成任务续跑离线快速校验；等待时显示每 target 进度条（构建 0–80% 按 job steps，下载 80–100%，非 TTY 或 `--no-progress` 降级普通日志）；断网/5xx 自动退避重试，触发响应丢失先探测 run 去重，`--max-wait-min` 控本次总时限（缺省 180，0 不限），工作流失败/取消自动 `gh run rerun --failed` 重跑失败任务（`--run-retries` 缺省 3，0 不重试）；`--print-matrix` 预览矩阵、`--dry-run` 只打印命令/续跑计划、`--no-wait` 只触发后可用 `--resume` 接续），工作流 `.github/workflows/dashcam-build.yml` 内部在 runner 上直接调 `scripts/pack-dashcam-ci.mjs`。产物 `dashcam/out/<channel>/<target>/{oss,portable,upload-instructions.txt}`。
- 通道 `snapshot`（身份 `version@build8`）/`release`（身份 `version`）；OSS `https://pocketcc.oss-cn-beijing.aliyuncs.com/dashcam/<channel>/<target>/latest.json` 与归档同目录；归档名 `pocketcc-dashcam-<version>[-<build8>]-<target>.<ext>`；先传归档后传 `latest.json`。release 远端守卫拒绝降级与同版本不同摘要。
- 签名算法 `ecdsa-p256-sha256`，载荷 `<latest>\n<sha256>`，P1363 Base64；打包脚本用私钥推导公钥与 `UPDATE_PUBKEY_SPKI` 比对，不一致直接失败。架构：`win-x64,win-arm64,mac-x64,mac-arm64,mac-universal,linux-x64,linux-arm64`。dashcam 不做壳+远程体，更新替换完整绿色包（主程序+CLI，macOS 为 `pocketcc-dashcam.app`+`pocketcc-dashcam-cli`），失败回滚；改名后旧包内的旧版 updater 不识别新命名，跨这次改名需手动替换一次。
- 开发构建通道 `dev`、更新关闭；打包脚本通过 `DASHCAM_CHANNEL/DASHCAM_UPDATE_BASE/DASHCAM_TARGET/DASHCAM_BUILD_ID` 注入构建信息。

## 文档同步

- 路由、命名规范、配置/环境变量、落盘格式、CLI 命令、更新/打包任一契约变化时，同步更新 `dashcam/README.md` 对应小节（README 是对外契约文档），并检查根 `README.md` 与 `skills/dashcam-rec-analysis/SKILL.md` 的旧描述。

## 交付前自查

- [ ] 核心/CLI 未引入 Tauri 依赖；新配置/路径同时覆盖绿色与系统回退
- [ ] 用户可控字符串全部过 `sanitize`/`sanitize_note`，`..` 无法穿透路径
- [ ] 新会话态在 shutdown 与 sweeper 两条路径都有归宿；脱敏覆盖全部写盘入口
- [ ] 协议头中文编码互锁未被破坏（Latin-1 约束）；CORS/Host/Origin 校验未放宽
- [ ] `cargo test --workspace` 通过；`npm run lint` 无新增 error；README 契约小节已同步
