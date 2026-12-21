use std::collections::VecDeque;
use std::fs;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use dashcam_core::build_info::{self, BuildInfo};
use dashcam_core::update::{
    self, BuildContext, Manifest, StagedUpdate, UpdateDecision, UpdatePlan,
};
use dashcam_core::util::{dir_size_bytes, disk_space, now_ms};
use dashcam_core::{
    resolve_paths, Paths, Receiver, RuntimeEvent, RuntimeStats, SessionInfo, Settings, Store,
    StoreConfig,
};
use serde::Serialize;
use tauri::AppHandle;

const EVENT_CAP: usize = 50;
const GB: u64 = 1024 * 1024 * 1024;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct ServiceInner {
    receiver: Option<Receiver>,
    state: String,
    last_error: Option<String>,
}

#[derive(Default)]
struct CacheInner {
    out_key: String,
    disk_free: u64,
    store_used: u64,
    disk_at: i64,
    used_at: i64,
}

struct UpdateInner {
    phase: String,
    manifest: Option<Manifest>,
    latest_version: Option<String>,
    error: Option<String>,
    downloaded: u64,
    total: u64,
    ready: Option<UpdatePlan>,
    checked_at: Option<i64>,
    busy: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub auto_start: bool,
    pub auto_receive: bool,
    pub log_max_seg_mb: u32,
    pub update_dismissed: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathsView {
    pub config_path: String,
    pub config_dir: String,
    pub data_dir: String,
    pub default_out_dir: String,
    pub green: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    pub phase: String,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
    pub error: Option<String>,
    pub downloaded: u64,
    pub total: u64,
    pub ready_version: Option<String>,
    pub ready_identity: Option<String>,
    pub dismissed: bool,
    pub checked_at: Option<i64>,
    pub updates_enabled: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub service: String,
    pub last_error: Option<String>,
    pub port: u16,
    pub out_dir: String,
    pub log_max_seg_mb: u32,
    pub auto_start: bool,
    pub auto_receive: bool,
    pub run_start: Option<i64>,
    pub stats: RuntimeStats,
    pub sessions: Vec<SessionInfo>,
    pub events: Vec<RuntimeEvent>,
    pub disk_free_bytes: u64,
    pub store_used_bytes: u64,
    pub settings: SettingsView,
    pub paths: PathsView,
    pub build: BuildInfo,
    pub update: UpdateView,
    pub platform: String,
}

pub struct Runtime {
    paths: Paths,
    settings: Mutex<Settings>,
    service: Mutex<ServiceInner>,
    events: Mutex<VecDeque<RuntimeEvent>>,
    update: Mutex<UpdateInner>,
    cache: Mutex<CacheInner>,
}

impl Runtime {
    pub fn new(config_override: Option<&std::path::Path>) -> Result<Arc<Self>, String> {
        let paths = resolve_paths(config_override)?;
        update::cleanup_if_applied(&paths.update_dir);
        let settings = paths.load_settings();
        let ready = update::read_ready_update(&paths.update_dir);
        let updates_enabled = build_info::updates_enabled();
        let (phase, error) = if ready.is_some() {
            ("ready".to_string(), None)
        } else if updates_enabled {
            ("idle".to_string(), None)
        } else if build_info::channel() == "dev" {
            (
                "unsupported".to_string(),
                Some("当前为本地开发构建，未启用更新通道".to_string()),
            )
        } else {
            (
                "unsupported".to_string(),
                Some("当前构建未配置更新地址".to_string()),
            )
        };
        let rt = Arc::new(Self {
            paths,
            settings: Mutex::new(settings),
            service: Mutex::new(ServiceInner {
                receiver: None,
                state: "stopped".to_string(),
                last_error: None,
            }),
            events: Mutex::new(VecDeque::new()),
            update: Mutex::new(UpdateInner {
                phase,
                manifest: None,
                latest_version: None,
                error,
                downloaded: 0,
                total: 0,
                ready,
                checked_at: None,
                busy: false,
            }),
            cache: Mutex::new(CacheInner::default()),
        });
        rt.refresh_caches();
        Ok(rt)
    }

    pub fn settings(&self) -> Settings {
        lock(&self.settings).clone()
    }

    pub fn effective_out_dir(&self) -> std::path::PathBuf {
        let settings = self.settings();
        self.paths.effective_out_dir(&settings)
    }

    fn push_event(&self, level: &str, text: impl Into<String>) {
        let mut events = lock(&self.events);
        if events.len() >= EVENT_CAP {
            events.pop_back();
        }
        events.push_front(RuntimeEvent {
            ts: now_ms(),
            level: level.to_string(),
            text: text.into(),
        });
    }

    fn merge_store_events(&self, store_events_oldest_first: Vec<RuntimeEvent>) {
        if store_events_oldest_first.is_empty() {
            return;
        }
        let mut all: Vec<RuntimeEvent> = lock(&self.events).iter().cloned().collect();
        all.extend(store_events_oldest_first);
        all.sort_by(|a, b| b.ts.cmp(&a.ts));
        all.truncate(EVENT_CAP);
        let mut events = lock(&self.events);
        events.clear();
        for ev in all {
            events.push_back(ev);
        }
    }

    pub fn refresh_caches(&self) {
        let out = self.effective_out_dir();
        let key = out.to_string_lossy().to_string();
        let now = now_ms();
        let need_disk = {
            let mut cache = lock(&self.cache);
            if cache.out_key != key {
                cache.out_key = key;
                cache.disk_at = 0;
                cache.used_at = 0;
            }
            cache.disk_at == 0 || now - cache.disk_at >= 2000
        };
        if need_disk {
            let free = disk_space(&out).map(|d| d.free_bytes).unwrap_or(0);
            let mut cache = lock(&self.cache);
            cache.disk_free = free;
            cache.disk_at = now;
        }
        let need_used = {
            let cache = lock(&self.cache);
            cache.used_at == 0 || now - cache.used_at >= 5000
        };
        if need_used {
            let used = dir_size_bytes(&out);
            let mut cache = lock(&self.cache);
            cache.store_used = used;
            cache.used_at = now;
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        let settings = self.settings();
        let out_dir = self.paths.effective_out_dir(&settings);
        let build = build_info::build_info();
        let update_view = {
            let u = lock(&self.update);
            let ready_version = u.ready.as_ref().map(|p| p.version.clone());
            let ready_identity = u.ready.as_ref().map(|p| p.identity.clone());
            let dismissed = ready_identity
                .as_deref()
                .map(|id| id == settings.update_dismissed)
                .unwrap_or(false);
            UpdateView {
                phase: u.phase.clone(),
                latest_version: u.latest_version.clone(),
                notes: u.manifest.as_ref().and_then(|m| m.notes.clone()),
                error: u.error.clone(),
                downloaded: u.downloaded,
                total: u.total,
                ready_version,
                ready_identity,
                dismissed,
                checked_at: u.checked_at,
                updates_enabled: build.updates_enabled,
            }
        };
        let (cache_free, cache_used) = {
            let c = lock(&self.cache);
            (c.disk_free, c.store_used)
        };
        let (service, last_error, mut stats, mut sessions, run_start, store_events) = {
            let svc = lock(&self.service);
            if let Some(rx) = &svc.receiver {
                let snap = rx.store().snapshot();
                (
                    svc.state.clone(),
                    svc.last_error.clone(),
                    snap.stats,
                    snap.sessions,
                    Some(snap.run_start),
                    snap.events,
                )
            } else {
                (
                    svc.state.clone(),
                    svc.last_error.clone(),
                    RuntimeStats::default(),
                    Vec::new(),
                    None,
                    Vec::new(),
                )
            }
        };
        let mut events: Vec<RuntimeEvent> = lock(&self.events).iter().cloned().collect();
        events.extend(store_events);
        events.sort_by(|a, b| b.ts.cmp(&a.ts));
        events.truncate(EVENT_CAP);
        if service != "running" {
            stats = RuntimeStats::default();
            sessions = Vec::new();
        }
        Snapshot {
            service,
            last_error,
            port: settings.port,
            out_dir: out_dir.to_string_lossy().to_string(),
            log_max_seg_mb: settings.log_max_seg_mb,
            auto_start: settings.auto_start,
            auto_receive: settings.auto_receive,
            run_start,
            stats,
            sessions,
            events,
            disk_free_bytes: cache_free,
            store_used_bytes: cache_used,
            settings: SettingsView {
                auto_start: settings.auto_start,
                auto_receive: settings.auto_receive,
                log_max_seg_mb: settings.log_max_seg_mb,
                update_dismissed: settings.update_dismissed.clone(),
            },
            paths: PathsView {
                config_path: self.paths.config_path.to_string_lossy().to_string(),
                config_dir: self.paths.config_dir.to_string_lossy().to_string(),
                data_dir: self.paths.data_dir.to_string_lossy().to_string(),
                default_out_dir: self.paths.default_out_dir.to_string_lossy().to_string(),
                green: self.paths.green,
            },
            build,
            update: update_view,
            platform: std::env::consts::OS.to_string(),
        }
    }

    fn mutate_settings<F>(&self, f: F) -> Result<(), String>
    where
        F: FnOnce(&mut Settings) -> Result<(), String>,
    {
        let mut guard = lock(&self.settings);
        let mut next = guard.clone();
        f(&mut next)?;
        next.normalize();
        next.save(&self.paths.config_path)?;
        *guard = next;
        Ok(())
    }

    fn start_service_inner(&self, announce_start: bool) -> Result<(), String> {
        let settings = self.settings();
        let out = self.paths.effective_out_dir(&settings);
        let mut svc = lock(&self.service);
        if svc.receiver.is_some() {
            svc.state = "running".to_string();
            return Ok(());
        }
        let log_max_seg = settings.log_max_seg_mb as u64 * 1024 * 1024;
        let store = match Store::new(StoreConfig::new(out, log_max_seg)) {
            Ok(s) => s,
            Err(e) => {
                svc.state = "failed".to_string();
                svc.last_error = Some(e.clone());
                drop(svc);
                self.push_event("error", format!("启动失败：{e}"));
                return Err(e);
            }
        };
        match Receiver::start(store, settings.port) {
            Ok(rx) => {
                svc.receiver = Some(rx);
                svc.state = "running".to_string();
                svc.last_error = None;
                drop(svc);
                let text = if announce_start {
                    format!("服务已启动 · 监听 127.0.0.1:{}", settings.port)
                } else {
                    format!("服务已重启 · 监听 127.0.0.1:{}", settings.port)
                };
                self.push_event("info", text);
                Ok(())
            }
            Err(e) => {
                let msg = if e.starts_with("监听") {
                    format!("端口 {} 已被占用", settings.port)
                } else {
                    e
                };
                svc.state = "failed".to_string();
                svc.last_error = Some(msg.clone());
                drop(svc);
                self.push_event("error", format!("启动失败：{msg}"));
                Err(msg)
            }
        }
    }

    pub fn start_service(&self) -> Result<(), String> {
        self.start_service_inner(true)
    }

    fn shutdown_service(&self) -> usize {
        let (finalized, store_events) = {
            let mut svc = lock(&self.service);
            if let Some(mut rx) = svc.receiver.take() {
                let store = rx.store();
                let n = rx.shutdown();
                let events = store.snapshot().events;
                svc.state = "stopped".to_string();
                svc.last_error = None;
                (n, events)
            } else {
                svc.state = "stopped".to_string();
                svc.last_error = None;
                (0, Vec::new())
            }
        };
        self.merge_store_events(store_events);
        finalized
    }

    pub fn stop_service(&self) -> usize {
        let n = self.shutdown_service();
        if n > 0 {
            self.push_event("info", format!("服务已停止 · {n} 个会话已定稿"));
        } else {
            self.push_event("info", "服务已停止");
        }
        n
    }

    pub fn restart_service(&self) -> Result<usize, String> {
        let n = self.shutdown_service();
        if n > 0 {
            self.push_event("info", format!("服务重启前已定稿 {n} 个会话"));
        }
        self.start_service_inner(false).map(|_| n)
    }

    pub fn set_port(&self, port: u16) -> Result<(), String> {
        if !(1024..=65535).contains(&port) {
            return Err("端口需在 1024–65535 之间".to_string());
        }
        let old = self.settings().port;
        if old == port {
            return Ok(());
        }
        self.mutate_settings(|s| {
            s.port = port;
            Ok(())
        })?;
        self.push_event("info", format!("监听端口已从 {old} 改为 {port}"));
        Ok(())
    }

    pub fn set_log_max_seg_mb(&self, mb: u32) -> Result<(), String> {
        if !(1..=1024).contains(&mb) {
            return Err("请输入 1–1024 的整数（MB）".to_string());
        }
        let old = self.settings().log_max_seg_mb;
        if old == mb {
            return Ok(());
        }
        self.mutate_settings(|s| {
            s.log_max_seg_mb = mb;
            Ok(())
        })?;
        self.push_event(
            "info",
            format!("日志单段上限已从 {old} MB 改为 {mb} MB"),
        );
        Ok(())
    }

    pub fn set_out_dir(&self, raw: &str) -> Result<(), String> {
        let new_raw = raw.trim().to_string();
        let old_dir = self.effective_out_dir();
        let old_raw = self.settings().out_dir;
        if old_raw == new_raw {
            return Ok(());
        }
        self.mutate_settings(|s| {
            s.out_dir = new_raw.clone();
            Ok(())
        })?;
        let new_dir = self.effective_out_dir();
        self.refresh_caches();
        let old_display = old_dir.to_string_lossy().to_string();
        let new_display = new_dir.to_string_lossy().to_string();
        if old_display != new_display {
            self.push_event(
                "info",
                format!("数据目录已从 {old_display} 改为 {new_display}"),
            );
        }
        Ok(())
    }

    pub fn set_auto_start(&self, enabled: bool) -> Result<(), String> {
        let old = self.settings().auto_start;
        if old != enabled {
            self.mutate_settings(|s| {
                s.auto_start = enabled;
                Ok(())
            })?;
            self.push_event(
                "info",
                format!("开机自动启动已{}", if enabled { "开启" } else { "关闭" }),
            );
        }
        Ok(())
    }

    pub fn set_auto_receive(&self, enabled: bool) -> Result<(), String> {
        let old = self.settings().auto_receive;
        if old != enabled {
            self.mutate_settings(|s| {
                s.auto_receive = enabled;
                Ok(())
            })?;
            self.push_event(
                "info",
                format!("启动时自动开始接收已{}", if enabled { "开启" } else { "关闭" }),
            );
        }
        Ok(())
    }

    pub fn open_out_dir(&self) -> Result<(), String> {
        let out = self.effective_out_dir();
        fs::create_dir_all(&out).map_err(|e| format!("创建数据目录失败：{e}"))?;
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer")
                .arg(&out)
                .spawn()
                .map_err(|e| format!("打开数据目录失败：{e}"))?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&out)
                .spawn()
                .map_err(|e| format!("打开数据目录失败：{e}"))?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(&out)
                .spawn()
                .map_err(|e| format!("打开数据目录失败：{e}"))?;
        }
        Ok(())
    }

    pub fn trigger_update_check(self: &Arc<Self>, app: AppHandle, manual: bool) {
        {
            let mut u = lock(&self.update);
            if u.busy {
                return;
            }
            if !manual && (u.ready.is_some() || !build_info::updates_enabled()) {
                return;
            }
            if manual && u.ready.is_some() {
                drop(u);
                self.push_event("info", "新版本已下载就绪，重启或退出时自动更新");
                return;
            }
            if !manual && u.phase == "unsupported" {
                return;
            }
            u.busy = true;
            u.phase = "checking".to_string();
            u.error = None;
            u.downloaded = 0;
        }
        let rt = self.clone();
        thread::spawn(move || {
            let ctx = BuildContext::current();
            let base = build_info::update_base().to_string();
            let result = update::check_for_update(&ctx, &base);
            match result {
                Ok(UpdateDecision::Unsupported(reason)) => {
                    let mut u = lock(&rt.update);
                    u.phase = "unsupported".to_string();
                    u.error = Some(reason);
                    u.busy = false;
                }
                Ok(UpdateDecision::UpToDate { latest }) => {
                    let ver = latest.split('@').next().unwrap_or(&latest).to_string();
                    {
                        let mut u = lock(&rt.update);
                        u.phase = "uptodate".to_string();
                        u.latest_version = Some(ver);
                        u.error = None;
                        u.checked_at = Some(now_ms());
                        u.busy = false;
                    }
                    if manual {
                        rt.push_event("info", "检查更新：当前已是最新版本");
                    }
                }
                Ok(UpdateDecision::Available(manifest)) => {
                    {
                        let mut u = lock(&rt.update);
                        u.phase = "downloading".to_string();
                        u.latest_version = Some(manifest.version.clone());
                        u.total = manifest.size;
                        u.downloaded = 0;
                        u.error = None;
                    }
                    let mut progress = |done: u64, _total: u64| {
                        let mut u = lock(&rt.update);
                        u.downloaded = done;
                    };
                    match update::stage_update(
                        &ctx,
                        &manifest,
                        &base,
                        &rt.paths.update_dir,
                        &mut progress,
                    ) {
                        Ok(StagedUpdate { plan, .. }) => {
                            let identity = plan.identity.clone();
                            let version = plan.version.clone();
                            {
                                let mut u = lock(&rt.update);
                                u.phase = "ready".to_string();
                                u.manifest = Some(manifest.clone());
                                u.ready = Some(plan);
                                u.downloaded = manifest.size;
                                u.total = manifest.size;
                                u.error = None;
                                u.checked_at = Some(now_ms());
                                u.busy = false;
                            }
                            rt.push_event(
                                "info",
                                format!("新版本 v{version} 已下载并就绪（{identity}）"),
                            );
                        }
                        Err(e) => {
                            {
                                let mut u = lock(&rt.update);
                                u.phase = "error".to_string();
                                u.error = Some(e.clone());
                                u.busy = false;
                            }
                            rt.push_event("warn", format!("更新下载失败：{e}"));
                        }
                    }
                }
                Err(e) => {
                    {
                        let mut u = lock(&rt.update);
                        u.phase = "error".to_string();
                        u.error = Some(e.clone());
                        u.checked_at = Some(now_ms());
                        u.busy = false;
                    }
                    if manual {
                        rt.push_event("warn", format!("检查更新失败：{e}"));
                    }
                }
            }
            crate::tray::refresh(&app);
        });
    }

    pub fn dismiss_update(&self) -> Result<(), String> {
        let identity = lock(&self.update)
            .ready
            .as_ref()
            .map(|p| p.identity.clone())
            .ok_or_else(|| "当前没有就绪的更新".to_string())?;
        self.mutate_settings(|s| {
            s.update_dismissed = identity;
            Ok(())
        })
    }

    fn update_plan_path(&self) -> Option<std::path::PathBuf> {
        let has_ready = lock(&self.update).ready.is_some();
        if !has_ready {
            return None;
        }
        let p = self.paths.update_dir.join("plan.json");
        if p.exists() {
            Some(p)
        } else {
            None
        }
    }

    /// 退出前收尾：定稿活动会话；若存在就绪更新，拉起更新助手。
    pub fn prepare_exit(&self, restart_update: bool) -> Result<(), String> {
        self.shutdown_service();
        if let Some(plan_path) = self.update_plan_path() {
            update::spawn_apply_helper(&plan_path, restart_update)?;
        }
        Ok(())
    }

    pub fn start_update_restart(&self) -> Result<(), String> {
        let plan_path = self
            .update_plan_path()
            .ok_or_else(|| "当前没有可应用的更新".to_string())?;
        self.shutdown_service();
        update::spawn_apply_helper(&plan_path, true)
    }
}

pub fn spawn_background(app: AppHandle, rt: Arc<Runtime>) {
    let maint_app = app.clone();
    let maint_rt = rt.clone();
    thread::Builder::new()
        .name("dashcam-maint".to_string())
        .spawn(move || loop {
            thread::sleep(Duration::from_secs(2));
            maint_rt.refresh_caches();
            crate::tray::refresh(&maint_app);
        })
        .ok();

    let upd_rt = rt.clone();
    let upd_app = app.clone();
    thread::Builder::new()
        .name("dashcam-update".to_string())
        .spawn(move || {
            thread::sleep(Duration::from_secs(15));
            upd_rt.trigger_update_check(upd_app.clone(), false);
            loop {
                thread::sleep(Duration::from_secs(12 * 3600));
                upd_rt.trigger_update_check(upd_app.clone(), false);
            }
        })
        .ok();
}

pub fn disk_low(snap: &Snapshot) -> bool {
    snap.disk_free_bytes < 2 * GB
}

pub fn update_ready_visible(snap: &Snapshot) -> bool {
    snap.update.ready_version.is_some() && !snap.update.dismissed
}
