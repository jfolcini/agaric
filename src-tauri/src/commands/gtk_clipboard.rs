//! What another Linux program copied, selected or drags here that WebKitGTK keeps from the page:
//! its paste and drop events carry no files, and a middle click's paste event carries the
//! clipboard in place of the selection. Empty on every other system, whose webview gives all three.

use std::io;
use std::path::PathBuf;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::Serialize;
use tauri::{AppHandle, Runtime};

use crate::commands::{MAX_ATTACHMENT_SIZE, sanitize_internal_error};
use agaric_core::error::AppError;

/// A file copied or dragged in another program.
#[derive(Debug, PartialEq, Eq, Serialize, specta::Type)]
pub struct OutsideFile {
    pub name: String,
    pub size_bytes: i64,
    /// In base64; null for a file too large to attach.
    pub bytes: Option<String>,
}

/// The files copied in another program, or those last dragged over the window when `dragged`.
#[tauri::command]
#[tracing::instrument(skip(app), err(level = "info"))]
pub async fn read_outside_files<R: Runtime>(
    app: AppHandle<R>,
    dragged: bool,
) -> Result<Vec<OutsideFile>, AppError> {
    let paths = if dragged {
        gtk_side::dragged_files()
    } else {
        gtk_side::copied_files(&app).await
    };
    tokio::task::spawn_blocking(move || read_files(paths))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))
        .and_then(|read| read.map_err(AppError::Io))
        .map_err(sanitize_internal_error)
}

/// The text selected last in any program, which a middle click pastes.
#[tauri::command]
#[tracing::instrument(skip(app), err(level = "info"))]
pub async fn read_primary_selection<R: Runtime>(app: AppHandle<R>) -> Result<String, AppError> {
    Ok(gtk_side::primary_selection(&app).await)
}

/// `paths` read, less the folders and whatever else is no plain file.
fn read_files(paths: Vec<PathBuf>) -> io::Result<Vec<OutsideFile>> {
    let mut files = Vec::new();
    for path in paths {
        let found = std::fs::metadata(&path)?;
        let Some(name) = path.file_name().filter(|_| found.is_file()) else {
            continue;
        };
        let size_bytes = i64::try_from(found.len()).unwrap_or(i64::MAX);
        let bytes = if size_bytes > MAX_ATTACHMENT_SIZE {
            None
        } else {
            Some(STANDARD.encode(std::fs::read(&path)?))
        };
        files.push(OutsideFile {
            name: name.to_string_lossy().into_owned(),
            size_bytes,
            bytes,
        });
    }
    Ok(files)
}

#[cfg(target_os = "linux")]
pub use gtk_side::watch_drags;

#[cfg(target_os = "linux")]
mod gtk_side {
    use std::path::PathBuf;
    use std::sync::Mutex;

    use gtk::gdk::{SELECTION_CLIPBOARD, SELECTION_PRIMARY};
    use gtk::glib::GString;
    use gtk::prelude::WidgetExt as _;
    use tauri::{AppHandle, Runtime, WebviewWindow};
    use tokio::sync::oneshot;

    use crate::main_thread;

    static DRAGGED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

    /// Remember the files of a drag, whose addresses GTK gives to the webview alone.
    pub fn watch_drags<R: Runtime>(window: &WebviewWindow<R>) {
        if let Err(e) = window.with_webview(|webview| {
            webview
                .inner()
                .connect_drag_data_received(|_, _, _, _, data, _, _| {
                    let uris = data.uris();
                    // The same drag gives its text and its HTML in turns of their own.
                    if !uris.is_empty() {
                        *lock() = local_files(&uris);
                    }
                });
        }) {
            tracing::warn!(error = %e, "could not watch the drags over the window");
        }
    }

    pub(super) fn dragged_files() -> Vec<PathBuf> {
        lock().clone()
    }

    fn lock() -> std::sync::MutexGuard<'static, Vec<PathBuf>> {
        DRAGGED
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(super) async fn copied_files<R: Runtime>(app: &AppHandle<R>) -> Vec<PathBuf> {
        ask(app, |answer| {
            gtk::Clipboard::get(&SELECTION_CLIPBOARD)
                .request_uris(|_, uris| drop(answer.send(local_files(uris))));
        })
        .await
    }

    pub(super) async fn primary_selection<R: Runtime>(app: &AppHandle<R>) -> String {
        ask(app, |answer| {
            gtk::Clipboard::get(&SELECTION_PRIMARY)
                .request_text(|_, text| drop(answer.send(text.unwrap_or_default().to_owned())));
        })
        .await
    }

    /// What GTK answers to `request`, which only the main thread may ask.
    async fn ask<R: Runtime, T: Default + Send + 'static>(
        app: &AppHandle<R>,
        request: impl FnOnce(oneshot::Sender<T>) + Send + 'static,
    ) -> T {
        let (answer, answered) = oneshot::channel();
        main_thread::run(app, move || request(answer));
        answered.await.unwrap_or_default()
    }

    fn local_files(uris: &[GString]) -> Vec<PathBuf> {
        uris.iter()
            .filter_map(|uri| gtk::glib::filename_from_uri(uri).ok())
            .map(|(path, _)| path)
            .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_copied_file_is_its_path_and_a_link_none() {
            let uris = [
                "file:///home/ann/oak%20leaf.png".into(),
                "https://example.com/a".into(),
            ];
            assert_eq!(
                local_files(&uris),
                [PathBuf::from("/home/ann/oak leaf.png")]
            );
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod gtk_side {
    use std::path::PathBuf;

    use tauri::{AppHandle, Runtime};

    pub(super) fn dragged_files() -> Vec<PathBuf> {
        Vec::new()
    }

    pub(super) async fn copied_files<R: Runtime>(_app: &AppHandle<R>) -> Vec<PathBuf> {
        Vec::new()
    }

    pub(super) async fn primary_selection<R: Runtime>(_app: &AppHandle<R>) -> String {
        String::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_read_whole_a_folder_is_left_out_and_a_huge_file_not_read() {
        let dir = tempfile::TempDir::new().unwrap();
        let note = dir.path().join("né te.txt");
        std::fs::write(&note, b"hello").unwrap();
        let huge = dir.path().join("huge.png");
        let size_bytes = MAX_ATTACHMENT_SIZE + 1;
        std::fs::File::create(&huge)
            .unwrap()
            .set_len(size_bytes.unsigned_abs())
            .unwrap();

        let read = read_files(vec![note, dir.path().to_owned(), huge]).unwrap();

        assert_eq!(
            read,
            [
                OutsideFile {
                    name: "né te.txt".into(),
                    size_bytes: 5,
                    bytes: Some("aGVsbG8=".into()),
                },
                OutsideFile {
                    name: "huge.png".into(),
                    size_bytes,
                    bytes: None,
                },
            ]
        );
    }

    #[test]
    fn a_file_that_is_gone_is_an_error() {
        let dir = tempfile::TempDir::new().unwrap();
        assert!(read_files(vec![dir.path().join("gone.png")]).is_err());
    }
}
