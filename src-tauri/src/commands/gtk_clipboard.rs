//! What another Linux program copied, selected or drags here that WebKitGTK keeps from the page:
//! its paste and drop events carry no files, and a middle click's paste event carries the
//! clipboard in place of the selection. Empty on every other system, whose webview gives all three.

use std::io;
use std::path::{Path, PathBuf};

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
    /// In base64; null for a file too large to attach, a folder, and what cannot be read.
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
        .map_err(|e| sanitize_internal_error(AppError::Internal(e.to_string())))
}

/// The text selected last in any program, which a middle click pastes.
#[tauri::command]
#[tracing::instrument(skip(app), err(level = "info"))]
pub async fn read_primary_selection<R: Runtime>(app: AppHandle<R>) -> Result<String, AppError> {
    Ok(gtk_side::primary_selection(&app).await)
}

/// `paths` read, each with no bytes when it cannot be attached.
fn read_files(paths: Vec<PathBuf>) -> Vec<OutsideFile> {
    paths
        .into_iter()
        .map(|path| {
            let (size_bytes, bytes) = read_file(&path).unwrap_or_else(|e| {
                tracing::warn!(error = %e, "could not read a file copied or dragged here");
                (0, None)
            });
            let name = path.file_name().unwrap_or_default();
            OutsideFile {
                name: name.to_string_lossy().into_owned(),
                size_bytes,
                bytes,
            }
        })
        .collect()
}

/// The size of the file at `path`, and what it holds unless that is too large to attach.
fn read_file(path: &Path) -> io::Result<(i64, Option<String>)> {
    let size_bytes = i64::try_from(std::fs::metadata(path)?.len()).unwrap_or(i64::MAX);
    if size_bytes > MAX_ATTACHMENT_SIZE {
        return Ok((size_bytes, None));
    }
    Ok((size_bytes, Some(STANDARD.encode(std::fs::read(path)?))))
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

        #[tokio::test]
        async fn a_file_dragged_over_the_window_is_read_once_dropped() {
            let dir = tempfile::TempDir::new().unwrap();
            let path = dir.path().join("oak.txt");
            std::fs::write(&path, b"hello").unwrap();
            *lock() = vec![path];
            let app = tauri::test::mock_app();

            let files =
                crate::commands::gtk_clipboard::read_outside_files(app.handle().clone(), true)
                    .await
                    .unwrap();

            assert_eq!(
                files,
                [crate::commands::gtk_clipboard::OutsideFile {
                    name: "oak.txt".into(),
                    size_bytes: 5,
                    bytes: Some("aGVsbG8=".into()),
                }]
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
    fn a_file_of_the_largest_size_to_attach_is_read() {
        let largest = tempfile::NamedTempFile::new().unwrap();
        largest
            .as_file()
            .set_len(MAX_ATTACHMENT_SIZE.unsigned_abs())
            .unwrap();
        let (size_bytes, bytes) = read_file(largest.path()).unwrap();
        assert_eq!((size_bytes, bytes.is_some()), (MAX_ATTACHMENT_SIZE, true));
    }

    #[test]
    fn a_file_is_read_whole_and_one_that_cannot_be_attached_has_no_bytes() {
        let dir = tempfile::TempDir::new().unwrap();
        let note = dir.path().join("né te.txt");
        std::fs::write(&note, b"hello").unwrap();
        let huge = dir.path().join("huge.png");
        let size_bytes = MAX_ATTACHMENT_SIZE + 1;
        std::fs::File::create(&huge)
            .unwrap()
            .set_len(size_bytes.unsigned_abs())
            .unwrap();
        let folder = dir.path().join("folder");
        std::fs::create_dir(&folder).unwrap();
        let gone = dir.path().join("gone.png");

        let file = |name: &str, size_bytes, bytes: Option<&str>| OutsideFile {
            name: name.into(),
            size_bytes,
            bytes: bytes.map(str::to_owned),
        };
        assert_eq!(
            read_files(vec![gone, folder, huge, note]),
            [
                file("gone.png", 0, None),
                file("folder", 0, None),
                file("huge.png", size_bytes, None),
                file("né te.txt", 5, Some("aGVsbG8=")),
            ]
        );
    }
}
