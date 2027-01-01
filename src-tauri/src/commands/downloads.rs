//! Saving a file the frontend built (a page's Markdown, an attachment) or the
//! backend writes (an export's ZIP, [`super::export_zip`]) into the user's
//! Downloads folder.
//!
//! The webview's own download does this for the files the frontend built,
//! everywhere except macOS and Android.
//! WKWebView cancels a download navigation unless the app registered a download
//! handler, and this app registers none. Whether this command saves on
//! a real Mac is not something CI can show; the check is on #6514. The Android
//! WebView handles no `blob:` download either, and there the folder is reached
//! through `MediaStore` ([`super::file_save`], #6546; the check is on #6513).

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Component, Path, PathBuf};

use agaric_core::base64_bytes::Base64Bytes;
use agaric_core::error::AppError;
use tauri::Manager as _;

use super::file_save::{FileSaveState, save_through};
use super::sanitize_internal_error;

/// How a file being written is named until it is complete.
pub(super) const PARTIAL_PREFIX: &str = "agaric-";
pub(super) const PARTIAL_SUFFIX: &str = ".part";

/// Has `write` fill a new file in `dir` under a name of its own, and returns
/// that file's path. A failed write removes the file.
///
/// # Errors
///
/// [`AppError::Io`] when the file cannot be created; what `write` returns.
pub(super) fn write_partial(
    dir: &Path,
    write: impl FnOnce(&mut File) -> Result<(), AppError>,
) -> Result<PathBuf, AppError> {
    let path = dir.join(format!(
        "{PARTIAL_PREFIX}{}{PARTIAL_SUFFIX}",
        ulid::Ulid::generate()
    ));
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&path)?;
    let written = write(&mut file).and_then(|()| Ok(file.sync_all()?));
    drop(file);
    match written {
        Ok(()) => Ok(path),
        Err(err) => {
            remove(&path);
            Err(err)
        }
    }
}

fn remove(path: &Path) {
    if let Err(err) = fs::remove_file(path) {
        tracing::warn!(error = %err, "could not remove an unfinished download");
    }
}

/// Has `write` fill a new file in `dir` named `file_name`, or `name (1).ext`,
/// `name (2).ext`, … when that name is taken: an existing file is never
/// overwritten. Returns the path written. The file takes its name once it is
/// complete, so an app closed half-way leaves none under it.
///
/// # Errors
///
/// [`AppError::Validation`] when `file_name` is not a bare file name;
/// [`AppError::Io`] when the file cannot be created or written; what `write`
/// returns.
pub fn save_to_downloads_inner(
    dir: &Path,
    file_name: &str,
    write: impl FnOnce(&mut File) -> Result<(), AppError>,
) -> Result<PathBuf, AppError> {
    require_bare_file_name(file_name)?;
    let partial = write_partial(dir, write)?;
    take_free_name(&partial, dir, file_name).inspect_err(|_| remove(&partial))
}

/// Renames `partial` to `file_name` or its first free numbered form.
fn take_free_name(partial: &Path, dir: &Path, file_name: &str) -> Result<PathBuf, AppError> {
    let (stem, extension) = match file_name.rfind('.') {
        Some(dot) if dot > 0 => file_name.split_at(dot),
        _ => (file_name, ""),
    };
    let mut attempt = 0_u32;
    loop {
        let candidate = if attempt == 0 {
            dir.join(file_name)
        } else {
            dir.join(format!("{stem} ({attempt}){extension}"))
        };
        // A rename replaces what has the name, so the name is claimed first.
        match File::create_new(&candidate) {
            Ok(claim) => {
                // Windows may refuse to replace a file that is open.
                drop(claim);
                fs::rename(partial, &candidate).inspect_err(|_| remove(&candidate))?;
                return Ok(candidate);
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => attempt += 1,
            Err(e) => return Err(e.into()),
        }
    }
}

/// Refuses a `file_name` that is empty or more than one path component.
pub(crate) fn require_bare_file_name(file_name: &str) -> Result<(), AppError> {
    let mut components = Path::new(file_name).components();
    let bare = matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(name)), None) if name == file_name
    );
    if bare {
        Ok(())
    } else {
        Err(AppError::validation(format!(
            "not a file name: {file_name:?}"
        )))
    }
}

/// Saves the file `write` fills as `file_name` in the user's Downloads folder,
/// and returns the name it has there: through [`save_to_downloads_inner`], or on
/// Android, where the folder is reached only through `MediaStore`, through
/// [`save_through`] (#6546).
pub(super) async fn save_file<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    android: &FileSaveState,
    file_name: String,
    write: impl FnOnce(&mut File) -> Result<(), AppError> + Send + 'static,
) -> Result<String, AppError> {
    let path_error = |e: tauri::Error| AppError::Io(std::io::Error::other(e.to_string()));
    if let Some(saver) = android.saver() {
        let staging_dir = app.path().app_cache_dir().map_err(path_error)?;
        return save_through(saver, &staging_dir, &file_name, write).await;
    }
    // A Linux desktop without `xdg-user-dirs` names no Downloads folder.
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Downloads")))
        .map_err(path_error)?;
    let path = tokio::task::spawn_blocking(move || {
        fs::create_dir_all(&dir)?;
        save_to_downloads_inner(&dir, &file_name, write)
    })
    .await
    .map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))??;
    Ok(path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned())
}

/// Tauri command: save `bytes` as `file_name` in the user's Downloads folder,
/// and return the name the file has there, which differs when `file_name` was
/// taken.
#[tauri::command]
#[tracing::instrument(skip_all, err(level = "info"))]
pub async fn save_to_downloads<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    android: tauri::State<'_, FileSaveState>,
    file_name: String,
    bytes: Base64Bytes,
) -> Result<String, AppError> {
    save_file(&app, &android, file_name, move |file| {
        Ok(file.write_all(&bytes)?)
    })
    .await
    .map_err(sanitize_internal_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A `write` that fills the file with `bytes`.
    fn holding(bytes: &'static [u8]) -> impl FnOnce(&mut File) -> Result<(), AppError> {
        move |file| Ok(file.write_all(bytes)?)
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn writes_the_bytes_under_the_name_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let path = save_to_downloads_inner(dir.path(), "Notes.md", holding(b"# Notes\n")).unwrap();
        assert_eq!(path, dir.path().join("Notes.md"));
        assert_eq!(fs::read(&path).unwrap(), b"# Notes\n");
    }

    #[test]
    fn a_taken_name_gets_a_number_and_the_existing_file_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("export.tar.zip"), b"first").unwrap();
        fs::write(dir.path().join("export.tar (1).zip"), b"second").unwrap();

        let path =
            save_to_downloads_inner(dir.path(), "export.tar.zip", holding(b"third")).unwrap();

        assert_eq!(path, dir.path().join("export.tar (2).zip"));
        assert_eq!(fs::read(&path).unwrap(), b"third");
        assert_eq!(
            fs::read(dir.path().join("export.tar.zip")).unwrap(),
            b"first"
        );
        assert_eq!(
            names(dir.path()),
            ["export.tar (1).zip", "export.tar (2).zip", "export.tar.zip"]
        );
    }

    #[test]
    fn a_name_without_an_extension_or_with_only_a_leading_dot_is_numbered_at_its_end() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["README", ".profile"] {
            fs::write(dir.path().join(name), b"taken").unwrap();
            save_to_downloads_inner(dir.path(), name, holding(b"new")).unwrap();
        }
        assert_eq!(
            names(dir.path()),
            [".profile", ".profile (1)", "README", "README (1)"]
        );
    }

    #[test]
    fn a_name_that_is_a_path_is_refused_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let inside = dir.path().join("inside");
        fs::create_dir(&inside).unwrap();
        for name in ["", ".", "..", "../escaped.md", "sub/file.md", "/abs.md"] {
            let err = save_to_downloads_inner(&inside, name, holding(b"x")).unwrap_err();
            assert!(
                matches!(err, AppError::Validation { .. }),
                "{name:?} gave {err:?}"
            );
        }
        assert_eq!(names(dir.path()), ["inside"]);
        assert_eq!(names(&inside), Vec::<String>::new());
    }

    #[test]
    fn a_file_has_its_name_only_once_it_is_complete() {
        let dir = tempfile::tempdir().unwrap();
        let path = save_to_downloads_inner(dir.path(), "export.zip", |file| {
            file.write_all(b"half")?;
            let unfinished = names(dir.path());
            assert_eq!(unfinished.len(), 1);
            assert!(unfinished[0].ends_with(".part"), "{unfinished:?}");
            Ok(file.write_all(b" and half")?)
        })
        .unwrap();
        assert_eq!(fs::read(path).unwrap(), b"half and half");
        assert_eq!(names(dir.path()), ["export.zip"]);
    }

    #[test]
    fn a_write_that_fails_leaves_no_file() {
        let dir = tempfile::tempdir().unwrap();
        let err = save_to_downloads_inner(dir.path(), "export.zip", |file| {
            file.write_all(b"half")?;
            Err(AppError::NotFound("attachment 'A'".into()))
        })
        .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
        assert_eq!(names(dir.path()), Vec::<String>::new());
    }

    #[test]
    fn a_folder_that_is_missing_is_an_io_error() {
        let dir = tempfile::tempdir().unwrap();
        let err =
            save_to_downloads_inner(&dir.path().join("gone"), "a.md", holding(b"x")).unwrap_err();
        assert!(matches!(err, AppError::Io(_)), "{err:?}");
    }

    /// Only a taken name is numbered: any other refusal would repeat for every number.
    #[test]
    fn a_name_the_disk_refuses_is_an_io_error_and_leaves_no_file() {
        let dir = tempfile::tempdir().unwrap();
        let too_long = format!("{}.zip", "a".repeat(300));
        let err = save_to_downloads_inner(dir.path(), &too_long, holding(b"x")).unwrap_err();
        assert!(matches!(err, AppError::Io(_)), "{err:?}");
        assert_eq!(names(dir.path()), Vec::<String>::new());
    }
}
