//! Android's half of the folder import: the folder picker and what is in the
//! folder picked there, through `FolderImportPlugin.kt`.
//!
//! An app there reaches a picked folder only through the system's documents
//! provider, never by path, so [`super::mirror`]'s three folder commands, which
//! read a path on desktop, answer from here. The `folder` they pass on is the
//! picked folder's `content://` address.
//!
//! No Rust test runs this, since the suite does not build for Android:
//! `scripts/android-e2e-folder-import.mjs` imports a folder on an emulator.

use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::plugin::{PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Runtime};

use crate::commands::MAX_ATTACHMENT_SIZE;
use crate::mirror::adopt::FolderFile;
use agaric_core::error::AppError;

struct Folders<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
struct ListArgs {
    folder: String,
}

#[derive(Serialize)]
struct ReadArgs {
    path: String,
}

#[derive(Deserialize)]
struct Picked {
    folder: Option<String>,
}

#[derive(Deserialize)]
struct Listed {
    files: Vec<FolderFile>,
}

#[derive(Deserialize)]
struct Copied {
    copy: PathBuf,
}

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("folder-import")
        .setup(|app, api| {
            app.manage(Folders(
                api.register_android_plugin("com.agaric.app", "FolderImportPlugin")?,
            ));
            Ok(())
        })
        .build()
}

async fn call<T: DeserializeOwned, R: Runtime>(
    app: &AppHandle<R>,
    command: &str,
    args: impl Serialize,
) -> Result<T, AppError> {
    app.state::<Folders<R>>()
        .0
        .run_mobile_plugin_async(command, args)
        .await
        .map_err(|err| AppError::validation(format!("cannot read the folder: {err}")))
}

/// The folder the user picks, `None` when they go back without one.
pub async fn pick<R: Runtime>(app: &AppHandle<R>) -> Result<Option<String>, AppError> {
    Ok(call::<Picked, R>(app, "pickFolder", ()).await?.folder)
}

/// Every file of `folder`, hidden ones too, sorted by path.
pub async fn list<R: Runtime>(
    app: &AppHandle<R>,
    folder: String,
) -> Result<Vec<FolderFile>, AppError> {
    let mut files = call::<Listed, R>(app, "listFolder", ListArgs { folder })
        .await?
        .files;
    files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// The bytes of the file at `path` in the folder [`list`] listed last, as base64,
/// which the JVM holds as one string: a file over the attachment limit is
/// refused, since a provider may list no size for it.
pub async fn read<R: Runtime>(app: &AppHandle<R>, path: String) -> Result<String, AppError> {
    use base64::Engine;
    let Copied { copy } = call(app, "copyFile", ReadArgs { path }).await?;
    let bytes = read_copy(&copy).await;
    if let Err(err) = tokio::fs::remove_file(&copy).await {
        tracing::warn!(error = %err, "a copied file was left in the cache directory");
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes?))
}

async fn read_copy(copy: &Path) -> Result<Vec<u8>, AppError> {
    let size = tokio::fs::metadata(copy).await?.len();
    if size > MAX_ATTACHMENT_SIZE.unsigned_abs() {
        return Err(AppError::validation(format!(
            "{size} bytes are over the limit for a file"
        )));
    }
    Ok(tokio::fs::read(copy).await?)
}
