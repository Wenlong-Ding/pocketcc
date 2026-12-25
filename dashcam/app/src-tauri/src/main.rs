#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod runtime;
mod tray;

use std::path::Path;
use std::sync::Arc;

use runtime::{Runtime, Snapshot};
use tauri::{AppHandle, Manager, State};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 3 && args[1] == "--apply-update" {
        std::process::exit(dashcam_core::update::run_apply_helper(Path::new(
            &args[2],
        )));
    }
    run();
}

fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_panel(app, None);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let rt = Runtime::new(None)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            app.manage(rt.clone());

            {
                use tauri_plugin_autostart::ManagerExt;
                let auto = if rt.settings().auto_start {
                    handle.autolaunch().enable()
                } else {
                    handle.autolaunch().disable()
                };
                if let Err(e) = auto {
                    eprintln!("[dashcam] 同步开机自启失败：{e}");
                }
            }

            if rt.settings().auto_receive {
                let _ = rt.start_service();
            }

            if let Err(e) = tray::init(&handle) {
                eprintln!("[dashcam] 初始化托盘失败：{e}");
            }
            runtime::spawn_background(handle.clone(), rt.clone());

            let autostart_launch = std::env::args().any(|a| a == "--autostart");
            if !autostart_launch {
                tray::show_panel(&handle, None);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            start_service,
            stop_service,
            restart_service,
            set_port,
            set_log_max_seg,
            set_out_dir,
            set_auto_start,
            set_auto_receive,
            open_dir,
            pick_directory,
            check_update,
            dismiss_update,
            apply_update_restart,
            quit_app,
            hide_panel
        ])
        .run(tauri::generate_context!())
        .expect("启动 Dashcam 失败");
}

#[tauri::command]
fn get_snapshot(state: State<'_, Arc<Runtime>>) -> Snapshot {
    state.snapshot()
}

#[tauri::command]
fn start_service(app: AppHandle, state: State<'_, Arc<Runtime>>) -> Result<(), String> {
    let res = state.start_service();
    tray::refresh(&app);
    res
}

#[tauri::command]
fn stop_service(app: AppHandle, state: State<'_, Arc<Runtime>>) -> Result<usize, String> {
    let n = state.stop_service();
    tray::refresh(&app);
    Ok(n)
}

#[tauri::command]
fn restart_service(app: AppHandle, state: State<'_, Arc<Runtime>>) -> Result<usize, String> {
    let res = state.restart_service();
    tray::refresh(&app);
    res
}

#[tauri::command]
fn set_port(app: AppHandle, state: State<'_, Arc<Runtime>>, port: u16) -> Result<(), String> {
    let res = state.set_port(port);
    tray::refresh(&app);
    res
}

#[tauri::command]
fn set_log_max_seg(
    app: AppHandle,
    state: State<'_, Arc<Runtime>>,
    mb: u32,
) -> Result<(), String> {
    let res = state.set_log_max_seg_mb(mb);
    tray::refresh(&app);
    res
}

#[tauri::command]
fn set_out_dir(app: AppHandle, state: State<'_, Arc<Runtime>>, dir: String) -> Result<(), String> {
    let res = state.set_out_dir(&dir);
    tray::refresh(&app);
    res
}

#[tauri::command]
fn set_auto_start(
    app: AppHandle,
    state: State<'_, Arc<Runtime>>,
    enabled: bool,
) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    let res = if enabled {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    };
    res.map_err(|e| format!("设置开机自启失败：{e}"))?;
    state.set_auto_start(enabled)?;
    tray::refresh(&app);
    Ok(enabled)
}

#[tauri::command]
fn set_auto_receive(
    app: AppHandle,
    state: State<'_, Arc<Runtime>>,
    enabled: bool,
) -> Result<bool, String> {
    state.set_auto_receive(enabled)?;
    tray::refresh(&app);
    Ok(enabled)
}

#[tauri::command]
fn open_dir(state: State<'_, Arc<Runtime>>) -> Result<(), String> {
    state.open_out_dir()
}

#[tauri::command]
async fn pick_directory(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || {
        rx.recv().ok().flatten().and_then(|fp| match fp.into_path() {
            Ok(p) => Some(p.to_string_lossy().to_string()),
            Err(_) => None,
        })
    })
    .await
    .map_err(|e| format!("选择目录失败：{e}"))?;
    Ok(picked)
}

#[tauri::command]
fn check_update(app: AppHandle, state: State<'_, Arc<Runtime>>) -> Result<(), String> {
    let rt: Arc<Runtime> = state.inner().clone();
    rt.trigger_update_check(app, true);
    Ok(())
}

#[tauri::command]
fn dismiss_update(app: AppHandle, state: State<'_, Arc<Runtime>>) -> Result<(), String> {
    let res = state.dismiss_update();
    tray::refresh(&app);
    res
}

#[tauri::command]
fn apply_update_restart(app: AppHandle, state: State<'_, Arc<Runtime>>) -> Result<(), String> {
    state.start_update_restart()?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn quit_app(app: AppHandle, state: State<'_, Arc<Runtime>>) {
    if let Err(e) = state.prepare_exit(false) {
        eprintln!("[dashcam] 准备退出失败：{e}");
    }
    app.exit(0);
}

#[tauri::command]
fn hide_panel(app: AppHandle) {
    if let Some(win) = app.get_webview_window("panel") {
        let _ = win.hide();
    }
}
