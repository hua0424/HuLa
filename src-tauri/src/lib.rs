// 桌面端依赖
#[cfg(desktop)]
mod desktops;
use crate::common::files_meta::get_files_meta;
use crate::common::init::CustomInit;
#[cfg(target_os = "windows")]
use common_cmd::get_windows_scale_info;
#[cfg(desktop)]
use common_cmd::{audio, default_window_icon, screenshot, set_height};
#[cfg(target_os = "macos")]
use common_cmd::{
    hide_title_bar_buttons, set_macos_traffic_lights_spacing, set_window_level_above_menubar,
    set_window_movable, show_title_bar_buttons,
};
#[cfg(target_os = "macos")]
use desktops::app_event;
#[cfg(desktop)]
use desktops::window_payload::{get_window_payload, push_window_payload};
#[cfg(desktop)]
use desktops::{common_cmd, directory_scanner, init, tray, video_thumbnail::get_video_thumbnail};
#[cfg(desktop)]
use directory_scanner::{cancel_directory_scan, get_directory_usage_info_with_progress};
#[cfg(desktop)]
use init::DesktopCustomInit;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri_plugin_fs::FsExt;
pub mod command;
pub mod common;
pub mod configuration;
pub mod error;
mod im_request_client;
pub mod pojo;
pub mod repository;
pub mod session;
pub mod timeout_config;
pub mod utils;
pub mod v2;
mod vo;
pub mod websocket;
#[cfg(target_os = "ios")]
mod webview_helper;

use crate::command::app_state_command::is_app_state_ready;
use crate::command::request_command::{im_request_command, im_sync_request_command, login_command};
use crate::command::room_member_command::{
    cursor_page_room_members, get_room_members, page_room, update_my_room_info,
};
use crate::command::setting_command::{get_settings, update_settings};
use crate::command::user_command::remove_tokens;
use crate::configuration::{Settings, get_configuration};
use crate::error::CommonError;
use serde::{Deserialize, Serialize};

// 移动端依赖
#[cfg(mobile)]
mod mobiles;
#[cfg(target_os = "ios")]
use mobiles::ios::badge::{request_ios_badge_authorization, set_ios_badge};
#[cfg(mobile)]
use mobiles::splash;

#[derive(Debug)]
pub struct AppData {
    user_info: Arc<Mutex<UserInfo>>,
    pub rc: Arc<Mutex<im_request_client::ImRequestClient>>,
    pub config: Arc<Mutex<Settings>>,
    frontend_task: Mutex<bool>,
    backend_task: Mutex<bool>,
    /// 限制对 SQLite 的写入并发，避免 database is locked
    pub session: Arc<session::SessionStore>,
    /// V2 独立会话与隔离 SQLite/WS 管理器（与旧 SessionStore 隔离）
    pub v2_session: Arc<v2::session::V2SessionManager>,
}

pub(crate) static APP_STATE_READY: AtomicBool = AtomicBool::new(false);

use crate::command::chat_history_command::query_chat_history;
use crate::command::contact_command::{hide_contact_command, list_contacts_command};
use crate::command::database_command::switch_user_database;
use crate::command::file_manager_command::{
    debug_message_stats, get_navigation_items, query_files,
};
use crate::command::message_command::{
    calibrate_window, delete_message, delete_room_messages, page_msg, save_msg, send_msg,
    sync_messages, update_message_recall_status,
};
use crate::command::message_mark_command::save_message_mark;
use crate::command::oauth_command::OauthServerState;
use crate::command::oauth_command::start_oauth_server;

#[cfg(desktop)]
use tauri::Listener;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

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
    // 创建一个缓存实例
    // let cache: Cache<String, String> = Cache::builder()
    //     // Time to idle (TTI):  30 minutes
    //     .time_to_idle(Duration::from_secs(30 * 60))
    //     // Create the cache.
    //     .build();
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

// 异步初始化应用数据
async fn initialize_app_data(
    app_handle: tauri::AppHandle,
) -> Result<
    (
        Arc<Mutex<UserInfo>>,
        Arc<Mutex<im_request_client::ImRequestClient>>,
        Arc<Mutex<Settings>>,
    ),
    CommonError,
> {
    // 加载配置
    let configuration =
        Arc::new(Mutex::new(get_configuration(&app_handle).map_err(|e| {
            anyhow::anyhow!("Failed to load configuration: {}", e)
        })?));

    // No unauthenticated operation needs a database: do not open or migrate legacy default/UID files.

    // 初始化 network.log 的写入目录（与 tauri-plugin-log 的 LogDir 同目录），
    // 供 im_request_client 记录后端 HTTP 调用，便于测试断言。失败时不阻断启动。
    match app_handle.path().app_log_dir() {
        Ok(log_dir) => {
            if let Err(create_err) = std::fs::create_dir_all(&log_dir) {
                tracing::warn!(
                    "Failed to create app_log_dir for network.log: {}",
                    create_err
                );
            }
            im_request_client::init_network_log_dir(log_dir);
        }
        Err(e) => {
            tracing::warn!("Failed to resolve app_log_dir for network.log: {}", e);
        }
    }

    let rc: im_request_client::ImRequestClient = im_request_client::ImRequestClient::new(
        configuration.lock().await.backend.base_url.clone(),
    )
    .map_err(|e| anyhow::anyhow!("Failed to create request client: {}", e))?;

    // 创建用户信息
    let user_info = UserInfo {
        token: Default::default(),
        refresh_token: Default::default(),
        uid: Default::default(),
    };
    let user_info = Arc::new(Mutex::new(user_info));

    Ok((user_info, Arc::new(Mutex::new(rc)), configuration))
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UserInfo {
    pub token: String,
    pub refresh_token: String,
    pub uid: String,
}

pub async fn build_request_client() -> Result<reqwest::Client, CommonError> {
    let client = reqwest::Client::builder()
        .build()
        .map_err(|e| anyhow::anyhow!("Reqwest client error: {}", e))?;
    Ok(client)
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
    // 创建一个缓存实例
    // let cache: Cache<String, String> = Cache::builder()
    //     // Time to idle (TTI):  30 minutes
    //     .time_to_idle(Duration::from_secs(30 * 60))
    //     // Create the cache.
    //     .build();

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
    if let Ok(v2_root) = v2::scope::resolve_v2_data_root(&app_handle) {
        if fallback_log_dir.is_none() {
            fallback_log_dir = Some(v2_root.clone());
        }
        startup_dirs.push(v2_root);
    }
    if let Err(err) = ensure_startup_dirs(&startup_dirs) {
        report_startup_error("ensure_startup_dirs", &err, fallback_log_dir.as_deref());
    }

    let scope = app_handle.fs_scope();
    if let Err(e) = scope.allow_directory("configuration", false) {
        tracing::warn!("Failed to allow configuration directory: {}", e);
    }

    #[cfg(desktop)]
    setup_logout_listener(app_handle.clone());

    // 异步初始化应用数据，避免阻塞主线程
    match tauri::async_runtime::block_on(initialize_app_data(app_handle.clone())) {
        Ok((user_info, rc, settings)) => {
            let write_lock = Arc::new(Mutex::new(()));
            let session = Arc::new(session::SessionStore::new(write_lock.clone()));
            let mut session_changes = session.subscribe();
            let event_handle = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                while session_changes.changed().await.is_ok() {
                    let identity = session_changes.borrow_and_update().clone();
                    let _ = event_handle.emit("session-binding-changed", identity);
                }
            });
            let v2_session = Arc::new(
                v2::session::V2SessionManager::new()
                    .map_err(|e| format!("Failed to initialize V2SessionManager: {e}"))?,
            );
            // 使用 manage 方法在运行时添加状态
            app_handle.manage(AppData {
                user_info: user_info.clone(),
                rc: rc,
                config: settings,
                frontend_task: Mutex::new(false),
                // 后端任务默认完成
                backend_task: Mutex::new(true),
                session,
                v2_session,
            });
            app_handle.manage(OauthServerState::default());
            APP_STATE_READY.store(true, Ordering::SeqCst);
            if let Err(e) = app_handle.emit("app-state-ready", ()) {
                tracing::warn!("Failed to emit app-state-ready event: {}", e);
            }
        }
        Err(e) => {
            let msg = format!("Failed to initialize app data: {e}");
            report_startup_error("initialize_app_data", &msg, fallback_log_dir.as_deref());
            return Err(msg.into());
        }
    }

    #[cfg(desktop)]
    if let Err(e) = tray::create_tray(&app_handle) {
        tracing::warn!("Failed to create tray icon, continuing without system tray: {e}");
    }
    Ok(())
}

// 公共的命令处理器函数
fn get_invoke_handlers() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static
{
    use crate::command::markdown_command::{get_readme_html, parse_markdown};
    #[cfg(mobile)]
    use crate::command::set_complete;
    use crate::command::upload_command::{qiniu_upload_resumable, upload_file_put};
    use crate::command::user_command::{
        get_user_tokens, save_user_info, update_token, update_user_last_opt_time,
    };
    #[cfg(target_os = "ios")]
    use crate::mobiles::keyboard::set_webview_keyboard_adjustment;
    #[cfg(mobile)]
    use crate::mobiles::splash::hide_splash_screen;
    use crate::websocket::commands::{
        ws_disconnect, ws_force_reconnect, ws_get_app_background_state, ws_get_health,
        ws_get_state, ws_init_connection, ws_is_connected, ws_send_message,
        ws_set_app_background_state, ws_update_config,
    };

    tauri::generate_handler![
        // 桌面端特定命令
        #[cfg(desktop)]
        default_window_icon,
        #[cfg(desktop)]
        screenshot,
        #[cfg(desktop)]
        audio,
        #[cfg(desktop)]
        set_height,
        #[cfg(desktop)]
        get_video_thumbnail,
        #[cfg(target_os = "macos")]
        hide_title_bar_buttons,
        #[cfg(target_os = "macos")]
        show_title_bar_buttons,
        #[cfg(target_os = "macos")]
        set_macos_traffic_lights_spacing,
        #[cfg(target_os = "macos")]
        set_window_level_above_menubar,
        #[cfg(target_os = "macos")]
        set_window_movable,
        #[cfg(desktop)]
        push_window_payload,
        #[cfg(desktop)]
        get_window_payload,
        get_files_meta,
        #[cfg(desktop)]
        get_directory_usage_info_with_progress,
        #[cfg(desktop)]
        cancel_directory_scan,
        #[cfg(target_os = "windows")]
        get_windows_scale_info,
        // 通用命令（桌面端和移动端都支持）
        save_user_info,
        get_user_tokens,
        update_token,
        remove_tokens,
        update_user_last_opt_time,
        page_room,
        get_room_members,
        update_my_room_info,
        cursor_page_room_members,
        list_contacts_command,
        hide_contact_command,
        page_msg,
        sync_messages,
        calibrate_window,
        send_msg,
        save_msg,
        delete_message,
        delete_room_messages,
        update_message_recall_status,
        save_message_mark,
        // 聊天历史相关命令
        query_chat_history,
        // 文件管理相关命令
        query_files,
        get_navigation_items,
        debug_message_stats,
        // WebSocket 相关命令
        ws_init_connection,
        ws_disconnect,
        ws_send_message,
        ws_get_state,
        ws_get_health,
        ws_force_reconnect,
        ws_update_config,
        ws_is_connected,
        ws_set_app_background_state,
        ws_get_app_background_state,
        login_command,
        im_request_command,
        im_sync_request_command,
        get_settings,
        update_settings,
        // OAuth
        start_oauth_server,
        // Markdown 相关命令
        parse_markdown,
        get_readme_html,
        upload_file_put,
        qiniu_upload_resumable,
        #[cfg(mobile)]
        set_complete,
        #[cfg(mobile)]
        hide_splash_screen,
        #[cfg(target_os = "ios")]
        set_ios_badge,
        #[cfg(target_os = "ios")]
        request_ios_badge_authorization,
        #[cfg(target_os = "ios")]
        set_webview_keyboard_adjustment,
        is_app_state_ready,
        switch_user_database,
        command::database_command::get_session_binding,
        command::local_cache_command::read_thinking_cache,
        command::local_cache_command::cache_thinking_metadata,
        command::local_cache_command::cache_thinking_body,
        command::local_cache_command::read_local_snapshot,
        command::local_cache_command::cache_local_snapshot,
        // aichat V2 原生五端口与隔离存储命令
        v2::session::v2_session_activate,
        v2::session::v2_session_invalidate,
        v2::session::v2_session_get_state,
        v2::session::v2_session_get_access_token,
        v2::http::v2_http_request,
        v2::ws::v2_ws_connect,
        v2::ws::v2_ws_disconnect,
        v2::ws::v2_ws_send,
        v2::ws::v2_ws_get_state,
        v2::storage::v2_storage_upsert_rooms,
        v2::storage::v2_storage_list_rooms,
        v2::storage::v2_storage_delete_room,
        v2::storage::v2_storage_upsert_messages,
        v2::storage::v2_storage_list_room_messages,
        v2::storage::v2_storage_delete_room_messages_up_to_seq,
        v2::storage::v2_storage_put_outbox_item,
        v2::storage::v2_storage_remove_outbox_item,
        v2::storage::v2_storage_list_outbox_items,
        v2::storage::v2_storage_upsert_contacts,
        v2::storage::v2_storage_list_contacts,
        v2::storage::v2_storage_delete_contact,
        v2::storage::v2_storage_replace_contacts,
        v2::storage::v2_storage_upsert_read_position,
        v2::storage::v2_storage_get_read_position,
        v2::storage::v2_storage_upsert_attachment_meta,
        v2::storage::v2_storage_get_attachment_meta,
        v2::storage::v2_storage_get_meta,
        v2::storage::v2_storage_set_meta,
        v2::storage::v2_storage_delete_meta,
        v2::file::v2_upload_multipart,
        v2::file::v2_download_attachment,
        v2::file::v2_cancel_transfer,
        v2::file::v2_prepare_tmp_file_path,
        v2::file::v2_cleanup_tmp_file,
        v2::file::v2_resolve_local_attachment_path,
        v2::file::v2_open_local_attachment,
        v2::file::v2_get_account_paths,
        #[cfg(debug_assertions)]
        v2::diagnostics::v2_diagnostics_run_isolation_smoke,
    ]
}
