// 桌面端依赖
#[cfg(desktop)]
mod desktops;
use crate::common::init::CustomInit;
#[cfg(target_os = "macos")]
use desktops::app_event;
#[cfg(desktop)]
use desktops::{init, tray};
#[cfg(desktop)]
use init::DesktopCustomInit;
use std::sync::Arc;
use tauri_plugin_fs::FsExt;

pub mod common;
pub mod diagnostics;
pub mod error;
pub mod file;
pub mod http;
pub mod network_log;
pub mod scope;
pub mod session;
pub mod storage;
pub mod utils;
#[cfg(target_os = "ios")]
mod webview_helper;
pub mod ws;

use crate::error::CommonError;

// 移动端依赖
#[cfg(mobile)]
mod mobiles;
#[cfg(mobile)]
use mobiles::splash;

#[derive(Debug)]
pub struct AppData {
    /// V2 独立会话与隔离 SQLite/WS 管理器
    pub v2_session: Arc<session::V2SessionManager>,
}

#[cfg(desktop)]
use tauri::Listener;
use tauri::{AppHandle, Manager};

pub(crate) fn ensure_startup_dirs(dirs: &[std::path::PathBuf]) -> Result<(), String> {
    for dir in dirs {
        if dir.as_os_str().is_empty() {
            continue;
        }
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("failed to create startup directory: {e}"))?;
    }
    Ok(())
}

fn ensure_env_startup_dirs() {
    let mut dirs = Vec::new();
    for key in [
        "HULA_V2_DATA_DIR",
        "WEBVIEW2_USER_DATA_FOLDER",
        "APPDATA",
        "LOCALAPPDATA",
    ] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                dirs.push(std::path::PathBuf::from(trimmed));
            }
        }
    }
    if let Err(err) = ensure_startup_dirs(&dirs) {
        eprintln!("[HuLa][STARTUP_WARN] {err}");
    }
}

fn report_startup_error(stage: &str, err: &str, fallback_dir: Option<&std::path::Path>) {
    let line = format!("[HuLa][STARTUP_ERROR] stage={stage} err={err}");
    eprintln!("{line}");
    tracing::error!(stage = stage, error = %err, "[HuLa][STARTUP_ERROR]");
    if let Some(dir) = fallback_dir {
        let _ = std::fs::create_dir_all(dir);
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("startup-error.log"))
        {
            use std::io::Write;
            let _ = writeln!(file, "{} {line}", chrono::Utc::now().to_rfc3339());
        }
    }
}

pub fn run() {
    ensure_env_startup_dirs();
    #[cfg(desktop)]
    {
        if let Err(e) = setup_desktop() {
            let fallback = std::env::var("HULA_V2_DATA_DIR")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(std::path::PathBuf::from);
            report_startup_error("setup_desktop", &e.to_string(), fallback.as_deref());
            std::process::exit(1);
        }
    }
    #[cfg(mobile)]
    {
        setup_mobile();
    }
}

#[cfg(desktop)]
fn setup_desktop() -> Result<(), CommonError> {
    tauri::Builder::default()
        .init_plugin()
        .init_webwindow_event()
        .init_window_event()
        .setup(move |app| {
            common_setup(app.handle().clone())?;
            Ok(())
        })
        .invoke_handler(get_invoke_handlers())
        .build(tauri::generate_context!())
        .map_err(|e| {
            CommonError::RequestError(format!("Failed to build tauri application: {}", e))
        })?
        .run(|app_handle, event| {
            #[cfg(target_os = "macos")]
            app_event::handle_app_event(&app_handle, event);
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (app_handle, event);
            }
        });
    Ok(())
}

#[cfg(desktop)]
pub(crate) fn should_destroy_window_on_logout(label: &str) -> bool {
    label != "login"
}

/// 并发登出保护：只有当 `login` 窗口已存在时才销毁非 `login` 窗口，避免出现 0 窗进程退出。
#[cfg(desktop)]
pub(crate) fn plan_logout_window_closures<'a, I>(all_labels: I) -> Vec<&'a str>
where
    I: IntoIterator<Item = &'a str>,
{
    let labels: Vec<&'a str> = all_labels.into_iter().collect();
    if !labels.iter().any(|label| *label == "login") {
        return Vec::new();
    }
    labels
        .into_iter()
        .filter(|label| should_destroy_window_on_logout(label))
        .collect()
}

/// 处理退出登录时的窗口管理逻辑（Windows 两窗模型：先失效 V2 会话代次，确认 login 就绪可见后再销毁 home 及任何其他非 login 窗口）
#[cfg(desktop)]
pub async fn handle_logout_windows(app_handle: &tauri::AppHandle) {
    tracing::info!("[LOGOUT] Starting two-window logout cleanup");

    if let Some(app_data) = app_handle.try_state::<AppData>() {
        // 幂等兜底：仅当仍有未释放的活跃 V2 会话时才失效，绝不对已失效会话重复递增 epoch
        app_data.v2_session.invalidate(Some(app_handle)).await;
    }

    let all_windows = app_handle.webview_windows();
    tracing::info!("[LOGOUT] Found {} windows", all_windows.len());

    let labels_to_close: Vec<String> =
        plan_logout_window_closures(all_windows.keys().map(String::as_str))
            .into_iter()
            .map(String::from)
            .collect();

    if let Some(login_window) = all_windows.get("login") {
        let _ = login_window.unminimize();
        let _ = login_window.show();
        let _ = login_window.set_focus();
    } else {
        tracing::warn!(
            "[LOGOUT] Login window is not ready yet; skipping destructive close to avoid 0-window exit"
        );
        return;
    }

    for label in labels_to_close {
        if let Some(window) = all_windows.get(&label) {
            tracing::info!("[LOGOUT] Closing window: {}", label);
            let _ = window.hide();

            match window.destroy() {
                Ok(_) => {
                    tracing::info!("[LOGOUT] Successfully closed window: {}", label);
                }
                Err(error) => {
                    if app_handle.get_webview_window(&label).is_none() {
                        tracing::info!(
                            "[LOGOUT] Window {} no longer exists, skipping closure",
                            label
                        );
                    } else {
                        tracing::warn!(
                            "[LOGOUT] Warning when closing window {}: {} (this is usually normal)",
                            label,
                            error
                        );
                    }
                }
            }
        }
    }

    tracing::info!("[LOGOUT] Logout completed - only login window remains");
}

#[cfg(all(test, desktop))]
mod logout_window_tests {
    use super::{plan_logout_window_closures, should_destroy_window_on_logout};

    #[test]
    fn logout_keeps_only_login_and_destroys_home_and_any_legacy_windows() {
        assert!(!should_destroy_window_on_logout("login"));
        assert!(should_destroy_window_on_logout("home"));
        assert!(should_destroy_window_on_logout("tray"));
        assert!(should_destroy_window_on_logout("capture"));
        assert!(should_destroy_window_on_logout("checkupdate"));
    }

    #[test]
    fn logout_plan_requires_login_window_before_destroying_home() {
        assert_eq!(plan_logout_window_closures(["login", "home"]), vec!["home"]);
        assert!(plan_logout_window_closures(["home"]).is_empty());
        assert!(plan_logout_window_closures(["login"]).is_empty());
    }

    #[test]
    fn ensure_startup_dirs_creates_nested_uncreated_isolated_directories() {
        let root = std::env::temp_dir().join(format!("hula_startup_dirs_{}", uuid::Uuid::new_v4()));
        let v2_dir = root.join("nested_a").join("v2_data");
        let log_dir = root.join("nested_b").join("logs");
        let wv2_dir = root.join("nested_c").join("webview2");
        assert!(!v2_dir.exists());
        assert!(!log_dir.exists());
        assert!(!wv2_dir.exists());

        super::ensure_startup_dirs(&[v2_dir.clone(), log_dir.clone(), wv2_dir.clone()]).unwrap();
        assert!(v2_dir.is_dir());
        assert!(log_dir.is_dir());
        assert!(wv2_dir.is_dir());

        let _ = std::fs::remove_dir_all(&root);
    }
}

// 设置登出事件监听器
#[cfg(desktop)]
fn setup_logout_listener(app_handle: tauri::AppHandle) {
    let app_handle_clone = app_handle.clone();
    app_handle.listen("logout", move |_event| {
        let app_handle = app_handle_clone.clone();
        tauri::async_runtime::spawn(async move {
            handle_logout_windows(&app_handle).await;
        });
    });
}

#[cfg(mobile)]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
fn setup_mobile() {
    splash::show();

    if let Err(e) = tauri::Builder::default()
        .init_plugin()
        .setup(move |app| {
            let app_handle = app.handle().clone();
            #[cfg(target_os = "ios")]
            {
                if let Some(webview_window) = app_handle.get_webview_window("mobile-home") {
                    webview_helper::initialize_keyboard_adjustment(&webview_window);
                } else {
                    tracing::warn!("Mobile home webview window not found during setup");
                }
            }
            common_setup(app_handle)?;
            splash::hide();
            tracing::info!("Mobile application setup completed successfully");
            Ok(())
        })
        .invoke_handler(get_invoke_handlers())
        .run(tauri::generate_context!())
    {
        tracing::log::error!("Failed to run mobile application: {}", e);
        std::process::exit(1);
    }
}

// 公共的 setup 函数
fn common_setup(app_handle: AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // 启动初始化最前段自动创建 app_data_dir / app_log_dir / HULA_V2_DATA_DIR，避免未预建隔离目录导致首启退出
    let mut startup_dirs = Vec::new();
    let mut fallback_log_dir: Option<std::path::PathBuf> = None;
    if let Ok(app_data_dir) = app_handle.path().app_data_dir() {
        startup_dirs.push(app_data_dir);
    }
    if let Ok(app_log_dir) = app_handle.path().app_log_dir() {
        fallback_log_dir = Some(app_log_dir.clone());
        startup_dirs.push(app_log_dir);
    }
    if let Ok(v2_root) = scope::resolve_v2_data_root(&app_handle) {
        if fallback_log_dir.is_none() {
            fallback_log_dir = Some(v2_root.clone());
        }
        startup_dirs.push(v2_root);
    }
    if let Err(err) = ensure_startup_dirs(&startup_dirs) {
        report_startup_error("ensure_startup_dirs", &err, fallback_log_dir.as_deref());
    }

    // 初始化 V2 network.log 写入目录（与 tauri-plugin-log 的 LogDir 同目录），供 V2 HTTP 日志与测试断言。
    match app_handle.path().app_log_dir() {
        Ok(log_dir) => {
            if let Err(create_err) = std::fs::create_dir_all(&log_dir) {
                tracing::warn!(
                    "Failed to create app_log_dir for network.log: {}",
                    create_err
                );
            }
            network_log::init_network_log_dir(log_dir);
        }
        Err(e) => {
            tracing::warn!("Failed to resolve app_log_dir for network.log: {}", e);
        }
    }

    let scope = app_handle.fs_scope();
    if let Err(e) = scope.allow_directory("configuration", false) {
        tracing::warn!("Failed to allow configuration directory: {}", e);
    }

    #[cfg(desktop)]
    setup_logout_listener(app_handle.clone());

    let v2_session = Arc::new(
        session::V2SessionManager::new()
            .map_err(|e| format!("Failed to initialize V2SessionManager: {e}"))?,
    );
    app_handle.manage(AppData { v2_session });

    #[cfg(desktop)]
    if let Err(e) = tray::create_tray(&app_handle) {
        tracing::warn!("Failed to create tray icon, continuing without system tray: {e}");
    }
    Ok(())
}

// 公共的命令处理器函数（仅保留 V2 原生五端口与隔离存储命令）
fn get_invoke_handlers() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static
{
    tauri::generate_handler![
        // aichat V2 原生五端口与隔离存储命令
        session::v2_session_activate,
        session::v2_session_invalidate,
        session::v2_session_get_state,
        session::v2_session_get_access_token,
        http::v2_http_request,
        ws::v2_ws_connect,
        ws::v2_ws_disconnect,
        ws::v2_ws_send,
        ws::v2_ws_get_state,
        storage::v2_storage_upsert_rooms,
        storage::v2_storage_list_rooms,
        storage::v2_storage_delete_room,
        storage::v2_storage_upsert_messages,
        storage::v2_storage_list_room_messages,
        storage::v2_storage_delete_room_messages_up_to_seq,
        storage::v2_storage_put_outbox_item,
        storage::v2_storage_remove_outbox_item,
        storage::v2_storage_list_outbox_items,
        storage::v2_storage_upsert_contacts,
        storage::v2_storage_list_contacts,
        storage::v2_storage_delete_contact,
        storage::v2_storage_replace_contacts,
        storage::v2_storage_upsert_read_position,
        storage::v2_storage_get_read_position,
        storage::v2_storage_list_read_positions,
        storage::v2_storage_upsert_attachment_meta,
        storage::v2_storage_get_attachment_meta,
        storage::v2_storage_get_meta,
        storage::v2_storage_set_meta,
        storage::v2_storage_delete_meta,
        file::v2_upload_multipart,
        file::v2_upload_presigned_put,
        file::v2_download_attachment,
        file::v2_cancel_transfer,
        file::v2_prepare_tmp_file_path,
        file::v2_cleanup_tmp_file,
        file::v2_resolve_local_attachment_path,
        file::v2_open_local_attachment,
        file::v2_get_account_paths,
        #[cfg(debug_assertions)]
        diagnostics::v2_diagnostics_run_isolation_smoke,
    ]
}
