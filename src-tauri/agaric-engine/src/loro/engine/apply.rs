//! Op-application handlers for [`LoroEngine`].
//!
//! The `apply_*` methods that mirror the production block ops (create / edit /
//! move / delete / restore / purge / set-or-delete property / add-or-remove
//! tag) plus their shared `create_block_impl` / `move_block_impl` cores and
//! the tag-map keying helpers.

use loro::{ContainerID, ContainerTrait, ContainerType};

use super::*;

impl LoroEngine {
    /// The one routing from a `CreateBlock` payload to the tree, shared by
    /// the via-loro apply and `merge::engine_apply` so they cannot drift.
    ///
    /// New ops carry a 0-based `index`; position-scheme ops carry the legacy
    /// sparse `position` (mapped to a slot); neither ⇒ append.
    ///
    /// The append goes through the index path, past every current
    /// sibling. Routing it through the legacy sort as `i64::MAX` tied it
    /// against every earlier bare append (they all carry `i64::MAX`) and fell
    /// through to the block-id tiebreak — random inside one millisecond, so a
    /// fast import landed siblings in ULID order.
    pub fn apply_create_payload(
        &mut self,
        p: &agaric_store::op::CreateBlockPayload,
        parent_id: Option<&str>,
    ) -> Result<(), AppError> {
        match (p.index, p.position) {
            (Some(index), _) => self.apply_create_block_at(
                p.block_id.as_str(),
                &p.block_type,
                &p.content,
                parent_id,
                usize::try_from(index.max(0)).unwrap_or(usize::MAX),
            ),
            (None, None) => self.apply_create_block_at(
                p.block_id.as_str(),
                &p.block_type,
                &p.content,
                parent_id,
                usize::MAX,
            ),
            (None, Some(position)) => self.apply_create_block(
                p.block_id.as_str(),
                &p.block_type,
                &p.content,
                parent_id,
                position,
            ),
        }
    }

    /// Insert a block into the block-hierarchy [`LoroTree`].
    ///
    /// Idempotent under op-log replay: if the `block_id` already has a node
    /// (re-applied `CreateBlock`), the scalars/content/parent are updated in
    /// place rather than erroring — the boot heal re-runs ops that the
    /// snapshot already reflects.
    pub fn apply_create_block(
        &mut self,
        block_id: &str,
        block_type: &str,
        content: &str,
        parent_id: Option<&str>,
        position: i64,
    ) -> Result<(), AppError> {
        // Legacy (sparse-position) path: derive the slot the position maps to
        // among current siblings and stamp `position` so later legacy ops can
        // convert against it. Used by historical op-log replay + engine tests.
        let parent = self.resolve_parent(block_id, parent_id);
        let slot = self.legacy_slot(parent, position, block_id, self.node_for(block_id));
        self.create_block_impl(
            block_id,
            block_type,
            content,
            parent_id,
            slot,
            Some(position),
        )
    }
    /// New-scheme create: insert `block_id` at the 0-based sibling
    /// `index` among `parent_id`'s children via Loro's fractional index. No
    /// `position` meta is written — sibling order is the fractional index and
    /// the SQL `position` column is the projected dense rank.
    pub fn apply_create_block_at(
        &mut self,
        block_id: &str,
        block_type: &str,
        content: &str,
        parent_id: Option<&str>,
        index: usize,
    ) -> Result<(), AppError> {
        // `index` is a live-sibling slot from the frontend; translate to a tree
        // slot so soft-deleted siblings don't shift the placement.
        let parent = self.tree_parent_readonly(parent_id);
        let tree_slot = self.live_tree_slot(parent, index, self.node_for(block_id));
        self.create_block_impl(block_id, block_type, content, parent_id, tree_slot, None)
    }
    /// [`Self::apply_create_block`] for a block seeded from its SQL row.
    /// Siblings rank by their position in `sql_positions`, ahead of the legacy
    /// sort key [`Self::apply_create_block`] reads alone: a later move leaves
    /// that key stale, and a sibling created under the fractional index has
    /// none.
    pub fn apply_seed_block(
        &mut self,
        block_id: &str,
        block_type: &str,
        content: &str,
        parent_id: Option<&str>,
        position: i64,
        sql_positions: &HashMap<String, i64>,
    ) -> Result<(), AppError> {
        let parent = self.resolve_parent(block_id, parent_id);
        let slot = self.ranked_slot(parent, position, block_id, self.node_for(block_id), |id| {
            sql_positions.get(id).copied()
        });
        self.create_block_impl(
            block_id,
            block_type,
            content,
            parent_id,
            slot,
            Some(position),
        )
    }
    /// [`Self::apply_create_block`] for a top-level block entering this doc,
    /// placed after the last root. Nothing arranges top-level blocks, and a
    /// stamp is a rank the block held outside this doc's roots (among every
    /// space's, or the space it left), so ranking by it read every root to
    /// land the block at an arbitrary one.
    pub fn apply_append_root_block(
        &mut self,
        block_id: &str,
        block_type: &str,
        content: &str,
        position: i64,
    ) -> Result<(), AppError> {
        self.create_block_impl(
            block_id,
            block_type,
            content,
            None,
            usize::MAX,
            Some(position),
        )
    }
    /// Fixture seam: the node [`Self::apply_create_block`] leaves, at a
    /// tree `slot` the caller already knows. That create finds its slot by
    /// reading every sibling, so seeding the tens of thousands of root pages
    /// of a page-heavy vault through it is quadratic.
    #[cfg(any(test, feature = "test-util"))]
    pub fn seed_block_at_slot(
        &mut self,
        block_id: &str,
        block_type: &str,
        content: &str,
        parent_id: Option<&str>,
        slot: usize,
        position: i64,
    ) -> Result<(), AppError> {
        self.create_block_impl(
            block_id,
            block_type,
            content,
            parent_id,
            slot,
            Some(position),
        )
    }
    /// Shared create implementation. `slot` is the 0-based target index among
    /// the resolved parent's children (clamped to the valid range). When
    /// `legacy_position` is `Some`, the legacy `position` meta is stamped for
    /// replay conversion; otherwise only identity scalars are written.
    ///
    /// Idempotent under op-log replay: if `block_id` already has a node (a
    /// re-applied `CreateBlock` the snapshot already reflects), the
    /// scalars/content/parent/slot are updated in place rather than erroring.
    pub(super) fn create_block_impl(
        &mut self,
        block_id: &str,
        block_type: &str,
        content: &str,
        parent_id: Option<&str>,
        slot: usize,
        legacy_position: Option<i64>,
    ) -> Result<(), AppError> {
        // Re-apply path: node exists — update meta + content, reparent to slot.
        if let Some(node) = self.node_for(block_id) {
            // Mirror the move path: when the requested parent is not
            // yet in the engine (a re-applied `CreateBlock` arriving while its
            // parent is transiently absent), DON'T resolve it to root — that
            // would yank an already-correctly-parented subtree to the root.
            // `resolve_move_target` returns `None` in that case (and records
            // the pending intent), so we keep the node's CURRENT tree parent
            // and only re-place it within those siblings.
            let target = self.resolve_move_target(block_id, parent_id);
            let tree = self.tree();
            let parent = target.unwrap_or_else(|| tree.parent(node).unwrap_or(TreeParentId::Root));
            let meta = tree.get_meta(node).map_err(|e| {
                AppError::validation(format!("loro: re-create block {block_id}: get_meta: {e}"))
            })?;
            self.write_node_identity(&meta, block_id, block_type)?;
            if let Some(pos) = legacy_position {
                self.write_legacy_position(&meta, block_id, pos)?;
            }
            let content_text =
                block_map_get_text(&meta, FIELD_CONTENT, block_id, "re-create content")?;
            // Only rewrite content when it actually changed — a replay-heal
            // re-applies a `CreateBlock` the snapshot already reflects, and an
            // unconditional full delete+reinsert would churn the LoroText op
            // history (larger snapshots, needless concurrent-merge surface).
            if content_text.to_string() != content {
                content_text
                    .splice(0, content_text.len_unicode(), content)
                    .map_err(|e| {
                        AppError::validation(format!(
                            "loro: re-create block {block_id}: rewrite content: {e}"
                        ))
                    })?;
            }
            // Re-place at the target slot. The node is already a child of
            // `parent`, so the valid `mov_to` range is `0..children_count-1`.
            let slot = clamp_slot(
                slot,
                tree.children_num(parent).unwrap_or(0).saturating_sub(1),
            );
            if let Err(e) = tree.mov_to(node, parent, slot) {
                tracing::warn!(block_id, error = %e, "re-create: reparent skipped");
            }
            self.mark_sibling_order_current();
            self.doc.commit();
            return Ok(());
        }

        let parent = self.resolve_parent(block_id, parent_id);
        let tree = self.tree();
        // `create_at` requires `index <= children_count`; clamp defensively.
        let slot = clamp_slot(slot, tree.children_num(parent).unwrap_or(0));
        let node = tree.create_at(parent, slot).map_err(|e| {
            AppError::validation(format!(
                "loro: create block {block_id}: tree.create_at: {e}"
            ))
        })?;
        let meta = tree.get_meta(node).map_err(|e| {
            AppError::validation(format!("loro: create block {block_id}: get_meta: {e}"))
        })?;
        self.write_node_identity(&meta, block_id, block_type)?;
        if let Some(pos) = legacy_position {
            self.write_legacy_position(&meta, block_id, pos)?;
        }

        // `content` is a LoroText container, not a scalar — that's
        // the headline win of the migration (character-level merge).
        // `LoroText::insert` takes Unicode-scalar offsets.
        let content_text: LoroText = meta
            .insert_container(FIELD_CONTENT, LoroText::new())
            .map_err(|e| {
                AppError::validation(format!(
                    "loro: create block {block_id}: insert content container: {e}"
                ))
            })?;
        content_text.insert(0, content).map_err(|e| {
            AppError::validation(format!(
                "loro: create block {block_id}: write initial content: {e}"
            ))
        })?;

        self.index.insert(block_id.to_string(), node);
        self.attach_pending_children(block_id);
        self.mark_sibling_order_current();

        // commit() flushes the implicit transaction so the change is
        // visible to subsequent reads + included in any export.
        self.doc.commit();
        Ok(())
    }
    /// Replace a block's `content` LoroText with `new_content` by
    /// computing the longest common Unicode-scalar prefix + suffix vs
    /// the engine's current content and splicing only the differing
    /// middle.
    ///
    /// Production `EditBlock` ops carry a `to_text` snapshot of the
    /// whole new content. Loro wants character-level splices so two
    /// peers' concurrent edits land at non-overlapping character
    /// ranges when the `new_content` strings differ at non-overlapping
    /// regions — that's the CRDT convergence win.
    ///
    /// Returns `Err(AppError::Validation)` if the block is missing.
    pub fn apply_edit_via_diff_splice(
        &mut self,
        block_id: &str,
        new_content: &str,
    ) -> Result<(), AppError> {
        // Content-only read: the diff-splice only needs the block's
        // current `content` string, so use the lean `read_block_content`
        // reader that skips the full-`read_block` extras (parent `get_meta`
        // + O(K) sibling-rank scan) on this keystroke hot path. The returned
        // bytes and the `Ok(None)`-for-missing behaviour are identical to
        // `read_block(block_id)?.content`.
        let current = self.read_block_content(block_id)?.ok_or_else(|| {
            AppError::validation(format!(
                "loro: apply_edit_via_diff_splice: block {block_id} not found"
            ))
        })?;

        // Common prefix + suffix in Unicode scalars.  Walk both strings'
        // `chars()` in lockstep — no `Vec<char>` collection — first from the
        // front, then from the back of what is left, so the suffix never
        // overlaps the prefix.  Scalar counts match `LoroText::splice`'s
        // expected coordinate system; `Chars::as_str` borrows the differing
        // middle of `new_content` directly.
        let mut cur_it = current.chars();
        let mut new_it = new_content.chars();
        let mut prefix = 0usize; // scalar count
        while cur_it
            .clone()
            .next()
            .is_some_and(|a| new_it.clone().next() == Some(a))
        {
            cur_it.next();
            new_it.next();
            prefix += 1;
        }
        while cur_it
            .clone()
            .next_back()
            .is_some_and(|a| new_it.clone().next_back() == Some(a))
        {
            cur_it.next_back();
            new_it.next_back();
        }

        let range_start = prefix;
        let range_len = cur_it.count();
        let replacement: &str = new_it.as_str();

        if range_len == 0 && replacement.is_empty() {
            return Ok(()); // identical strings; no-op
        }

        self.apply_edit_content(block_id, range_start, range_len, replacement)
    }
    /// Splice an edit into a block's `content` LoroText.
    ///
    /// Mirrors what an editor's edit callback would natively produce:
    /// "at unicode-offset `range_start`, delete `range_len` unicode
    /// scalars, insert `replacement`".
    ///
    /// Offset semantics: Unicode scalar (USV) indices, matching
    /// `LoroText::splice`.
    pub fn apply_edit_content(
        &mut self,
        block_id: &str,
        range_start: usize,
        range_len: usize,
        replacement: &str,
    ) -> Result<(), AppError> {
        let block_map = self.get_block_map(block_id, "edit content")?;
        let content_text = block_map_get_text(&block_map, FIELD_CONTENT, block_id, "edit content")?;

        // Up-front bound check.  `LoroText::splice` itself returns
        // `LoroError::OutOfBound` if start+len exceeds `len_unicode`,
        // but checking here keeps the error message in our domain.
        let len = content_text.len_unicode();
        if range_start
            .checked_add(range_len)
            .is_none_or(|end| end > len)
        {
            return Err(AppError::validation(format!(
                "loro: edit content block {block_id} range {range_start}+{range_len} \
                 exceeds content length {len} (unicode scalars)"
            )));
        }

        content_text
            .splice(range_start, range_len, replacement)
            .map_err(|e| {
                AppError::validation(format!(
                    "loro: edit content block {block_id} splice failed: {e}"
                ))
            })?;
        self.doc.commit();
        Ok(())
    }
    /// Soft-delete a block — mirrors the production `DeleteBlock` op.
    /// Stores the real `deleted_at` timestamp (epoch-ms as a decimal
    /// string — what production writes via the originating op's
    /// `created_at.to_string()`) on the seed's block map, so the
    /// value is **lossless across sync**: a peer that imports this doc
    /// reads the same timestamp back via [`Self::read_deleted_at`] and
    /// re-derives the SQL descendant cascade + restore cohort from it (a
    /// fixed marker would collapse every delete onto one timestamp, breaking
    /// cross-peer cohort identity).
    /// Concurrent delete/restore converge on the `deleted_at` slot via
    /// Loro's per-key LWW.
    ///
    /// **Scope: seed only.** The descendant cascade stays an SQL/app
    /// Derivation (per the boundary); this writes only the
    /// seed's timestamp. The local materializer mirrors the same
    /// timestamp onto the descendant cohort for engine parity via the
    /// `dispatch_delete_descendants` fanout, but **inbound
    /// sync does not depend on that** — `reproject_block_deleted_at_from_engine`
    /// re-derives the cascade in SQL from the seed timestamp alone.
    pub fn apply_delete_block(&mut self, block_id: &str, deleted_at: &str) -> Result<(), AppError> {
        let block_map = self.get_block_map(block_id, "delete block")?;
        block_map
            .insert(FIELD_DELETED_AT, LoroValue::from(deleted_at))
            .map_err(|e| {
                AppError::validation(format!(
                    "loro: delete block {block_id}: set deleted_at: {e}"
                ))
            })?;
        self.doc.commit();
        Ok(())
    }
    /// Reparent / re-position a block on the [`LoroTree`].
    ///
    /// The reparent is `tree.mov` — Loro's **move-CRDT**: concurrent
    /// reparents of the same node converge deterministically across peers
    /// (not per-key LWW), and a move that would form a cycle (target into
    /// its own descendant) fails with `CyclicMoveError`. The command layer
    /// already rejects cycles up-front, so a local move never hits that;
    /// for a replayed/remote op that *would* (corruption, or an ancestor
    /// purged out from under it) we **log and skip the reparent** rather
    /// than fail the whole apply — the position update still lands.
    ///
    /// An **unknown** `new_parent_id` (a target not yet in the engine — an
    /// out-of-order replayed/remote move) does NOT detach the node to root:
    /// the reparent is skipped (the node keeps its current parent) and the
    /// intent is recorded in `Self::pending_parent` so it re-fires when the
    /// parent appears. Yanking a node to root on a *move* would be
    /// data-destructive vs the prior tree state (unlike a create, which had
    /// no prior home). `None` is an explicit move to top-level (root).
    ///
    /// **Legacy op-replay path** (position-scheme ops carrying a 1-based `position`).
    /// It writes the `i64` `FIELD_POSITION` meta and derives a fractional slot
    /// via `Self::legacy_slot` so a replayed historical op reproduces the old
    /// `ORDER BY position ASC, id ASC`. New ops carry a 0-based slot and go
    /// through [`Self::apply_move_block_to`]; sibling order is the tree's
    /// fractional index (the SQL `position` is a derived dense rank — see the
    /// [`LoroEngine`] type docstring).
    pub fn apply_move_block(
        &mut self,
        block_id: &str,
        new_parent_id: Option<&str>,
        new_position: i64,
    ) -> Result<(), AppError> {
        let node = self.node_for(block_id).ok_or_else(|| {
            AppError::validation(format!("loro: move block: block {block_id} not found"))
        })?;
        // Stamp the legacy position so later legacy ops can convert against it,
        // then derive the slot it maps to among the target parent's children.
        let meta = self.tree().get_meta(node).map_err(|e| {
            AppError::validation(format!("loro: move block {block_id}: get_meta: {e}"))
        })?;
        self.write_legacy_position(&meta, block_id, new_position)?;
        let target = self.resolve_move_target(block_id, new_parent_id);
        let slot = match target {
            Some(parent) => self.legacy_slot(parent, new_position, block_id, Some(node)),
            None => 0,
        };
        self.move_block_impl(block_id, node, target, slot)
    }
    /// New-scheme move: re-place `block_id` at the 0-based sibling
    /// `index` under `new_parent_id` via Loro's fractional index. The `index`
    /// is an insertion slot among the *other* children (the moved node is
    /// excluded), matching `LoroTree::mov_to` semantics. No `position` meta.
    pub fn apply_move_block_to(
        &mut self,
        block_id: &str,
        new_parent_id: Option<&str>,
        index: usize,
    ) -> Result<(), AppError> {
        let node = self.node_for(block_id).ok_or_else(|| {
            AppError::validation(format!("loro: move block: block {block_id} not found"))
        })?;
        let target = self.resolve_move_target(block_id, new_parent_id);
        // `index` is a live-sibling slot from the frontend; translate to a tree
        // slot (excluding the moved node) so soft-deleted siblings don't shift
        // the placement.
        let tree_slot = match target {
            Some(parent) => self.live_tree_slot(parent, index, Some(node)),
            None => index,
        };
        self.move_block_impl(block_id, node, target, tree_slot)
    }
    /// Resolve a move's reparent target. `None` request → tree root, which
    /// ends any wait for an absent parent. A `Some`
    /// parent that is not yet in the engine → keep the current parent (record
    /// the intent in `pending_parent`) and return `None` so the slot logic
    /// skips. `Some(parent)` present → that node.
    pub(super) fn resolve_move_target(
        &mut self,
        block_id: &str,
        new_parent_id: Option<&str>,
    ) -> Option<TreeParentId> {
        match new_parent_id {
            None => {
                self.pending_parent.remove(block_id);
                Some(TreeParentId::Root)
            }
            Some(pid) => {
                if let Some(parent_node) = self.node_for(pid) {
                    self.pending_parent.remove(block_id);
                    Some(TreeParentId::Node(parent_node))
                } else {
                    self.pending_parent
                        .insert(block_id.to_string(), pid.to_string());
                    tracing::warn!(
                        block_id, parent_id = %pid,
                        "move block: parent not yet in engine; keeping current parent (pending)",
                    );
                    None
                }
            }
        }
    }
    /// Shared move implementation: place `node` at `slot` under `target` via
    /// `mov_to` (clamped to the valid range). `target == None` means the parent
    /// is not yet present — the legacy position / pending intent was already
    /// recorded, so just commit and return. Cycle-forming reparents are logged
    /// and skipped (deterministic CRDT behaviour), matching the prior `mov`.
    ///
    /// A cycle rejection here is *expected* on the sync path: locally-authored
    /// cycles are blocked by the command-layer guard, so a rejection almost
    /// always means two peers concurrently reparented across each other and the
    /// merge produced a transient cycle that one side must drop. The skip is
    /// counted in [`super::cycle_rejected_metrics`] so a *spike* in
    /// cross-peer rejections is observable rather than buried in log noise.
    pub(super) fn move_block_impl(
        &mut self,
        block_id: &str,
        node: TreeID,
        target: Option<TreeParentId>,
        slot: usize,
    ) -> Result<(), AppError> {
        let Some(target) = target else {
            self.doc.commit();
            return Ok(());
        };
        // Moving within the same parent shrinks the addressable range by one
        // (the node vacates its slot); `mov_to` treats `index` as a slot among
        // the other children, so clamp to `count - 1` in that case.
        let already_child = self.tree().parent(node) == Some(target);
        let count = self.tree().children_num(target).unwrap_or(0);
        let max = if already_child {
            count.saturating_sub(1)
        } else {
            count
        };
        let slot = clamp_slot(slot, max);
        match self.tree().mov_to(node, target, slot) {
            Ok(()) => {}
            Err(e) if is_cyclic_move(&e) => {
                // Observability only: keep the skip (correct CRDT
                // behaviour — the node stays under its old parent), but count
                // it so a cross-peer spike is distinguishable from log noise.
                super::cycle_rejected_metrics::record(block_id);
                tracing::warn!(
                    block_id,
                    error = %e,
                    cycle_rejected_count = super::cycle_rejected_metrics::count(),
                    "move block: cycle-forming reparent rejected by LoroTree; skipping reparent",
                );
            }
            Err(e) => {
                self.doc.commit();
                return Err(AppError::validation(format!(
                    "loro: move block {block_id}: tree.mov_to: {e}"
                )));
            }
        }
        self.mark_sibling_order_current();
        self.doc.commit();
        Ok(())
    }
    /// Mirrors `SetProperty`, storing a native typed value:
    /// `Num`→`Double`, `Bool`→`Bool`, `Str`→`String`, `Null`→explicit clear.
    /// Stored under `block_properties` keyed by block_id then property key.
    /// LWW per `(block_id, key)`. `PropertyValue::Null` writes an explicit
    /// Null (clear), distinct from "key absent".
    pub fn apply_set_property_typed(
        &mut self,
        block_id: &str,
        key: &str,
        value: &PropertyValue,
    ) -> Result<(), AppError> {
        self.put_property(block_id, key, value)?;
        self.doc.commit();
        Ok(())
    }
    /// [`Self::apply_set_property_typed`] without the commit, for an op that
    /// writes several values in one commit.
    pub(super) fn put_property(
        &mut self,
        block_id: &str,
        key: &str,
        value: &PropertyValue,
    ) -> Result<(), AppError> {
        let props_root: LoroMap = self.doc.get_map(BLOCK_PROPERTIES_ROOT);
        // Read first: a doc written before #7838 holds a regular container
        // here, which `ensure_mergeable_map` refuses.
        let block_props: LoroMap = match props_root.get(block_id) {
            Some(voc) => voc
                .into_container()
                .map_err(|_| {
                    AppError::validation(format!(
                        "loro: set_property block {block_id} props slot is not a container"
                    ))
                })?
                .into_map()
                .map_err(|_| {
                    AppError::validation(format!(
                        "loro: set_property block {block_id} props is not a LoroMap"
                    ))
                })?,
            None => props_root.ensure_mergeable_map(block_id).map_err(|e| {
                AppError::validation(format!(
                    "loro: set_property: create props map for {block_id}: {e}"
                ))
            })?,
        };
        block_props.insert(key, value.to_loro()).map_err(|e| {
            AppError::validation(format!(
                "loro: set_property block {block_id} key {key}: {e}"
            ))
        })
    }
    /// String-valued `SetProperty` shim for legacy callers / parity paths.
    /// `value = None` writes an explicit Null (clear). Prefer
    /// [`Self::apply_set_property_typed`] on the write path so numbers and booleans
    /// are stored natively rather than flattened to a string.
    pub fn apply_set_property(
        &mut self,
        block_id: &str,
        key: &str,
        value: Option<&str>,
    ) -> Result<(), AppError> {
        let v = match value {
            Some(s) => PropertyValue::Str(s.to_string()),
            None => PropertyValue::Null,
        };
        self.apply_set_property_typed(block_id, key, &v)
    }
    /// Mirrors `DeleteProperty` — removes the `(block_id, key)` entry
    /// from the per-block props LoroMap entirely (distinct from
    /// `apply_set_property(value=None)` which writes an explicit Null).
    ///
    /// Idempotent:
    ///   * key absent on this block -> Ok(()) no-op.
    ///   * block has never had any properties -> Ok(()) no-op.
    pub fn apply_delete_property(&mut self, block_id: &str, key: &str) -> Result<(), AppError> {
        if self.remove_property(block_id, key)? {
            self.doc.commit();
        }
        Ok(())
    }
    /// [`Self::apply_delete_property`] without the commit; `false` when there
    /// was nothing to remove.
    pub(super) fn remove_property(&mut self, block_id: &str, key: &str) -> Result<bool, AppError> {
        let props_root: LoroMap = self.doc.get_map(BLOCK_PROPERTIES_ROOT);
        let Some(voc) = props_root.get(block_id) else {
            // No props ever written for this block — idempotent no-op.
            return Ok(false);
        };
        let block_props: LoroMap = voc
            .into_container()
            .map_err(|_| {
                AppError::validation(format!(
                    "loro: delete_property block {block_id} props slot is not a container"
                ))
            })?
            .into_map()
            .map_err(|_| {
                AppError::validation(format!(
                    "loro: delete_property block {block_id} props is not a LoroMap"
                ))
            })?;
        if block_props.get(key).is_none() {
            // Key was never set (or already deleted) — idempotent no-op.
            return Ok(false);
        }
        block_props.delete(key).map_err(|e| {
            AppError::validation(format!(
                "loro: delete_property block {block_id} key {key}: {e}"
            ))
        })?;
        Ok(true)
    }
    /// Mirrors `AddTag` — associates `tag_id` with `block_id` in the
    /// `block_tags` map.  See the `BLOCK_TAGS_ROOT` docstring for the
    /// name-keyed-map shape and the legacy
    /// LoroList compatibility story.
    ///
    /// Idempotent: re-adding a tag already on the block is a no-op —
    /// for map-shaped slots `LoroMap::insert` itself records no op when
    /// the key already holds the same value; for legacy list slots the
    /// local contains-check bails. Matches the SQL `INSERT OR IGNORE
    /// INTO block_tags ...` semantics in `commands/tags.rs::
    /// add_tag_inner`. Unlike a list push, the map insert is
    /// also **convergent**: two peers concurrently adding the same tag
    /// write the same key and merge to one entry via per-key LWW.
    pub fn apply_add_tag(&mut self, block_id: &str, tag_id: &str) -> Result<(), AppError> {
        let tags_root: LoroMap = self.doc.get_map(BLOCK_TAGS_ROOT);
        match tags_slot(&tags_root, block_id, "add_tag")? {
            Some(TagsSlot::Map(tag_map)) => {
                // Rename-aware re-key. A tag renamed after it was
                // added sits under its STALE name key; the tag being
                // added may resolve to that same (now-freed) name. A
                // plain `insert` at that key would CLOBBER the stale
                // entry — destroying the renamed tag's association, which
                // the next `reproject_block_tags_from_engine` then
                // deletes from SQL (a data loss). Migrate every
                // stale-keyed entry on this block to its current name key
                // first, so the colliding key is free for the new tag.
                self.rekey_stale_tag_entries(block_id, &tag_map)?;
                let key = self.tag_map_key_for(tag_id);
                // A tag in the Trash keeps its name, which a new tag may
                // take: the trashed tag is kept under its id, so a restore
                // finds it on the block on every device (#7627).
                if let Ok(holder) = read_string(&tag_map, &key)
                    && matches!(self.read_deleted(&holder), Ok(true))
                {
                    tag_map
                        .insert(&holder, LoroValue::from(holder.as_str()))
                        .map_err(|e| {
                            AppError::validation(format!(
                                "loro: add_tag block {block_id} keep trashed tag {holder}: {e}"
                            ))
                        })?;
                }
                tag_map.insert(&key, LoroValue::from(tag_id)).map_err(|e| {
                    AppError::validation(format!(
                        "loro: add_tag block {block_id} tag {tag_id}: insert: {e}"
                    ))
                })?;
            }
            Some(TagsSlot::List(block_tags)) => {
                // Legacy list-shaped doc — keep the list shape in place
                // (no structural migration; see the
                // BLOCK_TAGS_ROOT docstring). Local dedupe check + push:
                // a concurrent duplicate is still representable here,
                // but `read_tags` flattens it and `apply_remove_tag`
                // sweeps every occurrence, so it cannot
                // resurrect a removed tag.
                if list_contains_string(&block_tags, tag_id) {
                    return Ok(());
                }
                block_tags.push(LoroValue::from(tag_id)).map_err(|e| {
                    AppError::validation(format!(
                        "loro: add_tag block {block_id} tag {tag_id}: push: {e}"
                    ))
                })?;
            }
            None => {
                let tag_map = tags_root.ensure_mergeable_map(block_id).map_err(|e| {
                    AppError::validation(format!(
                        "loro: add_tag: create tags map for {block_id}: {e}"
                    ))
                })?;
                let key = self.tag_map_key_for(tag_id);
                tag_map.insert(&key, LoroValue::from(tag_id)).map_err(|e| {
                    AppError::validation(format!(
                        "loro: add_tag block {block_id} tag {tag_id}: insert: {e}"
                    ))
                })?;
            }
        }
        self.doc.commit();
        Ok(())
    }
    /// Resolve the [`BLOCK_TAGS_ROOT`] map key under which `tag_id`'s
    /// association is stored: the tag block's normalized name
    /// ([`agaric_core::tag_norm::normalize_tag_name`] over its `content`),
    /// degrading to the raw `tag_id` when the tag block is absent from
    /// this doc or its normalized name is empty. See the
    /// [`BLOCK_TAGS_ROOT`] docstring for the namespace-collision
    /// argument.
    pub(super) fn tag_map_key_for(&self, tag_id: &str) -> String {
        if let Some(node) = self.node_for(tag_id)
            && let Ok(meta) = self.tree().get_meta(node)
            && let Ok(name) = read_text(&meta, FIELD_CONTENT)
        {
            let key = agaric_core::tag_norm::normalize_tag_name(&name);
            if !key.is_empty() {
                return key;
            }
        }
        tag_id.to_string()
    }
    /// Migrate any entry in a block's name-keyed tag map that sits
    /// under a STALE key to the tag's CURRENT name key.
    ///
    /// The slot value is the `tag_id`; its key is the tag block's
    /// normalized name resolved at the time the entry was written
    /// ([`Self::tag_map_key_for`]). A later rename of the tag block
    /// leaves the entry under the old name — so its stored key no longer
    /// equals `tag_map_key_for(value)`. Left in place, that stale key can
    /// be overwritten by a *different* tag that now resolves to the same
    /// (freed) name (a new tag reusing the old name), silently destroying
    /// the renamed tag's association.
    ///
    /// This sweep runs before [`Self::apply_add_tag`]'s map insert so the
    /// colliding key is vacated first. It is also self-healing: any block
    /// touched by an add converges its stale keys to current names. An entry
    /// already under its current key is untouched (no spurious op), and so is
    /// one whose current key is held by a tag that has that name now: itself
    /// under both keys, or a genuine same-name coalesce (LWW decides on
    /// insert). A key held by a tag that is itself moving away is free, so
    /// every stale key is deleted before any entry is written: a chain of
    /// renames moves whole. Nothing moves off a tag's own id: a move back
    /// under the name would put a tag [`Self::apply_add_tag`] kept there
    /// under a key that another device's removal of the name's later holder
    /// deletes (#7627).
    pub(super) fn rekey_stale_tag_entries(
        &self,
        block_id: &str,
        tag_map: &LoroMap,
    ) -> Result<(), AppError> {
        // Snapshot current (key -> tag_id) so we don't mutate under for_each.
        let mut entries: Vec<(String, String)> = Vec::new();
        tag_map.for_each(|key, voc| {
            if let Ok(LoroValue::String(s)) = voc.into_value() {
                entries.push((key.to_string(), (*s).clone()));
            }
        });
        let holders: HashMap<&str, &str> = entries
            .iter()
            .map(|(key, tag_id)| (key.as_str(), tag_id.as_str()))
            .collect();

        let mut moves: Vec<(&str, String, &str)> = Vec::new(); // (old_key, new_key, tag_id)
        for (key, tag_id) in &entries {
            let current_key = self.tag_map_key_for(tag_id);
            if &current_key == key || key == tag_id {
                continue; // under its current name, or under its own id
            }
            let held_by_its_name = holders
                .get(current_key.as_str())
                .is_some_and(|holder| self.tag_map_key_for(holder) == current_key);
            if !held_by_its_name {
                moves.push((key, current_key, tag_id));
            }
        }

        let rekey_err = |e: loro::LoroError| {
            AppError::validation(format!("loro: add_tag block {block_id} rekey: {e}"))
        };
        for (old_key, _, _) in &moves {
            tag_map.delete(old_key).map_err(rekey_err)?;
        }
        for (_, new_key, tag_id) in &moves {
            tag_map
                .insert(new_key, LoroValue::from(*tag_id))
                .map_err(rekey_err)?;
        }
        Ok(())
    }
    /// Mirrors `RemoveTag` — dissociates `tag_id` from `block_id`.
    ///
    /// Idempotent: if `tag_id` is not present (or the block has no
    /// tags container at all) the call is a no-op.  Matches the SQL
    /// `DELETE FROM block_tags ...` (which is itself idempotent — a
    /// DELETE matching zero rows is not an error).
    ///
    /// Removal sweeps **every** stored occurrence of `tag_id`,
    /// not the first match — for map-shaped slots that means every
    /// entry whose *value* is `tag_id` (a rename can leave the same
    /// tag_id under a stale-name key next to its current-name key; a
    /// key-only delete would leave the stale entry to resurrect the
    /// tag on reprojection), and for legacy list slots every duplicate
    /// element a concurrent add left behind. Matching by value
    /// also means no name resolution is needed here at all.
    pub fn apply_remove_tag(&mut self, block_id: &str, tag_id: &str) -> Result<(), AppError> {
        let tags_root: LoroMap = self.doc.get_map(BLOCK_TAGS_ROOT);
        let mut removed_any = false;
        match tags_slot(&tags_root, block_id, "remove_tag")? {
            // No tag container for this block — idempotent no-op.
            None => return Ok(()),
            Some(TagsSlot::Map(tag_map)) => {
                // Collect first, then delete — don't mutate under for_each.
                let mut doomed_keys: Vec<String> = Vec::new();
                tag_map.for_each(|key, voc| {
                    if let Ok(LoroValue::String(s)) = voc.into_value()
                        && s.as_str() == tag_id
                    {
                        doomed_keys.push(key.to_string());
                    }
                });
                for key in doomed_keys {
                    tag_map.delete(&key).map_err(|e| {
                        AppError::validation(format!(
                            "loro: remove_tag block {block_id} tag {tag_id} key {key}: {e}"
                        ))
                    })?;
                    removed_any = true;
                }
            }
            Some(TagsSlot::List(block_tags)) => {
                // Legacy list: delete ALL occurrences (re-scan from the
                // front after each delete; indices shift left).
                while let Some(pos) = list_find_string(&block_tags, tag_id) {
                    block_tags.delete(pos, 1).map_err(|e| {
                        AppError::validation(format!(
                            "loro: remove_tag block {block_id} tag {tag_id} at {pos}: {e}"
                        ))
                    })?;
                    removed_any = true;
                }
            }
        }
        if !removed_any {
            // Tag absent — idempotent no-op, nothing to commit.
            return Ok(());
        }
        self.doc.commit();
        Ok(())
    }
    /// Test-only: write the legacy list-shaped per-block tag structure — a raw
    /// `LoroList` (possibly already containing duplicate elements) at
    /// the block's `block_tags` slot — so persistence-compat tests can
    /// simulate older docs. Production code paths never create this shape.
    #[cfg(test)]
    pub(crate) fn seed_legacy_tag_list(
        &mut self,
        block_id: &str,
        tag_ids: &[&str],
    ) -> Result<(), AppError> {
        let tags_root: LoroMap = self.doc.get_map(BLOCK_TAGS_ROOT);
        let list = tags_root
            .insert_container(block_id, LoroList::new())
            .map_err(|e| {
                AppError::validation(format!("loro: seed legacy tag list for {block_id}: {e}"))
            })?;
        for tag_id in tag_ids {
            list.push(LoroValue::from(*tag_id)).map_err(|e| {
                AppError::validation(format!("loro: seed legacy tag push {tag_id}: {e}"))
            })?;
        }
        self.doc.commit();
        Ok(())
    }
    /// Mirrors `RestoreBlock` — undeletes a soft-deleted block by
    /// clearing its `deleted_at` field to LoroValue::Null.
    ///
    /// `read_deleted` already treats `Null` as "not deleted" (matching
    /// `apply_create_block`, which never writes the field), so a
    /// post-restore `read_deleted` returns `false`.
    ///
    /// Idempotent: re-applying on an already-restored block is a
    /// no-op (Null over Null).  Errors only if the block id is
    /// missing from the engine entirely.
    ///
    /// Concurrent-restore semantics: two devices restoring the same
    /// block converge on `deleted_at = Null` via Loro's per-key LWW.
    /// If one device deletes while another restores, LWW picks the
    /// later-Lamport-ts write — same shape as the
    /// `apply_delete_block` doc.
    pub fn apply_restore_block(&mut self, block_id: &str) -> Result<(), AppError> {
        // Silent no-op when the block is absent — mirrors SQL
        // `apply_restore_block_tx`'s UPDATE-matching-zero-rows
        // semantics. A RestoreBlock op for a block purged on a peer
        // must not propagate as a hard error.
        let Some(node) = self.node_for(block_id) else {
            return Ok(());
        };
        let meta = self.tree().get_meta(node).map_err(|e| {
            AppError::validation(format!("loro: restore block {block_id}: get_meta: {e}"))
        })?;
        meta.insert(FIELD_DELETED_AT, LoroValue::Null)
            .map_err(|e| {
                AppError::validation(format!(
                    "loro: restore block {block_id}: clear deleted_at: {e}"
                ))
            })?;
        self.doc.commit();
        Ok(())
    }

    /// Bring the map of `block_id` under `root` back where a purge hid it and
    /// it still holds something.
    fn reveal_hidden_map(&self, root: &LoroMap, block_id: &str) -> Result<(), AppError> {
        if root.get(block_id).is_some() {
            return Ok(());
        }
        let map = ContainerID::new_mergeable(&root.id(), block_id, ContainerType::Map);
        if self.doc.has_container(&map) && !self.doc.get_map(map).is_empty() {
            root.ensure_mergeable_map(block_id).map_err(|e| {
                AppError::validation(format!("loro: reveal the map of {block_id}: {e}"))
            })?;
        }
        Ok(())
    }

    /// Take out all the maps kept for the block `id` hold. Deleting its key only
    /// hides them, and the next write under the key brings them back whole: a
    /// page that moves out of this doc and returns would get back what it held
    /// when it left. So the entries go first, with those another device wrote in
    /// a map that was hidden already.
    fn empty_the_maps_of(&mut self, id: &str) -> Result<(), AppError> {
        let now = agaric_store::db::now_ms();
        for root in [
            BLOCK_PROPERTIES_ROOT,
            BLOCK_TAGS_ROOT,
            PAGE_ALIASES_ROOT,
            BLOCK_ATTACHMENTS_ROOT,
        ] {
            self.reveal_hidden_map(&self.doc.get_map(root), id)?;
        }
        for entry in self.read_attachments(id)?.unwrap_or_default() {
            if entry.deleted_at.is_none() {
                // Each commits, and takes the message along.
                self.doc.set_next_commit_message(NO_EDIT);
                self.apply_delete_attachment(id, &entry.attachment_id, now)?;
            }
        }
        for alias in self.read_page_aliases(id)?.unwrap_or_default() {
            self.doc.set_next_commit_message(NO_EDIT);
            self.apply_remove_page_alias(id, &alias)?;
        }
        self.doc.set_next_commit_message(NO_EDIT);
        for root in [BLOCK_PROPERTIES_ROOT, BLOCK_TAGS_ROOT] {
            if let Some(Ok(Container::Map(map))) = self
                .doc
                .get_map(root)
                .get(id)
                .map(loro::ValueOrContainer::into_container)
            {
                map.clear().map_err(|e| {
                    AppError::validation(format!("loro: purge block {id}: clear maps: {e}"))
                })?;
            }
        }
        Ok(())
    }

    /// Mirrors `PurgeBlock` — hard-removes the block's tree node
    /// (`tree.delete`), plus its `block_properties`, `block_tags`,
    /// `page_aliases` and `block_attachments` entries (matches the SQL purge
    /// cascade in `apply::loro_apply::purge_block_sql_cascade`).
    ///
    /// Note: the purge command emits a *single* `PurgeBlock` op for the
    /// seed and SQL-cascades its descendants — it does NOT fan a purge op
    /// per descendant to the engine. So this method must prune the whole
    /// subtree locally: it collects the seed + descendant `block_id`s
    /// before `tree.delete` orphans them, then removes each from
    /// `self.index`/`pending_parent` AND deletes each id's
    /// `block_properties`/`block_tags` entries. This keeps the per-space
    /// LoroDoc in parity with the SQL cascade (no leaked descendant
    /// property/tag entries in the doc/snapshot or exported to peers), and
    /// matches the inline comment below.
    ///
    /// Idempotent: if the block is already absent (concurrent purge,
    /// or never created), all deletions are no-ops.
    pub fn apply_purge_block(&mut self, block_id: &str) -> Result<(), AppError> {
        self.doc.set_next_commit_message(NO_EDIT);
        // Ids whose `block_properties`/`block_tags` entries must be purged.
        // Always includes the seed (even if its tree node is already gone,
        // for idempotent cleanup of lingering map entries) plus every live
        // descendant collected before `tree.delete` orphans the subtree.
        let purge_ids: Vec<String> = if let Some(node) = self.node_for(block_id) {
            // The purge command emits a single `PurgeBlock` op for the seed
            // and SQL-cascades its descendants — it does *not* fan a purge
            // op per descendant to the engine. `tree.delete(seed)` orphans
            // the seed's children under Loro's Deleted root (they become
            // transitively `is_node_deleted`), so they vanish from the live
            // tree but linger in `self.index` (and their property/tag map
            // entries linger in the doc). Collect the whole subtree's
            // block_ids *before* deleting and prune them, so the local read
            // surface (`read_block`, `count_alive_blocks`) matches the SQL
            // cascade and the post-`import` `rebuild_index` state, and no
            // descendant property/tag entry is leaked into the doc/snapshot.
            let subtree_ids = self.collect_subtree_block_ids(node);
            self.tree().delete(node).map_err(|e| {
                AppError::validation(format!("loro: purge block {block_id}: tree.delete: {e}"))
            })?;
            for bid in &subtree_ids {
                self.index.remove(bid);
                self.pending_parent.remove(bid);
            }
            subtree_ids
        } else {
            // Already absent: the seed's map entries are still cleaned up (idempotency).
            vec![block_id.to_string()]
        };
        let props_root: LoroMap = self.doc.get_map(BLOCK_PROPERTIES_ROOT);
        let tags_root: LoroMap = self.doc.get_map(BLOCK_TAGS_ROOT);
        let aliases_root: LoroMap = self.doc.get_map(PAGE_ALIASES_ROOT);
        let attachments_root: LoroMap = self.doc.get_map(BLOCK_ATTACHMENTS_ROOT);
        for id in &purge_ids {
            self.empty_the_maps_of(id)?;
        }
        for id in &purge_ids {
            if attachments_root.get(id).is_some() {
                attachments_root.delete(id).map_err(|e| {
                    AppError::validation(format!(
                        "loro: purge block {id}: block_attachments.delete: {e}"
                    ))
                })?;
            }
            if aliases_root.get(id).is_some() {
                aliases_root.delete(id).map_err(|e| {
                    AppError::validation(format!(
                        "loro: purge block {id}: page_aliases.delete: {e}"
                    ))
                })?;
            }
            if props_root.get(id).is_some() {
                props_root.delete(id).map_err(|e| {
                    AppError::validation(format!(
                        "loro: purge block {id}: block_properties.delete: {e}"
                    ))
                })?;
            }
            if tags_root.get(id).is_some() {
                tags_root.delete(id).map_err(|e| {
                    AppError::validation(format!("loro: purge block {id}: block_tags.delete: {e}"))
                })?;
            }
        }
        self.doc.commit();
        Ok(())
    }
}

#[cfg(test)]
mod convergence_tests {
    //! The block-granularity edit convergence window.
    //!
    //! A block's `content` is a Loro `LoroText`. Production `EditBlock` ops
    //! carry the FULL new block text (`to_text`); each device lowers that into a
    //! character-level Loro splice via [`LoroEngine::apply_edit_via_diff_splice`]
    //! (it diffs `to_text` against the device's CURRENT engine text and splices
    //! only the differing middle). Two devices then MERGE by exchanging Loro
    //! snapshots/updates — `export_snapshot` + `import` — NOT by re-running each
    //! other's `EditBlock` diff-splice on the receiver. That distinction is the
    //! whole game:
    //!
    //! * When each device splices its edit against a base that does NOT yet
    //!   contain the other's concurrent edit, and the two edits touch DISJOINT
    //!   character regions, the character-level splices land at non-overlapping
    //!   ranges and Loro's RGA merges them losslessly (test 1).
    //! * When a device splices a STALE full `to_text` against a base that has
    //!   ALREADY merged the other's edit, the diff is computed against the
    //!   post-merge text, so the differing "middle" swallows — and thereby
    //!   REVERTS — the other's edit. `edit_block` keeps disjoint changes out of
    //!   this by rebasing the stale text first (`crate::edit_rebase`); changes
    //!   that share text still resolve last-writer-wins (test 2).
    use super::*;

    const SEED_ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

    /// Two engines with distinct, stable peer ids, both holding the same seed
    /// block `"Hello world"` on a shared causal ancestor (create-then-sync so
    /// the later divergent edits have a clean LCA).
    fn two_peers_on_shared_base() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("DEV-2600-A").expect("peer A");
        let mut b = LoroEngine::with_peer_id("DEV-2600-B").expect("peer B");
        a.apply_create_block(SEED_ID, "content", "Hello world", None, 0)
            .expect("A seed create");
        b.apply_create_block(SEED_ID, "content", "Hello world", None, 0)
            .expect("B seed create");
        merge(&mut a, &mut b);
        for (who, e) in [("A", &a), ("B", &b)] {
            assert_eq!(
                content(e),
                "Hello world",
                "{who} must hold the shared seed before the divergent edits"
            );
        }
        (a, b)
    }

    /// Mutual Loro snapshot exchange — the REAL sync merge primitive
    /// (`export_snapshot` on each side, `import` the other's bytes). After this
    /// both docs hold every op from both sides.
    fn merge(a: &mut LoroEngine, b: &mut LoroEngine) {
        let a_bytes = a.export_snapshot().expect("export A");
        let b_bytes = b.export_snapshot().expect("export B");
        a.import(&b_bytes).expect("import B -> A");
        b.import(&a_bytes).expect("import A -> B");
    }

    fn content(e: &LoroEngine) -> String {
        e.read_block(SEED_ID)
            .expect("read_block")
            .expect("seed block present")
            .content
    }

    /// The diff-splice counts the common prefix and suffix in scalars, so
    /// disjoint edits around multi-byte text land where they were made and
    /// both survive the merge.
    #[test]
    fn disjoint_edits_around_multi_byte_text_merge_without_loss() {
        let mut a = LoroEngine::with_peer_id("DEV-2600-A").expect("peer A");
        let mut b = LoroEngine::with_peer_id("DEV-2600-B").expect("peer B");
        for e in [&mut a, &mut b] {
            e.apply_create_block(SEED_ID, "content", "日本 é 😀 x", None, 0)
                .expect("seed create");
        }
        merge(&mut a, &mut b);
        a.apply_edit_via_diff_splice(SEED_ID, "日本語 é 😀 x")
            .expect("A edit start");
        b.apply_edit_via_diff_splice(SEED_ID, "日本 é 😀 ü")
            .expect("B edit end");
        assert_eq!(content(&b), "日本 é 😀 ü", "B's local edit landed");
        merge(&mut a, &mut b);
        assert_eq!(content(&a), "日本語 é 😀 ü");
        assert_eq!(content(&b), "日本語 é 😀 ü");
    }

    /// Two peers edit DISJOINT regions of the same block while each is unaware
    /// of the other's edit (each splice is computed against the shared base, not
    /// the other's result). After merging the Loro updates, BOTH edits survive
    /// — the character-level splices land at non-overlapping ranges and Loro's
    /// RGA merges them losslessly. No block-granularity last-writer-wins here.
    #[test]
    fn concurrent_disjoint_region_edits_merge_without_loss() {
        let (mut a, mut b) = two_peers_on_shared_base();

        // Peer A rewrites the START region: "Hello world" -> "HELLO world".
        // Diff-splice vs the base replaces "ello" (usv 1..5) with "ELLO".
        a.apply_edit_via_diff_splice(SEED_ID, "HELLO world")
            .expect("A edit start");
        assert_eq!(content(&a), "HELLO world", "A's local edit landed");

        // Peer B rewrites the END region: "Hello world" -> "Hello WORLD".
        // Diff-splice vs the SAME base replaces "world" (usv 6..11) with "WORLD"
        // — a disjoint range from A's edit. B has NOT yet seen A's edit.
        b.apply_edit_via_diff_splice(SEED_ID, "Hello WORLD")
            .expect("B edit end");
        assert_eq!(content(&b), "Hello WORLD", "B's local edit landed");

        // Merge the two Loro update streams (the real sync path).
        merge(&mut a, &mut b);

        // Both disjoint edits survive on BOTH peers: no loss, no LWW clobber.
        assert_eq!(
            content(&a),
            "HELLO WORLD",
            "peer A must carry BOTH disjoint edits after merge"
        );
        assert_eq!(
            content(&b),
            "HELLO WORLD",
            "peer B must carry BOTH disjoint edits after merge"
        );
    }

    /// A STALE full-text commit whose change overlaps a remote edit already
    /// merged reverts that edit.
    ///
    /// Peer B merges A's edit FIRST, then applies a full `to_text` it computed
    /// from the PRE-merge base. `edit_block` rebases such a commit onto the
    /// current text when the two changes are apart
    /// ([`crate::edit_rebase::rebase_edit`]); these two share text, so the
    /// stale `to_text` is applied as sent, and
    /// [`LoroEngine::apply_edit_via_diff_splice`] diffs it against B's CURRENT
    /// (post-A) engine text: the differing middle spans, and deletes, A's edit.
    /// After syncing back, both peers converge on B's text.
    #[test]
    fn overlapping_stale_full_text_commit_clobbers_concurrent_edit() {
        let (mut a, mut b) = two_peers_on_shared_base();

        // Peer A rewrites the first word and syncs it INTO B first.
        a.apply_edit_via_diff_splice(SEED_ID, "HELLO world")
            .expect("A edit start");
        let a_update = a
            .export_update_since(&b.version_vector())
            .expect("A delta since B");
        b.import(&a_update).expect("B imports A's edit");
        assert_eq!(
            content(&b),
            "HELLO world",
            "A's edit must be merged into B BEFORE B's stale commit"
        );

        // Peer B's user had loaded the block at the PRE-merge base "Hello world"
        // and changed two letters of the word A rewrote.
        let stale = "Help world";
        assert_eq!(
            crate::edit_rebase::rebase_edit("Hello world", stale, &content(&b)),
            None,
            "changes inside one word are not rebased"
        );
        b.apply_edit_via_diff_splice(SEED_ID, stale)
            .expect("B stale full-text commit");
        assert_eq!(
            content(&b),
            "Help world",
            "B's stale commit reverts A's edit locally"
        );

        // Sync back: both converge on B's text, A's edit lost.
        merge(&mut a, &mut b);
        assert_eq!(
            content(&a),
            "Help world",
            "A's own edit is clobbered by B's stale full-text commit after merge"
        );
        assert_eq!(
            content(&b),
            "Help world",
            "both peers converge on the stale-commit winner"
        );
    }
}

#[cfg(test)]
mod per_block_map_tests {
    //! The map each block has under `block_properties` and `block_tags`, on
    //! two peers and across a purge, and the older form of it: a regular
    //! container, which docs written before #7838 hold.
    use super::*;

    const BLOCK: &str = "01HZ0000000000000000000B01";
    const RED: &str = "01HZ0000000000000000000T01";
    const BLUE: &str = "01HZ0000000000000000000T02";

    /// Two peers that share `BLOCK` and the two tags; `prepare` runs on the
    /// first before the second imports it.
    fn pair(prepare: impl FnOnce(&mut LoroEngine)) -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("dev-a").unwrap();
        a.apply_create_block(BLOCK, "content", "text", None, 0)
            .unwrap();
        a.apply_create_block(RED, "tag", "red", None, 1).unwrap();
        a.apply_create_block(BLUE, "tag", "blue", None, 2).unwrap();
        prepare(&mut a);
        let mut b = LoroEngine::with_peer_id("dev-b").unwrap();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        (a, b)
    }

    fn merge(a: &mut LoroEngine, b: &mut LoroEngine) {
        let (from_a, from_b) = (a.export_snapshot().unwrap(), b.export_snapshot().unwrap());
        a.import(&from_b).unwrap();
        b.import(&from_a).unwrap();
    }

    /// The write of a build before #7838: `BLOCK`'s map under `root` is a
    /// container of its own.
    fn regular_map(e: &LoroEngine, root: &str, key: &str, value: &str) {
        let map = e
            .doc
            .get_map(root)
            .insert_container(BLOCK, LoroMap::new())
            .unwrap();
        map.insert(key, value).unwrap();
        e.doc.commit();
    }

    fn older_form(e: &mut LoroEngine) {
        regular_map(e, BLOCK_PROPERTIES_ROOT, "kind", "book");
        regular_map(e, BLOCK_TAGS_ROOT, "red", RED);
    }

    fn keys(e: &LoroEngine) -> Vec<String> {
        e.read_all_properties_typed(BLOCK)
            .unwrap()
            .into_iter()
            .map(|(key, _)| key)
            .collect()
    }

    fn write_first(a: &mut LoroEngine, b: &mut LoroEngine) {
        a.apply_set_property(BLOCK, "kind", Some("book")).unwrap();
        b.apply_set_property(BLOCK, "stage", Some("draft")).unwrap();
        a.apply_add_tag(BLOCK, RED).unwrap();
        b.apply_add_tag(BLOCK, BLUE).unwrap();
    }

    #[test]
    fn a_map_in_the_older_form_reads_writes_and_merges_7838() {
        let (mut a, mut b) = pair(older_form);
        assert_eq!(keys(&b), ["kind"], "an older map reads");
        assert_eq!(b.read_tags(BLOCK).unwrap(), [RED], "an older map reads");

        a.apply_set_property(BLOCK, "stage", Some("draft")).unwrap();
        b.apply_set_property(BLOCK, "owner", Some("me")).unwrap();
        b.apply_add_tag(BLOCK, BLUE).unwrap();
        merge(&mut a, &mut b);
        for e in [&a, &b] {
            assert_eq!(keys(e), ["kind", "owner", "stage"], "both devices write it");
            assert_eq!(e.read_tags(BLOCK).unwrap(), [BLUE, RED]);
        }

        a.apply_delete_property(BLOCK, "kind").unwrap();
        a.apply_remove_tag(BLOCK, RED).unwrap();
        merge(&mut a, &mut b);
        for e in [&a, &b] {
            assert_eq!(keys(e), ["owner", "stage"], "a delete reaches it");
            assert_eq!(e.read_tags(BLOCK).unwrap(), [BLUE]);
        }
    }

    /// One device made its map before the update and the other after it,
    /// out of contact: one of the two maps still wins whole, the same one on
    /// both, and both devices go on writing into it.
    #[test]
    fn an_older_map_racing_a_new_one_converges_on_one_of_them_7838() {
        for older_on_a in [true, false] {
            let (mut a, mut b) = pair(|_| {});
            let (older, newer) = if older_on_a {
                (&mut a, &mut b)
            } else {
                (&mut b, &mut a)
            };
            older_form(older);
            newer
                .apply_set_property(BLOCK, "stage", Some("draft"))
                .unwrap();
            newer.apply_add_tag(BLOCK, BLUE).unwrap();
            merge(&mut a, &mut b);
            let (won, tag) = (keys(&a), a.read_tags(BLOCK).unwrap());
            assert_eq!(won.len(), 1, "one map wins whole, got {won:?}");
            assert_eq!(tag.len(), 1, "one map wins whole, got {tag:?}");
            assert_eq!(keys(&b), won, "the devices converge");
            assert_eq!(b.read_tags(BLOCK).unwrap(), tag, "the devices converge");

            a.apply_set_property(BLOCK, "x", Some("1")).unwrap();
            b.apply_set_property(BLOCK, "y", Some("2")).unwrap();
            merge(&mut a, &mut b);
            let both = [won[0].as_str(), "x", "y"];
            assert_eq!(keys(&a), both, "later writes of both devices merge");
            assert_eq!(keys(&b), both, "later writes of both devices merge");
        }
    }

    #[test]
    fn a_purged_block_that_returns_has_none_of_its_old_properties_or_tags_7838() {
        let (mut a, mut b) = pair(|_| {});
        write_first(&mut a, &mut b);
        merge(&mut a, &mut b);
        a.apply_purge_block(BLOCK).unwrap();
        a.apply_create_block(BLOCK, "content", "text", None, 0)
            .unwrap();
        a.apply_set_property(BLOCK, "owner", Some("me")).unwrap();
        a.apply_add_tag(BLOCK, BLUE).unwrap();
        merge(&mut a, &mut b);
        for e in [&a, &b] {
            assert_eq!(keys(e), ["owner"]);
            assert_eq!(e.read_tags(BLOCK).unwrap(), [BLUE]);
        }
    }

    #[test]
    fn a_purge_reaches_the_maps_two_devices_first_wrote_7838() {
        let (mut a, mut b) = pair(|_| {});
        write_first(&mut a, &mut b);
        merge(&mut a, &mut b);
        for e in [&a, &b] {
            assert_eq!(keys(e), ["kind", "stage"]);
            assert_eq!(e.read_tags(BLOCK).unwrap(), [BLUE, RED]);
        }
        a.apply_purge_block(BLOCK).unwrap();
        merge(&mut a, &mut b);
        for e in [&a, &b] {
            assert_eq!(keys(e), Vec::<String>::new());
            assert_eq!(e.read_tags(BLOCK).unwrap(), Vec::<String>::new());
        }
    }
}
