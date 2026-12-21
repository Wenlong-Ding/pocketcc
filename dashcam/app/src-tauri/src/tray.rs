use std::sync::{Arc, Mutex, OnceLock};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};

use crate::runtime::{disk_low, update_ready_visible, Runtime, Snapshot};

const TRAY_ID: &str = "dashcam-tray";
const PANEL_WIDTH: f64 = 392.0;
const PANEL_HEIGHT: f64 = 640.0;
const PANEL_GAP: f64 = 8.0;
const ICON_OK: &[u8] = include_bytes!("../icons/tray-ok.png");
const ICON_WARN: &[u8] = include_bytes!("../icons/tray-warn.png");
const ICON_BAD: &[u8] = include_bytes!("../icons/tray-bad.png");
const ICON_OFF: &[u8] = include_bytes!("../icons/tray-off.png");
const ICON_BUSY: &[u8] = include_bytes!("../icons/tray-busy.png");

fn icon_for(tone: &str) -> &'static [u8] {
    match tone {
        "ok" => ICON_OK,
        "warn" => ICON_WARN,
        "bad" => ICON_BAD,
        "busy" => ICON_BUSY,
        _ => ICON_OFF,
    }
}

fn fmt_disk(bytes: u64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    if bytes == 0 {
        return "未知".to_string();
    }
    format!("{:.1} GB", bytes as f64 / GB)
}

fn summary(snap: &Snapshot) -> (String, String) {
    match snap.service.as_str() {
        "starting" => (
            "busy".to_string(),
            format!("Dashcam · 启动中\n127.0.0.1:{}", snap.port),
        ),
        "restarting" => (
            "busy".to_string(),
            format!("Dashcam · 重启中\n127.0.0.1:{}", snap.port),
        ),
        "stopping" => (
            "busy".to_string(),
            "Dashcam · 停止中\n正在定稿活动会话".to_string(),
        ),
        "running" => {
            if disk_low(snap) {
                (
                    "warn".to_string(),
                    format!(
                        "Dashcam · 需要留意\n127.0.0.1:{} · 磁盘可用 {}",
                        snap.port,
                        fmt_disk(snap.disk_free_bytes)
                    ),
                )
            } else if update_ready_visible(snap) {
                (
                    "warn".to_string(),
                    format!(
                        "Dashcam · 有可用更新\n新版本 v{} 已就绪",
                        snap.update.ready_version.clone().unwrap_or_default()
                    ),
                )
            } else {
                let n = snap.sessions.len();
                let sess = if n > 0 {
                    format!("{n} 个会话录制中")
                } else {
                    "暂无录制会话".to_string()
                };
                (
                    "ok".to_string(),
                    format!("Dashcam · 运行中\n127.0.0.1:{} · {sess}", snap.port),
                )
            }
        }
        "failed" => {
            let detail = match snap.last_error.as_deref() {
                Some(err) if err.contains("端口") => format!("端口 {} 已被占用", snap.port),
                Some(err) => err.to_string(),
                None => "点击打开面板查看原因".to_string(),
            };
            (
                "bad".to_string(),
                format!("Dashcam · 启动失败\n{detail}"),
            )
        }
        _ => (
            "off".to_string(),
            "Dashcam · 已停止\n点击打开面板并启动服务".to_string(),
        ),
    }
}

fn build_menu(app: &AppHandle, snap: &Snapshot) -> tauri::Result<Menu<tauri::Wry>> {
    let busy = matches!(
        snap.service.as_str(),
        "starting" | "restarting" | "stopping"
    );
    let running = snap.service == "running";
    let toggle_label = if busy {
        "处理中…"
    } else if running {
        "停止服务"
    } else if snap.service == "failed" {
        "重试启动"
    } else {
        "启动服务"
    };
    let open_item = MenuItem::with_id(app, "tray-open", "打开 Dashcam", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let toggle_item =
        MenuItem::with_id(app, "tray-toggle", toggle_label, !busy, None::<&str>)?;
    let restart_item = MenuItem::with_id(
        app,
        "tray-restart",
        "重启服务",
        running && !busy,
        None::<&str>,
    )?;
    let dir_item =
        MenuItem::with_id(app, "tray-open-dir", "打开数据目录", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(
        app,
        "tray-quit",
        "退出 Dashcam",
        !busy,
        None::<&str>,
    )?;
    Menu::with_items(
        app,
        &[
            &open_item,
            &sep1,
            &toggle_item,
            &restart_item,
            &dir_item,
            &sep2,
            &quit_item,
        ],
    )
}

fn menu_key(snap: &Snapshot) -> String {
    let running = snap.service == "running";
    let busy = matches!(
        snap.service.as_str(),
        "starting" | "restarting" | "stopping"
    );
    format!(
        "{}|{}|{}|{}|{}",
        snap.service,
        running,
        busy,
        snap.update.ready_version.clone().unwrap_or_default(),
        snap.update.dismissed
    )
}

static LAST_MENU_KEY: OnceLock<Mutex<String>> = OnceLock::new();

pub fn init(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let rt = app.state::<Arc<Runtime>>();
    let snap = rt.snapshot();
    let (tone, tip) = summary(&snap);
    let icon = tauri::image::Image::from_bytes(icon_for(&tone))?;
    let menu = build_menu(app, &snap)?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(&tip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "tray-open" => show_panel(app, None),
                "tray-toggle" => {
                    show_panel(app, None);
                    let _ = app.emit("tray-action", "toggle");
                }
                "tray-restart" => {
                    show_panel(app, None);
                    let _ = app.emit("tray-action", "restart");
                }
                "tray-open-dir" => {
                    let rt = app.state::<Arc<Runtime>>();
                    let _ = rt.open_out_dir();
                }
                "tray-quit" => {
                    show_panel(app, None);
                    let _ = app.emit("tray-action", "quit");
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event
            {
                toggle_panel(tray.app_handle(), Some(position));
            }
        })
        .build(app)?;
    if let Some(mut m) = LAST_MENU_KEY
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .ok()
    {
        *m = menu_key(&snap);
    }
    Ok(())
}

pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let rt = app.state::<Arc<Runtime>>();
    let snap = rt.snapshot();
    let (tone, tip) = summary(&snap);
    if let Ok(img) = tauri::image::Image::from_bytes(icon_for(&tone)) {
        let _ = tray.set_icon(Some(img));
    }
    let _ = tray.set_tooltip(Some(tip));
    let key = menu_key(&snap);
    let changed = {
        let last = LAST_MENU_KEY.get_or_init(|| Mutex::new(String::new()));
        let mut guard = last.lock().unwrap_or_else(|e| e.into_inner());
        if *guard != key {
            *guard = key;
            true
        } else {
            false
        }
    };
    if changed {
        if let Ok(menu) = build_menu(app, &snap) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

pub fn toggle_panel(app: &AppHandle, click: Option<PhysicalPosition<f64>>) {
    let Some(win) = app.get_webview_window("panel") else {
        return;
    };
    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
    } else {
        show_panel(app, click);
    }
}

pub fn show_panel(app: &AppHandle, click: Option<PhysicalPosition<f64>>) {
    let Some(win) = app.get_webview_window("panel") else {
        return;
    };
    position_window(&win, click);
    let _ = win.show();
    let _ = win.set_focus();
    let _ = win.emit("panel-shown", ());
}

fn position_window(win: &tauri::WebviewWindow, click: Option<PhysicalPosition<f64>>) {
    let monitor = click
        .and_then(|p| win.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| win.current_monitor().ok().flatten())
        .or_else(|| win.primary_monitor().ok().flatten());
    let (wx, wy, ww, wh) = match monitor.as_ref() {
        Some(m) => {
            let wa = m.work_area();
            if wa.size.width > 0 && wa.size.height > 0 {
                (
                    wa.position.x as f64,
                    wa.position.y as f64,
                    wa.size.width as f64,
                    wa.size.height as f64,
                )
            } else {
                let pos = m.position();
                let size = m.size();
                (
                    pos.x as f64,
                    pos.y as f64,
                    size.width as f64,
                    size.height as f64,
                )
            }
        }
        None => (0.0, 0.0, 1920.0, 1080.0),
    };
    let scale = monitor
        .as_ref()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };

    let w = (PANEL_WIDTH * scale).round().max(1.0);
    let available_h = (wh - PANEL_GAP * 2.0).max(1.0);
    let h = (PANEL_HEIGHT * scale).min(available_h).round().max(1.0);
    let _ = win.set_size(PhysicalSize::new(w as u32, h as u32));

    let min_x = wx + PANEL_GAP;
    let max_x = (wx + ww - w - PANEL_GAP).max(min_x);
    let min_y = wy + PANEL_GAP;
    let max_y = (wy + wh - h - PANEL_GAP).max(min_y);
    let (x, y) = match click {
        Some(p) => {
            let x = (p.x - w + 20.0).clamp(min_x, max_x);
            let top_half = p.y < wy + wh / 2.0;
            let y_raw = if top_half { p.y + 16.0 } else { p.y - h - 12.0 };
            (x, y_raw.clamp(min_y, max_y))
        }
        None => {
            let x = wx + ww - w - PANEL_GAP;
            let y = if cfg!(target_os = "macos") {
                wy + PANEL_GAP
            } else {
                wy + wh - h - PANEL_GAP
            };
            (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
        }
    };
    let _ = win.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}
