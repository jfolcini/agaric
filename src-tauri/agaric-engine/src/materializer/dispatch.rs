//! Dispatch methods for routing ops to the appropriate materializer queues.

use super::coordinator::{
    INBOUND_REBUILD_DEBOUNCE, INBOUND_REBUILD_MAX_WAIT, InboundRebuildDebounce, Materializer,
};
use super::{ChangeDomain, CreateBlockHint, MaterializeTask, TagOpHint};
use agaric_core::error::AppError;
use agaric_store::op::{OpType, SPACE_PROPERTY_KEY};
use agaric_store::op_log::OpRecord;
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use tokio::sync::mpsc;
use tokio::time::Instant;

/// Shared shape of [`Materializer::fg_sender`] /
/// [`Materializer::bg_sender`].
///
/// The senders live in `OnceLock`s and are populated once during
/// construction. Reads are lock-free; the `shutdown_flag` short-circuit
/// preserves the prior `Channel("…queue closed")` error semantics so
/// callers (notably `try_enqueue_background`) keep behaving as before
/// The refactor.
fn sender_or_closed(
    cell: &std::sync::OnceLock<mpsc::Sender<MaterializeTask>>,
    is_shutdown: bool,
    closed_msg: &'static str,
) -> Result<mpsc::Sender<MaterializeTask>, AppError> {
    if is_shutdown {
        return Err(AppError::Channel(closed_msg.into()));
    }
    cell.get()
        .cloned()
        .ok_or_else(|| AppError::Channel(closed_msg.into()))
}

/// Fixed set of rebuild tasks enqueued after any `delete_block` /
/// `restore_block` / `purge_block` op, in their canonical order.
///
/// Exposed at module scope so tests can assert the exact sequence and so
/// `enqueue_full_cache_rebuild` has a single source of truth to iterate.
/// Adding a new block-referencing cache should only require appending to
/// this array — the three dispatch arms pick up the change automatically.
///
/// ## Ordering semantics
///
/// Each arm is enqueued in this order via `try_enqueue_background`, then
/// the background queue's `dedup_tasks` (`materializer/dedup.rs`) pass collapses
/// duplicate rebuild tasks across the *entire* drained batch — not just
/// adjacent ones (the per-key sets are allocated once before the loop, so
/// the first occurrence of each key wins and later duplicates anywhere in
/// the drain are dropped; e.g. two `delete_block` mutations in the same
/// drain only run each rebuild once). Relative order is preserved. The
/// materializer then processes the deduped batch FIFO, so the order
/// observed at the handler is the order shown here.
///
/// **The arms are *independent transactions*** — each rebuild owns its
/// own transaction, so a failure in arm `n` does not roll back arm
/// `n - 1`. They are not, however, *logically* independent: certain
/// rebuilds read columns or rows produced by others (e.g.
/// `RebuildAgendaCache` reads `blocks.page_id` populated by
/// `RebuildPageIds`; `RebuildTagsCache.usage_count` UNIONs
/// `block_tag_refs` populated by `RebuildBlockTagRefsCache`). Because
/// the materializer is intentionally eventually-consistent, running an
/// older snapshot of those inputs only delays convergence by one drain
/// — the next `delete_block` / `restore_block` / `purge_block` (or a
/// snapshot restore) re-enqueues the full set and the dependent reads
/// see the freshly-populated rows. The strictly dependency-correct
/// order is in `cache::rebuild_all_caches` (test-only); that
/// function is the canonical reference for which rebuild reads which
/// upstream column/table.
///
/// One pair cannot lean on that: a restore re-adds `block_tag_refs`
/// rows that only the same set's `RebuildTagsCache` would count. The set
/// is enqueued one task at a time and the consumer drains what has
/// arrived, so it can split across drains, where `dedup_tasks` cannot
/// reorder it (#6216). So `RebuildBlockTagRefsCache` comes first.
pub const FULL_CACHE_REBUILD_TASKS: [MaterializeTask; 9] = [
    // #6216: before `RebuildTagsCache`, whose `usage_count` counts these rows.
    MaterializeTask::RebuildBlockTagRefsCache,
    MaterializeTask::RebuildTagsCache,
    MaterializeTask::RebuildPagesCache,
    // #2042: the page-wide `pages_cache.{inbound_link_count,child_block_count}`
    // recompute used to run SYNCHRONOUSLY in the foreground command / apply tx
    // (`recompute_pages_cache_counts_for_pages`), holding the single-writer
    // lock for the whole descendant walk on a large-subtree delete / restore /
    // purge. It now runs here on the background queue instead. It MUST come
    // AFTER `RebuildPagesCache` (which re-inserts the page ROWS); the count
    // UPDATE only touches existing `pages_cache` rows, so a restored page needs
    // its row back first. `dedup_tasks` preserves enqueue order (global tasks
    // dedup by discriminant, first occurrence kept), so this ordering holds.
    MaterializeTask::RebuildPagesCacheCounts,
    MaterializeTask::RebuildAgendaCache,
    MaterializeTask::RebuildProjectedAgendaCache,
    MaterializeTask::RebuildTagInheritanceCache,
    MaterializeTask::RebuildPageIds,
    // SQL-review §H-2: the page-level link roll-up cache feeds
    // `list_page_links_inner`. Soft-delete / restore / purge cascades
    // can drop or re-introduce page edges (every block under the
    // deleted subtree had its `block_links` rows removed by the CASCADE
    // FK from migration 0061), so the per-page roll-up must run on the
    // same drain.
    MaterializeTask::RebuildPageLinkCache,
];

/// #2037 pt2 / #2934: the lifecycle rebuild set for a CONTENT block delete /
/// purge — [`FULL_CACHE_REBUILD_TASKS`] minus `RebuildPagesCache`
/// (#2037 pt2) and minus `RebuildTagInheritanceCache` (#2934).
///
/// `RebuildPagesCache` (`cache::rebuild_pages_cache`) only rebuilds
/// the page *rows* `(page_id, title)` from `block_type = 'page'` blocks and
/// deletes orphaned rows — the `inbound_link_count` / `child_block_count`
/// recompute was extracted out of it (#417) into the separate
/// `RebuildPagesCacheCounts` task. A CONTENT block's soft-delete or hard purge
/// cannot add, remove, or rename a `block_type = 'page'` row, so the O(pages)
/// row rebuild is pure waste for it. A RESTORE can: the #1884 ancestor-chain
/// walk brings back trashed ancestors, a page among them, and only this rebuild
/// re-inserts that page's row (#5295). So a restore always takes the full set.
/// So `RebuildPagesCache` is the one rebuild we can safely drop — but a content
/// block's lifecycle DOES change its owning page's counts, so
/// `RebuildPagesCacheCounts` is RETAINED below (#2042: it took over the
/// page-cache count recompute that used to run synchronously in the foreground
/// `maintain_pages_cache_counts_after_op` / `recompute_pages_cache_counts_for_pages`).
///
/// `RebuildTagsCache` is DELIBERATELY KEPT (this is the correction for the
/// #2172 review): although the `tags_cache` *rows* are keyed by
/// `block_type = 'tag'` blocks, its `usage_count` column counts the DISTINCT
/// *live* blocks referencing each tag via `block_tags` / `block_tag_refs`
/// (`DESIRED_TAGS_SQL`, `cache/tags.rs`) — and those reference sources are
/// overwhelmingly CONTENT blocks (inline `#tag` / `#[ULID]`). Deleting /
/// restoring / purging a content block that carries tags therefore changes
/// those tags' `usage_count`, and ONLY `RebuildTagsCache` recomputes it
/// (`RebuildBlockTagRefsCache` rebuilds the refs *table*, not the count).
/// Dropping it would leave `usage_count` stale until an unrelated page/tag
/// op or an `add_tag`/`remove_tag` healed it, breaking eventual consistency.
///
/// `RebuildTagInheritanceCache` is DROPPED for DELETE / PURGE (#2934 — the
/// extension of the #2669 class to lifecycle ops), but NOT for RESTORE. A local
/// `delete_block` / `purge_block` already maintains `block_tag_inherited`
/// SYNCHRONOUSLY, in the command transaction, scoped to exactly the affected
/// subtree: `tag_inheritance::remove_subtree_inherited` on delete and the
/// `block_cleanup::purge_subtree_tables` cascade on purge. Each reproduces the
/// whole-vault `rebuild_all` BYTE-FOR-BYTE for the op's scope — a deleted/purged
/// subtree removes exactly the inherited rows of blocks that can no longer
/// inherit (no surviving block inherits from within a removed subtree, so no
/// re-attribution is owed). So the vault-wide DELETE + recursive-CTE recompute
/// (under the `BEGIN IMMEDIATE` writer lock, on every delete/purge) was pure
/// O(vault) waste. Proven equivalent by
/// `{delete,purge}_content_subtree_inheritance_matches_full_rebuild_2934` in
/// `command_integration::conformance`.
///
/// Everything else in the full set is RETAINED, because a content block's
/// lifecycle DOES affect it:
///   * `RebuildTagsCache` — see the `usage_count` note above.
///   * `RebuildAgendaCache` / `RebuildProjectedAgendaCache` — a content
///     block can carry `due`/`scheduled`/`repeat` and appear in either
///     agenda projection.
///   * `RebuildPageIds` — for a purge only; see [`lifecycle_rebuild_tasks`].
///   * `RebuildBlockTagRefsCache` — inline `#[ULID]` refs in the (sub)tree
///     disappear / reappear.
///   * `RebuildPageLinkCache` — the page-level link roll-up changes when a
///     subtree's `block_links` rows are cascaded away / restored.
///   * `RebuildPagesCacheCounts` (#2042) — a content block's delete / restore /
///     purge changes its owning page's `child_block_count` and (via its
///     subtree's `block_links`) other pages' `inbound_link_count`. This is the
///     background replacement for the former synchronous foreground recompute.
///
/// This narrowing is applied ONLY when the dispatch site can prove the
/// block is `"content"` (see `lifecycle_rebuild_tasks`). For `"page"` /
/// `"tag"` / an unknown / absent hint the full set is kept — correctness
/// over the perf win when the scope is uncertain (a page block's delete DOES
/// change `pages_cache`).
const CONTENT_LIFECYCLE_REBUILD_TASKS: [MaterializeTask; 7] = [
    MaterializeTask::RebuildBlockTagRefsCache,
    MaterializeTask::RebuildTagsCache,
    // #2042: see the doc comment above — a content block's lifecycle changes
    // its owning page's counts, now recomputed on the background queue. Placed
    // right after `RebuildTagsCache` so this set stays exactly FULL minus
    // `RebuildPagesCache` and `RebuildTagInheritanceCache` with order preserved
    // (the `content_lifecycle_set_is_full_minus_pages_cache_and_tag_inheritance`
    // invariant).
    MaterializeTask::RebuildPagesCacheCounts,
    MaterializeTask::RebuildAgendaCache,
    MaterializeTask::RebuildProjectedAgendaCache,
    // #2934: `RebuildTagInheritanceCache` is DROPPED here — a DELETE / PURGE
    // command tx already maintains `block_tag_inherited` incrementally, scoped
    // to the affected subtree, provably equal to the full rebuild
    // (`remove_subtree_inherited` / the purge cascade). A restore takes the
    // full set, which keeps it.
    MaterializeTask::RebuildPageIds,
    MaterializeTask::RebuildPageLinkCache,
];

/// #2265 / #2667: the GLOBAL derived-cache rebuild set for an INBOUND sync
/// import — [`FULL_CACHE_REBUILD_TASKS`] minus `RebuildTagInheritanceCache`
/// (#2265) minus `RebuildBlockTagRefsCache` (#2667, now driven per-changed-
/// block — see below).
///
/// `apply_remote` → `import_and_project` refreshes `block_tag_inherited`
/// synchronously, scoped to exactly the subtrees whose tag edges or tree
/// position changed (`TagScope`, #2036), and itself falls back to the global
/// `rebuild_all` when the import diff cannot be resolved incrementally. The
/// cache is therefore already correct by the time the inbound fan-out is
/// enqueued; re-running the full-vault DELETE + recursive-CTE recompute here
/// (deltas arrive at typing cadence) would turn every remote keystroke back
/// into an O(vault) writer-lock rebuild and defeat the scoping.
///
/// ## #2667 — `block_tag_refs` narrowed per-changed-block (NOT in this set)
///
/// `RebuildBlockTagRefsCache` is EXCLUDED here and instead driven from the
/// exact `changed_blocks` set — one `ReindexBlockTagRefs` per block below a
/// threshold, a single full rebuild above it — by
/// [`inbound_sync_block_tag_refs_tasks`], the direct structural analog of the
/// #421 FTS narrowing ([`inbound_sync_fts_tasks`]) in the SAME function.
/// `block_tag_refs` is a purely per-block-content-derived cache: a block's
/// rows are the inline `#[ULID]` tag tokens in ITS OWN content, filtered to
/// live same-space tag blocks. `cache::push_desired_pairs` (the full
/// rebuild) is DESIGNED to be the union over live blocks of exactly what
/// `cache::reindex_block_tag_refs` computes per block (same `deleted_at IS
/// NULL`, tag-block, and source-space filters — pinned by #375/#678), so the
/// per-block fan-out over `changed_blocks` equals the full rebuild — and, by
/// construction, matches the local-edit path (which drives the identical
/// `reindex_block_tag_refs`). The one asymmetry is the transient
/// tag-space-propagation-gap edge (a tag whose own `space_id` is NULL but whose
/// page carries a space): there the per-block path yields a subset (never
/// extra rows), self-healing on any `FULL_CACHE_REBUILD_TASKS`. It carries no
/// move-staleness gap (a MOVE never changes a block's
/// own inline tokens — the local `MoveBlock` invalidation matrix touches
/// neither `block_tag_refs` nor its rebuild) and no cross-block aggregate
/// roll-up (unlike `page_link_cache`, which #627 proves a per-block
/// `ReindexBlockLinks` cannot narrow for cross-page moves). Purges need no
/// task at all: the `block_tag_refs` FKs are `ON DELETE CASCADE` on both
/// `source_id` and `tag_id` (migration 0034), so a purge removes the rows
/// synchronously — exactly why `inbound_sync_fts_tasks` also ignores
/// `purged_blocks`.
///
/// ## Why the OTHER seven stay global (#2667 — correctness over the perf win)
///
/// Everything else in the full set is RETAINED — no existing scoped helper
/// reproduces the global rebuild's effect from the block-id `changed_blocks`
/// set alone, and a wrong narrowing silently under-invalidates:
///   * `RebuildTagsCache` — `usage_count` aggregates `block_tags` ∪
///     `block_tag_refs` across CONTENT blocks; the only scoped variant
///     (`RefreshTagUsageCount { tag_id }`) needs tag ids `changed_blocks`
///     does not carry and cannot insert/rename tag ROWS.
///   * `RebuildPagesCache` / `RebuildPagesCacheCounts` — no per-block task
///     variant; the count recompute is a page-level aggregate.
///   * `RebuildAgendaCache` — no per-block scoped task exists (the
///     #2657/#2658/#2659 work refined move/tag invalidation, it did NOT add a
///     per-block agenda task).
///   * `RebuildProjectedAgendaCache` — its per-block task
///     (`UpdateProjectedAgendaBlock`, #5423) cannot follow a changed page's
///     `template` flip to the page's other blocks, which `changed_blocks`
///     does not name.
///   * `RebuildPageIds` — a moved subtree's DESCENDANTS need re-derivation;
///     the only scoped task (`SetBlockPageId`) is leaf-create-only and does
///     not walk descendants. This is how a moved subtree's descendants
///     converge on their new `page_id`.
///
/// Exact-membership invariant pinned by
/// `inbound_sync_set_is_full_minus_tag_inheritance_and_block_tag_refs`.
const INBOUND_SYNC_CACHE_REBUILD_TASKS: [MaterializeTask; 7] = [
    MaterializeTask::RebuildTagsCache,
    MaterializeTask::RebuildPagesCache,
    // Must stay AFTER `RebuildPagesCache` (count UPDATE only touches
    // existing `pages_cache` rows) — same ordering note as the full set.
    MaterializeTask::RebuildPagesCacheCounts,
    MaterializeTask::RebuildAgendaCache,
    MaterializeTask::RebuildProjectedAgendaCache,
    MaterializeTask::RebuildPageIds,
    MaterializeTask::RebuildPageLinkCache,
];

/// #2037 pt2 / #2934: pick the lifecycle (delete / restore / purge) rebuild set
/// for a block of the given `block_type_hint` and lifecycle `op_type`.
///
/// A DELETE / PURGE with a hint of exactly `Some("content")` narrows to
/// [`CONTENT_LIFECYCLE_REBUILD_TASKS`]. A RESTORE never narrows, because it can
/// bring back a trashed ancestor page (#5295). Every other hint —
/// `Some("page")`, `Some("tag")`, `Some(<unknown>)`, or `None` — keeps the full
/// [`FULL_CACHE_REBUILD_TASKS`], the correctness-preserving default.
///
/// Either set then loses `RebuildPageIds` unless the op
/// [`keeps_page_ids_rebuild`].
fn lifecycle_rebuild_tasks(
    op_type: &OpType,
    block_type_hint: Option<&str>,
) -> impl Iterator<Item = &'static MaterializeTask> {
    lifecycle_rebuild_set(
        !narrows_to_content_lifecycle(op_type, block_type_hint),
        keeps_page_ids_rebuild(op_type),
    )
}

/// The lifecycle rebuild set a burst fires: [`FULL_CACHE_REBUILD_TASKS`] when
/// it `needs_full`, else [`CONTENT_LIFECYCLE_REBUILD_TASKS`], and
/// `RebuildPageIds` only when it `needs_page_ids`. Shared by the inline set
/// and the debounced burst so the two cannot disagree.
fn lifecycle_rebuild_set(
    needs_full: bool,
    needs_page_ids: bool,
) -> impl Iterator<Item = &'static MaterializeTask> {
    let tasks: &'static [MaterializeTask] = if needs_full {
        &FULL_CACHE_REBUILD_TASKS
    } else {
        &CONTENT_LIFECYCLE_REBUILD_TASKS
    };
    tasks
        .iter()
        .filter(move |task| needs_page_ids || !matches!(task, MaterializeTask::RebuildPageIds))
}

/// Whether a lifecycle op keeps the vault-wide `RebuildPageIds`. `page_id` is
/// derived from `parent_id` and `block_type`, and `space_id` from the owning
/// page's; a soft delete or a restore writes none of the three and the
/// derivation has no `deleted_at` term, so the rebuild could only rewrite what
/// is already there (#6522, pinned by
/// `delete_then_restore_leaves_page_and_space_ids_at_the_full_rebuild_6522`).
/// A purge removes rows, which is not proven a no-op, so it keeps the rebuild.
fn keeps_page_ids_rebuild(op_type: &OpType) -> bool {
    matches!(op_type, OpType::PurgeBlock)
}

/// Whether a lifecycle op may take [`CONTENT_LIFECYCLE_REBUILD_TASKS`].
fn narrows_to_content_lifecycle(op_type: &OpType, block_type_hint: Option<&str>) -> bool {
    block_type_hint == Some("content") && !matches!(op_type, OpType::RestoreBlock)
}

/// #2935: `true` for the argument-less GLOBAL full-vault rebuild tasks that a
/// local lifecycle (`delete` / `restore` / `purge`) arm fans out — every
/// member of [`FULL_CACHE_REBUILD_TASKS`] (`CONTENT_LIFECYCLE_REBUILD_TASKS`
/// is a subset). These are the idempotent O(vault) recomputes routed through
/// the trailing debounce in [`Materializer::collect_fan_out`]. The
/// per-block TARGETED tasks a lifecycle arm also emits (`RemoveFtsBlock` /
/// `UpdateFtsBlock`, which carry a `block_id`) are NOT members, so they stay
/// enqueued inline.
///
/// Matched by [`std::mem::discriminant`] because `MaterializeTask` is not
/// `PartialEq`; every global rebuild variant is unit-like, so the
/// discriminant identifies it exactly.
fn is_global_lifecycle_rebuild(task: &MaterializeTask) -> bool {
    FULL_CACHE_REBUILD_TASKS
        .iter()
        .any(|global| std::mem::discriminant(global) == std::mem::discriminant(task))
}

/// #2037: property keys that drive `agenda_cache` irrespective of value type.
/// `template` is the page-level agenda carve-out in `DESIRED_AGENDA_SQL`. The
/// RESERVED column-backed keys `due_date`/`scheduled_date` (stored in
/// `blocks.due_date`/`blocks.scheduled_date`, written via `SetProperty` —
/// `set_due_date_inner`/`set_scheduled_date_inner`) are read by Source 3/4 of
/// `DESIRED_AGENDA_SQL` (`WHERE b.due_date IS NOT NULL` / `b.scheduled_date IS
/// NOT NULL`), so clearing them (value_date=None) MUST still rebuild — they
/// cannot be caught by the payload's `value_date`. `due`/`scheduled` are the
/// non-reserved date-property aliases (date value caught via `value_date`, but
/// kept here so the value-cleared case is covered too). A date-VALUED property
/// of ANY key also drives it (a `property:<key>` source where `value_date IS NOT
/// NULL`); that is checked separately via the payload's `value_date`.
const AGENDA_PROPERTY_KEYS: [&str; 5] =
    ["template", "due", "scheduled", "due_date", "scheduled_date"];

/// #2037: property keys that drive `projected_agenda_cache` — the recurrence
/// keys (`cache/projected_agenda.rs` joins `key = 'repeat'` and reads
/// `repeat-until`/`repeat-count`/`repeat-seq`), the `due`/`scheduled` date
/// columns a repeating block projects from (reserved `due_date`/`scheduled_date`
/// → `blocks.due_date`/`scheduled_date`, read by `WHERE b.due_date IS NOT NULL
/// OR b.scheduled_date IS NOT NULL`), the reserved `todo_state` (the
/// `todo_state != 'DONE'` filter drops a repeating block from the projection
/// when it is completed), and the `template` carve-out.
///
/// #5423: each of these refreshes only the op's own block
/// (`UpdateProjectedAgendaBlock`), except `template`, which re-scopes every
/// block on the page and so keeps the full `RebuildProjectedAgendaCache`.
const PROJECTED_AGENDA_PROPERTY_KEYS: [&str; 10] = [
    "repeat",
    "repeat-until",
    "repeat-count",
    "repeat-seq",
    "template",
    "due",
    "scheduled",
    "due_date",
    "scheduled_date",
    "todo_state",
];

/// #2037: minimal payload view for `set_property` / `delete_property` dispatch
/// narrowing. `delete_property` keeps its removed value under `prior`, which this
/// view does not read, so `value_date` is `None` there.
#[derive(serde::Deserialize)]
struct PropertyOpHint {
    block_id: agaric_core::ulid::BlockId,
    key: String,
    #[serde(default)]
    value_date: Option<String>,
}

/// #5841: minimal payload view for `set_property_def` dispatch narrowing.
#[derive(serde::Deserialize)]
struct PropertyDefOpHint {
    def: Option<DefTypeHint>,
    prior: Option<DefTypeHint>,
}

/// The one field of a definition [`PropertyDefOpHint`] reads.
#[derive(serde::Deserialize)]
struct DefTypeHint {
    value_type: String,
}

/// #421: inbound-sync FTS-reindex strategy threshold. When an inbound sync
/// message changes at most this many blocks, FTS is reindexed per-block via
/// `UpdateFtsBlock` (targeted, O(changed)); above it, a single chunked full
/// `RebuildFtsIndex` is enqueued instead (the snapshot/boot re-sync case,
/// which can change ~every block).
///
/// This is a **queue-safety** bound, not a measured perf crossover: each
/// `UpdateFtsBlock` is one task in the bounded background channel
/// ([`super::BACKGROUND_CAPACITY`] = 1024), and `enqueue_inbound_sync_rebuilds`
/// uses the non-blocking `try_enqueue_background` (drops on a full channel).
/// Capping the per-block fan-out at a quarter of the channel leaves headroom
/// for the `FULL_CACHE_REBUILD_TASKS` fan-out enqueued alongside and for
/// concurrent foreground/background work, so a large import falls back to the
/// single-task rebuild rather than risking saturation drops.
const SYNC_FTS_PER_BLOCK_MAX: usize = super::BACKGROUND_CAPACITY / 4;

/// #421: choose the FTS-reindex task(s) for an inbound-sync import that
/// changed `changed_blocks`. Pure (no queue/IO) so the strategy is unit
/// testable: empty set → no FTS work; small set → one targeted
/// `UpdateFtsBlock` per block; large set → a single full `RebuildFtsIndex`
/// (see [`SYNC_FTS_PER_BLOCK_MAX`] for why the large case falls back).
fn inbound_sync_fts_tasks(changed_blocks: &[agaric_core::ulid::BlockId]) -> Vec<MaterializeTask> {
    if changed_blocks.is_empty() {
        Vec::new()
    } else if changed_blocks.len() > SYNC_FTS_PER_BLOCK_MAX {
        vec![MaterializeTask::RebuildFtsIndex]
    } else {
        changed_blocks
            .iter()
            .map(|block_id| MaterializeTask::UpdateFtsBlock {
                block_id: Arc::from(block_id.as_str()),
            })
            .collect()
    }
}

/// #2667: inbound-sync `block_tag_refs`-reindex strategy threshold. Same
/// queue-safety bound and rationale as the #421 FTS threshold
/// ([`SYNC_FTS_PER_BLOCK_MAX`]) — NOT a measured perf crossover: each
/// `ReindexBlockTagRefs` is one task in the bounded background channel, and
/// [`Materializer::enqueue_inbound_sync_rebuilds`] enqueues it non-blocking
/// (`try_enqueue_background`, shed-safe: `ReindexBlockTagRefs` IS persisted to
/// `materializer_retry_queue`, so a saturation drop self-heals via the
/// sweeper). Deliberately aliased to the FTS bound because the SAME
/// `changed_blocks` set drives all three per-block fan-outs in one call
/// (FTS, this, and `block_links` since #4293, plus `ReindexFtsReferences` for
/// a changed page, tag or block-ref target): gating them on one threshold
/// makes a large import cross into single-task territory for all of them at
/// once. Below it the per-block fan-out is at most four tasks a block, so a
/// near-threshold import of reference targets can fill the channel; each of
/// the four leaves a retry row when shed.
const SYNC_BLOCK_TAG_REFS_PER_BLOCK_MAX: usize = SYNC_FTS_PER_BLOCK_MAX;

/// #2667: choose the `block_tag_refs`-reindex task(s) for an inbound-sync
/// import that changed `changed_blocks`. The direct structural analog of the
/// #421 [`inbound_sync_fts_tasks`]: empty set → no work; small set → one
/// targeted `ReindexBlockTagRefs` per block (O(changed)); large set → a single
/// full `RebuildBlockTagRefsCache` (snapshot/boot re-sync — see
/// [`SYNC_BLOCK_TAG_REFS_PER_BLOCK_MAX`] for the queue-safety fallback).
///
/// Pure (no queue/IO) so the strategy is unit-testable. Correctness: a block's
/// `block_tag_refs` rows derive ONLY from its own content's inline `#[ULID]`
/// tokens (filtered to live same-space tag blocks); the full rebuild
/// (`cache::push_desired_pairs`) is by design the union over live blocks of
/// exactly what `cache::reindex_block_tag_refs` computes per block, so the
/// per-block fan-out over `changed_blocks` equals the full rebuild (and matches
/// the local-edit reindex path; proven by the `#2667` equivalence integration
/// tests), modulo the transient tag-space-propagation-gap subset noted on
/// [`inbound_sync_block_tag_refs_tasks`]. `purged_blocks` is intentionally
/// ignored: the `block_tag_refs` FKs `ON DELETE CASCADE` (migration 0034)
/// remove a purged block's / purged tag's rows synchronously — same reason
/// [`inbound_sync_fts_tasks`] ignores it.
fn inbound_sync_block_tag_refs_tasks(
    changed_blocks: &[agaric_core::ulid::BlockId],
) -> Vec<MaterializeTask> {
    if changed_blocks.is_empty() {
        Vec::new()
    } else if changed_blocks.len() > SYNC_BLOCK_TAG_REFS_PER_BLOCK_MAX {
        vec![MaterializeTask::RebuildBlockTagRefsCache]
    } else {
        changed_blocks
            .iter()
            .map(|block_id| MaterializeTask::ReindexBlockTagRefs {
                block_id: Arc::from(block_id.as_str()),
            })
            .collect()
    }
}

/// A changed block whose text another block's FTS row embeds.
struct ChangedRefTarget {
    id: String,
    block_type: String,
}

/// #4293: the third per-block fan-out shares the budget
/// [`SYNC_BLOCK_TAG_REFS_PER_BLOCK_MAX`] documents; above this size all three
/// collapse to one task each.
pub const SYNC_BLOCK_LINKS_PER_BLOCK_MAX: usize = SYNC_FTS_PER_BLOCK_MAX;

/// #4293: choose the `block_links`-reindex task(s) for an inbound-sync import
/// that changed `changed_blocks`. The inbound Loro path projects block content
/// but never re-derives the link table (`projection.rs` says the caller must
/// run `cache::reindex_*` afterwards, and nothing did), so a peer creating the
/// page a local block links to left that `[[ULID]]` dead until something local
/// touched one of the two blocks. `ReindexBlockLinks` runs both halves: the
/// block's own edges, and `resolve_referrers_of` for everyone waiting on it.
///
/// Same threshold as the siblings, different fallback: there is no vault-wide
/// `block_links` rebuild (`RebuildPageLinkCache` folds the table, it does not
/// re-derive it), so above the threshold this is ONE `ReindexBlockLinksBatch`
/// carrying every id. Per block inline, a snapshot import would either shed
/// all but `BACKGROUND_CAPACITY` tasks into one retry-row INSERT each on the
/// two-connection write pool (which times out and drops them), or — with
/// blocking sends — park the session inside its own dispatch timeout and drop
/// the tail with nothing persisted. One task, one blocking send, and the loop
/// runs in the consumer.
fn inbound_sync_block_links_tasks(
    changed_blocks: &[agaric_core::ulid::BlockId],
) -> Vec<MaterializeTask> {
    if changed_blocks.is_empty() {
        Vec::new()
    } else if changed_blocks.len() > SYNC_BLOCK_LINKS_PER_BLOCK_MAX {
        vec![MaterializeTask::ReindexBlockLinksBatch {
            block_ids: changed_blocks
                .iter()
                .map(|block_id| Arc::from(block_id.as_str()))
                .collect(),
        }]
    } else {
        changed_blocks
            .iter()
            .map(|block_id| MaterializeTask::ReindexBlockLinks {
                block_id: Arc::from(block_id.as_str()),
            })
            .collect()
    }
}

/// #5241: the blocks among `changed_blocks` whose text other blocks' FTS
/// rows embed, with their `block_type`: every page and tag, and a
/// content block that a `block_links` or `block_links_unresolved` row
/// targets, for its first line (#6277 B3). A content block nothing
/// references is skipped: its reindex would find no referrer, and each
/// one takes a slot in the bounded queue that a shed task never gets back.
async fn changed_ref_targets<'e, E>(
    executor: E,
    changed_blocks: &[agaric_core::ulid::BlockId],
) -> Result<Vec<ChangedRefTarget>, AppError>
where
    E: sqlx::SqliteExecutor<'e>,
{
    let ids: Vec<&str> = changed_blocks
        .iter()
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    let ids_json = serde_json::to_string(&ids)?;
    Ok(sqlx::query_as!(
        ChangedRefTarget,
        "SELECT id, block_type FROM blocks b \
         WHERE id IN (SELECT value FROM json_each(?)) \
           AND (block_type IN ('page', 'tag') \
                OR EXISTS (SELECT 1 FROM block_links WHERE target_id = b.id) \
                OR EXISTS (SELECT 1 FROM block_links_unresolved WHERE target_id = b.id))",
        ids_json,
    )
    .fetch_all(executor)
    .await?)
}

/// The tasks an inbound sync owes over the blocks it changed, beside the
/// debounced [`INBOUND_SYNC_CACHE_REBUILD_TASKS`]: the one selection the live
/// fan-out enqueues ([`Materializer::enqueue_inbound_sync_rebuilds`]) and the
/// projection persists ([`seed_inbound_sync_rebuilds_tx`]), so the two name
/// the same set when they are given the same blocks. The boot inbox replay
/// gives them different ones: each import seeds over its own blocks and one
/// fan-out covers their union (`recovery/sync_inbox.rs`).
///
/// FTS is not in `FULL_CACHE_REBUILD_TASKS` (local edits reindex per-block
/// via `UpdateFtsBlock`), so it is driven from `changed_blocks`
/// ([`inbound_sync_fts_tasks`], #421), as are `block_tag_refs`
/// ([`inbound_sync_block_tag_refs_tasks`], #2667) and `block_links`
/// ([`inbound_sync_block_links_tasks`], #4293).
///
/// #5241: a renamed page or tag arrives as a changed block, and the FTS rows
/// of the blocks referencing it still carry its old name (`strip.rs`
/// substitutes titles at index time), as do the rows of the blocks whose
/// `((ULID))` names an edited block (#6277 B3). A local edit enqueues
/// `ReindexFtsReferences` from the `EditBlock` arm; this does for sync. Above
/// the threshold the full `RebuildFtsIndex` re-resolves every reference
/// anyway. A purge-only import has nothing to look up, so it skips the read
/// (the debounce tests arm with one under paused time, where a pool acquire
/// times out).
///
/// #6209: a changed tag may have changed space, and the blocks naming it are
/// not in `changed_blocks`, so the whole `block_tag_refs` table is
/// re-derived, as the local `space` arm does.
async fn inbound_sync_changed_tasks<'e, E>(
    executor: E,
    changed_blocks: &[agaric_core::ulid::BlockId],
) -> Result<Vec<MaterializeTask>, AppError>
where
    E: sqlx::SqliteExecutor<'e>,
{
    let mut tasks = inbound_sync_fts_tasks(changed_blocks);
    let mut a_tag_changed = false;
    if !changed_blocks.is_empty() && changed_blocks.len() <= SYNC_FTS_PER_BLOCK_MAX {
        for row in changed_ref_targets(executor, changed_blocks).await? {
            a_tag_changed |= row.block_type == "tag";
            tasks.push(MaterializeTask::ReindexFtsReferences {
                block_id: Arc::from(row.id),
            });
        }
    }
    if a_tag_changed {
        tasks.push(MaterializeTask::RebuildBlockTagRefsCache);
    } else {
        tasks.extend(inbound_sync_block_tag_refs_tasks(changed_blocks));
    }
    tasks.extend(inbound_sync_block_links_tasks(changed_blocks));
    Ok(tasks)
}

/// Persist the rebuilds an inbound sync owes, in the transaction that commits
/// its projection (or its purge sweep), so a kill before the in-memory fan-out
/// ([`Materializer::enqueue_inbound_sync_rebuilds`]) runs does not lose them:
/// the sweeper runs the seeded rows, and boot the rebuilds whose
/// [`Derivation`](agaric_store::derivations::Derivation) record is gone.
/// Nothing changed and nothing purged seeds nothing.
///
/// Accepted gap: a task of the same block and kind that read its state before
/// this commit and succeeds after it deletes the row seeded here, as it does a
/// shed row (`clear_on_success` keys on block and kind; the seed is `ON
/// CONFLICT DO NOTHING`). A kill before this import's own fan-out runs then
/// loses that rebuild until the next change touches it. The window is that
/// task's wait in the queue and its run, plus the debounce for a global one.
///
/// # Errors
/// Returns [`AppError`] if a statement fails, or if the fan-out selects a
/// task that has no durable form.
pub async fn seed_inbound_sync_rebuilds_tx(
    conn: &mut sqlx::SqliteConnection,
    changed_blocks: &[agaric_core::ulid::BlockId],
    purged_blocks: &[agaric_core::ulid::BlockId],
) -> Result<(), AppError> {
    use agaric_store::derivations::{Derivation, forget};

    if changed_blocks.is_empty() && purged_blocks.is_empty() {
        return Ok(());
    }
    let changed_tasks = inbound_sync_changed_tasks(&mut *conn, changed_blocks).await?;
    let mut rows = Vec::new();
    for task in INBOUND_SYNC_CACHE_REBUILD_TASKS
        .iter()
        .chain(&changed_tasks)
    {
        match task {
            MaterializeTask::RebuildFtsIndex => forget(&mut *conn, Derivation::FtsStrip).await?,
            // The batch is not vault-wide, so it never records the marker
            // again and the next boot re-derives every link once. One row per
            // id instead would be re-enqueued by each sweep while the batch
            // is still running.
            MaterializeTask::ReindexBlockLinksBatch { .. } => {
                forget(&mut *conn, Derivation::LinkTokens).await?;
            }
            _ => rows.push(
                super::retry_queue::RetryKind::from_task(task).ok_or_else(|| {
                    AppError::Internal(format!("inbound sync rebuild {task:?} has no retry row"))
                })?,
            ),
        }
    }
    super::retry_queue::seed_obligations_tx(
        conn,
        &rows,
        super::retry_queue::SEED_INBOUND_SYNC_LAST_ERROR,
    )
    .await?;
    Ok(())
}

impl Materializer {
    pub(super) fn fg_sender(&self) -> Result<mpsc::Sender<MaterializeTask>, AppError> {
        sender_or_closed(
            &self.fg_tx,
            self.shutdown_flag.load(Ordering::Acquire),
            "foreground queue closed",
        )
    }

    pub(super) fn bg_sender(&self) -> Result<mpsc::Sender<MaterializeTask>, AppError> {
        sender_or_closed(
            &self.bg_tx,
            self.shutdown_flag.load(Ordering::Acquire),
            "background queue closed",
        )
    }

    pub fn dispatch_background(&self, record: &OpRecord) -> Result<(), AppError> {
        self.enqueue_background_tasks(record, None, None)
    }

    /// Tell the change feed what `ops` can have staled (#6545). Called after
    /// their tasks are enqueued: the feed's emitter settles the queue before
    /// it takes what is recorded, so a recorded op's tasks must already be
    /// in the queue.
    fn record_changes(&self, ops: &[CommitOp<'_>]) {
        self.change_feed.record(ops.iter().map(|op| {
            (
                domains_for_op(op.record, op.block_type),
                op.record.block_id.as_deref(),
            )
        }));
    }

    /// Dispatch background cache rebuild tasks for `record`, logging a `warn`
    /// on failure instead of propagating the error.
    ///
    /// Centralises the 17+ identical call sites across `commands/**` that all
    /// fire-and-forget background work after a successful op-log append. The
    /// convention is deliberate: background task enqueue failures (queue
    /// closed, serialization failure) should not unwind the command handler
    /// because the op itself has already been durably written to the op log.
    /// Callers that need propagation should use [`Self::dispatch_background`]
    /// directly.
    pub fn dispatch_background_or_warn(&self, record: &OpRecord) {
        if let Err(e) = self.dispatch_background(record) {
            tracing::warn!(
                op_type = %record.op_type,
                seq = record.seq,
                device_id = %record.device_id,
                error = %e,
                "failed to dispatch background cache task"
            );
        }
    }

    /// Enqueue the full cache-rebuild fan-out that every block-structure
    /// mutation (`delete_block` / `restore_block` / `purge_block`) triggers.
    ///
    /// Any of these ops can invalidate every block-referencing cache
    /// simultaneously, so the three dispatch arms enqueue an identical set
    /// of rebuild tasks. Centralising the list here means adding a future
    /// cache only requires one edit, not three, and the materializer's
    /// dedup layer collapses duplicates across consecutive mutations.
    ///
    /// Order is fixed by [`FULL_CACHE_REBUILD_TASKS`] so tests can assert
    /// the exact sequence against `BackgroundQueue::inspect()` / metrics.
    ///
    /// Production dispatch now reads
    /// [`FULL_CACHE_REBUILD_TASKS`] directly from
    /// [`invalidations_for_op`] instead of round-tripping through this
    /// method, so the helper survives only as a test affordance for
    /// `enqueue_full_cache_rebuild_*` cases in `materializer::tests`.
    /// `#[cfg(test)]`-gated to keep release builds free of dead-code
    /// warnings.
    #[cfg(test)]
    pub(super) fn enqueue_full_cache_rebuild(&self) -> Result<(), AppError> {
        for task in FULL_CACHE_REBUILD_TASKS {
            self.try_enqueue_background(task.clone())?;
        }
        Ok(())
    }

    /// Enqueue the read-path derived-cache + FTS rebuild fan-out after an
    /// Inbound sync import (#4).
    ///
    /// The loro-sync receiver (`sync_protocol::loro_sync::apply_remote`)
    /// writes each changed block's per-block SQL projection — core columns,
    /// properties incl. the reserved hot-path columns, and direct tag edges —
    /// and synchronously rebuilds `block_tag_inherited`. But the read-path
    /// derived caches (`tags_cache`, `pages_cache`, `agenda_cache`,
    /// projected-agenda, `page_id`, `block_tag_refs`, the page-link roll-up)
    /// and the FTS index are NOT refreshed by that per-block projection, so a
    /// remote tag/property/content change would silently diverge in those
    /// caches until the next local mutation or snapshot restore. This enqueues
    /// a global rebuild of each via the background queue — eventually
    /// consistent + deduped — mirroring the fan-out a local block-structure
    /// mutation triggers (`INBOUND_SYNC_CACHE_REBUILD_TASKS`, the lifecycle
    /// set minus the tag-inheritance rebuild — see below) plus targeted FTS
    /// reindexing.
    ///
    /// ## #2265 — no `RebuildTagInheritanceCache` in this fan-out
    ///
    /// `RebuildTagInheritanceCache` (a full-vault DELETE + recursive-CTE
    /// recompute under the `BEGIN IMMEDIATE` writer lock) is deliberately
    /// EXCLUDED (`INBOUND_SYNC_CACHE_REBUILD_TASKS`): `apply_remote` →
    /// `import_and_project` already refreshed `block_tag_inherited`
    /// synchronously before this fan-out runs, scoped to exactly the
    /// subtrees whose tag edges or tree position changed (`TagScope`,
    /// #2036) and falling back to the global `rebuild_all` itself when the
    /// import diff could not be resolved incrementally. Re-enqueueing the
    /// global rebuild here (deltas arrive at typing cadence) would defeat
    /// that scoping on every inbound message. Local delete / restore /
    /// purge lifecycle paths keep it via `FULL_CACHE_REBUILD_TASKS`.
    ///
    /// ## #2264 — complete-no-op short-circuit
    ///
    /// A redelivered / echoed payload that changed nothing (`changed_blocks`
    /// AND `purged_blocks` both empty) projected nothing to SQL, so every
    /// cache is already consistent — return without enqueueing anything.
    /// A purge-only call (`changed_blocks` empty, `purged_blocks` not: the
    /// sweep that ends a pull session, #5712) MUST still fan out: the sweep
    /// removed rows from the base tables, and the aggregate caches
    /// (`tags_cache.usage_count`, `pages_cache` counts, page links, …) only
    /// converge through the debounced global rebuilds.
    /// #2667: the per-changed-block `block_tag_refs` path below correctly
    /// enqueues NOTHING for a purge-only call (`changed_blocks` empty) —
    /// the `block_tag_refs` FKs `ON DELETE CASCADE` (migration 0034) already
    /// removed the purged block's / purged tag's rows synchronously, so no
    /// rebuild is owed (same reason the FTS path enqueues nothing here).
    ///
    /// Non-fatal by convention at the call site: a queue-closed / serialization
    /// error must not unwind the sync session (the per-block projection has
    /// already committed), so the orchestrator logs and continues.
    ///
    /// ## The durable copy
    ///
    /// Everything enqueued here lives in memory. The sync paths' projection
    /// persisted the same selection in its own transaction
    /// ([`seed_inbound_sync_rebuilds_tx`]), so a kill, or an error, before
    /// these tasks run leaves them to the retry sweeper and to boot. The gauge
    /// is raised here by the rows that seed wrote, before anything is
    /// enqueued, so each task's success clears its row at once
    /// (`clear_on_success`) and the sweeper does not run it a second time.
    /// The boot inbox replay is the exception: imports that each seeded
    /// per-block rows can add up to a union over `SYNC_FTS_PER_BLOCK_MAX`,
    /// whose fan-out enqueues the full rebuilds instead, so the sweeper runs
    /// those per-block rows afterwards, which is redundant and correct. A
    /// caller that seeded nothing leaves the gauge high until the sweeper's
    /// next recount, which costs a 0-row DELETE per success.
    ///
    /// ## Queue-saturation safety (#483 M1)
    ///
    /// Two tasks here have no retry row (`RetryKind::from_task` returns
    /// `None`), so the normal `try_enqueue_background` shed path
    /// would silently lose them on a full queue: `RebuildFtsIndex`, the
    /// large-import fallback of `inbound_sync_fts_tasks`, and
    /// `ReindexBlockLinksBatch`, the large-import fallback of
    /// `inbound_sync_block_links_tasks` (#4293). For those two only we use the
    /// blocking `enqueue_background(..).await`, which back-pressures the
    /// caller rather than dropping the task — one slot's wait each. The
    /// per-block tasks remain non-blocking (`try_enqueue_background`) — they
    /// can be shed because the consumer retry path handles them.
    pub async fn enqueue_inbound_sync_rebuilds(
        &self,
        changed_blocks: &[agaric_core::ulid::BlockId],
        purged_blocks: &[agaric_core::ulid::BlockId],
    ) -> Result<(), AppError> {
        // #2264: nothing changed, nothing purged → nothing to rebuild.
        if changed_blocks.is_empty() && purged_blocks.is_empty() {
            return Ok(());
        }
        // #2291: instead of fanning out the global full-vault rebuilds on
        // EVERY inbound drain (an O(vault) scan each, per import), ARM a
        // trailing debounce. The driver loop fires the identical
        // `INBOUND_SYNC_CACHE_REBUILD_TASKS` set exactly once after a burst
        // settles (bounded by max-wait). Each of those tasks is
        // argument-less and reads current SQL state, so one fire covers
        // every coalesced import. The per-changed-block tasks below are not
        // debounced: they are enqueued here per import.
        //
        // The gauge rises by the rows the projection seeded for each set
        // before that set is enqueued ("The durable copy" above).
        self.metrics
            .note_retry_rows_inserted(INBOUND_SYNC_CACHE_REBUILD_TASKS.len() as u64);
        self.arm_inbound_rebuild_debounce();
        let tasks = inbound_sync_changed_tasks(&self.reader_pool, changed_blocks).await?;
        let seeded = tasks
            .iter()
            .filter(|task| super::retry_queue::RetryKind::from_task(task).is_some())
            .count();
        self.metrics.note_retry_rows_inserted(seeded as u64);
        for task in tasks {
            match task {
                // #483 M1: neither has a retry row, so a shed would lose it.
                MaterializeTask::RebuildFtsIndex
                | MaterializeTask::ReindexBlockLinksBatch { .. } => {
                    self.enqueue_background(task).await?;
                }
                _ => {
                    self.try_enqueue_background(task)?;
                }
            }
        }
        Ok(())
    }

    /// #2291: arm the inbound-sync cache-rebuild trailing debounce instead
    /// of fanning out the global rebuilds inline.
    ///
    /// Records the request time (extending the trailing quiet-window) and,
    /// on the FIRST arm of an otherwise-idle burst, the burst start
    /// (anchoring the max-wait cap), then wakes the debounce loop. The loop
    /// fires [`INBOUND_SYNC_CACHE_REBUILD_TASKS`] exactly once after the
    /// burst settles (or `INBOUND_REBUILD_MAX_WAIT` elapses). The lock is
    /// held only for the three field writes — never across an `.await`.
    fn arm_inbound_rebuild_debounce(&self) {
        let now = Instant::now();
        {
            let mut st = self
                .inbound_rebuild_debounce
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            st.last_request = Some(now);
            st.seq = st.seq.wrapping_add(1);
            if !st.armed {
                st.armed = true;
                st.first_request = Some(now);
            }
        }
        // `notify_one` stores a permit if the loop is not currently parked
        // in `notified()`, so a wake is never lost against a racing loop
        // iteration.
        self.inbound_rebuild_debounce.notify.notify_one();
    }

    /// #2291: enqueue the global inbound-sync cache rebuilds — the exact
    /// same set/order and `try_enqueue_background` path the pre-debounce
    /// inline fan-out used. Called once per settled burst by
    /// [`Self::inbound_rebuild_debounce_loop`].
    ///
    /// Runs from a spawned loop with no caller to propagate to, so an
    /// enqueue error (only reachable as a `Channel` closed at shutdown) is
    /// warned rather than returned; every task is argument-less and
    /// idempotent, so a missed fire self-heals on the next inbound sync or
    /// local edit.
    fn fire_inbound_rebuild_fanout(&self) {
        for task in INBOUND_SYNC_CACHE_REBUILD_TASKS {
            if let Err(e) = self.try_enqueue_background(task.clone()) {
                tracing::warn!(
                    error = %e,
                    "failed to enqueue inbound-sync cache rebuild (debounce fire)"
                );
            }
        }
    }

    /// #2935: arm the LOCAL-lifecycle cache-rebuild trailing debounce instead
    /// of fanning out the argument-less global rebuild set inline. Mirrors
    /// [`Self::arm_inbound_rebuild_debounce`].
    ///
    /// `needs_full` is OR-accumulated across the coalesced burst: a content
    /// delete / purge can narrow to `CONTENT_LIFECYCLE_REBUILD_TASKS`, but if
    /// ANY op in the burst needs the full set (a restore, or a page / tag /
    /// unknown / absent hint) the single fire escalates to
    /// `FULL_CACHE_REBUILD_TASKS` — the union is always correctness-safe.
    /// `needs_page_ids` accumulates the same way: one purge in the burst keeps
    /// `RebuildPageIds` in the fire.
    /// The lock is held only for the field writes — never across an `.await`.
    fn arm_lifecycle_rebuild_debounce(&self, needs_full: bool, needs_page_ids: bool) {
        let now = Instant::now();
        {
            let mut st = self
                .lifecycle_rebuild_debounce
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            st.last_request = Some(now);
            st.seq = st.seq.wrapping_add(1);
            st.needs_full |= needs_full;
            st.needs_page_ids |= needs_page_ids;
            if !st.armed {
                st.armed = true;
                st.first_request = Some(now);
            }
        }
        self.lifecycle_rebuild_debounce.notify.notify_one();
    }

    /// #2935 / #2934: enqueue the local-lifecycle global cache-rebuild set the
    /// pre-debounce inline `enqueue_background_tasks` path used:
    /// `FULL_CACHE_REBUILD_TASKS` when the burst `needs_full`, else
    /// `CONTENT_LIFECYCLE_REBUILD_TASKS` (a pure content delete / purge burst),
    /// with `RebuildPageIds` only when the burst `needs_page_ids`.
    ///
    /// Runs from a spawned loop / a flush with no caller to propagate to, so an
    /// enqueue error (only reachable as a `Channel` closed at shutdown) is warned
    /// rather than returned; every task is argument-less and idempotent, so a
    /// missed fire self-heals on the next lifecycle op or inbound sync
    /// (`RebuildPageIds` on the next purge, inbound sync or daily backstop).
    fn enqueue_lifecycle_rebuild_set(&self, needs_full: bool, needs_page_ids: bool) {
        for task in lifecycle_rebuild_set(needs_full, needs_page_ids) {
            if let Err(e) = self.try_enqueue_background(task.clone()) {
                tracing::warn!(
                    error = %e,
                    "failed to enqueue local-lifecycle cache rebuild (debounce fire)"
                );
            }
        }
    }

    /// #2935: fan-out fired once per settled burst by
    /// [`Self::lifecycle_rebuild_debounce_loop`]. Reads the accumulated
    /// `needs_full` / `needs_page_ids` (the loop disarms + resets them
    /// afterwards) and enqueues the matching set.
    fn fire_lifecycle_rebuild_fanout(&self) {
        let (needs_full, needs_page_ids) = {
            let st = self
                .lifecycle_rebuild_debounce
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            (st.needs_full, st.needs_page_ids)
        };
        self.enqueue_lifecycle_rebuild_set(needs_full, needs_page_ids);
    }

    /// #2935: synchronously fire any pending LOCAL-lifecycle rebuild fan-out
    /// and disarm, so a preceding `delete` / `restore` / `purge` is fully
    /// materialized by the time an explicit [`Self::flush_background`] drain
    /// returns — preserving the inline pre-#2935 semantics that
    /// cache-assertion call sites (and the existing lifecycle cache /
    /// fan-out-count tests) rely on. Disarms + captures the set flags under the
    /// lock first, then enqueues; a no-op when nothing is armed. A redundant
    /// later loop-fire is harmless (idempotent + batch-deduped). Called from
    /// [`Self::flush_background`], which awaits the drain barrier immediately
    /// after.
    pub(super) fn fire_pending_lifecycle_rebuild(&self) {
        let (was_armed, needs_full, needs_page_ids) = {
            let mut st = self
                .lifecycle_rebuild_debounce
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let flags = (st.armed, st.needs_full, st.needs_page_ids);
            st.armed = false;
            st.first_request = None;
            st.last_request = None;
            st.needs_full = false;
            st.needs_page_ids = false;
            flags
        };
        if was_armed {
            self.enqueue_lifecycle_rebuild_set(needs_full, needs_page_ids);
        }
    }

    /// #2291: trailing-debounce driver for the inbound-sync cache-rebuild
    /// fan-out. Spawned once from [`Self::build`]; runs until
    /// [`Self::shutdown_flag`] is set.
    ///
    /// Each iteration snapshots the armed instants under the state
    /// `std::sync::Mutex` (dropped BEFORE any `.await`), then either:
    ///   - parks on `notify` when idle (nothing armed);
    ///   - fires the global rebuilds and disarms when the deadline has
    ///     passed; or
    ///   - sleeps until the deadline, racing a fresh arm (`notify`) so a
    ///     newer request recomputes the deadline on the next iteration.
    ///
    /// `fire_at = min(last_request + DEBOUNCE, first_request + MAX_WAIT)`:
    /// the trailing quiet-period, hard-capped by the max-wait measured from
    /// the burst start so a sustained sub-`DEBOUNCE` stream can never starve
    /// the fan-out.
    ///
    /// Time is [`tokio::time::Instant`] throughout (not `std::time`) so the
    /// whole debounce honours `tokio::time::pause()` / `advance()` under
    /// test; in production its `now()` is the same monotonic clock.
    ///
    /// Shutdown tradeoff: a rebuild still pending in the debounce window
    /// (≤ `DEBOUNCE + MAX_WAIT` ≈ 2.3s) when the process dies is DROPPED, not
    /// persisted. Production never calls `shutdown()` — it exits abruptly
    /// (see lib.rs's "abrupt exit is correct" philosophy + the Loro snapshot
    /// persist on `RunEvent::Exit`) — so this is really "process death in the
    /// window". The gap is pre-existing (tasks already in the bg channel are
    /// equally lost on abrupt exit); the debounce only WIDENS it from
    /// queue-drain-ms to ≤2.3s. It re-converges on the next inbound sync
    /// carrying a NON-EMPTY changeset, or the next local edit touching the
    /// cache. CAVEAT: an empty echo re-sync hits the #2264 short-circuit in
    /// `enqueue_inbound_sync_rebuilds` and does NOT re-arm, so a read-only
    /// device that only ever receives empty echoes would stay stale until a
    /// non-empty delta arrives. Accepted for a sub-2s deferred, idempotent
    /// full rebuild rather than paying retry-queue persistence.
    pub(super) async fn inbound_rebuild_debounce_loop(mat: Materializer) {
        let debounce = Arc::clone(&mat.inbound_rebuild_debounce);
        Self::rebuild_debounce_loop(mat, debounce, Materializer::fire_inbound_rebuild_fanout).await;
    }

    /// #2935: trailing-debounce driver for the LOCAL lifecycle
    /// (`delete` / `restore` / `purge`) global cache-rebuild fan-out. Thin
    /// wrapper over [`Self::rebuild_debounce_loop`] bound to the
    /// `lifecycle_rebuild_debounce` instance and its FULL-vs-CONTENT fire.
    /// Spawned once from [`Self::build`]. The shutdown / process-death
    /// tradeoff documented on [`Self::inbound_rebuild_debounce_loop`] applies
    /// verbatim; a lifecycle rebuild still pending in the window on process
    /// death re-converges on the next lifecycle op or inbound sync
    /// (`RebuildPageIds` on the next purge, inbound sync or daily backstop).
    pub(super) async fn lifecycle_rebuild_debounce_loop(mat: Materializer) {
        let debounce = Arc::clone(&mat.lifecycle_rebuild_debounce);
        Self::rebuild_debounce_loop(mat, debounce, Materializer::fire_lifecycle_rebuild_fanout)
            .await;
    }

    /// #2291 / #2935: shared trailing-debounce driver over one
    /// [`InboundRebuildDebounce`] instance. `fire` is the instance-specific
    /// fan-out (which fixed rebuild set to enqueue); the trailing-window /
    /// max-wait timing, the exact-`seq` ABA disarm guard, and the
    /// park-on-idle behaviour are identical for both instances, so they live
    /// here once. Each iteration snapshots the armed instants under the state
    /// `std::sync::Mutex` (dropped BEFORE any `.await`), then either parks on
    /// `notify` when idle, fires + disarms when the deadline has passed, or
    /// sleeps until the deadline racing a fresh arm.
    async fn rebuild_debounce_loop(
        mat: Materializer,
        debounce: Arc<InboundRebuildDebounce>,
        fire: fn(&Materializer),
    ) {
        loop {
            if mat.shutdown_flag.load(Ordering::Acquire) {
                break;
            }
            // Snapshot the armed instants under the lock, then DROP it
            // before any `.await` (never hold the state Mutex across await).
            let snapshot = {
                let st = debounce
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if st.armed {
                    Some((
                        st.first_request
                            .expect("armed debounce always has a first_request"),
                        st.last_request
                            .expect("armed debounce always has a last_request"),
                        st.seq,
                    ))
                } else {
                    None
                }
            };
            let Some((first, last, snap_seq)) = snapshot else {
                // Idle: park until an arm wakes us.
                debounce.notify.notified().await;
                continue;
            };
            let fire_at = std::cmp::min(
                last + INBOUND_REBUILD_DEBOUNCE,
                first + INBOUND_REBUILD_MAX_WAIT,
            );
            if Instant::now() >= fire_at {
                fire(&mat);
                #[cfg(test)]
                debounce.fanout_fires.fetch_add(1, Ordering::Relaxed);
                // Disarm — but only if no newer arm landed between our
                // snapshot and now. Compare the monotonic `seq` (exact, and
                // robust to two arms sharing a timestamp — see `DebounceState`)
                // rather than the `last_request` `Instant`. If it advanced, a
                // request arrived after the snapshot: re-anchor a fresh window
                // at that newer request (so max-wait is measured from it, not
                // the just-fired burst) and loop so it still fires.
                let mut st = debounce
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if st.seq == snap_seq {
                    st.armed = false;
                    st.first_request = None;
                    st.last_request = None;
                    // #2935: reset the local-lifecycle set-selection
                    // accumulators on disarm (always `false` / unused for the
                    // inbound instance, whose fire set is fixed). A newer arm
                    // (seq changed) keeps its own accumulated values.
                    st.needs_full = false;
                    st.needs_page_ids = false;
                } else {
                    st.first_request = st.last_request;
                }
                drop(st);
                // #6545: the change feed holds a lifecycle op's event until
                // the lifecycle instance's fire, rather than forcing it from
                // its settle. The inbound-sync instance wakes it too, which
                // costs the feed one pass over an empty set.
                mat.change_feed.wake();
            } else {
                // Wait out the remaining window; wake early on a fresh arm
                // so the next iteration recomputes `fire_at`.
                tokio::select! {
                    () = tokio::time::sleep_until(fire_at) => {}
                    () = debounce.notify.notified() => {}
                }
            }
        }
    }

    /// #5251: disarm the inbound-sync rebuild debounce and, if it was armed,
    /// enqueue its fan-out now. Mirrors `fire_pending_lifecycle_rebuild`.
    pub fn fire_pending_inbound_rebuild(&self) {
        let was_armed = {
            let mut st = self
                .inbound_rebuild_debounce
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let was_armed = st.armed;
            st.armed = false;
            st.first_request = None;
            st.last_request = None;
            was_armed
        };
        if was_armed {
            self.fire_inbound_rebuild_fanout();
            // Wake the loop so it re-reads the disarmed state instead of
            // firing the same fan-out again when its window elapses.
            self.inbound_rebuild_debounce.notify.notify_one();
        }
    }

    /// #5251: fire the pending inbound-sync rebuild fan-out and wait for the
    /// background queue to drain, so a caller can tell views that the caches
    /// a sync session left stale (`page_id`, `page_link_cache`, …) are
    /// current. The debounce itself keeps coalescing a burst of imports; this
    /// only ends the window early for a session that is done.
    pub async fn flush_inbound_rebuilds(&self) -> Result<(), AppError> {
        self.fire_pending_inbound_rebuild();
        self.flush_background().await
    }

    /// #2291 test-only: [`Self::flush_inbound_rebuilds`] for debounce-agnostic
    /// cache tests (which enqueue an inbound rebuild then assert the resulting
    /// global cache state), so they stay deterministic without waiting out
    /// the real-time trailing window.
    #[cfg(test)]
    pub(super) async fn flush_inbound_rebuild_debounce(&self) {
        // Surface a drain failure here (not as a confusing downstream
        // cache-count assertion) — this is a test-only helper.
        self.flush_inbound_rebuilds()
            .await
            .expect("flush_background in flush_inbound_rebuild_debounce");
    }

    /// Enqueue a foreground `ApplyOp` and the matching background fan-out
    /// for `record`, ensuring the bg tasks land **after** ApplyOp has
    /// drained.
    ///
    /// The fg and bg queues have independent consumers, so naively
    /// enqueueing bg right after fg let the bg consumer pull e.g.
    /// `RebuildTagsCache` and execute it against pre-`CreateBlock` state.
    /// Awaiting `flush_foreground` (which appends a Barrier and blocks
    /// until the consumer signals it) gates the bg enqueue on ApplyOp
    /// completion, so every bg task runs against fully-committed `blocks`
    /// rows. The extra round-trip is fine in practice because
    /// `dispatch_op` is only used by test code and one snapshot-transfer
    /// helper — production paths use `dispatch_background_or_warn` after
    /// the command handler has already committed the op itself.
    pub async fn dispatch_op(&self, record: &OpRecord) -> Result<(), AppError> {
        self.enqueue_foreground(MaterializeTask::ApplyOp(Arc::new(record.clone())))
            .await?;
        self.flush_foreground().await?;
        self.enqueue_background_tasks(record, None, None)
    }

    /// Enqueue the background fan-out for `record`, one task at a time.
    fn enqueue_background_tasks(
        &self,
        record: &OpRecord,
        block_type_hint: Option<&str>,
        move_same_page: Option<bool>,
    ) -> Result<(), AppError> {
        let mut tasks = Vec::new();
        self.collect_fan_out(record, block_type_hint, move_same_page, &mut tasks)?;
        for task in tasks {
            self.try_enqueue_background(task)?;
        }
        Ok(())
    }

    /// Dispatch the background fan-out of every op one commit wrote.
    ///
    /// A commit of one op enqueues its tasks one at a time, as
    /// [`Self::dispatch_background`] does, which leaves the ordinary write's
    /// queue depth and high-water mark as they were. A commit of several sends them as
    /// one [`MaterializeTask::CommitFanOut`]: enqueued singly, a batch command
    /// at its cap offers the channel several times its capacity before the
    /// consumer has run, and the surplus is shed to the retry queue, where it
    /// waits out the sweeper's minute with the blocks missing from search and
    /// the agenda.
    ///
    /// A failure is logged and not returned, as in
    /// [`Self::dispatch_background_or_warn`]: the ops have committed.
    pub fn dispatch_commit(&self, ops: &[CommitOp<'_>]) {
        let mut tasks = Vec::new();
        for op in ops {
            let collected =
                self.collect_fan_out(op.record, op.block_type, op.move_same_page, &mut tasks);
            if let Err(e) = collected {
                tracing::warn!(
                    op_type = %op.record.op_type,
                    seq = op.record.seq,
                    device_id = %op.record.device_id,
                    error = %e,
                    "failed to dispatch background cache task"
                );
            }
        }
        let enqueued = if ops.len() == 1 {
            tasks
                .into_iter()
                .try_for_each(|task| self.try_enqueue_background(task).map(drop))
        } else if tasks.is_empty() {
            Ok(())
        } else {
            self.try_enqueue_background(MaterializeTask::CommitFanOut(tasks))
                .map(drop)
        };
        if let Err(e) = enqueued {
            tracing::warn!(error = %e, "failed to enqueue a commit's background cache tasks");
        }
        self.record_changes(ops);
    }

    /// Push the tasks `record` enqueues now onto `tasks`, in enqueue order.
    ///
    /// The per-op-type → required-task matrix lives in
    /// [`invalidations_for_op`] as a focused, side-effect-free function
    /// returning `Vec<MaterializeTask>` so tests can pin "every op of
    /// kind X invalidates cache Y" without driving the full materializer.
    /// This adds the two parts that read `&self`: the lifecycle debounce
    /// below, and the metric-conditional `FtsOptimize` for `edit_block`,
    /// pushed last so it lands after every other `edit_block` task.
    ///
    /// #2935: a LOCAL `delete` / `restore` / `purge` fans out the
    /// argument-less global full-vault rebuild set
    /// (`lifecycle_rebuild_tasks`); a burst of such ops landing across
    /// separate background-queue drains re-ran the WHOLE set once per op (the
    /// batch dedup only collapses duplicates within a single drain). Those
    /// global rebuilds are instead routed through a trailing debounce
    /// (mirroring the inbound #2291 path) so a burst collapses to a single
    /// fire, while the per-block TARGETED FTS task (`RemoveFtsBlock` /
    /// `UpdateFtsBlock`) the same arm emits stays enqueued INLINE — it is
    /// per-block, not an idempotent O(vault) recompute, and must land
    /// immediately.
    fn collect_fan_out(
        &self,
        record: &OpRecord,
        block_type_hint: Option<&str>,
        move_same_page: Option<bool>,
        tasks: &mut Vec<MaterializeTask>,
    ) -> Result<(), AppError> {
        // The op, when it is a local lifecycle one. Binding it here leaves the
        // burst flags below no unparsed case to choose a default for.
        let lifecycle_op = OpType::from_str(&record.op_type).ok().filter(|op| {
            matches!(
                op,
                OpType::DeleteBlock | OpType::RestoreBlock | OpType::PurgeBlock
            )
        });
        let mut arm_lifecycle = false;
        for task in invalidations_for_op(record, block_type_hint, move_same_page)? {
            if lifecycle_op.is_some() && is_global_lifecycle_rebuild(&task) {
                // Defer the global rebuild to the trailing debounce; every
                // member of the set is armed by the flags below.
                arm_lifecycle = true;
                continue;
            }
            tasks.push(task);
        }
        if let (true, Some(op)) = (arm_lifecycle, &lifecycle_op) {
            self.arm_lifecycle_rebuild_debounce(
                !narrows_to_content_lifecycle(op, block_type_hint),
                keeps_page_ids_rebuild(op),
            );
        }
        if record.op_type == "edit_block" && self.count_edit_toward_fts_optimize() {
            tasks.push(MaterializeTask::FtsOptimize);
        }
        Ok(())
    }

    /// Count one `edit_block` toward the FTS-optimize threshold and say
    /// whether it crossed it, in which case the caller enqueues
    /// [`MaterializeTask::FtsOptimize`].
    fn count_edit_toward_fts_optimize(&self) -> bool {
        let edits = self
            .metrics
            .fts_edits_since_optimize
            .fetch_add(1, Ordering::Relaxed)
            + 1;
        // Millis since epoch fits in u64 for millions of years; saturate on overflow.
        let now_ms = u64::try_from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
        )
        .unwrap_or(u64::MAX);
        let last_ms = self.metrics.fts_last_optimize_ms.load(Ordering::Relaxed);
        let elapsed_ms = now_ms.saturating_sub(last_ms);
        let block_count = self.metrics.cached_block_count.load(Ordering::Relaxed);
        let threshold = std::cmp::max(500, block_count / 10_000);
        let due = (edits >= threshold || elapsed_ms >= 3_600_000)
            && self
                .metrics
                .fts_edits_since_optimize
                .compare_exchange(edits, 0, Ordering::AcqRel, Ordering::Relaxed)
                .is_ok();
        if due {
            self.metrics
                .fts_last_optimize_ms
                .store(now_ms, Ordering::Relaxed);
            self.refresh_block_count_cache();
        }
        due
    }
}

/// One op of a commit, with what its command proved about it: the block's
/// type for an edit or a lifecycle op, and whether a move kept its page
/// ([`move_same_page_hint`]). `None` keeps the full rebuild set.
pub struct CommitOp<'a> {
    pub record: &'a OpRecord,
    pub block_type: Option<&'a str>,
    pub move_same_page: Option<bool>,
}

/// #3886 — compute the `move_same_page` hint a LOCAL move command may claim,
/// from the moved root's `page_id` read BEFORE and AFTER the in-tx rederive.
///
/// This is the SOLE producer of `Some(true)` for `invalidations_for_op`'s
/// `MoveBlock` arm, and it deliberately demands MORE than "the page did not
/// change". The skip it unlocks drops `RebuildPageLinkCache`, and the
/// `page_link_cache` roll-up key is NOT `page_id` — it is
/// `COALESCE(page_id, parent_id, id)` (`cache/page_links.rs`). When `page_id`
/// IS NULL the key falls back to `parent_id`, so a reparent INSIDE a page-less
/// subtree keeps `page_id` NULL throughout — `old == new`, legitimately "the
/// same page" — while the roll-up key moves from the OLD parent to the new
/// one, stranding a row under the old key and leaving none under the new one.
/// #3842's stale-key recompute does not reach it either: that is driven from
/// `SetBlockPageId`, which never fires when `page_id` does not change
/// (NULL → NULL). The two are genuinely disjoint — #3842 covers "the page
/// changed and the key was wrong", this covers "the page did not change and
/// the key still moved".
///
/// So `Some(true)` additionally requires the unchanged page to be a REAL page.
/// A page-less move falls back to the conservative set, which is also correct
/// for the other two gated rebuilds (`RebuildPagesCache` /
/// `RebuildProjectedAgendaCache`) — a broader rebuild is never stale — and
/// #2700's optimisation is preserved for the overwhelmingly common case of
/// content that lives on a page.
///
/// #4200 — and `Some(true)` additionally requires that the move did NOT SWEEP
/// the block into a tombstone cohort. Since #4112 the move apply ends in
/// `sweep_move_under_tombstoned_ancestor` (agaric-engine
/// `apply/sql_only.rs`): a move that lands a LIVE block under a TOMBSTONED
/// ancestor stamps that block and its whole subtree with the ancestor's
/// `deleted_at`, in-tx. That is a delete in everything but the op type, and the
/// caches this skip drops are precisely the ones that count only LIVE rows —
/// `DESIRED_TAGS_SQL` joins `blocks blk … WHERE blk.deleted_at IS NULL` for
/// both halves of `usage_count` (`agaric-store/src/cache/tags.rs`) and the
/// `page_link_cache` roll-up filters `sb.deleted_at IS NULL`
/// (`cache/page_links.rs`). A swept move must therefore take the conservative
/// set even when its `page_id` never moved: the sweep also doubles as a repair
/// pass for a pre-existing invisible orphan, and THAT shape can be a
/// same-parent reorder, where every page-derived comparison is legitimately
/// "unchanged".
///
/// The caller proves it by reading the moved block's `deleted_at` back after
/// the in-tx apply (`commands/blocks/move_ops.rs`); `validate_move_in_tx` has
/// already proven the subject was live going in, so a non-NULL stamp coming out
/// can only be the sweep.
///
/// Kept here, next to the arm that consumes it, rather than inline at the
/// command site: the condition is a property of the SKIP, not of the move, and
/// a future reader widening the skip has to walk past this doc to do it.
pub fn move_same_page_hint(
    old_page_id: Option<&str>,
    new_page_id: Option<&str>,
    swept_into_tombstone: bool,
) -> bool {
    old_page_id == new_page_id && old_page_id.is_some() && !swept_into_tombstone
}

/// Pure mapping from an [`OpRecord`] (and optional `block_type_hint`
/// for `edit_block`, `move_same_page` for `move_block`) to the ordered
/// list of background [`MaterializeTask`]s that should be enqueued for it.
///
/// #2700: `move_same_page` is consulted ONLY by the `MoveBlock` arm. It is
/// `Some(true)` when the LOCAL move command proved the block's `page_id` is
/// unchanged by the reparent AND names a REAL page (a same-parent sibling
/// reorder or a same-page indent — the command compares the moved block's
/// `page_id` before/after the in-tx rederive and feeds the pair to
/// [`move_same_page_hint`], which is the only producer of `Some(true)`; see
/// there for why a page-LESS move must not take the fast path, #3886, and
/// `commands/blocks/move_ops.rs` for the call site). In that case the three
/// `page_id`-derived rebuilds (`RebuildPagesCache`, `RebuildPageLinkCache`,
/// `RebuildProjectedAgendaCache`) are pure waste and are skipped. `None` (every
/// non-move path, and — crucially — remote replay / inbound-sync / boot, which
/// never carry the hint) or `Some(false)` (a proven cross-page reparent) keeps
/// the full conservative set. `RebuildAgendaCache` (#2657) is NOT gated on this
/// hint — it stays enqueued on a same-page move (out of #2700 scope; a
/// correct-but-broader rebuild is never stale).
///
/// #4200: `RebuildTagsCache` is ALSO gated on this hint, in the opposite
/// direction — it is enqueued whenever `Some(true)` is not claimed. A move that
/// trips #4112's `sweep_move_under_tombstoned_ancestor` tombstones a subtree,
/// and `tags_cache.usage_count` counts only live holders; see the arm for the
/// full argument and [`move_same_page_hint`] for why the producer refuses
/// `Some(true)` after a sweep.
///
/// Lifted out of the former imperative match in
/// [`Materializer::enqueue_background_tasks`] so the per-op-type cache
/// invalidation matrix is auditable and testable as data. Adding a new
/// op type or changing which caches an existing op invalidates is a
/// single arm edit here, with a matching pinning test next to the
/// existing ones in `mod tests` below.
///
/// #1260: `record.op_type` is parsed once into the typed [`OpType`]
/// (via [`FromStr`], as `reverse::compute_reverse` and `apply_op_tx`
/// already do) and the dispatch matches the enum **exhaustively, with no
/// catch-all `_` arm**. This is the consumer the no-`#[non_exhaustive]`
/// invariant on [`OpType`] exists for (op.rs §27): adding a new op
/// variant now fails to compile here until its invalidations are
/// declared, rather than silently degrading to a runtime warning and
/// dropped cache invalidations. Ops that legitimately fan out nothing
/// (`add_attachment` / `delete_attachment` / `rename_attachment`) are
/// explicit empty arms.
///
/// The function is side-effect-free with two carve-outs: a string that
/// does **not** parse to any [`OpType`] (a corrupt/forward-version
/// `op_log` row, not a known variant) emits a `tracing::warn!` and
/// returns no tasks (preserving the prior unknown-op behaviour), and the
/// arms that read their payload propagate JSON parse failures via `?`. The
/// metric-driven FTS-optimize threshold for `edit_block` is **not**
/// captured here — it depends on `&Materializer` state, and
/// [`Materializer::collect_fan_out`] pushes that task after the returned
/// vec.
pub fn invalidations_for_op(
    record: &OpRecord,
    block_type_hint: Option<&str>,
    move_same_page: Option<bool>,
) -> Result<Vec<MaterializeTask>, AppError> {
    let mut tasks: Vec<MaterializeTask> = Vec::new();
    // #1260: parse the raw `op_type` string once into the typed enum and
    // match exhaustively below. A string that does not correspond to any
    // known variant (corrupt or forward-version row) keeps the prior
    // warn-and-drop behaviour rather than aborting the dispatch loop.
    let Ok(op_type) = OpType::from_str(&record.op_type) else {
        tracing::warn!(
            op_type = %record.op_type,
            device_id = %record.device_id,
            seq = record.seq,
            "unknown op_type in dispatch_op"
        );
        return Ok(tasks);
    };
    match op_type {
        OpType::CreateBlock => push_create_block_invalidations(record, &mut tasks)?,
        OpType::EditBlock => push_edit_block_invalidations(record, block_type_hint, &mut tasks)?,
        OpType::DeleteBlock | OpType::PurgeBlock => {
            push_block_removal_invalidations(record, &op_type, block_type_hint, &mut tasks)
        }
        OpType::RestoreBlock => {
            push_restore_block_invalidations(record, block_type_hint, &mut tasks)
        }
        OpType::AddTag | OpType::RemoveTag => {
            push_tag_op_invalidations(record, &op_type, &mut tasks)
        }
        OpType::SetProperty | OpType::DeleteProperty => {
            push_property_op_invalidations(record, &op_type, &mut tasks)
        }
        OpType::MoveBlock => push_move_block_invalidations(move_same_page, &mut tasks),
        // #1260: attachment ops fan out no cache invalidations. These are
        // explicit empty arms (not a catch-all) so the no-`#[non_exhaustive]`
        // OpType invariant holds: a future variant must be handled here or
        // the build fails. `rename_attachment` previously fell into the
        // removed `other` catch-all — also a no-op, so behaviour is
        // unchanged; it is now an intentional empty arm rather than an
        // accidental silent drop.
        OpType::AddAttachment | OpType::DeleteAttachment | OpType::RenameAttachment => {}
        // `page_aliases` feeds no cache: every reader queries it directly.
        OpType::AddPageAlias | OpType::RemovePageAlias => {}
        OpType::SetPropertyDef => push_property_def_invalidations(record, &mut tasks)?,
        // #5841: `agenda_cache.source` names the key a date came from, and
        // these ops move dates between keys.
        OpType::RenamePropertyKey | OpType::RewriteProperties => {
            tasks.push(MaterializeTask::RebuildAgendaCache);
        }
        // A select value feeds no cache.
        OpType::RenamePropertyOption => {}
    }
    Ok(tasks)
}

/// Every domain: what an op this build cannot read may have staled.
const ALL_DOMAINS: &[ChangeDomain] = &[
    ChangeDomain::Structure,
    ChangeDomain::Properties,
    ChangeDomain::PropertyDefs,
    ChangeDomain::Names,
    ChangeDomain::Attachments,
];

/// The frontend cache groups `record` can stale (#6545), for the change feed.
///
/// Matched exhaustively like [`invalidations_for_op`], so a new op type names
/// its domains before it compiles. `block_type_hint` is the block's type where
/// the command proved it, as in [`CommitOp`]; a create reads its own payload.
/// A page or tag block carries a name, so an op on one, or on a block of
/// unknown type, also changes `Names`.
pub(super) fn domains_for_op(
    record: &OpRecord,
    block_type_hint: Option<&str>,
) -> &'static [ChangeDomain] {
    use ChangeDomain::{Attachments, Names, Properties, PropertyDefs, Structure};
    let Ok(op_type) = OpType::from_str(&record.op_type) else {
        return ALL_DOMAINS;
    };
    match op_type {
        OpType::CreateBlock => match serde_json::from_str::<CreateBlockHint>(&record.payload) {
            Ok(hint) if hint.block_type == "content" => &[Structure],
            _ => &[Structure, Names],
        },
        OpType::EditBlock => match block_type_hint {
            Some("content") => &[Structure],
            Some("page") => &[Structure, Names],
            // A `date/…` tag's name is an agenda date (#2658).
            _ => &[Structure, Properties, Names],
        },
        // These carry the block's descendants, with their dates, names and
        // attachments, whatever the block's own type.
        OpType::DeleteBlock | OpType::RestoreBlock | OpType::PurgeBlock => {
            &[Structure, Properties, Names, Attachments]
        }
        OpType::MoveBlock => &[Structure],
        // A tag filters the graph and query blocks, a `date/…` tag is an
        // agenda date, and tag lists show a usage count.
        OpType::AddTag | OpType::RemoveTag => &[Structure, Properties, Names],
        // `space` moves a page group into another space's lists, and
        // `template` takes a page out of the graph and the tag counts, as
        // their arms in `invalidations_for_op` rebuild.
        OpType::SetProperty | OpType::DeleteProperty => {
            match serde_json::from_str::<PropertyOpHint>(&record.payload) {
                Ok(hint) if hint.key != SPACE_PROPERTY_KEY && hint.key != "template" => {
                    &[Properties]
                }
                _ => &[Structure, Properties, Names],
            }
        }
        OpType::AddAttachment | OpType::DeleteAttachment | OpType::RenameAttachment => {
            &[Attachments]
        }
        // Unlinked References match on aliases (#5249).
        OpType::AddPageAlias | OpType::RemovePageAlias => &[Structure, Names],
        // Each rewrites or re-types the values blocks hold under the key.
        OpType::SetPropertyDef
        | OpType::RenamePropertyKey
        | OpType::RewriteProperties
        | OpType::RenamePropertyOption => &[Properties, PropertyDefs],
    }
}

/// `SetPropertyDef` invalidations (#5841). `agenda_cache` reads `value_date`,
/// which a definition moves values into or out of only when it, or the one it
/// replaced, is a `date`.
fn push_property_def_invalidations(
    record: &OpRecord,
    tasks: &mut Vec<MaterializeTask>,
) -> Result<(), AppError> {
    let hint: PropertyDefOpHint = serde_json::from_str(&record.payload)?;
    if [hint.def, hint.prior]
        .iter()
        .flatten()
        .any(|def| def.value_type == "date")
    {
        tasks.push(MaterializeTask::RebuildAgendaCache);
    }
    Ok(())
}

/// `CreateBlock` invalidations, pushed onto `tasks` in enqueue order.
fn push_create_block_invalidations(
    record: &OpRecord,
    tasks: &mut Vec<MaterializeTask>,
) -> Result<(), AppError> {
    let hint: CreateBlockHint = serde_json::from_str(&record.payload)?;
    match hint.block_type.as_str() {
        "tag" => tasks.push(MaterializeTask::RebuildTagsCache),
        "page" => tasks.push(MaterializeTask::RebuildPagesCache),
        _ => {}
    }
    if hint.block_id.is_empty() {
        // Defensive fallback: no block_id in payload → full rebuild.
        tasks.push(MaterializeTask::RebuildPageIds);
    } else {
        let block_id: Arc<str> = Arc::from(hint.block_id.as_str());
        tasks.push(MaterializeTask::UpdateFtsBlock {
            block_id: Arc::clone(&block_id),
        });
        // Incremental page_id set for the new block (no descendants to walk).
        // Skipped for page blocks: their page_id = id invariant is enforced
        // by the page_id_self_for_pages CHECK constraint at INSERT time.
        // Falls through to the unconditional RebuildPageIds only if block_id
        // is empty (defensive).
        //
        // #3842: enqueued BEFORE `ReindexBlockLinks` below. The
        // background queue is FIFO, and the roll-up key
        // `ReindexBlockLinks` writes under is
        // `COALESCE(blocks.page_id, parent_id, id)` — so running the
        // page_id stamp first means the reindex sees the settled key
        // instead of rolling this block's edges up under a
        // content-block key. It also lets `reindex_block_links`' own
        // same-space guard read a stamped `space_id`. This ordering is
        // a narrowing, not the fix: a parent delivered in a LATER op
        // batch moves the key after this whole fan-out has drained, so
        // the `SetBlockPageId` handler ALSO re-runs the reindex
        // whenever it actually changes `page_id` (see
        // `task_handlers.rs`).
        if hint.block_type != "page" {
            tasks.push(MaterializeTask::SetBlockPageId {
                block_id: Arc::clone(&block_id),
            });
        }
        // #3296: a freshly created block can already contain inline
        // `[[ULID]]` / `((ULID))` LINK tokens for exactly the same
        // reason it can contain tag refs (imports, paste, template
        // insertion, `create_blocks_batch`, the MCP `append_block`
        // tool, `quick_capture_block_inner`). The in-tx create hook
        // (`crate::apply::pages_cache`, the `PreOpState::Create`
        // arm) already writes `block_links` + the affected pages'
        // `inbound_link_count` and its comment explicitly assumes "the
        // later background reindex" will follow — but this arm never
        // enqueued one, and `ReindexBlockLinks`' handler is the SOLE
        // writer of the page-level `page_link_cache` rollup
        // (`cache::reindex_page_link_cache_for_block`, see
        // `task_handlers.rs`). Without it a create-with-content's edges
        // reached `block_links` but never `page_link_cache`, so the
        // Graph view and the page-links panel — which read
        // `page_link_cache` exclusively — showed no edge until the block
        // was later EDITED (the `EditBlock` arm below does enqueue it)
        // or a delete/restore/purge/cross-page-move fired the full
        // `RebuildPageLinkCache`.
        //
        // Idempotent and retry-persistable: the in-tx
        // `reindex_block_links_conn` already wrote the `block_links`
        // half, so the handler's diff is empty and the only added work
        // is the page-level rollup that was missing.
        //
        // Dedup is per-`block_id` (`materializer/dedup.rs`), so repeats
        // on the SAME block collapse but an N-block
        // `create_blocks_batch` / import enqueues N tasks that do NOT.
        // That is ~one extra handler invocation per created block,
        // bounded by `ensure_batch_within_cap`. Accepted for
        // correctness: gating the push on "content actually has link
        // tokens" would duplicate the token regex into this hot path,
        // and the unconditional shape matches `ReindexBlockTagRefs`
        // directly below, which is unconditional for the same reason.
        tasks.push(MaterializeTask::ReindexBlockLinks {
            block_id: Arc::clone(&block_id),
        });
        // A freshly created block can already contain
        // inline `#[ULID]` tag refs if the creator passed
        // non-empty content (imports, paste, programmatic
        // creates). Scan for them.
        tasks.push(MaterializeTask::ReindexBlockTagRefs { block_id });
    }
    // #2200 (Tier-2, same safe class as #2186): the whole-vault
    // `RebuildTagInheritanceCache` recompute is dropped from this arm.
    // Block creation already populates the new block's inherited tags
    // SYNCHRONOUSLY, in-transaction, via
    // `tag_inheritance::inherit_parent_tags` (called from both the
    // loro-apply and sql-only create handlers). A brand-new block has
    // no children, so nothing else needs re-inheriting and the
    // vault-wide rebuild was pure O(vault) waste.
    // #2037: a freshly created block carries no properties (those arrive
    // via later SetProperty ops), so it cannot yet have a `repeat`
    // property and therefore cannot be a row in `projected_agenda_cache`
    // (`cache/projected_agenda.rs` joins `key = 'repeat'`). The
    // SetProperty('repeat', …) that later makes it repeating enqueues the
    // projected rebuild itself, so enqueuing it here was pure O(vault)
    // waste on every block creation.
    Ok(())
}

/// `EditBlock` invalidations, pushed onto `tasks` in enqueue order.
fn push_edit_block_invalidations(
    record: &OpRecord,
    block_type_hint: Option<&str>,
    tasks: &mut Vec<MaterializeTask>,
) -> Result<(), AppError> {
    // Use the cached `OpRecord::block_id` sidecar
    // populated at append-time so this
    // dispatch path no longer re-parses `record.payload`
    // for the same value.
    let block_id = record.block_id.as_deref().unwrap_or_default();
    // Every per-block reindex below keys on it; skipping them would
    // leave backlinks, inline tag refs, and FTS stale with no trace.
    if block_id.is_empty() {
        return Err(AppError::validation(
            "edit_block payload has empty block_id".into(),
        ));
    }
    tasks.push(MaterializeTask::ReindexBlockLinks {
        block_id: Arc::from(block_id),
    });
    // Reindex inline tag refs regardless of
    // `block_type_hint` — every content edit may gain or
    // lose `#[ULID]` tokens. Tag/page blocks typically
    // don't contain inline refs themselves but the cost
    // of scanning an empty diff is negligible vs. the
    // correctness risk of skipping.
    tasks.push(MaterializeTask::ReindexBlockTagRefs {
        block_id: Arc::from(block_id),
    });
    match block_type_hint {
        Some("tag") => {
            tasks.push(MaterializeTask::RebuildTagsCache);
            // #2658: `DESIRED_AGENDA_SQL`'s tag source projects agenda
            // dates straight from tag CONTENT (`SUBSTR(t.content, 6)` for
            // `date/YYYY-MM-DD` tags). Renaming a date-tag therefore
            // changes which agenda rows should exist, so the tag-block
            // edit must invalidate `agenda_cache`. Enqueued
            // UNCONDITIONALLY (not narrowed to date-shaped from/to text):
            // this arm reads only the cached `block_id` sidecar and never
            // parses the edit's from/to content, tag renames are rare, and
            // over-invalidation is a safe full rebuild while
            // under-invalidation is the bug. Matches the unconditional
            // `RebuildAgendaCache` in the no-hint fallback and the
            // AddTag/RemoveTag arms.
            tasks.push(MaterializeTask::RebuildAgendaCache);
            tasks.push(MaterializeTask::ReindexFtsReferences {
                block_id: Arc::from(block_id),
            });
        }
        Some("page") => {
            tasks.push(MaterializeTask::RebuildPagesCache);
            tasks.push(MaterializeTask::ReindexFtsReferences {
                block_id: Arc::from(block_id),
            });
        }
        // #6277 B3: a `((ULID))` indexes as its target's first line.
        Some("content") => {
            tasks.push(MaterializeTask::ReindexFtsReferences {
                block_id: Arc::from(block_id),
            });
        }
        _ => {
            tasks.push(MaterializeTask::RebuildTagsCache);
            tasks.push(MaterializeTask::RebuildPagesCache);
            tasks.push(MaterializeTask::RebuildAgendaCache);
            // #3296: the no-hint fallback is documented (in this
            // function's rustdoc) as "the full conservative set", i.e. a
            // SUPERSET of `Some("tag")` ∪ `Some("page")`. It carried the
            // union of their GLOBAL rebuilds but silently dropped the
            // per-block `ReindexFtsReferences` that BOTH concrete arms
            // push — and that task is the only thing that re-resolves a
            // referencing block's inline `#[ULID]` / `[[ULID]]` tokens
            // to the renamed tag's / page's new human-readable text
            // (`agaric_store::fts::reindex_fts_references`).
            //
            // The no-hint path is not hypothetical: UNDO/REDO takes it.
            // All three revert sites in `commands/history.rs` enqueue
            // the reverse op through the unhinted
            // `CommandTx::enqueue_background`, which reaches
            // `Materializer::collect_fan_out` with no hint, while the
            // FORWARD rename goes through the hinted
            // `enqueue_edit_background(record, "tag"|"page")`. So
            // undoing a rename refreshed the renamed block's own FTS row
            // (the unconditional `UpdateFtsBlock` below) but left every
            // REFERENCING block's `fts_blocks.stripped` holding the
            // post-rename name — searching the restored name missed
            // them, searching the undone name still matched. Remote
            // replay takes the same unhinted path; inbound sync never
            // passes through here — `enqueue_inbound_sync_rebuilds`
            // enqueues the reference reindex itself (#5241).
            tasks.push(MaterializeTask::ReindexFtsReferences {
                block_id: Arc::from(block_id),
            });
        }
    }
    tasks.push(MaterializeTask::UpdateFtsBlock {
        block_id: Arc::from(block_id),
    });
    // The metric-driven `FtsOptimize` is pushed after this vec by
    // `Materializer::collect_fan_out`.
    Ok(())
}

/// `DeleteBlock` / `PurgeBlock` invalidations, pushed onto `tasks` in enqueue
/// order. Both take the block out of view, so both push the same rebuild set
/// and the same `RemoveFtsBlock`; only the `op_type` handed to
/// [`lifecycle_rebuild_tasks`] differs.
fn push_block_removal_invalidations(
    record: &OpRecord,
    op_type: &OpType,
    block_type_hint: Option<&str>,
    tasks: &mut Vec<MaterializeTask>,
) {
    // Use the cached sidecar instead of re-parsing
    // `record.payload`.  Same rationale as the `edit_block`
    // arm above.
    //
    // #2037 pt2: narrow the rebuild fan-out for a CONTENT block —
    // its lifecycle cannot change a `block_type = 'page'` row, so
    // `lifecycle_rebuild_tasks` drops the page-row `RebuildPagesCache`
    // when the dispatch site proves `block_type_hint == Some("content")`.
    // `RebuildTagsCache` is KEPT (its `usage_count` aggregates
    // content-block tag refs — #2172). `Some("page")`/`Some("tag")`/
    // `None` keep the full set.
    let block_id = record.block_id.as_deref().unwrap_or_default();
    tasks.extend(lifecycle_rebuild_tasks(op_type, block_type_hint).cloned());
    if !block_id.is_empty() {
        tasks.push(MaterializeTask::RemoveFtsBlock {
            block_id: Arc::from(block_id),
        });
    }
}

/// `RestoreBlock` invalidations, pushed onto `tasks` in enqueue order.
fn push_restore_block_invalidations(
    record: &OpRecord,
    block_type_hint: Option<&str>,
    tasks: &mut Vec<MaterializeTask>,
) {
    // Cached sidecar — no JSON re-parse.
    // #2037 pt2: same content-block narrowing as `DeleteBlock`.
    let block_id = record.block_id.as_deref().unwrap_or_default();
    tasks.extend(lifecycle_rebuild_tasks(&OpType::RestoreBlock, block_type_hint).cloned());
    if !block_id.is_empty() {
        // #4209: a RESTORE is the third way a block becomes LINKABLE,
        // and it was the one #4118 did not observe.
        //
        // `reindex_block_links_conn`'s INSERT guard requires the target
        // to exist AND be live (`… AND deleted_at IS NULL` — invariant
        // #9), so a token naming a TOMBSTONED target is declined
        // exactly like one naming a nonexistent block, and since #4118
        // the declined token is recorded in `block_links_unresolved`.
        // #4118 discharges that debt from the TARGET's
        // `ReindexBlockLinks` (`resolve_referrers_of`, task_handlers.rs)
        // and reaches it on the create / edit / `SetBlockPageId`
        // space-stamp triggers. This arm reached it on none of them:
        // the only link-shaped member of `lifecycle_rebuild_tasks` is
        // the vault-wide `RebuildPageLinkCache`, which *folds*
        // `block_links` into the page roll-up and so cannot invent a
        // row that is not there. The unresolved row therefore survived
        // with nothing left to trigger it, and the edge stayed missing
        // until one of the two blocks was edited — #4118's permanent
        // loss, on its uncovered transition.
        //
        // The per-block task also repairs the restored block's OWN
        // outbound edges, which nothing else here re-derives either: a
        // reindex that ran while the block was soft-deleted read its
        // content as `WHERE … deleted_at IS NULL` → content-less, and
        // diffed the whole edge set away (reachable through the
        // retry-queue sweeper re-running an obligation shed before the
        // delete, and through `resolve_referrers_of`, which reindexes a
        // recorded referrer without checking its liveness). That half
        // leaves NO `block_links_unresolved` row behind — only a live
        // source owes a target (#4229) — so the target-side push can
        // never reach it; only a reindex of the restored block can.
        // `run_reindex_block_links` runs `reindex_one_block_links` for
        // the restored block before `resolve_referrers_of`, so one task
        // covers both directions.
        //
        // Cheap and idempotent, like the #3296 create-arm reindex: for
        // a restored block with no link tokens and no waiting referrers
        // it is two source-keyed index seeks and an empty diff. It is
        // enqueued INLINE rather than routed through the lifecycle
        // debounce (`is_global_lifecycle_rebuild` matches only the
        // argument-less O(vault) rebuilds), and it runs BEFORE the
        // debounced `RebuildPageLinkCache` — the right order, since
        // that roll-up folds the rows this task writes.
        //
        // SCOPE, stated for the TARGET's delete→restore (the reported
        // shape, where the SOURCE stays live throughout): an edge that
        // existed before the target was tombstoned is not affected and
        // needs nothing — soft-delete does not cascade `block_links`
        // rows away and downstream consumers filter on liveness, so it
        // survives the round trip untouched (pinned by
        // `a_pre_delete_edge_survives_the_targets_delete_restore_untouched_4209`).
        // Only edges attempted DURING the deleted window are at risk.
        //
        // That bound does NOT carry over to the SOURCE's own
        // delete→restore: there a pre-delete edge survives only while
        // nothing reindexes the tombstoned source, and the paragraph
        // above names two things that do. Hence the outbound half —
        // and hence the reindex, not just a target-side push.
        //
        // SCOPE (cohort): the task seeded HERE is for the SEED block
        // only, and that is structural rather than a residual — a
        // restore un-deletes a whole cohort (descendants + the #1884
        // contiguous ancestor chain), but `invalidations_for_op` is a
        // pure function of the `OpRecord`: the cohort is computed
        // inside the apply tx (`ApplyEffects::restored_cohort`) and
        // cannot be reached from here. #4285 closed the resulting gap
        // where the cohort IS in hand — post-commit, at every restore
        // fan-out site — via
        // `handlers::apply::reindex_restored_cohort_links`, called
        // from the remote/replay `apply_op` + `BatchApplyOps` arms AND
        // from the LOCAL `commands::blocks::crud` sites
        // (`restore_block_inner` plus the two batch-trash paths),
        // which do their own fan-out and never route through
        // `apply_op`. Both directions were affected for a non-seed
        // member: a referrer waiting on a restored DESCENDANT, and
        // that descendant's own outbound edges if a deleted-window
        // reindex dropped them.
        //
        // SCOPE (path): this arm is the LOCAL command fan-out.
        // `collect_fan_out` is reached only from
        // `CommandTx::commit_and_dispatch`; an inbound-sync import
        // fans out through `enqueue_inbound_sync_rebuilds`, which
        // enqueues the same per-changed-block `ReindexBlockLinks`
        // (#4293). A RESTORE arriving from a peer is covered twice,
        // because the apply handlers also repair the cohort directly
        // (#4285).
        tasks.push(MaterializeTask::ReindexBlockLinks {
            block_id: Arc::from(block_id),
        });
        tasks.push(MaterializeTask::UpdateFtsBlock {
            block_id: Arc::from(block_id),
        });
    }
}

/// `AddTag | RemoveTag` invalidations, pushed onto `tasks` in enqueue order.
fn push_tag_op_invalidations(
    record: &OpRecord,
    op_type: &OpType,
    tasks: &mut Vec<MaterializeTask>,
) {
    // #676: `add_tag` / `remove_tag` mutate exactly one
    // `(block_id, tag_id)` edge, so the only `tags_cache` change
    // they can cause is the affected tag's `usage_count`. Replace
    // the former full O(vault) `RebuildTagsCache` (which streamed
    // every tag block + the whole `block_tags`/`block_tag_refs`
    // union to sort-merge-diff the entire cache, on every tag
    // click) with a scoped `RefreshTagUsageCount { tag_id }` that
    // recomputes just that one row — provably identical to the
    // full rebuild's effect for this op (the tag's name and the
    // set of cached tags are invariant under tag-edge mutations).
    //
    // The `tag_id` is read from the op payload. Both `add_tag` and
    // `remove_tag` carry `{ block_id, tag_id }` (op.rs
    // `AddTagPayload` / `RemoveTagPayload`). If the payload fails to
    // parse (corrupt row) we fall back to the full `RebuildTagsCache`
    // so the cache cannot silently go stale.
    match serde_json::from_str::<TagOpHint>(&record.payload) {
        Ok(hint) if !hint.tag_id.is_empty() => {
            tasks.push(MaterializeTask::RefreshTagUsageCount {
                tag_id: Arc::from(hint.tag_id.as_str()),
            });
        }
        _ => {
            tracing::warn!(
                op_type = %record.op_type,
                device_id = %record.device_id,
                seq = record.seq,
                "add_tag/remove_tag payload missing tag_id — falling back to full RebuildTagsCache"
            );
            tasks.push(MaterializeTask::RebuildTagsCache);
        }
    }
    tasks.push(MaterializeTask::RebuildAgendaCache);
    // #2186: deliberately NO RebuildProjectedAgendaCache here. The
    // projected-agenda rebuild query (cache/projected_agenda.rs) reads
    // only block core columns + `block_properties` (repeat*/template)
    // and references no tag table, so a tag edge mutation
    // (`block_tags`) can never change the projected agenda. Enqueueing
    // it would be wasted work.
    //
    // #2669 (same safe class as #2200 / #2265): the apply path already
    // maintained `block_tag_inherited` incrementally, in-tx, for the
    // affected scope — `propagate_tag_to_descendants` on AddTag,
    // `remove_inherited_tag` on RemoveTag (agaric-engine
    // `apply/loro_apply.rs` + `apply/sql_only.rs`) — so the whole-vault
    // `RebuildTagInheritanceCache` (a `DELETE FROM block_tag_inherited`
    // + recursive-CTE recompute under `BEGIN IMMEDIATE`, run on EVERY
    // tag click) is redundant work.
    //
    //   * RemoveTag: `remove_inherited_tag` reproduces the full
    //     rebuild BYTE-FOR-BYTE, including nearest-ancestor
    //     re-attribution (its step 2/3 climb to the closest remaining
    //     tagger — proven equivalent by
    //     `remove_tag_incremental_matches_full_rebuild_2669` in
    //     agaric-store `tag_inheritance::tests`). Its redundant rebuild
    //     is DROPPED below.
    //
    //     #3923 — that equivalence did NOT actually hold when this
    //     drop landed: `remove_inherited_tag` carried a
    //     `NOT IN block_tags` exclusion that dropped a descendant's
    //     re-attributed row when the descendant ALSO held the tag
    //     directly, and #2669's fixture had no such descendant, so the
    //     property could not be falsified. Because this arm has no
    //     rebuild backstop, the missing row was DURABLE. #3923 removed
    //     the exclusion and extended the fixture (plus
    //     `remove_tag_keeps_direct_holder_descendant_inheriting_3923`),
    //     so the equivalence this drop rests on is now actually pinned.
    //   * AddTag: `propagate_tag_to_descendants` is effective-tag
    //     complete (every descendant of the newly-tagged block gets
    //     the tag) but, being a plain `INSERT OR IGNORE`, does NOT
    //     re-point an existing inherited row to a newly-added CLOSER
    //     ancestor. In that nested-tagger case it diverges from the
    //     full rebuild in the `inherited_from` PROVENANCE column
    //     (effective membership is identical — see
    //     `add_tag_nested_diverges_from_rebuild_provenance_only_2669`).
    //     Because that is a genuine state difference vs the rebuild,
    //     AddTag KEEPS the full rebuild; only RemoveTag drops it.
    if matches!(op_type, OpType::AddTag) {
        tasks.push(MaterializeTask::RebuildTagInheritanceCache);
    }
    // #1715: deliberately NO Update/RemoveFtsBlock here. A block's FTS
    // row indexes only the inline `#[ULID]` TAG_REF tokens present in its
    // content (see fts/strip.rs), which are added/removed by EditBlock and
    // reindexed on that op. AddTag/RemoveTag mutate a structural
    // `block_tags` edge, not the block's content, so the FTS row is
    // unchanged — enqueueing an FTS task would be wasted work.
}

/// `SetProperty | DeleteProperty` invalidations, pushed onto `tasks` in enqueue order.
fn push_property_op_invalidations(
    record: &OpRecord,
    op_type: &OpType,
    tasks: &mut Vec<MaterializeTask>,
) {
    // Narrow invalidation by design: only the agenda caches depend on
    // property values (plus the space-scoped roll-ups on a `space` op,
    // below). Property values live in
    // `block_properties.value_text` / `value_ref` and are never scanned
    // for link tokens, FTS text, or tag refs — that graph derives solely
    // from `blocks.content` — so no other key enqueues a link/FTS/tag-ref
    // rebuild.
    //
    // #2037: narrow FURTHER by the property key/value so an ordinary
    // property edit (status, colour, text, ref…) enqueues neither agenda
    // rebuild. `agenda_cache` depends on date-VALUED properties + the
    // `template`/`due`/`scheduled` keys; `projected_agenda_cache` depends
    // on the recurrence keys + date columns + `template`. A
    // `delete_property`'s date-ness is not read here — keep its agenda
    // rebuild (a deleted key may have held a date) and narrow only its
    // projected rebuild by key. A corrupt
    // payload falls back to both rebuilds.
    //
    // #5423: the projected refresh is the op's block alone, except for
    // `template` (see `PROJECTED_AGENDA_PROPERTY_KEYS`).
    let is_set = matches!(op_type, OpType::SetProperty);
    match serde_json::from_str::<PropertyOpHint>(&record.payload) {
        Ok(hint) => {
            let key = hint.key.as_str();
            let has_date_value = hint.value_date.is_some();
            let agenda_relevant = if is_set {
                has_date_value || AGENDA_PROPERTY_KEYS.contains(&key)
            } else {
                // delete_property: value not read ⇒ conservative.
                true
            };
            let projected_relevant =
                has_date_value || PROJECTED_AGENDA_PROPERTY_KEYS.contains(&key);
            if agenda_relevant {
                tasks.push(MaterializeTask::RebuildAgendaCache);
            }
            if projected_relevant {
                tasks.push(if key == "template" {
                    MaterializeTask::RebuildProjectedAgendaCache
                } else {
                    MaterializeTask::UpdateProjectedAgendaBlock {
                        block_id: Arc::from(hint.block_id.as_str()),
                    }
                });
            }
            // #5275: `space` re-homes the block's whole page group
            // (`blocks.space_id`), and both roll-ups count only same-space
            // sources, so the group's old links and tags must stop counting
            // in the origin space. #5426: `page_link_cache.space_id` is each
            // edge's shared space, so the group's edges in both directions
            // move too. No per-page / per-tag task fits: the affected pages
            // and tags are only known from the DB. A create stamps `space`
            // too but does not dispatch that op (nothing to re-scope), so this
            // arm fires only for a move, its undo, or boot's placement of a
            // space-less block.
            // #6209: `block_tag_refs` drops a cross-space ref only when it
            // indexes the source, and a moved tag's referrers are not known
            // here (nor, after a move away, are they in the table to find on
            // the move back), so the whole table is re-derived, before the
            // tags cache that counts it.
            // #6659: a tag's count leaves out the blocks of a template page,
            // so making a page a template, or an ordinary page again, moves
            // the count of every tag its blocks hold.
            if key == "template" {
                tasks.push(MaterializeTask::RebuildTagsCache);
            }
            if key == SPACE_PROPERTY_KEY {
                tasks.push(MaterializeTask::RebuildBlockTagRefsCache);
                tasks.push(MaterializeTask::RebuildTagsCache);
                tasks.push(MaterializeTask::RebuildPagesCacheCounts);
                tasks.push(MaterializeTask::RebuildPageLinkCache);
            }
        }
        Err(e) => {
            tracing::warn!(
                op_type = %record.op_type,
                device_id = %record.device_id,
                seq = record.seq,
                error = %e,
                "set/delete_property payload unparseable — enqueueing full agenda rebuilds"
            );
            tasks.push(MaterializeTask::RebuildAgendaCache);
            tasks.push(MaterializeTask::RebuildProjectedAgendaCache);
        }
    }
}

/// `MoveBlock` invalidations, pushed onto `tasks` in enqueue order.
fn push_move_block_invalidations(move_same_page: Option<bool>, tasks: &mut Vec<MaterializeTask>) {
    // #2669 (same safe class as #2200 / #2265): the whole-vault
    // `RebuildTagInheritanceCache` is dropped from this arm. A move
    // already re-derives `block_tag_inherited` for the moved subtree
    // SYNCHRONOUSLY, in-transaction, via
    // `tag_inheritance::recompute_subtree_inheritance(block_id)` (run
    // inside `apply_op_projected` — agaric-engine `apply/loro_apply.rs`
    // `apply_move_block_via_loro` and the `apply/sql_only.rs`
    // fallback). A move can only change the inherited tags of the moved
    // subtree itself (no block outside it changes ancestry), and
    // `recompute_subtree_inheritance` is a from-scratch DELETE +
    // nearest-ancestor recompute of exactly that subtree — so it
    // reproduces the full rebuild BYTE-FOR-BYTE for the affected scope
    // (proven by `move_block_incremental_matches_full_rebuild_2669` in
    // agaric-store `tag_inheritance::tests`; it is also the identical
    // function the inbound-sync path relies on per #2265). The
    // vault-wide rebuild was pure O(vault) waste.
    // #2200 (Tier-2, same safe class as #2186): the whole-vault
    // `RebuildPageIds` recompute is dropped from this arm. A move
    // already re-derives `page_id` AND `space_id` for the moved root
    // and its entire subtree — soft-deleted descendants included since
    // #3919 — SYNCHRONOUSLY, in-transaction,
    // via `agaric_store::block_descendants::rederive_page_and_space_ids`
    // (called from `commands/blocks/move_ops.rs`, `history.rs`, and
    // the undo path). No block outside the moved subtree can change
    // `page_id` as a result of a move, so the vault-wide rebuild was
    // pure O(vault) waste. `RebuildPagesCache` is KEPT and still runs
    // after the in-tx rederive, observing the already-corrected
    // membership.
    //
    // #2700: the three rebuilds gated by `!same_page` below
    // (`RebuildPagesCache`, `RebuildPageLinkCache`,
    // `RebuildProjectedAgendaCache`) ALL derive purely from `page_id`
    // (page-row attribution, the source-page `block_links` roll-up, and
    // the template-page projected-agenda carve-out respectively). A move
    // the local command proved keeps EVERY moved block's `page_id`
    // (`move_same_page == Some(true)`) makes all three pure waste, so
    // they are skipped. That proof lives at the command site
    // (`move_ops.rs`): the moved root's `page_id` is unchanged. Since a
    // move only reparents the root and `rederive_page_and_space_ids`
    // stops its `page_id` cascade at nested-page boundaries (#2906), an
    // unchanged root `page_id` implies every descendant's `page_id` is
    // unchanged too — a content block under a nested page keeps that
    // nested page's `page_id` rather than being flattened onto the moved
    // root's page — so the skip is safe even when the moved subtree
    // drags a nested page along.
    // `None` (remote replay / inbound-sync / boot — the hint is only
    // threaded on the LOCAL move command) or `Some(false)` (a proven
    // cross-page reparent) keeps the full conservative set. Note
    // `RebuildAgendaCache` (#2657) below is deliberately NOT gated here.
    let same_page = move_same_page == Some(true);
    // #4200: `tags_cache.usage_count` counts only LIVE holders —
    // `DESIRED_TAGS_SQL` joins `blocks blk … WHERE blk.deleted_at IS
    // NULL` for the `block_tags` half AND the `block_tag_refs` half
    // (`agaric-store/src/cache/tags.rs`). That is exactly why the
    // `DeleteBlock` arm keeps `RebuildTagsCache` in its lifecycle set.
    // Since #4112 a `MoveBlock` can tombstone blocks too:
    // `sweep_move_under_tombstoned_ancestor` stamps the moved block and
    // its whole subtree with the nearest tombstoned ancestor's
    // `deleted_at` on the way out of the apply, in the same tx. Nothing
    // else in this arm's fan-out repairs the count, and nothing outside
    // it does either — `pages_cache` counts ARE maintained in that same
    // tx AFTER the sweep (`maintain_pages_cache_counts_after_op`,
    // agaric-engine `apply/kernel.rs`), the FTS read path filters
    // `deleted_at` in its own SQL (`fts/toggle_filter.rs`), and
    // `block_tag_inherited` is wiped in-tx by the sweep's own
    // `remove_subtree_inherited` — so tags_cache is the ONE cache the
    // move's narrower matrix misses, and the affected tags OVER-COUNT
    // until an unrelated lifecycle/tag op or a full rebuild heals them.
    //
    // Gated on the same `same_page` hint rather than pushed
    // unconditionally: this arm is the 200 ms interactive drag/reorder
    // path and a sweep is almost never what a move does. The gate is
    // sound because the hint's SOLE producer (`move_same_page_hint`)
    // refuses `Some(true)` for a move that swept, so `Some(true)` means
    // "page unchanged AND a real page AND nothing was tombstoned" —
    // under which a move cannot change any tag's live-holder count.
    // `Some(false)` (a proven cross-page reparent) and `None` (remote
    // replay / inbound sync / boot / undo, which never carry the hint)
    // both keep the rebuild. That is broader than "only when the sweep
    // fired" — a cross-page move that swept nothing still pays — but
    // narrowing it further would need a second hint channel threaded
    // through every non-local dispatcher for no correctness gain.
    if !same_page {
        tasks.push(MaterializeTask::RebuildTagsCache);
    }
    if !same_page {
        tasks.push(MaterializeTask::RebuildPagesCache);
    }
    // #627: a cross-page move reparents the block's `page_id`, which
    // is the source-page attribution `page_link_cache` rolls up by
    // (`COALESCE(page_id, …)`, `cache/page_links.rs`). Without this
    // rebuild, the OLD page's link rows stay over-counted and the
    // NEW page's rows stay missing until an unrelated
    // delete/restore/purge/sync triggers FULL_CACHE_REBUILD_TASKS.
    // A targeted `ReindexBlockLinks` is insufficient — it keys on the
    // block's *current* source page, so the old page's stale rows
    // would survive; the full page-link roll-up is the correct fix.
    // #2700: skipped on a proven same-page move (page_id unchanged →
    // source-page attribution unchanged).
    // #3886: "page_id unchanged" is NOT on its own enough to prove the
    // roll-up key is unchanged — the key is
    // `COALESCE(page_id, parent_id, id)`, so a NULL `page_id` makes it
    // fall back to `parent_id` and a reparent inside a PAGE-LESS
    // subtree moves the key while keeping `page_id` NULL throughout.
    // The hint therefore carries the stronger claim: `Some(true)`
    // means "unchanged AND a real page". `move_same_page_hint` is the
    // sole producer and enforces it; do not widen this gate without
    // reading its doc.
    if !same_page {
        tasks.push(MaterializeTask::RebuildPageLinkCache);
    }
    // #2657: a move changes the block's `page_id`, and every arm of
    // `DESIRED_AGENDA_SQL` EXCLUDES blocks whose owning page carries a
    // `template` property. Moving a dated block INTO a template page
    // must drop its agenda rows, and moving one OUT must (re)add them —
    // so `agenda_cache` goes stale on a template-boundary move unless it
    // is rebuilt here. Enqueue it unconditionally, mirroring the sibling
    // `RebuildProjectedAgendaCache` push below (a move is exactly the
    // event that can flip the owning page's template status; a
    // correct-but-broader full rebuild is safer than a narrow
    // "did template status change?" check).
    tasks.push(MaterializeTask::RebuildAgendaCache);
    // #2196: a reparent can flip the moved subtree's owning page
    // between template and non-template. `projected_agenda_cache`
    // deliberately EXCLUDES repeating blocks whose `page_id` owns a
    // `template` property (`cache/projected_agenda.rs`, the
    // `NOT EXISTS(… key='template' …)` guard). Moving a repeating
    // block INTO a template page must drop its projections from the
    // cache, and moving one OUT must (re)add them — otherwise the
    // cache diverges from truth and only the read-path's mirror
    // `NOT EXISTS(template)` subquery keeps the visible result
    // correct. Enqueue the rebuild unconditionally on a structural
    // move (mirroring the sibling agenda arms): a move is exactly the
    // event that can change the owning page's template status, and a
    // correct-but-slightly-broader rebuild is safer than a narrow
    // "did template status change?" check.
    // #2700: skipped on a proven same-page move — a move that keeps the
    // block's `page_id` cannot change the owning page's template status
    // for any block, so the projected-agenda carve-out is unaffected.
    if !same_page {
        tasks.push(MaterializeTask::RebuildProjectedAgendaCache);
    }
}

#[cfg(test)]
mod tests {
    //! pinning tests for the per-op-type cache invalidation
    //! matrix. Each test asserts the exact ordered list of background
    //! tasks that [`invalidations_for_op`] returns for a given op-type
    //! (and `block_type_hint`, where applicable). These are the
    //! regression-pinning sentinels for "every op that mutates X
    //! invalidates Y" claims that were previously only auditable by
    //! reading the imperative match arms.
    //!
    //! The metric-driven `FtsOptimize` push in
    //! [`Materializer::collect_fan_out`] is intentionally
    //! out of scope here — these tests pin the structural matrix only.
    //! End-to-end coverage of the FtsOptimize threshold lives in
    //! `materializer::tests`.
    use super::*;
    use agaric_store::op_log::OpRecord;
    use std::mem::discriminant;
    use std::sync::Arc;

    const TEST_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

    fn make_record(op_type: &str, payload: &str, block_id: Option<&str>) -> OpRecord {
        OpRecord {
            device_id: "test-dispatch".into(),
            seq: 1,
            parent_seqs: None,
            hash: TEST_HASH.into(),
            op_type: op_type.into(),
            payload: payload.into(),
            created_at: 1_735_689_600_000,
            block_id: block_id.map(str::to_owned),
        }
    }

    /// Stable string label per [`MaterializeTask`] variant so test
    /// assertions can compare ordered task lists without requiring
    /// `MaterializeTask: PartialEq` (the type wraps `Arc<str>` /
    /// `Arc<Notify>` payloads where pointer-equality is the wrong
    /// comparison anyway).
    fn task_label(t: &MaterializeTask) -> String {
        match t {
            MaterializeTask::ApplyOp(_) => "ApplyOp".into(),
            MaterializeTask::ReplayApplyOp(..) => "ReplayApplyOp".into(),
            MaterializeTask::ReplayApplyOps(..) => "ReplayApplyOps".into(),
            MaterializeTask::BatchApplyOps(_) => "BatchApplyOps".into(),
            MaterializeTask::RebuildTagsCache => "RebuildTagsCache".into(),
            MaterializeTask::RefreshTagUsageCount { tag_id } => {
                format!("RefreshTagUsageCount({tag_id})")
            }
            MaterializeTask::RebuildPagesCache => "RebuildPagesCache".into(),
            MaterializeTask::RebuildPagesCacheCounts => "RebuildPagesCacheCounts".into(),
            MaterializeTask::RebuildAgendaCache => "RebuildAgendaCache".into(),
            MaterializeTask::ReindexBlockLinks { block_id } => {
                format!("ReindexBlockLinks({block_id})")
            }
            MaterializeTask::ReindexBlockLinksBatch { block_ids } => {
                format!("ReindexBlockLinksBatch({})", block_ids.len())
            }
            MaterializeTask::ReindexBlockTagRefs { block_id } => {
                format!("ReindexBlockTagRefs({block_id})")
            }
            MaterializeTask::UpdateFtsBlock { block_id } => format!("UpdateFtsBlock({block_id})"),
            MaterializeTask::ReindexFtsReferences { block_id } => {
                format!("ReindexFtsReferences({block_id})")
            }
            MaterializeTask::RemoveFtsBlock { block_id } => format!("RemoveFtsBlock({block_id})"),
            MaterializeTask::RebuildFtsIndex => "RebuildFtsIndex".into(),
            MaterializeTask::FtsOptimize => "FtsOptimize".into(),
            MaterializeTask::CleanupOrphanedAttachments => "CleanupOrphanedAttachments".into(),
            MaterializeTask::RebuildTagInheritanceCache => "RebuildTagInheritanceCache".into(),
            MaterializeTask::RebuildProjectedAgendaCache => "RebuildProjectedAgendaCache".into(),
            MaterializeTask::UpdateProjectedAgendaBlock { block_id } => {
                format!("UpdateProjectedAgendaBlock({block_id})")
            }
            MaterializeTask::RebuildPageIds => "RebuildPageIds".into(),
            MaterializeTask::SetBlockPageId { block_id } => {
                format!("SetBlockPageId({block_id})")
            }
            MaterializeTask::RebuildBlockTagRefsCache => "RebuildBlockTagRefsCache".into(),
            MaterializeTask::RebuildPageLinkCache => "RebuildPageLinkCache".into(),
            MaterializeTask::CommitFanOut(tasks) => format!("CommitFanOut({})", tasks.len()),
            MaterializeTask::Barrier(_) => "Barrier".into(),
        }
    }

    fn labels(tasks: &[MaterializeTask]) -> Vec<String> {
        tasks.iter().map(task_label).collect()
    }

    fn contains_kind(tasks: &[MaterializeTask], probe: &MaterializeTask) -> bool {
        let want = discriminant(probe);
        tasks.iter().any(|t| discriminant(t) == want)
    }

    // ── #421 inbound-sync FTS strategy ───────────────────────────────

    /// An empty changed set (no-op import) enqueues NO FTS work — the old
    /// path always ran a full O(vault) `RebuildFtsIndex` here.
    #[test]
    fn inbound_sync_fts_tasks_empty_is_noop() {
        assert!(inbound_sync_fts_tasks(&[]).is_empty());
    }

    /// A small incremental import reindexes per-block via `UpdateFtsBlock`
    /// (one per changed block, carrying the right id) — NOT a full rebuild.
    #[test]
    fn inbound_sync_fts_tasks_small_set_is_per_block() {
        let changed = [
            agaric_core::ulid::BlockId::test_id("B1"),
            agaric_core::ulid::BlockId::test_id("B2"),
        ];
        let tasks = inbound_sync_fts_tasks(&changed);
        assert_eq!(
            labels(&tasks),
            vec![
                "UpdateFtsBlock(B1)".to_string(),
                "UpdateFtsBlock(B2)".to_string()
            ],
            "small set must reindex per-block, not full-rebuild",
        );
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildFtsIndex),
            "small set must NOT enqueue a full RebuildFtsIndex",
        );
    }

    /// At the threshold the per-block path still applies (boundary is `>`).
    #[test]
    fn inbound_sync_fts_tasks_at_threshold_is_per_block() {
        let changed: Vec<_> = (0..SYNC_FTS_PER_BLOCK_MAX)
            .map(|i| agaric_core::ulid::BlockId::test_id(&format!("B{i}")))
            .collect();
        let tasks = inbound_sync_fts_tasks(&changed);
        assert_eq!(tasks.len(), SYNC_FTS_PER_BLOCK_MAX);
        assert!(
            tasks
                .iter()
                .all(|t| matches!(t, MaterializeTask::UpdateFtsBlock { .. }))
        );
    }

    /// Above the threshold (snapshot/boot re-sync) a SINGLE full
    /// `RebuildFtsIndex` is enqueued instead of N per-block tasks, so the
    /// bounded background queue cannot be saturated by the FTS fan-out.
    #[test]
    fn inbound_sync_fts_tasks_large_set_is_single_full_rebuild() {
        let changed: Vec<_> = (0..=SYNC_FTS_PER_BLOCK_MAX)
            .map(|i| agaric_core::ulid::BlockId::test_id(&format!("B{i}")))
            .collect();
        let tasks = inbound_sync_fts_tasks(&changed);
        assert_eq!(
            labels(&tasks),
            vec!["RebuildFtsIndex".to_string()],
            "above threshold must collapse to one full rebuild",
        );
    }

    // ── #2667 inbound_sync_block_tag_refs_tasks (mirrors the FTS strategy) ──

    /// An empty changed set (no-op / purge-only import) enqueues NO
    /// `block_tag_refs` work — a purge is handled by the `ON DELETE CASCADE`
    /// FKs (migration 0034), not a rebuild.
    #[test]
    fn inbound_sync_block_tag_refs_tasks_empty_is_noop() {
        assert!(inbound_sync_block_tag_refs_tasks(&[]).is_empty());
    }

    /// A small incremental import reindexes per-block via `ReindexBlockTagRefs`
    /// (one per changed block, carrying the right id) — NOT a full rebuild.
    #[test]
    fn inbound_sync_block_tag_refs_tasks_small_set_is_per_block() {
        let changed = [
            agaric_core::ulid::BlockId::test_id("B1"),
            agaric_core::ulid::BlockId::test_id("B2"),
        ];
        let tasks = inbound_sync_block_tag_refs_tasks(&changed);
        assert_eq!(
            labels(&tasks),
            vec![
                "ReindexBlockTagRefs(B1)".to_string(),
                "ReindexBlockTagRefs(B2)".to_string()
            ],
            "small set must reindex per-block, not full-rebuild",
        );
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildBlockTagRefsCache),
            "small set must NOT enqueue a full RebuildBlockTagRefsCache",
        );
    }

    /// At the threshold the per-block path still applies (boundary is `>`).
    #[test]
    fn inbound_sync_block_tag_refs_tasks_at_threshold_is_per_block() {
        let changed: Vec<_> = (0..SYNC_BLOCK_TAG_REFS_PER_BLOCK_MAX)
            .map(|i| agaric_core::ulid::BlockId::test_id(&format!("B{i}")))
            .collect();
        let tasks = inbound_sync_block_tag_refs_tasks(&changed);
        assert_eq!(tasks.len(), SYNC_BLOCK_TAG_REFS_PER_BLOCK_MAX);
        assert!(
            tasks
                .iter()
                .all(|t| matches!(t, MaterializeTask::ReindexBlockTagRefs { .. }))
        );
    }

    /// Above the threshold (snapshot/boot re-sync) a SINGLE full
    /// `RebuildBlockTagRefsCache` is enqueued instead of N per-block tasks, so
    /// the bounded background queue cannot be saturated by the fan-out.
    #[test]
    fn inbound_sync_block_tag_refs_tasks_large_set_is_single_full_rebuild() {
        let changed: Vec<_> = (0..=SYNC_BLOCK_TAG_REFS_PER_BLOCK_MAX)
            .map(|i| agaric_core::ulid::BlockId::test_id(&format!("B{i}")))
            .collect();
        let tasks = inbound_sync_block_tag_refs_tasks(&changed);
        assert_eq!(
            labels(&tasks),
            vec!["RebuildBlockTagRefsCache".to_string()],
            "above threshold must collapse to one full rebuild",
        );
    }

    // ── #4293 inbound_sync_block_links_tasks (same threshold, batch fallback) ──

    #[test]
    fn inbound_sync_block_links_tasks_empty_is_noop() {
        assert!(inbound_sync_block_links_tasks(&[]).is_empty());
    }

    #[test]
    fn inbound_sync_block_links_tasks_at_threshold_is_per_block() {
        let changed: Vec<_> = (0..SYNC_BLOCK_LINKS_PER_BLOCK_MAX)
            .map(|i| agaric_core::ulid::BlockId::test_id(&format!("B{i}")))
            .collect();
        let tasks = inbound_sync_block_links_tasks(&changed);
        assert_eq!(tasks.len(), SYNC_BLOCK_LINKS_PER_BLOCK_MAX);
        assert!(
            tasks
                .iter()
                .all(|t| matches!(t, MaterializeTask::ReindexBlockLinks { .. })),
            "at the threshold every task is still a per-block reindex"
        );
    }

    #[test]
    fn inbound_sync_block_links_tasks_large_set_is_one_batch_carrying_every_id() {
        let changed: Vec<_> = (0..=SYNC_BLOCK_LINKS_PER_BLOCK_MAX)
            .map(|i| agaric_core::ulid::BlockId::test_id(&format!("B{i}")))
            .collect();
        let tasks = inbound_sync_block_links_tasks(&changed);
        let [MaterializeTask::ReindexBlockLinksBatch { block_ids }] = tasks.as_slice() else {
            panic!("above threshold must be exactly one batch task, got {tasks:?}");
        };
        assert_eq!(block_ids.len(), SYNC_BLOCK_LINKS_PER_BLOCK_MAX + 1);
        assert_eq!(&*block_ids[0], changed[0].as_str());
    }

    // ── create_block ─────────────────────────────────────────────────

    #[test]
    fn invalidations_for_op_create_block_with_tag_hint_includes_tags_cache() {
        let payload = r#"{"block_id":"BLK1","block_type":"tag"}"#;
        let r = make_record("create_block", payload, Some("BLK1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "RebuildTagsCache",
                "UpdateFtsBlock(BLK1)",
                // #3842: the page_id stamp is enqueued BEFORE the link reindex
                // so the FIFO background queue settles the roll-up key
                // (`COALESCE(page_id, parent_id, id)`) before the reindex keys
                // rows on it.
                "SetBlockPageId(BLK1)",
                // #3296: link reindex is enqueued for EVERY create, not just
                // content ones — a tag block's content can carry `[[ULID]]`.
                "ReindexBlockLinks(BLK1)",
                "ReindexBlockTagRefs(BLK1)",
            ],
        );
        // #2200 sentinel: the whole-vault tag-inheritance rebuild is dropped —
        // `inherit_parent_tags` runs in-tx for the new (childless) block.
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildTagInheritanceCache),
            "create_block must not enqueue the vault-wide RebuildTagInheritanceCache (#2200)",
        );
    }

    #[test]
    fn invalidations_for_op_create_block_with_page_hint_includes_pages_cache() {
        let payload = r#"{"block_id":"PG1","block_type":"page"}"#;
        let r = make_record("create_block", payload, Some("PG1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        // Page blocks don't get SetBlockPageId: page_id = id is enforced
        // by the page_id_self_for_pages CHECK constraint at INSERT time.
        assert_eq!(
            labels(&tasks),
            vec![
                "RebuildPagesCache",
                "UpdateFtsBlock(PG1)",
                // #3296.
                "ReindexBlockLinks(PG1)",
                "ReindexBlockTagRefs(PG1)",
            ],
        );
    }

    #[test]
    fn invalidations_for_op_create_block_with_content_hint_skips_typed_caches() {
        let payload = r#"{"block_id":"C1","block_type":"content"}"#;
        let r = make_record("create_block", payload, Some("C1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        // No RebuildTagsCache / RebuildPagesCache for content blocks.
        assert_eq!(
            labels(&tasks),
            vec![
                "UpdateFtsBlock(C1)",
                // #3842: page_id stamp first — see the tag-hint test above.
                "SetBlockPageId(C1)",
                // #3296: the page-link rollup's only per-block maintainer.
                "ReindexBlockLinks(C1)",
                "ReindexBlockTagRefs(C1)",
            ],
        );
    }

    #[test]
    fn invalidations_for_op_create_block_propagates_serde_error() {
        let r = make_record("create_block", "not-json", None);
        let err = invalidations_for_op(&r, None, None).unwrap_err();
        // Preserves the prior `?` propagation — exact variant comes
        // from `From<serde_json::Error> for AppError`; we only need
        // to confirm the error is surfaced, not swallowed.
        let msg = format!("{err}");
        assert!(!msg.is_empty(), "error must surface a non-empty message");
    }

    // ── edit_block (one test per `block_type_hint` branch) ──────────

    #[test]
    fn invalidations_for_op_edit_block_with_tag_hint_includes_tags_cache() {
        let r = make_record("edit_block", r#"{"block_id":"E1"}"#, Some("E1"));
        let tasks = invalidations_for_op(&r, Some("tag"), None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "ReindexBlockLinks(E1)",
                "ReindexBlockTagRefs(E1)",
                "RebuildTagsCache",
                // #2658: a tag-block edit can rename a `date/YYYY-MM-DD` tag,
                // which `DESIRED_AGENDA_SQL` projects agenda dates from — so
                // `agenda_cache` must be rebuilt.
                "RebuildAgendaCache",
                "ReindexFtsReferences(E1)",
                "UpdateFtsBlock(E1)",
            ],
        );
    }

    /// #2658 focused sentinel: an `edit_block` with the `tag` hint MUST
    /// enqueue `RebuildAgendaCache` (a date-tag rename changes which agenda
    /// rows exist). Kept separate from the exact-order pin above so the
    /// intent survives future reordering of the tag sub-arm.
    #[test]
    fn invalidations_for_op_edit_block_tag_hint_rebuilds_agenda_cache_2658() {
        let r = make_record("edit_block", r#"{"block_id":"E1"}"#, Some("E1"));
        let tasks = invalidations_for_op(&r, Some("tag"), None).unwrap();
        assert!(
            contains_kind(&tasks, &MaterializeTask::RebuildAgendaCache),
            "edit_block(tag) must enqueue RebuildAgendaCache; got {:?}",
            labels(&tasks),
        );
    }

    #[test]
    fn invalidations_for_op_edit_block_with_page_hint_includes_pages_cache() {
        let r = make_record("edit_block", r#"{"block_id":"E2"}"#, Some("E2"));
        let tasks = invalidations_for_op(&r, Some("page"), None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "ReindexBlockLinks(E2)",
                "ReindexBlockTagRefs(E2)",
                "RebuildPagesCache",
                "ReindexFtsReferences(E2)",
                "UpdateFtsBlock(E2)",
            ],
        );
    }

    #[test]
    fn invalidations_for_op_edit_block_with_content_hint_skips_global_caches() {
        let r = make_record("edit_block", r#"{"block_id":"E3"}"#, Some("E3"));
        let tasks = invalidations_for_op(&r, Some("content"), None).unwrap();
        // Content edits never invalidate the tags/pages/agenda caches —
        // this is the perf carve-out the hint exists for. Its first line is
        // what a `((ULID))` to it indexes as, so its referrers re-strip
        // (#6277 B3).
        assert_eq!(
            labels(&tasks),
            vec![
                "ReindexBlockLinks(E3)",
                "ReindexBlockTagRefs(E3)",
                "ReindexFtsReferences(E3)",
                "UpdateFtsBlock(E3)",
            ],
        );
    }

    #[test]
    fn invalidations_for_op_edit_block_without_hint_falls_back_to_full_fan_out() {
        let r = make_record("edit_block", r#"{"block_id":"E4"}"#, Some("E4"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "ReindexBlockLinks(E4)",
                "ReindexBlockTagRefs(E4)",
                "RebuildTagsCache",
                "RebuildPagesCache",
                "RebuildAgendaCache",
                // #3296: the fallback is the CONSERVATIVE set, so it must be a
                // superset of `Some("tag")` ∪ `Some("page")` — including the
                // per-block reference reindex both of those arms push.
                "ReindexFtsReferences(E4)",
                "UpdateFtsBlock(E4)",
            ],
        );
    }

    /// #3296 gap 2 — the no-hint fallback must be a genuine SUPERSET of the two
    /// concrete `block_type_hint` arms, not just of their GLOBAL rebuilds.
    ///
    /// This is the invariant the pinning test above froze the violation of: it
    /// asserted an explicit list, so a task missing from BOTH the list and the
    /// code read as agreement. Comparing the arms against each other instead
    /// makes the omission structural — the fallback cannot silently drop a task
    /// a narrower, better-informed arm considers necessary.
    #[test]
    fn invalidations_for_op_edit_block_no_hint_is_a_superset_of_every_hinted_arm() {
        let r = make_record("edit_block", r#"{"block_id":"E4"}"#, Some("E4"));
        let fallback = labels(&invalidations_for_op(&r, None, None).unwrap());
        for hint in ["tag", "page", "content"] {
            for task in labels(&invalidations_for_op(&r, Some(hint), None).unwrap()) {
                assert!(
                    fallback.contains(&task),
                    "the no-hint edit_block fallback (documented as \"the full conservative \
                     set\") omits {task}, which the Some(\"{hint}\") arm enqueues — undo/redo \
                     and inbound sync take the no-hint path (#3296), so anything a hinted \
                     arm needs the fallback needs too. Fallback: {fallback:?}",
                );
            }
        }
    }

    /// #3296 gap 1 — a `create_block` carrying inline `[[ULID]]` content must
    /// enqueue the link reindex, because that task's handler is the SOLE writer
    /// of the `page_link_cache` rollup. Before the fix only `edit_block` did, so
    /// a create-with-content's edges reached `block_links` but never the rollup
    /// the Graph view reads.
    #[test]
    fn invalidations_for_op_create_block_enqueues_link_reindex_3296() {
        for block_type in ["content", "page", "tag"] {
            let payload = format!(r#"{{"block_id":"CL1","block_type":"{block_type}"}}"#);
            let r = make_record("create_block", &payload, Some("CL1"));
            let tasks = invalidations_for_op(&r, None, None).unwrap();
            assert!(
                labels(&tasks).contains(&"ReindexBlockLinks(CL1)".to_owned()),
                "create_block({block_type}) must enqueue ReindexBlockLinks — it is the only \
                 per-block maintainer of page_link_cache (#3296); got {:?}",
                labels(&tasks),
            );
        }
    }

    // ── delete / restore / purge (full cache rebuild) ───────────────

    fn full_rebuild_labels() -> Vec<String> {
        FULL_CACHE_REBUILD_TASKS.iter().map(task_label).collect()
    }

    /// The set a delete or a restore takes from `set` (#6522).
    fn without_page_ids(set: &[String]) -> Vec<String> {
        let kept: Vec<String> = set
            .iter()
            .filter(|l| l.as_str() != "RebuildPageIds")
            .cloned()
            .collect();
        assert_eq!(
            kept.len() + 1,
            set.len(),
            "the set must hold RebuildPageIds once"
        );
        kept
    }

    /// #6522: a delete or a restore changes no input of `page_id` /
    /// `space_id`, so neither enqueues the vault-wide `RebuildPageIds`,
    /// whatever the hint; a purge keeps it.
    #[test]
    fn only_a_purge_enqueues_rebuild_page_ids_among_lifecycle_ops_6522() {
        for hint in [None, Some("content"), Some("page"), Some("tag")] {
            for (op_type, keeps) in [
                ("delete_block", false),
                ("restore_block", false),
                ("purge_block", true),
            ] {
                let r = make_record(op_type, r#"{"block_id":"L1"}"#, Some("L1"));
                let tasks = invalidations_for_op(&r, hint, None).unwrap();
                assert_eq!(
                    contains_kind(&tasks, &MaterializeTask::RebuildPageIds),
                    keeps,
                    "{op_type} (hint {hint:?}); got {:?}",
                    labels(&tasks),
                );
            }
        }
    }

    #[test]
    fn invalidations_for_op_delete_block_includes_full_cache_rebuild() {
        let r = make_record("delete_block", r#"{"block_id":"D1"}"#, Some("D1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        let mut want = without_page_ids(&full_rebuild_labels());
        want.push("RemoveFtsBlock(D1)".into());
        assert_eq!(labels(&tasks), want);
    }

    #[test]
    fn invalidations_for_op_restore_block_includes_full_cache_rebuild() {
        let r = make_record("restore_block", r#"{"block_id":"R1"}"#, Some("R1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        let mut want = without_page_ids(&full_rebuild_labels());
        // #4209: the per-block link reindex that re-links the referrers which
        // were declined while this block was tombstoned (and re-derives the
        // block's own outbound edges). Ordered before the FTS task, matching
        // the arm.
        want.push("ReindexBlockLinks(R1)".into());
        // Restore re-adds to FTS rather than removing.
        want.push("UpdateFtsBlock(R1)".into());
        assert_eq!(labels(&tasks), want);
    }

    #[test]
    fn invalidations_for_op_purge_block_includes_full_cache_rebuild() {
        let r = make_record("purge_block", r#"{"block_id":"P1"}"#, Some("P1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        let mut want = full_rebuild_labels();
        want.push("RemoveFtsBlock(P1)".into());
        assert_eq!(labels(&tasks), want);
    }

    // ── #2037 pt2: content-block lifecycle narrowing ────────────────

    fn content_rebuild_labels() -> Vec<String> {
        CONTENT_LIFECYCLE_REBUILD_TASKS
            .iter()
            .map(task_label)
            .collect()
    }

    /// #2037 pt2 / #2934: a CONTENT-block delete drops the page-row
    /// `RebuildPagesCache` rebuild (#2037 pt2) and the whole-vault
    /// `RebuildTagInheritanceCache` (#2934 — the delete command tx already
    /// maintains `block_tag_inherited` incrementally, proven equivalent to the
    /// full rebuild), but RETAINS `RebuildTagsCache` (its `usage_count` counts
    /// content-block tag refs — #2172 review fix) and every other lifecycle
    /// rebuild. The exact set is pinned so a future edit cannot silently re-add
    /// or drop a task.
    #[test]
    fn invalidations_for_op_delete_content_block_skips_pages_cache() {
        let r = make_record("delete_block", r#"{"block_id":"D1"}"#, Some("D1"));
        let tasks = invalidations_for_op(&r, Some("content"), None).unwrap();
        let mut want = without_page_ids(&content_rebuild_labels());
        want.push("RemoveFtsBlock(D1)".into());
        assert_eq!(
            labels(&tasks),
            want,
            "content delete must emit the narrowed set + RemoveFtsBlock",
        );
        // Regression sentinel: the page-row O(pages) rebuild must NOT appear.
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildPagesCache),
            "content delete must NOT enqueue RebuildPagesCache; got {:?}",
            labels(&tasks),
        );
        // ...but RebuildTagsCache MUST be retained — `usage_count` aggregates
        // content-block tag refs, so a content delete changes it (#2172).
        assert!(
            contains_kind(&tasks, &MaterializeTask::RebuildTagsCache),
            "content delete MUST retain RebuildTagsCache (usage_count); got {:?}",
            labels(&tasks),
        );
        // #2934 regression sentinel: the whole-vault inheritance rebuild must
        // NOT appear — the delete command tx maintains `block_tag_inherited`
        // incrementally (proven by
        // `delete_content_subtree_inheritance_matches_full_rebuild_2934`).
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildTagInheritanceCache),
            "content delete must NOT enqueue the vault-wide RebuildTagInheritanceCache (#2934); got {:?}",
            labels(&tasks),
        );
    }

    /// #5295: a content RESTORE does not narrow. The #1884 ancestor-chain walk
    /// can bring back a trashed page, whose `pages_cache` row only
    /// `RebuildPagesCache` re-inserts.
    #[test]
    fn invalidations_for_op_restore_content_block_keeps_the_full_set_5295() {
        let r = make_record("restore_block", r#"{"block_id":"R1"}"#, Some("R1"));
        let tasks = invalidations_for_op(&r, Some("content"), None).unwrap();
        let mut want = without_page_ids(&full_rebuild_labels());
        // #4209: see `invalidations_for_op_restore_block_includes_full_cache_rebuild`.
        want.push("ReindexBlockLinks(R1)".into());
        want.push("UpdateFtsBlock(R1)".into());
        assert_eq!(labels(&tasks), want);
    }

    #[test]
    fn invalidations_for_op_purge_content_block_skips_pages_cache() {
        let r = make_record("purge_block", r#"{"block_id":"P1"}"#, Some("P1"));
        let tasks = invalidations_for_op(&r, Some("content"), None).unwrap();
        let mut want = content_rebuild_labels();
        want.push("RemoveFtsBlock(P1)".into());
        assert_eq!(labels(&tasks), want);
        assert!(!contains_kind(&tasks, &MaterializeTask::RebuildPagesCache));
        assert!(contains_kind(&tasks, &MaterializeTask::RebuildTagsCache));
        // #2934: the purge cascade removes the subtree's inherited rows in-tx
        // (proven by
        // `purge_content_subtree_inheritance_matches_full_rebuild_2934`), so the
        // vault-wide rebuild is dropped.
        assert!(!contains_kind(
            &tasks,
            &MaterializeTask::RebuildTagInheritanceCache
        ));
    }

    /// #2037 pt2 correctness guard: a PAGE-block delete keeps the FULL set
    /// (its lifecycle DOES change `pages_cache`). Pins that the narrowing
    /// does not trigger for page blocks.
    #[test]
    fn invalidations_for_op_delete_page_block_keeps_full_cache_rebuild() {
        let r = make_record("delete_block", r#"{"block_id":"PG1"}"#, Some("PG1"));
        let tasks = invalidations_for_op(&r, Some("page"), None).unwrap();
        let mut want = without_page_ids(&full_rebuild_labels());
        want.push("RemoveFtsBlock(PG1)".into());
        assert_eq!(labels(&tasks), want, "page delete must keep the full set");
        assert!(contains_kind(&tasks, &MaterializeTask::RebuildPagesCache));
        assert!(contains_kind(&tasks, &MaterializeTask::RebuildTagsCache));
    }

    /// #2037 pt2 correctness guard: a TAG-block delete keeps the FULL set
    /// (its lifecycle DOES change `tags_cache`). The narrowing is gated on
    /// exactly `Some("content")`, so a tag hint falls through to the full
    /// default.
    #[test]
    fn invalidations_for_op_delete_tag_block_keeps_full_cache_rebuild() {
        let r = make_record("delete_block", r#"{"block_id":"TG1"}"#, Some("TG1"));
        let tasks = invalidations_for_op(&r, Some("tag"), None).unwrap();
        let mut want = without_page_ids(&full_rebuild_labels());
        want.push("RemoveFtsBlock(TG1)".into());
        assert_eq!(labels(&tasks), want, "tag delete must keep the full set");
        assert!(contains_kind(&tasks, &MaterializeTask::RebuildTagsCache));
        assert!(contains_kind(&tasks, &MaterializeTask::RebuildPagesCache));
    }

    /// #2037 pt2: an absent hint (`None`) — the correctness-preserving
    /// default — keeps the full set for delete/restore/purge, matching the
    /// pre-#2037-pt2 behaviour. Pins that the narrowing never triggers
    /// without a positive `"content"` proof.
    #[test]
    fn invalidations_for_op_delete_unknown_hint_keeps_full_cache_rebuild() {
        let r = make_record("delete_block", r#"{"block_id":"U1"}"#, Some("U1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        let mut want = without_page_ids(&full_rebuild_labels());
        want.push("RemoveFtsBlock(U1)".into());
        assert_eq!(labels(&tasks), want);
        // Also a genuinely-unknown string hint stays full (defensive).
        let tasks_unknown = invalidations_for_op(&r, Some("widget"), None).unwrap();
        assert_eq!(labels(&tasks_unknown), want);
    }

    /// #2037 pt2 / #2172 / #2934: lock the narrowed set's exact membership — it
    /// is the full set MINUS exactly `RebuildPagesCache` (#2037 pt2 — the
    /// page-row rebuild) and `RebuildTagInheritanceCache` (#2934 — maintained
    /// in-tx by the lifecycle command), nothing else added or removed.
    /// `RebuildTagsCache` is RETAINED because its `usage_count` aggregates
    /// content-block tag refs (#2172 review).
    #[test]
    fn content_lifecycle_set_is_full_minus_pages_cache_and_tag_inheritance() {
        let full: Vec<String> = full_rebuild_labels();
        let narrowed: Vec<String> = content_rebuild_labels();
        let expected: Vec<String> = full
            .iter()
            .filter(|l| {
                l.as_str() != "RebuildPagesCache" && l.as_str() != "RebuildTagInheritanceCache"
            })
            .cloned()
            .collect();
        assert_eq!(
            narrowed, expected,
            "CONTENT_LIFECYCLE_REBUILD_TASKS must be FULL minus exactly the \
             page-row RebuildPagesCache (#2037 pt2) and the vault-wide \
             RebuildTagInheritanceCache (#2934), preserving order",
        );
        assert!(
            narrowed.iter().any(|l| l == "RebuildTagsCache"),
            "RebuildTagsCache MUST be retained (usage_count aggregates content refs)",
        );
        // #2934 regression sentinel: the vault-wide inheritance rebuild is gone.
        assert!(
            !narrowed.iter().any(|l| l == "RebuildTagInheritanceCache"),
            "RebuildTagInheritanceCache must NOT be in the content lifecycle set (#2934)",
        );
    }

    /// #2265 / #2667 — the DEBOUNCED global inbound-sync fan-out is FULL minus
    /// `RebuildTagInheritanceCache` (#2265, already refreshed synchronously and
    /// scoped by `import_and_project`'s `TagScope` handling) AND minus
    /// `RebuildBlockTagRefsCache` (#2667, now driven per-changed-block by
    /// `inbound_sync_block_tag_refs_tasks`), preserving order. `RebuildPageIds`
    /// in particular MUST stay: it is how a moved subtree's descendants
    /// converge on their new `page_id` after an inbound structural move.
    #[test]
    fn inbound_sync_set_is_full_minus_tag_inheritance_and_block_tag_refs() {
        let full: Vec<String> = full_rebuild_labels();
        let narrowed: Vec<String> = INBOUND_SYNC_CACHE_REBUILD_TASKS
            .iter()
            .map(task_label)
            .collect();
        let expected: Vec<String> = full
            .iter()
            .filter(|l| {
                l.as_str() != "RebuildTagInheritanceCache"
                    && l.as_str() != "RebuildBlockTagRefsCache"
            })
            .cloned()
            .collect();
        assert_eq!(
            narrowed, expected,
            "INBOUND_SYNC_CACHE_REBUILD_TASKS must be FULL minus only the \
             tag-inheritance rebuild (#2265) and the block-tag-refs rebuild \
             (#2667, now per-changed-block), preserving order",
        );
        assert!(
            narrowed.iter().any(|l| l == "RebuildPageIds"),
            "RebuildPageIds MUST be retained (inbound move → descendants' page_id)",
        );
        assert!(
            !narrowed.iter().any(|l| l == "RebuildBlockTagRefsCache"),
            "#2667: RebuildBlockTagRefsCache MUST NOT be in the global set \
             (it is driven per-changed-block by inbound_sync_block_tag_refs_tasks)",
        );
    }

    /// #417 / #2042 — the full-table `RebuildPagesCacheCounts` recompute is
    /// enqueued per-op ONLY by the cohort lifecycle ops (delete / restore /
    /// purge). #2042 moved their page-wide count recompute off the foreground
    /// tx onto the background queue, so those ops now enqueue it (for every
    /// block-type hint). The bounded single-block ops (create / edit / move)
    /// still maintain their counts SYNCHRONOUSLY in-tx and must NOT enqueue the
    /// O(pages) full-table pass — that is the #417 invariant this still pins.
    #[test]
    fn rebuild_pages_cache_counts_enqueued_only_for_cohort_lifecycle_ops() {
        let probe = MaterializeTask::RebuildPagesCacheCounts;

        // Single-block ops keep synchronous in-tx counts — NO full-table pass.
        let no_counts: &[(&str, &str, Option<&str>)] = &[
            (
                "create_block",
                r#"{"block_id":"X1","block_type":"page"}"#,
                None,
            ),
            (
                "create_block",
                r#"{"block_id":"X2","block_type":"content"}"#,
                None,
            ),
            ("edit_block", r#"{"block_id":"X3"}"#, Some("page")),
            ("edit_block", r#"{"block_id":"X4"}"#, Some("content")),
            ("edit_block", r#"{"block_id":"X5"}"#, None),
            ("move_block", r#"{"block_id":"X9"}"#, None),
        ];
        for (op_type, payload, hint) in no_counts {
            let r = make_record(op_type, payload, Some("XID"));
            let tasks = invalidations_for_op(&r, *hint, None).unwrap();
            assert!(
                !contains_kind(&tasks, &probe),
                "op `{op_type}` (hint {hint:?}) keeps synchronous per-op counts and must \
                 NOT enqueue the full-table RebuildPagesCacheCounts (#417); got {:?}",
                labels(&tasks),
            );
        }

        // #2042: cohort lifecycle ops defer the page-wide count recompute to the
        // background queue, so they DO enqueue it — for every block-type hint
        // (a content-block delete still changes its owning page's counts).
        let with_counts: &[(&str, Option<&str>)] = &[
            ("delete_block", None),
            ("delete_block", Some("content")),
            ("restore_block", None),
            ("restore_block", Some("content")),
            ("purge_block", None),
            ("purge_block", Some("content")),
        ];
        for (op_type, hint) in with_counts {
            let r = make_record(op_type, r#"{"block_id":"X6"}"#, Some("X6"));
            let tasks = invalidations_for_op(&r, *hint, None).unwrap();
            assert!(
                contains_kind(&tasks, &probe),
                "#2042: op `{op_type}` (hint {hint:?}) must enqueue the background \
                 RebuildPagesCacheCounts (deferred count recompute); got {:?}",
                labels(&tasks),
            );
        }
    }

    // ── tag mutations ────────────────────────────────────────────────

    /// #676: `add_tag` enqueues a SCOPED `RefreshTagUsageCount(tag_id)`
    /// instead of the former full O(vault) `RebuildTagsCache`. The agenda
    /// family is unchanged.
    ///
    /// #2669: `add_tag` KEEPS `RebuildTagInheritanceCache` (unlike remove_tag /
    /// move_block). Its in-tx `propagate_tag_to_descendants` is effective-tag
    /// complete but a plain `INSERT OR IGNORE` that can leave a stale
    /// `inherited_from` provenance when a closer ancestor is tagged after a
    /// farther one, so the state is not byte-identical to the full rebuild —
    /// hence the rebuild is retained (see arm comment +
    /// `add_tag_nested_diverges_from_rebuild_provenance_only_2669`).
    #[test]
    fn invalidations_for_op_add_tag_uses_scoped_tag_refresh() {
        let r = make_record(
            "add_tag",
            r#"{"block_id":"BLK1","tag_id":"TAG1"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "RefreshTagUsageCount(TAG1)",
                "RebuildAgendaCache",
                "RebuildTagInheritanceCache",
            ],
        );
        // #676 regression sentinel: the full O(vault) rebuild MUST NOT be
        // enqueued for a well-formed tag op.
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildTagsCache),
            "add_tag must not enqueue the full O(vault) RebuildTagsCache; got {:?}",
            labels(&tasks),
        );
        // #2186 regression sentinel: a tag edge can never change the
        // projected agenda, so no projected rebuild may be enqueued.
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildProjectedAgendaCache),
            "add_tag must not enqueue RebuildProjectedAgendaCache; got {:?}",
            labels(&tasks),
        );
    }

    /// #676: `remove_tag` shares the arm — same scoped refresh of the
    /// affected tag, no full rebuild.
    ///
    /// #2669: `remove_tag` also DROPS `RebuildTagInheritanceCache` — the in-tx
    /// `remove_inherited_tag` reproduces the full rebuild byte-for-byte
    /// (nearest-ancestor re-attribution), so the vault-wide recompute is pure
    /// waste. (AddTag KEEPS it — see that arm's comment / test.)
    ///
    /// #3923: that byte-for-byte claim was only made true by removing the
    /// `NOT IN block_tags` exclusion from `remove_inherited_tag`; with no
    /// rebuild backstop on this arm, the row it used to drop was durable wrong
    /// state. See the `AddTag | RemoveTag` arm's comment.
    #[test]
    fn invalidations_for_op_remove_tag_uses_scoped_tag_refresh() {
        let r = make_record(
            "remove_tag",
            r#"{"block_id":"BLK1","tag_id":"TAG1"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec!["RefreshTagUsageCount(TAG1)", "RebuildAgendaCache"],
        );
        // #2669 regression sentinel: remove_tag must NOT enqueue the
        // whole-vault inheritance rebuild (the incremental covers it).
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildTagInheritanceCache),
            "remove_tag must not enqueue the vault-wide RebuildTagInheritanceCache (#2669); got {:?}",
            labels(&tasks),
        );
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildTagsCache),
            "remove_tag must not enqueue the full O(vault) RebuildTagsCache; got {:?}",
            labels(&tasks),
        );
        // #2186 regression sentinel: a tag edge can never change the
        // projected agenda, so no projected rebuild may be enqueued.
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildProjectedAgendaCache),
            "remove_tag must not enqueue RebuildProjectedAgendaCache; got {:?}",
            labels(&tasks),
        );
    }

    /// #676: a corrupt tag-op payload (no parseable `tag_id`) falls back to
    /// the full `RebuildTagsCache` rather than silently skipping the tags
    /// cache — correctness over the perf win when the scope is unknown.
    #[test]
    fn invalidations_for_op_add_tag_missing_tag_id_falls_back_to_full_rebuild() {
        let r = make_record("add_tag", r#"{"block_id":"BLK1"}"#, Some("BLK1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "RebuildTagsCache",
                "RebuildAgendaCache",
                "RebuildTagInheritanceCache",
            ],
        );
        assert!(
            !contains_kind(
                &tasks,
                &MaterializeTask::RefreshTagUsageCount {
                    tag_id: Arc::from("x")
                }
            ),
            "missing tag_id must NOT enqueue a scoped (empty-id) refresh; got {:?}",
            labels(&tasks),
        );
    }

    // ── property mutations ───────────────────────────────────────────

    #[test]
    fn invalidations_for_op_set_property_includes_agenda_caches() {
        let r = make_record(
            "set_property",
            r#"{"block_id":"BLK1","key":"due"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec!["RebuildAgendaCache", "UpdateProjectedAgendaBlock(BLK1)"],
        );
    }

    #[test]
    fn invalidations_for_op_delete_property_matches_set_property() {
        let r = make_record(
            "delete_property",
            r#"{"block_id":"BLK1","key":"due"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec!["RebuildAgendaCache", "UpdateProjectedAgendaBlock(BLK1)"],
        );
    }

    /// #5841: a definition rebuilds the agenda only when it, or the one it
    /// replaced, is a `date`: only then do the key's values enter or leave
    /// `value_date`.
    #[test]
    fn invalidations_for_op_set_property_def_rebuilds_agenda_only_around_a_date() {
        let def = |def: &str, prior: &str| {
            let payload = format!(r#"{{"space_id":"SP1","key":"k","def":{def},"prior":{prior}}}"#);
            let r = make_record("set_property_def", &payload, Some("SP1"));
            labels(&invalidations_for_op(&r, None, None).unwrap())
        };
        let date = r#"{"value_type":"date","options":null}"#;
        let text = r#"{"value_type":"text","options":null}"#;
        assert_eq!(
            def(date, "null"),
            vec!["RebuildAgendaCache"],
            "a date create"
        );
        assert_eq!(
            def("null", date),
            vec!["RebuildAgendaCache"],
            "a date delete"
        );
        assert!(def(text, "null").is_empty(), "a text create moves no date");
        assert!(def("null", text).is_empty(), "a text delete moves no date");
    }

    /// #5841: a rename or a merge moves dates between keys, and the agenda
    /// names the key each came from.
    #[test]
    fn invalidations_for_op_rename_and_merge_rebuild_the_agenda() {
        for (op_type, payload) in [
            (
                "rename_property_key",
                r#"{"space_id":"SP1","old_key":"project","new_key":"area"}"#,
            ),
            (
                "rewrite_properties",
                r#"{"space_id":"SP1","reason":"merge","defs":[],"values":[]}"#,
            ),
        ] {
            let r = make_record(op_type, payload, Some("SP1"));
            assert_eq!(
                labels(&invalidations_for_op(&r, None, None).unwrap()),
                vec!["RebuildAgendaCache"],
                "{op_type}"
            );
        }
    }

    /// #2037: an ordinary (non-date, non-agenda-key) `set_property` enqueues
    /// NEITHER agenda rebuild — the property cannot feed either agenda cache.
    #[test]
    fn invalidations_for_op_set_property_plain_key_skips_both_agenda_caches() {
        let r = make_record(
            "set_property",
            r#"{"block_id":"BLK1","key":"status","value_text":"done"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert!(
            tasks.is_empty(),
            "a plain property set must enqueue no cache rebuilds, got {:?}",
            labels(&tasks),
        );
    }

    /// #2037: a `repeat` set drives ONLY the projected (repeating) agenda cache,
    /// not the flat agenda cache (which keys off date values, not `repeat`).
    /// #5423: and only the op's own block of it.
    #[test]
    fn invalidations_for_op_set_property_repeat_key_only_projected() {
        let r = make_record(
            "set_property",
            r#"{"block_id":"BLK1","key":"repeat","value_text":"FREQ=DAILY"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(labels(&tasks), vec!["UpdateProjectedAgendaBlock(BLK1)"]);
    }

    /// #5423: removing `repeat` drops the block's rows through the same
    /// per-block task (plus the conservative agenda rebuild every
    /// `delete_property` keeps).
    #[test]
    fn invalidations_for_op_delete_property_repeat_updates_one_block_5423() {
        let r = make_record(
            "delete_property",
            r#"{"block_id":"BLK1","key":"repeat"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec!["RebuildAgendaCache", "UpdateProjectedAgendaBlock(BLK1)"],
        );
    }

    /// #5423: `template` re-scopes every block on the page, so both its set
    /// and its delete keep the full projected rebuild. #6659: they also
    /// recount the tags, whose counts leave template pages out.
    #[test]
    fn invalidations_for_op_template_key_keeps_full_projected_rebuild_5423() {
        for (op_type, payload) in [
            (
                "set_property",
                r#"{"block_id":"BLK1","key":"template","value_bool":true}"#,
            ),
            ("delete_property", r#"{"block_id":"BLK1","key":"template"}"#),
        ] {
            let r = make_record(op_type, payload, Some("BLK1"));
            let tasks = invalidations_for_op(&r, None, None).unwrap();
            assert_eq!(
                labels(&tasks),
                vec![
                    "RebuildAgendaCache",
                    "RebuildProjectedAgendaCache",
                    "RebuildTagsCache"
                ],
                "{op_type} template must rebuild the whole projected cache and the tag counts",
            );
        }
    }

    /// #2037: a date-VALUED property of any key drives BOTH agenda caches.
    #[test]
    fn invalidations_for_op_set_property_date_value_enqueues_both() {
        let r = make_record(
            "set_property",
            r#"{"block_id":"BLK1","key":"reminder","value_date":"2026-01-01"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec!["RebuildAgendaCache", "UpdateProjectedAgendaBlock(BLK1)"],
        );
    }

    /// #2037: `delete_property` of a plain key keeps the agenda rebuild (the
    /// deleted value's date-ness is unknown) but skips the projected one (only
    /// recurrence/date-column keys feed it).
    #[test]
    fn invalidations_for_op_delete_property_plain_key_keeps_agenda_only() {
        let r = make_record(
            "delete_property",
            r#"{"block_id":"BLK1","key":"status"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(labels(&tasks), vec!["RebuildAgendaCache"]);
    }

    /// #2037: a corrupt property payload falls back to BOTH agenda rebuilds
    /// rather than silently skipping a needed one.
    #[test]
    fn invalidations_for_op_set_property_corrupt_payload_falls_back() {
        let r = make_record("set_property", r#"{"block_id":"BLK1"}"#, Some("BLK1"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec!["RebuildAgendaCache", "RebuildProjectedAgendaCache"],
        );
    }

    /// #2037 regression (agaric-reviewer): the RESERVED column-backed key
    /// `due_date` (→ `blocks.due_date`, read by both agenda caches) must rebuild
    /// BOTH even when CLEARED (value_date=None), since its date-ness can't be
    /// inferred from the payload — it lives in a column, not `value_date`.
    #[test]
    fn invalidations_for_op_set_property_due_date_cleared_rebuilds_both() {
        let r = make_record(
            "set_property",
            r#"{"block_id":"BLK1","key":"due_date","value_text":null,"value_date":null}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec!["RebuildAgendaCache", "UpdateProjectedAgendaBlock(BLK1)"],
            "clearing the reserved due_date column must refresh both agenda caches",
        );
    }

    /// #2037 regression: same for the reserved `scheduled_date` column key.
    #[test]
    fn invalidations_for_op_set_property_scheduled_date_cleared_rebuilds_both() {
        let r = make_record(
            "set_property",
            r#"{"block_id":"BLK1","key":"scheduled_date","value_date":null}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec!["RebuildAgendaCache", "UpdateProjectedAgendaBlock(BLK1)"],
        );
    }

    /// #2037 regression: `todo_state` (→ `blocks.todo_state`) feeds ONLY the
    /// projected cache's `todo_state != 'DONE'` filter — marking a repeating
    /// block DONE must drop it from `projected_agenda_cache`. It does NOT feed
    /// the flat agenda cache.
    #[test]
    fn invalidations_for_op_set_property_todo_state_rebuilds_projected_only() {
        let r = make_record(
            "set_property",
            r#"{"block_id":"BLK1","key":"todo_state","value_text":"DONE"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(labels(&tasks), vec!["UpdateProjectedAgendaBlock(BLK1)"]);
    }

    /// #5275: a `space` set re-homes the page group, so the space-scoped
    /// link and tag roll-ups are rebuilt, and (#5426) the page-link cache
    /// whose `space_id` the graph read filters on; it is not an agenda key.
    /// #6209: the inline tag refs are re-derived first, since a moved tag's
    /// refs from its old space must go.
    #[test]
    fn invalidations_for_op_set_property_space_rebuilds_link_and_tag_counts_5275() {
        let r = make_record(
            "set_property",
            r#"{"block_id":"BLK1","key":"space","value_ref":"SPACEB"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "RebuildBlockTagRefsCache",
                "RebuildTagsCache",
                "RebuildPagesCacheCounts",
                "RebuildPageLinkCache"
            ],
        );
    }

    /// #5275: clearing `space` moves the group out of its space the same way
    /// (plus the conservative agenda rebuild every `delete_property` keeps).
    #[test]
    fn invalidations_for_op_delete_property_space_rebuilds_link_and_tag_counts_5275() {
        let r = make_record(
            "delete_property",
            r#"{"block_id":"BLK1","key":"space"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "RebuildAgendaCache",
                "RebuildBlockTagRefsCache",
                "RebuildTagsCache",
                "RebuildPagesCacheCounts",
                "RebuildPageLinkCache"
            ],
        );
    }

    // ── move_block ───────────────────────────────────────────────────

    #[test]
    fn invalidations_for_op_move_block_includes_inheritance_page_ids_and_pages_cache() {
        let r = make_record(
            "move_block",
            r#"{"block_id":"BLK1","new_position":0}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        // #2200: a move re-derives `page_id`/`space_id` for the moved subtree
        // in-tx (`rederive_page_and_space_ids`), so the whole-vault
        // `RebuildPageIds` is dropped. The page-cache rebuild is KEPT and
        // observes the already-corrected membership. #627: the page-link
        // roll-up cache is keyed by source `page_id`, so a cross-page move
        // must rebuild it too or link attribution goes stale on both pages.
        // #2669: `RebuildTagInheritanceCache` is also dropped — the in-tx
        // `recompute_subtree_inheritance` already reproduces the full rebuild
        // for the moved subtree (the only scope a move can affect).
        assert_eq!(
            labels(&tasks),
            vec![
                // #4200: a move can tombstone a subtree (#4112's sweep), and
                // `tags_cache.usage_count` counts only live holders — so the
                // conservative (hint-absent) set carries the tags rebuild.
                "RebuildTagsCache",
                "RebuildPagesCache",
                "RebuildPageLinkCache",
                // #2657: a move changes `page_id`; `DESIRED_AGENDA_SQL` excludes
                // template-page blocks, so a move across the template boundary
                // must rebuild the (non-projected) agenda cache too.
                "RebuildAgendaCache",
                // #2196: a move can flip the owning page's template status,
                // so the projected-agenda cache must be rebuilt to stay
                // authoritative (it excludes template-page repeating blocks).
                "RebuildProjectedAgendaCache",
            ],
        );
        // #2200 sentinel: the whole-vault page-id rebuild is dropped — the
        // in-tx rederive already corrects the moved subtree's page_id/space_id.
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildPageIds),
            "move_block must not enqueue the vault-wide RebuildPageIds (#2200)",
        );
        // #2669 sentinel: the whole-vault inheritance rebuild is dropped — the
        // in-tx recompute_subtree_inheritance already covers the moved subtree.
        assert!(
            !contains_kind(&tasks, &MaterializeTask::RebuildTagInheritanceCache),
            "move_block must not enqueue the vault-wide RebuildTagInheritanceCache (#2669)",
        );
    }

    /// #2657 focused sentinel: `move_block` MUST enqueue `RebuildAgendaCache`
    /// — a cross-page move can move a dated block into or out of a `template`
    /// page, which every arm of `DESIRED_AGENDA_SQL` carves out.
    #[test]
    fn invalidations_for_op_move_block_rebuilds_agenda_cache_2657() {
        let r = make_record(
            "move_block",
            r#"{"block_id":"BLK1","new_position":0}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert!(
            contains_kind(&tasks, &MaterializeTask::RebuildAgendaCache),
            "move_block must enqueue RebuildAgendaCache; got {:?}",
            labels(&tasks),
        );
    }

    /// #2700: the three `page_id`-derived rebuilds MUST be present when the
    /// move hint is ABSENT (`None` — the remote-replay / inbound-sync / boot
    /// path, which never carries the hint). This is the conservative default
    /// that guarantees a cross-device move can never under-invalidate.
    #[test]
    fn invalidations_for_op_move_block_hint_absent_keeps_full_page_set_2700() {
        let r = make_record(
            "move_block",
            r#"{"block_id":"BLK1","new_position":0}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        for probe in [
            MaterializeTask::RebuildPagesCache,
            MaterializeTask::RebuildPageLinkCache,
            MaterializeTask::RebuildProjectedAgendaCache,
        ] {
            assert!(
                contains_kind(&tasks, &probe),
                "hint-absent move must keep {probe:?}; got {:?}",
                labels(&tasks),
            );
        }
    }

    /// #2700: a proven CROSS-PAGE move (`Some(false)`) keeps the full page set
    /// — the reparent changes `page_id`, so page attribution, the source-page
    /// link roll-up, and the template carve-out can all go stale.
    #[test]
    fn invalidations_for_op_move_block_cross_page_keeps_full_page_set_2700() {
        let r = make_record(
            "move_block",
            r#"{"block_id":"BLK1","new_position":0}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, Some(false)).unwrap();
        assert_eq!(
            labels(&tasks),
            vec![
                "RebuildTagsCache",
                "RebuildPagesCache",
                "RebuildPageLinkCache",
                "RebuildAgendaCache",
                "RebuildProjectedAgendaCache",
            ],
            "cross-page move must keep the identical full set as the hint-absent path",
        );
    }

    /// #2700 (the core skip): a proven SAME-PAGE move (`Some(true)` — a
    /// same-parent reorder or a same-page indent) MUST skip exactly the three
    /// `page_id`-derived rebuilds while KEEPING `RebuildAgendaCache` (#2657,
    /// deliberately out of #2700 scope). This is the sole behavioural change of
    /// #2700, pinned as data.
    #[test]
    fn invalidations_for_op_move_block_same_page_skips_three_page_caches_2700() {
        let r = make_record(
            "move_block",
            r#"{"block_id":"BLK1","new_position":0}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, Some(true)).unwrap();
        // Exactly `RebuildAgendaCache` survives from the former four-task set.
        assert_eq!(
            labels(&tasks),
            vec!["RebuildAgendaCache"],
            "same-page move must skip the three page_id-derived rebuilds and keep only RebuildAgendaCache",
        );
        for probe in [
            MaterializeTask::RebuildPagesCache,
            MaterializeTask::RebuildPageLinkCache,
            MaterializeTask::RebuildProjectedAgendaCache,
            // #4200: the tags rebuild rides the same gate. `Some(true)` is only
            // claimable when the move swept nothing (`move_same_page_hint`), so
            // no tag's live-holder count can have changed.
            MaterializeTask::RebuildTagsCache,
        ] {
            assert!(
                !contains_kind(&tasks, &probe),
                "same-page move must NOT enqueue {probe:?}; got {:?}",
                labels(&tasks),
            );
        }
    }

    /// #3886 — the hint producer refuses to claim "same page" for a move whose
    /// `page_id` is NULL at BOTH ends.
    ///
    /// The `page_link_cache` roll-up key is `COALESCE(page_id, parent_id, id)`,
    /// so a page-less block is keyed on its PARENT. A reparent inside a
    /// page-less subtree therefore moves the key while `page_id` stays NULL —
    /// the raw `old == new` comparison the hint used to be reports "same page"
    /// and the fast path drops the very rebuild that would fix the key.
    #[test]
    fn move_same_page_hint_rejects_a_pageless_move_3886() {
        assert!(
            !move_same_page_hint(None, None, false),
            "a NULL → NULL move keeps `page_id` but MOVES the \
             COALESCE(page_id, parent_id, id) roll-up key, so it must not claim \
             the same-page fast path (#3886)"
        );
        assert!(
            move_same_page_hint(Some("PAGE1"), Some("PAGE1"), false),
            "#2700's optimisation must survive for the common case: an unchanged \
             REAL page cannot move the roll-up key"
        );
        for (old, new) in [
            (Some("PAGE1"), Some("PAGE2")),
            (Some("PAGE1"), None),
            (None, Some("PAGE1")),
        ] {
            assert!(
                !move_same_page_hint(old, new, false),
                "a changed page_id ({old:?} → {new:?}) is a cross-page reparent",
            );
        }
    }

    /// #3886 — and the arm that CONSUMES the hint must keep
    /// `RebuildPageLinkCache` for that page-less move.
    ///
    /// Paired with the producer test above so the guard is covered at both
    /// ends: the producer must not claim the fast path, and the consumer must
    /// enqueue the full roll-up rebuild when it is not claimed. The full
    /// rebuild — not a targeted `ReindexBlockLinks` — is the correct repair
    /// because the per-block stale-key sweep only visits `{parent_id, own id}`,
    /// which after the move is the NEW parent; the OLD parent's key is never
    /// revisited.
    #[test]
    fn invalidations_for_op_move_block_pageless_subtree_keeps_page_link_rebuild_3886() {
        let r = make_record(
            "move_block",
            r#"{"block_id":"BLK1","new_position":0}"#,
            Some("BLK1"),
        );
        // The hint production code computes for a reparent inside a page-less
        // subtree — NOT a hand-written `Some(false)`, so that reverting the
        // producer turns this test red.
        let hint = Some(move_same_page_hint(None, None, false));
        let tasks = invalidations_for_op(&r, None, hint).unwrap();
        assert!(
            contains_kind(&tasks, &MaterializeTask::RebuildPageLinkCache),
            "a reparent inside a page-less subtree moves the roll-up key from the \
             old parent to the new one, so the full page-link rebuild must be \
             enqueued; got {:?}",
            labels(&tasks),
        );
    }

    /// #4200 — the hint producer refuses to claim "same page" for a move that
    /// SWEPT the block into a tombstone cohort, even when the `page_id` is
    /// genuinely unchanged and genuinely a real page.
    ///
    /// #4112's `sweep_move_under_tombstoned_ancestor` doubles as a repair pass
    /// for a subtree that was ALREADY an invisible orphan, and that shape can
    /// be a same-parent REORDER — every page comparison says "unchanged" while
    /// the apply quietly tombstones the moved subtree. The narrowed set drops
    /// `RebuildTagsCache` and `RebuildPageLinkCache`, and both of those caches
    /// count only `deleted_at IS NULL` rows, so claiming the fast path there
    /// strands an over-count.
    ///
    /// To falsify: drop the `&& !swept_into_tombstone` term from
    /// [`move_same_page_hint`].
    #[test]
    fn move_same_page_hint_rejects_a_swept_move_4200() {
        assert!(
            !move_same_page_hint(Some("PAGE1"), Some("PAGE1"), true),
            "a move that swept its subtree into a tombstone cohort tombstoned \
             live tag holders, so it must not claim the narrowing fast path \
             even though its page_id never moved (#4200)"
        );
        assert!(
            move_same_page_hint(Some("PAGE1"), Some("PAGE1"), false),
            "#2700's optimisation must survive for the ordinary reorder: an \
             unchanged REAL page with no sweep changes no cache this arm gates"
        );
    }

    /// #4200 — and the arm that CONSUMES the hint must enqueue
    /// `RebuildTagsCache` for that swept move.
    ///
    /// Paired with the producer test above so the guard is covered at both
    /// ends. The hint is COMPUTED by the production producer rather than
    /// hand-written, so reverting either half turns this red.
    ///
    /// `tags_cache.usage_count` is the load-bearing column: `DESIRED_TAGS_SQL`
    /// counts a tag's holders through `JOIN blocks blk … WHERE blk.deleted_at
    /// IS NULL` on BOTH the `block_tags` and the `block_tag_refs` half, so a
    /// subtree the sweep tombstones drops out of the count and the cache
    /// over-counts until something rebuilds it.
    #[test]
    fn invalidations_for_op_move_block_swept_keeps_tags_rebuild_4200() {
        let r = make_record(
            "move_block",
            r#"{"block_id":"BLK1","new_position":0}"#,
            Some("BLK1"),
        );
        let swept = Some(move_same_page_hint(Some("PAGE1"), Some("PAGE1"), true));
        assert!(
            contains_kind(
                &invalidations_for_op(&r, None, swept).unwrap(),
                &MaterializeTask::RebuildTagsCache
            ),
            "a same-page move that swept a subtree into a tombstone must \
             enqueue RebuildTagsCache — the swept blocks stop counting toward \
             every tag they held (#4200); got {:?}",
            labels(&invalidations_for_op(&r, None, swept).unwrap()),
        );
        let clean = Some(move_same_page_hint(Some("PAGE1"), Some("PAGE1"), false));
        assert!(
            !contains_kind(
                &invalidations_for_op(&r, None, clean).unwrap(),
                &MaterializeTask::RebuildTagsCache
            ),
            "an ordinary same-page reorder tombstones nothing, so it must NOT \
             pay the vault-wide tags rebuild on the interactive path (#4200)",
        );
    }

    // ── attachments (no fan-out) ─────────────────────────────────────

    #[test]
    fn invalidations_for_op_add_attachment_returns_empty() {
        let r = make_record(
            "add_attachment",
            r#"{"attachment_id":"ATT1","block_id":"BLK1"}"#,
            Some("BLK1"),
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert!(tasks.is_empty(), "add_attachment must not enqueue tasks");
    }

    #[test]
    fn invalidations_for_op_delete_attachment_returns_empty() {
        let r = make_record("delete_attachment", r#"{"attachment_id":"ATT1"}"#, None);
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert!(tasks.is_empty(), "delete_attachment must not enqueue tasks");
    }

    /// #1260: `rename_attachment` previously fell into the removed `other`
    /// catch-all (an accidental no-op); it is now an explicit empty arm in
    /// the exhaustive `OpType` match. This pins that the fan-out stays empty
    /// — the behaviour is unchanged, only the safety is.
    #[test]
    fn invalidations_for_op_rename_attachment_returns_empty() {
        let r = make_record(
            "rename_attachment",
            r#"{"attachment_id":"ATT1","new_name":"x.png"}"#,
            None,
        );
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert!(tasks.is_empty(), "rename_attachment must not enqueue tasks");
    }

    // ── unknown / unparseable op (warn-only) ─────────────────────────

    /// #1260: a string that does not parse to any [`OpType`] (corrupt or
    /// forward-version `op_log` row) keeps the prior warn-and-drop
    /// behaviour — it is NOT a compile-time concern, since it is not a
    /// known variant. The exhaustive enum match below it guards the
    /// *known* variants; this guards the parse boundary.
    #[test]
    fn invalidations_for_op_unknown_op_returns_empty() {
        let r = make_record("future_unknown_op", "{}", None);
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        assert!(tasks.is_empty(), "unknown op_type must not enqueue tasks");
    }

    /// #1260: assert every known [`OpType`] variant routes through
    /// `invalidations_for_op` without panicking and that the typed-string
    /// round-trip the dispatch relies on is intact. The compile-time
    /// exhaustiveness of the enum match is the primary guarantee (a new
    /// variant breaks the build at the `match op_type` above); this is a
    /// runtime belt-and-braces that the `OpType::as_str` ↔ `FromStr`
    /// mapping every arm depends on stays round-trippable.
    #[test]
    fn invalidations_for_op_covers_every_op_type() {
        use std::str::FromStr;
        // Exhaustively enumerated by hand — kept in lockstep with the
        // `OpType` enum. The `let OpType::… = probe` destructure below is a
        // compile-time tripwire: a new variant makes this `match` non-
        // exhaustive and fails the build, flagging that this list (and the
        // dispatch arm) need updating.
        let all = [
            OpType::CreateBlock,
            OpType::EditBlock,
            OpType::DeleteBlock,
            OpType::RestoreBlock,
            OpType::PurgeBlock,
            OpType::MoveBlock,
            OpType::AddTag,
            OpType::RemoveTag,
            OpType::SetProperty,
            OpType::DeleteProperty,
            OpType::AddAttachment,
            OpType::DeleteAttachment,
            OpType::RenameAttachment,
            OpType::AddPageAlias,
            OpType::RemovePageAlias,
            OpType::SetPropertyDef,
            OpType::RenamePropertyKey,
            OpType::RewriteProperties,
            OpType::RenamePropertyOption,
        ];
        for probe in &all {
            // Round-trip guard: the dispatch parses the stored string back
            // to this exact variant.
            assert_eq!(
                OpType::from_str(probe.as_str()).unwrap(),
                *probe,
                "OpType::as_str ↔ FromStr must round-trip for {probe:?}",
            );
            // A payload that satisfies the one arm (`create_block`) that
            // parses its JSON; harmless for every other arm.
            let payload = r#"{"block_id":"COV1","block_type":"content"}"#;
            let r = make_record(probe.as_str(), payload, Some("COV1"));
            // Must not panic / must return Ok for every known variant.
            let _ = invalidations_for_op(&r, None, None).unwrap();
        }
    }

    /// #3920 — the CREATE-ONLY precondition that #3908's demotion guard rests
    /// on, made executable.
    ///
    /// `set_block_page_id_from_parent_in_tx` refuses to overwrite a non-NULL
    /// `blocks.page_id` with NULL. The safety argument is NOT "NULL is always
    /// wrong" — a purged parent makes NULL the correct final answer. It is that
    /// the incremental arm lacks the AUTHORITY to decide it: it copies only
    /// `parent.page_id`, which cannot tell "unstamped" from "no page". That
    /// holds only while every `SetBlockPageId` enqueue names a block whose
    /// `page_id` was just derived authoritatively by `resolve_owning_page` —
    /// i.e. while the CREATE arm below is the only site here that enqueues it.
    ///
    /// Add one on a MOVE or DELETE arm — paths where NULL genuinely is the
    /// intended outcome — and the guard silently inverts: it refuses a correct
    /// write, and the block keeps a stale non-NULL `page_id` with no error and
    /// no log line. The `debug_assert!`-turned-`tracing::error!` in the
    /// `SetBlockPageId` handler does not cover that; it watches the
    /// `Some(P1) → Some(P2)` shape, which is a different transition.
    ///
    /// So the invariant was documented at the guard and nowhere else. This is
    /// the executable form: `SetBlockPageId` appears for `CreateBlock` and for
    /// NO other op variant, across every `block_type_hint` / `move_same_page`
    /// combination the dispatch consults. `payload_for`'s `match` is
    /// exhaustive with no catch-all, so a new `OpType` fails the build here
    /// (and must then be added to `all` below) rather than escaping the sweep.
    ///
    /// To falsify: push a `MaterializeTask::SetBlockPageId` in the `MoveBlock`
    /// or `DeleteBlock` arm of [`invalidations_for_op`] and re-run.
    #[test]
    fn set_block_page_id_is_enqueued_only_by_the_create_arm_3920() {
        /// A payload the target arm can consume. Exhaustive by design — the
        /// compile-time tripwire for a newly added `OpType`. A new variant
        /// must be added HERE and to `all` below.
        fn payload_for(op: &OpType) -> &'static str {
            match op {
                OpType::CreateBlock => r#"{"block_id":"B1","block_type":"content"}"#,
                OpType::EditBlock
                | OpType::DeleteBlock
                | OpType::RestoreBlock
                | OpType::PurgeBlock
                | OpType::MoveBlock => r#"{"block_id":"B1"}"#,
                OpType::AddTag | OpType::RemoveTag => r#"{"block_id":"B1","tag_id":"T1"}"#,
                OpType::SetProperty | OpType::DeleteProperty => {
                    r#"{"block_id":"B1","key":"due","value_date":"2026-01-01"}"#
                }
                OpType::AddAttachment | OpType::DeleteAttachment | OpType::RenameAttachment => {
                    r#"{"attachment_id":"A1","new_name":"x.png"}"#
                }
                OpType::AddPageAlias | OpType::RemovePageAlias => {
                    r#"{"page_id":"B1","alias":"plans"}"#
                }
                OpType::SetPropertyDef => {
                    r#"{"space_id":"B1","key":"due2","def":{"value_type":"date","options":null},"prior":null}"#
                }
                OpType::RenamePropertyKey => {
                    r#"{"space_id":"B1","old_key":"project","new_key":"area"}"#
                }
                OpType::RewriteProperties => {
                    r#"{"space_id":"B1","reason":"merge","defs":[],"values":[]}"#
                }
                OpType::RenamePropertyOption => {
                    r#"{"space_id":"B1","key":"stage","old_option":"a","new_option":"b"}"#
                }
            }
        }

        let all = [
            OpType::CreateBlock,
            OpType::EditBlock,
            OpType::DeleteBlock,
            OpType::RestoreBlock,
            OpType::PurgeBlock,
            OpType::MoveBlock,
            OpType::AddTag,
            OpType::RemoveTag,
            OpType::SetProperty,
            OpType::DeleteProperty,
            OpType::AddAttachment,
            OpType::DeleteAttachment,
            OpType::RenameAttachment,
            OpType::AddPageAlias,
            OpType::RemovePageAlias,
            OpType::SetPropertyDef,
            OpType::RenamePropertyKey,
            OpType::RewriteProperties,
            OpType::RenamePropertyOption,
        ];
        let probe = MaterializeTask::SetBlockPageId {
            block_id: Arc::from("probe"),
        };

        for op in &all {
            for hint in [None, Some("content"), Some("page"), Some("tag")] {
                // Honest note on this axis: for the property being pinned it
                // re-runs one assertion four times. The create arm gates on
                // the block type parsed from the PAYLOAD (`payload_for`
                // hard-codes `"content"`), not on this parameter, so varying
                // it cannot change the outcome here. The real block-type axis
                // is covered by the `page_create` check below the loop. The
                // sweep keeps it anyway so a future arm that starts consulting
                // the hint is gated, but it should not be read as four
                // independent cases.
                //
                // `None` = remote replay / inbound sync / boot; `Some(true)` =
                // a proven same-page move; `Some(false)` = a proven cross-page
                // reparent. Only `MoveBlock` consults it, but sweeping it for
                // every op costs nothing and closes the gate on a future arm
                // that starts to.
                for move_same_page in [None, Some(true), Some(false)] {
                    let r = make_record(op.as_str(), payload_for(op), Some("B1"));
                    let tasks = invalidations_for_op(&r, hint, move_same_page).unwrap();
                    let enqueued = contains_kind(&tasks, &probe);
                    let expected = matches!(op, OpType::CreateBlock);
                    assert_eq!(
                        enqueued,
                        expected,
                        "SetBlockPageId must be enqueued by the create arm and \
                         NOTHING else (op={op:?}, block_type_hint={hint:?}, \
                         move_same_page={move_same_page:?}). \
                         set_block_page_id_from_parent_in_tx refuses a \
                         Some(P) → NULL demotion (#3908) precisely because \
                         every enqueue names a freshly created block whose \
                         page_id resolve_owning_page just derived; a move- or \
                         delete-path enqueue is a path where NULL IS the \
                         intended answer, and the guard would silently refuse \
                         a correct write. Widening the enqueue set means \
                         revisiting that guard, not this assertion. \
                         Got tasks: {:?}",
                        labels(&tasks),
                    );
                }
            }
        }

        // Guard the guard: a `create_block` of a PAGE block is the one create
        // that legitimately enqueues nothing (a page's `page_id = id` is
        // enforced by the `page_id_self_for_pages` CHECK at INSERT time), so
        // the sweep above must not be read as "every create enqueues it".
        let page_create = make_record(
            "create_block",
            r#"{"block_id":"PG1","block_type":"page"}"#,
            Some("PG1"),
        );
        assert!(
            !contains_kind(
                &invalidations_for_op(&page_create, None, None).unwrap(),
                &probe
            ),
            "a page create must not enqueue SetBlockPageId",
        );
    }

    // ── Arc reuse pin: create_block reuses one Arc<str> for the
    //    UpdateFtsBlock + ReindexBlockTagRefs pair (preserves the
    //    refcount-bump optimisation from the imperative original). ───

    #[test]
    fn invalidations_for_op_create_block_shares_block_id_arc() {
        let payload = r#"{"block_id":"BLKSHARE","block_type":"content"}"#;
        let r = make_record("create_block", payload, Some("BLKSHARE"));
        let tasks = invalidations_for_op(&r, None, None).unwrap();
        let fts_arc = tasks.iter().find_map(|t| match t {
            MaterializeTask::UpdateFtsBlock { block_id } => Some(Arc::clone(block_id)),
            _ => None,
        });
        let tag_ref_arc = tasks.iter().find_map(|t| match t {
            MaterializeTask::ReindexBlockTagRefs { block_id } => Some(Arc::clone(block_id)),
            _ => None,
        });
        let (fts_arc, tag_ref_arc) = (fts_arc.unwrap(), tag_ref_arc.unwrap());
        assert!(
            Arc::ptr_eq(&fts_arc, &tag_ref_arc),
            "create_block must reuse a single Arc<str> for the FTS + tag-ref tasks",
        );
    }
}
