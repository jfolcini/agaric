//! Read-back getters and queries for [`LoroEngine`].
//!
//! `read_*` projections (block / properties / parent / position / tags /
//! deleted), `list_children_walk`, and `count_alive_blocks`.

use super::*;

impl LoroEngine {
    /// Read a block back from the doc.  Returns `Ok(None)` when the
    /// block_id is absent.  Returns `Err(AppError::Validation)` when
    /// a meta field is present but has the wrong shape (writer / reader
    /// mismatch — should fail loudly). `parent_id` is derived from the
    /// tree structure; `position` from the node-meta sort key.
    pub fn read_block(&self, block_id: &str) -> Result<Option<BlockSnapshot>, AppError> {
        let Some(node) = self.node_for(block_id) else {
            return Ok(None);
        };
        let block_map = self.tree().get_meta(node).map_err(|e| {
            AppError::validation(format!("loro: read_block {block_id}: get_meta: {e}"))
        })?;

        let block_type = read_string(&block_map, FIELD_BLOCK_TYPE)
            .map_err(|e| ctx_err(&e, &format!("block {block_id}: block_type")))?;
        let content = read_text(&block_map, FIELD_CONTENT)
            .map_err(|e| ctx_err(&e, &format!("block {block_id}: content")))?;
        let parent_id = self.parent_block_id_of(node)?;
        // Sibling order is the tree's fractional index; `position` is the
        // dense 1-based rank among the parent's children, not the legacy meta.
        let position = self.child_rank_position(node);

        Ok(Some(BlockSnapshot {
            block_id: block_id.to_string(),
            block_type,
            content,
            parent_id,
            position,
            space: self.space_of_node(node),
        }))
    }
    /// Membership-only companion to [`Self::read_block`].
    ///
    /// `true` iff `block_id` resolves to a node in this engine's index. This
    /// is EXACTLY the predicate `read_block(block_id)` distinguishes with its
    /// `Ok(None)` arm — that arm is reached on, and only on, a `node_for`
    /// miss — so `!contains_block(id)` is interchangeable with
    /// `matches!(read_block(id), Ok(None))` for every input:
    ///
    /// * absent from the index ⇒ `read_block` ⇒ `Ok(None)`, here ⇒ `false`;
    /// * present and well-formed ⇒ `read_block` ⇒ `Ok(Some(_))`, here ⇒ `true`;
    /// * present but MALFORMED (a meta field of the wrong shape) ⇒ `read_block`
    ///   ⇒ `Err`, which is not `Ok(None)`, and here ⇒ `true`. Callers that skip
    ///   on absence therefore still dispatch a malformed node, still let
    ///   `get_block_map` raise, and still report — the malformed case is
    ///   real drift and must not be silenced by a membership probe.
    ///
    /// It exists because that predicate is all the fan-out guards want, while
    /// [`Self::read_block`] pays for a whole [`BlockSnapshot`] to answer it: a
    /// `block_type` scalar, a full `read_text` of the content, a SECOND
    /// `get_meta` for the parent, and an O(K) sibling scan in
    /// `Self::child_rank_position`. Sweeping a delete cohort that way is
    /// O(N·K) for a question the index answers in O(1) — the same lean-companion
    /// move [`Self::read_block_content`] makes for the edit hot path.
    pub fn contains_block(&self, block_id: &str) -> bool {
        self.node_for(block_id).is_some()
    }
    /// Whether this doc's own peer minted `block_id`'s node, i.e. this device
    /// created the block: a node's `TreeID` carries the peer that made
    /// it, and every engine on the write path is built with this device's peer
    /// (`LoroEngine::with_peer_id_epoch`). `false` for a block the doc lacks,
    /// and for one minted under this device's retired pre-reset peer id,
    /// which no device holds now: like a device that is gone, nobody created it.
    pub fn created_here(&self, block_id: &str) -> bool {
        let own = || filed::own_before(self.doc.peer_id(), self.converted_spaces.values());
        self.node_for(block_id)
            .is_some_and(|node| own().contains(&node.peer))
    }
    /// Lean, content-only companion to [`Self::read_block`] for the edit
    /// hot path.
    ///
    /// Returns exactly the same string as `read_block(block_id)?.content`,
    /// with the same `Ok(None)`-for-absent contract, but does ONLY the work
    /// needed to reach `content`: `node_for` → `get_meta` → `read_text`.
    /// It deliberately skips the two extras `read_block` performs to build a
    /// full [`BlockSnapshot`] but which the keystroke edit path never reads:
    ///   * the `block_type` scalar read,
    ///   * `parent_block_id_of` — a SECOND `get_meta` (the parent's), and
    ///   * `child_rank_position` — an O(K) scan of the sibling list.
    ///
    /// The `content` derivation is byte-identical: it fetches the same node's
    /// same meta map and calls the same `read_text(FIELD_CONTENT)` with the
    /// same error-context prefix, so an existing block yields the same bytes
    /// and a missing/malformed block yields the same `Ok(None)` / `Err`.
    pub fn read_block_content(&self, block_id: &str) -> Result<Option<String>, AppError> {
        let Some(node) = self.node_for(block_id) else {
            return Ok(None);
        };
        let block_map = self.tree().get_meta(node).map_err(|e| {
            AppError::validation(format!("loro: read_block {block_id}: get_meta: {e}"))
        })?;
        let content = read_text(&block_map, FIELD_CONTENT)
            .map_err(|e| ctx_err(&e, &format!("block {block_id}: content")))?;
        Ok(Some(content))
    }
    /// Bulk variant of [`Self::read_block`] for projecting MANY blocks at once
    /// (sync-pull reprojection). Returns one entry per input id, in the
    /// SAME order, with the SAME `Ok(None)`-for-absent semantics as
    /// [`Self::read_block`].
    ///
    /// Why this exists: [`Self::read_block`] derives `position` via
    /// `Self::child_rank_position`, whose `children.iter().position(...)` is
    /// an O(K) scan of the sibling list. Calling it once per block during a
    /// bulk reprojection makes the projection O(N·K) — O(N²) for a flat space
    /// (K≈N), exactly the pattern `Self::child_rank_position`'s docstring
    /// warns against. Here we build a per-parent `TreeID → 1-based-rank` index
    /// ONCE for each distinct parent touched (each via a single
    /// `tree.children(parent)` pass), then look up every block's rank in O(1).
    /// Total cost is ~O(N + Σ children) ≈ O(N) instead of O(N·K).
    ///
    /// The projected `position` is byte-identical to what
    /// `Self::child_rank_position` produces: both derive the parent via
    /// `tree.parent(node)` and rank within the SAME `tree.children(parent)`
    /// order, so the only change is *when* the sibling list is scanned (once
    /// per parent here vs. once per block before).
    pub fn read_blocks_bulk(
        &self,
        block_ids: &[&str],
    ) -> Result<Vec<Option<BlockSnapshot>>, AppError> {
        let tree = self.tree();
        // Memoise `parent → (child TreeID → 1-based rank)`. Built lazily so a
        // parent whose children list is empty/absent is still cached as such,
        // and each `tree.children(parent)` pass runs at most once per parent.
        let mut rank_by_parent: HashMap<TreeParentId, HashMap<TreeID, i64>> = HashMap::new();
        let mut out = Vec::with_capacity(block_ids.len());
        for block_id in block_ids {
            let Some(node) = self.node_for(block_id) else {
                out.push(None);
                continue;
            };
            let block_map = self.tree().get_meta(node).map_err(|e| {
                AppError::validation(format!("loro: read_blocks_bulk {block_id}: get_meta: {e}"))
            })?;
            let block_type = read_string(&block_map, FIELD_BLOCK_TYPE)
                .map_err(|e| ctx_err(&e, &format!("block {block_id}: block_type")))?;
            let content = read_text(&block_map, FIELD_CONTENT)
                .map_err(|e| ctx_err(&e, &format!("block {block_id}: content")))?;
            let parent_id = self.parent_block_id_of(node)?;

            // Position: identical derivation to `child_rank_position`, but the
            // per-parent rank map is built once and reused across all blocks
            // sharing that parent (and across this whole bulk call).
            let parent = tree.parent(node).unwrap_or(TreeParentId::Root);
            let ranks = rank_by_parent.entry(parent).or_insert_with(|| {
                let mut m = HashMap::new();
                if let Some(children) = self.children_of(parent) {
                    for (idx, child) in children.iter().enumerate() {
                        // 1-based rank, saturating exactly as `child_rank_position`.
                        let rank = i64::try_from(idx).unwrap_or(i64::MAX).saturating_add(1);
                        m.insert(*child, rank);
                    }
                }
                m
            });
            // `Some` rank for any node that is a child of `parent`; fall back to
            // `1` for the "node not found among its parent's children" case,
            // matching `child_rank_position`'s defensive default.
            let position = ranks.get(&node).copied().unwrap_or(1);

            out.push(Some(BlockSnapshot {
                block_id: block_id.to_string(),
                block_type,
                content,
                parent_id,
                position,
                space: self.space_of_node(node),
            }));
        }
        Ok(out)
    }
    /// Typed variant of the per-block property read: returns each
    /// value as a native [`PropertyValue`] so the SQL projection can route
    /// `Num`/`Bool` without consulting `property_definitions`. Used by the
    /// inbound re-projection path and the unified state-projection.
    /// Returns an empty `Vec` when the block has never had any properties.
    pub fn read_all_properties_typed(
        &self,
        block_id: &str,
    ) -> Result<Vec<(String, PropertyValue)>, AppError> {
        let props_root = self.root_of(BLOCK_PROPERTIES_ROOT, block_id);
        let Some(voc) = props_root.get(block_id) else {
            return Ok(Vec::new());
        };
        let block_props: LoroMap = voc
            .into_container()
            .map_err(|_| {
                AppError::validation(format!(
                    "loro: read_all_properties_typed block {block_id} props slot is not a container"
                ))
            })?
            .into_map()
            .map_err(|_| {
                AppError::validation(format!(
                    "loro: read_all_properties_typed block {block_id} props is not a LoroMap"
                ))
            })?;
        let mut out: Vec<(String, PropertyValue)> = Vec::with_capacity(block_props.len());
        let mut err: Option<AppError> = None;
        block_props.for_each(|key, value_voc| {
            if err.is_some() {
                return;
            }
            match value_voc.into_value() {
                Ok(v) => match PropertyValue::from_loro(v) {
                    Ok(pv) => out.push((key.to_string(), pv)),
                    Err(e) => err = Some(e),
                },
                Err(_) => {
                    err = Some(AppError::validation(format!(
                        "loro: read_all_properties_typed {block_id}/{key} expected scalar"
                    )));
                }
            }
        });
        if let Some(e) = err {
            return Err(e);
        }
        Ok(out)
    }
    /// Single-key companion to [`Self::read_all_properties_typed`].
    ///
    /// Returns `Ok(None)` for an unset key (no entry in the map),
    /// `Ok(Some(PropertyValue::Null))` for an explicit-null clear, and
    /// `Ok(Some(value))` for any present scalar.
    pub fn read_property_typed(
        &self,
        block_id: &str,
        key: &str,
    ) -> Result<Option<PropertyValue>, AppError> {
        let props_root = self.root_of(BLOCK_PROPERTIES_ROOT, block_id);
        let Some(voc) = props_root.get(block_id) else {
            return Ok(None);
        };
        let block_props: LoroMap = voc
            .into_container()
            .map_err(|_| {
                AppError::validation(format!(
                    "loro: read_property_typed block {block_id} props slot is not a container"
                ))
            })?
            .into_map()
            .map_err(|_| {
                AppError::validation(format!(
                    "loro: read_property_typed block {block_id} props is not a LoroMap"
                ))
            })?;
        let Some(value_voc) = block_props.get(key) else {
            return Ok(None);
        };
        let value = value_voc.into_value().map_err(|_| {
            AppError::validation(format!(
                "loro: read_property_typed {block_id}/{key} expected scalar"
            ))
        })?;
        Ok(Some(PropertyValue::from_loro(value)?))
    }
    /// Read the current parent `block_id`, derived from the tree
    /// structure. `Ok(None)` for a top-level block, `Err` if the block
    /// is missing from the engine.
    pub fn read_parent(&self, block_id: &str) -> Result<Option<String>, AppError> {
        let node = self.node_for(block_id).ok_or_else(|| {
            AppError::validation(format!("loro: read parent: block {block_id} not found"))
        })?;
        self.parent_block_id_of(node)
    }
    /// Read the current position: the dense 1-based rank among the parent's
    /// children in fractional-index order, not the legacy meta key.
    pub fn read_position(&self, block_id: &str) -> Result<i64, AppError> {
        let node = self.node_for(block_id).ok_or_else(|| {
            AppError::validation(format!("loro: read position: block {block_id} not found"))
        })?;
        Ok(self.child_rank_position(node))
    }
    /// Read the current tag-id set for `block_id`.  Returns an empty
    /// vector (not `None`) when the block has never had any tags or
    /// when its container has been emptied — the SQL projection that
    /// this mirrors uses `LEFT JOIN block_tags`, so "no row" and "no
    /// tag" flatten to the same shape at the read boundary.
    ///
    /// The result is **deduplicated**: this is the authoritative
    /// input to `reproject_block_tags_from_engine`, and duplicates can
    /// still exist in storage — legacy LoroList slots may carry
    /// duplicate elements from concurrent
    /// adds, and a map slot can hold the same tag_id under both a
    /// stale-name key (pre-rename) and its current-name key. Order:
    /// first-occurrence for legacy lists (insertion order), normalized-
    /// name key order for map slots (loro map state is a BTreeMap).
    ///
    /// Companion to `apply_add_tag` / `apply_remove_tag`,
    /// used by the sync-pull projection, engine unit tests and
    /// parity-check paths.
    pub fn read_tags(&self, block_id: &str) -> Result<Vec<String>, AppError> {
        let tags_root = self.root_of(BLOCK_TAGS_ROOT, block_id);
        let mut out: Vec<String> = Vec::new();
        let mut err: Option<AppError> = None;
        let mut push_unique = |tag_id: String| {
            if !out.contains(&tag_id) {
                out.push(tag_id);
            }
        };
        match tags_slot(&tags_root, block_id, "read_tags")? {
            None => return Ok(Vec::new()),
            Some(TagsSlot::Map(tag_map)) => {
                tag_map.for_each(|key, voc| {
                    if err.is_some() {
                        return;
                    }
                    match voc.into_value() {
                        Ok(LoroValue::String(s)) => push_unique((*s).clone()),
                        Ok(other) => {
                            err = Some(AppError::validation(format!(
                                "loro: read_tags block {block_id} key {key}: \
                                 expected String tag_id, got {other:?}"
                            )));
                        }
                        Err(_) => {
                            err = Some(AppError::validation(format!(
                                "loro: read_tags block {block_id} key {key}: \
                                 tag value is not a scalar"
                            )));
                        }
                    }
                });
            }
            Some(TagsSlot::List(block_tags)) => {
                block_tags.for_each(|voc| {
                    if err.is_some() {
                        return;
                    }
                    match voc.into_value() {
                        Ok(LoroValue::String(s)) => push_unique((*s).clone()),
                        Ok(other) => {
                            err = Some(AppError::validation(format!(
                                "loro: read_tags block {block_id}: expected String tag, got {other:?}"
                            )));
                        }
                        Err(_) => {
                            err = Some(AppError::validation(format!(
                                "loro: read_tags block {block_id}: tag value is not a scalar"
                            )));
                        }
                    }
                });
            }
        }
        if let Some(e) = err {
            return Err(e);
        }
        Ok(out)
    }
    /// Every `(block, tag)` edge the doc's tag maps hold for a block the doc
    /// holds, each block's tags as [`Self::read_tags`] reads them. A map
    /// kept for a block the doc no longer holds is skipped: a tag added
    /// concurrently with the block's move to another space survives the move's
    /// prune here, and only the doc that holds a block has its tags, as the
    /// import projection and the reconciliation oracle read them.
    pub fn read_tag_edges(&self) -> Result<Vec<(String, String)>, AppError> {
        let mut blocks = Vec::new();
        self.for_each_slot(BLOCK_TAGS_ROOT, |block_id, _| {
            if self.contains_block(block_id) {
                blocks.push(block_id.to_owned());
            }
        });
        let mut edges = Vec::new();
        for block_id in blocks {
            for tag_id in self.read_tags(&block_id)? {
                edges.push((block_id.clone(), tag_id));
            }
        }
        Ok(edges)
    }
    /// Whether this block is in the Trash ([`Self::read_deleted_at`]). Errors
    /// for a block the engine does not hold.
    pub fn read_deleted(&self, block_id: &str) -> Result<bool, AppError> {
        self.get_block_map(block_id, "read deleted")?;
        Ok(self.read_deleted_at(block_id)?.is_some())
    }
    /// When this block went to the Trash: its own mark, else that of the
    /// nearest block above it that has one. `None` for a live block and for one
    /// the engine does not hold.
    ///
    /// The doc holds a mark only for what the user deleted. What lies below is
    /// deleted for as long as it lies there, and nothing is written for it, so
    /// no device can hold a copy of the answer that is older than the tree.
    /// This is the one place it is worked out; SQL's `deleted_at` column is a
    /// projection of it.
    pub fn read_deleted_at(&self, block_id: &str) -> Result<Option<String>, AppError> {
        let tree = self.tree();
        let mut next = self.node_for(block_id).map(TreeParentId::Node);
        while let Some(TreeParentId::Node(node)) = next {
            if let Some(at) = self.delete_mark(node)? {
                return Ok(Some(at));
            }
            next = tree.parent(node);
        }
        Ok(None)
    }
    /// [`Self::read_deleted_at`] in epoch-ms.
    pub fn deleted_at_ms(&self, block_id: &str) -> Result<Option<i64>, AppError> {
        self.read_deleted_at(block_id)?
            .as_deref()
            .map(deleted_at_ms)
            .transpose()
    }
    /// The topmost block that is in the Trash with `block_id`, itself included:
    /// where a restore of it starts. `None` for a live block.
    pub fn top_of_the_deleted(&self, block_id: &str) -> Result<Option<String>, AppError> {
        let mut top = None;
        let mut next = Some(block_id.to_owned());
        while let Some(id) = next {
            if self.read_deleted_at(&id)?.is_none() {
                break;
            }
            next = self.read_parent(&id)?;
            top = Some(id);
        }
        Ok(top)
    }
    /// The mark a delete of just this node left on it.
    pub(super) fn delete_mark(&self, node: TreeID) -> Result<Option<String>, AppError> {
        let meta = self.tree().get_meta(node).map_err(|e| {
            AppError::validation(format!("loro: delete mark of {node}: get_meta: {e}"))
        })?;
        read_deleted_at_meta(&meta, "delete mark")
    }
    /// [`Self::read_deleted_at`] of `block_id` and of every block below it, a
    /// parent before its children. Empty for a block the engine does not hold.
    pub fn deleted_at_below(&self, block_id: &str) -> Result<Vec<(String, Option<i64>)>, AppError> {
        let Some(node) = self.node_for(block_id) else {
            return Ok(Vec::new());
        };
        self.deleted_at_from(vec![(node, self.read_deleted_at(block_id)?)])
    }
    /// The blocks of `nodes` and below them, each with its time: `nodes` gives
    /// the time of its own members.
    fn deleted_at_from(
        &self,
        mut nodes: Vec<(TreeID, Option<String>)>,
    ) -> Result<Vec<(String, Option<i64>)>, AppError> {
        let tree = self.tree();
        let mut out = Vec::new();
        while let Some((node, at)) = nodes.pop() {
            for child in self
                .children_of(TreeParentId::Node(node))
                .unwrap_or_default()
            {
                let own = self.delete_mark(child)?;
                nodes.push((child, own.or_else(|| at.clone())));
            }
            let meta = tree
                .get_meta(node)
                .map_err(|e| AppError::validation(format!("loro: deleted_at_from: {e}")))?;
            // A node without a block id is no block ([`Self::rebuild_index`]).
            if let Ok(block_id) = read_string(&meta, FIELD_BLOCK_ID) {
                out.push((block_id, at.as_deref().map(deleted_at_ms).transpose()?));
            }
        }
        Ok(out)
    }
    /// Collect the live (non-soft-deleted) child `block_id`s of `parent_id` in
    /// sibling order — the tree's **fractional-index order**, which is
    /// the authoritative sibling order projected into the SQL `position` column.
    ///
    /// This call exists for parity tests and debug paths only; production
    /// reads flow through the indexed SQL `blocks` table.
    pub fn list_children_walk(&self, parent_id: &str) -> Result<Vec<String>, AppError> {
        let Some(parent_node) = self.node_for(parent_id) else {
            return Ok(Vec::new());
        };
        if self.read_deleted_at(parent_id)?.is_some() {
            return Ok(Vec::new());
        }
        let tree = self.tree();
        let Some(children) = self.children_of(TreeParentId::Node(parent_node)) else {
            return Ok(Vec::new());
        };
        let mut out = Vec::with_capacity(children.len());
        for child in children {
            let meta = tree.get_meta(child).map_err(|e| {
                AppError::validation(format!("loro: list_children_walk: get_meta: {e}"))
            })?;
            if read_deleted_at_meta(&meta, "child")?.is_some() {
                continue; // soft-deleted — excluded, like the SQL filter
            }
            out.push(read_string(&meta, FIELD_BLOCK_ID)?);
        }
        Ok(out)
    }
    /// How many blocks are live. For audits and parity checks, not a hot path.
    pub fn count_alive_blocks(&self) -> Result<usize, AppError> {
        Ok(self.live_block_ids()?.len())
    }

    /// The blocks that are in the doc and not in the Trash.
    pub fn live_block_ids(&self) -> Result<Vec<String>, AppError> {
        let mut roots = Vec::new();
        for root in self.children_of(TreeParentId::Root).unwrap_or_default() {
            roots.push((root, self.delete_mark(root)?));
        }
        let mut blocks = self.deleted_at_from(roots)?;
        blocks.retain(|(_, deleted_at)| deleted_at.is_none());
        Ok(blocks.into_iter().map(|(id, _)| id).collect())
    }
}

#[cfg(test)]
mod read_blocks_bulk_tests {
    use super::LoroEngine;

    /// The bulk reprojection (`read_blocks_bulk`) must yield the EXACT
    /// same `BlockSnapshot` (including the dense `position` rank) as the
    /// per-block `read_block` path, on a FLAT space — one parent, many ordered
    /// siblings (K≈N), the O(N²) pattern this change replaces with an O(1)
    /// per-block rank lookup.
    #[test]
    fn flat_space_bulk_positions_match_per_block() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "parent", "p", None, 0)
            .unwrap();
        // 200 ordered children under the single parent P. Insert at the END
        // each time (index = current count) so the fractional-index order is
        // C0, C1, ... C199 — a flat sibling list.
        let n = 200usize;
        let ids: Vec<String> = (0..n).map(|i| format!("C{i}")).collect();
        for (i, id) in ids.iter().enumerate() {
            e.apply_create_block_at(id, "child", "x", Some("P"), i)
                .unwrap();
        }

        // Project every block (parent + children) via BOTH paths and compare.
        let mut all_ids: Vec<&str> = vec!["P"];
        all_ids.extend(ids.iter().map(String::as_str));

        let bulk = e.read_blocks_bulk(&all_ids).unwrap();
        assert_eq!(bulk.len(), all_ids.len());
        for (id, bulk_snap) in all_ids.iter().zip(&bulk) {
            let per_block = e.read_block(id).unwrap();
            assert_eq!(
                bulk_snap, &per_block,
                "bulk snapshot for {id} differs from per-block read_block",
            );
        }

        // And explicitly: child Ci has dense 1-based rank i+2 (the parent P
        // occupies rank 1 under the root; under P the children are 1..=n).
        for (i, id) in ids.iter().enumerate() {
            let snap = bulk[i + 1].as_ref().expect("child snapshot present");
            assert_eq!(
                snap.position,
                i64::try_from(i).unwrap() + 1,
                "child {id} rank"
            );
            assert_eq!(snap.parent_id.as_deref(), Some("P"));
        }
    }

    /// Nested / multi-parent case — several parents each with their own
    /// children, plus root-level blocks. Every block's bulk snapshot must match
    /// the per-block path, proving the per-parent index keys ranks correctly
    /// (no cross-parent bleed) and that root blocks rank among the root forest.
    #[test]
    fn nested_multi_parent_bulk_positions_match_per_block() {
        let mut e = LoroEngine::new();
        // Two root-level parents A and B (ranks 1 and 2 under the root).
        e.apply_create_block_at("A", "parent", "a", None, 0)
            .unwrap();
        e.apply_create_block_at("B", "parent", "b", None, 1)
            .unwrap();
        // A has three children; B has two; A1 has a grandchild.
        e.apply_create_block_at("A1", "child", "a1", Some("A"), 0)
            .unwrap();
        e.apply_create_block_at("A2", "child", "a2", Some("A"), 1)
            .unwrap();
        e.apply_create_block_at("A3", "child", "a3", Some("A"), 2)
            .unwrap();
        e.apply_create_block_at("B1", "child", "b1", Some("B"), 0)
            .unwrap();
        e.apply_create_block_at("B2", "child", "b2", Some("B"), 1)
            .unwrap();
        e.apply_create_block_at("G", "grandchild", "g", Some("A1"), 0)
            .unwrap();
        // A third root-level block C (rank 3 under the root).
        e.apply_create_block_at("C", "leaf", "c", None, 2).unwrap();

        // Intentionally pass the ids in a SCRAMBLED order (not grouped by
        // parent) so the memoised per-parent index is exercised across
        // interleaved parents.
        let all_ids = ["G", "A2", "B", "C", "A", "B2", "A1", "B1", "A3"];
        let bulk = e.read_blocks_bulk(&all_ids).unwrap();
        assert_eq!(bulk.len(), all_ids.len());
        for (id, bulk_snap) in all_ids.iter().zip(&bulk) {
            let per_block = e.read_block(id).unwrap();
            assert_eq!(
                bulk_snap, &per_block,
                "bulk snapshot for {id} differs from per-block read_block",
            );
        }

        // Spot-check a few derived ranks to pin the expectation explicitly.
        let by_id = |want: &str| {
            all_ids
                .iter()
                .position(|i| *i == want)
                .map(|idx| bulk[idx].as_ref().unwrap())
                .unwrap()
        };
        assert_eq!(by_id("A").position, 1);
        assert_eq!(by_id("B").position, 2);
        assert_eq!(by_id("C").position, 3);
        assert_eq!(by_id("A1").position, 1);
        assert_eq!(by_id("A2").position, 2);
        assert_eq!(by_id("A3").position, 3);
        assert_eq!(by_id("B1").position, 1);
        assert_eq!(by_id("B2").position, 2);
        assert_eq!(by_id("G").position, 1);
    }

    /// Absent ids map to `None` in the same slot, preserving input order and
    /// `read_block`'s `Ok(None)`-for-absent contract.
    #[test]
    fn bulk_absent_ids_yield_none_in_order() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("X", "leaf", "x", None, 0).unwrap();
        let bulk = e
            .read_blocks_bulk(&["missing-1", "X", "missing-2"])
            .unwrap();
        assert!(bulk[0].is_none());
        assert_eq!(bulk[1], e.read_block("X").unwrap());
        assert!(bulk[2].is_none());
    }

    /// The lean `read_block_content` must return exactly the same string
    /// as `read_block(...).content` for an existing block — across several
    /// blocks in different tree positions (root, nested child, grandchild),
    /// including empty and multibyte-unicode content — so the edit hot path
    /// gets byte-identical content while skipping the parent `get_meta` +
    /// sibling-rank scan.
    #[test]
    fn read_block_content_matches_read_block_content_field() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("A", "parent", "hello", None, 0)
            .unwrap();
        // A nested child + grandchild so the block-under-test is NOT at the
        // root — this is where the full `read_block` would do a parent
        // `get_meta` and an O(K) sibling scan that the lean reader omits.
        e.apply_create_block_at("A1", "child", "", Some("A"), 0)
            .unwrap();
        e.apply_create_block_at("A2", "child", "café — 日本語", Some("A"), 1)
            .unwrap();
        e.apply_create_block_at("G", "grandchild", "deep", Some("A1"), 0)
            .unwrap();

        for id in ["A", "A1", "A2", "G"] {
            let full = e.read_block(id).unwrap().expect("block present").content;
            let lean = e.read_block_content(id).unwrap().expect("content present");
            assert_eq!(lean, full, "content mismatch for {id}");
        }
    }

    /// For a missing block, `read_block_content` must behave like
    /// `read_block` — both yield `Ok(None)` (the edit path turns that into the
    /// "block not found" Validation error), so absence handling is unchanged.
    #[test]
    fn read_block_content_missing_block_yields_none_like_read_block() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("X", "leaf", "x", None, 0).unwrap();

        assert!(e.read_block("nope").unwrap().is_none());
        assert!(e.read_block_content("nope").unwrap().is_none());

        // Present block still resolves through the lean reader.
        assert_eq!(e.read_block_content("X").unwrap().as_deref(), Some("x"),);
        assert_eq!(
            e.read_block_content("X").unwrap(),
            e.read_block("X").unwrap().map(|b| b.content),
        );
    }

    /// An edit still applies correctly via `apply_edit_via_diff_splice`
    /// when it reads content through the lean `read_block_content`. After
    /// the edit, `read_block(...).content` reflects the new text and the full
    /// snapshot (parent / position) is untouched.
    #[test]
    fn edit_via_diff_splice_applies_with_lean_content_read() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "parent", "p", None, 0)
            .unwrap();
        e.apply_create_block_at("B", "child", "hello world", Some("P"), 0)
            .unwrap();

        e.apply_edit_via_diff_splice("B", "hello brave world")
            .unwrap();

        let snap = e.read_block("B").unwrap().expect("block present");
        assert_eq!(snap.content, "hello brave world");
        assert_eq!(
            e.read_block_content("B").unwrap().as_deref(),
            Some("hello brave world")
        );
        // Structure is unchanged by a content edit.
        assert_eq!(snap.parent_id.as_deref(), Some("P"));
        assert_eq!(snap.position, 1);

        // Editing a missing block still errors (same as before the change).
        assert!(e.apply_edit_via_diff_splice("missing", "x").is_err());
    }
}

#[cfg(test)]
mod membership_and_rank_contract_tests {
    //! Contract pins for the read-back getters whose only coverage
    //! lived in the app crate — membership and dense rank.
    use super::{AppError, LoroEngine};

    /// Reddens if `contains_block` stops tracking the index — a constant
    /// verdict, or a soft-delete that drops the node the way a purge does.
    #[test]
    fn contains_block_tracks_index_membership_3443() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("A", "page", "a", None, 0).unwrap();
        e.apply_create_block_at("B", "leaf", "b", Some("A"), 0)
            .unwrap();

        assert!(e.contains_block("A"));
        assert!(e.contains_block("B"));
        assert!(!e.contains_block("ghost"));

        e.apply_delete_block("B", "2026-01-01T00:00:00Z").unwrap();
        assert!(e.read_deleted("B").unwrap());
        assert!(e.contains_block("B"));

        e.apply_purge_block("B").unwrap();
        assert!(!e.contains_block("B"));
        assert!(e.contains_block("A"));
    }

    /// Reddens if `read_position` stops returning the dense 1-based rank in
    /// current sibling order, or stops rejecting an unknown block.
    #[test]
    fn read_position_is_dense_rank_3443() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "p", None, 0).unwrap();
        for (i, id) in ["C0", "C1", "C2"].iter().enumerate() {
            e.apply_create_block_at(id, "leaf", "c", Some("P"), i)
                .unwrap();
        }

        assert_eq!(e.read_position("P").unwrap(), 1);
        assert_eq!(e.read_position("C0").unwrap(), 1);
        assert_eq!(e.read_position("C1").unwrap(), 2);
        assert_eq!(e.read_position("C2").unwrap(), 3);

        e.apply_move_block_to("C2", Some("P"), 0).unwrap();
        assert_eq!(e.read_position("C2").unwrap(), 1);
        assert_eq!(e.read_position("C0").unwrap(), 2);
        assert_eq!(e.read_position("C1").unwrap(), 3);

        let err = e.read_position("ghost").unwrap_err();
        assert!(matches!(err, AppError::Validation { code: None, .. }));
        assert_eq!(
            err.to_string(),
            "Validation error: loro: read position: block ghost not found"
        );
    }
}
