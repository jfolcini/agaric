//! *Keep running when I close the window*: see [`crate::tray`].

use tauri::{AppHandle, Runtime, State};
use tracing::instrument;

use crate::commands::sanitize_internal_error;
use crate::db::{ReadPool, WritePool};
use crate::tray::{self, TrayText};
use agaric_core::error::AppError;

/// Whether closing the window keeps the app running.
#[tauri::command]
#[specta::specta]
#[instrument(skip(read_pool), err(level = "info"))]
pub async fn get_keep_running(read_pool: State<'_, ReadPool>) -> Result<bool, AppError> {
    tray::keep_running(&read_pool.0)
        .await
        .map_err(sanitize_internal_error)
}

/// Turn it on, with the menu's words, or off. Sent again while on, it only puts
/// the new words on the menu.
#[tauri::command]
#[specta::specta]
#[instrument(skip(app, write_pool, text), err(level = "info"))]
pub async fn set_keep_running<R: Runtime>(
    app: AppHandle<R>,
    write_pool: State<'_, WritePool>,
    enabled: bool,
    text: TrayText,
) -> Result<(), AppError> {
    tray::set_keep_running(&write_pool.0, enabled, || {
        set_icon(&app, enabled.then_some(&text))
    })
    .await
    .map_err(sanitize_internal_error)
}

#[cfg(desktop)]
use tray::set_icon;

#[cfg(mobile)]
fn set_icon<R: Runtime>(_app: &AppHandle<R>, _text: Option<&TrayText>) -> Result<(), AppError> {
    Err(AppError::InvalidOperation(
        "a phone or tablet has no tray".into(),
    ))
}
