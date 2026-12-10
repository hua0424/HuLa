use crate::common::init::{CustomInit, init_common_plugins};
#[cfg(target_os = "macos")]
use crate::desktops::common_cmd::apply_macos_traffic_lights_spacing_default;
use crate::desktops::tray::focus_primary_window;
use tauri::{Manager, Runtime, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;

pub trait DesktopCustomInit {
    fn init_webwindow_event(self) -> Self;

    fn init_window_event(self) -> Self;
}

/// 两窗模型（login + home）关闭退出判定：
/// 仅当关闭 `login` 窗口且不存在 `home` 窗口时直接退出应用；
/// 若存在 `home` 窗口，说明是登录成功切换后的正常关闭。
pub(crate) fn should_exit_on_close_requested<'a, I>(closing_label: &str, all_labels: I) -> bool
where
    I: IntoIterator<Item = &'a str>,
{
    if closing_label != "login" {
        return false;
    }
    !all_labels.into_iter().any(|label| label == "home")
}

impl<R: Runtime> CustomInit for tauri::Builder<R> {
    // 初始化插件
    fn init_plugin(self) -> Self {
        let builder = init_common_plugins(self);

        // 桌面端特有的插件
        #[cfg(desktop)]
        let builder = builder
            .plugin(tauri_plugin_autostart::init(
                MacosLauncher::LaunchAgent,
                Some(vec!["--flag1", "--flag2"]),
            ))
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cmd| {
                focus_primary_window(app);
            }))
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_updater::Builder::new().build());

        builder
    }
}

impl<R: Runtime> DesktopCustomInit for tauri::Builder<R> {
    // 初始化web窗口事件
    fn init_webwindow_event(self) -> Self {
        self.on_webview_event(|_, event| match event {
            _ => (),
        })
    }

    // 初始化系统窗口事件（收敛为 login + home 两窗，不再维护 tray/notify 隐藏逻辑）
    fn init_window_event(self) -> Self {
        self.on_window_event(|window, event: &WindowEvent| match event {
            WindowEvent::Focused(flag) => {
                #[cfg(target_os = "macos")]
                if *flag {
                    let app_handle = window.app_handle();
                    let _ = apply_macos_traffic_lights_spacing_default(window.label(), &app_handle);
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = flag;
                }
            }
            WindowEvent::CloseRequested { .. } => {
                let app_handle = window.app_handle();
                let windows = app_handle.webview_windows();
                if should_exit_on_close_requested(
                    window.label(),
                    windows.keys().map(String::as_str),
                ) {
                    app_handle.exit(0);
                }
            }
            WindowEvent::Resized(_ps) => {
                #[cfg(target_os = "macos")]
                {
                    let app_handle = window.app_handle();
                    let _ = apply_macos_traffic_lights_spacing_default(window.label(), &app_handle);
                }
            }
            _ => (),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::should_exit_on_close_requested;

    #[test]
    fn closes_app_only_when_login_closes_without_home() {
        assert!(should_exit_on_close_requested("login", ["login"]));
        assert!(!should_exit_on_close_requested("login", ["login", "home"]));
        assert!(!should_exit_on_close_requested("home", ["home"]));
    }
}
