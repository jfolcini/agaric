//! What the Markdown mirror keeps: the folder setting, the marker in
//! the folder naming the device that writes it, and in the app data dir,
//! outside the folder, a state file per page holding the path and the texts
//! last written there, and beside them the vault's [`Head`] as of the last
//! pass and the folder's record of copies ([`super::assets::Copies`]). Every
//! file goes through [`write_atomic`].

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sqlx::{SqliteExecutor, SqlitePool};

use agaric_core::error::AppError;

/// `app_settings` key: the mirror's folder, an absolute path. Absent, the
/// mirror is off.
const FOLDER_KEY: &str = "mirror.folder";

/// `app_settings` key: `"false"` when files changed outside Agaric are not
/// read back. Absent, they are.
pub const READ_BACK_KEY: &str = "mirror.read_back";

/// `app_settings` key: `"true"` when the attachments pages link are copied
/// into the folder ([`super::assets`]). Absent, they are not.
const COPY_FILES_KEY: &str = "mirror.copy_files";
/// `app_settings` key: `"false"` when many files changed outside Agaric at
/// once are read in unasked ([`super::MirrorState::hold_mass_change`]).
/// Absent, the mirror asks first.
const ASK_MASS_CHANGE_KEY: &str = "mirror.ask_mass_change";
/// `app_settings` key: the ids of the spaces not mirrored, as a JSON array.
/// Absent, every space is, a new one included.
const UNMIRRORED_KEY: &str = "mirror.unmirrored_spaces";
/// `app_settings` key: the [`Adoption`] of the folder, as JSON. Absent, the
/// mirror writes every mirrored space below its own folder.
const ADOPTED_KEY: &str = "mirror.adopted";

/// `app_settings` key a restore from a daily snapshot writes
/// (`db::snapshot_restore`): the folder's files may be newer than the
/// vault now. While it is set the mirror is paused; choosing a folder, again
/// or anew, or turning the mirror off clears it, but choosing the folder of an
/// [`Adoption`] again does not: the restore dropped the states that said which
/// file is which page's.
pub const RESTORED_KEY: &str = "mirror.restored";

/// The file in the mirror's folder that names the device writing it, so a
/// second device refuses the folder.
pub const MARKER_NAME: &str = ".agaric-mirror";

/// How many texts a page's state keeps, newest last.
const SHADOWS_KEPT: usize = 3;

/// The mirror's folder, `None` when the mirror is off.
pub async fn folder(pool: &SqlitePool) -> Result<Option<String>, AppError> {
    let value = sqlx::query_scalar!("SELECT value FROM app_settings WHERE key = ?", FOLDER_KEY)
        .fetch_optional(pool)
        .await?;
    Ok(value)
}

/// Store the mirror's folder, or with `None` turn the mirror off.
pub async fn set_folder(db: impl SqliteExecutor<'_>, folder: Option<&str>) -> Result<(), AppError> {
    let Some(folder) = folder else {
        sqlx::query!("DELETE FROM app_settings WHERE key = ?", FOLDER_KEY)
            .execute(db)
            .await?;
        return Ok(());
    };
    let now = crate::db::now_ms();
    sqlx::query!(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at",
        FOLDER_KEY,
        folder,
        now,
    )
    .execute(db)
    .await?;
    Ok(())
}

/// The mirror's settings, read once per tick.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    /// `None` when the mirror is off.
    pub folder: Option<String>,
    /// Whether files changed outside Agaric are read back into Agaric.
    pub read_back: bool,
    /// Whether the attachments pages link are copied into the folder.
    pub copy_files: bool,
    /// Whether many files changed at once are read in only once the user
    /// says so (`ASK_MASS_CHANGE_KEY`).
    pub ask_mass_change: bool,
    /// The spaces neither written nor read, every other one being both.
    pub unmirrored: Vec<String>,
    /// Whether the vault was restored from a snapshot since the folder was
    /// last chosen ([`RESTORED_KEY`]).
    pub restored: bool,
    /// The folder adopted in place as one space's, if it was.
    pub adopted: Option<Adoption>,
}

/// A folder of notes adopted in place: it is `space_id`'s folder, its
/// pages' files directly below it, and no other space is mirrored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Adoption {
    pub space_id: String,
    /// The `.md` files no page took at adoption, by path, each with the
    /// [`content_hash`] of its bytes then: not read as a new file until they
    /// change.
    pub left_alone: std::collections::BTreeMap<String, String>,
}

impl Adoption {
    /// Whether the file at `path` is one left alone at adoption, unchanged.
    pub fn leaves_alone(&self, path: &str, bytes: &[u8]) -> bool {
        self.left_alone
            .get(path)
            .is_some_and(|hash| *hash == content_hash(bytes))
    }
}

/// The hash an [`Adoption`] keeps of a file's bytes.
pub fn content_hash(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

pub async fn settings(pool: &SqlitePool) -> Result<Settings, AppError> {
    let rows = sqlx::query!(
        "SELECT key, value FROM app_settings WHERE key IN (?, ?, ?, ?, ?, ?, ?)",
        FOLDER_KEY,
        READ_BACK_KEY,
        COPY_FILES_KEY,
        ASK_MASS_CHANGE_KEY,
        UNMIRRORED_KEY,
        RESTORED_KEY,
        ADOPTED_KEY,
    )
    .fetch_all(pool)
    .await?;
    let value = |key: &str| {
        rows.iter()
            .find(|row| row.key == key)
            .map(|row| row.value.clone())
    };
    // Unreadable, it stops the mirror rather than mirror a space by mistake.
    let unmirrored = match value(UNMIRRORED_KEY) {
        Some(json) => serde_json::from_str(&json).map_err(|e| {
            AppError::validation(format!(
                "the mirror's unmirrored spaces cannot be read: {e}"
            ))
        })?,
        None => Vec::new(),
    };
    // Unreadable, it stops the mirror rather than lay the folder out as
    // another's, which would move every file the user wrote.
    let adopted = value(ADOPTED_KEY)
        .map(|json| serde_json::from_str(&json))
        .transpose()
        .map_err(|e| AppError::validation(format!("the mirror's adoption cannot be read: {e}")))?;
    Ok(Settings {
        folder: value(FOLDER_KEY),
        read_back: value(READ_BACK_KEY).as_deref() != Some("false"),
        copy_files: value(COPY_FILES_KEY).as_deref() == Some("true"),
        ask_mass_change: value(ASK_MASS_CHANGE_KEY).as_deref() != Some("false"),
        unmirrored,
        restored: value(RESTORED_KEY).is_some(),
        adopted,
    })
}

/// The folder was chosen or adopted: the mirror resumes after a restore.
pub async fn clear_restored(db: impl SqliteExecutor<'_>) -> Result<(), AppError> {
    sqlx::query!("DELETE FROM app_settings WHERE key = ?", RESTORED_KEY)
        .execute(db)
        .await?;
    Ok(())
}

/// Drop everything the mirror keeps in the app's data: every folder's page
/// states and its record of copies. It then writes each page as new, leaves
/// a file that differs from its page as it is, and removes nothing.
pub fn forget_everything(app_data_dir: &Path) -> std::io::Result<()> {
    remove_dir_if_any(&app_data_dir.join("mirror"))
}

/// Store the folder's [`Adoption`], or with `None` drop it.
pub async fn set_adoption(
    db: impl SqliteExecutor<'_>,
    adoption: Option<&Adoption>,
) -> Result<(), AppError> {
    let Some(adoption) = adoption else {
        sqlx::query!("DELETE FROM app_settings WHERE key = ?", ADOPTED_KEY)
            .execute(db)
            .await?;
        return Ok(());
    };
    let value = serde_json::to_string(adoption)?;
    let now = crate::db::now_ms();
    sqlx::query!(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at",
        ADOPTED_KEY,
        value,
        now,
    )
    .execute(db)
    .await?;
    Ok(())
}

pub async fn set_unmirrored(pool: &SqlitePool, spaces: &[String]) -> Result<(), AppError> {
    let value = serde_json::to_string(spaces)?;
    let now = crate::db::now_ms();
    sqlx::query!(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at",
        UNMIRRORED_KEY,
        value,
        now,
    )
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn set_read_back(db: impl SqliteExecutor<'_>, read_back: bool) -> Result<(), AppError> {
    set_flag(db, READ_BACK_KEY, read_back).await
}

pub async fn set_copy_files(pool: &SqlitePool, copy_files: bool) -> Result<(), AppError> {
    set_flag(pool, COPY_FILES_KEY, copy_files).await
}

pub async fn set_ask_mass_change(pool: &SqlitePool, ask: bool) -> Result<(), AppError> {
    set_flag(pool, ASK_MASS_CHANGE_KEY, ask).await
}

async fn set_flag(db: impl SqliteExecutor<'_>, key: &str, on: bool) -> Result<(), AppError> {
    let value = if on { "true" } else { "false" };
    let now = crate::db::now_ms();
    sqlx::query!(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at",
        key,
        value,
        now,
    )
    .execute(db)
    .await?;
    Ok(())
}

/// The device the folder's marker names, `None` when it has none.
pub fn marker_device(root: &Path) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(root.join(MARKER_NAME)) {
        Ok(text) => Ok(Some(text.trim().to_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub fn write_marker(root: &Path, device_id: &str) -> std::io::Result<()> {
    write_atomic(&root.join(MARKER_NAME), format!("{device_id}\n").as_bytes())
}

/// `bytes` at `path`, all or nothing: written to a temporary file beside it,
/// synced, then renamed over it.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    write_atomic_over(path, bytes, || true).map(drop)
}

/// [`write_atomic`] over a file another program may save: once the bytes are
/// synced, `unchanged` says whether the file at `path` is still the one the
/// caller read, and one that is not is left as it is. Returns the file's
/// metadata as written, read from the temporary file before the rename;
/// `None` when nothing was written.
///
/// A save landing between that answer and the rename is still written over:
/// the check narrows the window to that gap, and does not close it.
pub fn write_atomic_over(
    path: &Path,
    bytes: &[u8],
    unchanged: impl FnOnce() -> bool,
) -> std::io::Result<Option<std::fs::Metadata>> {
    let name = path
        .file_name()
        .ok_or_else(|| std::io::Error::other(format!("{} names no file", path.display())))?;
    let temp = path.with_file_name(format!(".{}.agaric-tmp", name.to_string_lossy()));
    let written = std::fs::File::create(&temp)
        .and_then(|mut file| {
            file.write_all(bytes)?;
            file.sync_all()
        })
        // By path once closed, as the mirror's scan stats the file.
        .and_then(|()| std::fs::metadata(&temp));
    let renamed = written.and_then(|written| {
        if !unchanged() {
            return Ok(None);
        }
        std::fs::rename(&temp, path).map(|()| Some(written))
    });
    if !matches!(renamed, Ok(Some(_))) {
        // The temporary file is ours; what failed is reported, not this.
        let _ = std::fs::remove_file(&temp);
    }
    renamed
}

/// `path`'s bytes, `None` when there is no file.
pub fn read_optional(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// One text the mirror wrote for a page: its exact bytes, and for each of its
/// lines the id of the block that starts there, `None` on every other line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shadow {
    pub text: String,
    pub line_ids: Vec<Option<String>>,
    /// The page's buffer from the read `text` was written from, the base an
    /// ingest saves against; `None` in a state written before ingests.
    #[serde(default)]
    pub buffer: Option<String>,
    /// The page's render `text` was written from, the base a later write
    /// splices against ([`super::splice::splice`]); `None` in a state written
    /// before it was kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub render: Option<Render>,
}

/// A page's render: its text and the id of the block starting on each line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Render {
    pub text: String,
    pub line_ids: Vec<Option<String>>,
}

impl Render {
    pub fn of(file: &crate::commands::pages::PageFile) -> Self {
        Self {
            text: file.text.clone(),
            line_ids: file.line_ids.clone(),
        }
    }
}

impl Shadow {
    /// The base [`super::splice::splice`] takes from this text.
    pub fn base(&self) -> Option<(&str, &[Option<String>])> {
        let render = self.render.as_ref()?;
        Some((render.text.as_str(), render.line_ids.as_slice()))
    }
}

/// A page's file as the mirror last wrote it: the path below the folder,
/// `/`-separated, and the last texts written, newest last.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageState {
    pub path: String,
    pub shadows: Vec<Shadow>,
    /// Where the page's file was when it was adopted in place, and
    /// the title it had then: the file's place from then on
    /// ([`super::paths::adopted_layout`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin: Option<Pin>,
    /// The page's buffer when its file was adopted: nothing is written for
    /// the page while it is unchanged since.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adopted_buffer: Option<String>,
}

/// An adopted file's path below the folder and its page's title then.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pin {
    pub path: String,
    pub title: String,
}

impl PageState {
    pub fn newest(&self) -> Option<&Shadow> {
        self.shadows.last()
    }

    /// Record `shadow` as written at `path`, keeping the last
    /// `SHADOWS_KEPT` texts.
    pub fn record(&mut self, path: String, shadow: Shadow) {
        self.adopted_buffer = None;
        self.path = path;
        if self.newest() != Some(&shadow) {
            self.shadows.push(shadow);
        }
        let excess = self.shadows.len().saturating_sub(SHADOWS_KEPT);
        self.shadows.drain(..excess);
    }
}

/// This device's last op as of the folder's last pass, kept outside the
/// vault so that a vault restored from a backup, or a new one, is told from
/// the one that wrote the folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Head {
    pub seq: i64,
    /// The op's hash, `None` when the op log no longer held the op.
    pub hash: Option<String>,
    /// The vault was found older than the folder: kept, so the pause
    /// outlasts compaction of the op that told it.
    #[serde(default)]
    pub older: bool,
}

/// The file holding a folder's [`Head`], beside its pages' states: not a
/// `.json`, which [`StateDir::load`] reads as a page's.
const HEAD_NAME: &str = "head";

/// The file holding a folder's record of copies ([`super::assets::Copies`]),
/// beside its pages' states: not a `.json` either.
const COPIES_NAME: &str = "copies";

/// The per-page state files of the folder the mirror writes:
/// `mirror/folders/<key>/<PAGE_ID>.json` in the app data dir, one directory
/// per folder, so a page whose file another folder held is never read as one
/// whose file vanished from this one, and coming back to a folder finds its
/// files as it left them. Binding moves nothing, so a crash cannot lose them.
pub struct StateDir {
    base: PathBuf,
    folder: Option<String>,
    dir: Option<PathBuf>,
}

impl StateDir {
    /// Bound to no folder: it loads nothing and saves nothing.
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            base: app_data_dir.join("mirror"),
            folder: None,
            dir: None,
        }
    }

    fn dir(&self) -> std::io::Result<&Path> {
        self.dir
            .as_deref()
            .ok_or_else(|| std::io::Error::other("the mirror's states are bound to no folder"))
    }

    fn file(&self, page_id: &str) -> std::io::Result<PathBuf> {
        Ok(self.dir()?.join(format!("{page_id}.json")))
    }

    /// The head saved with the folder's last pass, `None` before the first.
    pub fn head(&self) -> Result<Option<Head>, AppError> {
        match read_optional(&self.dir()?.join(HEAD_NAME))? {
            Some(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            None => Ok(None),
        }
    }

    pub fn save_head(&self, head: &Head) -> Result<(), AppError> {
        let dir = self.dir()?;
        std::fs::create_dir_all(dir)?;
        write_atomic(&dir.join(HEAD_NAME), &serde_json::to_vec(head)?)?;
        Ok(())
    }

    /// Every page's state. A file that does not parse is skipped with a
    /// warning: its page is then written as a new one, which the guard keeps
    /// from overwriting a file that differs.
    pub fn load(&self) -> std::io::Result<HashMap<String, PageState>> {
        let mut states = HashMap::new();
        let Some(dir) = &self.dir else {
            return Ok(states);
        };
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(states),
            Err(e) => return Err(e),
        };
        for entry in entries {
            let path = entry?.path();
            let Some(page_id) = path
                .file_name()
                .and_then(std::ffi::OsStr::to_str)
                .and_then(|n| n.strip_suffix(".json"))
            else {
                continue;
            };
            let parsed = std::fs::read(&path)
                .map_err(AppError::from)
                .and_then(|bytes| Ok(serde_json::from_slice::<PageState>(&bytes)?));
            match parsed {
                Ok(state) => {
                    states.insert(page_id.to_owned(), state);
                }
                Err(e) => {
                    tracing::warn!(path = %path.display(), error = %e, "unreadable mirror state");
                }
            }
        }
        Ok(states)
    }

    pub fn save(&self, page_id: &str, state: &PageState) -> Result<(), AppError> {
        let file = self.file(page_id)?;
        std::fs::create_dir_all(file.parent().unwrap_or(&file))?;
        write_atomic(&file, &serde_json::to_vec(state)?)?;
        Ok(())
    }

    pub fn delete(&self, page_id: &str) -> std::io::Result<()> {
        match std::fs::remove_file(self.file(page_id)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    fn dir_for(&self, folder: &str) -> PathBuf {
        let key: String = blake3::hash(folder.as_bytes())
            .to_hex()
            .chars()
            .take(32)
            .collect();
        self.base.join("folders").join(key)
    }

    /// Bind the states to `folder`'s. Returns whether they changed.
    pub fn bind(&mut self, folder: &str) -> std::io::Result<bool> {
        if self.folder.as_deref() == Some(folder) {
            return Ok(false);
        }
        self.adopt_legacy(folder)?;
        self.dir = Some(self.dir_for(folder));
        self.folder = Some(folder.to_owned());
        Ok(true)
    }

    /// Drop `folder`'s states and its head: the mirror then writes every
    /// page there as new, which the guard keeps from overwriting a file that
    /// differs, and removes no file there. Its record of copies stays: they
    /// are still the copies the mirror wrote there.
    pub fn forget(&self, folder: &str) -> std::io::Result<()> {
        let entries = match std::fs::read_dir(self.dir_for(folder)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        for entry in entries {
            let entry = entry?;
            if entry.file_name() != COPIES_NAME {
                std::fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }

    /// Where `folder`'s record of copies is kept.
    pub fn copies_file(&self, folder: &str) -> PathBuf {
        self.dir_for(folder).join(COPIES_NAME)
    }

    /// The record written before each folder kept its own,
    /// `mirror/copies.json`, becomes `folder`'s: the folder the mirror writes
    /// when it is found. One rename, so a crash leaves it adopted or still to
    /// adopt. The mirror's task alone calls this, never the status, which
    /// binds a folder before the mirror writes there.
    pub fn adopt_legacy_copies(&self, folder: &str) -> std::io::Result<()> {
        let legacy = self.base.join("copies.json");
        if !legacy.exists() {
            return Ok(());
        }
        std::fs::create_dir_all(self.dir_for(folder))?;
        std::fs::rename(legacy, self.copies_file(folder))
    }

    /// States written before each folder kept its own directory, in
    /// `mirror/state`: they are the folder `mirror/folder` names, or, naming
    /// none, `folder`'s. Each step can be repeated, so a crash between them
    /// is finished on the next bind.
    fn adopt_legacy(&self, folder: &str) -> std::io::Result<()> {
        let legacy = self.base.join("state");
        let named = self.base.join("folder");
        if legacy.exists() {
            let owner = match std::fs::read_to_string(&named) {
                Ok(owner) => owner,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => folder.to_owned(),
                Err(e) => return Err(e),
            };
            let target = self.dir_for(&owner);
            if target.exists() {
                tracing::warn!(
                    legacy = %legacy.display(),
                    "mirror states of an earlier layout left in place: the folder has its own"
                );
                return Ok(());
            }
            std::fs::create_dir_all(self.base.join("folders"))?;
            match std::fs::rename(&legacy, &target) {
                // Adopted meanwhile by the status's own bind.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                renamed => renamed?,
            }
        }
        match std::fs::remove_file(&named) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

fn remove_dir_if_any(dir: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
