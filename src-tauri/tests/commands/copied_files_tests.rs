//! A copy of a block shows the files attached to the block it was copied
//! from, pasted or duplicated, and owns them: what happens to one block's file
//! leaves the other's alone.

use crate::prelude::*;
use agaric_core::ulid::AttachmentId;
use tempfile::TempDir;

use super::page_cmd_tests::{dup_child, dup_page, last_seq, ops_after};

struct Notes {
    pool: SqlitePool,
    mat: Materializer,
    dir: TempDir,
    page: BlockId,
}

/// A block's text and its files' names and ids, in the order they are listed.
type Shown = (String, Vec<(String, String)>);

impl Notes {
    async fn new() -> Self {
        let (pool, dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        mat.set_app_data_dir(dir.path().to_path_buf());
        let page = dup_page(&pool, &mat, "Trip").await;
        Self {
            pool,
            mat,
            dir,
            page,
        }
    }

    async fn line(&self, parent: &BlockId, text: &str) -> BlockId {
        dup_child(&self.pool, &self.mat, parent, text).await
    }

    async fn attach(&self, block: &BlockId, name: &str, mime: &str) -> AttachmentRow {
        add_attachment_with_bytes_inner(
            &self.pool,
            DEV,
            &self.mat,
            self.dir.path(),
            block.clone(),
            name.into(),
            mime.into(),
            name.as_bytes().to_vec(),
        )
        .await
        .unwrap()
    }

    async fn edit(&self, block: &BlockId, text: String) {
        edit_block_inner(&self.pool, DEV, &self.mat, block.clone(), text)
            .await
            .unwrap();
    }

    async fn set_text(&self, block: &BlockId, key: &str, value: &str) {
        set_property_inner(
            &self.pool,
            DEV,
            &self.mat,
            block.as_str().into(),
            key.into(),
            Some(value.into()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
    }

    async fn layout(&self, block: &BlockId) -> Vec<(String, String)> {
        sqlx::query_as(
            "SELECT key, value_text FROM block_properties \
             WHERE block_id = ? AND key LIKE 'image%' ORDER BY key",
        )
        .bind(block.as_str())
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    async fn copied(&self, blocks: &[&BlockId]) -> String {
        settle(&self.mat).await;
        let ids = blocks.iter().map(|id| (*id).clone()).collect();
        get_blocks_source_inner(&self.pool, ids, true)
            .await
            .unwrap()
    }

    async fn paste(&self, anchor: &BlockId, text: String) -> WithOps<PastedBlocks> {
        self.paste_input(
            anchor,
            PasteInput::Blocks {
                text,
                cut: Vec::new(),
            },
        )
        .await
    }

    async fn paste_input(&self, anchor: &BlockId, input: PasteInput) -> WithOps<PastedBlocks> {
        let pasted = capture_op_refs(paste_blocks_inner(
            &self.pool,
            DEV,
            &self.mat,
            anchor.clone(),
            input,
            None,
        ))
        .await
        .unwrap();
        settle(&self.mat).await;
        pasted
    }

    async fn shown(&self, block: &BlockId) -> Shown {
        let text: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(&self.pool)
            .await
            .unwrap();
        let files = sqlx::query_as(
            "SELECT filename, id FROM attachments WHERE block_id = ? ORDER BY created_at, id",
        )
        .bind(block.as_str())
        .fetch_all(&self.pool)
        .await
        .unwrap();
        (text, files)
    }

    async fn names(&self, block: &BlockId) -> Vec<String> {
        let (_, files) = self.shown(block).await;
        files.into_iter().map(|(name, _)| name).collect()
    }

    async fn bytes(&self, id: &str) -> Result<Vec<u8>, AppError> {
        read_attachment_inner(&self.pool, self.dir.path(), AttachmentId::from_trusted(id)).await
    }
}

/// Each pasted block holds its source's files, in order, under ids of its own,
/// and its text names its own: a picture and a linked file in it do not point
/// back at the source's. One undo takes the blocks and their files away.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pasted_copy_holds_the_files_of_its_source_as_its_own() {
    let notes = Notes::new().await;
    let source = notes.line(&notes.page, "photos").await;
    let child = notes.line(&source, "").await;
    let end = notes.line(&notes.page, "end").await;
    notes.attach(&source, "beach.png", "image/png").await;
    notes
        .attach(&source, "map [1], 2.pdf", "application/pdf")
        .await;
    notes.set_text(&source, "image_alignment", "left").await;
    notes
        .set_text(&source, "image_caption", "At\nthe beach")
        .await;
    notes.set_text(&source, "image_width", "50").await;
    let inline = notes.attach(&child, "sea.png", "image/png").await;
    let linked = notes.attach(&child, "trip.pdf", "application/pdf").await;
    notes.attach(&child, "notes.txt", "text/plain").await;
    notes
        .edit(
            &child,
            format!(
                "![sea](attachment:{}) and [trip](attachment:{})",
                inline.id, linked.id
            ),
        )
        .await;
    let before = [notes.shown(&source).await, notes.shown(&child).await];

    let text = notes.copied(&[&source]).await;
    let pasted = notes.paste(&end, text).await;

    assert_eq!(pasted.inner.warnings, Vec::<String>::new());
    let [copy, copied_child] = &pasted.inner.blocks[..] else {
        panic!("two blocks: {:?}", pasted.inner.blocks)
    };
    let (copy_text, copy_files) = notes.shown(&copy.id).await;
    assert_eq!(
        copy_text, "photos",
        "the text holds no line about the files"
    );
    assert_eq!(
        notes.names(&copy.id).await,
        ["beach.png", "map [1], 2.pdf"],
        "the names as they were"
    );
    let layout = notes.layout(&source).await;
    assert_eq!(layout.len(), 3);
    assert_eq!(notes.layout(&copy.id).await, layout, "the picture's layout");
    let (child_text, child_files) = notes.shown(&copied_child.id).await;
    let id_of = |name: &str| {
        let found = child_files.iter().find(|(held, _)| held == name);
        found.map(|(_, id)| id.clone()).expect(name)
    };
    assert_eq!(
        child_text,
        format!(
            "![sea](attachment:{}) and [trip](attachment:{})",
            id_of("sea.png"),
            id_of("trip.pdf")
        ),
        "the copy's text shows the copy's files"
    );
    assert_eq!(
        notes.names(&copied_child.id).await,
        ["sea.png", "trip.pdf", "notes.txt"]
    );
    for (name, id) in copy_files.iter().chain(&child_files) {
        assert_eq!(notes.bytes(id).await.unwrap(), name.as_bytes());
        assert!(
            before
                .iter()
                .all(|(_, held)| held.iter().all(|(_, old)| old != id)),
            "{name} is the copy's own"
        );
    }
    assert_eq!(
        [notes.shown(&source).await, notes.shown(&child).await],
        before,
        "the source is as it was"
    );

    undo_ops_inner(&notes.pool, DEV, &notes.mat, pasted.op_refs)
        .await
        .unwrap();
    settle(&notes.mat).await;
    for (_, id) in copy_files.iter().chain(&child_files) {
        assert!(notes.bytes(id).await.is_err(), "undone in one step");
    }
    assert_eq!(
        [notes.shown(&source).await, notes.shown(&child).await],
        before,
        "and the source still is"
    );
}

/// The source deleted for good, and the file taken off the copy, each leave
/// the other block's file readable once the file cleanup has run.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_copy_and_its_source_lose_their_files_apart() {
    let notes = Notes::new().await;
    for (case, purge_source) in [("source purged", true), ("removed from the copy", false)] {
        let source = notes.line(&notes.page, case).await;
        let end = notes.line(&notes.page, "end").await;
        let held = notes
            .attach(&source, &format!("{case}.png"), "image/png")
            .await;
        let text = notes.copied(&[&source]).await;
        let pasted = notes.paste(&end, text).await;
        let copy = pasted.inner.blocks[0].id.clone();
        let (_, files) = notes.shown(&copy).await;
        let copied = files[0].1.clone();

        let (kept, gone) = if purge_source {
            delete_block_inner(&notes.pool, DEV, &notes.mat, source.clone())
                .await
                .unwrap();
            purge_block_inner(&notes.pool, DEV, &notes.mat, source.clone())
                .await
                .unwrap();
            (copied, held.id.to_string())
        } else {
            let id = AttachmentId::from_trusted(&copied);
            delete_attachment_inner(&notes.pool, DEV, &notes.mat, notes.dir.path(), id)
                .await
                .unwrap();
            (held.id.to_string(), copied)
        };
        settle(&notes.mat).await;
        agaric_lib::materializer::cleanup_orphaned_attachments(&notes.pool, None, notes.dir.path())
            .await
            .unwrap();

        assert!(notes.bytes(&gone).await.is_err(), "{case}: one is gone");
        assert_eq!(
            notes.bytes(&kept).await.unwrap(),
            format!("{case}.png").as_bytes(),
            "{case}: the other stays"
        );
    }
}

/// A source in the Trash still gives its files. One deleted for good, or whose
/// file was removed, no longer can: the text arrives, and the reply names the
/// file that did not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_source_gone_before_the_paste_gives_its_text_and_names_the_file() {
    let notes = Notes::new().await;
    let source = notes.line(&notes.page, "photos").await;
    let end = notes.line(&notes.page, "end").await;
    notes.attach(&source, "beach.png", "image/png").await;
    let text = notes.copied(&[&source]).await;

    delete_block_inner(&notes.pool, DEV, &notes.mat, source.clone())
        .await
        .unwrap();
    let pasted = notes.paste(&end, text.clone()).await;
    assert_eq!(pasted.inner.warnings, Vec::<String>::new(), "in the Trash");
    assert_eq!(notes.names(&pasted.inner.blocks[0].id).await, ["beach.png"]);

    purge_block_inner(&notes.pool, DEV, &notes.mat, source)
        .await
        .unwrap();
    let pasted = notes.paste(&end, text).await;
    assert_eq!(
        pasted.inner.warnings,
        ["`beach.png` was not pasted: it has been removed since the copy"]
    );
    assert_eq!(
        notes.shown(&pasted.inner.blocks[0].id).await,
        ("photos".to_owned(), Vec::new())
    );
}

/// A file whose bytes are not on this device is copied as the file it is: the
/// copy waits for the same bytes its source does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_missing_on_this_device_is_copied_with_what_it_is() {
    let notes = Notes::new().await;
    let source = notes.line(&notes.page, "photos").await;
    let end = notes.line(&notes.page, "end").await;
    let held = notes.attach(&source, "beach.png", "image/png").await;
    std::fs::remove_file(notes.dir.path().join(&held.fs_path)).unwrap();

    let text = notes.copied(&[&source]).await;
    let pasted = notes.paste(&end, text).await;

    let rows: Vec<(String, i64, String, Option<String>)> = sqlx::query_as(
        "SELECT mime_type, size_bytes, fs_path, content_hash FROM attachments WHERE block_id = ?",
    )
    .bind(pasted.inner.blocks[0].id.as_str())
    .fetch_all(&notes.pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [(
            held.mime_type,
            held.size_bytes,
            held.fs_path,
            held.content_hash
        )]
    );
}

/// A copy pasted into an empty block, and into another space, brings the
/// files there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_copy_takes_its_files_into_an_empty_block_and_another_space() {
    let notes = Notes::new().await;
    let source = notes.line(&notes.page, "photos").await;
    notes.attach(&source, "beach.png", "image/png").await;
    let empty = notes.line(&notes.page, "").await;
    ensure_test_space_b(&notes.pool).await;
    mark_block_as_space(&notes.pool, TEST_SPACE_B_ID).await;
    let other = create_page_in_space_inner(
        &notes.pool,
        DEV,
        &notes.mat,
        None,
        "Elsewhere".into(),
        TEST_SPACE_B_ID.into(),
    )
    .await
    .unwrap();
    let elsewhere = notes.line(&other, "here").await;
    let text = notes.copied(&[&source]).await;

    let splice = PasteSplice {
        before: String::new(),
        after: String::new(),
        remaining: None,
    };
    let input = PasteInput::Blocks {
        text: text.clone(),
        cut: Vec::new(),
    };
    paste_blocks_inner(
        &notes.pool,
        DEV,
        &notes.mat,
        empty.clone(),
        input,
        Some(splice),
    )
    .await
    .unwrap();
    assert_eq!(notes.shown(&empty).await.0, "photos");
    assert_eq!(notes.names(&empty).await, ["beach.png"]);

    let pasted = notes.paste(&elsewhere, text).await;
    assert_eq!(notes.names(&pasted.inner.blocks[0].id).await, ["beach.png"]);
}

/// Duplicate copies the files of the block and of each line under it, in the
/// one undo step the copy is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_duplicate_holds_the_files_of_its_source_as_its_own() {
    let notes = Notes::new().await;
    let source = notes.line(&notes.page, "photos").await;
    let child = notes.line(&source, "").await;
    notes.attach(&source, "beach.png", "image/png").await;
    let inline = notes.attach(&child, "sea.png", "image/png").await;
    notes
        .edit(&child, format!("![sea](attachment:{})", inline.id))
        .await;
    // As a highlight in the file does; the key takes any attachment.
    notes
        .set_text(&child, "pdf_attachment", inline.id.as_str())
        .await;
    settle(&notes.mat).await;
    let seq = last_seq(&notes.pool).await;

    let copies = capture_op_refs(duplicate_block_inner(
        &notes.pool,
        DEV,
        &notes.mat,
        source.clone(),
    ))
    .await
    .unwrap();
    settle(&notes.mat).await;

    let [copy, copied_child] = &copies.inner[..] else {
        panic!("two blocks: {:?}", copies.inner)
    };
    assert_eq!(notes.names(&copy.id).await, ["beach.png"]);
    let (text, files) = notes.shown(&copied_child.id).await;
    assert_eq!(text, format!("![sea](attachment:{})", files[0].1));
    assert_ne!(files[0].1, inline.id.as_str());
    assert_eq!(
        ops_after(&notes.pool, seq).await,
        [
            "create_block",
            "create_block",
            "set_property",
            "add_attachment",
            "add_attachment"
        ],
        "an op for each file"
    );
    assert_eq!(copies.op_refs.len(), 5, "all in one undo step");
    let highlighted: String = sqlx::query_scalar(
        "SELECT value_text FROM block_properties WHERE block_id = ? AND key = 'pdf_attachment'",
    )
    .bind(copied_child.id.as_str())
    .fetch_one(&notes.pool)
    .await
    .unwrap();
    assert_eq!(highlighted, files[0].1, "a highlight is in the copy's file");
}

/// A line of text from elsewhere that looks like a copy's file line is text:
/// it gives no block another's file.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn text_from_elsewhere_naming_a_file_stays_text() {
    let notes = Notes::new().await;
    let source = notes.line(&notes.page, "photos").await;
    notes.attach(&source, "beach.png", "image/png").await;
    let end = notes.line(&notes.page, "end").await;
    let text = notes.copied(&[&source]).await;

    let pasted = notes
        .paste_input(&end, PasteInput::Text { text: text.clone() })
        .await;

    assert_eq!(
        notes.shown(&pasted.inner.blocks[0].id).await,
        (text.trim_end().to_owned(), Vec::new())
    );
}
