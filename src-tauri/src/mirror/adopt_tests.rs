//! Adopting a folder of notes in place, against a test pool and a
//! temporary folder: each note imported with the folder import, then the
//! folder adopted as the space's mirror folder.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tempfile::TempDir;

use super::super::ingest::Ingest;
use super::super::read_back::MASS_CHANGE;
use super::super::{Mirror, MirrorState, Pause};
use super::*;
use crate::commands::edit_block_inner;
use crate::commands::mirror::{
    adopt_mirror_folder_inner, get_mirror_status_inner, list_adoption_folder,
    preview_mirror_adoption_inner, read_adoption_file, set_mirror_folder_inner,
};
use crate::commands::pages::import_markdown_inner;
use crate::commands::tests::common::{
    DEV, TEST_SPACE_ID, ensure_test_space, mark_block_as_space, settle,
};
use crate::db::init_pool;
use crate::materializer::Materializer;
use agaric_core::ulid::BlockId;
use agaric_store::property_names::PropertyNames;

/// A note as another editor writes it: its own front matter order, `*`
/// bullets, a nested list in four-space indents, and a link to a note the
/// folder does not hold.
const PLAN: &str = "---\ntags: [work]\naliases: [Roadmap]\n---\n* First step\n    * Its detail\n* Second step, see [[Missing note]]\n";

struct Fx {
    pool: SqlitePool,
    mat: Materializer,
    state: MirrorState,
    vault: PathBuf,
    data: PathBuf,
    /// Each list of held space folders the mirror told, in order.
    told_held: Arc<Mutex<Vec<Vec<String>>>>,
    told_warnings: Arc<Mutex<Vec<String>>>,
    _dirs: [TempDir; 3],
}

impl Fx {
    /// A vault with the test space, the mirror off, and a folder of notes.
    async fn new(notes: &[(&str, &str)]) -> Self {
        let db = TempDir::new().unwrap();
        let pool = init_pool(&db.path().join("test.db")).await.unwrap();
        let mat = Materializer::new(pool.clone());
        ensure_test_space(&pool).await;
        mark_block_as_space(&pool, TEST_SPACE_ID).await;
        let data = TempDir::new().unwrap();
        let folder = TempDir::new().unwrap();
        for (path, text) in notes {
            let file = folder.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        Self {
            pool,
            mat,
            state: MirrorState::new(data.path().to_path_buf()),
            vault: folder.path().to_path_buf(),
            data: data.path().to_path_buf(),
            told_held: Arc::default(),
            told_warnings: Arc::default(),
            _dirs: [db, data, folder],
        }
    }

    fn folder(&self) -> String {
        self.vault.to_str().unwrap().to_owned()
    }

    /// Each of `paths` imported as the folder import imports it.
    async fn import(&self, paths: &[&str]) -> Vec<AdoptFile> {
        let mut files = Vec::new();
        for path in paths {
            let content = std::fs::read_to_string(self.vault.join(path)).unwrap();
            let imported = import_markdown_inner(
                &self.pool,
                DEV,
                &self.mat,
                &self.data,
                content,
                Some((*path).to_owned()),
                TEST_SPACE_ID.to_owned(),
                None,
            )
            .await
            .unwrap();
            files.push(AdoptFile {
                path: (*path).to_owned(),
                page_id: imported.page_id,
            });
        }
        settle(&self.mat).await;
        files
    }

    /// Edit the page's block at `index` of its first level to `content`.
    async fn edit(&self, page_id: &str, index: i64, content: &str) {
        let block: String = sqlx::query_scalar(
            "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position LIMIT 1 OFFSET ?",
        )
        .bind(page_id)
        .bind(index)
        .fetch_one(&self.pool)
        .await
        .unwrap();
        let block = BlockId::from_trusted(&block);
        edit_block_inner(&self.pool, DEV, &self.mat, block, content.into())
            .await
            .unwrap();
    }

    /// Set the page's `key` to the text `value`.
    async fn set(&self, page_id: &str, key: &str, value: &str) {
        let page = crate::ulid::verify_active(&self.pool, &BlockId::from_trusted(page_id))
            .await
            .unwrap();
        let value = Some(value.to_owned());
        crate::commands::properties::set_property_inner(
            &self.pool,
            DEV,
            &self.mat,
            page,
            key.into(),
            value,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
    }

    async fn adopt(&self, files: Vec<AdoptFile>) -> Result<super::super::MirrorStatus, AppError> {
        adopt_mirror_folder_inner(
            &self.pool,
            DEV,
            &self.state,
            self.folder(),
            TEST_SPACE_ID.to_owned(),
            files,
            true,
        )
        .await
    }

    async fn mirror(&self) -> Mirror {
        let told = Arc::clone(&self.told_held);
        let warned = Arc::clone(&self.told_warnings);
        let ingest = Ingest {
            pool: self.pool.clone(),
            materializer: self.mat.clone(),
            notify: Arc::new(move |event| warned.lock().unwrap().extend(event.report.warnings)),
            notify_held: Arc::new(move |folders| told.lock().unwrap().push(folders)),
            notify_paused: Arc::new(|_| {}),
        };
        Mirror::open(self.pool.clone(), DEV.to_owned(), self.state.clone())
            .await
            .unwrap()
            .with_ingest(ingest)
    }

    async fn ticks(&self, mirror: &mut Mirror, n: usize) {
        for _ in 0..n {
            settle(&self.mat).await;
            mirror.tick().await.unwrap();
            settle(&self.mat).await;
        }
    }

    /// Every file below the vault, hidden ones left out, with its text.
    fn files(&self) -> BTreeMap<String, String> {
        let mut found = Vec::new();
        files_below(&self.vault, &self.vault, false, &mut found).unwrap();
        found
            .into_iter()
            .map(|path| {
                let text = std::fs::read_to_string(self.vault.join(&path)).unwrap();
                (path, text)
            })
            .collect()
    }

    async fn first_block(&self, page_id: &str) -> String {
        sqlx::query_scalar!(
            r#"SELECT id AS "id!: String" FROM blocks
                WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position LIMIT 1"#,
            page_id,
        )
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }
}

#[tokio::test]
async fn adopting_a_folder_rewrites_moves_and_adds_no_file() {
    let fx = Fx::new(&[
        ("Projects/Plan.md", PLAN),
        ("Inbox.md", "A loose thought\n"),
        // A name the mirror would write as `Why_.md`: it stays as it is.
        ("Why?.md", "A question\n"),
        ("diagram.png", "not really a png"),
    ])
    .await;
    let files = fx
        .import(&["Projects/Plan.md", "Inbox.md", "Why?.md"])
        .await;
    let before = fx.files();
    let status = fx.adopt(files).await.unwrap();
    assert_eq!(status.adopted_space.as_deref(), Some(TEST_SPACE_ID));
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 3).await;
    // No file for the page the link to a missing note created, and none of
    // the space folder a mirror of space folders would write.
    assert_eq!(fx.files(), before);
    assert_eq!(
        get_mirror_status_inner(&fx.pool, DEV, &fx.state)
            .await
            .unwrap()
            .diverged,
        Vec::new()
    );
}

#[tokio::test]
async fn an_edit_in_agaric_rewrites_only_its_lines_of_an_adopted_file() {
    let fx = Fx::new(&[("Projects/Plan.md", PLAN)]).await;
    let files = fx.import(&["Projects/Plan.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    let first = fx.first_block(&page).await;
    edit_block_inner(
        &fx.pool,
        DEV,
        &fx.mat,
        BlockId::from_trusted(&first),
        "First step, done".into(),
    )
    .await
    .unwrap();
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(
        fx.files()["Projects/Plan.md"],
        // The edited block's line in Agaric's form; every other line as written.
        PLAN.replace("* First step\n", "- First step, done\n")
    );
}

#[tokio::test]
async fn an_edit_in_agaric_keeps_the_crlf_line_ends_of_an_adopted_file() {
    let plan = PLAN.replace('\n', "\r\n");
    let fx = Fx::new(&[("Projects/Plan.md", &plan)]).await;
    let files = fx.import(&["Projects/Plan.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    let first = fx.first_block(&page).await;
    edit_block_inner(
        &fx.pool,
        DEV,
        &fx.mat,
        BlockId::from_trusted(&first),
        "First step, done".into(),
    )
    .await
    .unwrap();
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(
        fx.files()["Projects/Plan.md"],
        plan.replace("* First step\r\n", "- First step, done\r\n")
    );
}

#[tokio::test]
async fn a_renamed_page_renames_its_adopted_file_in_its_folder() {
    let fx = Fx::new(&[("Projects/Plan.md", PLAN)]).await;
    let files = fx.import(&["Projects/Plan.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    let rename = |title: &'static str| {
        edit_block_inner(
            &fx.pool,
            DEV,
            &fx.mat,
            BlockId::from_trusted(&page),
            title.into(),
        )
    };
    rename("Projects/Roadmap 2027").await.unwrap();
    fx.ticks(&mut mirror, 2).await;
    // Renamed where it is, with the user's own bytes.
    let files = fx.files();
    assert_eq!(files.get("Projects/Plan.md"), None);
    assert_eq!(files["Projects/Roadmap 2027.md"], PLAN);
    // Its namespace changed: it moves to the path the mirror names.
    rename("Archive/Roadmap 2027").await.unwrap();
    fx.ticks(&mut mirror, 2).await;
    let files = fx.files();
    assert_eq!(files.get("Projects/Roadmap 2027.md"), None);
    assert_eq!(files["Archive/Roadmap 2027.md"], PLAN);
}

#[tokio::test]
async fn an_outside_edit_to_an_adopted_file_is_read_into_its_page() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    std::fs::write(fx.vault.join("Inbox.md"), "A loose thought, kept\n").unwrap();
    fx.ticks(&mut mirror, 3).await;
    let first = fx.first_block(&page).await;
    let content = sqlx::query_scalar!("SELECT content FROM blocks WHERE id = ?", first)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    assert_eq!(content.as_deref(), Some("A loose thought, kept"));
}

#[tokio::test]
async fn a_note_no_page_took_is_left_alone_until_it_changes() {
    let fx = Fx::new(&[
        ("Inbox.md", "A loose thought\n"),
        ("Skipped.md", "Not imported\n"),
    ])
    .await;
    let files = fx.import(&["Inbox.md"]).await;
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 3).await;
    let titles = || async {
        list_all_pages_in_space_inner(&fx.pool, TEST_SPACE_ID, None)
            .await
            .unwrap()
            .into_iter()
            .filter_map(|page| page.content)
            .collect::<Vec<_>>()
    };
    assert!(!titles().await.contains(&"Skipped".to_owned()));
    // Changed, it is a new note, read onto a page of the adopted space.
    std::fs::write(fx.vault.join("Skipped.md"), "Now wanted\n").unwrap();
    fx.ticks(&mut mirror, 3).await;
    assert!(titles().await.contains(&"Skipped".to_owned()));
}

/// Red: one page's file that is not UTF-8 failed the whole adoption. It is left
/// as it is, listed as such, and not written over when its page changes.
#[tokio::test]
async fn a_page_whose_file_is_not_utf_8_leaves_that_file_alone() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n"), ("Old.md", "Cafe\n")]).await;
    let files = fx.import(&["Inbox.md", "Old.md"]).await;
    let old = files[1].page_id.clone();
    let bytes = b"Caf\xe9\n";
    std::fs::write(fx.vault.join("Old.md"), bytes).unwrap();

    let preview = preview_mirror_adoption_inner(
        &fx.pool,
        DEV,
        &fx.state,
        fx.folder(),
        TEST_SPACE_ID.to_owned(),
        files.clone(),
    )
    .await
    .unwrap();
    assert_eq!(preview.left_alone, ["Old.md"]);

    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 3).await;
    let status = || get_mirror_status_inner(&fx.pool, DEV, &fx.state);
    let quiet = status().await.unwrap();
    assert_eq!((quiet.failed, quiet.diverged), (Vec::new(), Vec::new()));

    fx.edit(&old, 0, "Changed in Agaric").await;
    fx.ticks(&mut mirror, 3).await;
    assert_eq!(std::fs::read(fx.vault.join("Old.md")).unwrap(), bytes);
    let status = status().await.unwrap();
    assert_eq!(status.failed.len() + status.diverged.len(), 1, "{status:?}");
}

#[tokio::test]
async fn the_preview_shows_what_a_later_write_changes_and_what_is_left_alone() {
    // An Obsidian `^id` marker no block refers to: the import takes it out of
    // its block's text, so Agaric writes the line without it.
    let messy = "A thought ^abc123\n";
    let fx = Fx::new(&[
        ("Clean.md", "A loose thought\n"),
        ("Messy.md", messy),
        ("notes.org", "* An org note\n"),
        ("Skipped.md", "Not imported\n"),
    ])
    .await;
    let files = fx.import(&["Clean.md", "Messy.md"]).await;
    let preview = preview_mirror_adoption_inner(
        &fx.pool,
        DEV,
        &fx.state,
        fx.folder(),
        TEST_SPACE_ID.to_owned(),
        files,
    )
    .await
    .unwrap();
    assert_eq!(
        preview
            .changes
            .iter()
            .map(|c| c.path.as_str())
            .collect::<Vec<_>>(),
        ["Messy.md"]
    );
    assert_eq!(preview.changes[0].before, messy);
    assert_ne!(preview.changes[0].after, messy);
    assert_eq!(preview.left_alone, ["Skipped.md", "notes.org"]);
}

#[tokio::test]
async fn adoption_refuses_a_file_outside_the_folder_and_a_mirror_already_on() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    let page_id = files[0].page_id.clone();
    let escaping = vec![AdoptFile {
        path: "../Inbox.md".into(),
        page_id: page_id.clone(),
    }];
    assert!(matches!(
        fx.adopt(escaping).await,
        Err(AppError::Validation { message: why, .. }) if why.contains("no Markdown file of the folder")
    ));
    let other = TempDir::new().unwrap();
    set_mirror_folder_inner(
        &fx.pool,
        DEV,
        &fx.state,
        Some(other.path().to_str().unwrap().to_owned()),
        true,
    )
    .await
    .unwrap();
    assert!(matches!(
        fx.adopt(files).await,
        Err(AppError::Validation { message: why, .. }) if why.contains("turn the mirror off")
    ));
}

#[tokio::test]
async fn turning_the_mirror_off_gives_an_adopted_folder_back() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    fx.adopt(files).await.unwrap();
    assert!(fx.vault.join(store::MARKER_NAME).exists());
    let status = set_mirror_folder_inner(&fx.pool, DEV, &fx.state, None, true)
        .await
        .unwrap();
    assert_eq!(status.adopted_space, None);
    assert!(!fx.vault.join(store::MARKER_NAME).exists());
    // Never then taken for a folder of space folders, whose layout moves files.
    assert!(matches!(
        set_mirror_folder_inner(&fx.pool, DEV, &fx.state, Some(fx.folder()), true).await,
        Err(AppError::Validation { message: why, .. }) if why.contains("must be empty")
    ));
}

#[tokio::test]
async fn an_adopted_file_deleted_outside_agaric_moves_its_page_to_the_trash() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n"), ("Other.md", "Kept\n")]).await;
    let files = fx.import(&["Inbox.md", "Other.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    std::fs::remove_file(fx.vault.join("Inbox.md")).unwrap();
    fx.ticks(&mut mirror, 5).await;
    let deleted = sqlx::query_scalar!("SELECT deleted_at FROM blocks WHERE id = ?", page)
        .fetch_one(&fx.pool)
        .await
        .unwrap();
    assert!(deleted.is_some(), "the page is in the Trash");
    assert_eq!(
        fx.files().get("Inbox.md"),
        None,
        "and its file is not written again"
    );
}

#[tokio::test]
async fn choosing_another_folder_gives_the_adopted_one_back_and_choosing_it_again_keeps_it() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    fx.adopt(files).await.unwrap();
    let again = set_mirror_folder_inner(&fx.pool, DEV, &fx.state, Some(fx.folder()), true)
        .await
        .unwrap();
    assert_eq!(again.adopted_space.as_deref(), Some(TEST_SPACE_ID));
    let other = TempDir::new().unwrap();
    let moved = set_mirror_folder_inner(
        &fx.pool,
        DEV,
        &fx.state,
        Some(other.path().to_str().unwrap().to_owned()),
        true,
    )
    .await
    .unwrap();
    assert_eq!(moved.adopted_space, None);
    assert!(!fx.vault.join(store::MARKER_NAME).exists());
}

/// Mark the vault restored from a daily snapshot, as the restore does.
async fn restored(fx: &Fx) {
    sqlx::query("INSERT INTO app_settings (key, value, updated_at) VALUES (?, 'true', 0)")
        .bind(store::RESTORED_KEY)
        .execute(&fx.pool)
        .await
        .unwrap();
}

async fn paused(fx: &Fx) -> Option<Pause> {
    get_mirror_status_inner(&fx.pool, DEV, &fx.state)
        .await
        .unwrap()
        .paused
}

/// A snapshot from before the folder was adopted leaves the mirror off and
/// its pause set: adopting a folder ends the pause, as choosing one does.
#[tokio::test]
async fn adopting_a_folder_ends_the_pause_a_restore_left() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    restored(&fx).await;
    let files = fx.import(&["Inbox.md"]).await;
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 1).await;
    assert_eq!(paused(&fx).await, None);
}

/// A snapshot from after the adoption drops the states that say which file is
/// which page's, so choosing the folder again cannot resume it: the pause
/// is left by turning the mirror off and opening the folder again,
/// which resumes it and changes no file.
#[tokio::test]
async fn turning_the_mirror_off_ends_an_adopted_folders_pause_after_a_restore() {
    let fx = Fx::new(&[("Inbox.md", "* A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    fx.adopt(files.clone()).await.unwrap();
    let before = fx.files();
    restored(&fx).await;
    store::forget_everything(&fx.data).unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 1).await;
    assert_eq!(paused(&fx).await, Some(Pause::Restored));

    // Chosen again, it stays paused and adopted.
    set_mirror_folder_inner(&fx.pool, DEV, &fx.state, Some(fx.folder()), true)
        .await
        .unwrap();
    fx.ticks(&mut mirror, 1).await;
    assert_eq!(paused(&fx).await, Some(Pause::Restored));

    set_mirror_folder_inner(&fx.pool, DEV, &fx.state, None, true)
        .await
        .unwrap();
    fx.adopt(files).await.unwrap();
    fx.ticks(&mut mirror, 3).await;
    assert_eq!(paused(&fx).await, None);
    assert_eq!(fx.files(), before);
}

/// The other two pauses a folder of space folders leaves by being chosen
/// again: a vault older than the folder, and an emptied folder.
#[tokio::test]
async fn an_adopted_folder_emptied_or_older_than_its_vault_is_paused() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 1).await;
    let inbox = fx.vault.join("Inbox.md");

    let text = std::fs::read(&inbox).unwrap();
    std::fs::remove_file(&inbox).unwrap();
    fx.ticks(&mut mirror, 1).await;
    assert_eq!(paused(&fx).await, Some(Pause::Emptied));
    std::fs::write(&inbox, text).unwrap();
    fx.ticks(&mut mirror, 1).await;
    assert_eq!(paused(&fx).await, None, "its files back, it resumes");

    let mut states = StateDir::new(&fx.data);
    states.bind(&fx.folder()).unwrap();
    let head = states.head().unwrap().unwrap();
    states
        .save_head(&store::Head {
            older: true,
            ..head
        })
        .unwrap();
    fx.ticks(&mut mirror, 1).await;
    assert_eq!(paused(&fx).await, Some(Pause::Behind));
}

/// Whether changes are read back is the user's answer when they adopt.
#[tokio::test]
async fn adopting_a_folder_keeps_the_read_back_chosen() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    let request = Request {
        folder: &fx.vault,
        space_id: TEST_SPACE_ID,
        files: &files,
        read_back: false,
    };
    adopt(&fx.pool, DEV, &fx.state, request).await.unwrap();
    assert!(!store::settings(&fx.pool).await.unwrap().read_back);
}

/// The settings of an adoption are written together: one that fails part way
/// leaves none, so the next folder chosen is not taken for one space's.
#[tokio::test]
async fn an_adoption_that_fails_part_way_leaves_no_setting() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    let before = store::settings(&fx.pool).await.unwrap();
    sqlx::query(
        "CREATE TRIGGER crash BEFORE INSERT ON app_settings WHEN NEW.key = 'mirror.folder' \
         BEGIN SELECT RAISE(ABORT, 'crash'); END",
    )
    .execute(&fx.pool)
    .await
    .unwrap();
    let request = Request {
        folder: &fx.vault,
        space_id: TEST_SPACE_ID,
        files: &files,
        read_back: false,
    };
    let failed = adopt(&fx.pool, DEV, &fx.state, request).await;
    assert!(failed.is_err_and(|e| e.to_string().contains("crash")));
    assert_eq!(store::settings(&fx.pool).await.unwrap(), before);
}

/// The user's own note goes to the OS trash, not away for good, when its
/// page is trashed in Agaric. Read back through the trash's own listing,
/// which the trash crate offers on Linux and Windows.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_page_trashed_in_agaric_sends_its_adopted_file_to_the_os_trash() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n"), ("Other.md", "Kept\n")]).await;
    let files = fx.import(&["Inbox.md", "Other.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    crate::commands::delete_block_inner(&fx.pool, DEV, &fx.mat, BlockId::from_trusted(&page))
        .await
        .unwrap();
    fx.ticks(&mut mirror, 2).await;

    assert_eq!(fx.files().get("Inbox.md"), None);
    let vault = fx.vault.canonicalize().unwrap();
    let trashed: Vec<_> = trash::os_limited::list()
        .unwrap()
        .into_iter()
        .filter(|item| item.name == "Inbox.md" && item.original_parent == vault)
        .collect();
    assert_eq!(trashed.len(), 1, "the note is in the OS trash");
    trash::os_limited::purge_all(trashed).unwrap();
}

/// Many notes of the vault removed outside Agaric at once, some at its top
/// and some in a subfolder, none past the limit alone, hold reading back, as
/// a mass change in a space's folder does, instead of trashing every page.
/// The hold names the space, as a space folder's does, in the status and the
/// notice alike.
#[tokio::test]
async fn many_notes_removed_from_an_adopted_folder_ask_before_trashing_their_pages() {
    let notes: Vec<(String, String)> = (0..=MASS_CHANGE)
        .map(|n| {
            let folder = if n % 2 == 0 { "" } else { "Old/" };
            (format!("{folder}Note {n}.md"), format!("Note {n}\n"))
        })
        .chain([("Kept.md".to_owned(), "Kept\n".to_owned())])
        .collect();
    let refs: Vec<(&str, &str)> = notes
        .iter()
        .map(|(p, t)| (p.as_str(), t.as_str()))
        .collect();
    let fx = Fx::new(&refs).await;
    let paths: Vec<&str> = notes.iter().map(|(p, _)| p.as_str()).collect();
    let files = fx.import(&paths).await;
    fx.adopt(files.clone()).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    for (path, _) in notes.iter().filter(|(path, _)| path.starts_with("Note")) {
        std::fs::remove_file(fx.vault.join(path)).unwrap();
    }
    std::fs::remove_dir_all(fx.vault.join("Old")).unwrap();
    fx.ticks(&mut mirror, 6).await;

    let trashed = sqlx::query_scalar!(
        r#"SELECT COUNT(*) AS "n!: i64" FROM blocks WHERE page_id = id AND deleted_at IS NOT NULL"#
    )
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    assert_eq!(trashed, 0, "no page is trashed unasked");
    let status = get_mirror_status_inner(&fx.pool, DEV, &fx.state)
        .await
        .unwrap();
    assert!(!status.read_back, "reading back waits for the user");
    assert_eq!(status.held, ["TestSpace"]);
    assert!(
        status
            .failed
            .iter()
            .any(|failure| failure.path == "TestSpace" && failure.page_id.is_empty()),
        "{:?}",
        status.failed
    );
    assert_eq!(
        *fx.told_held.lock().unwrap(),
        [vec!["TestSpace".to_owned()]]
    );
}

/// Logseq is import-only: its graph is never adopted in place.
#[tokio::test]
async fn a_logseq_graph_is_refused_with_the_way_to_import_it() {
    for marker in ["logseq/config.edn", "pages/A.md"] {
        let mut notes = vec![(marker, "x\n")];
        if marker == "pages/A.md" {
            notes.push(("journals/2026_11_18.md", "- y\n"));
        }
        let fx = Fx::new(&notes).await;
        let preview = preview_mirror_adoption_inner(
            &fx.pool,
            DEV,
            &fx.state,
            fx.folder(),
            TEST_SPACE_ID.to_owned(),
            Vec::new(),
        )
        .await;
        assert!(
            matches!(&preview, Err(AppError::Validation { message, .. }) if message.contains("import it instead")),
            "{marker}: {preview:?}"
        );
        assert!(matches!(
            fx.adopt(Vec::new()).await,
            Err(AppError::Validation { message, .. }) if message.contains("import it instead")
        ));
    }
}

/// A block Agaric reads as other text, as an Obsidian `^id` no block refers
/// to, keeps its line in the adopted file when another block of its page is
/// edited in Agaric: the render at adoption is the base the write splices
/// against.
#[tokio::test]
async fn an_edit_in_agaric_keeps_the_lines_agaric_reads_otherwise_in_an_adopted_file() {
    let own = "- A thought ^abc123\n- Second\n";
    let fx = Fx::new(&[("Messy.md", own)]).await;
    let files = fx.import(&["Messy.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    let second: String = sqlx::query_scalar!(
        r#"SELECT id AS "id!: String" FROM blocks
            WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position DESC LIMIT 1"#,
        page,
    )
    .fetch_one(&fx.pool)
    .await
    .unwrap();
    edit_block_inner(
        &fx.pool,
        DEV,
        &fx.mat,
        BlockId::from_trusted(&second),
        "SECOND".into(),
    )
    .await
    .unwrap();
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(fx.files()["Messy.md"], own.replace("- Second", "- SECOND"));
}

/// A front matter line no property can hold is a block at the page's top, which
/// its file does not hold: the file keeps its own lines as another block is
/// edited in Agaric, until a property changes, which moves that one to the body,
/// where an edit of the file then leaves it.
#[tokio::test]
async fn front_matter_kept_as_text_leaves_the_adopted_files_own_lines() {
    let own = "---\nrating: 4\naño: 1967\n---\n* One\n* Two\n";
    let fx = Fx::new(&[("Book.md", own)]).await;
    let files = fx.import(&["Book.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(fx.files()["Book.md"], own);

    fx.edit(&page, 1, "ONE").await;
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(fx.files()["Book.md"], own.replace("* One", "- ONE"));

    fx.set(&page, "rating", "5").await;
    fx.ticks(&mut mirror, 2).await;

    let written = "---\nrating: 5\n---\n\naño: 1967\n\n- ONE\n* Two\n";
    assert_eq!(fx.files()["Book.md"], written);

    std::fs::write(fx.vault.join("Book.md"), written.replace("Two", "TWO")).unwrap();
    fx.ticks(&mut mirror, 4).await;
    let blocks: Vec<String> = sqlx::query_scalar(
        "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position",
    )
    .bind(&page)
    .fetch_all(&fx.pool)
    .await
    .unwrap();
    assert_eq!(blocks, ["año: 1967", "ONE", "TWO"]);
}

/// An edit outside the app of a file whose front matter the import kept a line
/// of as text is read in, and the line stays where the file has it.
#[tokio::test]
async fn an_outside_edit_keeps_the_front_matter_line_a_block_has_as_text() {
    let own = "---\nrating: 4\ncreated_at: 2020-01-02\n---\n* One\n* Two\n";
    let fx = Fx::new(&[("Book.md", own)]).await;
    let files = fx.import(&["Book.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    let blocks = async || {
        sqlx::query_as::<_, (String, String)>(
            "SELECT id, content FROM blocks
             WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position",
        )
        .bind(&page)
        .fetch_all(&fx.pool)
        .await
        .unwrap()
    };
    let held = blocks().await;

    for (was, is) in [("Two", "TWO"), ("One", "ONE")] {
        let edited = fx.files()["Book.md"].replace(was, is);
        std::fs::write(fx.vault.join("Book.md"), &edited).unwrap();
        fx.ticks(&mut mirror, 4).await;
        assert_eq!(fx.files()["Book.md"], edited, "{is}");
    }

    let texts = ["created_at: 2020-01-02", "ONE", "TWO"];
    let now: Vec<(String, String)> = held
        .into_iter()
        .zip(texts)
        .map(|((id, _), text)| (id, text.to_owned()))
        .collect();
    assert_eq!(blocks().await, now);
    assert_eq!(*fx.told_warnings.lock().unwrap(), Vec::<String>::new());
}

/// An edit in the app that no write has reached yet is not lost to one outside
/// it: the file takes both, its front matter kept, and the page keeps its own.
#[tokio::test]
async fn an_outside_edit_of_kept_front_matter_takes_the_apps_own_edit_too() {
    let own = "---\nrating: 4\ncreated_at: 2020-01-02\n---\n* One\n* Two\n";
    let fx = Fx::new(&[("Book.md", own)]).await;
    let files = fx.import(&["Book.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;

    fx.edit(&page, 1, "ONE-app").await;
    std::fs::write(fx.vault.join("Book.md"), own.replace("Two", "TWO")).unwrap();
    fx.ticks(&mut mirror, 4).await;

    let both = own.replace("* One", "- ONE-app").replace("Two", "TWO");
    assert_eq!(fx.files()["Book.md"], both);
    let blocks: Vec<String> = sqlx::query_scalar(
        "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position",
    )
    .bind(&page)
    .fetch_all(&fx.pool)
    .await
    .unwrap();
    assert_eq!(blocks, ["created_at: 2020-01-02", "ONE-app", "TWO"]);
}

/// A value its property refuses is a line the front matter can be read with, so
/// it is told from the block by its id alone.
#[tokio::test]
async fn a_refused_value_stays_once_in_the_adopted_file_over_edits_of_its_body() {
    let own = "---\npriority: someday\n---\n* One\n* Two\n";
    let fx = Fx::new(&[("Book.md", own)]).await;
    let files = fx.import(&["Book.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;

    fx.edit(&page, 1, "ONE").await;
    fx.ticks(&mut mirror, 2).await;
    fx.edit(&page, 2, "TWO").await;
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(
        fx.files()["Book.md"],
        own.replace("* One", "- ONE").replace("* Two", "- TWO")
    );

    fx.edit(&page, 0, "Someday").await;
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(fx.files()["Book.md"], "Someday\n\n- ONE\n- TWO\n");
}

fn rendered(text: &str, line_ids: &[Option<String>]) -> PageFile {
    PageFile {
        text: text.to_owned(),
        line_ids: line_ids.to_vec(),
        buffer: String::new(),
        property_names: PropertyNames::default(),
    }
}

/// A page whose front matter is all read has no block of it: each block of the
/// file is the page's in the same place, also when another stands first since
/// the import, or when the first opens as a front matter line does.
#[test]
fn blocks_of_an_adopted_file_are_not_taken_for_its_front_matter() {
    let id = |id: &str| Some(id.to_owned());
    for (text, render, line_ids) in [
        (
            "---\nrating: 4\n---\n- One\n- Two\n",
            "---\nrating: 4\n---\n- Two\n- One\n",
            [None, None, None, id("A"), id("B"), None].as_slice(),
        ),
        (
            "---\nmood: wild\n---\nmood: calm\n\n- Two\n",
            "---\nmood: wild\n---\nmood: calm\n\n- Two\n",
            &[None, None, None, id("A"), None, id("B"), None],
        ),
    ] {
        assert_eq!(
            seed_line_ids(text, &rendered(render, line_ids)),
            line_ids,
            "{text}"
        );
    }
}

/// The block a front matter line was kept in is given that line of the file.
#[test]
fn a_kept_front_matter_line_is_the_one_its_block_opens_with() {
    let id = |id: &str| Some(id.to_owned());
    let text = "---\nrating: 4\naño: 1967\n---\n- One\n";
    let render = "---\nrating: 4\n---\n\naño: 1967\n\n- One\n";
    let render_ids = [None, None, None, None, id("A"), None, id("B"), None];
    assert_eq!(
        seed_line_ids(text, &rendered(render, &render_ids)),
        [None, None, id("A"), None, id("B"), None]
    );
}

/// The import takes no block from a heading that repeats the file's name, so the
/// file holds as many blocks as the page with its kept line.
#[tokio::test]
async fn front_matter_kept_as_text_is_not_taken_for_the_adopted_files_title_heading() {
    let own = "---\nrating: 4\naño: 1967\n---\n# Book\n\n* One\n";
    let fx = Fx::new(&[("Book.md", own)]).await;
    let files = fx.import(&["Book.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(fx.files()["Book.md"], own);

    fx.set(&page, "rating", "5").await;
    fx.ticks(&mut mirror, 2).await;
    assert_eq!(
        fx.files()["Book.md"],
        "---\nrating: 5\n---\n\naño: 1967\n\n- One\n"
    );
}

/// Once the property holds the value, the front matter is its own again and the
/// block stands in the body, where a later write leaves it.
#[tokio::test]
async fn front_matter_kept_as_text_is_the_bodys_once_its_property_holds_the_value() {
    let fx = Fx::new(&[("Book.md", "---\nmood: wild\n---\n* One\n* Two\n")]).await;
    crate::commands::properties::create_property_def_inner(
        &fx.pool,
        DEV,
        &fx.mat,
        TEST_SPACE_ID,
        "mood".into(),
        "select".into(),
        Some(r#"["calm"]"#.into()),
    )
    .await
    .unwrap();
    let files = fx.import(&["Book.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;

    crate::commands::properties::update_property_def_options_inner(
        &fx.pool,
        DEV,
        &fx.mat,
        TEST_SPACE_ID,
        "mood".into(),
        r#"["calm","wild"]"#.into(),
    )
    .await
    .unwrap();
    fx.set(&page, "mood", "wild").await;
    fx.ticks(&mut mirror, 2).await;
    fx.edit(&page, 0, "Waiting for Anna").await;
    fx.ticks(&mut mirror, 2).await;
    fx.edit(&page, 1, "ONE").await;
    fx.ticks(&mut mirror, 2).await;

    assert_eq!(
        fx.files()["Book.md"],
        "---\nmood: wild\n---\nWaiting for Anna\n\n- ONE\n* Two\n"
    );
}

#[tokio::test]
async fn front_matter_kept_as_text_leaves_the_adopted_files_front_matter_once_edited() {
    let fx = Fx::new(&[("Book.md", "---\nrating: 4\naño: 1967\n---\n* One\n")]).await;
    let files = fx.import(&["Book.md"]).await;
    let page = files[0].page_id.clone();
    fx.adopt(files).await.unwrap();
    let mut mirror = fx.mirror().await;
    fx.ticks(&mut mirror, 2).await;

    fx.edit(&page, 0, "The year is 1967").await;
    fx.ticks(&mut mirror, 2).await;

    assert_eq!(
        fx.files()["Book.md"],
        "---\nrating: 4\n---\n\nThe year is 1967\n\n* One\n"
    );
}

/// A folder refused while another is adopted leaves the adoption as it was:
/// the adopted folder is given back only once the new one is taken.
#[tokio::test]
async fn a_refused_folder_leaves_the_adopted_one_adopted() {
    let fx = Fx::new(&[("Inbox.md", "A loose thought\n")]).await;
    let files = fx.import(&["Inbox.md"]).await;
    fx.adopt(files).await.unwrap();
    let busy = TempDir::new().unwrap();
    std::fs::write(busy.path().join("someone else's.txt"), "x").unwrap();
    let refused = set_mirror_folder_inner(
        &fx.pool,
        DEV,
        &fx.state,
        Some(busy.path().to_str().unwrap().to_owned()),
        true,
    )
    .await;
    assert!(
        matches!(refused, Err(AppError::Validation { .. })),
        "{refused:?}"
    );
    let status = get_mirror_status_inner(&fx.pool, DEV, &fx.state)
        .await
        .unwrap();
    assert_eq!(status.adopted_space.as_deref(), Some(TEST_SPACE_ID));
    assert_eq!(status.folder, Some(fx.folder()));
    assert!(fx.vault.join(store::MARKER_NAME).exists());
}

/// What the importer is served of a folder picked to adopt: every
/// file but the hidden ones, by path and size, and one file's bytes at a
/// time. The folder import is served the hidden ones too, as a
/// browser folder pick gives them.
#[tokio::test]
async fn a_folder_offered_for_adoption_is_listed_and_read_file_by_file() {
    let fx = Fx::new(&[
        ("Inbox.md", "A loose thought\n"),
        ("Projects/Plan.md", PLAN),
        ("diagram.png", "png"),
        (".obsidian/app.json", "{}"),
        (".agaric/space.json", "{\"name\":\"Work\"}"),
    ])
    .await;
    let inbox = FolderFile {
        path: "Inbox.md".into(),
        size_bytes: 16,
    };
    let plan = FolderFile {
        path: "Projects/Plan.md".into(),
        size_bytes: i64::try_from(PLAN.len()).unwrap(),
    };
    let diagram = FolderFile {
        path: "diagram.png".into(),
        size_bytes: 3,
    };
    let app = tauri::test::mock_app();
    let list = |hidden| list_adoption_folder(app.handle().clone(), fx.folder(), hidden);
    assert_eq!(
        list(false).await.unwrap(),
        [inbox.clone(), plan.clone(), diagram.clone()]
    );
    assert_eq!(
        list(true).await.unwrap(),
        [
            FolderFile {
                path: ".agaric/space.json".into(),
                size_bytes: 15
            },
            FolderFile {
                path: ".obsidian/app.json".into(),
                size_bytes: 2
            },
            inbox,
            plan,
            diagram,
        ]
    );
    use base64::Engine;
    let read = |path: &str| read_adoption_file(app.handle().clone(), fx.folder(), path.to_owned());
    for (path, text) in [
        ("Projects/Plan.md", PLAN),
        (".agaric/space.json", "{\"name\":\"Work\"}"),
    ] {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(read(path).await.unwrap())
            .unwrap();
        assert_eq!(bytes, text.as_bytes());
    }
    for refused in ["../outside.md", "/etc/passwd", "Projects", "Gone.md"] {
        assert!(
            matches!(read(refused).await, Err(AppError::Validation { .. })),
            "{refused}"
        );
    }
}
