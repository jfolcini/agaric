//! Android's half of `save_to_downloads` and `save_export_zip`: the shared
//! Downloads collection, reached through `MediaStore`.
//!
//! The Android WebView handles no `blob:` download, and an app cannot write
//! into the shared Downloads folder by path as [`super::downloads`] does on
//! macOS. So on Android the command stages the file in the app's cache
//! directory and has `FileSavePlugin.kt` copy the staged file into
//! `MediaStore.Downloads`, which needs no permission from Android 10 on and is
//! what the Files app shows.
//!
//! The bytes are staged in a file because a mobile plugin's arguments are one
//! JSON string: an export sent that way would be held three times over in the
//! JVM. While the copy runs, the device holds the file twice.
//!
//! Tests run on the host against a [`FileSaver`] fake. The Kotlin plugin has no
//! test harness in this repo: CI's `android-build` compiles it, and what it
//! writes is checked on a phone.

use std::fs::File;
use std::future::Future;
use std::io::{Error, ErrorKind};
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;

use tauri::{Manager, Runtime};

use agaric_core::error::AppError;

use super::downloads::write_partial;
#[cfg(any(test, target_os = "android"))]
use super::downloads::{PARTIAL_PREFIX, PARTIAL_SUFFIX};

/// Why the OS did not take the file: its own message, kept for the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SaveError(pub String);

pub type SaverFuture<'a> = Pin<Box<dyn Future<Output = Result<String, SaveError>> + Send + 'a>>;

/// The OS's shared Downloads collection, behind a trait so the save is tested
/// against a fake.
pub trait FileSaver: Send + Sync {
    /// Copies the file at `staged` into Downloads as `file_name` and returns
    /// the name it has there: the OS renames a file whose name is taken.
    fn save<'a>(&'a self, staged: &'a Path, file_name: &'a str) -> SaverFuture<'a>;
}

/// What saves files through the OS in this process; `None` on every build but
/// Android, and on Android when the plugin failed to load.
pub struct FileSaveState {
    saver: Option<Arc<dyn FileSaver>>,
}

impl FileSaveState {
    pub fn saver(&self) -> Option<&dyn FileSaver> {
        self.saver.as_deref()
    }
}

/// Registers the saver and manages [`FileSaveState`] on every build, so
/// `save_to_downloads` and `save_export_zip` always find their state. A plugin
/// that fails to load is logged and leaves the saver unset; it never fails app
/// start.
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("file-save")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let saver = {
                match app.path().app_cache_dir() {
                    Ok(dir) => {
                        if let Err(err) = remove_leftovers(&dir) {
                            tracing::warn!(error = %err, "could not clear the staged files");
                        }
                    }
                    Err(err) => tracing::warn!(error = %err, "no cache directory to clear"),
                }
                android::register(&api)
            };
            #[cfg(not(target_os = "android"))]
            let saver = {
                let _ = api;
                None
            };
            app.manage(FileSaveState { saver });
            Ok(())
        })
        .build()
}

/// Has `write` fill a file under `staging_dir` and `saver` copy it into
/// Downloads as `file_name`, and returns the name the file has there. The
/// staged copy is removed whether or not the save worked.
///
/// # Errors
///
/// [`AppError::Validation`] when `file_name` is not a bare file name;
/// [`AppError::Io`] when the file cannot be staged or the OS refuses it; what
/// `write` returns.
pub async fn save_through(
    saver: &dyn FileSaver,
    staging_dir: &Path,
    file_name: &str,
    write: impl FnOnce(&mut File) -> Result<(), AppError> + Send + 'static,
) -> Result<String, AppError> {
    super::downloads::require_bare_file_name(file_name)?;
    tokio::fs::create_dir_all(staging_dir).await?;
    let dir = staging_dir.to_owned();
    let staged = tokio::task::spawn_blocking(move || write_partial(&dir, write))
        .await
        .map_err(|e| AppError::Io(Error::other(e.to_string())))??;
    let saved = saver.save(&staged, file_name).await.map_err(os_refusal);
    // The staged copy is the app's own; the user's file is the one in Downloads.
    if let Err(err) = tokio::fs::remove_file(&staged).await {
        tracing::warn!(error = %err, "a staged file was left in the cache directory");
    }
    saved
}

/// The plugin rejects with Java's message, which names a full disk by its errno.
fn os_refusal(SaveError(message): SaveError) -> AppError {
    let kind = if message.contains("ENOSPC") {
        ErrorKind::StorageFull
    } else {
        ErrorKind::Other
    };
    AppError::Io(Error::new(kind, message))
}

/// Removes the staged copies of saves the app was closed in the middle of:
/// each is as large as what was being saved. What `MediaStore` holds of one is
/// hidden from the user and left to Android, which removes it after a week.
#[cfg(any(test, target_os = "android"))]
fn remove_leftovers(staging_dir: &Path) -> std::io::Result<()> {
    for entry in std::fs::read_dir(staging_dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(PARTIAL_PREFIX) && name.ends_with(PARTIAL_SUFFIX) {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

/// What `FileSavePlugin.kt` reads from `saveToDownloads`.
#[cfg(any(test, target_os = "android"))]
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveArgs<'a> {
    path: &'a str,
    file_name: &'a str,
}

/// What `FileSavePlugin.kt` resolves `saveToDownloads` with.
#[cfg(any(test, target_os = "android"))]
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveReply {
    file_name: String,
}

#[cfg(target_os = "android")]
mod android {
    use std::path::Path;
    use std::sync::Arc;

    use tauri::Runtime;
    use tauri::plugin::{PluginApi, PluginHandle};

    use super::{FileSaver, SaveArgs, SaveError, SaveReply, SaverFuture};

    struct AndroidSaver<R: Runtime>(PluginHandle<R>);

    /// Loads `com.agaric.app.FileSavePlugin`. Its constructor does nothing, so
    /// the only failure is a missing class; that is logged, and every save
    /// then fails with an error toast.
    pub(super) fn register<R: Runtime, C: serde::de::DeserializeOwned>(
        api: &PluginApi<R, C>,
    ) -> Option<Arc<dyn FileSaver>> {
        match api.register_android_plugin("com.agaric.app", "FileSavePlugin") {
            Ok(handle) => Some(Arc::new(AndroidSaver(handle))),
            Err(err) => {
                tracing::error!(error = %err, "the file-save plugin did not load; nothing can be saved");
                None
            }
        }
    }

    impl<R: Runtime> FileSaver for AndroidSaver<R> {
        fn save<'a>(&'a self, staged: &'a Path, file_name: &'a str) -> SaverFuture<'a> {
            Box::pin(async move {
                let path = staged.to_string_lossy();
                self.0
                    .run_mobile_plugin_async::<SaveReply>(
                        "saveToDownloads",
                        SaveArgs {
                            path: &path,
                            file_name,
                        },
                    )
                    .await
                    .map(|reply| reply.file_name)
                    .map_err(|err| SaveError(err.to_string()))
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write as _;
    use std::path::PathBuf;
    use std::sync::Mutex;

    use super::*;

    /// One call to the saver, with the staged file's bytes as they were when
    /// it ran.
    struct Saved {
        staged: PathBuf,
        file_name: String,
        bytes: Vec<u8>,
    }

    #[derive(Default)]
    struct FakeSaver {
        /// `None` saves under the name it was given.
        result: Option<Result<String, SaveError>>,
        saved: Mutex<Vec<Saved>>,
    }

    impl FileSaver for FakeSaver {
        fn save<'a>(&'a self, staged: &'a Path, file_name: &'a str) -> SaverFuture<'a> {
            self.saved.lock().unwrap().push(Saved {
                staged: staged.to_owned(),
                file_name: file_name.to_owned(),
                bytes: std::fs::read(staged).unwrap(),
            });
            let result = self
                .result
                .clone()
                .unwrap_or_else(|| Ok(file_name.to_owned()));
            Box::pin(async move { result })
        }
    }

    /// A `write` that fills the file with `bytes`.
    fn holding(bytes: &'static [u8]) -> impl FnOnce(&mut File) -> Result<(), AppError> + Send {
        move |file| Ok(file.write_all(bytes)?)
    }

    fn staged_files(dir: &Path) -> usize {
        std::fs::read_dir(dir).unwrap().count()
    }

    #[tokio::test]
    async fn hands_the_saver_the_bytes_and_returns_the_name_the_os_gave() {
        let dir = tempfile::tempdir().unwrap();
        let saver = FakeSaver {
            result: Some(Ok("export (1).zip".into())),
            ..FakeSaver::default()
        };

        let name = save_through(&saver, dir.path(), "export.zip", holding(b"PK\x03\x04"))
            .await
            .unwrap();

        assert_eq!(name, "export (1).zip");
        let saved = saver.saved.lock().unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].staged.parent(), Some(dir.path()));
        assert_eq!(saved[0].file_name, "export.zip");
        assert_eq!(saved[0].bytes, b"PK\x03\x04");
    }

    #[tokio::test]
    async fn leaves_no_staged_file_after_a_save() {
        let dir = tempfile::tempdir().unwrap();
        save_through(&FakeSaver::default(), dir.path(), "a.md", holding(b"hi"))
            .await
            .unwrap();
        assert_eq!(staged_files(dir.path()), 0);
    }

    #[tokio::test]
    async fn a_save_the_os_refuses_is_an_error_and_leaves_no_staged_file() {
        let dir = tempfile::tempdir().unwrap();
        let saver = FakeSaver {
            result: Some(Err(SaveError("no space left".into()))),
            ..FakeSaver::default()
        };

        let err = save_through(&saver, dir.path(), "a.zip", holding(b"x"))
            .await
            .unwrap_err();

        assert!(matches!(err, AppError::Io(_)), "{err:?}");
        assert!(err.to_string().contains("no space left"), "{err}");
        assert_eq!(staged_files(dir.path()), 0);
    }

    #[tokio::test]
    async fn a_full_disk_is_told_apart_from_other_refusals() {
        let dir = tempfile::tempdir().unwrap();
        let saver = FakeSaver {
            result: Some(Err(SaveError(
                "write failed: ENOSPC (No space left on device)".into(),
            ))),
            ..FakeSaver::default()
        };

        let err = save_through(&saver, dir.path(), "a.zip", holding(b"x"))
            .await
            .unwrap_err();

        assert!(
            matches!(err.storage_failure(), Some(AppError::StorageFull)),
            "{err:?}"
        );
    }

    #[tokio::test]
    async fn a_write_that_fails_reaches_no_saver_and_leaves_no_staged_file() {
        let dir = tempfile::tempdir().unwrap();
        let saver = FakeSaver::default();

        let err = save_through(&saver, dir.path(), "a.zip", |file| {
            file.write_all(b"half")?;
            Err(AppError::NotFound("attachment 'A'".into()))
        })
        .await
        .unwrap_err();

        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
        assert_eq!(saver.saved.lock().unwrap().len(), 0);
        assert_eq!(staged_files(dir.path()), 0);
    }

    #[test]
    fn a_staged_file_the_app_was_closed_on_is_removed_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        write_partial(dir.path(), holding(b"half")).unwrap();
        std::fs::write(dir.path().join("agaric-other"), b"").unwrap();
        std::fs::create_dir(dir.path().join("WebView")).unwrap();

        remove_leftovers(dir.path()).unwrap();

        assert_eq!(staged_files(dir.path()), 2);
    }

    #[tokio::test]
    async fn creates_the_staging_directory() {
        let dir = tempfile::tempdir().unwrap();
        let staging = dir.path().join("cache");
        save_through(&FakeSaver::default(), &staging, "a.md", holding(b"hi"))
            .await
            .unwrap();
        assert_eq!(staged_files(&staging), 0);
    }

    #[tokio::test]
    async fn refuses_a_name_that_is_a_path_before_staging_anything() {
        let dir = tempfile::tempdir().unwrap();
        let saver = FakeSaver::default();

        for name in ["", "..", "../escaped.md", "sub/file.md"] {
            let err = save_through(&saver, dir.path(), name, holding(b"x"))
                .await
                .unwrap_err();
            assert!(
                matches!(err, AppError::Validation { .. }),
                "{name:?} gave {err:?}"
            );
        }

        assert_eq!(saver.saved.lock().unwrap().len(), 0);
        assert_eq!(staged_files(dir.path()), 0);
    }

    #[test]
    fn the_plugin_arguments_and_reply_use_the_keys_the_kotlin_side_reads() {
        let args = serde_json::to_value(SaveArgs {
            path: "/cache/save-1",
            file_name: "a.zip",
        })
        .unwrap();
        assert_eq!(
            args,
            serde_json::json!({ "path": "/cache/save-1", "fileName": "a.zip" })
        );
        let reply: SaveReply = serde_json::from_str(r#"{"fileName":"a (1).zip"}"#).unwrap();
        assert_eq!(reply.file_name, "a (1).zip");
    }
}
