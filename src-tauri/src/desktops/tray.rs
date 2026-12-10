use tauri::{
    Manager, Runtime,
    menu::{MenuBuilder, MenuId, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

/// 两窗收敛后，托盘激活优先级：优先 `home`，未登录时回退 `login`。
pub(crate) fn select_primary_window_label<'a, I>(labels: I) -> Option<&'a str>
where
    I: IntoIterator<Item = &'a str>,
{
    let mut has_login = false;
    for label in labels {
        if label == "home" {
            return Some("home");
        }
        if label == "login" {
            has_login = true;
        }
    }
    if has_login { Some("login") } else { None }
}

pub(crate) fn focus_primary_window<R: Runtime>(app: &tauri::AppHandle<R>) {
    let windows = app.webview_windows();
    let target_label = select_primary_window_label(windows.keys().map(String::as_str));
    if let Some(label) = target_label {
        if let Some(window) = windows.get(label) {
            if let Err(e) = window.show() {
                tracing::warn!("Failed to show window {}: {}", label, e);
            }
            if let Err(e) = window.unminimize() {
                tracing::warn!("Failed to unminimize window {}: {}", label, e);
            }
            if let Err(e) = window.set_focus() {
                tracing::warn!("Failed to set focus on window {}: {}", label, e);
            }
        }
    }
}

pub fn create_tray<R: Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<()> {
    let open_id = MenuId::new("open_home");
    let exit_id = MenuId::new("exit_app");

    let open_menu_item = MenuItem::with_id(app, open_id.clone(), "打开主面板", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let exit_menu_item = MenuItem::with_id(app, exit_id.clone(), "退出", true, None::<&str>)?;

    let tray_menu = MenuBuilder::new(app)
        .items(&[&open_menu_item, &separator, &exit_menu_item])
        .build()?;

    let default_icon = match app.default_window_icon() {
        Some(icon) => icon.clone(),
        None => {
            tracing::error!("Default window icon not found");
            return Err(tauri::Error::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "未找到默认窗口图标",
            )));
        }
    };

    let tray_handler = app.clone();
    let _ = TrayIconBuilder::with_id("tray")
        .tooltip("HuLa")
        .icon(default_icon)
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| {
            let id = event.id();
            if id == &open_id {
                focus_primary_window(app);
            } else if id == &exit_id {
                tray_handler.exit(0);
            }
        })
        .on_tray_icon_event(move |tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => {
                focus_primary_window(tray.app_handle());
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::select_primary_window_label;

    #[test]
    fn prefers_home_over_login_and_ignores_legacy_aux_labels() {
        assert_eq!(select_primary_window_label(["login", "home"]), Some("home"));
        assert_eq!(select_primary_window_label(["login"]), Some("login"));
        assert_eq!(select_primary_window_label(["tray", "notify"]), None);
        assert_eq!(select_primary_window_label([] as [&str; 0]), None);
    }
}
