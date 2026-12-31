#[cfg(target_os = "android")]
mod platform {
    use jni::{JavaVM, objects::JObject};

    fn invoke(method: &str) -> Result<(), jni::errors::Error> {
        let ctx = ndk_context::android_context();
        let vm = unsafe { JavaVM::from_raw(ctx.vm().cast()) }?;
        let mut env = vm.attach_current_thread()?;
        let activity = unsafe { JObject::from_raw(ctx.context() as jni::sys::jobject) };

        // 直接调用Activity实例的方法，不使用静态方法
        let result = env.call_method(&activity, method, "()V", &[]);

        let _ = activity.into_raw();

        result.map(|_| ()).map_err(|err| {
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
            }
            err
        })
    }

    pub fn show() {
        if let Err(err) = invoke("show") {
            tracing::error!("[Splashscreen] failed to show on Android: {}", err);
        }
    }

    pub fn hide() {
        if let Err(err) = invoke("hide") {
            tracing::error!("[Splashscreen] failed to hide on Android: {}", err);
        }
    }
}

#[cfg(not(target_os = "android"))]
mod platform {
    // iOS 由原生 LaunchScreen.storyboard 接管，非 Android 端保持空实现
    pub fn show() {}
    pub fn hide() {}
}

pub fn show() {
    platform::show();
}

pub fn hide() {
    platform::hide();
}
