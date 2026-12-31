use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::{OpenLocalFileRequest, PickImagesRequest, PickImagesResponse};

tauri::ios_plugin_binding!(init_plugin_hula);

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<Hula<R>> {
    let handle = api.register_ios_plugin(init_plugin_hula)?;
    Ok(Hula(handle))
}

/// Access to the iOS-only hula native file bridge APIs.
pub struct Hula<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Hula<R> {
    pub fn pick_images(&self, payload: PickImagesRequest) -> crate::Result<PickImagesResponse> {
        self.0
            .run_mobile_plugin("pickImages", payload)
            .map_err(Into::into)
    }

    pub fn open_local_file(&self, payload: OpenLocalFileRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("openLocalFile", payload)
            .map_err(Into::into)
    }
}
