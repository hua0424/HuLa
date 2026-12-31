use crate::common::init::{CustomInit, init_common_plugins};
use tauri::Runtime;

impl<R: Runtime> CustomInit for tauri::Builder<R> {
    // 初始化插件
    fn init_plugin(self) -> Self {
        let builder = init_common_plugins(self);

        // iOS 专属原生文件桥接插件（Android/桌面端零挂载）
        #[cfg(target_os = "ios")]
        let builder = builder.plugin(tauri_plugin_hula::init());

        builder
    }
}
