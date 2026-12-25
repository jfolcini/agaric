//! Tree slot/position mechanics for [`LoroEngine`].
//!
//! The block hierarchy is a `LoroTree` at `BLOCKS_TREE_ROOT`; these methods
//! centralise node lookup + meta access (the `block_id -> TreeID` index and
//! the pending-parent reconciler) so the `apply_*` / `read_*` paths share one
//! source of truth.

use super::*;

/// How many siblings [`LoroEngine::ranked_slot`], [`LoroEngine::live_tree_slot`]
/// and [`LoroEngine::children_ordered_block_ids_from`] read since the last
/// `reset`: what a create costs in a parent of many children.
#[cfg(any(test, feature = "test-util"))]
pub mod sibling_read_spy {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static READS: AtomicUsize = AtomicUsize::new(0);
    pub(super) fn bump() {
        READS.fetch_add(1, Ordering::Relaxed);
    }
    pub fn reset() {
        READS.store(0, Ordering::Relaxed);
    }
    pub fn count() -> usize {
        READS.load(Ordering::Relaxed)
    }
    /// Run `read` without counting it.
    pub fn uncounted<T>(read: impl FnOnce() -> T) -> T {
        let before = count();
        let out = read();
        READS.store(before, Ordering::Relaxed);
        out
    }
}

impl LoroEngine {
    /// Read the doc's recorded sibling-order scheme version (0 if the marker
    /// is absent — a position-scheme snapshot). See [`FIELD_SIBLING_ORDER_V`].
    pub(super) fn sibling_order_version(&self) -> i64 {
        let meta: LoroMap = self.doc.get_map(ENGINE_META_ROOT);
        match meta.get(FIELD_SIBLING_ORDER_V) {
            Some(v) => match v.into_value() {
                Ok(LoroValue::I64(n)) => n,
                _ => 0,
            },
            None => 0,
        }
    }
    /// Stamp the doc as written under the current sibling-order scheme so a
    /// later [`Self::import`] of its snapshot skips the legacy migration.
    /// Idempotent: only writes when the recorded version is behind, so it adds
    /// at most one op per doc rather than one per block op.
    pub(super) fn mark_sibling_order_current(&self) {
        if self.sibling_order_version() >= SIBLING_ORDER_VERSION {
            return;
        }
        let meta: LoroMap = self.doc.get_map(ENGINE_META_ROOT);
        if let Err(e) = meta.insert(
            FIELD_SIBLING_ORDER_V,
            LoroValue::from(SIBLING_ORDER_VERSION),
        ) {
            tracing::warn!(error = %e, "failed to stamp sibling_order_v marker");
        }
    }
    /// Translate a **live-sibling** slot (the index among non-soft-deleted
    /// children that the frontend computes from the visible tree) into a
    /// **tree** slot for `create_at`/`mov_to`, which index over *all* children
    /// including soft-deleted ones. Without this, a soft-deleted sibling
    /// ordered before the drop point would shift the placement by one. `exclude`
    /// skips the moved block itself (already a child of `parent` on a move).
    ///
    /// Returns the tree index (among the other children) at which inserting the
    /// node makes it the `live_slot`-th live child; appends past the end when
    /// `live_slot` exceeds the live-child count.
    pub(super) fn live_tree_slot(
        &self,
        parent: TreeParentId,
        live_slot: usize,
        exclude: Option<TreeID>,
    ) -> usize {
        let tree = self.tree();
        let Some(children) = tree.children(parent) else {
            return 0;
        };
        // A slot at or past every child is the end, whichever of them are
        // live, so an append to a parent with no soft-deleted child reads none.
        if exclude.is_none() && live_slot >= children.len() {
            return children.len();
        }
        let mut live_seen = 0usize;
        let mut tree_idx = 0usize;
        for child in children {
            if Some(child) == exclude {
                continue;
            }
            if live_seen == live_slot {
                return tree_idx;
            }
            #[cfg(any(test, feature = "test-util"))]
            sibling_read_spy::bump();
            let is_live = tree
                .get_meta(child)
                .ok()
                .and_then(|m| read_deleted_at_meta(&m, "child").ok())
                .is_none_or(|d| d.is_none());
            if is_live {
                live_seen += 1;
            }
            tree_idx += 1;
        }
        tree_idx
    }
    /// Resolve `parent_id` to a [`TreeParentId`] **without** side effects (no
    /// `pending_parent` mutation) — for read-only slot translation. Unknown
    /// parent ⇒ `Root` (the actual placement under a not-yet-present parent is
    /// handled by the mutating apply path).
    pub(super) fn tree_parent_readonly(&self, parent_id: Option<&str>) -> TreeParentId {
        match parent_id.and_then(|pid| self.node_for(pid)) {
            Some(node) => TreeParentId::Node(node),
            None => TreeParentId::Root,
        }
    }
    /// The slot a block with legacy `position` should occupy among `parent`'s
    /// current children, reproducing the position scheme's `ORDER BY position ASC, id ASC`
    /// sort. Used only by the legacy (sparse-position) apply path so historical
    /// op-log replay rebuilds the exact position-scheme order. `exclude` skips the
    /// block itself on a move (it is already a child of `parent`).
    pub(super) fn legacy_slot(
        &self,
        parent: TreeParentId,
        position: i64,
        block_id: &str,
        exclude: Option<TreeID>,
    ) -> usize {
        self.ranked_slot(parent, position, block_id, exclude, |_| None)
    }
    /// [`Self::legacy_slot`], ranking a sibling by `sql_rank` when that knows
    /// it, else by its `position` meta, else last. The meta is a snapshot from
    /// when a legacy op or a seed stamped the node, and a later move leaves it
    /// stale; a rank read from SQL is the one the user sees.
    pub(super) fn ranked_slot(
        &self,
        parent: TreeParentId,
        position: i64,
        block_id: &str,
        exclude: Option<TreeID>,
        sql_rank: impl Fn(&str) -> Option<i64>,
    ) -> usize {
        let tree = self.tree();
        let Some(children) = tree.children(parent) else {
            return 0;
        };
        let mut slot = 0usize;
        for child in children {
            if Some(child) == exclude {
                continue;
            }
            #[cfg(any(test, feature = "test-util"))]
            sibling_read_spy::bump();
            let Ok(meta) = tree.get_meta(child) else {
                continue;
            };
            // A sibling with no `position` meta is a new-scheme node; it has no
            // legacy ordering and sorts last unless `sql_rank` knows it. (Does
            // not occur during pure legacy replay — every node then carries a
            // position — but keeps the comparison total if schemes are mixed.)
            let sib_id = read_string(&meta, FIELD_BLOCK_ID).unwrap_or_default();
            let sib_pos = sql_rank(&sib_id)
                .or_else(|| read_i64(&meta, FIELD_POSITION).ok())
                .unwrap_or(i64::MAX);
            if (sib_pos, sib_id.as_str()) < (position, block_id) {
                slot += 1;
            }
        }
        slot
    }
    /// 1-based rank of `node` among its parent's children in fractional-index
    /// order — the value projected into the SQL `position` column. Soft-deleted
    /// siblings keep their slot (they remain in the tree), matching the old
    /// behaviour where a deleted block kept its `position`. Returns `1` if the
    /// node is somehow not found among its parent's children (defensive).
    ///
    /// NOTE: the inner `children.iter().position(...)` is O(K) per call. When
    /// projecting all K siblings in a batch this becomes O(K²). Bulk callers
    /// should use [`Self::children_ordered_block_ids`] directly and derive
    /// positions from the returned index rather than calling this per-node.
    pub(super) fn child_rank_position(&self, node: TreeID) -> i64 {
        let tree = self.tree();
        let parent = tree.parent(node).unwrap_or(TreeParentId::Root);
        let Some(children) = tree.children(parent) else {
            return 1;
        };
        match children.iter().position(|c| *c == node) {
            Some(idx) => i64::try_from(idx).unwrap_or(i64::MAX).saturating_add(1),
            None => 1,
        }
    }
    /// Block ids of `parent`'s children in fractional-index order, **including
    /// soft-deleted** ones (they keep their SQL row + position). Drives the
    /// projection's dense-rank reprojection. `None` parent ⇒ tree root.
    pub fn children_ordered_block_ids(
        &self,
        parent_id: Option<&str>,
    ) -> Result<Vec<String>, AppError> {
        self.children_ordered_block_ids_from(parent_id, 0)
    }
    /// [`Self::children_ordered_block_ids`] from index `start` on. The
    /// siblings before it are not read: reading one costs a meta-map lookup,
    /// and a space's root holds every page and tag it has.
    pub fn children_ordered_block_ids_from(
        &self,
        parent_id: Option<&str>,
        start: usize,
    ) -> Result<Vec<String>, AppError> {
        let parent = match parent_id {
            None => TreeParentId::Root,
            Some(pid) => match self.node_for(pid) {
                Some(node) => TreeParentId::Node(node),
                None => return Ok(Vec::new()),
            },
        };
        let tree = self.tree();
        let Some(children) = tree.children(parent) else {
            return Ok(Vec::new());
        };
        let mut out = Vec::with_capacity(children.len().saturating_sub(start));
        for child in children.into_iter().skip(start) {
            #[cfg(any(test, feature = "test-util"))]
            sibling_read_spy::bump();
            let meta = tree.get_meta(child).map_err(|e| {
                AppError::validation(format!("loro: children_ordered_block_ids: get_meta: {e}"))
            })?;
            out.push(read_string(&meta, FIELD_BLOCK_ID)?);
        }
        Ok(out)
    }
    /// How many blocks sit at the root of this doc's tree, soft-deleted ones
    /// included.
    pub fn root_count(&self) -> usize {
        self.tree().children_num(TreeParentId::Root).unwrap_or(0)
    }
    /// Test-only: forge a genuine position-scheme doc in place. Stamps each named
    /// node's legacy [`FIELD_POSITION`] meta to the given value and removes the scheme
    /// marker (so [`Self::sibling_order_version`] reads 0). Lets a test create a
    /// doc whose tree (fractional) order disagrees with position order — the
    /// only shape that actually drives the migration reorder loop.
    #[cfg(test)]
    pub(crate) fn force_legacy_scheme_for_test(&self, positions: &[(&str, i64)]) {
        let tree = self.tree();
        for (id, pos) in positions {
            let node = self.node_for(id).expect("force_legacy: node exists");
            let meta = tree.get_meta(node).expect("force_legacy: get_meta");
            meta.insert(FIELD_POSITION, LoroValue::from(*pos))
                .expect("force_legacy: insert position");
        }
        let engine_meta: LoroMap = self.doc.get_map(ENGINE_META_ROOT);
        let _ = engine_meta.delete(FIELD_SIBLING_ORDER_V);
        self.doc.commit();
    }
    /// The block-hierarchy [`LoroTree`] handle (attached to the doc).
    pub(super) fn tree(&self) -> LoroTree {
        self.doc.get_tree(BLOCKS_TREE_ROOT)
    }
    /// Resolve a `block_id` to its `TreeID` via the in-memory index.
    pub(super) fn node_for(&self, block_id: &str) -> Option<TreeID> {
        self.index.get(block_id).copied()
    }
    /// Resolve the requested parent into a [`TreeParentId`]:
    /// `None` → tree root; `Some(pid)` present in the index → that node;
    /// `Some(pid)` *absent* → tree root **and** record `block_id`'s
    /// intended parent in [`Self::pending_parent`] so it is re-attached
    /// when `pid` later appears.
    pub(super) fn resolve_parent(
        &mut self,
        block_id: &str,
        parent_id: Option<&str>,
    ) -> TreeParentId {
        match parent_id {
            None => TreeParentId::Root,
            Some(pid) => {
                if let Some(parent_node) = self.node_for(pid) {
                    self.pending_parent.remove(block_id);
                    TreeParentId::Node(parent_node)
                } else {
                    self.pending_parent
                        .insert(block_id.to_string(), pid.to_string());
                    TreeParentId::Root
                }
            }
        }
    }
    /// After a node for `parent_block_id` becomes available, re-parent any
    /// orphans that were waiting for it (best-effort; cycle-forming moves
    /// are logged and skipped).
    pub(super) fn attach_pending_children(&mut self, parent_block_id: &str) {
        let waiting: Vec<String> = self
            .pending_parent
            .iter()
            .filter(|(_, intended)| intended.as_str() == parent_block_id)
            .map(|(child, _)| child.clone())
            .collect();
        if waiting.is_empty() {
            return;
        }
        let Some(parent_node) = self.node_for(parent_block_id) else {
            return;
        };
        let tree = self.tree();
        for child in waiting {
            if let Some(child_node) = self.node_for(&child) {
                match tree.mov(child_node, TreeParentId::Node(parent_node)) {
                    Ok(()) => {
                        self.pending_parent.remove(&child);
                    }
                    Err(e) => {
                        tracing::warn!(
                            child, parent_block_id, error = %e,
                            "attach_pending_children: reparent failed; leaving orphan under root",
                        );
                    }
                }
            }
        }
    }
    /// Write a node's identity scalars (`block_id` back-reference + block_type).
    /// Sibling order is the tree's fractional index, so `position` is no
    /// longer written here — the legacy apply path stamps it separately via
    /// [`Self::write_legacy_position`] solely as a replay-conversion aid.
    pub(super) fn write_node_identity(
        &self,
        meta: &LoroMap,
        block_id: &str,
        block_type: &str,
    ) -> Result<(), AppError> {
        meta.insert(FIELD_BLOCK_ID, LoroValue::from(block_id))
            .map_err(|e| {
                AppError::validation(format!("loro: node {block_id}: set block_id meta: {e}"))
            })?;
        meta.insert(FIELD_BLOCK_TYPE, LoroValue::from(block_type))
            .map_err(|e| {
                AppError::validation(format!("loro: node {block_id}: set block_type: {e}"))
            })?;
        Ok(())
    }
    /// Stamp the legacy `position` sort key on a node's meta. Written only by
    /// the legacy (sparse-position) apply path so a *subsequent* legacy op in
    /// the same replay can convert its position to a slot against this sibling
    /// ([`Self::legacy_slot`]). New-scheme ops never call this.
    pub(super) fn write_legacy_position(
        &self,
        meta: &LoroMap,
        block_id: &str,
        position: i64,
    ) -> Result<(), AppError> {
        meta.insert(FIELD_POSITION, LoroValue::from(position))
            .map_err(|e| AppError::validation(format!("loro: node {block_id}: set position: {e}")))
    }
    /// Collect the `block_id`s of a node and all its (live) descendants,
    /// via pre-order DFS over `tree.children`. Used by purge to prune the
    /// whole subtree from the index before `tree.delete` orphans it.
    pub(super) fn collect_subtree_block_ids(&self, root: TreeID) -> Vec<String> {
        let tree = self.tree();
        let mut out = Vec::new();
        let mut stack = vec![root];
        while let Some(node) = stack.pop() {
            if let Ok(meta) = tree.get_meta(node)
                && let Ok(bid) = read_string(&meta, FIELD_BLOCK_ID)
            {
                out.push(bid);
            }
            if let Some(children) = tree.children(TreeParentId::Node(node)) {
                stack.extend(children);
            }
        }
        out
    }
    /// Move every nested page under `root_block_id` to the tree root,
    /// each taking its own subtree with it, and return their block ids. The
    /// walk stops at the first page on each path, so a page nested under a
    /// nested page stays where it is. A page keeps its own space, so
    /// this is what keeps it in this doc when its parent is purged out of it
    /// for a space move; a `None` root is a no-op.
    pub fn detach_nested_pages(&mut self, root_block_id: &str) -> Result<Vec<String>, AppError> {
        let Some(root) = self.node_for(root_block_id) else {
            return Ok(Vec::new());
        };
        let tree = self.tree();
        let mut detached = Vec::new();
        let mut stack = tree.children(TreeParentId::Node(root)).unwrap_or_default();
        while let Some(node) = stack.pop() {
            let meta = tree.get_meta(node).map_err(|e| {
                AppError::validation(format!(
                    "loro: detach nested pages under {root_block_id}: get_meta: {e}"
                ))
            })?;
            if read_string(&meta, FIELD_BLOCK_TYPE)? == "page" {
                let block_id = read_string(&meta, FIELD_BLOCK_ID)?;
                tree.mov(node, TreeParentId::Root).map_err(|e| {
                    AppError::validation(format!(
                        "loro: detach nested page {block_id}: tree.mov: {e}"
                    ))
                })?;
                // An explicit move to the root supersedes a recorded intent to
                // hang under the departing parent.
                self.pending_parent.remove(&block_id);
                detached.push(block_id);
                continue;
            }
            if let Some(children) = tree.children(TreeParentId::Node(node)) {
                stack.extend(children);
            }
        }
        self.doc.commit();
        Ok(detached)
    }
    /// The live (non-hard-purged) tree nodes paired with their `block_id`
    /// (read from node meta). The single forest-walk primitive shared by
    /// [`Self::rebuild_index`] and [`Self::count_alive_blocks`].
    ///
    /// Uses `get_nodes(false)` — the live forest under the tree root — so
    /// historically hard-purged tombstones (which Loro keeps under its
    /// Deleted root and which `nodes()` would return) are **never iterated**.
    /// Soft-deleted blocks keep a normal tree parent (only their `deleted_at`
    /// meta is set), so they remain reachable from the root and ARE included
    /// here; transitively-deleted descendants of a hard-purged node sit under
    /// the Deleted root and are correctly excluded.
    pub(super) fn live_nodes_with_block_id(&self) -> Vec<(TreeID, String)> {
        let tree = self.tree();
        tree.get_nodes(false)
            .into_iter()
            .filter_map(|n| {
                let meta = tree.get_meta(n.id).ok()?;
                let bid = read_string(&meta, FIELD_BLOCK_ID).ok()?;
                Some((n.id, bid))
            })
            .collect()
    }
    /// Rebuild [`Self::index`] from the tree's live node meta and drop any
    /// now-resolved/dead [`Self::pending_parent`] intents. Called after any
    /// `import` (remote ops may have created nodes the incremental index
    /// never saw). O(N_live); cold path.
    ///
    /// Returns the twins: each live node beside a better one of its block. The
    /// index takes the one the last space move put here, and of those the
    /// smallest `TreeID`, so every device that holds the same doc reads the
    /// same node. A device that heard of a page's earlier move alone can purge
    /// the node that one made.
    pub(super) fn rebuild_index(&mut self) -> Vec<(TreeID, String)> {
        let mut index: HashMap<String, TreeID> = HashMap::new();
        let mut twins = Vec::new();
        for (node, bid) in self.live_nodes_with_block_id() {
            match index.get_mut(&bid) {
                None => {
                    index.insert(bid, node);
                }
                Some(indexed) => {
                    let rank = |node: TreeID| (std::cmp::Reverse(self.came_at(node)), node);
                    let kept = std::cmp::min_by_key(node, *indexed, |node| rank(*node));
                    let twin = if kept == node { *indexed } else { node };
                    twins.push((twin, bid));
                    *indexed = kept;
                }
            }
        }
        self.index = index;
        self.reconcile_pending_parent();
        twins
    }
    /// Merge each of `twins` ([`Self::rebuild_index`]) into the node the
    /// index holds for its block: the twin's children go under that node and
    /// the twin is deleted. Two devices that each moved one page into this
    /// space before they met each seeded a node for every block of it. Each
    /// device keeps the same node, so the moves and deletes they both write
    /// here are the same ops. The caller rebuilds the index.
    pub(super) fn merge_twin_nodes(&mut self, twins: &[(TreeID, String)]) {
        let tree = self.tree();
        for (twin, block_id) in twins {
            if self.node_for(block_id).is_none() {
                continue;
            }
            let children = self.child_ids(&tree, *twin);
            self.move_children(*twin, block_id, children);
            // A block that is gone for good has no such mark.
            let mark = |meta: LoroMap| meta.insert(FIELD_MERGED, true);
            if let Err(e) = tree.get_meta(*twin).and_then(mark) {
                tracing::warn!(block_id, error = %e, "a twin node could not be marked");
            }
        }
        for (twin, block_id) in twins {
            if let Err(e) = tree.delete(*twin) {
                tracing::warn!(block_id, error = %e, "a twin node could not be deleted");
            }
        }
        self.doc.commit();
    }
    /// The children of `parent` in `tree`, in order, each with its block.
    fn child_ids(&self, tree: &LoroTree, parent: TreeID) -> Vec<(TreeID, String)> {
        let children = tree.children(TreeParentId::Node(parent));
        let children = children.unwrap_or_default().into_iter();
        children
            .filter_map(|child| Some((child, self.block_id_of(child)?)))
            .collect()
    }
    /// Put the children of `from`, a node of `block_id` that is merged into the
    /// one the index has, under that one, each behind the sibling before it in `children`.
    /// Returns whether it moved any.
    fn move_children(
        &mut self,
        from: TreeID,
        block_id: &str,
        children: Vec<(TreeID, String)>,
    ) -> bool {
        let tree = self.tree();
        let mut after: Vec<String> = Vec::new();
        let mut moved = false;
        for (child, id) in children {
            if tree.parent(child) != Some(TreeParentId::Node(from)) {
                after.insert(0, id);
                continue;
            }
            // One that is not the node of its block is a twin too, and deleted.
            if *self.index.entry(id.clone()).or_insert(child) == child {
                let placed = self.place_after(&id, block_id, &after);
                match placed.and_then(|()| self.note_followed(&id)) {
                    Ok(()) => moved = true,
                    Err(error) => {
                        tracing::warn!(block_id, %error, "a twin's child stayed under it");
                    }
                }
            }
            after.insert(0, id);
        }
        moved
    }

    /// The op that just placed `block_id` took it along with its parent: this
    /// device did not put it there.
    fn note_followed(&mut self, block_id: &str) -> Result<(), AppError> {
        let failed = |e| AppError::validation(format!("loro: mark followed on {block_id}: {e}"));
        let at = i64::from(self.own_ops());
        self.get_block_map(block_id, "mark followed")?
            .insert(FIELD_FOLLOWED, at)
            .map_err(failed)?;
        self.doc.commit();
        Ok(())
    }

    /// Another device merged a node and had not seen what this one put under it:
    /// each such block of `before`, the index of the doc when it `had` this
    /// much, goes under the node kept for its parent. Returns whether one did,
    /// and then the index is rebuilt.
    pub(super) fn follow_merged_parents(
        &mut self,
        before: &HashMap<String, TreeID>,
        had: &loro::VersionVector,
    ) -> Result<bool, AppError> {
        let tree = self.tree();
        let mut parents = std::collections::BTreeSet::new();
        for (_, node) in before
            .iter()
            .filter(|(id, _)| !self.index.contains_key(*id))
        {
            let mut above = *node;
            while let Some(TreeParentId::Node(parent)) = tree.parent(above) {
                if self.was_merged(parent) && !self.was_merged(above) {
                    parents.insert(parent);
                    break;
                }
                above = parent;
            }
        }
        if parents.is_empty() {
            return Ok(false);
        }
        // The merge took the siblings this device had them behind.
        let then = super::unseen::fork_at(&self.doc, &self.doc.vv_to_frontiers(had))?;
        let then = then.get_tree(super::BLOCKS_TREE_ROOT);
        let mut moved = false;
        for parent in parents {
            let Some(block_id) = self.block_id_of(parent) else {
                continue;
            };
            if self.node_for(&block_id).is_none() {
                continue;
            }
            let children = self.child_ids(&then, parent);
            moved |= self.move_children(parent, &block_id, children);
        }
        if moved {
            self.doc.commit();
            self.rebuild_index();
        }
        Ok(moved)
    }
    /// Record that a space move put `block_id` and every block under it in
    /// this doc at `at`. When two devices move one page to different spaces
    /// before they meet, the copy with the later time is the one both keep.
    /// Each block carries the time itself, so one dragged to another page
    /// afterwards still answers with the move that brought it.
    pub fn stamp_moved_at(&mut self, block_id: &str, at: i64) -> Result<(), AppError> {
        let node = self.node_for(block_id).ok_or_else(|| {
            AppError::validation(format!("loro: stamp moved_at: block {block_id} not found"))
        })?;
        for id in self.collect_subtree_block_ids(node) {
            self.get_block_map(&id, "stamp moved_at")?
                .insert(FIELD_MOVED_AT, LoroValue::from(at))
                .map_err(|e| AppError::validation(format!("loro: stamp moved_at on {id}: {e}")))?;
        }
        self.doc.commit();
        Ok(())
    }
    /// Test seam: drop the move time of `block_id` and every block under it,
    /// as a build that wrote none leaves them.
    #[cfg(any(test, feature = "test-util"))]
    pub fn clear_moved_at(&mut self, block_id: &str) {
        for id in self.collect_subtree_block_ids(self.node_for(block_id).unwrap()) {
            let meta = self.get_block_map(&id, "clear moved_at").unwrap();
            meta.delete(FIELD_MOVED_AT).unwrap();
        }
        self.doc.commit();
    }
    /// The latest move time `block_id` or a block under it carries here: what
    /// the next move of it has to be later than.
    pub fn latest_moved_at_under(&self, block_id: &str) -> Option<i64> {
        let ids = self.collect_subtree_block_ids(self.node_for(block_id)?);
        ids.iter().filter_map(|id| self.moved_at(id)).max()
    }
    /// When the move that put `block_id` in this doc happened
    /// ([`Self::stamp_moved_at`]). `None` for a block the doc lacks and for
    /// one no stamped move brought.
    pub fn moved_at(&self, block_id: &str) -> Option<i64> {
        let meta = self.tree().get_meta(self.node_for(block_id)?).ok()?;
        read_i64(&meta, FIELD_MOVED_AT).ok()
    }
    /// Drop stale [`Self::pending_parent`] intents after the index was
    /// rebuilt from an import. An entry is stale once the child no longer
    /// exists in the engine, or the child is already parented under a real
    /// (non-root) node — in either case re-firing `attach_pending_children`
    /// later would act on out-of-date intent. Entries whose intended parent
    /// is *still* absent are kept (the safety net is still pending).
    pub(super) fn reconcile_pending_parent(&mut self) {
        if self.pending_parent.is_empty() {
            return;
        }
        let tree = self.tree();
        let index = &self.index;
        self.pending_parent.retain(|child, _intended| {
            let Some(&child_node) = index.get(child) else {
                return false; // child gone (purged / never landed) → drop
            };
            // Already attached to a real parent (a converged remote reparent
            // satisfied the intent) → drop.
            !matches!(tree.parent(child_node), Some(TreeParentId::Node(_)))
        });
    }
    /// Derive a node's parent `block_id` from the tree structure.
    /// `Ok(None)` for a tree root (top-level block), a deleted/uncreated
    /// parent, or a missing node. The parent's `block_id` is read back
    /// from the parent node's meta.
    pub(super) fn parent_block_id_of(&self, node: TreeID) -> Result<Option<String>, AppError> {
        match self.tree().parent(node) {
            Some(TreeParentId::Node(parent_node)) => {
                let parent_meta = self.tree().get_meta(parent_node).map_err(|e| {
                    AppError::validation(format!("loro: parent_block_id_of: get_meta: {e}"))
                })?;
                Ok(Some(read_string(&parent_meta, FIELD_BLOCK_ID)?))
            }
            _ => Ok(None),
        }
    }
    /// Internal helper — fetch a block's tree-node **meta map** by id with
    /// a uniform error-context prefix so each caller doesn't repeat the
    /// boilerplate. Errors if the `block_id` is unknown to the index.
    pub(super) fn get_block_map(&self, block_id: &str, ctx: &str) -> Result<LoroMap, AppError> {
        let node = self.node_for(block_id).ok_or_else(|| {
            AppError::validation(format!("loro: {ctx}: block {block_id} not found"))
        })?;
        self.tree().get_meta(node).map_err(|e| {
            AppError::validation(format!("loro: {ctx}: block {block_id} get_meta: {e}"))
        })
    }
}

#[cfg(test)]
mod children_contract_tests {
    //! Contract pin for the child listing whose only coverage lived
    //! in the app crate.
    use super::LoroEngine;

    /// Reddens if `children_ordered_block_ids` stops returning the root
    /// forest for `None` or the empty vector for a parent the engine does
    /// not hold; the sibling order itself is pinned in `merge/apply.rs`.
    #[test]
    fn children_ordered_block_ids_root_forest_and_unknown_parent_3443() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "p", None, 0).unwrap();
        e.apply_create_block_at("Q", "page", "q", None, 1).unwrap();
        e.apply_create_block_at("C0", "leaf", "c", Some("P"), 0)
            .unwrap();

        assert_eq!(e.children_ordered_block_ids(None).unwrap(), vec!["P", "Q"]);
        assert_eq!(
            e.children_ordered_block_ids(Some("ghost")).unwrap(),
            Vec::<String>::new()
        );
    }
}

#[cfg(test)]
mod detach_nested_pages_tests {
    //! The page-boundary walk behind the space move's old-doc prune.
    use super::LoroEngine;

    /// P holds a content child, a nested page K (with its own content child
    /// and a page nested under it), and a content block that hides a second
    /// nested page deeper down. Detaching from P re-roots exactly the two
    /// pages met first on each path, each with its subtree intact.
    #[test]
    fn detach_nested_pages_re_roots_each_first_page_with_its_subtree() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "p", None, 0).unwrap();
        e.apply_create_block_at("C", "content", "c", Some("P"), 0)
            .unwrap();
        e.apply_create_block_at("K", "page", "k", Some("P"), 1)
            .unwrap();
        e.apply_create_block_at("KC", "content", "kc", Some("K"), 0)
            .unwrap();
        e.apply_create_block_at("KK", "page", "kk", Some("K"), 1)
            .unwrap();
        e.apply_create_block_at("X", "content", "x", Some("P"), 2)
            .unwrap();
        e.apply_create_block_at("XK", "page", "xk", Some("X"), 0)
            .unwrap();

        let mut detached = e.detach_nested_pages("P").unwrap();
        detached.sort();

        assert_eq!(
            detached,
            vec!["K", "XK"],
            "one page per path, nothing deeper"
        );
        assert_eq!(e.read_parent("K").unwrap(), None, "K is a root now");
        assert_eq!(e.read_parent("XK").unwrap(), None, "XK is a root now");
        assert_eq!(
            e.read_parent("KC").unwrap().as_deref(),
            Some("K"),
            "K's subtree travels with K"
        );
        assert_eq!(
            e.read_parent("KK").unwrap().as_deref(),
            Some("K"),
            "a page under K is behind K's boundary and stays there"
        );
        assert_eq!(
            e.children_ordered_block_ids(Some("P")).unwrap(),
            vec!["C", "X"],
            "P keeps its non-page children"
        );
        let mut roots = e.children_ordered_block_ids(None).unwrap();
        roots.sort();
        assert_eq!(
            roots,
            vec!["K", "P", "XK"],
            "the detached pages join the root forest"
        );
    }

    #[test]
    fn detach_nested_pages_is_a_noop_without_pages_or_root() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "p", None, 0).unwrap();
        e.apply_create_block_at("C", "content", "c", Some("P"), 0)
            .unwrap();

        assert_eq!(e.detach_nested_pages("P").unwrap(), Vec::<String>::new());
        assert_eq!(
            e.detach_nested_pages("ghost").unwrap(),
            Vec::<String>::new()
        );
        assert_eq!(e.read_parent("C").unwrap().as_deref(), Some("P"));
    }
}

#[cfg(test)]
mod twin_and_move_time_tests {
    //! Two devices that each seeded one page into a doc before they met, and
    //! the time a space move leaves on the page.
    use super::LoroEngine;

    /// A and B each seeded page `P` with block `C`, and each wrote a block of
    /// its own under its `C`.
    fn twins() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        for (engine, own) in [(&mut a, "ONLY_A"), (&mut b, "ONLY_B")] {
            engine
                .apply_create_block("P", "page", "Plan", None, 0)
                .unwrap();
            engine
                .apply_create_block("C", "content", "first", Some("P"), 0)
                .unwrap();
            engine
                .apply_create_block(own, "content", own, Some("C"), 0)
                .unwrap();
        }
        (a, b)
    }

    fn sorted(blocks: &[agaric_core::ulid::BlockId]) -> Vec<String> {
        let mut ids: Vec<String> = blocks.iter().map(|b| b.as_str().to_owned()).collect();
        ids.sort();
        ids
    }

    #[test]
    fn an_import_merges_twin_nodes_into_the_same_one_on_both_devices_7586() {
        let (mut a, mut b) = twins();
        let (from_a, from_b) = (a.export_snapshot().unwrap(), b.export_snapshot().unwrap());

        let delta_a = a.import_with_changed_purged_tagscope(&from_b).unwrap();
        let delta_b = b.import_with_changed_purged_tagscope(&from_a).unwrap();

        let all = vec!["C", "ONLY_A", "ONLY_B", "P"];
        for (name, engine, delta) in [("A", &a, &delta_a), ("B", &b, &delta_b)] {
            assert_eq!(
                sorted(&engine.live_blocks_preorder()),
                all,
                "{name}: one node of each block"
            );
            for own in ["ONLY_A", "ONLY_B"] {
                assert_eq!(
                    engine.read_parent(own).unwrap().as_deref(),
                    Some("C"),
                    "{name}: {own} is under the one C"
                );
            }
            assert_eq!(
                sorted(&delta.changed),
                all,
                "{name}: the block the merge moved is projected with the rest"
            );
            assert_eq!(sorted(&delta.purged), Vec::<String>::new(), "{name}");
        }
        for id in ["P", "C"] {
            assert_eq!(
                a.node_for(id),
                b.node_for(id),
                "both devices kept the same node of {id}"
            );
        }

        // Each device's merge reaches the other, and changes nothing there.
        let (from_a, from_b) = (a.export_snapshot().unwrap(), b.export_snapshot().unwrap());
        a.import_with_changed_purged_tagscope(&from_b).unwrap();
        b.import_with_changed_purged_tagscope(&from_a).unwrap();
        assert_eq!(sorted(&a.live_blocks_preorder()), all);
        assert_eq!(
            a.children_ordered_block_ids(Some("C")).unwrap(),
            b.children_ordered_block_ids(Some("C")).unwrap(),
            "the merged block's children are in one order on both"
        );
    }

    #[test]
    fn the_index_names_the_smallest_of_three_nodes_7586() {
        let (mut a, b) = twins();
        let mut c = LoroEngine::with_peer_id("DEV-C").unwrap();
        c.apply_create_block("P", "page", "Plan", None, 0).unwrap();
        a.import(&b.export_snapshot().unwrap()).unwrap();
        a.import(&c.export_snapshot().unwrap()).unwrap();

        let twins = a.rebuild_index();

        let mut of_p: Vec<_> = twins.iter().filter(|(_, id)| id == "P").collect();
        of_p.sort();
        assert_eq!(of_p.len(), 2, "two of the three nodes of P are twins");
        let kept = a.node_for("P").unwrap();
        assert!(
            of_p.iter().all(|(twin, _)| kept < *twin),
            "the indexed node is smaller than each twin"
        );
        a.merge_twin_nodes(&twins);
        assert_eq!(a.rebuild_index(), Vec::new(), "no twin is left");
        assert_eq!(
            a.node_for("P"),
            Some(kept),
            "the kept node is the indexed one"
        );
    }

    #[test]
    fn every_block_of_a_moved_page_carries_the_move_time_7586() {
        let mut e = LoroEngine::new();
        e.apply_create_block("P", "page", "Plan", None, 0).unwrap();
        e.apply_create_block("C", "content", "first", Some("P"), 0)
            .unwrap();
        e.apply_create_block("D", "content", "deeper", Some("C"), 0)
            .unwrap();
        e.apply_create_block("Q", "page", "Other", None, 1).unwrap();
        assert_eq!(e.moved_at("D"), None, "no move brought the page");
        assert_eq!(e.moved_at("NOWHERE"), None, "a block the doc lacks");

        e.stamp_moved_at("P", 7).unwrap();
        for id in ["P", "C", "D"] {
            assert_eq!(e.moved_at(id), Some(7), "{id}");
        }
        assert_eq!(e.moved_at("Q"), None, "a page that did not move");

        // Dragged to another page, the block still answers with its move.
        e.apply_move_block_to("C", Some("Q"), 0).unwrap();
        assert_eq!(e.moved_at("D"), Some(7));
        // Written under the page afterwards, a block came with no move.
        e.apply_create_block("LATER", "content", "new", Some("P"), 0)
            .unwrap();
        assert_eq!(e.moved_at("LATER"), None);

        e.stamp_moved_at("C", 9).unwrap();
        assert_eq!((e.moved_at("C"), e.moved_at("D")), (Some(9), Some(9)));
        assert_eq!(e.moved_at("P"), Some(7), "only the blocks under it");
        e.clear_moved_at("C");
        assert_eq!((e.moved_at("C"), e.moved_at("D")), (None, None));
        assert!(
            e.stamp_moved_at("NOWHERE", 1).is_err(),
            "a block the doc lacks takes no stamp"
        );
    }
}
