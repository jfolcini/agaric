use crate::db::{CommandTx, WriteCtx};
use agaric_core::error::ValidationCode;
use agaric_store::op::{
    DeleteBlockPayload, DeletePropertyPayload, EditBlockPayload, PropertyValueFields,
    PurgeBlockPayload, RestoreBlockPayload, SPACE_PROPERTY_KEY,
};
use std::sync::Arc;

use tracing::instrument;

use super::super::*;
// #882: the create-block / set-property tx cores moved to the neutral
// `agaric_engine::block_ops` layer. The `*_inner` wrappers below (which own
// the transaction + post-commit dispatch) stay here and call into domain.
use agaric_engine::apply::loro_apply::engine_block_content;
use agaric_engine::block_ops::{create_block_in_tx, set_property_in_tx, set_property_value_in_tx};
use agaric_store::space::{SpaceId, SpaceScope};

/// What an edit of `block_id` records about the text it overwrites, read on
/// the caller's transaction: the `prev_edit` pointer and, when no op holds
/// that text, the text itself as `prior_text` (#6046).
///
/// The pointer names the newest row whose text is the block's live content,
/// so its undo restores what the block held. Causal order alone cannot pick
/// it: `seq` is per device, so a peer's edit at a lower `seq` would lose to
/// this device's older one (#3655). No row holds the live content after a
/// Loro merge, or for a block whose ops never reached this log; the pointer
/// then falls back to causal order and the edit carries the text. An ordinary
/// edit carries none.
///
/// Neither scan filters `is_replicated = 0`: a peer's edit that arrived
/// through Loro is the live value, and for a peer-born block its audit row is
/// the only one there is (#3644).
// `pub` so `tests/app_tests/reverse_tests.rs` can pin the #3644 stamping site.
pub async fn find_prev_edit_in_tx(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<(Option<(String, i64)>, Option<String>), AppError> {
    use agaric_store::op_log::{BlockEditScan, latest_block_edit_before};

    let live: String = sqlx::query_scalar!("SELECT content FROM blocks WHERE id = ?", block_id)
        .fetch_optional(&mut *conn)
        .await?
        .flatten()
        .unwrap_or_default();
    let holding = latest_block_edit_before(
        &mut *conn,
        block_id,
        BlockEditScan::LatestHolding { text: &live },
    )
    .await?;
    if let Some(row) = holding {
        return Ok((Some((row.device_id, row.seq)), None));
    }
    let latest =
        latest_block_edit_before(&mut *conn, block_id, BlockEditScan::LatestCausal).await?;
    Ok((latest.map(|r| (r.device_id, r.seq)), Some(live)))
}

#[instrument(skip(pool, device_id, materializer, content), err(level = "info"))]
pub async fn create_block_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_type: String,
    content: String,
    parent_id: Option<BlockId>,
    index: Option<i64>,
) -> Result<BlockRow, AppError> {
    // #2849 PR2: the legacy 7-arg entry point — a thin wrapper that mints a
    // server id (`client_id = None`). Kept signature-stable so the dozens of
    // existing callers (tests + the recurrence/journal/space paths) are
    // unaffected; the optimistic-create path uses the `_with_id` variant.
    create_block_inner_with_id(
        pool,
        device_id,
        materializer,
        block_type,
        content,
        parent_id,
        index,
        None,
    )
    .await
}

/// #2849 PR2: `create_block_inner` plus an OPTIONAL client-generated block id.
///
/// `client_id = Some(ulid)` is used verbatim iff it is a well-formed ULID that
/// does not collide with an existing block (else a hard error — see
/// [`create_block_in_tx`]); `None` mints a server id. Only the optimistic
/// `create_block` IPC path threads a `Some`.
#[allow(clippy::too_many_arguments)]
#[instrument(skip(pool, device_id, materializer, content), err(level = "info"))]
pub async fn create_block_inner_with_id(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_type: String,
    content: String,
    parent_id: Option<BlockId>,
    index: Option<i64>,
    client_id: Option<BlockId>,
) -> Result<BlockRow, AppError> {
    // CommandTx couples commit + post-commit dispatch.
    let parent_id = parent_id.map(BlockId::into_string);
    let mut tx = CommandTx::begin_immediate(pool, "create_block").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());
    let (block, op_record) = create_block_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        block_type,
        content,
        parent_id,
        index,
        client_id,
    )
    .await?;
    tx.enqueue_background(op_record);
    tx.commit_and_dispatch(materializer).await?;
    Ok(block)
}

/// IPC-tightened `create_block`.
///
/// Wraps [`create_block_inner`] with the invariant "every page and every
/// tag belongs to a space":
///
/// * `block_type == "page"` delegates to
///   [`crate::commands::spaces::create_page_in_space_inner`] which
///   emits `CreateBlock` + `SetProperty(space=<sid>)` inside a single
///   `BEGIN IMMEDIATE` transaction.
/// * `block_type == "tag"` delegates to `create_tag_in_space_inner`, the
///   same two ops for a tag.
///
/// Other block types (`content`) ignore `scope` and pass through to
/// [`create_block_inner`] unchanged.
///
/// Returns a [`BlockRow`] for the new block — for the page path, the
/// row is re-fetched after the transaction commits so it carries the
/// freshly-materialized state (`page_id = self`, etc.).
///
/// # Errors
///
/// - [`AppError::Validation`] — `block_type` is `"page"` or `"tag"` and
///   the scope's [`SpaceId`] does not refer to a live space block.
/// - All errors from [`create_block_inner`] propagate unchanged for
///   non-page block types.
// 8 args (one over the clippy threshold of 7) — adding `scope` to the
// existing 7-arg `create_block_inner` shape is the cleanest way to satisfy
// The invariant without forcing every non-page caller to flip to a
// builder pattern. Restructuring into an args struct would touch hundreds
// of callsites for zero behavioural gain.
#[allow(clippy::too_many_arguments)]
// #2110 M1a — PII-safe command span. Records ONLY opaque fields: the
// block_type tag (an enum-like "page"/"task"/… string, never user text), the
// parent ULID (opaque id), and the sibling index (a count). `content` and the
// space scope's inner value are deliberately NOT recorded — `skip_all` drops
// every argument and only the explicit `fields(...)` below are attached.
#[instrument(
    level = "info",
    name = "create_block",
    skip_all,
    fields(
        block_type = %block_type,
        parent_id = ?parent_id,
        index = ?index,
    ),
    err(level = "info")
)]
pub async fn create_block_inner_with_space(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_type: String,
    content: String,
    parent_id: Option<BlockId>,
    index: Option<i64>,
    scope: &SpaceScope,
    // #2849 PR2: optional client-generated block id.
    client_id: Option<BlockId>,
) -> Result<BlockRow, AppError> {
    let sid = scope.space_id();
    if block_type == "page" {
        // Delegate to the atomic 2-op helper. It emits `CreateBlock` +
        // `SetProperty(space = <sid>)` inside a single
        // `BEGIN IMMEDIATE` transaction so a page never exists without
        // Its space property — the "nothing outside of spaces"
        // invariant. `position` is intentionally NOT threaded through:
        // `create_page_in_space_inner` mirrors PageBrowser's "New page"
        // semantics (append after last sibling). If a future caller
        // needs explicit positioning for top-level pages we can extend
        // the helper; today no callsite uses it.
        //
        // `_inner` now dispatches background cache rebuilds
        // via `CommandTx::commit_and_dispatch`; the previous re-fetch
        // + loop is gone because the op records never leave the
        // transaction scope.
        let _index = index;
        // Boxed: inline, the page's future (its journal template included,
        // #5395) makes `create_block`'s too large for the stack
        // (`clippy::large_futures`).
        let new_page_id = Box::pin(crate::commands::spaces::create_page_in_space_inner_with_id(
            pool,
            device_id,
            materializer,
            parent_id.map(BlockId::into_string),
            content,
            sid.as_str().to_owned(),
            client_id,
        ))
        .await?;

        // Re-fetch the materialized BlockRow so the caller (Tauri IPC)
        // can return the same shape `create_block_inner` would.
        //
        // `get_active_block_inner` (not `get_block_inner`)
        // because the row was just inserted by `create_page_in_space_inner`
        // and therefore is not soft-deleted. Using the active variant
        // is consistent with the rest of the public surface and means
        // a future bug that leaves a page tombstoned at creation time
        // will surface here as `NotFound` rather than silently
        // returning a row with `deleted_at` set.
        return get_active_block_inner(pool, new_page_id).await;
    }

    // #3081 — a `tag` block is stamped with its space membership ATOMICALLY
    // (CreateBlock + SetProperty(space) in one `BEGIN IMMEDIATE`
    // transaction), mirroring the page path above. This
    // replaces the old frontend pattern of a bare `createBlock` followed by a
    // best-effort, catch-swallowed `setProperty({ key: 'space' })`: when that
    // second, separate op failed (or was skipped by the #708 registration
    // gate), the tag was left with `blocks.space_id = NULL` — an ORPHAN that
    // `list_all_tags_in_space` (WHERE `space_id = ?`) hides, so a freshly
    // created tag vanished on the next visit to the Tags view.
    if block_type == "tag" {
        return create_tag_in_space_inner(
            pool,
            device_id,
            materializer,
            content,
            parent_id.map(BlockId::into_string),
            index,
            sid,
            client_id,
        )
        .await;
    }

    // Other block types (`content`) ignore `scope` and follow the
    // legacy path — their space membership is denormalized from their owning
    // page, not stamped on the block directly.
    create_block_inner_with_id(
        pool,
        device_id,
        materializer,
        block_type,
        content,
        parent_id,
        index,
        client_id,
    )
    .await
}

/// #3081 — create a `tag` block and atomically stamp its space membership.
///
/// Mirrors [`crate::commands::create_page_in_space_inner`]: both the
/// `CreateBlock` and the `SetProperty(space = <space_id>)` ops are appended
/// inside a single `BEGIN IMMEDIATE` transaction, so a tag can never exist in
/// the op log without its `space` membership. In steady state a sync peer
/// materializes the two ops in emit order (create → set) and never observes a
/// tag without its `blocks.space_id`.
///
/// This closes the vanishing-tag window (#3081): the previous two-step pattern
/// (bare `create_block` + a separate best-effort `set_property(space)`) could
/// leave `blocks.space_id = NULL` when the follow-up op failed or was silently
/// skipped, hiding the tag from `list_all_tags_in_space`.
///
/// The `space_id` is validated up front as a live, registered space (the same
/// check the page helper performs). This makes a bogus / unregistered space a
/// LOUD [`AppError::Validation`] rather than a silently-skipped stamp: the
/// projection's #708 registration gate (`project_set_property_to_sql`) drops a
/// `SetProperty(space)` whose target is not in the `spaces` registry, so
/// validating registration here guarantees the subsequent stamp lands (a
/// legitimately-active space is always registered — the `is_space` INSERT fires
/// the migration-0089 registration trigger).
///
/// A live tag in `space_id` already named `content` is returned as-is
/// (nothing created, no op appended, `client_id` unused): tag names are
/// unique per space under `name_key` (#5236, #6278; mirrors the page-title
/// rule of #4723). Any other name holding whitespace is refused (#6278 I4).
///
/// Unlike the page helper there is no parent/child cross-space check: manually
/// created tags are top-level (`parent_id = None`). `parent_id` / `index` are
/// threaded only for signature parity with the generic create path.
#[allow(clippy::too_many_arguments)]
async fn create_tag_in_space_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    content: String,
    parent_id: Option<String>,
    index: Option<i64>,
    space_id: &SpaceId,
    client_id: Option<BlockId>,
) -> Result<BlockRow, AppError> {
    // Normalize the ULID to uppercase per AGENTS.md invariant #8 (Tauri's
    // strict `SpaceId` is already uppercase; be defensive for other callers).
    let space_id = space_id.as_str().to_ascii_uppercase();

    let mut tx = CommandTx::begin_immediate(pool, "create_tag_in_space").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());
    match Box::pin(create_tag_in_space_in_tx(
        &mut tx,
        device_id,
        materializer,
        content,
        parent_id,
        index,
        &space_id,
        client_id,
    ))
    .await?
    {
        TagInSpace::Existing(existing) => {
            tx.commit_without_dispatch().await?;
            get_active_block_inner(pool, BlockId::from_trusted(&existing)).await
        }
        TagInSpace::Created(block) => {
            tx.commit_and_dispatch(materializer).await?;
            // The create-step BlockRow: its content is authoritative; the
            // space membership lives in `blocks.space_id`, not on `BlockRow`.
            Ok(*block)
        }
    }
}

/// The tag [`create_tag_in_space_in_tx`] resolved to.
pub(crate) enum TagInSpace {
    /// The live tag of the space already holding the name.
    Existing(String),
    /// A tag it created.
    Created(Box<BlockRow>),
}

/// [`create_tag_in_space_inner`] inside the caller's rollback-armed
/// transaction (`add_meeting_inner`'s `#meeting`, #5364).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn create_tag_in_space_in_tx(
    tx: &mut CommandTx,
    device_id: &str,
    materializer: &Materializer,
    content: String,
    parent_id: Option<String>,
    index: Option<i64>,
    space_id: &str,
    client_id: Option<BlockId>,
) -> Result<TagInSpace, AppError> {
    // 1. Validate `space_id` up front, inside the tx (TOCTOU-safe against a
    //    concurrent delete). The target must be a live, non-conflict block
    //    carrying `is_space = 'true'` — i.e. a registered space, so the
    //    `SetProperty(space)` projection below is guaranteed to pass the #708
    //    gate instead of being silently skipped.
    crate::commands::spaces::require_live_space_in_tx(tx, space_id).await?;

    // #5236 — the header's "Create" and the `#name` input rule both land
    // here, each trusting its own picker cache; the backend is the one place
    // that sees both. An existing live same-name tag in the space (the
    // smallest-id one under `name_key`, the key a rename compares by, #6278)
    // IS the answer: resolve to it, create nothing, append nothing.
    let key = agaric_core::tag_norm::name_key(&content);
    let existing = space_tag_names(tx, space_id)
        .await?
        .into_iter()
        .filter(|(_, held)| *held == key)
        .map(|(id, _)| id)
        .min();
    if let Some(existing) = existing {
        return Ok(TagInSpace::Existing(existing));
    }
    reject_spaced_tag_name(&content)?;

    // 2. Create the tag block (`CreateBlock` op + materialized row).
    let (block, tag_op_record) = create_block_in_tx(
        tx,
        materializer.loro_state(),
        device_id,
        "tag".to_string(),
        content,
        parent_id,
        index,
        client_id,
    )
    .await?;
    let tag_id = block.id.clone();
    tx.enqueue_background(tag_op_record);

    // 3. Stamp the space membership in the SAME tx. Emitted after the create
    //    so peers materialize (create → set) in order. Not dispatched: a fresh
    //    block has nothing to re-scope (#5275, the `space` arm of
    //    `push_property_op_invalidations`).
    let (_block, _space_op_record) = set_property_in_tx(
        tx,
        materializer.loro_state(),
        device_id,
        tag_id.clone().into_string(),
        SPACE_PROPERTY_KEY,
        None,
        None,
        None,
        Some(space_id.to_owned()),
        None,
    )
    .await?;

    Ok(TagInSpace::Created(Box::new(block)))
}

/// Edit a block's content.
///
/// Validates the block exists and is not deleted, looks up the previous edit
/// reference for conflict detection, appends an `EditBlock` op, updates the
/// `blocks` table, and dispatches background cache tasks.
///
/// # Errors
///
/// - [`AppError::NotFound`] — block does not exist or is soft-deleted
pub async fn edit_block_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: BlockId,
    to_text: String,
) -> Result<BlockRow, AppError> {
    edit_block_inner_with_base(pool, device_id, materializer, block_id, to_text, None).await
}

/// [`edit_block_inner`] for an editor: `base_text` is the text it started
/// from. When the block no longer holds it, the editor's change is replayed
/// on the current text (`rebase_edit`), so a peer's edit the editor has not
/// seen survives unless the two changed the same text.
#[instrument(
    skip(pool, device_id, materializer, to_text, base_text),
    err(level = "info")
)]
pub async fn edit_block_inner_with_base(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: BlockId,
    to_text: String,
    base_text: Option<String>,
) -> Result<BlockRow, AppError> {
    // #107: BlockId newtype already normalises to canonical uppercase on
    // construction (AGENTS.md invariant #8 — ULID uppercase for blake3 hash
    // determinism). Re-derive the owned String form the rest of this body
    // binds for sqlx/format!.
    let block_id = block_id.into_string();

    // Begin IMMEDIATE transaction for atomic validation + op_log + blocks write.
    // All reads (block existence, prev_edit lookup) happen inside the tx
    // to prevent TOCTOU races (a concurrent delete_block could soft-delete
    // the block between validation and update, and another edit could make
    // The prev_edit reference stale). CommandTx couples commit
    // + post-commit dispatch via `enqueue_edit_background` (the
    // block-type-aware variant that restricts the cache rebuild fan-out).
    let mut tx = CommandTx::begin_immediate(pool, "edit_block").await?;
    // #2604 — arm rollback-safe engine apply: if this tx aborts after the
    // in-place `apply_op_projected` engine mutation below, the engine is rewound.
    tx.arm_engine_rollback(materializer.loro_state());
    let row = edit_block_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        block_id,
        to_text,
        base_text.as_deref(),
    )
    .await?;
    tx.commit_and_dispatch(materializer).await?;
    Ok(row)
}

/// Apply ONE edit inside an already-open [`CommandTx`], WITHOUT committing.
///
/// Extracted from [`edit_block_inner`] (#5140) so a multi-op command can run
/// an edit inside ITS transaction with identical validation, op-log append,
/// engine apply and background enqueue. The caller owns the transaction
/// lifecycle (BEGIN / arm / COMMIT); this helper only enqueues the op via
/// `enqueue_edit_background` so the caller's single `commit_and_dispatch`
/// drains every enqueued op in FIFO order.
///
/// A tag and its page are renamed together, a second `EditBlock` in the same
/// transaction, and a page is not renamed into or out of a tag's path
/// (#6755, [`crate::commands::tag_pages`]).
#[instrument(skip(tx, state, device_id, to_text, base_text), err(level = "info"))]
pub(crate) async fn edit_block_in_tx(
    tx: &mut CommandTx,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    block_id: String,
    to_text: String,
    base_text: Option<&str>,
) -> Result<BlockRow, AppError> {
    let (existing, to_text) =
        load_edit_in_tx(tx, state, device_id, &block_id, to_text, base_text).await?;
    let partner = crate::commands::tag_pages::tag_path_rename(tx, &existing, &to_text).await?;
    // Boxed: inline, the two writes make every caller's future too large for
    // the stack (`clippy::large_futures`).
    let row = Box::pin(write_edit_in_tx(tx, state, device_id, existing, to_text)).await?;
    // After the block's own name rules, so a clash of its own name says so.
    if let Some((partner_id, name)) = partner {
        let (other, name) = load_edit_in_tx(tx, state, device_id, &partner_id, name, None).await?;
        Box::pin(write_edit_in_tx(tx, state, device_id, other, name))
            .await
            .map_err(crate::commands::tag_pages::taken_by_another)?;
    }
    Ok(row)
}

/// [`edit_block_in_tx`] without the rules of a tag's path (#6755), for a
/// repair renaming the later page of a name tie, which is no user's rename.
pub(crate) async fn edit_block_off_tag_path_in_tx(
    tx: &mut CommandTx,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    block_id: String,
    to_text: String,
) -> Result<BlockRow, AppError> {
    let (existing, to_text) =
        load_edit_in_tx(tx, state, device_id, &block_id, to_text, None).await?;
    write_edit_in_tx(tx, state, device_id, existing, to_text).await
}

/// The live block an edit targets and the text it writes: `to_text`, rebased
/// when the editor started from `base_text`.
async fn load_edit_in_tx(
    tx: &mut CommandTx,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    block_id: &str,
    to_text: String,
    base_text: Option<&str>,
) -> Result<(BlockRow, String), AppError> {
    // Validate content length BEFORE fetching any row. Content length is a
    // pure function of the input needing no DB state, so an over-length
    // payload is rejected without the wasted existence fetch (fail fast on
    // the input).
    reject_overlong_content(&to_text)?;

    // 1. Validate block exists and is not deleted (inside tx = TOCTOU-safe)
    let existing: Option<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at, todo_state, priority, due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId" FROM blocks WHERE id = ? AND deleted_at IS NULL"#,
        block_id
    )
    .fetch_optional(&mut ***tx)
    .await?;

    let existing = existing
        .ok_or_else(|| AppError::NotFound(format!("block '{block_id}' (not found or deleted)")))?;
    // Before every check on the text, so they see what is written.
    let to_text = match base_text {
        Some(base) => {
            // The text the edit is diffed against: the engine's, which a sync
            // import reaches before the row.
            let block = BlockId::from_trusted(block_id);
            let engine_text = engine_block_content(tx, state, device_id, &block).await?;
            let current = engine_text.as_deref().or(existing.content.as_deref());
            rebased_onto(current.unwrap_or_default(), base, to_text)?
        }
        None => to_text,
    };
    Ok((existing, to_text))
}

/// Write `to_text` to the live block `existing`: the name rules, the
/// `EditBlock` op, its projection and its background work.
async fn write_edit_in_tx(
    tx: &mut CommandTx,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    existing: BlockRow,
    to_text: String,
) -> Result<BlockRow, AppError> {
    let block_id = existing.id.as_str().to_owned();
    if existing.block_type == "tag" {
        reject_spaced_tag_name(&to_text)?;
    }
    reject_duplicate_name(tx, &existing.block_type, &block_id, &to_text).await?;
    let block_type = existing.block_type;
    let parent_id = existing.parent_id;
    let position = existing.position;

    // 2. What the edit overwrites, read inside the transaction (the shared
    //    helper `flush_draft_inner` also uses).
    let (prev_edit, prior_text) = find_prev_edit_in_tx(tx, &block_id).await?;

    // Referential cross-space integrity: reject an edit that
    // introduces `[[ULID]]` / `#[ULID]` tokens pointing at a block in a
    // different space than this one.
    agaric_store::cross_space_validation::validate_content_cross_space_refs(
        tx,
        &BlockId::from_trusted(&block_id),
        &to_text,
    )
    .await?;

    // 3. Build OpPayload
    let block_id_ulid = BlockId::from_trusted(&block_id);
    let edit_payload = EditBlockPayload {
        block_id: block_id_ulid,
        to_text: to_text.clone(),
        prev_edit,
        prior_text,
    };

    let op_record = op_log::append_local_op_in_tx(
        tx,
        device_id,
        OpPayload::EditBlock(edit_payload.clone()),
        crate::db::now_ms(),
    )
    .await?;

    // 4. #2344/#2325 route the just-appended `op_record` through the SINGLE
    // collapsed apply-projection entry point (`apply_op_projected`), IN this
    // CommandTx, INSTEAD of the direct `apply_edit_block_via_loro` call — the
    // EditBlock arm of the #2325 apply-path collapse. This is the SAME
    // engine-apply + SQL projection the boot-replay / sync `ApplyOp` path uses
    // (via `apply_op_tx`), so the LOCAL and REMOTE edit paths now share one
    // entry point. `apply_op_projected` re-derives the `EditBlockPayload` from
    // `op_record.payload` and runs the SAME `apply_edit_block_via_loro`
    // (resolve space → per-space Loro engine apply → IDENTICAL
    // `UPDATE blocks SET content = ? WHERE id = ?`, with no `deleted_at` filter, #2909),
    // PLUS the in-tx `reindex_block_links` + `inbound_link_count` recompute the
    // Edit arm of `apply_op_tx` runs (previously deferred to the background
    // `enqueue_edit_background` fan-out on the LOCAL path). We pass
    // `advance_cursor = false`: the snapshot pass, not the command, moves the
    // apply cursor past LOCAL ops (#5418; see `apply_op_projected`). If the
    // block's space can't be resolved
    // (#2250: `SpaceUnresolved`), the helper internally FALLS BACK to
    // `apply_edit_block_sql_only`, so the row is never skipped and we never
    // crash. `apply_op_projected` borrows `&op_record` here, BEFORE the
    // `Arc::new(op_record)` move below. The returned `ApplyEffects` is empty for
    // Edit (an edit has no cascade), so it is discarded.
    crate::materializer::apply_op_projected(tx, &op_record, state, false).await?;

    // 5. Enqueue edit background cache tasks for the caller's commit
    //    (fire-and-forget). The `block_type` hint restricts the rebuild
    //    fan-out so content blocks skip tags/pages cache work.
    //
    // Wrap once in `Arc` so the dispatch queue borrows
    //    the record by refcount (atomic increment) rather than
    //    deep-cloning the owned `String` payloads.
    let op_record = Arc::new(op_record);
    // #2397 LOAD-BEARING: the background `ReindexBlockLinks` task this enqueues is
    // the SOLE writer of the `page_link_cache` `(source_page, target_page,
    // edge_count)` rollup (via `reindex_page_link_cache_for_block`). The in-tx
    // `apply_op_projected` above maintains `block_links` + `inbound_link_count`,
    // but NOT that page-level rollup — so this enqueue must NOT be pruned as
    // redundant. Pinned by `local_edit_page_link_cache_converges_local_matches_remote_2397`.
    tx.enqueue_edit_background(Arc::clone(&op_record), block_type.clone());

    // 6. Return response
    Ok(BlockRow {
        id: BlockId::from_trusted(&block_id),
        block_type,
        content: Some(to_text),
        parent_id,
        position,
        deleted_at: None,
        // #656: an edit only changes `content`; the task metadata is
        // untouched, so thread the existing values through rather than
        // hardcoding `None` (which would wipe task state for any consumer
        // that applies this row optimistically).
        todo_state: existing.todo_state,
        priority: existing.priority,
        due_date: existing.due_date,
        scheduled_date: existing.scheduled_date,
        page_id: existing.page_id,
    })
}

/// `to_text` with the editor's change replayed on `current` when the editor
/// started from another text and the two changes do not overlap.
fn rebased_onto(current: &str, base: &str, to_text: String) -> Result<String, AppError> {
    let Some(rebased) = agaric_engine::edit_rebase::rebase_edit(base, &to_text, current) else {
        return Ok(to_text);
    };
    reject_overlong_content(&rebased)?;
    Ok(rebased)
}

fn reject_overlong_content(text: &str) -> Result<(), AppError> {
    if text.len() > MAX_CONTENT_LENGTH {
        return Err(AppError::validation(format!(
            "content length {} exceeds maximum {MAX_CONTENT_LENGTH}",
            text.len()
        )));
    }
    Ok(())
}

/// #4723 — page titles are unique per space under `name_key` (trim, case,
/// NFC; #6278): renaming a page to a title another live page of its space
/// holds, as its title or an alias, is refused with
/// [`ValidationCode::DuplicatePageTitle`]. The page itself is excluded, so a
/// rename that respells its own title (or of one of two pre-existing
/// duplicates to a fresh title) goes through.
async fn reject_duplicate_page_title(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
    to_text: &str,
) -> Result<(), AppError> {
    let space_id = sqlx::query_scalar!(
        r#"SELECT space_id as "space_id?: String" FROM blocks WHERE id = ?"#,
        block_id
    )
    .fetch_one(&mut *conn)
    .await?;
    // A page with no space (pre-#3081 backfill leftovers) has no namespace to
    // clash in; the per-space rule does not apply to it.
    let Some(space_id) = space_id else {
        return Ok(());
    };
    let holder =
        crate::commands::spaces::find_live_page_by_name(conn, &space_id, to_text, Some(block_id))
            .await?;
    match holder {
        Some(holder) => Err(holder.refusal(to_text)),
        None => Ok(()),
    }
}

/// #5281 — tag names are unique per space under `name_key` (#6278: the
/// trimmed `normalize_tag_name`, the identity `tags_cache` keeps ONE row per):
/// a second live tag holding a name vanishes from every tag surface while its
/// blocks keep the chip. Refused with [`ValidationCode::DuplicatePageTitle`] —
/// a tag opens as a page, and its name is that page's title. The tag itself
/// is excluded, as for pages.
async fn reject_duplicate_tag_name(
    conn: &mut sqlx::SqliteConnection,
    tag_id: &str,
    name: &str,
) -> Result<(), AppError> {
    let space_id = sqlx::query_scalar!(
        r#"SELECT space_id as "space_id?: String" FROM blocks WHERE id = ?"#,
        tag_id
    )
    .fetch_one(&mut *conn)
    .await?;
    let Some(space_id) = space_id else {
        return Ok(());
    };
    reject_tag_name_among(&space_tag_names(conn, &space_id).await?, tag_id, name)
}

/// Every live tag of `space_id`, as `(id, name_key)`.
pub(crate) async fn space_tag_names(
    conn: &mut sqlx::SqliteConnection,
    space_id: &str,
) -> Result<Vec<(String, String)>, AppError> {
    let tags = sqlx::query!(
        r#"SELECT id AS "id!", content AS "content!" FROM blocks
           WHERE block_type = 'tag' AND deleted_at IS NULL AND content IS NOT NULL
             AND space_id = ?1"#,
        space_id,
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(tags
        .into_iter()
        .map(|tag| (tag.id, agaric_core::tag_norm::name_key(&tag.content)))
        .collect())
}

/// Refuse naming tag `tag_id` `name` when another of `tags` holds it.
fn reject_tag_name_among(
    tags: &[(String, String)],
    tag_id: &str,
    name: &str,
) -> Result<(), AppError> {
    let key = agaric_core::tag_norm::name_key(name);
    if tags.iter().any(|(id, held)| id != tag_id && *held == key) {
        return Err(AppError::validation_coded(
            ValidationCode::DuplicatePageTitle,
            format!("a tag named '{name}' already exists in this space"),
        ));
    }
    Ok(())
}

/// #6278 I4 — a new tag name holds no whitespace, which Obsidian's `#tag`
/// cannot spell. A create and a rename run it; a restore, an undo and an
/// incoming op do not, so a tag named before the rule keeps its name until it
/// is renamed.
fn reject_spaced_tag_name(name: &str) -> Result<(), AppError> {
    if name.chars().any(char::is_whitespace) {
        return Err(AppError::validation_coded(
            ValidationCode::TagNameWhitespace,
            format!("the tag name '{name}' holds whitespace; use '-' instead"),
        ));
    }
    Ok(())
}

/// The name rule for a page (#4723) or a tag (#5281), refusing `name` when
/// another live page or tag of its space holds it. No other block type has a
/// name.
pub(crate) async fn reject_duplicate_name(
    conn: &mut sqlx::SqliteConnection,
    block_type: &str,
    block_id: &str,
    name: &str,
) -> Result<(), AppError> {
    match block_type {
        "page" => reject_duplicate_page_title(conn, block_id, name).await,
        "tag" => reject_duplicate_tag_name(conn, block_id, name).await,
        _ => Ok(()),
    }
}

/// [`reject_duplicate_name`] for every page and tag among `blocks`, and for
/// each alias such a page brings (#6278), run after the writes of a restore,
/// an undo or a move into a space, so two names one batch brings into a space
/// see each other (#5281, #6051, #6099). Each space's names are read once for
/// the batch. A saved view (#6544) holds no name, so it clashes with none.
pub(crate) async fn reject_taken_names(
    conn: &mut sqlx::SqliteConnection,
    blocks: &[impl serde::Serialize],
) -> Result<(), AppError> {
    use std::collections::hash_map::{Entry, HashMap};
    let blocks_json = serde_json::to_string(blocks)?;
    let named = sqlx::query!(
        r#"SELECT b.id AS "id!", b.block_type, b.content AS "content!", b.space_id
           FROM json_each(?1) je
           JOIN blocks b ON b.id = je.value
           WHERE b.block_type IN ('page', 'tag') AND b.content IS NOT NULL
             AND b.id NOT IN (SELECT block_id FROM block_properties WHERE key = 'saved_view')"#,
        blocks_json
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut page_names = HashMap::new();
    let mut tag_names = HashMap::new();
    for block in named {
        // A block with no space (pre-#3081 leftovers) has no namespace to clash in.
        let Some(space_id) = block.space_id else {
            continue;
        };
        if block.block_type == "tag" {
            let tags = match tag_names.entry(space_id) {
                Entry::Occupied(held) => held.into_mut(),
                Entry::Vacant(slot) => {
                    let tags = space_tag_names(conn, slot.key()).await?;
                    slot.insert(tags)
                }
            };
            reject_tag_name_among(tags, &block.id, &block.content)?;
            continue;
        }
        let names = match page_names.entry(space_id) {
            Entry::Occupied(held) => held.into_mut(),
            Entry::Vacant(slot) => {
                let names = crate::commands::spaces::SpacePageNames::read(conn, slot.key()).await?;
                slot.insert(names)
            }
        };
        for name in std::iter::once(block.content).chain(names.aliases_of(&block.id)) {
            if let Some(holder) = names.holder(&name, Some(&block.id)) {
                return Err(holder.refusal(&name));
            }
        }
    }
    Ok(())
}

/// [`delete_block_inner`]'s validation phase, inside its IMMEDIATE tx
/// (TOCTOU-safe): the block exists, is live, and is not a non-empty space.
/// Returns its `block_type` and, for a space, the saved views it takes along.
async fn verify_deletable_in_tx(
    tx: &mut CommandTx,
    block_id: &str,
) -> Result<(String, Vec<String>), AppError> {
    // #2037 pt2: also read `block_type` so the post-commit dispatch can
    // narrow the cache-rebuild fan-out for a CONTENT block (skip
    // `RebuildTagsCache`/`RebuildPagesCache`).
    let row = sqlx::query!(
        "SELECT deleted_at, block_type FROM blocks WHERE id = ?",
        block_id
    )
    .fetch_optional(&mut ***tx)
    .await?;
    let row = row.ok_or_else(|| AppError::NotFound(format!("block '{block_id}'")))?;
    if row.deleted_at.is_some() {
        return Err(AppError::InvalidOperation(format!(
            "block '{block_id}' is already deleted"
        )));
    }

    // Refuse to delete a non-empty space. The frontend
    // SpaceManageDialog already disables the delete button until the space
    // is empty, but a concurrent device creating a page in the same space
    // between the frontend probe and this IPC would otherwise leave the
    // space soft-deleted with orphan pages whose `space` ref now dangles.
    // The check runs INSIDE this BEGIN IMMEDIATE tx so no concurrent
    // CreateBlock-with-space-property can sneak in between the count and
    // the cascade. #708: "is a space" is now schema-defined — a row in the
    // `spaces` registry (kept in lockstep with the `is_space = 'true'`
    // property by the 0089 `spaces_register_is_space` trigger).
    let is_space_block = sqlx::query_scalar!(
        "SELECT 1 AS \"flag!: i64\" FROM spaces WHERE id = ?",
        block_id,
    )
    .fetch_optional(&mut ***tx)
    .await?
    .is_some();
    let views = if is_space_block {
        saved_views_of_space_in_tx(tx, block_id).await?
    } else {
        Vec::new()
    };
    Ok((row.block_type, views))
}

/// The saved views (#6544) of the space `space_id`, which a delete of the
/// space takes with it: the Spaces tab, like every page list, does not show
/// them, so a space holding nothing else reads as empty. Any other live page
/// refuses the delete, counted as the Spaces tab counts. Pages in a space
/// carry `blocks.space_id` (#533).
async fn saved_views_of_space_in_tx(
    tx: &mut CommandTx,
    space_id: &str,
) -> Result<Vec<String>, AppError> {
    let pages = sqlx::query!(
        r#"SELECT b.id AS "id!: String",
                  b.id IN (SELECT block_id FROM block_properties WHERE key = 'saved_view')
                      AS "saved_view!: bool"
           FROM blocks b
           WHERE b.deleted_at IS NULL AND b.block_type = 'page' AND b.space_id = ?1
           ORDER BY b.id"#,
        space_id,
    )
    .fetch_all(&mut ***tx)
    .await?;
    let (views, others): (Vec<_>, Vec<_>) = pages.into_iter().partition(|page| page.saved_view);
    if !others.is_empty() {
        return Err(AppError::InvalidOperation(format!(
            "cannot delete space '{space_id}': it contains {} pages",
            others.len()
        )));
    }
    Ok(views.into_iter().map(|page| page.id).collect())
}

/// Soft-delete a block and all its descendants (cascade).
///
/// Validates the block exists and is not already deleted, appends a
/// `DeleteBlock` op, sets `deleted_at` on the block and all descendants
/// via recursive CTE, and dispatches background cache tasks.
///
/// **Return shape (#4523)**: [`DeleteResponse`] now also carries
/// `affected_page_ids`, the `block_type = 'page'` members of the cohort this
/// call tombstoned. The cascade has no page-boundary stop, so a deleted page's
/// nested PAGE children go with it; only this command knows their ids, and the
/// `[[` picker's name cache needs them to stop offering rows that are now in
/// the trash. Mirrors [`delete_blocks_by_ids_inner`]'s
/// [`BatchDeleteResponse::affected_page_ids`] (#4480/#4521) one command over.
/// See the type's own docs.
///
/// # Errors
///
/// - [`AppError::NotFound`] — block does not exist
/// - [`AppError::InvalidOperation`] — block is already soft-deleted
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn delete_block_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: BlockId,
) -> Result<DeleteResponse, AppError> {
    // #107: BlockId normalises to uppercase on construction. Re-derive the
    // owned String form for sqlx binds / format! below.
    let block_id = block_id.into_string();

    // Single IMMEDIATE transaction: validation + op_log + cascade soft-delete.
    // BEGIN IMMEDIATE eagerly acquires the write lock, preventing
    // SQLITE_BUSY_SNAPSHOT and fixing the TOCTOU window between validation
    // and the actual mutation.
    //
    // + `CommandTx::begin_immediate` inherits the
    // slow-acquire tracing from `begin_immediate_logged` AND couples
    // commit + post-commit dispatch.
    let mut tx = CommandTx::begin_immediate(pool, "cmd_delete_block").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    let deleted = delete_block_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        block_id.clone(),
    )
    .await?;
    tx.commit_and_dispatch(materializer).await?;
    remove_deleted_fts(pool, std::slice::from_ref(&deleted)).await;

    // A deleted space's saved views count with it, as in the batch delete.
    let all = std::iter::once(&deleted).chain(&deleted.swept);
    Ok(DeleteResponse {
        block_id,
        deleted_at: deleted.deleted_at,
        // The cohort INCLUDES the seed (depth-0 anchor of `collect_delete_cohort`'s
        // active CTE), so its length equals the old cascade UPDATE's
        // `rows_affected()` exactly — the same set of rows the UPDATE touched.
        descendants_affected: all
            .clone()
            .map(|d| d.effects.deleted_cohort.len() as u64)
            .sum(),
        // #4523 — the PAGE subset of that same cohort; see above.
        affected_page_ids: all
            .flat_map(|d| d.affected_page_ids.iter().cloned())
            .collect(),
    })
}

/// What [`delete_block_in_tx`] hands its caller for the post-commit FTS
/// removal and the response.
pub(crate) struct DeleteInTx {
    pub(crate) effects: agaric_engine::apply::kernel::ApplyEffects,
    pub(crate) affected_page_ids: Vec<String>,
    pub(crate) deleted_at: i64,
    /// The saved views (#6544) a deleted space took with it, one delete each.
    pub(crate) swept: Vec<DeleteInTx>,
}

/// Soft-delete ONE block (cascade) inside an already-open [`CommandTx`],
/// WITHOUT committing.
///
/// Extracted from [`delete_block_inner`] (#5140) so a multi-op command can run
/// a delete inside ITS transaction with identical validation, op-log append,
/// engine apply (the cohort's with the seed's) and background enqueue. The
/// caller owns the transaction lifecycle (BEGIN / arm / COMMIT) and, after
/// its commit, runs the FTS removal on the returned [`DeleteInTx`]; this
/// helper only enqueues the op via `enqueue_lifecycle_background`.
#[instrument(skip(tx, state, device_id), err(level = "info"))]
pub(crate) async fn delete_block_in_tx(
    tx: &mut CommandTx,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    block_id: String,
) -> Result<DeleteInTx, AppError> {
    let payload = OpPayload::DeleteBlock(DeleteBlockPayload {
        block_id: BlockId::from_trusted(&block_id),
    });

    let (block_type, views) = verify_deletable_in_tx(tx, &block_id).await?;
    let mut swept = Vec::with_capacity(views.len());
    for view in views {
        swept.push(Box::pin(delete_block_in_tx(tx, state, device_id, view)).await?);
    }

    // Single timestamp for both op_log and blocks — reverse_delete_block uses
    // record.created_at as deleted_at_ref, so they must match exactly.
    //
    // #1549: source the delete timestamp from the monotonic-per-process
    // delete clock, NOT wall-clock `now_ms()`. The value is the cohort
    // identity for restore (`WHERE deleted_at = ?`) and for cascade-root
    // detection (`op.created_at = blocks.deleted_at`); two independent
    // deletes landing in the same wall-clock ms would otherwise collide and
    // let a restore over-restore a separately-deleted nested subtree. The
    // SAME value is written to both the op_log `created_at` and `deleted_at`,
    // so they still match exactly.
    let now = crate::db::next_delete_ms();

    // Append to op_log within transaction
    let op_record = op_log::append_local_op_in_tx(tx, device_id, payload, now).await?;

    // #2344/#2325 route the just-appended `op_record` through the SINGLE
    // collapsed apply-projection entry point (`apply_op_projected`), IN this
    // CommandTx, INSTEAD of the hand-rolled `descendants_cte_active!()` cascade
    // UPDATE — the DeleteBlock arm of the #2325 apply-path collapse. This runs
    // the SAME engine-apply + SQL projection the boot-replay / sync `ApplyOp`
    // path uses (via `apply_op_tx`'s DeleteBlock arm): the seed's per-space
    // Loro `apply_delete_block`, the IDENTICAL `project_delete_block_to_sql`
    // cascade (stamping `deleted_at = op_record.created_at = now` on the seed
    // AND every active descendant via `descendants_cte_active!()`), the
    // `remove_subtree_inherited` tag sweep — all previously hand-rolled here —
    // and the cohort's tombstones on the engine (#6521).
    // `apply_op_projected` re-derives the `DeleteBlockPayload` from
    // `op_record.payload`. We pass `advance_cursor = false`: the snapshot pass,
    // not the command, moves the apply cursor past LOCAL ops (#5418; see
    // `apply_op_projected`). If the block's space can't be resolved (#2250), the
    // helper internally FALLS BACK to `apply_delete_block_sql_only` (same
    // cascade + sweep), so the row is never skipped and we never crash.
    // `apply_op_projected` borrows `&op_record` here, BEFORE the enqueue
    // moves it below. The returned `ApplyEffects` carries the pre-UPDATE
    // `deleted_cohort` (seed + descendants) for the caller's post-commit FTS
    // removal and its reply. The #1582/#2268 depth-cap
    // saturation warn that used to live here now runs (still gated on the
    // cascade's affected-row count >= SATURATION_PROBE_MIN_ROWS) inside
    // `project_delete_block_to_sql`, so it also covers the sql_only/replay paths.
    let effects = crate::materializer::apply_op_projected(tx, &op_record, state, false).await?;

    // #4523 — the PAGE subset of the cohort we just tombstoned, reported back
    // so the caller can evict exactly those rows from the `[[` picker's
    // per-space name cache. Mirrors the `delete_blocks_by_ids_inner` half
    // (#4480/#4521) both in shape and in its one load-bearing property: the id
    // list read here is the SAME list the soft-delete consumed, not a second
    // walk that could drift from it. `effects.deleted_cohort` is
    // `collect_delete_cohort`'s pre-UPDATE capture, which
    // `descendants_affected` in the response already reports the length
    // of as "the same set of rows the UPDATE touched" — so this adds no new
    // assumption about the cascade, it only reads a different column off the
    // set the response already describes.
    //
    // `block_type` is immutable for a live block, so it is immaterial whether
    // this runs before or after the UPDATE; it sits after so the two
    // statements read in cascade order. No `deleted_at` predicate: the cohort
    // was captured pre-UPDATE from live rows and every one of them is now
    // tombstoned, so filtering on `deleted_at IS NULL` here would return the
    // empty set. (Byte-identical SQL to the batch arm's query — deliberately,
    // so the two share one `.sqlx` cache entry and one reading.)
    let cohort_json = serde_json::to_string(&effects.deleted_cohort)?;
    let affected_page_ids: Vec<String> = sqlx::query_scalar!(
        r#"SELECT id AS "id!: String" FROM blocks
           WHERE id IN (SELECT value FROM json_each(?1))
             AND block_type = 'page'"#,
        cohort_json,
    )
    .fetch_all(&mut ***tx)
    .await?;

    // #2042: `pages_cache.{child_block_count,inbound_link_count}` for the pages
    // this subtree owned / linked into are recomputed by the background
    // `RebuildPagesCacheCounts` task (enqueued by `enqueue_lifecycle_background`
    // below, via `dispatch`'s lifecycle rebuild set) — NOT synchronously here.
    // A large-subtree delete must not hold the single-writer lock for the
    // O(descendants) `COUNT(DISTINCT)` walk. The counts are briefly stale until
    // the background drain (eventual consistency, same model as the link
    // caches that already rebuild on this path).

    // Enqueue the fire-and-forget background cache dispatch for the caller's
    // commit. #2037 pt2: thread the block's type so the materializer narrows
    // the rebuild fan-out for a content-block delete (the page/tag-scoped
    // caches can't change).
    //
    tx.enqueue_lifecycle_background(op_record, block_type);

    Ok(DeleteInTx {
        effects,
        affected_page_ids,
        deleted_at: now,
        swept,
    })
}

/// The post-commit FTS removal of each delete [`delete_block_in_tx`] ran, for
/// the caller whose transaction held them ([`delete_block_inner`] holds one;
/// the page source save and the MCP `batch` hold several).
pub(crate) async fn remove_deleted_fts(pool: &SqlitePool, deletes: &[DeleteInTx]) {
    for deleted in deletes {
        Box::pin(remove_deleted_fts(pool, &deleted.swept)).await;
        // #4733 POST-COMMIT FTS removal for the cohort. `commit_and_dispatch`
        // enqueued a `RemoveFtsBlock` for the SEED alone (`invalidations_for_op`
        // never sees the cohort), so every descendant kept its `fts_blocks` row
        // until the next full rebuild. Same list the soft-delete consumed, same
        // site argument as the #4285 link repair on the restore path.
        crate::materializer::remove_deleted_cohort_fts(pool, &deleted.effects.deleted_cohort).await;
    }
}

/// [`delete_blocks_by_ids_inner`]'s validation phase, inside its IMMEDIATE
/// tx: resolve the live root set and refuse the batch if any root is a
/// non-empty space. Returns `(id, block_type)` per live root, the saved views
/// of any space among them first, then the roots in the order `block_ids`
/// gives them, so the op refs line up with the caller's ids.
async fn load_deletable_roots_in_tx(
    tx: &mut CommandTx,
    ids_json: &str,
    block_ids: &[String],
) -> Result<Vec<(String, String)>, AppError> {
    // Resolve the live root set INSIDE the tx so a row that was
    // soft-deleted between FE selection and this call drops out
    // cleanly.
    // #2201 item 2a: carry `block_type` alongside `id` in the live-root
    // probe so the per-root op-append loop (`append_delete_ops_in_tx`) no
    // longer needs a separate `SELECT block_type` per root (N+1).
    // `block_type` is `TEXT NOT NULL` (0001_initial + 0005 CHECK trigger),
    // hence the `block_type!` annotation.
    let mut live_roots: Vec<(String, String)> = sqlx::query!(
        r#"SELECT id AS "id!: String", block_type AS "block_type!: String" FROM blocks
           WHERE id IN (SELECT value FROM json_each(?1))
             AND deleted_at IS NULL
"#,
        ids_json,
    )
    .fetch_all(&mut ***tx)
    .await?
    .into_iter()
    .map(|row| (row.id, row.block_type))
    .collect();
    let given: std::collections::HashMap<&str, usize> = block_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    live_roots.sort_by_key(|(id, _)| given.get(id.as_str()).copied());

    // Mirror — refuse the batch if any root is a non-empty
    // space. Same reasoning as `delete_block_inner`: a partial delete
    // would silently leak orphan pages whose `space` ref dangles. We
    // surface the FIRST offending space + its child count so the
    // operator sees actionable detail. The saved views of any space among the
    // roots go first, as the single delete takes a space's views before it.
    let mut roots = Vec::with_capacity(live_roots.len());
    for (root, _root_block_type) in &live_roots {
        // #708: registry-backed "is a space" check — see the single-row
        // path above.
        let is_space_block =
            sqlx::query_scalar!("SELECT 1 AS \"flag!: i64\" FROM spaces WHERE id = ?", root,)
                .fetch_optional(&mut ***tx)
                .await?
                .is_some();
        if is_space_block {
            let views = saved_views_of_space_in_tx(tx, root).await?;
            roots.extend(views.into_iter().map(|view| (view, "page".to_owned())));
        }
    }
    roots.extend(live_roots);
    Ok(roots)
}

/// One delete root's engine fan-out inputs: the appended `DeleteBlock` op
/// record, the pre-UPDATE subtree cohort ids, and the root's space resolved
/// while its rows were still live.
type DeleteEngineFanout = (
    Arc<op_log::OpRecord>,
    Vec<String>,
    Option<agaric_store::space::SpaceId>,
);

/// [`delete_blocks_by_ids_inner`]'s op-append phase, inside its IMMEDIATE
/// tx: one `DeleteBlock` op per live root, each with the pre-UPDATE cohort
/// and space capture the engine fan-out needs.
async fn append_delete_ops_in_tx(
    tx: &mut CommandTx,
    device_id: &str,
    live_roots: &[(String, String)],
    now: i64,
) -> Result<Vec<DeleteEngineFanout>, AppError> {
    // Append one `DeleteBlock` op per root (NOT per descendant — the
    // cascade is captured by the caller's cohort UPDATE). This mirrors
    // the single-row path's op_log shape (one op, cascade rolls up via
    // the materialised state) so revert / undo replay against the same
    // rows behaves identically regardless of whether they were deleted
    // via the single or batch path.
    // #1257 CASCADE engine routing. We must capture each root's
    // active subtree COHORT and resolve its SPACE *before* the SQL
    // soft-delete UPDATE runs: `resolve_block_space` filters
    // `deleted_at IS NULL`, so a post-UPDATE resolve returns `None` for
    // every (now-deleted) cohort row → the engine would never see the
    // cascade and the #1257 phantom (engine-live-but-SQL-deleted) appears.
    // This mirrors `apply_op_tx`'s DeleteBlock arm exactly: capture cohort +
    // space per root here, then drive the WHOLE captured cohort onto the
    // engine via the fan-out (`dispatch_delete_descendants`, run by the
    // caller before it commits). The fan-out is the right
    // mechanism for this MULTI-ROOT path (rather than the per-seed
    // `apply_delete_block_via_loro`): the helper's own SQL projection would
    // either double-count the cascade if run before the batch UPDATE, or
    // hit the same dead-space-resolution wall if run after it — the
    // pre-captured space sidesteps both. The op-log shape (one op per root)
    // and the apply cursor are untouched: the snapshot pass, not the command,
    // moves the cursor past LOCAL ops (#5418).
    let mut delete_fanout: Vec<DeleteEngineFanout> = Vec::with_capacity(live_roots.len());
    for (root, root_block_type) in live_roots {
        let payload = DeleteBlockPayload {
            block_id: BlockId::from_trusted(root),
        };
        let op_record = op_log::append_local_op_in_tx(
            tx,
            device_id,
            OpPayload::DeleteBlock(payload.clone()),
            now,
        )
        .await?;
        let op_record = Arc::new(op_record);
        // #2037 pt2: the root's `block_type` (used to narrow the rebuild
        // fan-out for a CONTENT root) now rides along on the `live_roots`
        // probe (#2201 item 2a), dropping the former per-root
        // `SELECT block_type` N+1 lookup.
        tx.enqueue_lifecycle_background(Arc::clone(&op_record), root_block_type.clone());

        // PRE-UPDATE capture (load-bearing — see comment above): the active
        // subtree cohort (seed + active descendants) and the seed's space,
        // both resolved while the rows are still `deleted_at IS NULL`.
        let cohort = crate::materializer::collect_delete_cohort(tx, &payload).await?;
        let delete_space_id =
            agaric_store::space::resolve_block_space(&mut ***tx, &payload.block_id).await?;
        delete_fanout.push((op_record, cohort, delete_space_id));
    }
    Ok(delete_fanout)
}

/// Batch variant of [`delete_block_inner`].
///
/// Soft-deletes every block in `block_ids` plus all their descendants
/// (via a single recursive CTE seeded from every root) inside one
/// `BEGIN IMMEDIATE` transaction. Replaces the per-row IPC loop the
/// FE used to drive in `useBlockMultiSelect.handleBatchDelete` —
/// 50 selected rows previously took 50 round-trips, 50 writer-lock
/// acquisitions, and 50 op_log append windows. The new path is one
/// of each.
///
/// **CTE shape**: a `WITH RECURSIVE` whose seed selects every id from
/// the input list (via `json_each`) that resolves to a non-deleted,
/// non-conflict block, and whose recursive arm walks `parent_id`
/// downward with the canonical AGENTS.md invariant #9 filters
/// (deleted_at IS NULL` in the recursive member,
/// `depth < 100` bound). Because the seed already covers every root
/// simultaneously, an ancestor's subtree subsumes any selected
/// Descendant — the FE's ancestor-pre-walk becomes
/// unnecessary (descendant ids that are also in the input set produce
/// the same union via the recursive walk).
///
/// **Tolerance for missing / already-deleted rows**: ids that don't
/// resolve, or are soft-deleted at probe time, are silently dropped
/// from the seed. The batch is best-effort across the surviving
/// subset (mirrors `set_todo_state_batch_inner`'s lenient policy and
/// matches multi-select-against-concurrent-delete reality). The
/// returned `deleted_count` is the number of `blocks` rows whose
/// `deleted_at` flipped from NULL to non-NULL.
///
/// **Return shape (#4480)**: [`BatchDeleteResponse`] — `deleted_count` plus
/// `affected_page_ids`, the `block_type = 'page'` members of the cohort this
/// call tombstoned. The cascade walks `parent_id` WITHOUT a page-boundary
/// stop, so a selected page's nested PAGE children are deleted alongside it;
/// only this command knows their ids, and the `[[` picker's name cache needs
/// them to stop offering rows that are now in the trash. See the type's own
/// docs.
///
/// **Op log shape**: one `DeleteBlock` op is appended per resolved
/// ROOT (the inputs minus the misses), NOT per descendant — the
/// recursive UPDATE captures the cascade. Mirrors the single-row
/// `delete_block_inner` shape (one op, descendants_affected reflects
/// the cascade), scaled. `tag_inheritance::remove_subtree_inherited`
/// runs once per root to sweep orphan inherited tag rows (whether
/// the cascade root was reached via single-delete or batch-delete).
///
/// **Space-block guard**: the single-row path refuses to delete a
/// Non-empty space. The batch path enforces the same guard
/// per root — if any root in the batch is a non-empty space, the
/// whole tx aborts with `InvalidOperation` (the safer choice: a
/// "delete everything but skip the space" outcome would silently
/// surface as data the user thought they deleted).
///
/// #2325/#2250 — INTENTIONAL EXCEPTION to the single-entry-point apply collapse.
/// The MULTI-ROOT batch delete soft-deletes several roots in ONE combined
/// cascade CTE (`json_each(?1)` seeds every root at once). It is deliberately
/// NOT routed through `apply_op_projected` (which projects a single
/// `DeleteBlock` at a time): fanning it out into N per-root
/// `apply_op_projected` calls would lose the single-pass combined-cascade
/// UPDATE. This is a documented, permanent exception (Stage 3) — leave the
/// combined cascade as-is.
#[instrument(skip(pool, device_id, materializer, block_ids), err(level = "info"))]
pub async fn delete_blocks_by_ids_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_ids: Vec<BlockId>,
) -> Result<BatchDeleteResponse, AppError> {
    if block_ids.is_empty() {
        return Err(AppError::validation(
            "block_ids list cannot be empty".into(),
        ));
    }
    crate::commands::ensure_batch_within_cap("block_ids", block_ids.len())?;

    // #107: BlockId already normalises to uppercase on construction; re-derive
    // owned String form for the SQL membership probe below.
    let block_ids: Vec<String> = block_ids.into_iter().map(BlockId::into_string).collect();
    let ids_json = serde_json::to_string(&block_ids)?;

    let mut tx = CommandTx::begin_immediate(pool, "delete_blocks_by_ids").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    let live_roots = load_deletable_roots_in_tx(&mut tx, &ids_json, &block_ids).await?;

    if live_roots.is_empty() {
        // Every requested id is missing or already deleted. Commit the
        // (empty) tx so any reads it took settle, return zero.
        tx.commit_and_dispatch(materializer).await?;
        return Ok(BatchDeleteResponse {
            deleted_count: 0,
            affected_page_ids: Vec::new(),
            deleted_at: None,
        });
    }

    // Single timestamp for op_log + cascade UPDATE so reverse_delete_block
    // can match `op_record.created_at` against `blocks.deleted_at`.
    //
    // #1549: monotonic-per-process delete clock, NOT wall-clock `now_ms()`.
    // Each root in this batch is stamped from the SAME `now` (one cohort per
    // batch), but distinct delete *operations* (separate command invocations)
    // get distinct timestamps even within the same wall-clock ms, so a
    // restore keyed on `deleted_at = ?` cannot over-restore an
    // independently-deleted nested subtree. The value feeds both the op_log
    // `created_at` and the cascade `deleted_at` so they match exactly.
    let now = crate::db::next_delete_ms();

    let delete_fanout = append_delete_ops_in_tx(&mut tx, device_id, &live_roots, now).await?;

    // Stamp the UNION of the pre-captured per-root cohorts. The cohorts were
    // collected above (pre-UPDATE, same tx) by `collect_delete_cohort`, whose
    // walk is depth-UNBOUNDED (batched capped CTEs re-anchored at the
    // depth-100 boundary — a merged sync tree can legally exceed the local
    // depth bound, and the old single capped CTE silently truncated its
    // cascade there). Stamping exactly the captured union keeps the SQL rows
    // and the engine fan-out consuming ONE list, so the two can
    // never diverge on pathological trees. `deleted_at IS NULL` keeps the
    // UPDATE idempotent; overlapping roots (one selected root inside another's
    // subtree) dedupe via the `IN`. Cap crossings warn loudly inside the
    // walker (superseding the former `MAX(depth) >= 99` saturation probe).
    let union_cohort: Vec<&str> = {
        let mut seen = std::collections::HashSet::new();
        delete_fanout
            .iter()
            .flat_map(|(_, cohort, _)| cohort.iter())
            .filter(|id| seen.insert(id.as_str()))
            .map(String::as_str)
            .collect()
    };
    let union_cohort_json = serde_json::to_string(&union_cohort)?;
    // #2895 slice 2: the json_each cohort soft-delete UPDATE now lives behind
    // the `blocks`-owning engine crate (byte-identical SQL).
    let deleted_rows = agaric_engine::block_ops::write_cohort_deleted_at_json(
        &mut tx,
        &union_cohort_json,
        agaric_engine::block_ops::CohortDeletedAt::Stamp(now),
    )
    .await?;

    // #4480 — the PAGE subset of the cohort we just tombstoned, reported back
    // so the caller can evict exactly those rows from the `[[` picker's
    // per-space name cache. Read from the SAME `union_cohort_json` the UPDATE
    // above consumed, so the reported set and the tombstoned set are the same
    // list by construction and cannot drift.
    //
    // `block_type` is immutable for a live block, so it is immaterial whether
    // this runs before or after the UPDATE; it sits after so the two
    // statements read in cascade order. No `deleted_at` predicate: the cohort
    // was captured pre-UPDATE from live rows and every one of them is now
    // tombstoned, so filtering on `deleted_at IS NULL` here would return the
    // empty set.
    let affected_page_ids: Vec<String> = sqlx::query_scalar!(
        r#"SELECT id AS "id!: String" FROM blocks
           WHERE id IN (SELECT value FROM json_each(?1))
             AND block_type = 'page'"#,
        union_cohort_json,
    )
    .fetch_all(&mut **tx)
    .await?;

    // Sweep inherited tag rows for every root. Per-root call
    // (the helper takes a single seed); the SQL it emits is bounded
    // by the same depth-100 invariant.
    for (root, _root_block_type) in &live_roots {
        agaric_store::tag_inheritance::remove_subtree_inherited(&mut tx, root).await?;
    }

    // #2042: pages_cache counts are recomputed by the background
    // `RebuildPagesCacheCounts` task (enqueued per root via
    // `enqueue_lifecycle_background` above), not synchronously here — a
    // multi-root subtree delete must not hold the single-writer lock for the
    // O(descendants) count walk. See `delete_block_inner`.

    // #1257 engine fan-out, in this transaction (#6521): the command's
    // `loro_doc_delta` row holds it, and a rollback rewinds it. Drive each
    // root's pre-captured cohort (seed + active descendants) onto the
    // per-space Loro engine using the PRE-UPDATE-captured space id. Mirrors
    // `apply_op_tx`'s `dispatch_delete_descendants` call: the engine's
    // `apply_delete_block` is per-block-id and idempotent, so overlapping
    // cohorts are harmless, and the captured space sidesteps the
    // dead-space-resolution problem (post-delete `resolve_block_space`
    // returns None for every cohort row). Without this the engine would
    // keep the cohort alive while SQL reports it deleted — the #1257
    // Phantom the freshness gate refuses to ship. A cohort row whose
    // space did not resolve is a no-op inside the helper; the SQL cascade
    // above stands as the durable outcome.
    for (op_record, cohort, delete_space_id) in &delete_fanout {
        crate::materializer::dispatch_delete_descendants(
            op_record,
            cohort,
            delete_space_id.as_ref(),
            materializer.loro_state(),
        );
    }

    tx.commit_and_dispatch(materializer).await?;

    // #4733: ONE removal over the union the cohort UPDATE consumed, not one
    // per root. `remove_fts_for_blocks` is a single batched DELETE, so a
    // per-root call would repeat it over overlapping id sets for no gain —
    // and `union_cohort` is already the deduped list the SQL cascade used, so
    // the rows removed and the rows tombstoned cannot drift.
    crate::materializer::remove_deleted_cohort_fts(pool, &union_cohort).await;

    // `deleted_count` is the number of blocks the cascade soft-deleted (roots
    // + descendants combined) — callers can compare against `block_ids.len()`
    // to compute "skipped because missing". `affected_page_ids` (#4480) is the
    // page subset of that same cascade; see [`BatchDeleteResponse`].
    Ok(BatchDeleteResponse {
        deleted_count: deleted_rows.cast_signed(),
        affected_page_ids,
        deleted_at: Some(now),
    })
}

/// Tauri command: batch-delete blocks by ids.
///
/// Delegates to [`delete_blocks_by_ids_inner`]. Single IMMEDIATE tx
/// covers the whole batch — collapses the legacy N-IPC loop in
/// `useBlockMultiSelect.handleBatchDelete` into one round-trip and
/// one writer-lock window. Returns a [`BatchDeleteResponse`]: the number of
/// blocks soft-deleted (roots + descendants combined) plus the page ids inside
/// that cascade (#4480 — the frontend cannot see the cascade, so it cannot
/// evict the nested pages the cascade swept out of the `[[` picker's cache),
/// and the op refs, one per root in the order given, for the undo stack.
#[tauri::command]
#[specta::specta]
pub async fn delete_blocks_by_ids(
    ctx: State<'_, WriteCtx>,
    block_ids: Vec<BlockId>,
) -> Result<WithOps<BatchDeleteResponse>, AppError> {
    capture_op_refs(delete_blocks_by_ids_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        block_ids,
    ))
    .await
    .map_err(sanitize_internal_error)
}

/// #81 / bulk move N blocks to a target space (the Pages
/// multi-select "move selected to space" action).
///
/// A "space" is a page block flagged `is_space = 'true'`; a block's
/// membership is the reserved `space` ref-property pointing at the space
/// block (see `commands/spaces.rs`). Moving a block between spaces is
/// exactly `SetProperty(key = "space", value_ref = <space_id>)` — the same
/// op the single-row frontend path emits via `set_property`. This command
/// applies that op to every block in `block_ids` inside ONE
/// `BEGIN IMMEDIATE` transaction, collapsing what would otherwise be one
/// `set_property` IPC per selected row.
///
/// One `SetProperty(space)` op is appended per block actually moved, so the
/// `LAST_APPEND` task-local drains as ONE activity-feed entry covering the
/// whole batch. The whole batch shares one op-log seq range.
///
/// **Space validation runs ONCE** (mirrors `create_page_in_space_inner`):
/// `space_id` must resolve to a live, non-conflict block carrying
/// `is_space = 'true'`. A bad target aborts the whole tx with
/// `AppError::Validation` — a caller error, not data drift.
///
/// **Per-block leniency** (mirrors `set_todo_state_batch_inner`): each id
/// that no longer resolves to a live block is silently SKIPPED rather than
/// aborting the batch — multi-select races against concurrent deletes /
/// sync replay. The per-block write reuses [`set_property_in_tx`] so the
/// reserved-`space`-key materialisation + op-log shape is identical to the
/// single-row path (the `space` key is exempt from the cross-space ref
/// guard — it is precisely *how* blocks move between spaces).
///
/// **Property losses (#5841 S0.6):** a property the target space does not
/// define identically is dropped (`space_move`). `acknowledged` must equal
/// what `preview_space_move` reports now, recomputed in this tx; a move that
/// loses nothing needs none. The drops are `DeleteProperty` ops carrying the
/// value, appended before the moves, so one undo moves the pages back and
/// then restores the values.
///
/// Returns the number of blocks actually moved (NOT the input list length).
///
/// # Errors
///
/// - [`AppError::Validation`] — empty input list, > [`MAX_BATCH_BLOCK_IDS`](agaric_store::pagination::MAX_BATCH_BLOCK_IDS) entries, `space_id` is not a live space block, or the drops and moves would exceed one undo
/// - [`ValidationCode::UnacknowledgedPropertyLoss`] — the losses differ from `acknowledged`
/// - [`ValidationCode::DuplicatePageTitle`] — a moved page's title or tag's name is taken in `space_id`, by a live page or tag there or by another one this move brings
#[instrument(
    skip(pool, device_id, materializer, block_ids, acknowledged),
    err(level = "info")
)]
pub async fn move_blocks_to_space_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_ids: Vec<BlockId>,
    space_id: String,
    acknowledged: &[super::PropertyLoss],
) -> Result<i64, AppError> {
    if block_ids.is_empty() {
        return Err(AppError::validation(
            "block_ids list cannot be empty".into(),
        ));
    }
    crate::commands::ensure_batch_within_cap("block_ids", block_ids.len())?;

    // #107: BlockId normalises to uppercase on construction; re-derive owned
    // String form. `space_id` (SpaceId, separate type) is still a String arg
    // and needs explicit normalisation.
    let block_ids: Vec<String> = block_ids.into_iter().map(BlockId::into_string).collect();
    let space_id = space_id.to_ascii_uppercase();

    // One IMMEDIATE tx covers space validation + every per-block move.
    let mut tx = CommandTx::begin_immediate(pool, "move_blocks_to_space").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    crate::commands::spaces::require_live_space_in_tx(&mut tx, &space_id).await?;

    // #2038: resolve the live target set in ONE membership query instead of a
    // per-block existence SELECT inside the loop (N+1). Skip-on-miss preserved:
    // a row deleted between FE selection and this call is absent from `alive`.
    let block_ids_json = serde_json::to_string(&block_ids)?;
    let alive: std::collections::HashSet<String> = sqlx::query_scalar!(
        r#"SELECT id FROM blocks
           WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL"#,
        block_ids_json
    )
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();

    super::space_move::drop_acknowledged_losses_in_tx(
        &mut tx,
        materializer,
        device_id,
        &block_ids_json,
        &space_id,
        alive.len(),
        acknowledged,
    )
    .await?;

    let mut moved: i64 = 0;
    for block_id in block_ids {
        if !alive.contains(&block_id) {
            continue;
        }

        // Reuse the canonical per-row helper so reserved/ref-key validation,
        // op_log append (recorded in LAST_APPEND), and the `block_properties`
        // materialised write share the single source of truth with the
        // single-row `set_property` path. The `space` key is non-reserved and
        // is exempt from the cross-space ref guard (see `set_property_in_tx`).
        // Its declaration is built in, so the helper reads no row per block.
        let (_row, op_record) = set_property_in_tx(
            &mut tx,
            materializer.loro_state(),
            device_id,
            block_id,
            SPACE_PROPERTY_KEY,
            None,
            None,
            None,
            Some(space_id.clone()),
            None,
        )
        .await?;
        tx.enqueue_background(op_record);
        moved += 1;
    }
    // #6099: as a rename is refused, a move brings no page title or tag name
    // into a space where another live page or tag holds it; the tx rolls back.
    reject_taken_names(&mut tx, &alive.iter().collect::<Vec<_>>()).await?;

    tx.commit_and_dispatch(materializer).await?;

    Ok(moved)
}

/// Tauri command: move N blocks to a target space (#81).
/// Delegates to [`move_blocks_to_space_inner`]. Returns the number of
/// blocks actually moved. `acknowledged_loss` is what `preview_space_move`
/// listed and the user confirmed; `None` when it listed nothing.
#[tauri::command]
#[specta::specta]
pub async fn move_blocks_to_space(
    ctx: State<'_, WriteCtx>,
    block_ids: Vec<BlockId>,
    space_id: SpaceId,
    acknowledged_loss: Option<Vec<super::PropertyLoss>>,
) -> Result<i64, AppError> {
    // b2 (#2248): required-target-space commands take the `SpaceId` newtype at
    // the wire boundary. The lenient `Deserialize` only uppercases, so reject a
    // malformed id here rather than letting a never-matching filter reach the
    // space-existence check with an opaque error.
    space_id.validate_shape()?;
    move_blocks_to_space_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        block_ids,
        space_id.into_string(),
        &acknowledged_loss.unwrap_or_default(),
    )
    .await
    .map_err(sanitize_internal_error)
}

/// [`restore_block_inner`]'s validation phase, inside its IMMEDIATE tx
/// (TOCTOU-safe): the block exists, is deleted, and its `deleted_at` matches
/// `deleted_at_ref`. Returns its `block_type`.
async fn verify_restorable_in_tx(
    tx: &mut CommandTx,
    block_id: &str,
    deleted_at_ref: i64,
) -> Result<String, AppError> {
    // #2037 pt2: also read `block_type` so the post-commit dispatch can
    // narrow the cache-rebuild fan-out for a CONTENT block.
    let row = sqlx::query!(
        "SELECT deleted_at, block_type FROM blocks WHERE id = ?",
        block_id
    )
    .fetch_optional(&mut ***tx)
    .await?;

    let block_type = match row {
        None => {
            return Err(AppError::NotFound(format!("block '{block_id}'")));
        }
        Some(ref r) if r.deleted_at.is_none() => {
            return Err(AppError::InvalidOperation(format!(
                "block '{block_id}' is not deleted"
            )));
        }
        Some(r) => {
            if let Some(ref actual_deleted_at) = r.deleted_at
                && *actual_deleted_at != deleted_at_ref
            {
                return Err(AppError::InvalidOperation(format!(
                    "block '{block_id}' deleted_at mismatch: expected '{deleted_at_ref}', got '{actual_deleted_at}'"
                )));
            }
            r.block_type
        }
    };
    Ok(block_type)
}

/// One restored root's engine fan-out, in the restore's transaction (#6521):
/// the seed cohort and the ancestor chain onto the per-space Loro engine. The
/// command's `loro_doc_delta` row holds it, and a rollback rewinds it.
///
/// The restore commands do no other engine work: unlike `delete_block_inner`
/// they do not route through `apply_op_projected`, so without this every
/// block they un-delete stays tombstoned in the per-space CRDT and the next
/// `reproject_block_deleted_at_from_engine` re-deletes it in SQL (#3856), or,
/// for the #1884 ancestor chain alone, re-deletes a PARENT over its now-live
/// child (#3834, #2017).
///
/// It runs after the command's own cohort UPDATE and upward walk, because
/// the fan-out resolves the space from the seed, which
/// `resolve_block_space` answers only once the row is live again.
/// `apply_restore_block_via_loro` could not have carried the write for the
/// same reason: it resolves BEFORE the rows are alive, so it anchors on the
/// seed's PARENT — and in the #1884 shape (child trashed first, parent
/// trashed after) that parent is itself tombstoned and the apply degrades to
/// the `sql_only` fallback. Engine `apply_restore_block` is idempotent, so
/// re-applying an already-live member is a no-op. Infallible / log-only,
/// descendants first, then ancestors, as `apply_op_tx` orders them.
async fn restore_root_onto_engine(
    tx: &mut CommandTx,
    state: &agaric_engine::loro::shared::LoroState,
    op_record: &op_log::OpRecord,
    restore_cohort: &[String],
    restored_chain: &[String],
) {
    crate::materializer::dispatch_restore_descendants(tx, op_record, restore_cohort, state).await;
    crate::materializer::dispatch_restore_ancestors(tx, op_record, restored_chain, state).await;
}

/// [`restore_block_inner`]'s post-commit repair: the link and FTS re-index of
/// the restored seed cohort and ancestor chain.
async fn repair_restored_links_and_fts(
    pool: &SqlitePool,
    restore_cohort: &[String],
    restored_chain: &[String],
) {
    // #4285 POST-COMMIT LINK repair. The caller's `commit_and_dispatch`
    // enqueued a `ReindexBlockLinks` for the SEED (#4209's fix, via
    // `invalidations_for_op`) and could not enqueue one for anything else:
    // that function is a pure function of the `OpRecord` and never sees the
    // cohort, which is walked inside the transaction. So a referrer waiting
    // on a restored DESCENDANT — and that descendant's own outbound edges,
    // which a deleted-window reindex diffed away — stayed stranded on the
    // path most users are actually on. The seed is repeated (idempotent)
    // rather than filtered out.
    crate::materializer::reindex_restored_cohort_links(pool, restore_cohort, restored_chain).await;
    // #4733: the FTS half of the same two sets — `UpdateFtsBlock` reached the
    // seed alone, and the delete's cohort removal is what created the debt.
    let restored_fts: Vec<&str> = restore_cohort
        .iter()
        .chain(restored_chain.iter())
        .map(String::as_str)
        .collect();
    crate::materializer::reindex_restored_cohort_fts(pool, &restored_fts).await;
}

/// Restore a soft-deleted block and its descendants.
///
/// Validates the block exists and is deleted with the expected `deleted_at`
/// timestamp (optimistic concurrency guard), appends a `RestoreBlock` op,
/// clears `deleted_at` on matching descendants, and dispatches background
/// cache tasks.
///
/// # Errors
///
/// - [`AppError::NotFound`] — block does not exist
/// - [`AppError::InvalidOperation`] — block is not deleted, or `deleted_at` timestamp mismatch
/// - [`AppError::Validation`] — a restored page's title or tag's name is held by another live page or tag of its space (#5281, #6051)
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn restore_block_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: BlockId,
    deleted_at_ref: i64,
) -> Result<RestoreResponse, AppError> {
    // #107: BlockId normalises to uppercase on construction; re-derive owned
    // String form for sqlx binds / format! below.
    let block_id = block_id.into_string();

    // Single IMMEDIATE transaction: validation + op_log + restore.
    // BEGIN IMMEDIATE eagerly acquires the write lock, preventing
    // SQLITE_BUSY_SNAPSHOT and fixing the TOCTOU window between validation
    // and the actual mutation.
    //
    // Slow-acquire timed via `begin_immediate_logged`.
    // + CommandTx inherits slow-acquire tracing from
    // begin_immediate_logged AND couples commit + post-commit dispatch.
    let mut tx = CommandTx::begin_immediate(pool, "cmd_restore_block").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    let block_type = verify_restorable_in_tx(&mut tx, &block_id, deleted_at_ref).await?;

    let payload = OpPayload::RestoreBlock(RestoreBlockPayload {
        block_id: BlockId::from_trusted(&block_id),
        deleted_at_ref,
    });

    // Append to op_log within transaction
    let op_record =
        op_log::append_local_op_in_tx(&mut tx, device_id, payload, crate::db::now_ms()).await?;

    // Restore within same transaction.
    //
    // Cohort-contiguous, depth-UNBOUNDED walk (batched capped CTEs,
    // re-anchored at the depth-100 boundary) + json_each UPDATE — the SAME
    // shape as `project_restore_block_to_sql` and `collect_restore_cohort`,
    // so the SQL rows this command clears, the replay projection, and the
    // engine fan-out all consume one walk definition and cannot
    // diverge on a merged tree deeper than the cap. Cohort identity stays
    // structural (#1055): each batch's recursive arm only descends through
    // `deleted_at = ?` children, which also keeps conflict copies (independent
    // lifecycles) out of the bulk restore.
    let restore_cohort = agaric_store::block_descendants::collect_subtree_ids_unbounded(
        &mut tx,
        &block_id,
        agaric_store::block_descendants::DescendantWalkFilter::Cohort(deleted_at_ref),
    )
    .await?;
    // #3856: the walked cohort is KEPT (it used to be CONSUMED building this
    // JSON payload) — it is exactly the set the engine fan-out
    // below must drive, and re-deriving it after the UPDATE is impossible: the
    // `deleted_at = ?` filter no longer identifies a cohort whose rows are all
    // NULL again. `to_string(&…)` serialises the same JSON array the consuming
    // `Value::from` did, and is the form the batch path already uses.
    let restore_cohort_json = serde_json::to_string(&restore_cohort)?;
    // #2895 slice 2: the json_each cohort restore UPDATE now lives behind the
    // `blocks`-owning engine crate (byte-identical SQL).
    let restored_rows = agaric_engine::block_ops::write_cohort_deleted_at_json(
        &mut tx,
        &restore_cohort_json,
        agaric_engine::block_ops::CohortDeletedAt::ClearWhereRef(deleted_at_ref),
    )
    .await?;

    // #1884: also restore UPWARD. The downward CTE above only clears
    // `deleted_at` on the block and its descendants, but the block's PARENT
    // may itself be soft-deleted (delete child → later delete parent: the
    // parent's cascade SKIPS the already-deleted child, so the child becomes
    // a trash root). Restoring the child alone would make it LIVE under a
    // still-tombstoned, invisible parent — absent from both tree and trash.
    // Walk up the contiguous soft-deleted ancestor chain to the nearest live
    // ancestor (or root) and restore it, reconnecting the block to the live
    // tree. Done BEFORE the page/space re-derivation below so it sees the
    // restored ancestors. Returns the TOPMOST restored ancestor id (or `None`
    // when the parent chain was already live), used below as the re-derivation
    // root so the whole reconnected subtree is refreshed.
    // #3834: keep the FULL restored chain, not just `topmost`. The engine
    // fan-out for it runs below (`dispatch_restore_ancestors`), in
    // this command — NOT, as this comment used to claim, in the materializer
    // replay arm (`apply_op` → `dispatch_restore_ancestors`). That arm runs
    // for a locally authored op only if boot replays it (the snapshot pass
    // moves the cursor past LOCAL ops, #5418), and by then the chain is already
    // live in SQL and `project_restore_block_to_sql` walks up onto a LIVE
    // parent and returns an EMPTY chain, so the replay fans nothing out. The
    // ancestors would therefore stay live in SQL and still tombstoned in the
    // per-space CRDT, and the next `reproject_block_deleted_at_from_engine`
    // would read the stale engine tombstone and RE-DELETE them in SQL — the
    // self-perpetuating divergence #2017 documents.
    let restored_chain =
        agaric_store::block_descendants::restore_deleted_ancestor_chain(&mut tx, &block_id).await?;
    let restored_ancestor_top = restored_chain.topmost.clone();

    // The pre-fix #2268 `MAX(depth)` saturation probe is gone — the
    // batched walk above no longer truncates at the depth-100 cap (crossing
    // it warns loudly inside `collect_subtree_ids_unbounded` instead).

    // Refresh `page_id` for the restored subtree synchronously,
    // mirroring the recursive-CTE UPDATE in `move_block_inner` (see
    // `move_ops.rs:177-234`). No vault-wide `RebuildPageIds` follows a
    // restore (#6522), so the restore's own re-derivation is what keeps
    // callers from reading a stale `page_id`, and it has to hold
    // against drift from ANY source (a replayed remote move, a crash between
    // two writes, a repaired-but-not-yet-swept row). This comment used to
    // name ONE such source — "`move_block_inner`'s recursive UPDATE skips
    // deleted descendants, so a soft-deleted block keeps its pre-move
    // `page_id` until restore" — which #3919 removed: the move's in-tx walk
    // no longer filters `deleted_at`, so it re-derives tombstoned
    // descendants too. That narrowed the sources of drift; it did not remove
    // the requirement, so this call stays.
    //
    // Invariant #9: the recursive CTE bounds `depth < 100`. It does NOT
    // filter `deleted_at` (#3919) — ownership is structural, and the
    // vault-wide `RebuildPageIds` it mirrors has never filtered tombstones
    // either. (The `deleted_at IS NULL` filter this paragraph used to
    // describe was justified by "conflict copies inherit `parent_id` from
    // the original"; the `blocks.is_conflict` column and the whole
    // conflict-copy concept were deleted long before, so that justification
    // had outlived its subject.)
    //
    // #664: recompute `page_id` AND `space_id` for the restored subtree,
    // synchronously (callers read space-scoped lists right after commit, so
    // both columns must be re-derived in-tx). Shared helper lives in
    // `crate::commands::block_cleanup`.
    agaric_store::block_descendants::rederive_page_and_space_ids(&mut tx, &block_id).await?;

    // #1884: when an ancestor chain was also restored above, drive the
    // re-derivation / inheritance / cache recompute from the TOPMOST restored
    // ancestor, so the entire reconnected subtree — not just `block_id`'s —
    // gets correct `page_id`/`space_id`, inherited tags, and page counts. When
    // no ancestor was restored this resolves to `block_id` (unchanged
    // behaviour).
    let inheritance_root = restored_ancestor_top
        .clone()
        .unwrap_or_else(|| block_id.clone());
    if inheritance_root != block_id {
        agaric_store::block_descendants::rederive_page_and_space_ids(&mut tx, &inheritance_root)
            .await?;
    }

    // Recompute inherited tags for restored subtree
    agaric_store::tag_inheritance::recompute_subtree_inheritance(&mut tx, &inheritance_root)
        .await?;

    let restored: Vec<&String> = restore_cohort.iter().chain(&restored_chain.chain).collect();
    reject_taken_names(&mut tx, &restored).await?;
    // #5371: the rebuild swept a trashed page's `pages_cache` row, and the
    // Pages list reads its rows from there.
    agaric_store::cache::insert_missing_pages_cache_rows(&mut tx, &restored).await?;

    // #2042: pages_cache counts for the restored subtree's pages are recomputed
    // by the background `RebuildPagesCacheCounts` task (enqueued via
    // `enqueue_lifecycle_background` below), not synchronously here — see
    // `delete_block_inner`. Counts are briefly stale until the background drain.

    // Commit + fire-and-forget background cache dispatch. #2037 pt2: thread
    // the block's type so the materializer narrows the rebuild fan-out for a
    // content-block restore.
    //
    // Wrapped once in `Arc` so the dispatch queue borrows the record by
    // refcount AND the engine fan-out below can still reference it.
    let op_record = Arc::new(op_record);
    tx.enqueue_lifecycle_background(Arc::clone(&op_record), block_type);
    restore_root_onto_engine(
        &mut tx,
        materializer.loro_state(),
        &op_record,
        &restore_cohort,
        &restored_chain.chain,
    )
    .await;
    tx.commit_and_dispatch(materializer).await?;

    repair_restored_links_and_fts(pool, &restore_cohort, &restored_chain.chain).await;

    Ok(RestoreResponse {
        block_id,
        restored_count: restored_rows,
    })
}

/// One purge root's engine fan-out inputs: the appended
/// `PurgeBlock` op record (for op identity + timestamp), the pre-cascade
/// subtree cohort ids, and the root's space.
type PurgeEngineFanout = (
    Arc<op_log::OpRecord>,
    Vec<String>,
    Option<agaric_store::space::SpaceId>,
);

/// #1257 PRE-CASCADE capture for the engine purge fan-out.
///
/// Captures a purge root's full subtree COHORT and its SPACE while the SQL
/// rows still exist — once `purge_subtree_tables` runs they are physically
/// gone and neither could be reconstructed. A purged block is SQL-ABSENT
/// (not soft-deleted), so it does not itself create the #1257
/// engine-live-but-SQL-deleted phantom the sync gate refuses; but the
/// engine must still drop the purged subtree from its LoroDoc to stay in
/// lockstep — otherwise the subtree keeps exporting over sync and any
/// inbound peer change touching it resurrects the purged rows into SQL.
///
/// The cohort walk mirrors the SQL cascade's shape (`deleted_at`-free,
/// `depth < 100` cap). The root is soft-deleted, so the canonical
/// `resolve_block_space` (which filters `deleted_at IS NULL`) would return
/// `None`; the denormalized `blocks.space_id` column (which survives a
/// soft-delete) is read directly instead. Shared by all three purge
/// variants (`purge_block_inner`, `purge_all_deleted_inner`,
/// `purge_blocks_by_ids_inner`) so their engine handling cannot drift.
///
/// The root's PAGE is read with it for the op (#7394), not for the engine. A
/// page's `page_id` is itself, which says nothing: left out.
async fn capture_purge_engine_fanout(
    tx: &mut CommandTx,
    root_id: &str,
) -> Result<
    (
        Vec<String>,
        Option<agaric_store::space::SpaceId>,
        Option<String>,
    ),
    AppError,
> {
    let cohort = sqlx::query_scalar::<_, String>(concat!(
        // #1655: single-root purge cohort walk via the shared
        // `descendants_cte_purge!()` macro (no `deleted_at` filter,
        // `depth < 100` cap) instead of re-inlining the CTE body.
        agaric_store::descendants_cte_purge!(),
        "SELECT id FROM descendants",
    ))
    .bind(root_id)
    .fetch_all(&mut ***tx)
    .await?;
    let root = sqlx::query!("SELECT space_id, page_id FROM blocks WHERE id = ?", root_id)
        .fetch_optional(&mut ***tx)
        .await?;
    let (space_id, page_id) = root.map_or((None, None), |r| (r.space_id, r.page_id));
    Ok((
        cohort,
        space_id.map(|s| agaric_store::space::SpaceId::from_trusted(&s)),
        page_id.filter(|page_id| page_id != root_id),
    ))
}

/// The op a purge of `root_id` appends. It carries what
/// [`capture_purge_engine_fanout`] read before the cascade: the root's space
/// and page and the rest of the cohort, which History places the purged
/// blocks' ops by once their rows are gone (#7343, #7394).
fn purge_op_payload(
    root_id: &str,
    cohort: &[String],
    space_id: Option<&agaric_store::space::SpaceId>,
    page_id: Option<&str>,
) -> OpPayload {
    let mut descendants: Vec<&str> = cohort
        .iter()
        .map(String::as_str)
        .filter(|id| *id != root_id)
        .collect();
    // The walk's order is the planner's; the payload is hashed.
    descendants.sort_unstable();
    OpPayload::PurgeBlock(PurgeBlockPayload {
        block_id: BlockId::from_trusted(root_id),
        space_id: space_id.map(|space| BlockId::from_trusted(space.as_str())),
        descendants: descendants.into_iter().map(BlockId::from_trusted).collect(),
        page_id: page_id.map(BlockId::from_trusted),
    })
}

/// #1257 engine fan-out shared by all three purge variants, run in the
/// purge's transaction (#6521): the command's `loro_doc_delta` row holds it,
/// and a rollback rewinds it. The purge commands do no other engine work.
///
/// Drops each purged subtree from the per-space Loro engine using the
/// PRE-CASCADE-captured cohort + space (the SQL rows are gone once the
/// cascade has run, so neither could be recovered then).
/// `engine_apply(PurgeBlock)` removes a block's
/// `blocks`/`block_properties`/`block_tags` entries from the LoroDoc; it is
/// per-block-id, so the whole captured cohort is driven. Mirrors the
/// delete/restore fan-out. A no-space root is a no-op; the SQL cascade stands
/// as the durable outcome.
///
/// A purged block that keys an engine is a space: its engine is evicted, as
/// the applied purge evicts it, after every engine write here and before the
/// commit, so the commit saves no delta for it (`DetachedRevert::deltas`
/// skips an engine the registry no longer holds) and no later save restores
/// the rows `purge_subtree_tables` deleted. A commit that then fails keeps
/// the rows but not the engine until the next boot rebuilds it from them;
/// the applied purge makes the same trade.
fn dispatch_purge_engine_fanout(materializer: &Materializer, fanout: &[PurgeEngineFanout]) {
    let state = materializer.loro_state();
    for (op_record, cohort, purge_space_id) in fanout {
        let Some(space_id) = purge_space_id else {
            continue;
        };
        for cohort_id in cohort {
            let payload = OpPayload::PurgeBlock(PurgeBlockPayload {
                block_id: BlockId::from_trusted(cohort_id),
                space_id: None,
                descendants: Vec::new(),
                page_id: None,
            });
            let op_id = format!(
                "{}/{}#cohort/{}",
                op_record.device_id, op_record.seq, cohort_id,
            );
            agaric_engine::merge::engine_apply(
                &op_id,
                &payload,
                &op_record.device_id,
                space_id,
                &op_record.created_at.to_string(),
                state,
            );
        }
    }
    for cohort_id in fanout.iter().flat_map(|(_, cohort, _)| cohort) {
        state
            .registry
            .evict_space(&agaric_store::space::SpaceId::from_trusted(cohort_id));
    }
}

/// Permanently purge a soft-deleted block and all its descendants.
///
/// Validates the block exists and is already soft-deleted, appends a
/// `PurgeBlock` op, then physically deletes the block, its descendants,
/// and all related rows (tags, properties, links, caches, FTS, drafts,
/// attachments) in a single deferred-FK transaction.
///
/// # Errors
///
/// - [`AppError::NotFound`] — block does not exist
/// - [`AppError::InvalidOperation`] — block is not soft-deleted
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn purge_block_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: BlockId,
) -> Result<PurgeResponse, AppError> {
    // #107: BlockId normalises to uppercase on construction; re-derive owned
    // String form for sqlx binds / format! below.
    let block_id = block_id.into_string();

    // Single IMMEDIATE transaction for validation + op_log + physical purge.
    // Previously the op_log write and the physical purge were split across two
    // transactions, meaning a crash between them left the op_log recording a
    // purge that never happened.  Now everything is in one atomic tx.
    //
    // Slow-acquire timed via `begin_immediate_logged`. Purge is
    // the most cascade-heavy write path and the most likely to show
    // contention under load.
    // + CommandTx inherits slow-acquire tracing from
    // begin_immediate_logged AND couples commit + post-commit dispatch.
    let mut tx = CommandTx::begin_immediate(pool, "cmd_purge_block").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    // Validate inside transaction (TOCTOU-safe). #2037 pt2: also read
    // `block_type` so the post-commit dispatch can narrow the cache-rebuild
    // fan-out for a CONTENT block.
    let row = sqlx::query!(
        "SELECT deleted_at, block_type FROM blocks WHERE id = ?",
        block_id
    )
    .fetch_optional(&mut **tx)
    .await?;

    let block_type = match row {
        None => {
            return Err(AppError::NotFound(format!("block \'{block_id}\'")));
        }
        Some(ref r) if r.deleted_at.is_none() => {
            return Err(AppError::InvalidOperation(format!(
                "block \'{block_id}\' must be soft-deleted before purging"
            )));
        }
        Some(r) => r.block_type, // block is deleted, proceed with purge
    };

    // Refuse to purge a tree that is so deep the cascade
    // would saturate the depth-100 cap. Hard delete must be
    // all-or-nothing — a saturating cascade leaves dangling rows past
    // depth 100. Checked BEFORE the physical delete so the abort is
    // a clean rollback (op_log entry not yet appended; tx not yet
    // committed). Standard-variant under-detection of pure-conflict
    // chains is acceptable: the cap is preserved either way and the
    // operator gets a clear error on the common case.
    if agaric_store::block_descendants::cascade_depth_saturated(&mut **tx, &block_id).await? {
        return Err(AppError::validation(format!(
            "block '{block_id}' subtree is too deep to purge (>=99 levels); \
             the recursive cascade would hit the depth-100 cap and leave \
             descendants below depth 100 dangling. Purge in chunks instead.",
        )));
    }

    // #1257 PRE-CASCADE capture: the purge cohort + space must be read
    // BEFORE the physical delete below erases them — see
    // `capture_purge_engine_fanout`. Drives the engine fan-out
    // that keeps the per-space LoroDoc in lockstep with the SQL purge
    // (mirroring `purge_blocks_by_ids_inner`).
    let (purge_cohort, purge_space_id, purge_page_id) =
        capture_purge_engine_fanout(&mut tx, &block_id).await?;

    // Append to op_log within transaction
    let payload = purge_op_payload(
        &block_id,
        &purge_cohort,
        purge_space_id.as_ref(),
        purge_page_id.as_deref(),
    );
    let op_record = Arc::new(
        op_log::append_local_op_in_tx(&mut tx, device_id, payload, crate::db::now_ms()).await?,
    );

    // --- Inline physical purge (previously soft_delete::purge_block) ---
    // Defer FK checks until commit — the entire subtree will be gone by then
    // so no constraints will be violated.
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut **tx)
        .await?;

    // #2042: pages_cache counts for surviving pages that lose an inbound edge
    // (or a child) from this purged subtree are recomputed by the background
    // `RebuildPagesCacheCounts` task (enqueued via `enqueue_lifecycle_background`
    // below), not synchronously here — a large-subtree purge must not hold the
    // single-writer lock for the O(descendants) count walk. See
    // `delete_block_inner`.

    // PURGE: erase every row descended from the purged block. The
    // single-root `descendants_cte_purge!()` walks the subtree without
    // filters, bounded only by `depth < 100` against corrupted parent_id
    // chains. #664: the satellite-table chain (block_tags … blocks) lives in
    // the shared `crate::commands::block_cleanup::purge_subtree_tables`
    // helper — the single source of truth across all three purge variants.
    // The materializer's `OpType::PurgeBlock` handler mirrors this sequence
    // for remote ops.
    let purge_counts = crate::commands::block_cleanup::purge_subtree_tables(
        &mut tx,
        agaric_store::descendants_cte_purge!(),
        "SELECT id FROM descendants",
        Some(&block_id),
    )
    .await?;
    let count = purge_counts.blocks;

    // #2042: see the note above — surviving pages' counts are recomputed by the
    // background `RebuildPagesCacheCounts` task, not synchronously here.

    // Commit + fire-and-forget background cache dispatch. #2037 pt2: thread
    // the block's type so the materializer narrows the rebuild fan-out for a
    // content-block purge.
    tx.enqueue_lifecycle_background(Arc::clone(&op_record), block_type);
    // #1257: drop the purged subtree from the per-space Loro engine (see
    // `dispatch_purge_engine_fanout`).
    dispatch_purge_engine_fanout(materializer, &[(op_record, purge_cohort, purge_space_id)]);
    tx.commit_and_dispatch(materializer).await?;

    // #85 F2 / #3259: reclaim any bytes this purge orphaned via the
    // refcount-aware GC pass — never by unlinking the purged rows' own
    // `fs_path`s, which may be shared with surviving rows.
    enqueue_purged_attachment_gc(materializer, purge_counts.attachment_rows);
    // #6843: a `((ref))` to a purged block no longer shows its text.
    crate::materializer::reindex_purge_referrers_fts(pool, &purge_counts.fts_referrers).await;

    Ok(PurgeResponse {
        block_id,
        purged_count: count,
    })
}

/// One soft-deleted cascade root, as [`select_trash_cascade_roots_in_tx`]
/// and [`load_restore_roots_in_tx`] report it.
struct TrashCascadeRoot {
    id: String,
    deleted_at: Option<i64>,
    block_type: String,
}

/// C9 (#345) — derive cascade roots from the op-log when one exists,
/// falling back to the structural heuristic only for op-less tombstones.
///
/// Production deletes go through `delete_block_inner`, which appends one
/// `DeleteBlock` op per root with `op.created_at == blocks.deleted_at`
/// (the same `now` is written to both). Matching on that timestamp makes
/// the root test exact and collision-proof:
///   * a true root's tombstone equals its own delete op's timestamp;
///   * a cascade descendant carries the ROOT's timestamp (different
///     `block_id`), so it never matches its own (absent) op;
///   * a block re-trashed as a descendant after a prior root delete
///     (del@T1 → restore → cascade@T2) carries `deleted_at = T2` while
///     its stale op has `created_at = T1` — correctly demoted.
///
/// This fixes the same-ms collision the old structural heuristic
/// ("root = parent_id NULL or parent's `deleted_at` differs") produced:
/// `del child@T` then `del parent@T` left both sharing `deleted_at = T`,
/// so the heuristic demoted the child → one fewer `RestoreBlock` op →
/// a peer's replay left the child unrestored. `now_ms()` is not strictly
/// monotonic across pool connections, so a pure structural test could
/// never be made collision-safe; the op id is authoritative.
///
/// The structural fallback (the `OR NOT EXISTS(delete_block op)` branch)
/// is retained ONLY for tombstones with no `delete_block` op at all —
/// op-less soft-deletes from recovery, legacy data, or the low-level
/// `cascade_soft_delete` primitive (which does not append to `op_log`).
/// For those there is no op id to key on, so the original parent-vs-self
/// `deleted_at` comparison remains the best available signal.
/// #2037 pt2: select `block_type` so each per-root dispatch can narrow
/// the rebuild fan-out for a CONTENT root.
async fn select_trash_cascade_roots_in_tx(
    tx: &mut CommandTx,
) -> Result<Vec<TrashCascadeRoot>, AppError> {
    Ok(sqlx::query_as!(
        TrashCascadeRoot,
        "SELECT b.id, b.deleted_at, b.block_type FROM blocks b \
         WHERE b.deleted_at IS NOT NULL \
         AND ( \
           EXISTS ( \
             SELECT 1 FROM op_log o \
             WHERE o.op_type = 'delete_block' \
               AND o.block_id = b.id \
               AND o.created_at = b.deleted_at \
           ) \
           OR ( \
             NOT EXISTS ( \
               SELECT 1 FROM op_log o \
               WHERE o.op_type = 'delete_block' AND o.block_id = b.id \
             ) \
             AND ( \
               b.parent_id IS NULL \
               OR NOT EXISTS ( \
                 SELECT 1 FROM blocks p \
                 WHERE p.id = b.parent_id AND p.deleted_at = b.deleted_at \
               ) \
             ) \
           ) \
         )"
    )
    .fetch_all(&mut ***tx)
    .await?)
}

/// Restore ALL soft-deleted blocks in a single transaction.
///
/// Finds cascade roots from the op-log, creates a `RestoreBlock` op for
/// each, then clears `deleted_at` on ALL deleted blocks. Recomputes tag
/// inheritance afterward.
///
/// # Cascade-root derivation (C9, #345 — fixed)
///
/// Cascade roots are derived from the `delete_block` op-log entries
/// (`op.created_at = blocks.deleted_at`) when one exists, falling back to
/// the structural `deleted_at`-equality heuristic only for op-less
/// tombstones (recovery / legacy / the low-level `cascade_soft_delete`
/// primitive, which does not append to `op_log`). This closes the prior
/// same-millisecond collision window where two distinct cascade-delete
/// events whose roots shared a timestamp were conflated into a single root,
/// emitting one fewer `RestoreBlock` op than performed and leaving a peer's
/// replay with one subtree unrestored. `now_ms()` is not strictly monotonic
/// across pool connections, so a pure structural heuristic could not be made
/// collision-safe; for op-backed deletes the op id is authoritative.
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn restore_all_deleted_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
) -> Result<BulkTrashResponse, AppError> {
    // CommandTx couples commit + post-commit dispatch.
    let mut tx = CommandTx::begin_immediate(pool, "bulk_restore_trash").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    let roots = select_trash_cascade_roots_in_tx(&mut tx).await?;

    if roots.is_empty() {
        return Ok(BulkTrashResponse { affected_count: 0 });
    }

    let now = crate::db::now_ms();
    // #3856: per-root (op record, PRE-UPDATE cohort) pairs for the engine
    // fan-out below. Like the other two restore paths, this command does
    // no other engine work, so without it every block it un-deletes stays
    // tombstoned in the per-space CRDT and the next
    // `reproject_block_deleted_at_from_engine` re-deletes the whole trash in
    // SQL. Capture is per ROOT, not one flat list of every tombstone: the
    // fan-out resolves its target space from the ROOT op's block, so a flat list
    // would drive one space's engine with another space's ids ("empty trash" is
    // cross-space by construction).
    let mut restore_fanout: Vec<(Arc<op_log::OpRecord>, Vec<String>)> =
        Vec::with_capacity(roots.len());
    // Append one RestoreBlock op per root for sync compatibility.
    for root in &roots {
        // The selecting query filters `WHERE deleted_at IS NOT NULL`, so this
        // is a structural invariant. Return a graceful AppError instead of
        // panicking if a schema/migration bug ever violates it (#542).
        let deleted_at_ref = root.deleted_at.ok_or_else(|| {
            AppError::InvalidOperation(format!(
                "restore: block {} selected as deleted but has NULL deleted_at",
                root.id
            ))
        })?;
        let inner_payload = RestoreBlockPayload {
            block_id: BlockId::from_trusted(&root.id),
            deleted_at_ref,
        };
        let op_record = Arc::new(
            op_log::append_local_op_in_tx(
                &mut tx,
                device_id,
                OpPayload::RestoreBlock(inner_payload.clone()),
                now,
            )
            .await?,
        );
        tx.enqueue_lifecycle_background(Arc::clone(&op_record), root.block_type.clone());
        // #3856 PRE-UPDATE capture of this root's connected delete cohort — the
        // same `collect_restore_cohort` walk the batch path uses. It MUST run
        // before `clear_all_deleted_at` below: once every tombstone is NULL the
        // `deleted_at = deleted_at_ref` filter matches nothing and the cohort is
        // unrecoverable. Roots partition the tombstones (a cascade descendant
        // carries its root's timestamp and is reached by the contiguous walk; a
        // separately-trashed descendant carries its own and is itself a root),
        // so the union of these cohorts is the set the UPDATE clears.
        let cohort = crate::materializer::collect_restore_cohort(&mut tx, &inner_payload).await?;
        restore_fanout.push((op_record, cohort));
    }

    // Bulk restore: clear deleted_at on ALL deleted blocks. #2895 slice 2:
    // behind the `blocks`-owning engine crate (byte-identical SQL).
    let count = agaric_engine::block_ops::clear_all_deleted_at(&mut tx).await?;

    // (a) + P7 (#346): refresh `page_id` for every restored block
    // synchronously. No vault-wide `RebuildPageIds` follows a restore
    // (#6522), so without this sync update callers would read a stale
    // `page_id`. (This used to cite the move as the source — "a
    // soft-deleted block keeps its pre-move `page_id` because
    // `move_block_inner`'s recursive UPDATE skips deleted descendants".
    // #3919 dropped that filter, so the move is no longer a source of the
    // drift; the backfill below is NOT thereby dead, because it is a
    // whole-table fixpoint that also covers drift the in-tx walk cannot
    // reach — subtrees deeper than its `depth < 100` cap, rows repaired by
    // a replayed remote op, and anything a crash left half-written.)
    //
    // The prior implementation looped ~4 single-row queries per root
    // (SELECT parent_id, SELECT parent page_id, SELECT block_type, UPDATE
    // self, then a per-root recursive UPDATE). Because `restore_all_deleted_inner`
    // clears `deleted_at` on the ENTIRE table above, every block is now
    // alive, so `page_id` can be recomputed for the whole tree set-based in
    // two statements regardless of root count:
    //   1. pages self-reference (`page_id = id`);
    //   2. a single recursive CTE walks parent→child from the page roots,
    //      propagating each page's id down to its non-page descendants.
    // This mirrors the post-recovery fixpoint in
    // `recover_blocks_from_op_log` (`db.rs`), collapsed into one recursive
    // pass (`depth < 100` bounds runaway recursion on corrupted chains;
    // invariant #9). No `deleted_at` filter is needed — nothing is deleted
    // at this point — and conflict copies, now also alive, are correctly
    // routed to their own page ancestry.
    // #2895 slice 2: both page_id backfill statements now live behind the
    // `blocks`-owning engine crate (`rebuild_all_page_ids` — byte-identical).
    agaric_engine::block_ops::rebuild_all_page_ids(&mut tx).await?;

    // Recompute tag inheritance for all restored root blocks
    for root in &roots {
        agaric_store::tag_inheritance::recompute_subtree_inheritance(&mut tx, &root.id).await?;
    }
    // #5371: as in `restore_block_inner`. The roots' cohorts are every
    // tombstone the UPDATE cleared.
    let restored: Vec<&String> = restore_fanout.iter().flat_map(|(_, c)| c).collect();
    // After the `page_id` backfill above, which it reads. As in
    // `restore_block_inner`, nothing vault-wide follows to do it (#6522).
    agaric_store::cache::rederive_space_ids_in_tx(&mut tx, &restored).await?;
    agaric_store::cache::insert_missing_pages_cache_rows(&mut tx, &restored).await?;

    // #3856 engine fan-out per root, the same `restore_root_onto_engine` the
    // single and batch restores run. The ancestor chain is EMPTY here and
    // that is not an omission: this variant clears EVERY tombstone, so an
    // ancestor chain is either inside a root's cohort or is a root of its own,
    // so the #1884 upward walk is vacuous on this path (which is what hid
    // #3818 on the batch path that copied it). Overlapping cohorts are
    // harmless: engine `apply_restore_block` is idempotent.
    for (op_record, cohort) in &restore_fanout {
        restore_root_onto_engine(&mut tx, materializer.loro_state(), op_record, cohort, &[]).await;
    }

    // Commit + drain enqueued background dispatches in FIFO order.
    tx.commit_and_dispatch(materializer).await?;

    // #4285: the link repair of each root's cohort, as the single restore
    // runs it.
    for (_, cohort) in &restore_fanout {
        crate::materializer::reindex_restored_cohort_links(pool, cohort, &[]).await;
    }
    // #4733: the FTS rows of every restored cohort, in ONE pass. Unlike the
    // link repair above, `reindex_fts_for_ids` pays a
    // `load_ref_maps` — a full scan of every tag and page block — per CALL,
    // so a per-root call would cost N of them to reach the same answer. The
    // helper dedupes what it is handed, so overlapping cohorts are free.
    let restored_union: Vec<&str> = restore_fanout
        .iter()
        .flat_map(|(_, cohort)| cohort.iter())
        .map(String::as_str)
        .collect();
    crate::materializer::reindex_restored_cohort_fts(pool, &restored_union).await;

    Ok(BulkTrashResponse {
        affected_count: count,
    })
}

/// Permanently purge ALL soft-deleted blocks in a single transaction.
///
/// Creates `PurgeBlock` ops for cascade roots, then bulk-deletes all
/// dependent rows and the blocks themselves. Irreversible.
///
/// # Cascade-root derivation (C9, #345 — fixed)
///
/// Same as `restore_all_deleted_inner`: cascade roots are derived from the
/// `delete_block` op-log entries (`op.created_at = blocks.deleted_at`) when
/// one exists, falling back to the structural heuristic only for op-less
/// tombstones. This closes the prior same-millisecond collision window where
/// two delete events sharing a timestamp emitted a single `PurgeBlock` op
/// instead of two, leaving a peer with one subtree intact after replay.
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn purge_all_deleted_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
) -> Result<BulkTrashResponse, AppError> {
    // CommandTx couples commit + post-commit dispatch.
    let mut tx = CommandTx::begin_immediate(pool, "purge_all_deleted").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    let roots = select_trash_cascade_roots_in_tx(&mut tx).await?;

    if roots.is_empty() {
        return Ok(BulkTrashResponse { affected_count: 0 });
    }

    let now = crate::db::now_ms();
    let mut purge_fanout: Vec<PurgeEngineFanout> = Vec::with_capacity(roots.len());
    for root in &roots {
        // #1257 PRE-CASCADE capture: cohort + space per root, read before
        // the flat delete below erases the rows — drives the
        // engine fan-out (mirroring `purge_blocks_by_ids_inner`).
        let (cohort, space_id, page_id) = capture_purge_engine_fanout(&mut tx, &root.id).await?;
        let payload = purge_op_payload(&root.id, &cohort, space_id.as_ref(), page_id.as_deref());
        let op_record =
            Arc::new(op_log::append_local_op_in_tx(&mut tx, device_id, payload, now).await?);
        tx.enqueue_lifecycle_background(Arc::clone(&op_record), root.block_type.clone());
        purge_fanout.push((op_record, cohort, space_id));
    }

    // Defer FK checks until commit
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut **tx)
        .await?;

    // Cleanup for every table referencing `blocks.id`: match any row whose
    // target block is soft-deleted. Since ALL deleted blocks (and their
    // descendants — the cascade already ran at the individual purge layer)
    // carry `deleted_at IS NOT NULL`, the member set is the flat
    // `deleted_at IS NOT NULL` selection rather than a recursive CTE; there
    // is no seed-id placeholder, so `bind` is `None`. #664: the
    // satellite-table chain (block_tags … blocks) lives in the shared
    // `crate::commands::block_cleanup::purge_subtree_tables` helper.
    let purge_counts = crate::commands::block_cleanup::purge_subtree_tables(
        &mut tx,
        "",
        "SELECT id FROM blocks WHERE deleted_at IS NOT NULL",
        None,
    )
    .await?;
    let count = purge_counts.blocks;
    // #1257: drop every purged subtree from the per-space Loro engine (see
    // `dispatch_purge_engine_fanout`).
    dispatch_purge_engine_fanout(materializer, &purge_fanout);
    // Commit + drain the queued PurgeBlock op records for background
    // dispatch. The attachment-byte GC is enqueued after dispatch (cache
    // rebuilds are independent of the filesystem side effect).
    tx.commit_and_dispatch(materializer).await?;

    // + #85 F2 / #3259: post-commit byte reclamation is delegated to the
    // refcount-aware `CleanupOrphanedAttachments` GC pass. "Empty trash"
    // typically strands the most bytes, so the enqueue matters most here —
    // but the paths those rows held may still be referenced by surviving
    // rows via the #1993 dedup, so only the GC may decide to unlink.
    enqueue_purged_attachment_gc(materializer, purge_counts.attachment_rows);
    // #6843: a `((ref))` to a purged block no longer shows its text.
    crate::materializer::reindex_purge_referrers_fts(pool, &purge_counts.fts_referrers).await;

    Ok(BulkTrashResponse {
        affected_count: count,
    })
}

/// [`restore_blocks_by_ids_inner`]'s validation phase, inside its IMMEDIATE
/// tx: refuse a live input id, then resolve the soft-deleted roots the input
/// names (missing ids drop out).
async fn load_restore_roots_in_tx(
    tx: &mut CommandTx,
    ids_json: &str,
) -> Result<Vec<TrashCascadeRoot>, AppError> {
    // #3838: REFUSE a LIVE input id, mirroring `restore_block_inner`'s
    // "block '<id>' is not deleted" guard byte-for-byte. The root query below
    // filters to soft-deleted rows, so a live id used to fall out of the batch
    // silently — the batch SKIPPED what the single path REFUSES, which is the
    // permanent batch-vs-fold divergence the equivalence oracle exists to
    // detect (and the exact argument that decided the #3819 purge fix, left
    // standing one function away). Nothing is destroyed by the old behaviour —
    // a skipped restore just leaves the block tombstoned — but the two paths
    // must agree on what a live id MEANS. Runs INSIDE the IMMEDIATE tx, so the
    // check cannot race a concurrent delete. Missing ids are NOT refused (see
    // the doc comment) — only rows that exist and are alive.
    //
    // Driving the join from `json_each` (not `blocks`) is what makes
    // "byte-for-byte" true rather than incidental. The fold refuses the FIRST
    // live id in INPUT order; the original `FROM blocks b WHERE b.id IN
    // (SELECT … json_each)` planned as `SEARCH b` + `LIST SUBQUERY`, so
    // `LIMIT 1` returned the lowest id by PK index and named a different id
    // than the fold whenever a batch held two or more live ids in non-ascending
    // order — a batch-vs-fold OUTPUT divergence inside the very guard added to
    // remove one. `ORDER BY je.key` (the array index) then pins the input order
    // explicitly rather than leaving it to the planner's choice of driving
    // table, which nothing else here would notice changing.
    let live_id: Option<String> = sqlx::query_scalar!(
        "SELECT b.id AS \"id!\" FROM json_each(?1) je \
         JOIN blocks b ON b.id = je.value \
         WHERE b.deleted_at IS NULL \
         ORDER BY je.key LIMIT 1",
        ids_json,
    )
    .fetch_optional(&mut ***tx)
    .await?;
    if let Some(live_id) = live_id {
        return Err(AppError::InvalidOperation(format!(
            "block '{live_id}' is not deleted"
        )));
    }

    // Resolve which input ids are actually soft-deleted "roots" — a
    // present, deleted block. Skips ids that are missing (live ids were
    // refused above). Each surviving root contributes one `RestoreBlock` op.
    // #2037 pt2: select `block_type` so each per-root dispatch can narrow
    // the rebuild fan-out for a CONTENT root.
    Ok(sqlx::query_as!(
        TrashCascadeRoot,
        "SELECT b.id, b.deleted_at, b.block_type FROM blocks b \
         WHERE b.id IN (SELECT value FROM json_each(?1)) \
           AND b.deleted_at IS NOT NULL",
        ids_json,
    )
    .fetch_all(&mut ***tx)
    .await?)
}

/// [`restore_blocks_by_ids_inner`]'s upward walk, inside its IMMEDIATE tx:
/// restore each root's tombstoned ancestor chain onto its fan-out entry and
/// re-derive the ids of what came back. Returns each root's inheritance root.
async fn restore_ancestor_chains_in_tx(
    tx: &mut CommandTx,
    roots: &[TrashCascadeRoot],
    restore_fanout: &mut [(Arc<op_log::OpRecord>, Vec<String>, Vec<String>)],
) -> Result<Vec<String>, AppError> {
    // #1884 / #3818: also restore UPWARD, exactly as
    // `restore_block_inner` does. The caller's cohort UPDATE only clears
    // `deleted_at` DOWNWARD, so a root whose PARENT was tombstoned in a
    // SEPARATE delete event (delete child, then delete parent — the parent's
    // cascade skips the already-deleted child, making the child its own trash
    // root) comes back LIVE under a still-tombstoned, invisible parent:
    // absent from the tree render AND from `list_trash`. Mirroring
    // `restore_all_deleted_inner` is what hid this — the "all" variant
    // restores everything, so an upward walk is vacuous THERE and load-bearing
    // here.
    //
    // Resolved per root rather than once for the batch, which is both correct
    // and cheap: the helper is a bounded (`depth < 100`) upward CTE that emits
    // NO ops and is idempotent, so two roots under the SAME tombstoned parent
    // do not double-restore or double-emit — the second walk finds the chain
    // already live and returns an empty result.
    //
    // #3834: the returned `chain` is KEPT (it used to be dropped on the floor
    // in favour of the `apply_op` → `dispatch_restore_ancestors` replay arm,
    // which runs for a locally authored op only if boot replays it — the
    // snapshot pass moves the cursor past LOCAL ops (#5418) — and by then the
    // chain is already live in SQL and the projection returns an EMPTY chain).
    // It is stashed on this root's `restore_fanout` entry and driven onto the
    // engine alongside the descendant cohort, which
    // `restore_blocks_by_ids_inner` hand-rolls for exactly this reason.
    //
    // `topmost` becomes the inheritance root, mirroring the single path: when
    // a chain came back with the root, the whole RECONNECTED subtree needs its
    // inherited tags recomputed, not just the root's own. With no chain it
    // resolves to the root itself (unchanged behaviour).
    let mut inheritance_roots: Vec<String> = Vec::with_capacity(roots.len());
    // The two collections are index-aligned by construction:
    // `append_restore_ops_in_tx` pushes exactly one entry per root, and every
    // early exit in it is a `?` return rather than a `continue`. That is an
    // UNENFORCED invariant, and `zip` fails SILENTLY by truncating — a future
    // `continue` would mis-pair root i's op record with root j's ancestor
    // chain. `fan_out_restore` resolves the target space from the OP RECORD, so
    // a mis-pair applies one root's ancestors against another root's engine:
    // they stay CRDT-tombstoned in their own space (silently reintroducing the
    // #3834 bug this fixes) while the last root's chain is dropped entirely.
    // Cross-space batches are reachable — `restore_blocks_by_ids` is an IPC
    // entry point with no space scoping. Fail loudly instead, aborting the tx.
    if roots.len() != restore_fanout.len() {
        // `Internal`, not `InvalidOperation`: nothing the caller passed can
        // cause this. It is a violated internal invariant, and classifying it
        // as a user-facing rejection would send the wrong kind over IPC.
        return Err(AppError::Internal(format!(
            "restore: fan-out/root misalignment ({} roots, {} fan-out entries)",
            roots.len(),
            restore_fanout.len()
        )));
    }
    for (root, fanout) in roots.iter().zip(restore_fanout.iter_mut()) {
        let restored_chain =
            agaric_store::block_descendants::restore_deleted_ancestor_chain(&mut *tx, &root.id)
                .await?;
        let inheritance_root = restored_chain
            .topmost
            .clone()
            .unwrap_or_else(|| root.id.clone());
        // As in `restore_block_inner`: no vault-wide `RebuildPageIds` follows
        // a restore (#6522), so this is what repairs ids that drifted in the
        // trash.
        agaric_store::block_descendants::rederive_page_and_space_ids(&mut *tx, &root.id).await?;
        if inheritance_root != root.id {
            agaric_store::block_descendants::rederive_page_and_space_ids(
                &mut *tx,
                &inheritance_root,
            )
            .await?;
        }
        inheritance_roots.push(inheritance_root);
        fanout.2 = restored_chain.chain;
    }
    Ok(inheritance_roots)
}

/// [`restore_blocks_by_ids_inner`]'s op-append phase, inside its IMMEDIATE
/// tx: one `RestoreBlock` op per root, each with the pre-UPDATE cohort
/// capture the engine fan-out needs. Each entry's ancestor-chain
/// slot starts empty; the caller's upward walk fills it.
async fn append_restore_ops_in_tx(
    tx: &mut CommandTx,
    device_id: &str,
    roots: &[TrashCascadeRoot],
    now: i64,
) -> Result<Vec<(Arc<op_log::OpRecord>, Vec<String>, Vec<String>)>, AppError> {
    // One RestoreBlock op per root for sync compatibility (mirrors
    // `restore_all_deleted_inner`).
    //
    // #1257 CASCADE engine routing. Capture each root's connected
    // delete cohort (the #1055 `deleted_at_ref`-scoped subtree) BEFORE the
    // UPDATE clears `deleted_at` — once the rows are alive again the
    // `deleted_at = deleted_at_ref` filter no longer identifies the cohort.
    // We drive the captured cohort onto the engine via the
    // `dispatch_restore_descendants` fan-out (run by the caller before it
    // commits), mirroring `apply_op_tx`. The restore fan-out
    // resolves the space inline (the cohort is alive by then, so
    // `resolve_block_space` succeeds — the asymmetry with delete noted in
    // `ApplyEffects`). Engine `apply_restore_block` is idempotent, so the
    // seed re-apply is harmless. The op-log shape (one op per root) and the
    // apply cursor are untouched.
    // #3834: the third element is the restored ANCESTOR chain, filled in by the
    // caller's upward-restore loop (which runs after the cohort UPDATE) and
    // fanned out alongside the cohort.
    let mut restore_fanout: Vec<(Arc<op_log::OpRecord>, Vec<String>, Vec<String>)> =
        Vec::with_capacity(roots.len());
    for root in roots {
        // The selecting query filters `WHERE deleted_at IS NOT NULL`, so this
        // is a structural invariant. Return a graceful AppError instead of
        // panicking if a schema/migration bug ever violates it (#542).
        let deleted_at_ref = root.deleted_at.ok_or_else(|| {
            AppError::InvalidOperation(format!(
                "restore: block {} selected as deleted but has NULL deleted_at",
                root.id
            ))
        })?;
        let inner_payload = RestoreBlockPayload {
            block_id: BlockId::from_trusted(&root.id),
            deleted_at_ref,
        };
        let op_record = op_log::append_local_op_in_tx(
            tx,
            device_id,
            OpPayload::RestoreBlock(inner_payload.clone()),
            now,
        )
        .await?;
        let op_record = Arc::new(op_record);
        // #2037 pt2: thread this root's type so a content-block restore
        // skips the page/tag-scoped rebuilds.
        tx.enqueue_lifecycle_background(Arc::clone(&op_record), root.block_type.clone());

        // PRE-UPDATE capture of the connected cohort (#1055 contiguous walk).
        let cohort = crate::materializer::collect_restore_cohort(tx, &inner_payload).await?;
        restore_fanout.push((op_record, cohort, Vec::new()));
    }
    Ok(restore_fanout)
}

/// [`restore_blocks_by_ids_inner`]'s post-commit repair: every root's link
/// repair, and one FTS re-index over the union.
async fn repair_restored_batch_links_and_fts(
    pool: &SqlitePool,
    restore_fanout: &[(Arc<op_log::OpRecord>, Vec<String>, Vec<String>)],
) {
    for (_, cohort, ancestors) in restore_fanout {
        crate::materializer::reindex_restored_cohort_links(pool, cohort, ancestors).await;
    }
    // #4733: the FTS rows of every restored cohort AND ancestor chain, in ONE
    // pass — same reason as `restore_all_deleted_inner`: `reindex_fts_for_ids`
    // loads the tag and page reference maps per call, so N roots would pay N
    // full scans.
    let restored_union: Vec<&str> = restore_fanout
        .iter()
        .flat_map(|(_, cohort, ancestors)| cohort.iter().chain(ancestors.iter()))
        .map(String::as_str)
        .collect();
    crate::materializer::reindex_restored_cohort_fts(pool, &restored_union).await;
}

/// Restore N soft-deleted blocks (and their cascaded
/// descendants) in a single IMMEDIATE transaction.
///
/// Mirrors [`restore_all_deleted_inner`]'s body but scopes the work to the
/// supplied id list via `WHERE id IN (SELECT value FROM json_each(?1))`.
/// The TrashView batch-restore action loops `restore_block_inner` once per
/// selected row today (50 IMMEDIATE txs for a 50-row selection); this
/// command collapses that to a single round trip and a single op_log
/// scope.
///
/// #3818: mirroring the *all* variant is not sufficient on its own. That
/// variant restores EVERY tombstone, so the #1884 upward ancestor-chain
/// restore is vacuous there; scoped to an id list it is not, and this
/// path runs [`block_descendants::restore_deleted_ancestor_chain`](agaric_store::block_descendants::restore_deleted_ancestor_chain)
/// per root exactly as [`restore_block_inner`] does.
///
/// Each input id is treated as a *root* of a soft-delete cascade —
/// the frontend's batch action is sourced from
/// `listTrash` which already returns roots only.
///
/// C3 (#345): the descendant walk is a cohort-scoped recursive CTE — it
/// only restores descendants that share their seed root's exact
/// `deleted_at` timestamp, matching the single-row path's
/// `AND deleted_at = deleted_at_ref` guard per-root (NOT "any tombstoned
/// descendant"). A child trashed in a different delete event keeps its
/// tombstone, and the emitted `RestoreBlock(deleted_at_ref)` op restores
/// the same cohort a peer's replay would — no sync divergence.
///
/// #3838: a LIVE (not soft-deleted) input id is REFUSED — the whole batch
/// aborts with [`AppError::InvalidOperation`] carrying the same
/// `block '<id>' is not deleted` message [`restore_block_inner`] raises for
/// the same id. It is NOT filtered out: filtering would leave the batch
/// silently *skipping* what the single path *refuses*, a permanent
/// batch-vs-fold output divergence (the mirror image of the asymmetry
/// #3819/#3832 closed for purge). MISSING ids stay silently dropped, exactly
/// as on the purge path: nothing is restored by naming an id that no longer
/// exists, and the chunked "restore all in this space" flow legitimately
/// races a concurrent purge.
///
/// Returns the number of blocks whose `deleted_at` was actually cleared
/// (roots + descendants), NOT the input list length.
///
/// # Errors
///
/// - [`AppError::Validation`] — empty input list, or > [`MAX_BATCH_BLOCK_IDS`](agaric_store::pagination::MAX_BATCH_BLOCK_IDS) entries
/// - [`AppError::InvalidOperation`] — an input id names a block that is not soft-deleted
/// - [`AppError::Validation`] — a restored page's title or tag's name is held by another live page or tag of its space (#5281, #6051)
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn restore_blocks_by_ids_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_ids: Vec<BlockId>,
) -> Result<BulkTrashResponse, AppError> {
    if block_ids.is_empty() {
        return Err(AppError::validation(
            "block_ids list cannot be empty".into(),
        ));
    }
    crate::commands::ensure_batch_within_cap("block_ids", block_ids.len())?;

    // #107: BlockId normalises to uppercase on construction; re-derive owned
    // String form for the JSON membership probe below.
    let block_ids: Vec<String> = block_ids.into_iter().map(BlockId::into_string).collect();
    let ids_json = serde_json::to_string(&block_ids)?;

    // CommandTx couples commit + post-commit dispatch.
    let mut tx = CommandTx::begin_immediate(pool, "restore_blocks_by_ids").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    let roots = load_restore_roots_in_tx(&mut tx, &ids_json).await?;

    if roots.is_empty() {
        return Ok(BulkTrashResponse { affected_count: 0 });
    }

    let now = crate::db::now_ms();

    let mut restore_fanout = append_restore_ops_in_tx(&mut tx, device_id, &roots, now).await?;

    // C3 (#345): restore each root's EXACT delete cohort, not "any
    // tombstoned descendant" — a child trashed at T1 that later sits under
    // a root cascade-deleted at T2 must NOT be restored with the T2 root
    // (the per-root op emitted above carries the root's own `deleted_at`,
    // so a peer replaying it restores only the T2 cohort; over-restoring
    // locally would diverge from sync).
    //
    // The cohort identity is enforced at CAPTURE time: each root's
    // `collect_restore_cohort` walk above only descends through children
    // sharing the root's `deleted_at_ref` (and is depth-UNBOUNDED
    // — batched capped CTEs re-anchored at the depth-100 boundary — so a
    // merged tree deeper than the cap restores its whole cohort). Stamping
    // exactly the captured union keeps the SQL rows and the
    // engine fan-out consuming ONE list, so the two can never diverge.
    // Overlapping roots dedupe via the `IN`; `deleted_at IS NOT NULL`
    // keeps the UPDATE idempotent.
    let union_cohort: Vec<&str> = {
        let mut seen = std::collections::HashSet::new();
        restore_fanout
            .iter()
            .flat_map(|(_, cohort, _)| cohort.iter())
            .filter(|id| seen.insert(id.as_str()))
            .map(String::as_str)
            .collect()
    };
    let union_cohort_json = serde_json::to_string(&union_cohort)?;
    // #2895 slice 2: the json_each cohort bulk-restore UPDATE now lives behind
    // the `blocks`-owning engine crate (byte-identical SQL).
    let count = agaric_engine::block_ops::write_cohort_deleted_at_json(
        &mut tx,
        &union_cohort_json,
        agaric_engine::block_ops::CohortDeletedAt::ClearAll,
    )
    .await?;

    let inheritance_roots =
        restore_ancestor_chains_in_tx(&mut tx, &roots, &mut restore_fanout).await?;

    // Recompute tag inheritance for each restored root subtree (from the
    // topmost restored ancestor where the #1884 walk above reconnected one).
    for inheritance_root in &inheritance_roots {
        agaric_store::tag_inheritance::recompute_subtree_inheritance(&mut tx, inheritance_root)
            .await?;
    }

    let restored: Vec<&String> = restore_fanout
        .iter()
        .flat_map(|(_, cohort, chain)| cohort.iter().chain(chain))
        .collect();
    reject_taken_names(&mut tx, &restored).await?;
    // #5371: as in `restore_block_inner`.
    agaric_store::cache::insert_missing_pages_cache_rows(&mut tx, &restored).await?;

    // #2042: pages_cache counts for the restored subtrees' pages are recomputed
    // by the background `RebuildPagesCacheCounts` task (enqueued per root via
    // `enqueue_lifecycle_background` above), not synchronously here — see
    // `delete_block_inner`.

    for (op_record, cohort, ancestors) in &restore_fanout {
        let state = materializer.loro_state();
        restore_root_onto_engine(&mut tx, state, op_record, cohort, ancestors).await;
    }

    // Commit + drain enqueued background dispatches.
    tx.commit_and_dispatch(materializer).await?;

    repair_restored_batch_links_and_fts(pool, &restore_fanout).await;

    Ok(BulkTrashResponse {
        affected_count: count,
    })
}

/// [`purge_blocks_by_ids_inner`]'s validation phase, inside its IMMEDIATE
/// tx: refuse a live input id, then resolve the soft-deleted roots the input
/// names (missing ids drop out). Returns `(id, block_type)` per root.
async fn load_purge_roots_in_tx(
    tx: &mut CommandTx,
    ids_json: &str,
) -> Result<Vec<(String, String)>, AppError> {
    // #3819: REFUSE a LIVE input id before anything is destroyed, mirroring
    // `purge_block_inner`'s "must be soft-deleted before purging" guard.
    // The root query below filters to soft-deleted rows, but the physical
    // cascade in the caller is seeded from the RAW `ids_json` — so a live id
    // was hard-deleted (whole subtree, every satellite table) while
    // contributing NO `PurgeBlock` op and no engine fan-out: unsynced local
    // data loss no peer ever hears about. Filtering the live id out of the
    // cascade instead would fix the loss but keep the batch path silently
    // ignoring part of its argument where the single path errors; refusing
    // is what makes the two agree. Runs INSIDE the IMMEDIATE tx, so the
    // check cannot race a concurrent restore. Missing ids are NOT refused
    // (see the doc comment) — only rows that exist and are alive.
    //
    // `ORDER BY je.key` for the same reason as the restore guard above: the
    // fold refuses the first live id in INPUT order, and an unordered `LIMIT 1`
    // names an index-order id instead. Shipped unordered in #3819; corrected
    // here so both guards spell the same contract.
    let live_id: Option<String> = sqlx::query_scalar!(
        "SELECT b.id AS \"id!\" FROM json_each(?1) je \
         JOIN blocks b ON b.id = je.value \
         WHERE b.deleted_at IS NULL \
         ORDER BY je.key LIMIT 1",
        ids_json,
    )
    .fetch_optional(&mut ***tx)
    .await?;
    if let Some(live_id) = live_id {
        return Err(AppError::InvalidOperation(format!(
            "block '{live_id}' must be soft-deleted before purging"
        )));
    }

    // Audit Validator I11 note: the "all" variant's root-selection step
    // (`SELECT roots WHERE deleted_at IS NOT NULL AND parent NOT cascade`)
    // is replaced here by the simpler "input list filtered to actually
    // soft-deleted rows" lookup — the input IS the root set. Missing ids
    // get silently skipped, matching the "all" variant's implicit
    // behaviour against a mixed table; live ids were refused above.
    // #2037 pt2: select `block_type` so each per-root dispatch can narrow
    // the rebuild fan-out for a CONTENT root.
    Ok(sqlx::query!(
        "SELECT b.id, b.block_type FROM blocks b \
         WHERE b.id IN (SELECT value FROM json_each(?1)) \
           AND b.deleted_at IS NOT NULL",
        ids_json,
    )
    .fetch_all(&mut ***tx)
    .await?
    .into_iter()
    .map(|row| (row.id, row.block_type))
    .collect())
}

/// [`purge_blocks_by_ids_inner`]'s op-append phase, inside its IMMEDIATE
/// tx: one `PurgeBlock` op per root, each with the pre-cascade cohort and
/// space capture the engine fan-out needs.
async fn append_purge_ops_in_tx(
    tx: &mut CommandTx,
    device_id: &str,
    roots: &[(String, String)],
    now: i64,
) -> Result<Vec<PurgeEngineFanout>, AppError> {
    // Emit one PurgeBlock op per root.
    //
    // #1257 CASCADE engine routing. Capture each root's full purge
    // subtree COHORT and its SPACE BEFORE the caller's SQL cascade physically
    // removes the rows: once the rows are gone we cannot reconstruct
    // the cohort or resolve its space. A purged block is SQL-ABSENT (not
    // soft-deleted), so it does not itself create the #1257
    // Engine-live-but-SQL-deleted phantom the gate refuses; but the
    // engine must still drop the purged subtree from its LoroDoc to stay in
    // lockstep. We drive the captured cohort onto the engine via an
    // `engine_apply(PurgeBlock)` fan-out (run by the caller before it
    // commits), mirroring the delete/restore fan-out and the
    // boot-replay path. The roots are soft-deleted, so the canonical
    // `resolve_block_space` (which filters `deleted_at IS NULL`) returns
    // None — we read the denormalized `blocks.space_id` column directly
    // (it survives a soft-delete) at this pre-cascade moment. Engine-absent
    // / no-space is a no-op; the SQL cascade stands. The op-log shape (one
    // op per root) and the apply cursor are untouched.
    let mut purge_fanout: Vec<PurgeEngineFanout> = Vec::with_capacity(roots.len());
    for (root_id, root_block_type) in roots {
        // PRE-CASCADE capture: the full subtree (purge ignores `deleted_at`,
        // invariant #9 exception — mirror the same shape the cascade walks)
        // and the seed's denormalized space (read directly; the canonical
        // resolver filters out this soft-deleted row). Shared helper used by
        // all three purge variants.
        let (cohort, purge_space_id, page_id) = capture_purge_engine_fanout(tx, root_id).await?;
        let payload = purge_op_payload(
            root_id,
            &cohort,
            purge_space_id.as_ref(),
            page_id.as_deref(),
        );
        let op_record = Arc::new(op_log::append_local_op_in_tx(tx, device_id, payload, now).await?);
        // #2037 pt2: thread this root's type so a content-block purge skips
        // the page/tag-scoped rebuilds.
        tx.enqueue_lifecycle_background(Arc::clone(&op_record), root_block_type.clone());
        purge_fanout.push((op_record, cohort, purge_space_id));
    }
    Ok(purge_fanout)
}

/// Permanently purge N soft-deleted blocks (and their
/// cascaded descendants) in a single IMMEDIATE transaction.
///
/// Mirrors [`purge_all_deleted_inner`]'s ~13-table cleanup chain but
/// scopes each `DELETE` to descendants of the input id list via a
/// multi-root recursive CTE. The TrashView batch-purge action loops
/// `purge_block_inner` once per selected row today (50 IMMEDIATE txs,
/// each running the full cleanup chain); this command collapses that to
/// a single round trip and runs each cleanup-chain query exactly once.
///
/// Each input id must already be soft-deleted (the TrashView only
/// surfaces deleted rows). A LIVE id is REFUSED — the whole batch
/// aborts with [`AppError::InvalidOperation`], exactly as
/// [`purge_block_inner`] refuses the same id (#3819). It is not
/// filtered out: the physical cascade below is seeded from the raw
/// input list, so a live id that merely fell out of the *op* root set
/// used to be erased — subtree, satellite rows and all — with no
/// `PurgeBlock` op, no engine fan-out and nothing for a peer to
/// replay. MISSING ids stay silently dropped: nothing is destroyed by
/// naming an id that no longer exists, and the chunked
/// "empty trash in this space" flow legitimately races a concurrent
/// purge. The descendant walk uses the purge variant of the recursive
/// CTE — every trace of the subtree is erased.
///
/// Returns the number of `blocks` rows physically removed.
///
/// # Errors
///
/// - [`AppError::Validation`] — empty input list, or > [`MAX_BATCH_BLOCK_IDS`](agaric_store::pagination::MAX_BATCH_BLOCK_IDS) entries
/// - [`AppError::InvalidOperation`] — an input id names a block that is not soft-deleted
#[instrument(skip(pool, device_id, materializer), err(level = "info"))]
pub async fn purge_blocks_by_ids_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_ids: Vec<BlockId>,
) -> Result<BulkTrashResponse, AppError> {
    if block_ids.is_empty() {
        return Err(AppError::validation(
            "block_ids list cannot be empty".into(),
        ));
    }
    crate::commands::ensure_batch_within_cap("block_ids", block_ids.len())?;

    // #107: BlockId normalises to uppercase on construction; re-derive owned
    // String form for the JSON membership probe below.
    let block_ids: Vec<String> = block_ids.into_iter().map(BlockId::into_string).collect();
    let ids_json = serde_json::to_string(&block_ids)?;

    // CommandTx couples commit + post-commit dispatch.
    let mut tx = CommandTx::begin_immediate(pool, "purge_blocks_by_ids").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    let roots = load_purge_roots_in_tx(&mut tx, &ids_json).await?;

    if roots.is_empty() {
        return Ok(BulkTrashResponse { affected_count: 0 });
    }

    // Multi-root descendant CTE — variant of `descendants_cte_purge!()`
    // seeded from `json_each(?1)`. Like the single-root purge CTE this
    // does NOT filter `deleted_at` (PURGE is the documented exception to
    // invariant #9). `depth < 100` still bounds runaway recursion. Kept
    // inline as a `&str` so each `sqlx::query(...)` call can `concat!`
    // against per-table tail clauses without macro expansion gymnastics.
    // depth<100: DESCENDANT_DEPTH_CAP, see block_descendants
    let cte = "WITH RECURSIVE descendants(id, depth) AS ( \
             SELECT id, 0 FROM blocks \
             WHERE id IN (SELECT value FROM json_each(?1)) \
             UNION ALL \
             SELECT b.id, d.depth + 1 FROM blocks b \
             INNER JOIN descendants d ON b.parent_id = d.id \
             WHERE d.depth < 100 \
         ) ";

    // + R5 (#347) — refuse to purge if ANY root's subtree
    // saturates the depth-100 cap; mirroring the single-row guard. The
    // prior implementation ran `cascade_depth_saturated` once per root (up
    // to `MAX_BATCH_BLOCK_IDS` separate recursive walks). Collapse it
    // into a single `SELECT MAX(depth)` over the SAME multi-root CTE the
    // deletes below already use: one walk covers every root's subtree, and
    // `MAX(depth) >= 99` flags saturation exactly as
    // `cascade_depth_saturated` does (the recursive arm's `d.depth < 100`
    // lets the walk step from 99 to 100, so >= 99 is the conservative
    // boundary). When saturated we can't cheaply name the offending root
    // without re-walking, so the message points at the batch.
    //
    // #4018 — why this probe did NOT follow the unbounded-walk rewrite that deleted the
    // equivalent probes on the delete and restore paths (see the notes in
    // `delete_blocks_by_ids_inner` and `restore_block_inner`). That rewrite replaced a
    // saturation probe with `collect_subtree_ids_unbounded` because those
    // cascades are BEST-EFFORT: a capped walk truncated them silently, leaving
    // live orphans under tombstoned ancestors, so reaching further was
    // strictly better than warning. Purge is the documented opposite —
    // `agaric_store::block_descendants::cascade_depth_saturated` splits its
    // callers exactly this way ("`tracing::warn!` (default — best-effort
    // cascades)" vs "`Err(AppError::validation(...))` (purge — hard delete
    // should be all-or-nothing; a saturating cascade leaves orphans behind)").
    // A hard delete that truncates cannot be healed on the next move like a
    // stale `position` can: the rows below the cap are physically stranded
    // under a parent that no longer exists. Refusing loudly is therefore the
    // correct behaviour here, not an un-migrated leftover, and the unbounded walk is a
    // convention for best-effort cascades rather than for every recursive walk.
    // `capture_purge_engine_fanout` walks the same capped shape, so the SQL
    // cascade and the engine fan-out stay in agreement behind this one refusal.
    //
    // Revisit when multi-device sync ships: a merged tree may then legally
    // exceed depth 100 (that rewrite's premise), and on such a vault this refusal
    // turns "empty the trash" into a permanently un-clearable action. The fix
    // at that point is to seed `block_cleanup::purge_subtree_tables` from an
    // unbounded cohort rather than from `cte`, not to weaken the refusal — in
    // BOTH CTE-seeded variants (here and `purge_block_inner`, which carries
    // the same `>= 99` refusal). `purge_all_deleted_inner` is unaffected: its
    // roots come from its own op-log-derived query (structural fallback and
    // all, see the comment above it), but the satellite-table cascade it
    // hands to `purge_subtree_tables` is seeded from a flat "every
    // soft-deleted block" selection rather than a recursive CTE — so that
    // cascade has no depth cap to saturate and carries no probe.
    let max_depth: Option<i64> = sqlx::query_scalar::<_, Option<i64>>(sqlx::AssertSqlSafe(
        format!("{cte}SELECT MAX(depth) FROM descendants"),
    ))
    .bind(&ids_json)
    .fetch_one(&mut **tx)
    .await?;
    if max_depth.unwrap_or(0) >= 99 {
        return Err(AppError::validation(
            "a selected block's subtree is too deep to purge (>=99 levels); \
             the recursive cascade would hit the depth-100 cap and leave \
             descendants below depth 100 dangling. Purge in chunks instead."
                .into(),
        ));
    }

    let now = crate::db::now_ms();
    let purge_fanout = append_purge_ops_in_tx(&mut tx, device_id, &roots, now).await?;

    // Defer FK checks until commit — the entire subtree(s) will be gone
    // by then so no constraints will be violated.
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut **tx)
        .await?;

    // #664: the satellite-table chain (block_tags … blocks) lives in the
    // shared `crate::commands::block_cleanup::purge_subtree_tables` helper —
    // the single source of truth across all three purge variants. Here the
    // member set is the multi-root `json_each`-seeded `descendants` CTE
    // (the `cte` prefix built above), bound to the `?1` JSON id array.
    let purge_counts = crate::commands::block_cleanup::purge_subtree_tables(
        &mut tx,
        cte,
        "SELECT id FROM descendants",
        Some(&ids_json),
    )
    .await?;
    let count = purge_counts.blocks;

    // #2042: pages_cache counts for surviving pages that had inbound links from
    // the purged subtrees are recomputed by the background
    // `RebuildPagesCacheCounts` task (enqueued per root via
    // `enqueue_lifecycle_background` above), not synchronously here — see
    // `delete_block_inner`.

    // #1257: drop each purged subtree from the per-space Loro engine using
    // the PRE-CASCADE-captured cohort + space (see
    // `dispatch_purge_engine_fanout` — shared by all three purge variants).
    dispatch_purge_engine_fanout(materializer, &purge_fanout);

    // Commit + drain enqueued background dispatches.
    tx.commit_and_dispatch(materializer).await?;

    // + #85 F2 / #3259: post-commit byte reclamation via the refcount-aware
    // GC pass (mirrors `purge_all_deleted_inner`).
    enqueue_purged_attachment_gc(materializer, purge_counts.attachment_rows);
    // #6843: a `((ref))` to a purged block no longer shows its text.
    crate::materializer::reindex_purge_referrers_fts(pool, &purge_counts.fts_referrers).await;

    Ok(BulkTrashResponse {
        affected_count: count,
    })
}

/// Delete (or clear) a property on a block inside an existing transaction.
///
/// Sibling of [`set_property_in_tx`] for the recurrence/timestamp paths in
/// [`set_todo_state_inner`] that need to clear `created_at` /
/// `completed_at` as part of a multi-op atomic state transition. Unlike
/// [`delete_property_core`](super::super::delete_property_core) (which opens
/// its own `BEGIN IMMEDIATE` and dispatches background work on commit), this
/// helper runs entirely inside the caller's transaction. The caller is
/// responsible for `tx.enqueue_background(op)` + `tx.commit_and_dispatch(...)`.
///
/// Reserved keys (`todo_state` / `priority` / `due_date` / `scheduled_date`)
/// clear the matching column on `blocks`; non-reserved keys delete the row
/// from `block_properties`.
///
/// Returns the [`op_log::OpRecord`] for the appended `DeleteProperty` op so
/// the caller can queue background dispatch.
pub(crate) async fn delete_property_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    block_id: &str,
    key: &str,
) -> Result<op_log::OpRecord, AppError> {
    // 1. Validate block exists (TOCTOU-safe — read inside the same tx as
    //    the write below).
    let exists = sqlx::query!(
        r#"SELECT 1 as "v: i32" FROM blocks WHERE id = ? AND deleted_at IS NULL"#,
        block_id,
    )
    .fetch_optional(&mut **tx)
    .await?;
    if exists.is_none() {
        return Err(AppError::NotFound(format!(
            "block '{block_id}' (not found or deleted)"
        )));
    }

    // 2. Append DeleteProperty op.
    let del_payload = DeletePropertyPayload {
        block_id: BlockId::from_trusted(block_id),
        key: key.to_owned(),
        prior: agaric_engine::block_ops::held_property_value(tx, block_id, key).await?,
    };
    let op_record = op_log::append_local_op_in_tx(
        &mut *tx,
        device_id,
        OpPayload::DeleteProperty(del_payload),
        crate::db::now_ms(),
    )
    .await?;

    // 3. #1257 route the clear/delete through the SAME engine-apply +
    // projection the boot-replay / sync `ApplyOp` path uses, IN this CommandTx,
    // INSTEAD of the inline reserved-column / `space` fan-out / `block_properties`
    // DELETE branches. `apply_delete_property_via_loro` resolves the block's
    // space, removes the key from the per-space Loro engine (sync guard, dropped
    // before any `.await`), then `project_delete_property_to_sql` runs the
    // IDENTICAL per-key SQL (reserved → column NULL; `space` → the
    // `space_id` page-group clear; non-reserved → `DELETE FROM block_properties`).
    // We do NOT call `apply_op_tx` / `advance_apply_cursor`: the snapshot pass,
    // not the command, moves the apply cursor past LOCAL ops (#5418; see
    // `apply_op_projected`). If the block's space cannot be resolved the helper
    // internally FALLS BACK to `apply_delete_property_sql_only`, which runs the
    // SAME projection — so the clear is never skipped and we never crash.
    // #2325/#2250: route through the collapsed single-entry-point projection
    // (`advance_cursor = false`, #1257). It re-derives the
    // `DeletePropertyPayload` from `op_record.payload` and runs the SAME
    // `apply_delete_property_via_loro` (DeleteProperty is `PreOpState::None`, so
    // `apply_op_tx`'s count maintenance is a no-op and the effects are empty).
    crate::materializer::apply_op_projected(&mut *tx, &op_record, state, false).await?;

    Ok(op_record)
}

/// Tauri command: create a new block. Delegates to
/// [`create_block_inner_with_space`] which enforces the
/// "every page and tag has a space" invariant at the IPC boundary.
///
/// #2468: the response carries the produced op ref(s) (`WithOps` — a
/// flattened, strict superset of the previous `BlockRow` shape) so the
/// frontend undo stack can address the action by exact ref (`undo_op`).
#[tauri::command]
#[specta::specta]
pub async fn create_block(
    ctx: State<'_, WriteCtx>,
    block_type: String,
    content: String,
    parent_id: Option<BlockId>,
    // #400: 0-based sibling slot among `parent_id`'s children; `None` appends.
    index: Option<i64>,
    scope: SpaceScope,
    // #2849 PR2: optional client-generated ULID for optimistic create. `None`
    // (all legacy callers) keeps the server-generated id — backwards-compatible.
    block_id: Option<BlockId>,
) -> Result<WithOps<BlockRow>, AppError> {
    capture_op_refs(create_block_inner_with_space(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        block_type,
        content,
        parent_id,
        index,
        &scope,
        block_id,
    ))
    .await
    .map_err(sanitize_internal_error)
}

/// Tauri command: edit a block's content. Delegates to
/// [`edit_block_inner_with_base`]; `base_text` is the text an editor started
/// from, and the returned row carries the text written, which differs from
/// `to_text` when the edit was rebased.
/// #2468: the response carries the produced op ref(s) — see [`create_block`].
#[tauri::command]
#[specta::specta]
pub async fn edit_block(
    ctx: State<'_, WriteCtx>,
    block_id: BlockId,
    to_text: String,
    base_text: Option<String>,
) -> Result<WithOps<BlockRow>, AppError> {
    capture_op_refs(edit_block_inner_with_base(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        block_id,
        to_text,
        base_text,
    ))
    .await
    .map_err(sanitize_internal_error)
}

/// Tauri command: soft-delete a block and descendants. Delegates to [`delete_block_inner`].
/// #2468: the response carries the produced op ref(s) — see [`create_block`].
/// #4523: it also carries `affected_page_ids`, the page ids inside the cascade
/// — the frontend cannot see the cascade, so it cannot evict the nested pages
/// the cascade swept out of the `[[` picker's cache without being told.
#[tauri::command]
#[specta::specta]
pub async fn delete_block(
    ctx: State<'_, WriteCtx>,
    block_id: BlockId,
) -> Result<WithOps<DeleteResponse>, AppError> {
    capture_op_refs(delete_block_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        block_id,
    ))
    .await
    .map_err(sanitize_internal_error)
}

/// Tauri command: restore a soft-deleted block. Delegates to [`restore_block_inner`].
/// The response carries the produced op ref, so the restore is an undo step of
/// its own, as for [`create_block`].
#[tauri::command]
#[specta::specta]
pub async fn restore_block(
    ctx: State<'_, WriteCtx>,
    block_id: BlockId,
    deleted_at_ref: i64,
) -> Result<WithOps<RestoreResponse>, AppError> {
    capture_op_refs(restore_block_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        block_id,
        deleted_at_ref,
    ))
    .await
    .map_err(sanitize_internal_error)
}

/// Tauri command: permanently purge a soft-deleted block. Delegates to [`purge_block_inner`].
#[tauri::command]
#[specta::specta]
pub async fn purge_block(
    ctx: State<'_, WriteCtx>,
    block_id: BlockId,
) -> Result<PurgeResponse, AppError> {
    purge_block_inner(ctx.pool(), ctx.device_id(), ctx.materializer(), block_id)
        .await
        .map_err(sanitize_internal_error)
}

/// Restore a list of soft-deleted blocks in one IPC.
/// Delegates to [`restore_blocks_by_ids_inner`].
#[tauri::command]
#[specta::specta]
pub async fn restore_blocks_by_ids(
    ctx: State<'_, WriteCtx>,
    block_ids: Vec<BlockId>,
) -> Result<BulkTrashResponse, AppError> {
    restore_blocks_by_ids_inner(ctx.pool(), ctx.device_id(), ctx.materializer(), block_ids)
        .await
        .map_err(sanitize_internal_error)
}

/// Permanently purge a list of soft-deleted blocks in one IPC.
/// Delegates to [`purge_blocks_by_ids_inner`].
#[tauri::command]
#[specta::specta]
pub async fn purge_blocks_by_ids(
    ctx: State<'_, WriteCtx>,
    block_ids: Vec<BlockId>,
) -> Result<BulkTrashResponse, AppError> {
    purge_blocks_by_ids_inner(ctx.pool(), ctx.device_id(), ctx.materializer(), block_ids)
        .await
        .map_err(sanitize_internal_error)
}

// ===========================================================================
// Create_blocks_batch
// ===========================================================================

/// One row of [`create_blocks_batch_inner`]'s input list.
///
/// One block of a `/template` insert (`template-utils.ts`). The
/// `properties` map carries arbitrary `key -> value_text` pairs that land
/// as `SetProperty` ops inside the same transaction (mirrors
/// `import_markdown_inner`'s precedent — see its `set_property_in_tx`
/// loop in `src-tauri/src/commands/pages/markdown.rs`). Reserved
/// keys (`todo_state` / `priority` / `due_date` / `scheduled_date`) route
/// through the same `set_property_in_tx` helper so they hit the right
/// columns on `blocks` instead of `block_properties`.
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateBlockSpec {
    /// `"content"`, `"tag"`, or `"page"`. Validated per-spec by
    /// [`create_block_in_tx`] — an unknown value rolls back the whole
    /// batch with [`AppError::Validation`].
    pub block_type: String,
    /// Block content (markdown / plain text). Validated against
    /// `MAX_CONTENT_LENGTH` per spec.
    pub content: String,
    /// Optional parent block id. When `Some`, the parent must resolve
    /// to a live (non-deleted, non-conflict) block. When `None` (and no
    /// `parent_index`), the new block is top-level.
    pub parent_id: Option<BlockId>,
    /// The index of an EARLIER spec in the same batch whose block is this
    /// one's parent: a caller cannot know a server-minted id before the
    /// batch runs. Exclusive with `parent_id`.
    #[serde(default)]
    pub parent_index: Option<u32>,
    /// A client-generated id for the block, refused as [`create_block`]'s is
    /// when malformed or already held: page mode creates blocks under the ids
    /// its document gave them. `None` mints a server id.
    #[serde(default)]
    pub block_id: Option<BlockId>,
    /// Optional 1-based sibling position (stable wire field). `None` appends
    /// after the last sibling. #400: converted to the engine's 0-based sibling
    /// `index` at the call site (position 1 → index 0).
    pub position: Option<i64>,
    /// Optional `key -> value_text` map. Each entry expands to a
    /// `SetProperty` op inside the same transaction. Empty map → no
    /// property ops appended. Mirror of the (key, value) loop in
    /// `import_markdown_inner` for parsed markdown property lines.
    #[serde(default)]
    pub properties: std::collections::HashMap<String, String>,
    /// Properties held as a number, date, ref, boolean or list, each written as
    /// `set_property` writes it, inside the same transaction.
    #[serde(default)]
    pub typed_properties: std::collections::HashMap<String, SetPropertyArgs>,
}

/// Atomically create N blocks (with optional
/// per-block properties) in a single `BEGIN IMMEDIATE` transaction.
///
/// `template-utils.ts::insertTemplateBlocks` sends a whole template through
/// it: one IPC, one writer-lock window, one op_log scope.
///
/// Per-spec semantics: each entry in `specs` runs through
/// [`CommandTx::create_block`] (the same helper [`import_markdown_inner`] uses
/// in `src-tauri/src/commands/pages/markdown.rs`), accumulating
/// `(BlockRow, OpRecord)` pairs. After
/// the `CreateBlock` op is appended, every `(key, value)` pair in
/// `properties` and `typed_properties` runs through [`set_property_in_tx`] — same precedent as
/// the markdown-import loop in `src-tauri/src/commands/pages/markdown.rs`.
/// All ops enqueue for
/// background dispatch; one `commit_and_dispatch` at the end drains them
/// in FIFO order.
///
/// **Atomicity contract — all-or-nothing:** any error inside the loop
/// (e.g. invalid `block_type`, missing parent, oversize content,
/// property validation rejection) propagates via `?` and rolls the
/// entire transaction back. No partial commits, no half-written
/// templates.
///
/// **Order:** the returned `Vec<BlockRow>` is in input order (1:1 with
/// `specs`). Callers (template insertion) rely on this to map their
/// template-line index → returned block id.
///
/// **Validation:**
/// - Empty `specs` list → [`AppError::Validation`].
/// - `specs.len()` > [`MAX_BATCH_BLOCK_IDS`](agaric_store::pagination::MAX_BATCH_BLOCK_IDS) → [`AppError::Validation`].
///
/// **Nesting:** a spec's `parent_index` names an EARLIER spec whose block
/// is its parent, so a whole tree lands in one batch (`/template`, #6530).
#[instrument(skip(pool, device_id, materializer, specs), err(level = "info"))]
pub async fn create_blocks_batch_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    specs: Vec<CreateBlockSpec>,
) -> Result<Vec<BlockRow>, AppError> {
    if specs.is_empty() {
        return Err(AppError::validation("specs list cannot be empty".into()));
    }
    crate::commands::ensure_batch_within_cap("specs", specs.len())?;

    // PRE-VALIDATE every spec's shape (block_type membership, content length,
    // parent_index) BEFORE the loop's first write. Checks that need tx state
    // (parent liveness, depth, cross-space refs, property validation) run
    // in-loop, and the armed engine rollback rewinds what the loop applied.
    validate_spec_shapes(&specs)?;

    let mut tx = CommandTx::begin_immediate(pool, "create_blocks_batch").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    let mut created: Vec<BlockRow> = Vec::with_capacity(specs.len());
    for spec in specs {
        let parent_id = match spec.parent_index {
            Some(index) => usize::try_from(index)
                .ok()
                .and_then(|i| created.get(i))
                .map(|parent| parent.id.clone().into_string()),
            None => spec.parent_id.clone().map(BlockId::into_string),
        };
        // Any failure here rolls back the whole tx via `?`. Boxed: the spec's
        // create-and-properties future would otherwise inflate every caller's.
        let block = Box::pin(create_spec_in_tx(
            &mut tx,
            materializer,
            device_id,
            spec,
            parent_id,
        ));
        created.push(block.await?);
    }

    tx.commit_and_dispatch(materializer).await?;

    Ok(created)
}

/// Refuse a batch whose shape is wrong before its first write: an unknown
/// `block_type`, oversize content, or a `parent_index` that does not name an
/// earlier spec or sits beside a `parent_id`.
fn validate_spec_shapes(specs: &[CreateBlockSpec]) -> Result<(), AppError> {
    for (i, spec) in specs.iter().enumerate() {
        agaric_engine::block_ops::validate_create_block_shape(&spec.block_type, &spec.content)?;
        let Some(parent) = spec.parent_index else {
            continue;
        };
        if spec.parent_id.is_some() {
            return Err(AppError::validation(format!(
                "spec {i}: parentId and parentIndex cannot both be set"
            )));
        }
        if usize::try_from(parent).map_or(true, |p| p >= i) {
            return Err(AppError::validation(format!(
                "spec {i}: parentIndex {parent} must name an earlier spec"
            )));
        }
    }
    Ok(())
}

/// One spec of [`create_blocks_batch_inner`]: the block under `parent_id`,
/// then each of its properties, every op riding `tx`.
async fn create_spec_in_tx(
    tx: &mut CommandTx,
    materializer: &Materializer,
    device_id: &str,
    spec: CreateBlockSpec,
    parent_id: Option<String>,
) -> Result<BlockRow, AppError> {
    // #400: the spec keeps its stable 1-based `position` wire field;
    // `create_block` takes a 0-based `index` (position 1 → index 0).
    // `None` appends.
    let index = spec.position.map(|p| (p - 1).max(0));
    let (block, block_op) = tx
        .create_block(
            materializer.loro_state(),
            device_id,
            spec.block_type,
            spec.content,
            parent_id,
            index,
            spec.block_id,
        )
        .await?;
    tx.enqueue_background(block_op);

    // A flat value is typed by its key: the reserved date keys need the
    // `value_date` shape, not `value_text`, to validate (#623).
    let text = spec.properties.into_iter().map(|(key, value)| {
        let (value_text, value_num, value_date, value_ref, value_bool) =
            agaric_engine::block_ops::typed_property_args_for_string_value(&key, value);
        let value = PropertyValueFields {
            value_text,
            value_num,
            value_date,
            value_ref: value_ref.map(BlockId::from),
            value_bool,
            value_list: None,
        };
        (key, value)
    });
    // A template's list block keeps its list (#6741).
    let typed = spec.typed_properties.into_iter().map(|(key, v)| {
        let value = PropertyValueFields {
            value_text: v.value_text,
            value_num: v.value_num,
            value_date: v.value_date,
            value_ref: v.value_ref.map(BlockId::from),
            value_bool: v.value_bool,
            value_list: v.value_list,
        };
        (key, value)
    });
    for (key, value) in text.chain(typed) {
        let block_id = block.id.clone().into_string();
        // A clear write needs no declaration, as `set_property_in_tx` skips it.
        let declaration = if value == PropertyValueFields::default() {
            None
        } else {
            agaric_engine::block_ops::block_property_declaration(tx, &block_id, &key).await?
        };
        let (_block, prop_op) = Box::pin(set_property_value_in_tx(
            tx,
            materializer.loro_state(),
            device_id,
            block_id,
            &key,
            value,
            declaration,
        ))
        .await?;
        tx.enqueue_background(prop_op);
    }
    Ok(block)
}

/// Tauri command: atomically create a batch of blocks. Delegates to
/// [`create_blocks_batch_inner`].
///
/// `src/lib/template-utils.ts::insertTemplateBlocks` inserts a whole
/// template through it, in one round-trip and one writer-lock window.
///
/// #5140: the response carries the produced op refs (`WithOps`, one per
/// appended op in append order) so the frontend undo stack can address the
/// batch by exact ref, as for [`create_block`].
#[tauri::command]
#[specta::specta]
pub async fn create_blocks_batch(
    ctx: State<'_, WriteCtx>,
    specs: Vec<CreateBlockSpec>,
) -> Result<WithOps<CreatedBlocks>, AppError> {
    capture_op_refs(async {
        create_blocks_batch_inner(ctx.pool(), ctx.device_id(), ctx.materializer(), specs)
            .await
            .map(|blocks| CreatedBlocks { blocks })
    })
    .await
    .map_err(sanitize_internal_error)
}

// #3259: `anonymize_attachment_path` lived here to render a purged
// attachment's path into the unlink warn-logs without leaking the user's
// filename. The purge paths no longer unlink anything (byte reclamation
// belongs to the refcount-aware `cleanup_orphaned_attachments` GC pass — see
// `enqueue_purged_attachment_gc`), so there is no longer a call site and the
// helper is gone with the code it served.

/// Post-commit byte reclamation for a purge, delegated to the refcount-aware
/// `CleanupOrphanedAttachments` GC pass.
///
/// # Why not unlink the purged rows' files directly (#3259)
///
/// All three purge paths used to capture
/// `SELECT fs_path FROM attachments WHERE block_id IN (<member>)` before the
/// DELETE and `remove_file` each captured path post-commit, checking only the
/// path's SHAPE. Since #1993, N `attachments` rows legitimately share ONE
/// canonical file — attachment ingest points a new row at an existing
/// `attachment_blobs.on_disk_path` when the content hash matches, and
/// `backfill_attachment_blobs` repoints every duplicate-hash row in the vault
/// onto one canonical path at boot (markdown import makes this the norm: one
/// banner embedded on 20 notes is 20 rows over 1 file). That unfiltered
/// capture therefore deleted bytes surviving rows on non-purged blocks still
/// referenced: broken images, `read_attachment_inner` failures, and sync
/// `MissingAttachment` reports for a file the user never deleted.
///
/// Filtering the capture with an anti-join inside the tx would not fix it
/// either: the unlink necessarily runs AFTER the commit, and between the
/// commit and the `remove_file` a concurrent `add_attachment_with_bytes_inner` can dedup
/// a fresh row onto that very path (the `attachment_blobs` row still maps the
/// hash to it). That is precisely the race `delete_attachment_inner` and the
/// dedup branch of `add_attachment_with_bytes_inner` already refuse to take: both defer
/// byte reclamation to the GC, whose referenced-path membership test and
/// unlink are colocated (and whose per-file re-check runs on the write pool).
/// Purge now follows the same rule, so the invariant stated in migration
/// `0094_attachment_blobs.sql` — "a shared blob survives until the last
/// referencing row is gone" — holds on every path.
///
/// The GC pass also prunes `attachment_blobs` rows whose `on_disk_path` is no
/// longer referenced by any `attachments` row, which is what keeps the blob
/// store consistent after a purge (the purge chain itself never touches
/// `attachment_blobs`).
///
/// `attachment_rows` is the count of `attachments` rows the purge deleted; a
/// zero skips the enqueue entirely so the overwhelmingly common
/// attachment-free purge costs no queue churn. Best-effort, as reclamation is
/// a storage concern and not a correctness invariant: a closed background
/// channel is warn-logged and a full one sheds the task onto `bg_dropped`
/// (`CleanupOrphanedAttachments` is deliberately not retry-queue persisted),
/// with the daily `cleanup_orphaned_attachments_tick` maintenance job in
/// `lib.rs` (first tick about a minute after boot) as the backstop in both
/// cases.
fn enqueue_purged_attachment_gc(materializer: &Materializer, attachment_rows: u64) {
    if attachment_rows == 0 {
        return;
    }
    if let Err(e) = materializer
        .try_enqueue_background(crate::materializer::MaterializeTask::CleanupOrphanedAttachments)
    {
        tracing::warn!(
            error = %e,
            attachment_rows,
            "failed to enqueue CleanupOrphanedAttachments after purge; \
             the periodic GC sweep is the backstop"
        );
    }
}

#[cfg(test)]
mod saturation_probe_tests {
    //! #2268: the depth-saturation probe on the single-block delete/restore and
    //! batch-delete paths is now gated behind a cheap `rows_affected` threshold
    //! so the common (shallow) case does ZERO extra `MAX(depth)` walks. These
    //! tests assert the gate still SURFACES the `>=99`-level warn on a genuinely
    //! pathological chain, and stays SILENT (probe skipped) on a shallow tree.
    //!
    //! Update: the SINGLE-block delete path now routes through
    //! `project_delete_block_to_sql`, whose cascade walks the subtree in
    //! depth-capped BATCHES (`collect_subtree_ids_unbounded`) instead of one
    //! capped CTE — a merged sync tree can legally exceed the local depth
    //! bound, and truncating its cascade stranded live orphans under
    //! tombstoned ancestors. That path therefore COMPLETES past the cap and
    //! emits the walker's cap-crossing breadcrumb rather than the old
    //! truncation warn (`delete_block_inner_cascades_past_depth_cap_r27`).
    //! The local restore / batch-delete paths keep the capped CTE + the
    //! original saturation warn (their tests below are unchanged).
    use super::*;
    use crate::db::init_pool;
    use tempfile::TempDir;

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
        (pool, dir)
    }

    /// Insert a linear parent→child chain of `n` content blocks directly into
    /// `blocks` (bypassing the command layer, like the integration-test
    /// `insert_block` helper). Returns the root id. Node `i` sits at cascade
    /// depth `i`, so `n = 101` yields a subtree whose `MAX(depth) = 100 >= 99`.
    async fn insert_chain(pool: &SqlitePool, prefix: &str, n: usize) -> String {
        let root = format!("{prefix}000");
        for i in 0..n {
            let id = format!("{prefix}{i:03}");
            let parent = if i == 0 {
                None
            } else {
                Some(format!("{prefix}{:03}", i - 1))
            };
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, 'content', ?, ?, ?, ?)",
            )
            .bind(&id)
            .bind(format!("node {i}"))
            .bind(parent.as_deref())
            .bind(i64::try_from(i).unwrap() + 1)
            .bind(&root)
            .execute(pool)
            .await
            .unwrap();
        }
        root
    }

    /// Thread-safe buffered writer for in-process log capture (mirrors the
    /// helper in `materializer/tests/agenda_fts_misc.rs`; per tests/AGENTS.md
    /// "Test helper duplication is intentional"). Paired with a current-thread
    /// runtime (`#[tokio::test]`) so `set_default`'s thread-local guard covers
    /// every `.await` point — a multi-thread runtime could migrate the task off
    /// the thread that installed the subscriber and miss the warn.
    #[derive(Clone, Default)]
    struct WarnBuf(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for WarnBuf {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for WarnBuf {
        type Writer = WarnBuf;
        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }
    fn capture() -> (WarnBuf, tracing::subscriber::DefaultGuard) {
        use tracing_subscriber::layer::SubscriberExt;
        let buf = WarnBuf::default();
        let subscriber = tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new("warn"))
            .with(
                tracing_subscriber::fmt::layer()
                    .with_writer(buf.clone())
                    .with_ansi(false),
            );
        let guard = tracing::subscriber::set_default(subscriber);
        (buf, guard)
    }
    fn logged(buf: &WarnBuf) -> String {
        String::from_utf8_lossy(&buf.0.lock().unwrap()).into_owned()
    }

    const DEV: &str = "sat-probe-device";

    #[tokio::test]
    async fn delete_block_inner_cascades_past_depth_cap_r27() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        // 130 nodes → deepest at depth 129, PAST the depth-100 CTE cap. The
        // old single-CTE cascade flipped only the 101 rows within the cap
        // (stranding 29 live orphans under tombstoned ancestors); the batched
        // walker must flip ALL 130 and surface the cap-crossing breadcrumb.
        let root = insert_chain(&pool, "DELSAT", 130).await;

        let (buf, guard) = capture();
        let resp = delete_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&root))
            .await
            .unwrap();
        drop(guard);
        assert_eq!(
            resp.descendants_affected, 130,
            "the whole 130-node chain must be soft-deleted (root + descendants), \
             including the 29 nodes past the depth-100 cap"
        );
        let live_below_cap: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            live_below_cap, 0,
            "no live orphan may survive under the tombstoned chain"
        );
        let out = logged(&buf);
        assert!(
            out.contains("crossed the depth-100 CTE cap"),
            "a past-cap delete must emit the batched-walk breadcrumb warn, got: {out:?}"
        );
        mat.shutdown();
    }

    #[tokio::test]
    async fn delete_block_inner_skips_probe_no_warn_on_shallow_tree_2268() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        // 5 nodes → rows_affected (5) < 99, so the probe is skipped entirely
        // and no warn is emitted (the common-case zero-extra-walk path).
        let root = insert_chain(&pool, "DELSHAL", 5).await;

        let (buf, guard) = capture();
        delete_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&root))
            .await
            .unwrap();
        drop(guard);
        assert!(
            !logged(&buf).contains("cascade-depth cap reached"),
            "a shallow delete must NOT trip the saturation warn (probe skipped)"
        );
        mat.shutdown();
    }

    #[tokio::test]
    async fn restore_block_inner_restores_past_depth_cap_r27() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        // 130 nodes → deepest at depth 129, PAST the depth-100 CTE cap: both
        // the delete and the restore must cover the full chain via the
        // batched walker (the old capped CTEs stopped at 101 rows).
        let root = insert_chain(&pool, "RESSAT", 130).await;

        // Delete the whole chain first (single shared `deleted_at`).
        delete_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&root))
            .await
            .unwrap();
        let deleted_at: i64 = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(&root)
            .fetch_one(&pool)
            .await
            .unwrap();

        let (buf, guard) = capture();
        let resp = restore_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&root), deleted_at)
            .await
            .unwrap();
        drop(guard);
        assert_eq!(
            resp.restored_count, 130,
            "the whole 130-node chain must be restored, including the 29 \
             nodes past the depth-100 cap"
        );
        let still_deleted: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NOT NULL")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            still_deleted, 0,
            "no tombstoned tail may survive under the restored chain"
        );
        let out = logged(&buf);
        assert!(
            out.contains("crossed the depth-100 CTE cap"),
            "a past-cap restore must emit the batched-walk breadcrumb warn, got: {out:?}"
        );
        mat.shutdown();
    }

    #[tokio::test]
    async fn batch_delete_cascades_past_depth_cap_r27() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        // 130 nodes → deepest at depth 129, PAST the depth-100 CTE cap. The
        // batch path stamps the union of the pre-captured walker cohorts, so
        // all 130 rows must flip (the old capped multi-seed CTE stopped at 101).
        let root = insert_chain(&pool, "BATSAT", 130).await;

        let (buf, guard) = capture();
        let n = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![BlockId::from_trusted(&root)])
            .await
            .unwrap()
            .deleted_count;
        drop(guard);
        assert_eq!(n, 130, "the batch cascade must soft-delete all 130 nodes");
        let live: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            live, 0,
            "no live orphan may survive under the tombstoned chain"
        );
        let out = logged(&buf);
        assert!(
            out.contains("crossed the depth-100 CTE cap"),
            "a past-cap batch delete must emit the batched-walk breadcrumb warn, got: {out:?}"
        );
        mat.shutdown();
    }

    // ------------------------------------------------------------------
    // #4733 — every LOCAL delete / restore site must move the whole cohort
    // out of and back into `fts_blocks`, not just the seed. The remote /
    // replay shapes (`apply_op`, `BatchApplyOps`) are pinned in
    // `materializer/tests/agenda_fts_misc.rs`; these are the command sites,
    // which never route through `apply_op` (#1257) and run their own
    // post-commit fan-out.
    // ------------------------------------------------------------------

    const FTS_P: &str = "FTS-COHORT-P";
    const FTS_C: &str = "FTS-COHORT-C";
    const FTS_G: &str = "FTS-COHORT-G";
    const FTS_X: &str = "FTS-COHORT-X";

    /// P → C → G plus an unrelated root X, all indexed the way boot does it.
    async fn seed_fts_subtree(pool: &SqlitePool) {
        for (id, parent, content) in [
            (FTS_P, None, "parent body"),
            (FTS_C, Some(FTS_P), "child body"),
            (FTS_G, Some(FTS_C), "grandchild body"),
            (FTS_X, None, "unrelated body"),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id) \
                 VALUES (?, 'content', ?, ?)",
            )
            .bind(id)
            .bind(content)
            .bind(parent)
            .execute(pool)
            .await
            .unwrap();
        }
        agaric_store::fts::rebuild_fts_index(pool).await.unwrap();
    }

    /// Every `block_id` currently in the index, sorted.
    async fn fts_ids(pool: &SqlitePool) -> Vec<String> {
        let mut ids: Vec<String> = sqlx::query_scalar("SELECT block_id FROM fts_blocks")
            .fetch_all(pool)
            .await
            .unwrap();
        ids.sort();
        ids
    }

    fn all_four() -> Vec<String> {
        vec![
            FTS_C.to_owned(),
            FTS_G.to_owned(),
            FTS_P.to_owned(),
            FTS_X.to_owned(),
        ]
    }

    /// Delete P through the single-block command and assert the cohort left
    /// the index. Returns the `deleted_at` the cascade stamped, for restores.
    async fn delete_p_and_assert_de_indexed(pool: &SqlitePool, mat: &Materializer) -> i64 {
        let resp = delete_block_inner(pool, DEV, mat, BlockId::from_trusted(FTS_P))
            .await
            .unwrap();
        mat.flush().await.unwrap();
        assert_eq!(
            resp.descendants_affected, 3,
            "seed: the cascade must reach G"
        );
        assert_eq!(
            fts_ids(pool).await,
            vec![FTS_X.to_owned()],
            "delete_block_inner: only the untouched root may keep its row"
        );
        resp.deleted_at
    }

    #[tokio::test]
    async fn delete_block_inner_de_indexes_the_whole_cohort_4733() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_fts_subtree(&pool).await;
        assert_eq!(fts_ids(&pool).await, all_four(), "seed: fully indexed");
        delete_p_and_assert_de_indexed(&pool, &mat).await;
        mat.shutdown();
    }

    #[tokio::test]
    async fn restore_block_inner_re_indexes_the_whole_cohort_4733() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_fts_subtree(&pool).await;
        let deleted_at = delete_p_and_assert_de_indexed(&pool, &mat).await;

        restore_block_inner(&pool, DEV, &mat, BlockId::from_trusted(FTS_P), deleted_at)
            .await
            .unwrap();
        mat.flush().await.unwrap();
        assert_eq!(
            fts_ids(&pool).await,
            all_four(),
            "restore_block_inner: every restored descendant must be searchable again"
        );
        mat.shutdown();
    }

    /// Restoring the GRANDCHILD un-deletes the contiguous ancestor chain
    /// (#1884); those come back live and must come back searchable.
    #[tokio::test]
    async fn restore_block_inner_re_indexes_the_un_deleted_ancestor_chain_4733() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_fts_subtree(&pool).await;
        let deleted_at = delete_p_and_assert_de_indexed(&pool, &mat).await;

        restore_block_inner(&pool, DEV, &mat, BlockId::from_trusted(FTS_G), deleted_at)
            .await
            .unwrap();
        mat.flush().await.unwrap();
        let p_live: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(FTS_P)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            p_live, None,
            "seed: the restore must have un-deleted the chain"
        );
        assert_eq!(
            fts_ids(&pool).await,
            all_four(),
            "restore_block_inner: an un-deleted ancestor is live and must be searchable"
        );
        mat.shutdown();
    }

    // #5295 — a block trashed BEFORE its page lists as its own trash root, and
    // restoring it brings the page back through the #1884 chain walk. The
    // page's own delete dropped its `pages_cache` row; the restore must put it
    // back, or the page shows no counts and misses path filters. #5371: in the
    // restore's own transaction, since the Pages list reads its rows from the
    // cache, so each test asserts before anything flushes the debounced rebuild.
    const PC_PAGE: &str = "PAGES-CACHE-P";
    const PC_BLOCK: &str = "PAGES-CACHE-B";

    async fn page_cache_rows(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM pages_cache WHERE page_id = ?")
            .bind(PC_PAGE)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    /// Trash the block, then its page; returns the block's `deleted_at`.
    async fn trash_block_then_its_page(pool: &SqlitePool, mat: &Materializer) -> i64 {
        for (id, block_type, parent) in [
            (PC_PAGE, "page", None),
            (PC_BLOCK, "content", Some(PC_PAGE)),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id) VALUES (?, ?, 'body', ?)",
            )
            .bind(id)
            .bind(block_type)
            .bind(parent)
            .execute(pool)
            .await
            .unwrap();
        }
        agaric_store::cache::rebuild_pages_cache(pool)
            .await
            .unwrap();
        assert_eq!(page_cache_rows(pool).await, 1, "seed: the page has its row");
        let block_deleted_at = delete_block_inner(pool, DEV, mat, BlockId::from_trusted(PC_BLOCK))
            .await
            .unwrap()
            .deleted_at;
        delete_block_inner(pool, DEV, mat, BlockId::from_trusted(PC_PAGE))
            .await
            .unwrap();
        mat.flush().await.unwrap();
        assert_eq!(
            page_cache_rows(pool).await,
            0,
            "seed: the page's delete drops its row"
        );
        block_deleted_at
    }

    #[tokio::test]
    async fn restore_block_inner_brings_back_the_restored_page_cache_row_5295() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let deleted_at = trash_block_then_its_page(&pool, &mat).await;

        restore_block_inner(
            &pool,
            DEV,
            &mat,
            BlockId::from_trusted(PC_BLOCK),
            deleted_at,
        )
        .await
        .unwrap();

        assert_eq!(page_cache_rows(&pool).await, 1);
        mat.shutdown();
    }

    #[tokio::test]
    async fn restore_blocks_by_ids_inner_brings_back_the_restored_page_cache_row_5295() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        trash_block_then_its_page(&pool, &mat).await;

        restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![BlockId::from_trusted(PC_BLOCK)])
            .await
            .unwrap();

        assert_eq!(page_cache_rows(&pool).await, 1);
        mat.shutdown();
    }

    #[tokio::test]
    async fn restore_all_deleted_inner_brings_back_the_restored_page_cache_row_5371() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        trash_block_then_its_page(&pool, &mat).await;

        restore_all_deleted_inner(&pool, DEV, &mat).await.unwrap();

        assert_eq!(page_cache_rows(&pool).await, 1);
        mat.shutdown();
    }

    #[tokio::test]
    async fn delete_blocks_by_ids_inner_de_indexes_the_whole_cohort_4733() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_fts_subtree(&pool).await;

        delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![BlockId::from_trusted(FTS_P)])
            .await
            .unwrap();
        mat.flush().await.unwrap();
        assert_eq!(
            fts_ids(&pool).await,
            vec![FTS_X.to_owned()],
            "delete_blocks_by_ids_inner: only the untouched root may keep its row"
        );
        mat.shutdown();
    }

    #[tokio::test]
    async fn restore_blocks_by_ids_inner_re_indexes_the_cohort_and_chain_4733() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_fts_subtree(&pool).await;
        delete_p_and_assert_de_indexed(&pool, &mat).await;

        // The grandchild, so the ancestor pair is exercised on this site too.
        restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![BlockId::from_trusted(FTS_G)])
            .await
            .unwrap();
        mat.flush().await.unwrap();
        assert_eq!(
            fts_ids(&pool).await,
            all_four(),
            "restore_blocks_by_ids_inner: cohort and un-deleted chain must be searchable"
        );
        mat.shutdown();
    }

    // #6243 — deleting or restoring a page or tag re-strips the blocks that
    // mention it, so their index text drops the deleted name and gets it back.

    const MENTION_PAGE: &str = "01HQPAGEMENT10N00000000001";
    const MENTION_TAG: &str = "01HQTAGMENT10N000000000001";
    const PAGE_NOTE: &str = "01HQN0TEPAGEMENT10N0000001";
    const TAG_NOTE: &str = "01HQN0TETAGMENT10N00000001";

    /// Page "Roadmap", tag "urgent", and one note mentioning each, linked and
    /// indexed the way boot does it.
    async fn seed_mentions(pool: &SqlitePool) {
        for (id, block_type, content) in [
            (MENTION_PAGE, "page", "Roadmap".to_owned()),
            (MENTION_TAG, "tag", "urgent".to_owned()),
            (PAGE_NOTE, "content", format!("see [[{MENTION_PAGE}]]")),
            (TAG_NOTE, "content", format!("see #[{MENTION_TAG}]")),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, page_id) \
                 VALUES (?1, ?2, ?3, CASE WHEN ?2 = 'page' THEN ?1 END)",
            )
            .bind(id)
            .bind(block_type)
            .bind(content)
            .execute(pool)
            .await
            .unwrap();
        }
        agaric_store::cache::reindex_block_links(pool, PAGE_NOTE)
            .await
            .unwrap();
        agaric_store::fts::rebuild_fts_index(pool).await.unwrap();
    }

    /// The two notes' indexed text, page note first.
    async fn mention_texts(pool: &SqlitePool) -> Vec<Option<String>> {
        let mut texts = Vec::new();
        for id in [PAGE_NOTE, TAG_NOTE] {
            texts.push(
                sqlx::query_scalar("SELECT stripped FROM fts_blocks WHERE block_id = ?")
                    .bind(id)
                    .fetch_optional(pool)
                    .await
                    .unwrap(),
            );
        }
        texts
    }

    fn texts(page: &str, tag: &str) -> Vec<Option<String>> {
        vec![Some(format!("see {page}")), Some(format!("see {tag}"))]
    }

    /// Delete both targets; returns each one's `deleted_at`.
    async fn delete_targets(pool: &SqlitePool, mat: &Materializer) -> Vec<i64> {
        let mut stamps = Vec::new();
        for id in [MENTION_PAGE, MENTION_TAG] {
            let resp = delete_block_inner(pool, DEV, mat, BlockId::from_trusted(id))
                .await
                .unwrap();
            stamps.push(resp.deleted_at);
        }
        mat.flush().await.unwrap();
        stamps
    }

    #[tokio::test]
    async fn deleting_a_page_or_tag_strips_its_name_from_its_mentions_6243() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_mentions(&pool).await;
        assert_eq!(
            mention_texts(&pool).await,
            texts("Roadmap", "urgent"),
            "seed"
        );

        delete_targets(&pool, &mat).await;

        assert_eq!(
            mention_texts(&pool).await,
            texts("", ""),
            "a deleted target's name leaves the blocks that mention it"
        );
        mat.shutdown();
    }

    /// One batch carrying both targets: the cohort helpers look up every
    /// page and tag in the cohort, not only the first.
    #[tokio::test]
    async fn a_batch_delete_and_restore_all_re_strip_every_targets_mentions_6243() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_mentions(&pool).await;

        delete_blocks_by_ids_inner(
            &pool,
            DEV,
            &mat,
            vec![
                BlockId::from_trusted(MENTION_PAGE),
                BlockId::from_trusted(MENTION_TAG),
            ],
        )
        .await
        .unwrap();
        mat.flush().await.unwrap();
        assert_eq!(
            mention_texts(&pool).await,
            texts("", ""),
            "after the batch delete"
        );

        for id in [PAGE_NOTE, TAG_NOTE] {
            agaric_store::fts::update_fts_for_block(&pool, id)
                .await
                .unwrap();
        }
        restore_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
        mat.flush().await.unwrap();
        assert_eq!(
            mention_texts(&pool).await,
            texts("Roadmap", "urgent"),
            "after restoring the whole trash"
        );
        mat.shutdown();
    }

    #[tokio::test]
    async fn restoring_a_page_or_tag_gives_its_name_back_to_its_mentions_6243() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_mentions(&pool).await;
        let stamps = delete_targets(&pool, &mat).await;
        // An edit while the targets are deleted re-strips the notes with `""`.
        for id in [PAGE_NOTE, TAG_NOTE] {
            agaric_store::fts::update_fts_for_block(&pool, id)
                .await
                .unwrap();
        }
        assert_eq!(mention_texts(&pool).await, texts("", ""), "seed");

        for (id, deleted_at) in [MENTION_PAGE, MENTION_TAG].into_iter().zip(stamps) {
            restore_block_inner(&pool, DEV, &mat, BlockId::from_trusted(id), deleted_at)
                .await
                .unwrap();
        }
        mat.flush().await.unwrap();

        assert_eq!(
            mention_texts(&pool).await,
            texts("Roadmap", "urgent"),
            "a restored target's name comes back to the blocks that mention it"
        );
        mat.shutdown();
    }

    // #6843 — a purge takes a `((ref))` target's first line out of the index
    // text of the blocks that reference it, wherever in the subtree it sits.

    const REF_ROOT: &str = "01HQREFR00T000000000000001";
    const REF_TARGET: &str = "01HQREFTARGET0000000000001";
    const REF_NOTE: &str = "01HQREFN0TE000000000000001";

    /// A root with the target under it, and a note outside that names the
    /// target, linked and indexed the way boot does it.
    async fn seed_ref_under_root(pool: &SqlitePool) {
        for (id, parent_id, content) in [
            (REF_ROOT, None, "root".to_owned()),
            (REF_TARGET, Some(REF_ROOT), "Plan first\nbody".to_owned()),
            (REF_NOTE, None, format!("see (({REF_TARGET}))")),
        ] {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id) \
                 VALUES (?, 'content', ?, ?)",
            )
            .bind(id)
            .bind(content)
            .bind(parent_id)
            .execute(pool)
            .await
            .unwrap();
        }
        agaric_store::cache::reindex_block_links(pool, REF_NOTE)
            .await
            .unwrap();
        agaric_store::fts::rebuild_fts_index(pool).await.unwrap();
    }

    async fn ref_note_text(pool: &SqlitePool) -> Option<String> {
        sqlx::query_scalar("SELECT stripped FROM fts_blocks WHERE block_id = ?")
            .bind(REF_NOTE)
            .fetch_optional(pool)
            .await
            .unwrap()
    }

    /// Each of the three purge commands carries its own post-commit re-strip.
    #[tokio::test]
    async fn purging_a_block_ref_target_strips_it_from_the_ref_6843() {
        for purge in ["purge_block", "purge_blocks_by_ids", "purge_all_deleted"] {
            let (pool, _dir) = test_pool().await;
            let mat = Materializer::new(pool.clone());
            seed_ref_under_root(&pool).await;
            let resp = delete_block_inner(&pool, DEV, &mat, BlockId::from_trusted(REF_ROOT))
                .await
                .unwrap();
            assert_eq!(resp.descendants_affected, 2, "{purge}: seed");
            mat.flush().await.unwrap();
            assert_eq!(
                ref_note_text(&pool).await.as_deref(),
                Some("see Plan first"),
                "{purge}: a deleted target keeps its first line"
            );

            let root = BlockId::from_trusted(REF_ROOT);
            match purge {
                "purge_block" => {
                    purge_block_inner(&pool, DEV, &mat, root).await.unwrap();
                }
                "purge_blocks_by_ids" => {
                    purge_blocks_by_ids_inner(&pool, DEV, &mat, vec![root])
                        .await
                        .unwrap();
                }
                _ => {
                    purge_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
                }
            }
            mat.flush().await.unwrap();

            assert_eq!(
                ref_note_text(&pool).await.as_deref(),
                Some("see "),
                "{purge}: a purged target's first line leaves the block that names it"
            );
            let unresolved: Vec<(String, String)> =
                sqlx::query_as("SELECT source_id, target_id FROM block_links_unresolved")
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            assert_eq!(
                unresolved,
                vec![(REF_NOTE.to_owned(), REF_TARGET.to_owned())],
                "{purge}: the note's token to the purged target is a dangling reference"
            );
            mat.shutdown();
        }
    }

    #[tokio::test]
    async fn restore_all_deleted_inner_re_indexes_the_whole_cohort_4733() {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        seed_fts_subtree(&pool).await;
        delete_p_and_assert_de_indexed(&pool, &mat).await;

        restore_all_deleted_inner(&pool, DEV, &mat).await.unwrap();
        mat.flush().await.unwrap();
        assert_eq!(
            fts_ids(&pool).await,
            all_four(),
            "restore_all_deleted_inner: every restored descendant must be searchable again"
        );
        mat.shutdown();
    }

    // ── #2849 PR2: client-supplied block id (optimistic create) ───────────

    /// A canonical, well-formed ULID for the client-id tests (upper Crockford).
    const CLIENT_ULID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

    #[tokio::test]
    async fn create_block_uses_client_id_verbatim_2849() {
        // A well-formed client ULID is accepted and used as the new block's id
        // (no server swap) — the invariant the optimistic-create UX relies on.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let block = create_block_inner_with_id(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "hello".into(),
            None,
            None,
            Some(BlockId::from_trusted(CLIENT_ULID)),
        )
        .await
        .unwrap();

        assert_eq!(
            block.id.as_str(),
            CLIENT_ULID,
            "the returned block must carry the client-supplied id verbatim"
        );
        // And it is the id actually persisted.
        let persisted: String = sqlx::query_scalar("SELECT id FROM blocks WHERE id = ?")
            .bind(CLIENT_ULID)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(persisted, CLIENT_ULID);
        mat.shutdown();
    }

    #[tokio::test]
    async fn create_block_client_id_lowercase_canonicalizes_2849() {
        // A valid ULID supplied in lowercase is canonicalized to uppercase
        // Crockford base32 (blake3 determinism) rather than rejected.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let block = create_block_inner_with_id(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "hi".into(),
            None,
            None,
            Some(BlockId::from_trusted(&CLIENT_ULID.to_ascii_lowercase())),
        )
        .await
        .unwrap();
        assert_eq!(block.id.as_str(), CLIENT_ULID);
        mat.shutdown();
    }

    #[tokio::test]
    async fn create_block_client_id_collision_errors_2849() {
        // A client id that already exists is rejected with a Conflict, and the
        // pre-existing row is left untouched (no corruption / double-insert).
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // First create claims the id.
        create_block_inner_with_id(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "original".into(),
            None,
            None,
            Some(BlockId::from_trusted(CLIENT_ULID)),
        )
        .await
        .unwrap();

        // Second create with the SAME id must fail.
        let err = create_block_inner_with_id(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "usurper".into(),
            None,
            None,
            Some(BlockId::from_trusted(CLIENT_ULID)),
        )
        .await
        .expect_err("a colliding client id must be rejected");
        assert!(
            matches!(err, AppError::Conflict(_)),
            "collision must surface as AppError::Conflict, got: {err:?}"
        );

        // Exactly one row with that id, still carrying the ORIGINAL content.
        let (count, content): (i64, String) =
            sqlx::query_as("SELECT COUNT(*), MAX(content) FROM blocks WHERE id = ?")
                .bind(CLIENT_ULID)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(count, 1, "the collision must not create a second row");
        assert_eq!(
            content, "original",
            "the pre-existing row must be untouched by the rejected create"
        );
        mat.shutdown();
    }

    #[tokio::test]
    async fn create_block_malformed_client_id_errors_2849() {
        // A malformed client id (not a well-formed ULID) is rejected — never a
        // silent fallback to a generated id, and nothing is inserted.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let err = create_block_inner_with_id(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "bad".into(),
            None,
            None,
            // `from_trusted` skips validation, so this reaches the command with a
            // malformed value — exactly what a buggy client could send.
            Some(BlockId::from_trusted("not-a-valid-ulid")),
        )
        .await
        .expect_err("a malformed client id must be rejected");
        assert!(
            matches!(err, AppError::Ulid(_)),
            "malformed id must surface as AppError::Ulid, got: {err:?}"
        );

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0, "a rejected create must insert nothing");
        mat.shutdown();
    }

    #[tokio::test]
    async fn create_block_none_client_id_generates_server_id_2849() {
        // `None` preserves the legacy server-generated id: a fresh, well-formed
        // ULID that was not supplied by the caller.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let block = create_block_inner_with_id(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "server".into(),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        // A server ULID is 26 uppercase Crockford chars and re-parses cleanly.
        assert_eq!(block.id.as_str().len(), 26);
        assert!(
            BlockId::from_string(block.id.as_str()).is_ok(),
            "the server-generated id must be a well-formed ULID"
        );
        mat.shutdown();
    }
}
