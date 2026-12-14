# ADR-0002：WebView 游戏资源本地缓存（哈希资源 cache-first）

- 状态：第一阶段已实现，待真机验证；第二阶段（无哈希资源）设计已定，未实现
- 日期：2026-12-14
- 适用：mobile（Android App）；实现在 `PccCachePolicy.kt` / `PccWebCache.kt`，接入点 `MainActivity.shouldInterceptRequest`

## 背景

- 游戏资源在腾讯 COS（`warh5.rivergame.net/webgame/`），响应只有 ETag/Last-Modified，**没有 Cache-Control**；
  构建产物是内容哈希命名（`index.d9c92.js` / `config.a51c0.json`），版本一变文件名即变。
- 关键资源体量大：引擎 1.49MB、主包 8.5MB/8.3MB/16.5MB/21MB；引擎走 gzip（383KB），大 JS 不走。
- 版权约束：资源不能打进我们分发的 APK，也不能转存到我们的 OSS；**缓存只能留在用户设备本地**。
- WebView 自带 Chromium HTTP 缓存跨系统清缓存不存活，且与其他页面共享配额，容易被淘汰。
- 原生 APK 快的原因是本地基线（24%）、.jsc 字节码、ETC 纹理等 JSB 特化，不可移植；
  可借鉴的只有「资源本地持久化 + 预载排序」，即本方案。

## 决策（第一阶段）

### 准入判据（PccCachePolicy，纯 JVM 单测覆盖）

- 只放行：`https` + `warh5.rivergame.net` + `/webgame/` 下 + 静态后缀（js/json/css/图片/音频/字体/atlas/plist/bin/pkm/skel）。
- 且必须**内容寻址**：文件名带哈希（`name.<5~8 位 hex>.<ext>`）或无查询串/仅 `?v=<hex>`。
- 其余一律交还 WebView 走原生网络：不带哈希的 URL 可能与动态接口共路径；入口 HTML 每 2 分钟换 `?t=` 时间桶。

### 存储（PccWebCache）

- 位置 `filesDir/pcc/webcache`：系统清缓存/空间回收不会带走，这是相对 Chromium HTTP 缓存的核心理由。
- 目录按 `sha256(url)` 前两位分片；单文件 `.bin` + JSON 旁文件（类型/长度/ETag），写临时文件后 rename，进程中断不产生半文件。
- 代下载并落盘：`Accept-Encoding: gzip`（大包省 60%+ 流量），落盘存解压后明文；只接受 200 与 gzip/identity 编码，拒 `text/html` 错误页。
- 同一 URL 并发请求单飞（CountDownLatch），避免多入口双份流量。
- 回放：服务端 Content-Type 优先（含 charset），缺失按后缀兜底；必回 CORS 头（字体与 crossorigin 加载会校验）。
- 透传：非 GET、主框架、Range 请求（音视频拖动）、白名单外一概返回 null。
- 容量：单文件 64MB 上限，目录 512MB 上限，超限按最久未修改淘汰到 80%（版本迭代产生的旧哈希不会无限堆积）。
- 开关：`SharedPreferences("pcc_webcache").getBoolean("enabled", true)`，改完下次启动生效。

### 观测

- `PccPerf` 输出整页汇总：`webcache:hit=<n>:miss=<n>:fail=<n>:new=<MB>`；
  ≥1MB 的落盘单独打点 `webcache:store:<KB>:<文件名>`；`onPageFinished` 后 4 秒汇总（资源仍在陆续加载）。
- 真机验证方法：`adb logcat -s PccPerf`，对比两次冷启动的 hit/miss 与首屏耗时。

### 验证状态（2026-12-14）

- 本机无 Android SDK/gradle：用 IDEA 自带 kotlinc + 平台 stub 编译 `PccWebCache` 通过（无警告）。
- 策略单测 7 例全绿（`PccCachePolicyTest`）：哈希资源命中判据、`?v=` 放行、HTML 时间桶拒绝、无哈希非 immutable、异源/HTTP/异路径拒绝、MIME 后缀兜底。
- 真实 CDN harness：首次 635ms 下载并落盘 1,492,689B（引擎 gzip 383KB→解压明文），二次命中 0~1ms；
  无哈希 json、`?t=` HTML、带 Range 头的请求均正确透传；命中统计 `hit=2:miss=1:fail=0:new=1MB`。
- 待真机：模拟器/真机跑 `gradle testDebugUnitTest` + 冷启动日志对比，确认首屏无回归。

## 第二阶段设计：无哈希资源（已定，未实现）

原则：**条件再验证（revalidate）而非固定 TTL**。

- 对象：复用第一阶段判据中 `isCacheable=true && isImmutable=false` 的资源。
- 命中规则：
  - 同一进程内 60 秒内重复请求直接回放（会话内去重）；
  - 超过 60s 用 `If-None-Match`（无 ETag 时用 `If-Modified-Since`）条件 GET：304 刷新旁文件时间戳并回放本地，
    200 则原子替换；网络失败时回放旧副本兜底。
- 永久排除热更清单类路径（`project.manifest` / `version.manifest` / `manifest` / `update` 等）：
  serving 旧清单会让客户端误判「已是最新」，必须始终走网络。
- 应用侧 remote 体身份变化（`latest.json` 的 hash 变化）时清空易变分区，堵住跨版本错配。
- 实施前置：真机验证时先打调试日志，列出会被纳入再验证的同源无哈希 URL，先看这类资源的量与体积，
  再决定是否值得落地（不盲目实现）。
- 被否：固定 TTL（要调参且无法消除 staleness 风险）、纯内存会话缓存（零风险但收益小，仅作兜底备选）。

## 被否方案

- 把游戏资源打进 APK 或转存到我们的 OSS：版权不允许。
- 每请求代下载后只回放不落盘：无跨启动收益，还多一层故障面。
- 缓存入口 HTML、`?t=` 时间桶、非哈希动态路径：与错误页/接口混淆，风险大于收益。
- 用 Range 分段缓存音视频：复杂度与当前收益不匹配，直接透传。

## 后果

- 首次启动无收益；二次冷启动省流量、省解析（大 JS 直接从磁盘读）。
- 版本迭代会产生旧哈希文件，靠 512MB 上限 + 最久未修改淘汰兜底；暂无清理 UI。
- 缓存位于 `filesDir`，随应用卸载删除；数据不离开设备，不涉及版权分发。
- 真机验证通过前视为实验特性，出问题可改 SharedPreferences 开关关闭。
