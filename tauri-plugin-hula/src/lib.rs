use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub use models::*;

#[cfg(not(target_os = "ios"))]
mod desktop;
#[cfg(target_os = "ios")]
mod mobile;

mod commands;
mod error;
mod models;

pub use error::{Error, Result};

#[cfg(not(target_os = "ios"))]
use desktop::Hula;
#[cfg(target_os = "ios")]
use mobile::Hula;

/// Extensions to [`tauri::App`], [`tauri::AppHandle`] and [`tauri::Window`] to access the hula APIs.
pub trait HulaExt<R: Runtime> {
    fn hula(&self) -> &Hula<R>;
}

impl<R: Runtime, T: Manager<R>> crate::HulaExt<R> for T {
    fn hula(&self) -> &Hula<R> {
        self.state::<Hula<R>>().inner()
    }
}

/// Initializes the iOS-only native file bridge plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("hula")
        .invoke_handler(tauri::generate_handler![
            commands::pick_images,
            commands::open_local_file
        ])
        .setup(|app, api| {
            #[cfg(target_os = "ios")]
            let hula = mobile::init(app, api)?;
            #[cfg(not(target_os = "ios"))]
            let hula = desktop::init(app, api)?;
            app.manage(hula);
            Ok(())
        })
        .build()
}
