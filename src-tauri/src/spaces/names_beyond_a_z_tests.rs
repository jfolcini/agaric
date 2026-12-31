//! A property whose name has letters beyond a to z, made by a later release on
//! one device and received by this one: everything that handles a property
//! handles it here, and only making a new such name is refused.

use std::sync::Arc;

use agaric_core::error::AppError;
use agaric_core::hash::compute_op_hash;
use agaric_core::ulid::{ActiveBlockId, BlockId};
use agaric_engine::apply::kernel::apply_op_projected;
use agaric_store::op::PropertyValueFields;
use agaric_store::op::{OpPayload, OpRef, PropertyDefState, PropertyList, PropertyListItem};
use agaric_store::op::{SetPropertyDefPayload, SetPropertyPayload};
use agaric_store::op_log::{OpRecord, ingest_remote_op_in_tx, serialize_inner_payload};
use agaric_store::space::{SpaceId, SpaceScope};
use tempfile::TempDir;

use super::bootstrap::SPACE_WORK_ULID;
use super::two_device_move_tests::{Device, settle};
use crate::commands::SourceSaveFlags;
use crate::commands::history::{redo_page_op_inner, undo_op_inner};
use crate::commands::mirror::set_mirror_folder_inner;
use crate::commands::pages::anchor_free;
use crate::db::CommandTx;
use crate::mirror::ingest::Ingest;
use crate::mirror::{Mirror, MirrorState};

/// Append `payload` on `dev` as a release that makes such names does: past the
/// checks of this one.
async fn write_as_a_later_release(dev: &Device, payload: OpPayload) {
    let mut tx = CommandTx::begin_immediate(&dev.pool, "later_release")
        .await
        .unwrap();
    let last: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE device_id = ?")
        .bind(dev.id)
        .fetch_one(&mut **tx)
        .await
        .unwrap();
    let seq = last + 1;
    let parent_seqs = Some(serde_json::to_string(&[(dev.id, last)]).unwrap());
    let op_type = payload.op_type_str().to_owned();
    let body = serialize_inner_payload(&payload).unwrap();
    let record = OpRecord {
        device_id: dev.id.to_owned(),
        seq,
        hash: compute_op_hash(dev.id, seq, parent_seqs.as_deref(), &op_type, &body),
        parent_seqs,
        op_type,
        payload: body,
        created_at: crate::db::now_ms(),
        block_id: payload.block_id().map(str::to_owned),
    };
    assert!(
        ingest_remote_op_in_tx(&mut tx, &record, "user", false)
            .await
            .unwrap()
    );
    apply_op_projected(&mut tx, &record, dev.mat.loro_state(), false)
        .await
        .unwrap();
    tx.enqueue_background(record);
    tx.commit_and_dispatch(&dev.mat).await.unwrap();
    dev.mat.flush_background().await.unwrap();
}

async fn set_as_a_later_release(dev: &Device, block: &BlockId, key: &str, value: &str) {
    let value = PropertyValueFields {
        value_text: Some(value.to_owned()),
        ..Default::default()
    };
    let payload = SetPropertyPayload::with_value(block.clone(), key.to_owned(), value);
    write_as_a_later_release(dev, OpPayload::SetProperty(payload)).await;
}

/// The device under test, and what a device on a later release sent it: a page
/// and a block with the undeclared `Größe`, and a definition of `Straße`.
struct Arrived {
    here: Device,
    later: Device,
    page: BlockId,
    block: BlockId,
}

impl Arrived {
    async fn new() -> Self {
        let (here, later) = (Device::new("device-A").await, Device::new("device-B").await);
        let page = later.page("Plan", SPACE_WORK_ULID).await;
        let block = later.block(&page, "table").await;
        for held_by in [&page, &block] {
            set_as_a_later_release(&later, held_by, "Größe", "groß").await;
        }
        let def = SetPropertyDefPayload {
            space_id: BlockId::from_trusted(SPACE_WORK_ULID),
            key: "Straße".to_owned(),
            def: Some(PropertyDefState {
                value_type: "text".to_owned(),
                options: None,
                multiple: false,
                description: None,
            }),
            prior: None,
        };
        write_as_a_later_release(&later, OpPayload::SetPropertyDef(def)).await;
        settle(&here, &later).await;
        Self {
            here,
            later,
            page,
            block,
        }
    }

    async fn held(&self, block: &BlockId) -> Vec<(String, String)> {
        self.here.text_properties(block).await
    }

    async fn set(&self, block: &BlockId, key: &str, value: &str) -> Result<OpRef, AppError> {
        let set = crate::commands::set_property_inner(
            &self.here.pool,
            self.here.id,
            &self.here.mat,
            ActiveBlockId::from(block.to_string()),
            key.to_owned(),
            Some(value.to_owned()),
            None,
            None,
            None,
            None,
            None,
        );
        let done = crate::commands::capture_op_refs(set).await?;
        self.here.mat.flush_background().await.unwrap();
        Ok(done.op_refs[0].clone())
    }

    async fn save_source(&self, edit: impl Fn(&str) -> String) -> Result<(), AppError> {
        let buffer = crate::commands::get_page_buffer_inner(&self.here.pool, self.page.as_str())
            .await
            .unwrap();
        let names = ["Größe", "Straße"].into_iter().collect();
        let (text, line_ids) = anchor_free(&edit(&buffer.source), &names);
        crate::commands::apply_page_source_inner(
            &self.here.pool,
            self.here.id,
            &self.here.mat,
            self.page.as_str(),
            text,
            buffer.source,
            SourceSaveFlags {
                merge: false,
                front_block: false,
                line_ids,
            },
        )
        .await?;
        self.here.mat.flush_background().await.unwrap();
        Ok(())
    }

    /// Both devices end alike, and the integrity check finds nothing.
    async fn close(self) {
        settle(&self.here, &self.later).await;
        super::two_device_move_tests::assert_same_notes(&self.here, &self.later).await;
        self.here.mat.shutdown();
        self.later.mat.shutdown();
    }
}

/// The mirror of [`Arrived::here`], with its page's file written.
struct Mirrored {
    mirror: Mirror,
    file: std::path::PathBuf,
    _dirs: [TempDir; 2],
}

impl Mirrored {
    async fn new(at: &Arrived) -> Self {
        let (data, folder) = (TempDir::new().unwrap(), TempDir::new().unwrap());
        let state = MirrorState::new(data.path().to_path_buf());
        let root = folder.path().to_str().unwrap().to_owned();
        set_mirror_folder_inner(&at.here.pool, at.here.id, &state, Some(root), true)
            .await
            .unwrap();
        let ingest = Ingest {
            pool: at.here.pool.clone(),
            materializer: at.here.mat.clone(),
            notify: Arc::new(|_| {}),
            notify_held: Arc::new(|_| {}),
            notify_paused: Arc::new(|_| {}),
        };
        let mut mirror = Mirror::open(at.here.pool.clone(), at.here.id.to_owned(), state)
            .await
            .unwrap()
            .with_ingest(ingest);
        mirror.tick().await.unwrap();
        Self {
            mirror,
            file: folder.path().join("Work").join("Plan.md"),
            _dirs: [data, folder],
        }
    }

    /// Change the file outside Agaric, and have the mirror read it in.
    async fn edit(&mut self, at: &Arrived, edit: impl Fn(&str) -> String) -> String {
        let text = std::fs::read_to_string(&self.file).unwrap();
        let edited = edit(&text);
        assert_ne!(edited, text, "the edit changes nothing");
        std::fs::write(&self.file, &edited).unwrap();
        // One tick sees the file, the next reads it in.
        self.mirror.tick().await.unwrap();
        self.mirror.tick().await.unwrap();
        at.here.mat.flush_background().await.unwrap();
        edited
    }
}

fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
    let owned = |(key, value): &(&str, &str)| ((*key).to_owned(), (*value).to_owned());
    expected.iter().map(owned).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn its_changes_are_recorded_in_the_history() {
    let at = Arrived::new().await;
    let recorded: Vec<String> = sqlx::query_scalar(
        "SELECT json_extract(payload, '$.block_id') FROM op_log
         WHERE is_replicated = 1 AND op_type = 'set_property'
           AND json_extract(payload, '$.key') = 'Größe' ORDER BY seq",
    )
    .fetch_all(&at.here.pool)
    .await
    .unwrap();
    assert_eq!(recorded, [at.page.to_string(), at.block.to_string()]);
    at.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_next_occurrence_of_a_repeating_task_keeps_it() {
    let at = Arrived::new().await;
    let text = |value: &str| Some(value.to_owned());
    at.set(&at.block, "repeat", "daily").await.unwrap();
    crate::commands::set_due_date_inner(
        &at.here.pool,
        at.here.id,
        &at.here.mat,
        ActiveBlockId::from(at.block.to_string()),
        text("2024-01-01"),
    )
    .await
    .unwrap();
    for state in ["TODO", "DONE"] {
        crate::commands::set_todo_state_inner(
            &at.here.pool,
            at.here.id,
            &at.here.mat,
            ActiveBlockId::from(at.block.to_string()),
            text(state),
        )
        .await
        .unwrap();
    }
    at.here.mat.flush_background().await.unwrap();

    let next: String = sqlx::query_scalar("SELECT id FROM blocks WHERE todo_state = 'TODO'")
        .fetch_one(&at.here.pool)
        .await
        .unwrap();
    let held = at.held(&BlockId::from_trusted(&next)).await;
    assert!(
        held.contains(&("Größe".to_owned(), "groß".to_owned())),
        "{held:?}"
    );
    at.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn its_value_changes_and_clears_and_both_undo_and_redo() {
    let at = Arrived::new().await;
    let here = &at.here;
    let changed = at.set(&at.block, "Größe", "klein").await.unwrap();
    assert_eq!(at.held(&at.block).await, pairs(&[("Größe", "klein")]));
    let undone = undo_op_inner(&here.pool, here.id, &here.mat, changed)
        .await
        .unwrap();
    assert_eq!(at.held(&at.block).await, pairs(&[("Größe", "groß")]));
    let undo = undone.new_op_ref;
    redo_page_op_inner(&here.pool, here.id, &here.mat, undo.device_id, undo.seq)
        .await
        .unwrap();
    assert_eq!(at.held(&at.block).await, pairs(&[("Größe", "klein")]));

    // Cleared everywhere, the name is still undone back.
    here.delete_property(&at.page, "Größe").await;
    let clear = crate::commands::delete_property_inner(
        &here.pool,
        here.id,
        &here.mat,
        ActiveBlockId::from(at.block.to_string()),
        "Größe".to_owned(),
    );
    let cleared = crate::commands::capture_op_refs(clear).await.unwrap();
    assert_eq!(at.held(&at.block).await, pairs(&[]));
    undo_op_inner(&here.pool, here.id, &here.mat, cleared.op_refs[0].clone())
        .await
        .unwrap();
    assert_eq!(at.held(&at.block).await, pairs(&[("Größe", "klein")]));
    at.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_duplicate_of_its_block_holds_it() {
    let at = Arrived::new().await;
    let here = &at.here;
    let copy =
        crate::commands::duplicate_block_inner(&here.pool, here.id, &here.mat, at.block.clone())
            .await
            .unwrap();
    assert_eq!(at.held(&copy[0].id).await, pairs(&[("Größe", "groß")]));
    at.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_as_markdown_saves_its_page_and_reads_only_names_the_space_has() {
    let at = Arrived::new().await;
    // The front matter's line, the block's line, and one under the definition.
    at.save_source(|text| {
        assert!(text.contains("Größe: groß"), "{text}");
        text.replace("Größe: groß", "Größe: breit")
            .replace("table ^", "table\nLänge:: 5 ^")
            .replace("Größe:: groß", "Größe:: klein\n  Straße:: Ring")
    })
    .await
    .unwrap();
    assert_eq!(at.held(&at.page).await, pairs(&[("Größe", "breit")]));
    assert_eq!(
        at.held(&at.block).await,
        pairs(&[("Größe", "klein"), ("Straße", "Ring")])
    );
    let (text, _) = at.here.row(&at.block).await.unwrap();
    assert_eq!(text, "table\nLänge:: 5", "a name the space lacks is text");

    // Text that would read as the property stays text through a save.
    at.here.edit(&at.block, "table\nGröße:: 5\nLänge:: 5").await;
    at.save_source(|text| text.replace("table", "desk"))
        .await
        .unwrap();
    let (text, _) = at.here.row(&at.block).await.unwrap();
    assert_eq!(text, "desk\nGröße:: 5\nLänge:: 5");
    assert_eq!(
        at.held(&at.block).await,
        pairs(&[("Größe", "klein"), ("Straße", "Ring")])
    );
    at.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_outside_edit_to_its_mirror_file_is_read_in() {
    let at = Arrived::new().await;
    let mut mirrored = Mirrored::new(&at).await;
    let edited = mirrored
        .edit(&at, |text| {
            text.replace("table", "desk")
                .replace("Größe:: groß", "Größe:: klein")
        })
        .await;

    let (text, _) = at.here.row(&at.block).await.unwrap();
    assert_eq!(text, "desk");
    assert_eq!(at.held(&at.block).await, pairs(&[("Größe", "klein")]));
    assert_eq!(std::fs::read_to_string(&mirrored.file).unwrap(), edited);

    // The block keeps its id when only the place of its property line changes.
    mirrored
        .edit(&at, |text| text.replace("  Größe::", "\n  Größe::"))
        .await;
    let live: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM blocks WHERE page_id = ?1 AND id != ?1 AND deleted_at IS NULL",
    )
    .bind(at.page.as_str())
    .fetch_all(&at.here.pool)
    .await
    .unwrap();
    assert_eq!(live, [at.block.to_string()]);
    at.close().await;
}

/// A line that was text when its file was written stays text once the name
/// arrives, however the file is edited then.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_name_that_arrives_turns_no_line_of_a_mirror_file_into_a_property() {
    let at = Arrived::new().await;
    at.here.edit(&at.block, "table\nLänge:: 5").await;
    let chair = at.here.block(&at.page, "chair\nLänge:: 5").await;
    let mut mirrored = Mirrored::new(&at).await;

    let other = at.later.page("Other", SPACE_WORK_ULID).await;
    set_as_a_later_release(&at.later, &other, "Länge", "9").await;
    settle(&at.here, &at.later).await;
    mirrored.mirror.tick().await.unwrap();

    mirrored
        .edit(&at, |text| text.replace("table", "desk"))
        .await;
    let (text, _) = at.here.row(&at.block).await.unwrap();
    assert_eq!(text, "desk\nLänge:: 5");
    let (text, _) = at.here.row(&chair).await.unwrap();
    assert_eq!(text, "chair\nLänge:: 5");
    assert_eq!(at.held(&at.block).await, pairs(&[("Größe", "groß")]));
    assert_eq!(at.held(&chair).await, pairs(&[]));
    at.close().await;
}

/// The one value of a name no definition declares goes from one block to
/// another in one save.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_as_markdown_moves_the_only_value_of_a_name() {
    let at = Arrived::new().await;
    let chair = at.here.block(&at.page, "chair").await;
    at.save_source(|text| text.replace("Größe: groß\n", ""))
        .await
        .unwrap();
    assert_eq!(at.held(&at.page).await, pairs(&[]));
    at.save_source(|text| {
        let without = text.replace("\n  Größe:: groß", "");
        format!("{}\n  Größe:: groß\n", without.trim_end())
    })
    .await
    .unwrap();
    assert_eq!(at.held(&at.block).await, pairs(&[]));
    assert_eq!(at.held(&chair).await, pairs(&[("Größe", "groß")]));
    at.close().await;
}

/// A tag's default under a name the space does not have is left out, and the
/// block that gets the tag is saved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tags_default_under_a_name_the_space_lacks_is_left_out() {
    let at = Arrived::new().await;
    let work = SpaceScope::Active(SpaceId::from_trusted(SPACE_WORK_ULID));
    let tag = crate::commands::create_block_inner_with_space(
        &at.here.pool,
        at.here.id,
        &at.here.mat,
        "tag".into(),
        "chair".into(),
        None,
        None,
        &work,
        None,
    )
    .await
    .unwrap()
    .id;
    let list = PropertyValueFields {
        value_list: Some(PropertyList(
            ["Größe", "Länge"]
                .map(|key| PropertyListItem::Text(key.to_owned()))
                .to_vec(),
        )),
        ..Default::default()
    };
    let listed = SetPropertyPayload::with_value(tag.clone(), "tag_properties".into(), list);
    write_as_a_later_release(&at.here, OpPayload::SetProperty(listed)).await;
    let defaults = r#"{"Größe":"klein","Länge":"5"}"#;
    set_as_a_later_release(&at.here, &tag, "tag_defaults", defaults).await;

    let block = at.here.block(&at.page, &format!("#[{tag}]")).await;
    assert_eq!(at.held(&block).await, pairs(&[("Größe", "klein")]));
    at.close().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_name_beyond_a_to_z_is_still_refused() {
    let at = Arrived::new().await;
    let refused = at.set(&at.block, "Länge", "5").await.unwrap_err();
    assert!(
        refused.to_string().contains(
            "property key must contain only alphanumeric characters, hyphens, and underscores, \
             got 'Länge'"
        ),
        "{refused}"
    );
    let defined = crate::commands::create_property_def_inner(
        &at.here.pool,
        at.here.id,
        &at.here.mat,
        SPACE_WORK_ULID,
        "Länge".to_owned(),
        "text".to_owned(),
        None,
    )
    .await
    .unwrap_err();
    assert!(
        defined
            .to_string()
            .contains("must contain only alphanumeric, underscore, or hyphen characters"),
        "{defined}"
    );
    // The names that arrived are the space's: any of its blocks takes them.
    let other = at.here.block(&at.page, "chair").await;
    at.set(&other, "Größe", "klein").await.unwrap();
    at.set(&other, "Straße", "Ring").await.unwrap();
    assert_eq!(
        at.held(&other).await,
        pairs(&[("Größe", "klein"), ("Straße", "Ring")])
    );
    at.close().await;
}
