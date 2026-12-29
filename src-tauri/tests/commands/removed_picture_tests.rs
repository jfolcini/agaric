//! A picture taken out of a block's text deletes its file, and one undo brings
//! text and file back (#8034). It must not take a file that something still
//! shows, nor one an undo needs, which each test here names.

use crate::prelude::*;
use agaric_core::ulid::AttachmentId;
use agaric_store::op::OpRef;
use tempfile::TempDir;

struct Notes {
    pool: SqlitePool,
    mat: Materializer,
    dir: TempDir,
    page: BlockId,
}

impl Notes {
    async fn new() -> Self {
        let (pool, dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        mat.set_app_data_dir(dir.path().to_path_buf());
        ensure_test_space(&pool).await;
        mark_block_as_space(&pool, TEST_SPACE_ID).await;
        let page =
            create_page_in_space_inner(&pool, DEV, &mat, None, "Trip".into(), TEST_SPACE_ID.into())
                .await
                .unwrap();
        Self {
            pool,
            mat,
            dir,
            page,
        }
    }

    async fn line(&self, text: &str) -> BlockId {
        create_block_inner(
            &self.pool,
            DEV,
            &self.mat,
            "content".into(),
            text.into(),
            Some(self.page.clone()),
            None,
        )
        .await
        .unwrap()
        .id
    }

    async fn attach(&self, block: &BlockId) -> (String, Vec<OpRef>) {
        let added = capture_op_refs(add_attachment_with_bytes_inner(
            &self.pool,
            DEV,
            &self.mat,
            self.dir.path(),
            block.clone(),
            "beach.png".into(),
            "image/png".into(),
            b"beach".to_vec(),
        ))
        .await
        .unwrap();
        (added.inner.id.as_str().to_owned(), added.op_refs)
    }

    async fn write(&self, block: &BlockId, text: &str) -> Vec<OpRef> {
        capture_op_refs(edit_block_inner(
            &self.pool,
            DEV,
            &self.mat,
            block.clone(),
            text.into(),
        ))
        .await
        .unwrap()
        .op_refs
    }

    /// A line whose text shows a picture attached to it.
    async fn line_with_picture(&self) -> (BlockId, String) {
        let line = self.line("").await;
        let (picture, _) = self.attach(&line).await;
        self.write(&line, &shown(&picture)).await;
        (line, picture)
    }

    /// Leave `line` with `picture` no longer in its text.
    async fn removed(&self, line: &BlockId, picture: &str) -> Vec<OpRef> {
        capture_op_refs(delete_removed_pictures_inner(
            &self.pool,
            DEV,
            &self.mat,
            line.clone(),
            vec![AttachmentId::from_trusted(picture)],
        ))
        .await
        .unwrap()
        .op_refs
    }

    async fn undo(&self, oldest_first: &[OpRef]) -> Result<Vec<OpRef>, AppError> {
        let newest_first = oldest_first.iter().rev().cloned().collect();
        let undone = undo_ops_inner(&self.pool, DEV, &self.mat, newest_first).await?;
        Ok(undone.into_iter().map(|r| r.new_op_ref).collect())
    }

    async fn redo(&self, undo: &OpRef) -> Result<UndoResult, AppError> {
        redo_page_op_inner(&self.pool, DEV, &self.mat, undo.device_id.clone(), undo.seq).await
    }

    async fn text(&self, block: &BlockId) -> String {
        get_block_inner(&self.pool, block.clone())
            .await
            .unwrap()
            .content
            .unwrap()
    }

    /// Whether the file opens, not only whether its row is there.
    async fn opens(&self, picture: &str) -> bool {
        read_attachment_inner(
            &self.pool,
            self.dir.path(),
            AttachmentId::from_trusted(picture),
        )
        .await
        .is_ok_and(|bytes| bytes == b"beach")
    }
}

fn shown(picture: &str) -> String {
    format!("![beach](attachment:{picture})")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_removed_picture_goes_and_one_undo_brings_text_and_file_back_8034() {
    let notes = Notes::new().await;
    let (line, picture) = notes.line_with_picture().await;

    let mut step = notes.write(&line, "gone").await;
    step.extend(notes.removed(&line, &picture).await);
    assert_eq!(step.len(), 2, "the edit and the delete are one step");
    assert!(!notes.opens(&picture).await, "the file goes with the text");

    let undone = notes.undo(&step).await.unwrap();
    assert_eq!(notes.text(&line).await, shown(&picture));
    assert!(notes.opens(&picture).await, "undo brings the file back");

    for op in undone.iter().rev() {
        notes.redo(op).await.unwrap();
    }
    assert_eq!(notes.text(&line).await, "gone");
    assert!(!notes.opens(&picture).await, "redo takes both again");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_undo_takes_back_a_paste_and_its_removal_8034() {
    let notes = Notes::new().await;
    let line = notes.line("").await;
    let (picture, mut step) = notes.attach(&line).await;
    step.extend(notes.write(&line, &shown(&picture)).await);
    step.extend(notes.write(&line, "gone").await);
    step.extend(notes.removed(&line, &picture).await);
    assert_eq!(step.len(), 4);

    let undone = notes.undo(&step).await.unwrap();
    assert_eq!(notes.text(&line).await, "");
    assert!(!notes.opens(&picture).await);
    for op in undone.iter().rev() {
        notes.redo(op).await.unwrap();
    }
    assert_eq!(notes.text(&line).await, "gone");
    assert!(!notes.opens(&picture).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_removed_picture_that_something_still_shows_stays_8034() {
    let notes = Notes::new().await;
    let kept = async |line: &BlockId, picture: &str, why: &str| {
        assert_eq!(notes.removed(line, picture).await, vec![], "{why}");
        assert!(notes.opens(picture).await, "{why}");
    };

    let (line, picture) = notes.line_with_picture().await;
    kept(&line, &picture, "its own text still names it").await;

    let copy = notes.line(&shown(&picture)).await;
    notes.write(&line, "gone").await;
    kept(&line, &picture, "another block names it").await;

    delete_block_inner(&notes.pool, DEV, &notes.mat, copy.clone())
        .await
        .unwrap();
    kept(&line, &picture, "a block in the Trash names it").await;

    let (owner, picture) = notes.line_with_picture().await;
    notes.write(&owner, "cut out").await;
    let elsewhere = notes.line("").await;
    kept(&elsewhere, &picture, "another block has it attached").await;

    let (line, picture) = notes.line_with_picture().await;
    set_property_inner(
        &notes.pool,
        DEV,
        &notes.mat,
        line.as_str().into(),
        "image_caption".into(),
        Some("The beach".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    notes.write(&line, "gone").await;
    kept(&line, &picture, "the block shows it with a caption").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_removed_picture_no_undo_could_bring_back_stays_8034() {
    let notes = Notes::new().await;
    let (line, picture) = notes.line_with_picture().await;
    notes.write(&line, "gone").await;
    // What op-log compaction leaves of an old attachment.
    let mut conn = notes.pool.begin().await.unwrap();
    agaric_store::op_log::enable_op_log_mutation_bypass(&mut conn)
        .await
        .unwrap();
    sqlx::query("DELETE FROM op_log WHERE op_type = 'add_attachment'")
        .execute(&mut *conn)
        .await
        .unwrap();
    agaric_store::op_log::disable_op_log_mutation_bypass(&mut conn)
        .await
        .unwrap();
    conn.commit().await.unwrap();

    assert_eq!(notes.removed(&line, &picture).await, vec![]);
    assert!(notes.opens(&picture).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_paste_keeps_a_picture_copied_to_another_block_since_8034() {
    let notes = Notes::new().await;
    let line = notes.line("").await;
    let (picture, mut step) = notes.attach(&line).await;
    step.extend(notes.write(&line, &shown(&picture)).await);
    let copy = notes.line(&shown(&picture)).await;

    let refused = notes.undo(&step).await.unwrap_err();
    assert!(matches!(refused, AppError::Validation { .. }), "{refused}");
    assert_eq!(notes.text(&line).await, shown(&picture), "nothing changed");
    assert!(notes.opens(&picture).await);

    notes.write(&copy, "gone").await;
    notes.undo(&step).await.unwrap();
    assert_eq!(notes.text(&line).await, "");
    assert!(!notes.opens(&picture).await);
}

/// The undo of a split leaves the new line in the Trash, with the picture in its text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paste_is_undone_though_a_block_in_the_trash_names_its_picture_8034() {
    let notes = Notes::new().await;
    let line = notes.line("").await;
    let (picture, mut step) = notes.attach(&line).await;
    step.extend(notes.write(&line, &shown(&picture)).await);
    let split_off = notes.line(&shown(&picture)).await;
    delete_block_inner(&notes.pool, DEV, &notes.mat, split_off)
        .await
        .unwrap();

    notes.undo(&step).await.unwrap();
    assert_eq!(notes.text(&line).await, "");
    assert!(!notes.opens(&picture).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redoing_a_removal_keeps_a_picture_copied_to_another_block_since_8034() {
    let notes = Notes::new().await;
    let (line, picture) = notes.line_with_picture().await;
    notes.write(&line, "gone").await;
    let removal = notes.removed(&line, &picture).await;
    let undone = notes.undo(&removal).await.unwrap();
    notes.line(&shown(&picture)).await;

    let refused = notes.redo(&undone[0]).await.unwrap_err();
    assert!(matches!(refused, AppError::Validation { .. }), "{refused}");
    assert!(notes.opens(&picture).await);
}
