use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::models::{OpenLocalFileRequest, PickImagesRequest, PickImagesResponse};

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> crate::Result<Hula<R>> {
    Ok(Hula(app.clone()))
}

/// Access to the hula APIs (unsupported outside iOS).
pub struct Hula<R: Runtime>(#[allow(dead_code)] AppHandle<R>);

impl<R: Runtime> Hula<R> {
    pub fn pick_images(&self, _payload: PickImagesRequest) -> crate::Result<PickImagesResponse> {
        Err(crate::Error::UnsupportedPlatform)
    }

    pub fn open_local_file(&self, _payload: OpenLocalFileRequest) -> crate::Result<()> {
        Err(crate::Error::UnsupportedPlatform)
    }
}
