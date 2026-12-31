use tauri::{command, AppHandle, Runtime};

use crate::models::{OpenLocalFileRequest, PickImagesRequest, PickImagesResponse};
use crate::{HulaExt, Result};

#[command]
pub(crate) async fn pick_images<R: Runtime>(
    app: AppHandle<R>,
    multiple: Option<bool>,
) -> Result<PickImagesResponse> {
    app.hula().pick_images(PickImagesRequest {
        multiple: multiple.unwrap_or(false),
    })
}

#[command]
pub(crate) async fn open_local_file<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<()> {
    app.hula().open_local_file(OpenLocalFileRequest { path })
}
