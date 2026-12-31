use sqlx::{Sqlite, SqlitePool};
use std::collections::HashMap;
use std::sync::Arc;

use super::begin_immediate_logged;
use agaric_core::error::AppError;
use agaric_engine::apply::kernel::ChunkAccumulator;
use agaric_engine::materializer::CommitOp;
use agaric_store::op::OpType;

/// A step of a write that [`record_write_steps`] records.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WriteStep {
    /// [`CommandTx::begin_immediate`] opened a transaction.
    OpenTx,
    /// [`validate_block_in_space`] checked a block's space.
    SpaceCheck,
}

#[cfg(test)]
tokio::task_local! {
    static WRITE_STEPS: std::cell::RefCell<Vec<WriteStep>>;
}

/// `future`'s output, and the [`WriteStep`]s it took, in order.
#[cfg(test)]
pub(crate) async fn record_write_steps<F: std::future::Future>(
    future: F,
) -> (F::Output, Vec<WriteStep>) {
    WRITE_STEPS
        .scope(std::cell::RefCell::new(Vec::new()), async {
            let output = future.await;
            (output, WRITE_STEPS.with(std::cell::RefCell::take))
        })
        .await
}

#[cfg(test)]
fn record_write_step(step: WriteStep) {
    let _ = WRITE_STEPS.try_with(|steps| steps.borrow_mut().push(step));
}

/// Validate that `block_id`'s owning page lives in
/// `space_id`, rejecting a target in another space at the MCP boundary.
///
/// The owning page is `b.id` if `b` is itself a page block (where
/// `page_id` is set to `id` by `create_block_in_tx`), else `b.page_id`
/// (an inherited reference to the page block at the top of the parent
/// chain). The page's space comes from the page block's own
/// `blocks.space_id` column.
///
/// A read checks on the reader pool; a write checks inside its own
/// transaction: a single-op tool through `with_space_guard`, and
/// `batch` per op on the batch's connection.
///
/// # Returns
///
/// - `Ok(())` if the block does not exist (lets the downstream
///   `*_inner` surface [`AppError::NotFound`] with a tool-specific
///   message — duplicating the error here would just add a second
///   variant to the agent-visible error chain), or if the owning
///   page's space matches `space_id`.
/// - [`AppError::Validation`] if the owning page exists in a different
///   space, or has a NULL `space_id` / no owning page at all (e.g. the
///   caller passed a tag block ID, or a corrupted page that escaped the
///   IPC tightening).
pub(crate) async fn validate_block_in_space<'e, E>(
    executor: E,
    block_id: &str,
    space_id: &str,
) -> Result<(), AppError>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    #[cfg(test)]
    record_write_step(WriteStep::SpaceCheck);
    // The compile-time-checked `query_scalar!` macro is used so a
    // future `blocks.space_id` / `blocks.page_id` schema change breaks
    // the build here rather than silently altering this security guard.
    // The three-state distinction the LEFT JOIN needs — no row vs.
    // row-with-NULL vs. row-with-value — is preserved by combining the
    // explicit-nullable column annotation (`"space?"` → `Option<String>`
    // for the COALESCE) with `.fetch_optional` (→ `Option<_>` for the
    // missing-row case), yielding `Option<Option<String>>`. The bound is
    // one-row, indexed (the PK on `blocks.id` for both the input lookup
    // and the page self-join), no scan.
    let row: Option<Option<String>> = sqlx::query_scalar!(
        // Prefer the block's own `space_id`, falling back to its
        // (live) owning page — mirrors `resolve_block_space` exactly,
        // including the `pg.deleted_at IS NULL` guard so a soft-deleted
        // owning page doesn't authorize a write via its retained space.
        // The `"space?"` alias forces sqlx to type the COALESCE as
        // nullable, so a row-with-NULL stays distinguishable from a
        // row-with-value.
        r#"SELECT COALESCE(b.space_id, pg.space_id) AS "space?"
           FROM blocks b
           LEFT JOIN blocks pg
             ON pg.id = b.page_id AND pg.deleted_at IS NULL
           WHERE b.id = ?"#,
        block_id,
    )
    .fetch_optional(executor)
    .await?;

    match row {
        // Block doesn't exist — defer to the downstream `*_inner` to
        // surface NotFound with a tool-specific message.
        None => Ok(()),
        // Block exists but its owning page has a NULL `space_id` (or it
        // has no owning page) — either a tag block (global, no owning
        // page) or a corrupted page. Refuse: a space-scoped write cannot
        // be authorised against an unscoped target.
        Some(None) => Err(AppError::validation(format!(
            "block '{block_id}' does not belong to any space"
        ))),
        Some(Some(found)) if found == space_id => Ok(()),
        Some(Some(found)) => Err(AppError::validation(format!(
            "block '{block_id}' belongs to space '{found}', not '{space_id}'"
        ))),
    }
}

/// The blocks a write tool targets and the space they must be in.
pub(crate) struct SpaceGuard {
    pub(crate) space_id: String,
    pub(crate) block_ids: Vec<String>,
    /// Whether [`check_space_guard`] passed; a guard it never ran on fails the
    /// write.
    pub(crate) checked: std::cell::Cell<bool>,
}

tokio::task_local! {
    static FOLLOWS_A_SYNC: ();
}

/// Run `work`, the placement and repairs that follow an inbound sync session,
/// with its commits not counted as local edits.
///
/// A local edit asks the sync scheduler for a round. Work a session
/// itself set off must not: if a repair on one device ever undid the other's,
/// each round would start the next and the pair would never go quiet. What it
/// writes still reaches the peer on the next pull.
pub(crate) async fn following_a_sync<F: std::future::Future>(work: F) -> F::Output {
    FOLLOWS_A_SYNC.scope((), work).await
}

tokio::task_local! {
    /// Set by the MCP layer's `with_space_guard`; read by [`check_space_guard`].
    pub(crate) static SPACE_GUARD: SpaceGuard;
}

/// The MCP layer's `with_space_guard` check, on the connection of the transaction
/// `CommandTx::begin_immediate` just opened. Outside the guard it checks
/// nothing.
async fn check_space_guard(conn: &mut sqlx::SqliteConnection) -> Result<(), AppError> {
    let Ok((space_id, block_ids)) =
        SPACE_GUARD.try_with(|guard| (guard.space_id.clone(), guard.block_ids.clone()))
    else {
        return Ok(());
    };
    for block_id in &block_ids {
        validate_block_in_space(&mut *conn, block_id, &space_id).await?;
    }
    SPACE_GUARD.with(|guard| guard.checked.set(true));
    Ok(())
}

/// Command-layer transaction wrapper that couples a `BEGIN IMMEDIATE`
/// SQLite transaction to the materializer-dispatch calls that must fire
/// after it commits.
///
/// Without this wrapper, every write-path command has to repeat the same
/// three-step dance —
///
/// ```text
/// let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
/// // ... work ...
/// tx.commit().await?;
/// materializer.dispatch_commit(&[op]);
/// ```
///
/// That pattern recurs across the command layer, pairing each mutation with
/// a post-commit background dispatch. Two failure modes are easy to
/// introduce and hard to review for:
///
/// 1. **Pre-commit dispatch.** Firing the background task before
///    `tx.commit().await?` can expose the not-yet-committed op-record to
///    the materializer. A follow-up commit failure then leaves the
///    materializer chasing an op that never lands.
/// 2. **Missing dispatch.** Forgetting the `dispatch_commit`
///    call leaves caches (`tags_cache`, `pages_cache`, FTS, block_links,
///    block_tag_inherited) stale until the next touch.
///
/// `CommandTx` closes both by construction:
///
/// - Opening a transaction is a single call — [`CommandTx::begin_immediate`]
///   — that also takes the [`SLOW_ACQUIRE_WARN_MS`] timing log for free.
/// - Callers [`enqueue_background`](CommandTx::enqueue_background) the op
///   records that need post-commit dispatch *during* the transaction.
///   The records are held on the `CommandTx` value, not sent to the
///   materializer yet.
/// - The only way to commit is via [`commit_and_dispatch`](
///   CommandTx::commit_and_dispatch) or the explicit
///   [`commit_without_dispatch`](CommandTx::commit_without_dispatch)
///   escape hatch. Both commit the inner `sqlx::Transaction` first, and
///   only then (if the commit succeeded) hand the pending queue, in enqueue
///   order, to `Materializer::dispatch_commit`.
/// - Dropping the `CommandTx` without calling either commit method
///   rolls back the transaction (via `sqlx::Transaction`'s own `Drop`)
///   and discards the pending queue. No dispatches fire on rollback.
///
/// Existing `*_in_tx` helpers that take `&mut sqlx::Transaction<'_,
/// Sqlite>` do **not** need signature changes: `CommandTx` implements
/// [`Deref`] and [`DerefMut`] to the inner transaction, so Rust's
/// deref-coercion-on-reborrow rule lets callers keep writing
/// `append_local_op_in_tx(&mut cmd_tx, ...)` at the function-call site —
/// the `&mut CommandTx` → `&mut sqlx::Transaction<'_, Sqlite>` coercion
/// applies automatically. (Explicit `&mut *cmd_tx` also works if
/// the reader wants the coercion to be visible.) The `_in_tx` suffix is
/// preserved deliberately — it is load-bearing for grep + code review
/// and every call site keeps its familiar shape.
///
/// Phase B added a second dispatch variant —
/// [`CommandTx::enqueue_edit_background`] — for the one `edit_block`
/// caller (`crud::edit_block_inner`) that needs the `block_type` hint.
/// `dispatch_op` (foreground + background) is not yet wrapped; the
/// single in-tree caller is in a different context (remote-op apply)
/// and does not pair with a `CommandTx` transaction.
///
/// A post-commit dispatch queued by [`CommandTx::enqueue_background`]
/// or [`CommandTx::enqueue_edit_background`]. Drained by
/// [`CommandTx::commit_and_dispatch`] in FIFO order. Dispatch failures
/// follow the `_or_warn` convention — logged by
/// `Materializer::dispatch_commit`, never propagated to the caller.
///
/// The inner `OpRecord` is held as `Arc<OpRecord>` so
///   command sites that need both the dispatch queue and another
///   post-commit borrow can share one record via refcount
///   instead of deep-cloning. The enqueue methods accept
///   `impl Into<Arc<OpRecord>>` so the existing call sites that hand off
///   a freshly-built `OpRecord` by value continue to compile unchanged
///   (the blanket `impl<T> From<T> for Arc<T>` makes the conversion
///   transparent).
enum PendingDispatch {
    /// Plain op dispatch, with no hint.
    Background(Arc<agaric_store::op_log::OpRecord>),
    /// Edit-op dispatch with a `block_type` hint.
    /// The materializer uses the hint to pick a narrower cache-rebuild
    /// fan-out for content vs. tag vs. page edits.
    EditBackground {
        record: Arc<agaric_store::op_log::OpRecord>,
        block_type: String,
    },
    /// Lifecycle-op (`delete_block` / `restore_block` / `purge_block`)
    /// dispatch with a `block_type` hint.
    /// #2037 pt2: the hint lets the materializer skip the
    /// `RebuildTagsCache` + `RebuildPagesCache` rebuilds when the deleted /
    /// restored / purged block is CONTENT (their caches are scoped to
    /// page/tag blocks and a content block's lifecycle cannot change them).
    LifecycleBackground {
        record: Arc<agaric_store::op_log::OpRecord>,
        block_type: String,
    },
    /// `move_block` dispatch with a proven `same_page` hint. When
    /// `same_page` is `true` (a same-parent reorder or same-page indent, proven
    /// at the command site by comparing the moved block's `page_id`
    /// before/after the in-tx rederive) the materializer skips the three
    /// `page_id`-derived rebuilds (`RebuildPagesCache`, `RebuildPageLinkCache`,
    /// `RebuildProjectedAgendaCache`). A cross-page move (`false`) keeps the
    /// full set. Only the LOCAL move command enqueues this variant; remote
    /// replay / sync use the plain [`PendingDispatch::Background`] path (hint
    /// absent → full conservative set).
    MoveBackground {
        record: Arc<agaric_store::op_log::OpRecord>,
        same_page: bool,
    },
}

impl PendingDispatch {
    fn record(&self) -> &agaric_store::op_log::OpRecord {
        match self {
            Self::Background(record)
            | Self::EditBackground { record, .. }
            | Self::LifecycleBackground { record, .. }
            | Self::MoveBackground { record, .. } => record,
        }
    }

    /// The op and its hints, as the materializer's dispatch takes them.
    fn commit_op(&self) -> CommitOp<'_> {
        let (block_type, move_same_page) = match self {
            Self::Background(_) => (None, None),
            Self::EditBackground { block_type, .. }
            | Self::LifecycleBackground { block_type, .. } => (Some(block_type.as_str()), None),
            Self::MoveBackground { same_page, .. } => (None, Some(*same_page)),
        };
        CommitOp {
            record: self.record(),
            block_type,
            move_same_page,
        }
    }
}

pub struct CommandTx {
    /// The live `BEGIN IMMEDIATE` transaction. `'static` because
    /// `pool.begin_with(...)` internally clones the pool handle.
    ///
    /// Wrapped in `Option` purely so the finalizing methods
    /// (`commit_and_dispatch`, `commit_without_dispatch`, `rollback`) can
    /// `take()` the transaction out and call its by-value
    /// `commit()`/`rollback()`. `sqlx::Transaction` consumes `self`, but a
    /// type with a manual `Drop` impl (added for issue #654) cannot have a
    /// field moved out of it directly (E0509) — `Option::take` moves out of
    /// the `Option`, not out of `self`, which is allowed. It is `Some` for
    /// the entire useful life of the value and only becomes `None` once one
    /// of the consuming finalizers has run (after which the value is gone).
    inner: Option<agaric_store::db::WriteTx>,
    /// Op records to dispatch to the materializer once the transaction
    /// commits successfully. FIFO order — `commit_and_dispatch` drains
    /// them in enqueue order.
    pending: Vec<PendingDispatch>,
    /// Op records this command commits without a dispatch, held so the commit
    /// raises their pages' `pages_cache.last_edited_ms` as it does `pending`'s.
    undispatched: Vec<agaric_store::op_log::OpRecord>,
    /// See [`note_text_before`](Self::note_text_before).
    texts_before: HashMap<String, String>,
    /// See [`note_text_moved`](Self::note_text_moved).
    texts_moved: HashMap<String, String>,
    /// See [`note_left_out`](Self::note_left_out).
    left_out: Vec<agaric_engine::materializer::LeftOutValue>,
    /// Set to `true` the instant `self.inner.commit()` returns `Ok` inside
    /// [`commit_and_dispatch`](Self::commit_and_dispatch) or
    /// [`commit_without_dispatch`](Self::commit_without_dispatch). It is
    /// the discriminator the [`Drop`] debug-assert uses to tell the
    /// genuine bug ("the inner transaction was committed but its enqueued
    /// dispatches were never drained") apart from a *legitimate*
    /// rollback-drop.
    ///
    /// This flag is load-bearing for correctness, not just diagnostics:
    /// many command sites enqueue a dispatch and only *then* run further
    /// fallible `await?` work before `commit_and_dispatch` (e.g.
    /// `create_blocks_batch_inner`, `restore_blocks_by_ids_inner`). When such
    /// a call returns `Err`, the `?` drops the `CommandTx` with `pending`
    /// non-empty *on purpose* — the transaction rolls back and the queued
    /// records must be discarded. That drop must NOT trip the assert, and
    /// it does not, because `committed` is still `false`.
    committed: bool,
    /// Label used by [`begin_immediate_logged`] for slow-acquire logs, and
    /// named by the [`Drop`] debug-assert below so a leaked
    /// post-commit dispatch can be traced back to its originating command.
    label: &'static str,
    /// Engine-rollback handle for the LOCAL command path. `Some` when
    /// this tx was opened via [`arm_engine_rollback`](Self::arm_engine_rollback):
    /// it holds the `LoroState` whose per-tx [`RevertLog`] was armed, so the
    /// engine mutations this command applies in place can be rewound if the tx
    /// aborts. `None` for non-engine txs (attachments, drafts, PRAGMA, …), whose
    /// commit/rollback/drop paths then skip the rollback logic entirely.
    ///
    /// [`RevertLog`]: agaric_engine::loro::revert::RevertLog
    revert: Option<Arc<agaric_engine::loro::shared::LoroState>>,
    /// The sibling re-ranks and page recounts [`create_block`](Self::create_block)
    /// has left for [`flush_creates`](Self::flush_creates), with the engine
    /// state the flush reads each group's order from.
    creates: Option<(
        Arc<agaric_engine::loro::shared::LoroState>,
        ChunkAccumulator,
    )>,
}

impl CommandTx {
    /// Open a new `BEGIN IMMEDIATE` transaction with slow-acquire logging.
    ///
    /// `label` mirrors [`begin_immediate_logged`] — a stable,
    /// human-readable tag like `"undo_page_group"` so slow writes can be
    /// filtered per-command in the tracing output.
    ///
    /// Inside an MCP write tool's `with_space_guard`, the tool's space check
    /// runs here, in this transaction.
    pub async fn begin_immediate(pool: &SqlitePool, label: &'static str) -> Result<Self, AppError> {
        let mut inner = loop {
            let inner = begin_immediate_logged(pool, label).await?;
            if !agaric_sync::recovery::owed_rows::due_before_a_command(pool) {
                break inner;
            }
            // The replay takes the write lock itself.
            inner.rollback().await?;
            agaric_sync::recovery::owed_rows::write_before_a_command(pool).await;
        };
        #[cfg(test)]
        record_write_step(WriteStep::OpenTx);
        check_space_guard(&mut inner).await?;
        Ok(Self {
            inner: Some(inner),
            pending: Vec::new(),
            undispatched: Vec::new(),
            texts_before: HashMap::new(),
            texts_moved: HashMap::new(),
            left_out: Vec::new(),
            committed: false,
            label,
            revert: None,
            creates: None,
        })
    }

    /// Arm rollback-safe engine apply for this tx (the LOCAL command
    /// path). Call once, right after opening the tx and BEFORE the first engine
    /// mutation, on any command that applies ops in place via
    /// `apply_op_projected(.., advance_cursor=false)` or a direct
    /// `for_doc_recording`.
    ///
    /// Arms `state`'s [`RevertLog`](agaric_engine::loro::revert::RevertLog) so the
    /// mutation handlers capture each touched space's pre-op checkpoint, and
    /// stashes the `Arc<LoroState>` so the finalizers
    /// ([`commit_and_dispatch`](Self::commit_and_dispatch) /
    /// [`commit_without_dispatch`](Self::commit_without_dispatch) /
    /// [`rollback`](Self::rollback)) and the abort/panic `Drop` can detach and
    /// rewind. Arming happens under the `BEGIN IMMEDIATE` write lock this tx
    /// already holds, so it observes an un-armed log (single-in-flight).
    pub fn arm_engine_rollback(&mut self, state: &Arc<agaric_engine::loro::shared::LoroState>) {
        state.revert.arm();
        self.revert = Some(Arc::clone(state));
    }

    /// [`create_block_in_tx`](agaric_engine::block_ops::create_block_in_tx) for a
    /// command that may create many blocks. The re-rank of the block's sibling
    /// group and the recount of its page wait for
    /// [`flush_creates`](Self::flush_creates), which every commit runs, so N
    /// creates into one group cost one re-rank, not N. Until then a group's
    /// `blocks.position` holds the rank each block was created at, so a caller
    /// flushes before it reads sibling order from SQL in this transaction.
    // The flat arguments of `create_block_in_tx`, which allows the same lint.
    #[allow(clippy::too_many_arguments)]
    pub async fn create_block(
        &mut self,
        state: &Arc<agaric_engine::loro::shared::LoroState>,
        device_id: &str,
        block_type: String,
        content: String,
        parent_id: Option<String>,
        index: Option<i64>,
        // The space of a top-level page or tag.
        space_id: Option<&str>,
        client_id: Option<agaric_core::ulid::BlockId>,
    ) -> Result<
        (
            agaric_store::pagination::BlockRow,
            agaric_store::op_log::OpRecord,
        ),
        AppError,
    > {
        let tx = self
            .inner
            .as_mut()
            .expect("CommandTx used after its transaction was finalized");
        let (state, creates) = self
            .creates
            .get_or_insert_with(|| (Arc::clone(state), ChunkAccumulator::default()));
        agaric_engine::block_ops::create_block_in_chunk(
            tx,
            state,
            device_id,
            block_type,
            content,
            parent_id,
            index,
            space_id.map(agaric_core::ulid::BlockId::from_trusted),
            client_id,
            Some(creates),
        )
        .await
    }

    /// Run the re-ranks and recounts [`create_block`](Self::create_block) left
    /// pending. Every commit runs it first, in this transaction.
    pub async fn flush_creates(&mut self) -> Result<(), AppError> {
        let Some((state, creates)) = self.creates.take() else {
            return Ok(());
        };
        creates.flush(self, &state.registry).await
    }

    /// Queue an op record for post-commit background dispatch.
    ///
    /// The record is held on the `CommandTx` value and forwarded to
    /// `Materializer::dispatch_commit` only if
    /// [`commit_and_dispatch`](Self::commit_and_dispatch) succeeds. If
    /// the transaction is rolled back or committed via
    /// [`commit_without_dispatch`](Self::commit_without_dispatch), the
    /// queued records are discarded.
    ///
    /// Multiple records may be enqueued from the same transaction —
    /// typical for batch operations such as `commands::history::revert_ops_inner`.
    ///
    /// Accepts `impl Into<Arc<OpRecord>>` so callers can pass
    /// either a fresh `OpRecord` by value (Rust's blanket
    /// `impl<T> From<T> for Arc<T>` does the wrap) or an existing
    /// `Arc<OpRecord>` they need to share with a post-commit borrow.
    pub fn enqueue_background(&mut self, record: impl Into<Arc<agaric_store::op_log::OpRecord>>) {
        self.pending
            .push(PendingDispatch::Background(record.into()));
    }

    /// Queue an op record that needs no post-commit dispatch, such as the
    /// `space` stamp on a block this command creates, so the commit still
    /// raises its page's `pages_cache.last_edited_ms`.
    pub fn enqueue_without_dispatch(&mut self, record: agaric_store::op_log::OpRecord) {
        self.undispatched.push(record);
    }

    /// The text `block_id` held before an edit of this transaction; the first
    /// one noted stands. What the transaction gave a block is told by it.
    pub fn note_text_before(&mut self, block_id: &str, text: Option<&str>) {
        self.texts_before
            .entry(block_id.to_owned())
            .or_insert_with(|| text.unwrap_or_default().to_owned());
    }

    /// Each edited block with the text it held before
    /// ([`note_text_before`](Self::note_text_before)).
    pub fn texts_before(&self) -> &HashMap<String, String> {
        &self.texts_before
    }

    /// `block_id` takes text from a block that held `text`, as a split's and a
    /// merge's does: a tag in it is not one this transaction gave.
    pub fn note_text_moved(&mut self, block_id: &str, text: Option<&str>) {
        self.texts_moved
            .insert(block_id.to_owned(), text.unwrap_or_default().to_owned());
    }

    /// Each block that took text from another, with what that one held
    /// ([`note_text_moved`](Self::note_text_moved)).
    pub fn texts_moved(&self) -> &HashMap<String, String> {
        &self.texts_moved
    }

    /// The op records queued for the post-commit dispatch, in order.
    pub fn pending_records(&self) -> impl Iterator<Item = &agaric_store::op_log::OpRecord> {
        self.pending.iter().map(PendingDispatch::record)
    }

    /// The values this command left out of what it copied from a template. [`commit_and_dispatch`](Self::commit_and_dispatch) tells the
    /// user, so a rollback tells nothing.
    pub fn note_left_out(&mut self, values: Vec<agaric_engine::materializer::LeftOutValue>) {
        self.left_out.extend(values);
    }

    /// Queue an `edit_block` op record with a `block_type` hint for
    /// post-commit dispatch.
    ///
    /// `commit_and_dispatch` hands the hint to
    /// [`Materializer::dispatch_commit`](crate::materializer::Materializer::dispatch_commit). Dispatch failures are logged at warn level
    /// (matching the `_or_warn` convention used for the plain
    /// [`enqueue_background`](Self::enqueue_background) variant) rather
    /// than propagated — the op itself has already committed, so a
    /// missed cache rebuild is recoverable and non-fatal.
    ///
    /// `block_type` is the post-edit type ("content" / "page" / "tag")
    /// the materializer uses to pick a narrower rebuild fan-out.
    ///
    /// See [`Self::enqueue_background`] — same `Into<Arc<…>>`
    /// shape so the callsite reads identically regardless of whether the
    /// record is owned or already shared.
    pub fn enqueue_edit_background(
        &mut self,
        record: impl Into<Arc<agaric_store::op_log::OpRecord>>,
        block_type: impl Into<String>,
    ) {
        self.pending.push(PendingDispatch::EditBackground {
            record: record.into(),
            block_type: block_type.into(),
        });
    }

    /// Queue a lifecycle op record (`delete_block` / `restore_block` /
    /// `purge_block`) with a `block_type` hint for post-commit dispatch.
    ///
    /// `commit_and_dispatch` hands the hint to
    /// [`Materializer::dispatch_commit`](crate::materializer::Materializer::dispatch_commit). Dispatch failures are logged at warn level
    /// (matching the `_or_warn` convention) rather than propagated — the op
    /// has already committed, so a missed cache rebuild is recoverable.
    ///
    /// #2037 pt2: `block_type` is the deleted / restored / purged block's
    /// type ("content" / "page" / "tag"). For "content" the materializer
    /// drops the `RebuildTagsCache` + `RebuildPagesCache` rebuilds from the
    /// fan-out; any other value keeps the full set. Same `Into<…>` shape as
    /// [`Self::enqueue_background`].
    pub fn enqueue_lifecycle_background(
        &mut self,
        record: impl Into<Arc<agaric_store::op_log::OpRecord>>,
        block_type: impl Into<String>,
    ) {
        self.pending.push(PendingDispatch::LifecycleBackground {
            record: record.into(),
            block_type: block_type.into(),
        });
    }

    /// Queue a LOCAL `move_block` op with a proven `same_page` hint for
    /// post-commit dispatch.
    ///
    /// `commit_and_dispatch` hands the hint to
    /// [`Materializer::dispatch_commit`](crate::materializer::Materializer::dispatch_commit). Dispatch failures are logged at warn level
    /// (matching the `_or_warn` convention) rather than propagated — the op has
    /// already committed, so a missed cache rebuild is recoverable.
    ///
    /// `same_page` is `true` iff the move provably kept the block's `page_id`
    /// (a same-parent reorder or a same-page indent), in which case the
    /// materializer skips the three `page_id`-derived rebuilds. Same
    /// `Into<Arc<…>>` shape as [`Self::enqueue_background`].
    pub fn enqueue_move_background(
        &mut self,
        record: impl Into<Arc<agaric_store::op_log::OpRecord>>,
        same_page: bool,
    ) {
        self.pending.push(PendingDispatch::MoveBackground {
            record: record.into(),
            same_page,
        });
    }

    /// Commit the transaction, then drain the pending queue into the
    /// materializer in enqueue order.
    ///
    /// If `commit()` fails, no dispatches fire and the error is
    /// propagated. This is the desired behaviour — a failed commit means
    /// the op records never landed in `op_log`, so the materializer must
    /// not be told about them.
    ///
    /// # Enqueue-then-`await?`-then-commit contract
    ///
    /// The common command shape is: open a `CommandTx`,
    /// [`enqueue_background`](Self::enqueue_background) one or more op
    /// records, run *further* fallible `await?` work, and only then call
    /// `commit_and_dispatch` (see `create_blocks_batch_inner` and
    /// `restore_blocks_by_ids_inner`, both of which enqueue inside a loop
    /// and keep awaiting more queries afterwards). If any of that later
    /// `await?` returns `Err`, the `?` drops the `CommandTx` *before*
    /// reaching this method: the inner transaction rolls back and the
    /// queued records are discarded by design — **no dispatch fires on the
    /// `Err` path**. Enqueuing is therefore always safe before fallible
    /// work; a record only ever reaches the materializer once the commit
    /// here has succeeded. (The legitimate rollback-with-pending drop emits
    /// a `tracing::debug!` for observability — see the [`Drop`] impl,
    /// issue #1316.)
    ///
    /// Before committing, raises `pages_cache.last_edited_ms` for the pages
    /// the queued ops touched, dispatched or not. Every local command
    /// commits its ops here, undo and attachment ops included, so this is the
    /// one place the LOCAL path keeps "Last edited" fresh; an error rolls the
    /// command back. When the queued ops remove an alias or purge a block, it
    /// also hands each alias no row holds to its next claimant. When one moves
    /// a block to another space, it names the blocks whose declined links the
    /// move made resolvable, and reindexes them after the dispatch.
    ///
    /// A commit that wrote ops is a local edit, and runs the materializer's
    /// [`on_local_commit`](crate::materializer::Materializer::on_local_commit)
    /// hook, unless it runs inside `following_a_sync`.
    ///
    /// Returns the number of dispatches that fired. Dispatch failures
    /// are logged at warn level and do not surface here.
    pub async fn commit_and_dispatch(
        mut self,
        materializer: &crate::materializer::Materializer,
    ) -> Result<usize, AppError> {
        let touched: Vec<(&str, i64)> = self
            .pending
            .iter()
            .map(PendingDispatch::record)
            .chain(&self.undispatched)
            .filter_map(|record| record.block_id.as_deref().map(|b| (b, record.created_at)))
            .collect();
        if let Some(tx) = self.inner.as_mut() {
            agaric_store::cache::raise_pages_last_edited_ms(tx, &touched).await?;
        }
        self.hand_off_unheld_page_aliases(materializer).await?;
        let relinked = self.links_a_space_move_made_resolvable().await?;
        self.commit_with_engine_deltas().await?;
        // Commit succeeded: from here the Drop assert (below) is armed.
        // We must drain `pending` before this method returns, or the
        // assert will fire — which is exactly its job.
        self.committed = true;
        let drained = std::mem::take(&mut self.pending);
        let count = drained.len();
        self.note_local_edit(materializer, count);
        if !self.left_out.is_empty() {
            materializer.note_left_out(&self.left_out);
        }
        let ops: Vec<CommitOp<'_>> = drained.iter().map(PendingDispatch::commit_op).collect();
        materializer.dispatch_commit(&ops);
        for block_id in relinked {
            let task = crate::materializer::MaterializeTask::ReindexBlockLinks {
                block_id: block_id.into(),
            };
            if let Err(e) = materializer.try_enqueue_background(task) {
                tracing::warn!(error = %e, "failed to enqueue a link reindex after a space move");
            }
        }
        Ok(count)
    }

    /// The blocks holding a declined link that this commit made resolvable by
    /// moving a block to another space: source and target now share one. A
    /// declined link is read again only when its target is reindexed, and a
    /// `space` op reindexes no block, so the commit names them itself. Only the
    /// dispatched ops are read: a page create stamps `space` undispatched, and
    /// must not pay for this scan.
    async fn links_a_space_move_made_resolvable(&mut self) -> Result<Vec<String>, sqlx::Error> {
        let moves_a_block = self.pending.iter().any(|pending| {
            let record = pending.record();
            record.op_type == OpType::SetProperty.as_str()
                && serde_json::from_str::<serde_json::Value>(&record.payload)
                    .is_ok_and(|p| p["key"] == agaric_store::op::SPACE_PROPERTY_KEY)
        });
        match self.inner.as_mut() {
            Some(tx) if moves_a_block => {
                sqlx::query_scalar!(
                    r#"SELECT DISTINCT u.source_id AS "source_id!" FROM block_links_unresolved u
                         JOIN blocks s ON s.id = u.source_id
                         JOIN blocks t ON t.id = u.target_id
                        WHERE s.deleted_at IS NULL AND t.deleted_at IS NULL
                          AND s.space_id = t.space_id"#
                )
                .fetch_all(&mut ***tx)
                .await
            }
            _ => Ok(Vec::new()),
        }
    }

    /// Run [`project_unheld_page_alias_claims`] in this transaction when the
    /// queued ops remove an alias or purge a block.
    ///
    /// [`project_unheld_page_alias_claims`]: agaric_engine::loro::projection::project_unheld_page_alias_claims
    async fn hand_off_unheld_page_aliases(
        &mut self,
        materializer: &crate::materializer::Materializer,
    ) -> Result<(), sqlx::Error> {
        let drops_alias_rows = self
            .pending
            .iter()
            .map(PendingDispatch::record)
            .chain(&self.undispatched)
            .any(|record| {
                record.op_type == OpType::RemovePageAlias.as_str()
                    || record.op_type == OpType::PurgeBlock.as_str()
            });
        match self.inner.as_mut() {
            Some(tx) if drops_alias_rows => {
                agaric_engine::loro::projection::project_unheld_page_alias_claims(
                    tx,
                    &materializer.loro_state().registry,
                )
                .await
            }
            _ => Ok(()),
        }
    }

    /// Run the local-commit hook when this commit wrote ops (`dispatched` of
    /// them queued a dispatch) and does not follow a sync session.
    fn note_local_edit(&self, materializer: &crate::materializer::Materializer, dispatched: usize) {
        let wrote_ops = dispatched > 0 || !self.undispatched.is_empty();
        if wrote_ops && FOLLOWS_A_SYNC.try_with(|()| ()).is_err() {
            materializer.note_local_commit();
        }
    }

    /// Commit the transaction without firing any dispatches.
    ///
    /// Escape hatch for test fixtures and maintenance commands that
    /// don't participate in the materializer pipeline (e.g., direct
    /// SQLite PRAGMA writes, migration markers). Pending records are
    /// discarded silently.
    pub async fn commit_without_dispatch(mut self) -> Result<(), AppError> {
        self.commit_with_engine_deltas().await?;
        self.committed = true;
        self.pending.clear();
        Ok(())
    }

    /// Commit the transaction with the deltas of its engine writes.
    ///
    /// The engine-rollback checkpoints are detached WHILE the write lock is
    /// still held, and each engine's update since its checkpoint is
    /// saved in `loro_doc_delta` on this transaction. A failed save or commit
    /// rolls the transaction back and rewinds the in-place engine apply, so the
    /// engine never stays ahead of SQL; on success the ops stay.
    async fn commit_with_engine_deltas(&mut self) -> Result<(), AppError> {
        self.flush_creates().await?;
        let tx = self.take_inner();
        match self.revert.take() {
            Some(state) => {
                let pending = state.revert.detach();
                agaric_engine::loro::delta::commit_with_deltas(tx, &state.registry, pending).await
            }
            None => Ok(tx.commit().await?),
        }
    }

    /// Explicitly roll back the transaction and discard pending
    /// dispatches.
    ///
    /// Identical in effect to dropping the `CommandTx` without
    /// committing, but surfaces any rollback error to the caller.
    pub async fn rollback(mut self) -> Result<(), sqlx::Error> {
        self.pending.clear();
        // Explicit abort: rewind any in-place engine apply to its pre-tx
        // checkpoints (no-op when this tx was not rollback-armed).
        if let Some(state) = self.revert.take() {
            state.revert.detach().revert();
        }
        self.take_inner().rollback().await
    }

    /// Move the live `sqlx::Transaction` out of `self` so it can be
    /// committed or rolled back by value.
    ///
    /// Only the three consuming finalizers call this, and each calls it at
    /// most once, so `inner` is always `Some` here. After the call `inner`
    /// is `None`; the finalizer then drops `self`, and the [`Drop`] impl
    /// (which never touches `inner`) runs the debug-assert and finishes.
    fn take_inner(&mut self) -> agaric_store::db::WriteTx {
        self.inner
            .take()
            .expect("CommandTx inner transaction taken twice — finalizer called more than once")
    }

    /// Number of op records queued so far, dispatched or not: the ops one
    /// undo of this command reverts.
    #[must_use]
    pub fn pending_len(&self) -> usize {
        self.pending.len() + self.undispatched.len()
    }
}

impl Drop for CommandTx {
    /// Guard that the post-commit dispatch queue is never
    /// silently abandoned *after a successful commit*.
    ///
    /// Invariant: once `self.inner.commit()` has returned `Ok` (tracked by
    /// `self.committed`), every enqueued `PendingDispatch` must have been
    /// drained — either fired (`commit_and_dispatch`) or explicitly
    /// discarded (`commit_without_dispatch`). Both methods do exactly that
    /// immediately after the commit, so a `committed` `CommandTx` reaching
    /// `Drop` with a non-empty `pending` can only mean a *future* code path
    /// committed the inner transaction (e.g. via `DerefMut` +
    /// `inner.commit()`) and let the value drop without draining. That is
    /// The silent-missing-dispatch bug set out to make
    /// impossible; the assert turns it into a loud panic in every build.
    ///
    /// Why this is gated on `committed` rather than asserting
    /// `pending.is_empty()` unconditionally: many command sites
    /// (`create_blocks_batch_inner`, `restore_blocks_by_ids_inner`, …)
    /// `enqueue_background` and then run further fallible `await?` work
    /// before `commit_and_dispatch`. An error there drops the `CommandTx`
    /// with `pending` populated *by design* — the transaction rolls back
    /// and the queue is correctly discarded. Such a drop has
    /// `committed == false`, so it does not (and must not) trip the assert.
    /// A `tracing::debug!` now records that legitimate
    /// rollback-with-pending drop so the path is observable in dev logs.
    fn drop(&mut self) {
        assert!(
            !self.committed || self.pending.is_empty(),
            "CommandTx '{}' dropped with {} pending dispatches after a successful commit",
            self.label,
            self.pending.len(),
        );
        // Dev-time observability for the LEGITIMATE counterpart of the
        // assert above. When an enqueue-then-`await?`-then-`commit_and_dispatch`
        // command returns `Err` before committing, the `?` drops the
        // `CommandTx` with `committed == false && !pending.is_empty()` on
        // purpose — the inner transaction rolls back and the queued records are
        // correctly discarded, never dispatched. That is silent by design;
        // this `debug!` gives it a signal so the rollback-with-pending path is
        // traceable in dev logs without changing any behaviour.
        if !self.committed && !self.pending.is_empty() {
            tracing::debug!(
                label = %self.label,
                pending = self.pending.len(),
                "CommandTx rolled back (dropped uncommitted) with pending dispatches — discarding by design"
            );
        }
        // Engine-rollback panic/early-return net. The three finalizers
        // (`commit_and_dispatch` / `commit_without_dispatch` / `rollback`) all
        // `take()` `self.revert` before their work, so reaching `Drop` with it
        // still `Some` means the tx is aborting WITHOUT a finalizer — a
        // `?`-propagated error or a panic between `arm_engine_rollback` and the
        // finalizer. The inner `sqlx::Transaction`'s own `Drop` (below) rolls the
        // SQL back; here we rewind the in-place engine apply to match, so the
        // engine never stays ahead of the rolled-back SQL. `detach().revert()` is
        // sync and re-locks only already-released engine guards, so it
        // is safe from `Drop`, including during a panic unwind.
        if let Some(state) = self.revert.take() {
            state.revert.detach().revert();
        }
    }
}

impl std::ops::Deref for CommandTx {
    type Target = sqlx::Transaction<'static, Sqlite>;

    /// Deref to the live transaction. `inner` is `Some` for the entire
    /// span in which a `CommandTx` is usable — it only becomes `None`
    /// inside a consuming finalizer (`commit_*` / `rollback`), after which
    /// the value is gone and cannot be deref'd again. So this `expect`
    /// cannot fire through any sound use of the API.
    fn deref(&self) -> &Self::Target {
        self.inner
            .as_ref()
            .expect("CommandTx deref'd after its transaction was finalized")
    }
}

impl std::ops::DerefMut for CommandTx {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.inner
            .as_mut()
            .expect("CommandTx deref'd after its transaction was finalized")
    }
}

#[cfg(test)]
mod tests {
    //! Drop-time debug-assert coverage.
    //!
    //! These tests live in `command_tx.rs` rather than the `db::tests`
    //! block because they need to reach the module-private `committed` /
    //! `pending` fields to *synthesise* the post-commit-with-leftover-queue
    //! state. That state is unreachable through the public API — both
    //! commit methods drain `pending` the moment they set `committed` — so
    //! forcing it here is the only way to exercise the assert's failing arm.
    //! The happy-path / rollback / error-path behaviour the assert must
    //! NOT trip on is covered end-to-end by the `command_tx_*` tests in
    //! `db::tests`.
    use super::*;
    use agaric_store::op_log::OpRecord;
    use sqlx::sqlite::SqlitePoolOptions;

    fn fake_op_record() -> OpRecord {
        OpRecord {
            device_id: "DEV".to_string(),
            seq: 1,
            parent_seqs: None,
            hash: "0".repeat(64),
            op_type: "create_block".to_string(),
            payload: "{}".to_string(),
            created_at: 0,
            block_id: None,
        }
    }

    /// A bare in-memory SQLite pool — enough to open a real
    /// `BEGIN IMMEDIATE` transaction. No migrations needed: the Drop
    /// assert is about the in-memory `pending`/`committed` state, not any
    /// table.
    async fn bare_pool() -> SqlitePool {
        SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite pool should open")
    }

    /// The genuine bug class: the inner transaction was committed but the
    /// enqueued dispatches were never drained. Synthesised by committing
    /// `inner` and flipping `committed` by hand WITHOUT clearing `pending`
    /// (i.e. simulating a future refactor that commits via `DerefMut` and
    /// forgets to dispatch). The Drop assert must fire.
    #[tokio::test]
    #[should_panic(expected = "dropped with 1 pending dispatches after a successful commit")]
    async fn drop_after_commit_with_pending_trips_assert_654() {
        let pool = bare_pool().await;
        let mut tx = CommandTx::begin_immediate(&pool, "test_leaked_dispatch")
            .await
            .unwrap();
        tx.enqueue_background(fake_op_record());

        // Simulate the regression: commit the inner tx, mark committed, but
        // leave `pending` populated (the real commit methods would drain it
        // here). Dropping `tx` at end of scope must panic via the assert.
        tx.inner.take().unwrap().commit().await.unwrap();
        tx.committed = true;
        // `tx` drops here → Drop runs → assert! fires.
    }

    /// A successfully *and correctly* committed `CommandTx` (queue drained
    /// by `commit_and_dispatch`) must drop cleanly — no panic. This is the
    /// false-positive guard for the assert: the happy path stays silent.
    #[tokio::test]
    async fn drop_after_clean_commit_does_not_trip_assert_654() {
        use crate::materializer::Materializer;

        let pool = bare_pool().await;
        let materializer = Materializer::new(pool.clone());

        let mut tx = CommandTx::begin_immediate(&pool, "test_clean_commit")
            .await
            .unwrap();
        tx.enqueue_background(fake_op_record());
        assert_eq!(tx.pending_len(), 1, "enqueue should populate pending");

        // `commit_and_dispatch` consumes `tx`, commits, sets `committed`,
        // and drains `pending` to zero before the value drops — so the
        // Drop assert sees `committed == true && pending.is_empty()` and
        // stays silent.
        let dispatched = tx
            .commit_and_dispatch(&materializer)
            .await
            .expect("commit_and_dispatch should succeed");
        assert_eq!(dispatched, 1, "the enqueued record should have dispatched");
        // No panic on drop ⇒ test passes.
    }

    /// A commit that wrote ops is a local edit and runs the hook once,
    /// dispatched or not. A commit that wrote none does not, and neither does
    /// one made by the work that follows a sync session.
    #[tokio::test]
    async fn the_local_commit_hook_runs_for_a_commit_that_wrote_ops_6551() {
        use crate::materializer::Materializer;
        use std::sync::atomic::{AtomicUsize, Ordering};

        let pool = bare_pool().await;
        let materializer = Materializer::new(pool.clone());
        let hook_runs = Arc::new(AtomicUsize::new(0));
        materializer.on_local_commit({
            let hook_runs = Arc::clone(&hook_runs);
            move || {
                hook_runs.fetch_add(1, Ordering::SeqCst);
            }
        });
        let commit = async |queue: fn(&mut CommandTx)| {
            let mut tx = CommandTx::begin_immediate(&pool, "test_local_commit_hook")
                .await
                .unwrap();
            queue(&mut tx);
            tx.commit_and_dispatch(&materializer).await.unwrap();
            hook_runs.load(Ordering::SeqCst)
        };

        assert_eq!(commit(|_| {}).await, 0, "no op written");
        assert_eq!(
            commit(|tx| tx.enqueue_background(fake_op_record())).await,
            1,
            "a dispatched op"
        );
        assert_eq!(
            commit(|tx| tx.enqueue_without_dispatch(fake_op_record())).await,
            2,
            "an op written without a dispatch"
        );
        assert_eq!(
            following_a_sync(commit(|tx| tx.enqueue_background(fake_op_record()))).await,
            2,
            "a commit that follows a sync session"
        );
    }

    /// Only a move to another space makes a declined link resolvable, so no
    /// other property edit pays for the scan or reindexes a block.
    #[tokio::test]
    async fn only_a_space_move_names_the_declined_links_to_read_again() {
        let dir = tempfile::TempDir::new().unwrap();
        let pool = crate::db::init_pool(&dir.path().join("test.db"))
            .await
            .unwrap();
        for sql in [
            "INSERT INTO blocks (id, block_type, content) VALUES ('SPACE', 'page', 'Work')",
            "INSERT INTO spaces (id) VALUES ('SPACE')",
            "INSERT INTO blocks (id, block_type, content, space_id) \
             VALUES ('NOTE', 'content', 'see', 'SPACE'), ('TARGET', 'page', 'T', 'SPACE')",
            "INSERT INTO block_links_unresolved (source_id, target_id) VALUES ('NOTE', 'TARGET')",
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        let named_after_setting = async |key: &str| {
            let mut tx = CommandTx::begin_immediate(&pool, "test_relinked")
                .await
                .unwrap();
            tx.enqueue_background(OpRecord {
                op_type: OpType::SetProperty.as_str().to_owned(),
                payload: serde_json::json!({ "key": key }).to_string(),
                ..fake_op_record()
            });
            tx.links_a_space_move_made_resolvable().await.unwrap()
        };

        assert_eq!(named_after_setting("space").await, ["NOTE"]);
        assert!(named_after_setting("due_date").await.is_empty());
    }

    /// The LEGITIMATE rollback-with-pending path. A `CommandTx` that
    /// enqueues a dispatch and is then dropped WITHOUT committing (the
    /// enqueue-then-`await?`-then-commit `Err` shape) must drop cleanly —
    /// `committed == false`, so the Drop assert does not fire, the inner
    /// transaction rolls back, and the queued record is discarded by design
    /// (no dispatch, no panic). The `tracing::debug!` added in #1316 is a
    /// pure side-channel and does not change this behaviour; we assert the
    /// observable contract: drop is silent (no panic) and nothing was
    /// dispatched.
    #[tokio::test]
    async fn drop_uncommitted_with_pending_does_not_dispatch_or_panic_1316() {
        let pool = bare_pool().await;
        let mut tx = CommandTx::begin_immediate(&pool, "test_rollback_with_pending")
            .await
            .unwrap();
        tx.enqueue_background(fake_op_record());
        assert_eq!(tx.pending_len(), 1, "enqueue should populate pending");
        assert!(!tx.committed, "no commit method was called");

        // Drop without committing — simulates an `await?` returning `Err`
        // after the enqueue but before `commit_and_dispatch`. The inner
        // `sqlx::Transaction` rolls back via its own Drop; the pending queue
        // is discarded; no materializer is even involved, so no dispatch can
        // fire. The Drop debug-assert must NOT trip (committed == false).
        drop(tx);
        // Reaching here ⇒ no panic. The queued record was discarded, never
        // dispatched.
    }

    /// A DELETE that FAILS mid-transaction must roll back the ENTIRE
    /// `CommandTx` — including any op-log row appended earlier in the same
    /// transaction. This mirrors the real write-path command shape: append
    /// the op record, then mutate projected state; if that mutation errors
    /// the caller `?`-returns, the `CommandTx` drops uncommitted, and NOTHING
    /// (neither the op-log append nor the failed delete) may persist.
    ///
    /// The failure is induced with a `BEFORE DELETE` trigger that
    /// `RAISE(ABORT, …)` — a deterministic "delete fails" that does not
    /// depend on any particular production schema constraint (a poisoned
    /// transaction). We assert the op-log append is visible *inside* its own
    /// transaction (so the row genuinely reached the DB) and is *gone* after
    /// the rollback (so the append did not leak).
    #[tokio::test]
    async fn delete_failure_rolls_back_op_log_append() {
        use crate::db::init_pool;
        use tempfile::TempDir;

        const DEV: &str = "rollback-dev";
        const SEQ: i64 = 42;

        let dir = TempDir::new().unwrap();
        let pool = init_pool(&dir.path().join("test.db")).await.unwrap();

        // Arrange an undeletable row: any DELETE against it aborts.
        sqlx::query("CREATE TABLE undeletable (id INTEGER PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO undeletable (id) VALUES (1)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TRIGGER undeletable_guard BEFORE DELETE ON undeletable \
             BEGIN SELECT RAISE(ABORT, 'deletes forbidden'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        // Act: within ONE CommandTx, append an op-log row, then attempt the
        // forbidden delete. The `?` operator bubbles the delete error out of
        // the async block, dropping the CommandTx uncommitted — exactly what
        // a real command does when a projected-state write fails.
        let result: Result<(), AppError> = async {
            let mut tx = CommandTx::begin_immediate(&pool, "test_delete_rollback")
                .await
                .expect("begin");

            sqlx::query(
                "INSERT INTO op_log (seq, device_id, op_type, payload, created_at, hash) \
                 VALUES (?, ?, 'CreateBlock', '{}', '0', 'deadbeef')",
            )
            .bind(SEQ)
            .bind(DEV)
            .execute(&mut **tx)
            .await?;

            // The append IS visible inside its own still-open transaction:
            // the row really was written, so a later disappearance can only
            // be the rollback (not a silently-skipped insert).
            let in_tx: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = ? AND seq = ?")
                    .bind(DEV)
                    .bind(SEQ)
                    .fetch_one(&mut **tx)
                    .await?;
            assert_eq!(in_tx, 1, "op-log append must be visible within its own tx");

            // This delete aborts via the trigger; `?` returns Err and drops
            // `tx` WITHOUT committing.
            sqlx::query("DELETE FROM undeletable WHERE id = 1")
                .execute(&mut **tx)
                .await?;

            tx.commit_without_dispatch().await?;
            Ok(())
        }
        .await;

        assert!(
            result.is_err(),
            "the forbidden delete must surface an error, forcing rollback"
        );

        // Assert: the transaction rolled back, so the earlier op-log append
        // did NOT persist.
        let persisted: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = ? AND seq = ?")
                .bind(DEV)
                .bind(SEQ)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            persisted, 0,
            "a failed delete must roll back the op-log append (nothing persists)"
        );
    }
}
