#![allow(unexpected_cfgs)]

#[cfg(target_os = "macos")]
mod macos_traffic_lights {
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::NSWindow;
    use objc2_core_foundation::{CGPoint, CGRect};
    use objc2_foundation::{
        NSNotification, NSNotificationCenter, NSNotificationName, NSObjectProtocol,
    };
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::ffi::{CStr, CString};
    use std::ptr::NonNull;
    use std::sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    };
    use std::time::Duration;
    use tauri::async_runtime::JoinHandle;
    use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

    struct TrafficLightsLiveResizeTask {
        seq: u64,
        spacing: f64,
        handle: JoinHandle<()>,
    }

    static TRAFFIC_LIGHTS_LIVE_RESIZE_TASKS: OnceLock<
        Mutex<HashMap<String, TrafficLightsLiveResizeTask>>,
    > = OnceLock::new();
    static TRAFFIC_LIGHTS_LIVE_RESIZE_SEQ: AtomicU64 = AtomicU64::new(1);

    fn traffic_lights_live_resize_tasks()
    -> &'static Mutex<HashMap<String, TrafficLightsLiveResizeTask>> {
        TRAFFIC_LIGHTS_LIVE_RESIZE_TASKS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    static TRAFFIC_LIGHTS_DESIRED_SPACING: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();

    fn traffic_lights_desired_spacing() -> &'static Mutex<HashMap<String, f64>> {
        TRAFFIC_LIGHTS_DESIRED_SPACING.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn get_desired_traffic_lights_spacing(window_label: &str) -> f64 {
        traffic_lights_desired_spacing()
            .lock()
            .ok()
            .and_then(|m| m.get(window_label).copied())
            .unwrap_or(6.0)
    }

    thread_local! {
        static TRAFFIC_LIGHTS_RESIZE_OBSERVERS: RefCell<HashMap<String, TrafficLightsResizeObserverEntry>> =
            RefCell::new(HashMap::new());
    }

    struct TrafficLightsResizeObserverEntry {
        window_ptr: usize,
        resize_observer: Retained<ProtocolObject<dyn NSObjectProtocol>>,
        move_observer: Retained<ProtocolObject<dyn NSObjectProtocol>>,
    }

    static IS_MACOS_26_OR_LATER: OnceLock<bool> = OnceLock::new();

    fn is_macos_26_or_later() -> bool {
        *IS_MACOS_26_OR_LATER.get_or_init(|| {
            let product_version = sysctl_string("kern.osproductversion");
            let product_major = product_version
                .as_deref()
                .and_then(|s| s.split('.').next())
                .and_then(|s| s.parse::<u32>().ok());

            let darwin_release = unsafe {
                let mut uts: libc::utsname = std::mem::zeroed();
                if libc::uname(&mut uts) != 0 {
                    None
                } else {
                    Some(
                        CStr::from_ptr(uts.release.as_ptr())
                            .to_string_lossy()
                            .to_string(),
                    )
                }
            };
            let darwin_major = darwin_release
                .as_deref()
                .and_then(|s| s.split('.').next())
                .and_then(|s| s.parse::<u32>().ok());

            product_major
                .map(|v| v >= 26)
                .unwrap_or_else(|| darwin_major.map(|v| v >= 25).unwrap_or(false))
        })
    }

    fn sysctl_string(name: &str) -> Option<String> {
        let name = CString::new(name).ok()?;
        let mut size: libc::size_t = 0;
        unsafe {
            if libc::sysctlbyname(
                name.as_ptr(),
                std::ptr::null_mut(),
                &mut size,
                std::ptr::null_mut(),
                0,
            ) != 0
                || size == 0
            {
                return None;
            }
        }

        let mut buf = vec![0u8; size as usize];
        unsafe {
            if libc::sysctlbyname(
                name.as_ptr(),
                buf.as_mut_ptr().cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            ) != 0
            {
                return None;
            }
        }

        if let Some(pos) = buf.iter().position(|&b| b == 0) {
            buf.truncate(pos);
        }

        String::from_utf8(buf).ok()
    }

    fn ensure_traffic_lights_resize_observer<R: Runtime>(
        handle: &AppHandle<R>,
        window_label: &str,
    ) -> Result<(), String> {
        if !is_macos_26_or_later() {
            return Ok(());
        }
        let label = window_label.to_string();
        let handle_for_main = handle.clone();

        handle
            .run_on_main_thread(move || {
                let Ok(webview_window) = get_webview_window(&handle_for_main, label.as_str())
                else {
                    return;
                };
                let Ok(ns_window) = get_nswindow_from_webview_window(&webview_window) else {
                    return;
                };
                let window_ptr = (&*ns_window as *const NSWindow) as usize;

                TRAFFIC_LIGHTS_RESIZE_OBSERVERS.with(|cell| {
                    let notification_center = NSNotificationCenter::defaultCenter();

                    {
                        let mut map = cell.borrow_mut();
                        if let Some(existing) = map.get(label.as_str()) {
                            if existing.window_ptr == window_ptr {
                                return;
                            }
                        }
                        if let Some(existing) = map.remove(label.as_str()) {
                            let _: () = unsafe {
                                objc2::msg_send![
                                    &notification_center,
                                    removeObserver: &*existing.resize_observer
                                ]
                            };
                            let _: () = unsafe {
                                objc2::msg_send![
                                    &notification_center,
                                    removeObserver: &*existing.move_observer
                                ]
                            };
                        }
                    }

                    let resize_name = NSNotificationName::from_str("NSWindowDidResizeNotification");
                    let handle_for_resize = handle_for_main.clone();
                    let label_for_resize = label.clone();
                    let resize_block =
                        RcBlock::new(move |_notification: NonNull<NSNotification>| {
                            let _ = apply_macos_traffic_lights_spacing_default(
                                label_for_resize.as_str(),
                                &handle_for_resize,
                            );
                        });

                    let resize_observer = unsafe {
                        notification_center.addObserverForName_object_queue_usingBlock(
                            Some(&*resize_name),
                            Some(&ns_window),
                            None,
                            &resize_block,
                        )
                    };

                    let move_name = NSNotificationName::from_str("NSWindowDidMoveNotification");
                    let handle_for_move = handle_for_main.clone();
                    let label_for_move = label.clone();
                    let move_block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
                        let _ = apply_macos_traffic_lights_spacing_default(
                            label_for_move.as_str(),
                            &handle_for_move,
                        );
                    });

                    let move_observer = unsafe {
                        notification_center.addObserverForName_object_queue_usingBlock(
                            Some(&*move_name),
                            Some(&ns_window),
                            None,
                            &move_block,
                        )
                    };

                    cell.borrow_mut().insert(
                        label,
                        TrafficLightsResizeObserverEntry {
                            window_ptr,
                            resize_observer,
                            move_observer,
                        },
                    );
                });
            })
            .map_err(|e| format!("Failed to run on main thread: {}", e))?;

        Ok(())
    }

    fn apply_traffic_lights_spacing(ns_window: &NSWindow, spacing: f64) -> Result<(), String> {
        use objc2_app_kit::NSWindowButton;

        let close = ns_window
            .standardWindowButton(NSWindowButton::CloseButton)
            .ok_or_else(|| "CloseButton not found".to_string())?;
        let minimize = ns_window
            .standardWindowButton(NSWindowButton::MiniaturizeButton)
            .ok_or_else(|| "MiniaturizeButton not found".to_string())?;
        let zoom = ns_window
            .standardWindowButton(NSWindowButton::ZoomButton)
            .ok_or_else(|| "ZoomButton not found".to_string())?;

        let close_frame: CGRect = unsafe { objc2::msg_send![&*close, frame] };
        let min_frame: CGRect = unsafe { objc2::msg_send![&*minimize, frame] };
        let zoom_frame: CGRect = unsafe { objc2::msg_send![&*zoom, frame] };

        let new_min_x = close_frame.origin.x + close_frame.size.width + spacing;
        let new_zoom_x = new_min_x + min_frame.size.width + spacing;

        let _: () = unsafe {
            objc2::msg_send![
                &*minimize,
                setFrameOrigin: CGPoint {
                    x: new_min_x,
                    y: min_frame.origin.y
                }
            ]
        };
        let _: () = unsafe {
            objc2::msg_send![
                &*zoom,
                setFrameOrigin: CGPoint {
                    x: new_zoom_x,
                    y: zoom_frame.origin.y
                }
            ]
        };

        Ok(())
    }

    fn traffic_lights_needs_update(ns_window: &NSWindow, spacing: f64) -> Result<bool, String> {
        use objc2_app_kit::NSWindowButton;

        let close = ns_window
            .standardWindowButton(NSWindowButton::CloseButton)
            .ok_or_else(|| "CloseButton not found".to_string())?;
        let minimize = ns_window
            .standardWindowButton(NSWindowButton::MiniaturizeButton)
            .ok_or_else(|| "MiniaturizeButton not found".to_string())?;
        let zoom = ns_window
            .standardWindowButton(NSWindowButton::ZoomButton)
            .ok_or_else(|| "ZoomButton not found".to_string())?;

        let close_frame: CGRect = unsafe { objc2::msg_send![&*close, frame] };
        let min_frame: CGRect = unsafe { objc2::msg_send![&*minimize, frame] };
        let zoom_frame: CGRect = unsafe { objc2::msg_send![&*zoom, frame] };

        let expected_min_x = close_frame.origin.x + close_frame.size.width + spacing;
        let expected_zoom_x = expected_min_x + min_frame.size.width + spacing;

        let eps = 0.5_f64;
        Ok((min_frame.origin.x - expected_min_x).abs() > eps
            || (zoom_frame.origin.x - expected_zoom_x).abs() > eps)
    }

    fn ensure_live_resize_traffic_lights_task<R: Runtime>(
        handle: &AppHandle<R>,
        window_label: &str,
        spacing: f64,
    ) -> Result<(), String> {
        let seq = TRAFFIC_LIGHTS_LIVE_RESIZE_SEQ.fetch_add(1, Ordering::SeqCst);
        let window_label = window_label.to_string();

        {
            let tasks = traffic_lights_live_resize_tasks();
            let mut pending = tasks
                .lock()
                .map_err(|_| "Failed to lock traffic lights tasks".to_string())?;

            if let Some(existing) = pending.get(&window_label) {
                if (existing.spacing - spacing).abs() < 0.001 {
                    return Ok(());
                }
            }

            if let Some(existing) = pending.remove(&window_label) {
                existing.handle.abort();
            }

            let handle_for_task = handle.clone();
            let label_for_task = Arc::new(window_label.clone());
            let label_for_cleanup = window_label.clone();
            let alive = Arc::new(AtomicBool::new(true));
            let alive_for_task = alive.clone();
            let join = tauri::async_runtime::spawn(async move {
                for _ in 0..600_u32 {
                    if !alive_for_task.load(Ordering::SeqCst) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(16)).await;

                    let handle_for_main = handle_for_task.clone();
                    let label_for_main = label_for_task.clone();
                    let alive_for_main = alive_for_task.clone();
                    let _ = handle_for_task.run_on_main_thread(move || {
                        let Some(webview_window) =
                            handle_for_main.get_webview_window(label_for_main.as_str())
                        else {
                            alive_for_main.store(false, Ordering::SeqCst);
                            return;
                        };
                        let Ok(ns_window) = get_nswindow_from_webview_window(&webview_window)
                        else {
                            alive_for_main.store(false, Ordering::SeqCst);
                            return;
                        };

                        let Ok(needs) = traffic_lights_needs_update(&ns_window, spacing) else {
                            return;
                        };
                        if needs {
                            let _ = apply_traffic_lights_spacing(&ns_window, spacing);
                        }

                        let in_live_resize: bool =
                            unsafe { objc2::msg_send![&*ns_window, inLiveResize] };
                        if !in_live_resize {
                            alive_for_main.store(false, Ordering::SeqCst);
                        }
                    });
                }

                let tasks = traffic_lights_live_resize_tasks();
                let _ = tasks.lock().map(|mut m| {
                    let is_latest = m
                        .get(&label_for_cleanup)
                        .map(|t| t.seq == seq)
                        .unwrap_or(false);
                    if is_latest {
                        m.remove(&label_for_cleanup);
                    }
                });
            });

            pending.insert(
                window_label,
                TrafficLightsLiveResizeTask {
                    seq,
                    spacing,
                    handle: join,
                },
            );
        }

        Ok(())
    }

    pub(crate) fn apply_macos_traffic_lights_spacing_default<R: Runtime>(
        window_label: &str,
        handle: &AppHandle<R>,
    ) -> Result<(), String> {
        let webview_window = get_webview_window(handle, window_label)?;
        let ns_window = get_nswindow_from_webview_window(&webview_window)?;
        let _ = ensure_traffic_lights_resize_observer(handle, window_label);
        let spacing = get_desired_traffic_lights_spacing(window_label);
        let in_live_resize: bool = unsafe { objc2::msg_send![&*ns_window, inLiveResize] };
        if in_live_resize {
            if traffic_lights_needs_update(&ns_window, spacing)? {
                let _ = apply_traffic_lights_spacing(&ns_window, spacing);
            }
            return ensure_live_resize_traffic_lights_task(handle, window_label, spacing);
        }
        if !traffic_lights_needs_update(&ns_window, spacing)? {
            return Ok(());
        }
        apply_traffic_lights_spacing(&ns_window, spacing)
    }

    fn get_webview_window<R: Runtime>(
        handle: &AppHandle<R>,
        window_label: &str,
    ) -> Result<WebviewWindow<R>, String> {
        handle
            .get_webview_window(window_label)
            .ok_or_else(|| format!("Window '{}' not found", window_label))
    }

    fn get_nswindow_from_webview_window<R: Runtime>(
        webview_window: &WebviewWindow<R>,
    ) -> Result<Retained<NSWindow>, String> {
        webview_window
            .ns_window()
            .map_err(|e| format!("Failed to get NSWindow: {}", e))
            .map(|ptr| unsafe { Retained::retain(ptr as *mut NSWindow) })?
            .ok_or_else(|| "Failed to retain NSWindow".to_string())
    }
}

#[cfg(target_os = "macos")]
pub(crate) use macos_traffic_lights::apply_macos_traffic_lights_spacing_default;
