//! The ZIP of a space's export: the frontend builds it with everything but the
//! attachments (`src/lib/export-graph.ts`), and this adds those from disk, one
//! copy buffer at a time. Passing them through the webview closed the app on
//! Android once they came to a few hundred MB (#8341).

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use agaric_core::base64_bytes::Base64Bytes;
use agaric_core::error::AppError;
use agaric_core::ulid::AttachmentId;
use agaric_sync::sync_files::validate_attachment_fs_path;
use sqlx::SqlitePool;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipWriter};

use super::downloads::save_file;
use super::file_save::FileSaveState;
use super::sanitize_internal_error;
use crate::db::ReadPool;

/// An attachment and the path its file takes in the ZIP.
#[derive(Debug, Clone, serde::Deserialize, specta::Type)]
pub struct ExportedAttachment {
    pub attachment_id: AttachmentId,
    pub path: String,
}

/// Each of `attachments` as its path in the ZIP and its file on disk.
///
/// # Errors
///
/// [`AppError::NotFound`] when one has no row.
pub async fn attachment_files(
    pool: &SqlitePool,
    app_data_dir: &Path,
    attachments: Vec<ExportedAttachment>,
) -> Result<Vec<(String, PathBuf)>, AppError> {
    let ids = serde_json::to_string(
        &attachments
            .iter()
            .map(|attachment| attachment.attachment_id.as_str())
            .collect::<Vec<_>>(),
    )?;
    let fs_paths: HashMap<String, String> = sqlx::query!(
        "SELECT id, fs_path FROM attachments WHERE id IN (SELECT value FROM json_each(?))",
        ids
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|row| (row.id, row.fs_path))
    .collect();
    attachments
        .into_iter()
        .map(|attachment| {
            let id = attachment.attachment_id.as_str();
            let fs_path = fs_paths
                .get(id)
                .ok_or_else(|| AppError::NotFound(format!("attachment '{id}'")))?;
            let file = validate_attachment_fs_path(app_data_dir, fs_path)?;
            Ok((attachment.path, file))
        })
        .collect()
}

/// Writes the ZIP `notes` to `out` with each of `files` added to it, stored
/// uncompressed as the notes are.
///
/// # Errors
///
/// [`AppError::Io`] when a file cannot be read or `out` not written.
pub fn write_export_zip(
    out: &mut File,
    notes: &[u8],
    files: &[(String, PathBuf)],
) -> Result<(), AppError> {
    out.write_all(notes)?;
    let mut options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    // UTC, as the notes' entries are stamped.
    if let Ok(now) = DateTime::try_from(chrono::Utc::now().naive_utc()) {
        options = options.last_modified_time(now);
    }
    let mut zip = ZipWriter::new_append(out).map_err(io::Error::from)?;
    for (path, source) in files {
        let mut source = File::open(source)?;
        zip.start_file(path, options).map_err(io::Error::from)?;
        io::copy(&mut source, &mut zip)?;
    }
    zip.finish().map_err(io::Error::from)?;
    Ok(())
}

/// Tauri command: save the ZIP `notes`, with the files of `attachments` added
/// to it, as `file_name` in the user's Downloads folder, and return the name
/// the file has there. A file that cannot be read fails the save, which then
/// leaves nothing in the folder.
#[tauri::command]
#[tracing::instrument(skip_all, err(level = "info"))]
pub async fn save_export_zip<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    android: tauri::State<'_, FileSaveState>,
    pool: tauri::State<'_, ReadPool>,
    file_name: String,
    notes: Base64Bytes,
    attachments: Vec<ExportedAttachment>,
) -> Result<String, AppError> {
    let app_data_dir = crate::app_paths::resolve_app_data_dir(&app).map_err(AppError::Io)?;
    let saved = async {
        let files = attachment_files(&pool.0, &app_data_dir, attachments).await?;
        save_file(&app, &android, file_name, move |out| {
            write_export_zip(out, &notes, &files)
        })
        .await
    };
    saved.await.map_err(sanitize_internal_error)
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Read as _};

    use zip::ZipArchive;

    use super::*;

    /// The ZIP the frontend builds: notes, and a folder entry per attachment.
    fn notes() -> Vec<u8> {
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("Café/Plan.md", options).unwrap();
        zip.write_all("Un café".as_bytes()).unwrap();
        zip.add_directory("assets/A1", options).unwrap();
        zip.finish().unwrap().into_inner()
    }

    fn entries(zip: &Path) -> Vec<(String, Vec<u8>)> {
        let mut archive = ZipArchive::new(File::open(zip).unwrap()).unwrap();
        (0..archive.len())
            .map(|i| {
                let mut entry = archive.by_index(i).unwrap();
                let mut bytes = Vec::new();
                entry.read_to_end(&mut bytes).unwrap();
                (entry.name().unwrap().into_owned(), bytes)
            })
            .collect()
    }

    fn written(notes: &[u8], files: &[(String, PathBuf)]) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("out.zip");
        let mut out = File::options()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        write_export_zip(&mut out, notes, files).unwrap();
        (dir, path)
    }

    #[test]
    fn the_files_join_the_notes_under_the_paths_given() {
        let sources = tempfile::tempdir().unwrap();
        let photo = sources.path().join("one");
        // Longer than one copy buffer.
        let bytes: Vec<u8> = (0..200_000_u32).map(|n| (n % 251) as u8).collect();
        std::fs::write(&photo, &bytes).unwrap();
        let empty = sources.path().join("two");
        std::fs::write(&empty, b"").unwrap();

        let (_dir, zip) = written(
            &notes(),
            &[
                ("assets/A1/mapa de Málaga.png".into(), photo),
                ("assets/A1/empty.txt".into(), empty),
            ],
        );

        assert_eq!(
            entries(&zip),
            [
                ("Café/Plan.md".to_owned(), "Un café".as_bytes().to_vec()),
                ("assets/A1/".to_owned(), Vec::new()),
                ("assets/A1/mapa de Málaga.png".to_owned(), bytes),
                ("assets/A1/empty.txt".to_owned(), Vec::new()),
            ]
        );
    }

    #[test]
    fn a_file_is_dated_when_it_was_exported() {
        let sources = tempfile::tempdir().unwrap();
        let source = sources.path().join("one");
        std::fs::write(&source, b"x").unwrap();
        let before = chrono::Utc::now().naive_utc() - chrono::Duration::seconds(2);

        let (_dir, zip) = written(&notes(), &[("assets/A1/x".into(), source)]);

        let mut archive = ZipArchive::new(File::open(zip).unwrap()).unwrap();
        let entry = archive.by_name("assets/A1/x").unwrap();
        let dated = chrono::NaiveDateTime::try_from(entry.last_modified().unwrap()).unwrap();
        assert!(dated >= before, "{dated} is before {before}");
    }

    #[test]
    fn a_file_that_is_gone_fails_the_export() {
        let dir = tempfile::tempdir().unwrap();
        let mut out = tempfile::tempfile().unwrap();
        let err = write_export_zip(
            &mut out,
            &notes(),
            &[("assets/A1/x".into(), dir.path().join("gone"))],
        )
        .unwrap_err();
        assert!(matches!(&err, AppError::Io(e) if e.kind() == io::ErrorKind::NotFound));
    }
}
