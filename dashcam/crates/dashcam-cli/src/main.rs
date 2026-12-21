use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use dashcam_core::http::probe_health;
use dashcam_core::settings::expand_home;
use dashcam_core::update::{self, UpdateDecision};
use dashcam_core::{build_info, resolve_paths, Paths, Receiver, Settings, Store, StoreConfig};

#[derive(Default)]
struct Options {
    config: Option<PathBuf>,
    json: bool,
    port: Option<String>,
    out: Option<String>,
    log_max_seg_mb: Option<String>,
    positional: Vec<String>,
    help: bool,
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() >= 2 && args[0] == "--apply-update" {
        std::process::exit(update::run_apply_helper(std::path::Path::new(&args[1])));
    }
    let code = match run(&args) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("[pocketcc-dashcam-cli] {e}");
            1
        }
    };
    std::process::exit(code);
}

fn run(args: &[String]) -> Result<i32, String> {
    if args.is_empty() {
        print_help();
        return Ok(0);
    }
    let opts = parse_options(args)?;
    if opts.help && opts.positional.is_empty() {
        print_help();
        return Ok(0);
    }
    let cmd = opts.positional.first().map(String::as_str).unwrap_or("");
    if opts.help {
        print_help();
        return Ok(0);
    }
    match cmd {
        "help" => {
            print_help();
            Ok(0)
        }
        "version" => {
            if opts.json {
                print_json(&build_info::build_info())?;
            } else {
                let info = build_info::build_info();
                println!(
                    "pocketcc-dashcam {} ({} · {})",
                    info.version, info.channel, info.target
                );
                println!("build: {}", info.identity);
            }
            Ok(0)
        }
        "build-info" => {
            print_json(&build_info::build_info())?;
            Ok(0)
        }
        "serve" => cmd_serve(&opts),
        "status" => cmd_status(&opts),
        "config" => cmd_config(&opts),
        "update" => cmd_update(&opts),
        other => Err(format!(
            "未知命令：{other}（运行 pocketcc-dashcam-cli help 查看用法）"
        )),
    }
}

fn split_flag(arg: &str) -> (&str, Option<&str>) {
    if arg.starts_with("--") {
        if let Some((name, value)) = arg.split_once('=') {
            return (name, Some(value));
        }
    }
    (arg, None)
}

fn opt_value(
    args: &[String],
    i: &mut usize,
    name: &str,
    inline: Option<&str>,
) -> Result<String, String> {
    if let Some(v) = inline {
        return Ok(v.to_string());
    }
    if *i + 1 >= args.len() {
        return Err(format!("{name} 缺少参数"));
    }
    *i += 1;
    Ok(args[*i].clone())
}

fn parse_options(args: &[String]) -> Result<Options, String> {
    let mut o = Options::default();
    let mut i = 0usize;
    while i < args.len() {
        let raw = args[i].as_str();
        if raw == "--json" {
            o.json = true;
            i += 1;
            continue;
        }
        if raw == "--help" || raw == "-h" {
            o.help = true;
            i += 1;
            continue;
        }
        if raw == "--version" || raw == "-V" {
            o.positional.push("version".to_string());
            i += 1;
            continue;
        }
        let (name, inline) = split_flag(raw);
        match name {
            "--config" => {
                let v = opt_value(args, &mut i, name, inline)?;
                o.config = Some(PathBuf::from(v));
            }
            "--port" => o.port = Some(opt_value(args, &mut i, name, inline)?),
            "--out" => o.out = Some(opt_value(args, &mut i, name, inline)?),
            "--log-max-seg-mb" => {
                o.log_max_seg_mb = Some(opt_value(args, &mut i, name, inline)?)
            }
            _ if raw.starts_with('-') && raw != "-" => {
                return Err(format!("未知选项：{raw}"));
            }
            _ => o.positional.push(raw.to_string()),
        }
        i += 1;
    }
    Ok(o)
}

fn parse_port_value(raw: &str) -> Option<u16> {
    let n = raw.trim().parse::<u32>().ok()?;
    if (1..=65535).contains(&n) {
        Some(n as u16)
    } else {
        None
    }
}

fn resolve_port(opts: &Options, settings: &Settings) -> Result<u16, String> {
    let mut port = settings.port;
    if let Ok(v) = std::env::var("DASHCAM_PORT") {
        if let Some(p) = parse_port_value(&v) {
            port = p;
        }
    }
    if let Some(v) = &opts.port {
        port = parse_port_value(v)
            .ok_or_else(|| format!("监听端口非法：{v}（应为 1-65535）"))?;
    }
    Ok(port)
}

fn resolve_service(
    opts: &Options,
) -> Result<(Paths, Settings, PathBuf, u16, u64), String> {
    let paths = resolve_paths(opts.config.as_deref())?;
    let settings = paths.load_settings();
    let port = resolve_port(opts, &settings)?;
    let mut out_dir = paths.effective_out_dir(&settings);
    if let Ok(v) = std::env::var("DASHCAM_OUT") {
        if !v.trim().is_empty() {
            out_dir = expand_home(&v);
        }
    }
    if let Some(v) = &opts.out {
        if v.trim().is_empty() {
            return Err("--out 不能为空".to_string());
        }
        out_dir = expand_home(v);
    }
    if !out_dir.is_absolute() {
        out_dir = std::env::current_dir()
            .map_err(|e| format!("无法获取当前目录：{e}"))?
            .join(out_dir);
    }
    let mut log_bytes = settings.log_max_seg_mb as u64 * 1024 * 1024;
    if let Ok(v) = std::env::var("DASHCAM_LOG_MAXSEG") {
        if let Ok(n) = v.trim().parse::<f64>() {
            if n.is_finite() && n > 0.0 {
                log_bytes = n as u64;
            }
        }
    }
    if let Some(v) = &opts.log_max_seg_mb {
        let n = v
            .trim()
            .parse::<u32>()
            .map_err(|_| format!("日志单段上限非法：{v}"))?;
        if !(1..=1024).contains(&n) {
            return Err("日志单段上限范围 1-1024 MB".to_string());
        }
        log_bytes = n as u64 * 1024 * 1024;
    }
    Ok((paths, settings, out_dir, port, log_bytes))
}

fn cmd_serve(opts: &Options) -> Result<i32, String> {
    let (paths, _settings, out_dir, port, log_bytes) = resolve_service(opts)?;
    update::cleanup_if_applied(&paths.update_dir);
    let store = Store::new(StoreConfig::new(out_dir.clone(), log_bytes))?;
    store.reset_stats();
    let mut receiver = Receiver::start(store, port)?;
    let actual_port = receiver.port();
    let info = build_info::build_info();
    println!(
        "[dashcam] listening http://127.0.0.1:{actual_port}  ->  {}",
        out_dir.display()
    );
    println!(
        "[dashcam] version={} channel={} target={} config={}",
        info.version,
        info.channel,
        info.target,
        paths.config_path.display()
    );
    let _ = std::io::stdout().flush();

    let stop = Arc::new(AtomicBool::new(false));
    {
        let flag = stop.clone();
        ctrlc::set_handler(move || flag.store(true, Ordering::SeqCst))
            .map_err(|e| format!("注册退出信号处理失败：{e}"))?;
    }

    let ctx = update::BuildContext::current();
    let base = build_info::update_base().to_string();
    if ctx.updates_enabled(&base) {
        let flag = stop.clone();
        let update_dir = paths.update_dir.clone();
        let _ = thread::Builder::new()
            .name("dashcam-update".to_string())
            .spawn(move || serve_update_loop(ctx, base, update_dir, flag));
    }

    while !stop.load(Ordering::SeqCst) {
        thread::sleep(Duration::from_millis(100));
    }
    let closed = receiver.shutdown();
    println!("\n[dashcam] shutting down, finalized {closed} active session(s)");
    if let Some(plan) = update::read_ready_update(&paths.update_dir) {
        if plan.identity != build_info::current_identity() {
            let plan_path = paths.update_dir.join("plan.json");
            match update::spawn_apply_helper(&plan_path, false) {
                Ok(()) => println!(
                    "[dashcam] update helper started: {} (applies after exit, no auto-restart)",
                    plan.identity
                ),
                Err(e) => eprintln!("[dashcam] 启动更新助手失败：{e}"),
            }
        }
    }
    let _ = std::io::stdout().flush();
    Ok(0)
}

fn sleep_interruptible(stop: &AtomicBool, dur: Duration) -> bool {
    let end = Instant::now() + dur;
    loop {
        if stop.load(Ordering::SeqCst) {
            return true;
        }
        let now = Instant::now();
        if now >= end {
            return stop.load(Ordering::SeqCst);
        }
        let remain = end - now;
        thread::sleep(remain.min(Duration::from_millis(250)));
    }
}

fn serve_update_loop(
    ctx: update::BuildContext,
    base: String,
    update_dir: PathBuf,
    stop: Arc<AtomicBool>,
) {
    let mut first = true;
    loop {
        let delay = if first {
            Duration::from_secs(15)
        } else {
            Duration::from_secs(12 * 3600)
        };
        first = false;
        if sleep_interruptible(&stop, delay) {
            return;
        }
        match update::check_for_update(&ctx, &base) {
            Ok(UpdateDecision::Available(manifest)) => {
                println!(
                    "[dashcam] update available: {} ({})",
                    manifest.version, manifest.latest
                );
                match update::stage_update(&ctx, &manifest, &base, &update_dir, &mut |_, _| {}) {
                    Ok(staged) => {
                        println!(
                            "[dashcam] update staged: {} -> {}（退出后替换，下次启动生效）",
                            staged.plan.identity,
                            staged.plan_path.display()
                        );
                        let _ = std::io::stdout().flush();
                        return;
                    }
                    Err(e) => eprintln!("[dashcam] 更新下载失败：{e}"),
                }
            }
            Ok(UpdateDecision::UpToDate { .. }) => {}
            Ok(UpdateDecision::Unsupported(_)) => return,
            Err(e) => eprintln!("[dashcam] 检查更新失败：{e}"),
        }
    }
}

fn cmd_status(opts: &Options) -> Result<i32, String> {
    let paths = resolve_paths(opts.config.as_deref())?;
    let settings = paths.load_settings();
    let port = resolve_port(opts, &settings)?;
    match probe_health(port) {
        Ok(value) => {
            let service = value.get("service").and_then(|v| v.as_str()).unwrap_or("");
            if service != "dashcam" {
                if opts.json {
                    print_json(&serde_json::json!({
                        "running": false,
                        "port": port,
                        "configPath": paths.config_path,
                        "error": "端口上运行的不是 dashcam 服务",
                    }))?;
                } else {
                    println!(
                        "服务状态：未运行（127.0.0.1:{port} 上端口被其他服务占用）\n配置文件：{}",
                        paths.config_path.display()
                    );
                }
                return Ok(1);
            }
            let actual_port = value
                .get("port")
                .and_then(|v| v.as_u64())
                .unwrap_or(port as u64);
            let out = value.get("out").and_then(|v| v.as_str()).unwrap_or("");
            let active = value
                .get("activeSessions")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            if opts.json {
                print_json(&serde_json::json!({
                    "running": true,
                    "url": format!("http://127.0.0.1:{actual_port}"),
                    "service": service,
                    "out": out,
                    "port": actual_port,
                    "activeSessions": active,
                    "configPath": paths.config_path,
                }))?;
            } else {
                println!("服务状态：运行中");
                println!("地址：http://127.0.0.1:{actual_port}");
                println!("数据目录：{out}");
                println!("活动会话：{active}");
                println!("配置文件：{}", paths.config_path.display());
            }
            Ok(0)
        }
        Err(err) => {
            if opts.json {
                print_json(&serde_json::json!({
                    "running": false,
                    "url": format!("http://127.0.0.1:{port}"),
                    "port": port,
                    "configPath": paths.config_path,
                    "error": err,
                }))?;
            } else {
                println!("服务状态：未运行（http://127.0.0.1:{port}）");
                println!("配置文件：{}", paths.config_path.display());
            }
            Ok(1)
        }
    }
}

fn parse_bool(raw: &str) -> Result<bool, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" | "on" => Ok(true),
        "false" | "0" | "no" | "off" => Ok(false),
        _ => Err(format!("布尔值非法：{raw}（应为 true/false）")),
    }
}

fn cmd_config(opts: &Options) -> Result<i32, String> {
    let sub = opts.positional.get(1).map(String::as_str).unwrap_or("show");
    let paths = resolve_paths(opts.config.as_deref())?;
    match sub {
        "show" => {
            let settings = paths.load_settings();
            let effective = paths.effective_out_dir(&settings);
            if opts.json {
                print_json(&serde_json::json!({
                    "configPath": paths.config_path,
                    "effectiveOutDir": effective,
                    "settings": settings,
                }))?;
            } else {
                println!("配置文件：{}", paths.config_path.display());
                println!("端口：{}", settings.port);
                println!("数据目录：{}", effective.display());
                if !settings.out_dir.is_empty() {
                    println!("数据目录配置值：{}", settings.out_dir);
                }
                println!("日志单段上限：{} MB", settings.log_max_seg_mb);
                println!("开机自启（托盘）：{}", settings.auto_start);
                println!("启动时自动接收：{}", settings.auto_receive);
                if !settings.update_dismissed.is_empty() {
                    println!("已忽略更新：{}", settings.update_dismissed);
                }
            }
            Ok(0)
        }
        "set" => {
            let key = opts
                .positional
                .get(2)
                .ok_or_else(|| "用法：pocketcc-dashcam-cli config set <key> <value>".to_string())?;
            let value = opts
                .positional
                .get(3)
                .ok_or_else(|| "用法：pocketcc-dashcam-cli config set <key> <value>".to_string())?;
            if opts.positional.len() > 4 {
                return Err("配置值包含空格时请使用引号包裹".to_string());
            }
            let mut settings = paths.load_settings();
            match key.as_str() {
                "port" => {
                    let p = value
                        .trim()
                        .parse::<u16>()
                        .ok()
                        .filter(|p| (1024..=65535).contains(p))
                        .ok_or_else(|| "端口范围 1024-65535".to_string())?;
                    settings.port = p;
                }
                "out-dir" => {
                    let v = value.trim();
                    settings.out_dir = if v == "-" { String::new() } else { v.to_string() };
                }
                "log-max-seg-mb" => {
                    let n = value
                        .trim()
                        .parse::<u32>()
                        .ok()
                        .filter(|n| (1..=1024).contains(n))
                        .ok_or_else(|| "日志单段上限范围 1-1024 MB".to_string())?;
                    settings.log_max_seg_mb = n;
                }
                "auto-start" => settings.auto_start = parse_bool(value)?,
                "auto-receive" => settings.auto_receive = parse_bool(value)?,
                other => {
                    return Err(format!(
                        "未知配置项：{other}（支持 port | out-dir | log-max-seg-mb | auto-start | auto-receive）"
                    ));
                }
            }
            settings.save(&paths.config_path)?;
            let effective = paths.effective_out_dir(&settings);
            if opts.json {
                print_json(&serde_json::json!({
                    "ok": true,
                    "configPath": paths.config_path,
                    "effectiveOutDir": effective,
                    "settings": settings,
                }))?;
            } else {
                println!("已更新配置：{key} = {value}");
                println!("配置文件：{}", paths.config_path.display());
                println!("生效数据目录：{}", effective.display());
                if matches!(key.as_str(), "port" | "out-dir" | "log-max-seg-mb") {
                    println!("提示：正在运行的服务需重启后生效。");
                }
            }
            Ok(0)
        }
        other => Err(format!("未知 config 子命令：{other}（支持 show | set）")),
    }
}

fn current_json() -> serde_json::Value {
    let info = build_info::build_info();
    serde_json::json!({
        "version": info.version,
        "channel": info.channel,
        "target": info.target,
        "buildId": info.build_id,
        "identity": info.identity,
    })
}

fn cmd_update(opts: &Options) -> Result<i32, String> {
    let sub = opts.positional.get(1).map(String::as_str).unwrap_or("check");
    let paths = resolve_paths(opts.config.as_deref())?;
    let base = build_info::update_base();
    let ctx = update::BuildContext::current();
    match sub {
        "check" => match update::check_for_update(&ctx, base)? {
            UpdateDecision::Available(manifest) => {
                if opts.json {
                    print_json(&serde_json::json!({
                        "status": "available",
                        "current": current_json(),
                        "manifest": manifest,
                    }))?;
                } else {
                    println!("发现新版本：{}（{}）", manifest.version, manifest.latest);
                    println!("当前版本：{}", ctx.identity());
                    println!("更新包：{}（{} 字节）", manifest.file, manifest.size);
                    if let Some(notes) = &manifest.notes {
                        if !notes.trim().is_empty() {
                            println!("更新说明：{notes}");
                        }
                    }
                    println!("下载命令：pocketcc-dashcam-cli update download");
                }
                Ok(0)
            }
            UpdateDecision::UpToDate { latest } => {
                if opts.json {
                    print_json(&serde_json::json!({
                        "status": "upToDate",
                        "current": current_json(),
                        "latest": latest,
                    }))?;
                } else {
                    println!("已是最新版本（当前 {}，远端 {}）", ctx.identity(), latest);
                }
                Ok(0)
            }
            UpdateDecision::Unsupported(reason) => {
                if opts.json {
                    print_json(&serde_json::json!({
                        "status": "unsupported",
                        "current": current_json(),
                        "reason": reason,
                    }))?;
                } else {
                    println!("{reason}");
                }
                Ok(0)
            }
        },
        "download" => match update::check_for_update(&ctx, base)? {
            UpdateDecision::Available(manifest) => {
                let mut last_pct = 0u64;
                let mut progress = |done: u64, total: u64| {
                    let pct = if total > 0 { done * 100 / total } else { 100 };
                    if pct >= last_pct + 10 || done == total {
                        last_pct = pct;
                        eprintln!("下载进度：{pct}%（{done}/{total}）");
                    }
                };
                let staged = update::stage_update(
                    &ctx,
                    &manifest,
                    base,
                    &paths.update_dir,
                    &mut progress,
                )?;
                if opts.json {
                    print_json(&serde_json::json!({
                        "status": "staged",
                        "current": current_json(),
                        "manifest": staged.manifest,
                        "plan": staged.plan,
                        "planPath": staged.plan_path,
                    }))?;
                } else {
                    println!(
                        "更新已下载并校验：{}（{}）",
                        staged.plan.version, staged.plan.identity
                    );
                    println!("更新计划：{}", staged.plan_path.display());
                    println!("运行 `pocketcc-dashcam-cli update apply`，当前进程退出后替换；无界面服务下次启动生效。");
                }
                Ok(0)
            }
            UpdateDecision::UpToDate { .. } => {
                if opts.json {
                    print_json(&serde_json::json!({
                        "status": "upToDate",
                        "current": current_json(),
                    }))?;
                } else {
                    println!("已是最新版本，无需下载");
                }
                Ok(0)
            }
            UpdateDecision::Unsupported(reason) => {
                if opts.json {
                    print_json(&serde_json::json!({
                        "status": "unsupported",
                        "current": current_json(),
                        "reason": reason,
                    }))?;
                } else {
                    println!("{reason}");
                }
                Ok(0)
            }
        },
        "apply" => {
            update::cleanup_if_applied(&paths.update_dir);
            let plan_path = paths.update_dir.join("plan.json");
            let plan = update::read_plan(&plan_path)
                .map_err(|e| format!("没有可应用的更新：{e}"))?;
            if plan.identity == build_info::current_identity() {
                if opts.json {
                    print_json(&serde_json::json!({
                        "status": "upToDate",
                        "current": current_json(),
                    }))?;
                } else {
                    println!("当前已是该版本（{}），无需应用", plan.identity);
                }
                return Ok(0);
            }
            update::spawn_apply_helper(&plan_path, false)?;
            if opts.json {
                print_json(&serde_json::json!({
                    "status": "applying",
                    "current": current_json(),
                    "plan": plan,
                    "planPath": plan_path,
                }))?;
            } else {
                println!(
                    "已启动更新助手：当前进程退出后将替换为 {}（{}）",
                    plan.version, plan.identity
                );
                println!("更新计划：{}", plan_path.display());
                println!("无界面服务请随后重启 `pocketcc-dashcam-cli serve` 生效。");
            }
            Ok(0)
        }
        other => Err(format!(
            "未知 update 子命令：{other}（支持 check | download | apply）"
        )),
    }
}

fn print_json<T: serde::Serialize>(value: &T) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| format!("序列化 JSON 失败：{e}"))?;
    println!("{text}");
    Ok(())
}

fn print_help() {
    println!(
        "\
pocketcc-dashcam-cli — PocketCC Dashcam 无界面 CLI（接收服务 / 配置 / 状态 / 更新）

用法：pocketcc-dashcam-cli <命令> [选项]
      pocketcc-dashcam-cli --apply-update <plan.json>   （内部更新助手入口）

命令：
  serve                         前台运行接收服务（无图形界面环境，可交给 systemd/launchd/任务计划托管）
  status                        查询服务状态（--json 供脚本读取；未运行时退出码 1）
  config show                   查看配置与生效数据目录（--json）
  config set <key> <value>      修改配置：port | out-dir | log-max-seg-mb | auto-start | auto-receive
                                out-dir 传 - 可清除自定义目录、恢复默认；重启服务后生效
  update check                  检查 OSS 更新（--json）
  update download               下载、校验签名并暂存更新（--json）
  update apply                  退出后由更新助手替换当前可执行文件（不自动重启服务）
  version | build-info          查看版本 / 构建元数据
  help                          显示本帮助

选项：
  --config <path>               指定配置文件（默认见下；也可用环境变量 DASHCAM_CONFIG）
  --port <port>                 serve/status 临时覆盖监听端口
  --out <dir>                   serve 临时覆盖数据目录
  --log-max-seg-mb <1-1024>     serve 临时覆盖日志单段上限
  --json                        status / config / update / version 输出 JSON

配置文件与环境变量（serve 优先级：命令行 > 环境变量 > config.json > 默认值）：
  DASHCAM_CONFIG                配置文件路径
  DASHCAM_PORT                  监听端口（默认 7391）
  DASHCAM_OUT                   数据目录
  DASHCAM_LOG_MAXSEG            日志单段上限（字节，兼容旧版；--log-max-seg-mb 为 MB）
  config.json 字段：port, outDir, logMaxSegMb, autoStart, autoReceive, updateDismissed
  默认配置位置：Windows/Linux 绿色目录（程序同目录，可写时）或用户配置目录；macOS 为「用户应用支持」目录。
  托盘 GUI 程序为同目录的 `pocketcc-dashcam`，与 CLI 共享同一份 config.json 与数据目录。"
    );
}
