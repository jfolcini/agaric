//! What a tree delete had not seen is taken out of it.
//!
//! Three things delete nodes: the merge of a page's copies (`join.rs`), a
//! purge that is settled (`purged.rs`), and, from before format 11, a page
//! that moved to another space or was deleted for good. A device that slept
//! through the update brings one of the last kind weeks later. Each can meet
//! something written since, by a device it did not hear of.
//!
//! A block that a purge mark hides is still in the tree, so what was taken out
//! of another node of it goes there: that write may be what brings it back.

use std::collections::HashSet;

use loro::{
    ContainerID, ContainerTrait, Counter, Frontiers, ID, IdSpan, JsonOpContent, LoroMapValue,
};

use super::filed::{converted_from, filed_root, own_before};
use super::purged::{LastWrites, Written};
use super::*;
use crate::edit_rebase::rebase_edit;

/// A deleted node, and what the device that deleted it had seen.
struct Removal {
    node: TreeID,
    block_id: String,
    seen: VersionVector,
}

/// A block a removal took.
struct Below {
    node: TreeID,
    block_id: String,
    /// Who wrote on it what the removal had not seen.
    unseen_by: HashSet<PeerID>,
}

/// What `node` is below in `tree`, the nearest first.
pub(super) fn above(tree: &LoroTree, node: TreeID) -> impl Iterator<Item = TreeID> {
    std::iter::successors(Some(node), |node| match tree.parent(*node)? {
        TreeParentId::Node(parent) => Some(parent),
        _ => None,
    })
    .skip(1)
}

fn text_of(meta: &LoroMap) -> Option<LoroText> {
    match meta.get(FIELD_CONTENT)?.into_container().ok()? {
        Container::Text(text) => Some(text),
        _ => None,
    }
}

fn map_in(map: &LoroMap, key: &str) -> Option<LoroMap> {
    map.get(key)?.into_container().ok()?.into_map().ok()
}

/// What `doc` files for `block_id`, whose node is `node`, under `base`.
fn filed_in(doc: &LoroDoc, base: &str, node: TreeID, block_id: &str) -> Option<LoroMap> {
    map_in(
        &doc.get_map(filed_root(base, converted_from(node.peer))),
        block_id,
    )
}

/// Write in `map` what `ours` has other than `seen`. Without a `seen` all of
/// `ours` goes in next to what is there, and an entry of it as it was.
fn put(map: &LoroMap, ours: &LoroMapValue, seen: Option<&LoroMapValue>) -> loro::LoroResult<()> {
    let of_seen = |key: &String| seen.and_then(|seen| seen.get(key));
    for (key, value) in ours.iter().filter(|(key, v)| of_seen(key) != Some(v)) {
        let LoroValue::Map(fields) = value else {
            let there = map.get(key).and_then(|v| v.into_value().ok());
            if there.as_ref() != Some(value) {
                map.insert(key, value.clone())?;
            }
            continue;
        };
        let entry = match map_in(map, key) {
            Some(entry) => entry,
            None => map.ensure_mergeable_map(key)?,
        };
        let before = match seen {
            Some(_) => of_seen(key).cloned(),
            None => Some(entry.get_deep_value()),
        };
        let before = before.and_then(|before| before.into_map().ok());
        put(&entry, fields, Some(&before.unwrap_or_default()))?;
    }
    for key in seen.into_iter().flat_map(|seen| seen.keys()) {
        if !ours.contains_key(key) && map.get(key).is_some() {
            map.delete(key)?;
        }
    }
    Ok(())
}

impl LoroEngine {
    /// Take what was written on the blocks of `before`, the index as it was
    /// ahead of an import onto the history `had`, out of the deletes that had
    /// not seen it:
    ///
    /// - A block that is nowhere else is back, with all below it. A page
    ///   deleted for good was in the Trash, so there it is again.
    /// - Of a page that has another node, a block the delete had not seen goes
    ///   to that node, and what this device wrote on the old one is written
    ///   there.
    ///
    /// `cleared` are the blocks of which the import emptied what is filed for
    /// them. A removal did that, which may have been of another node of the
    /// block; one that is still there gets it back.
    ///
    /// Returns what came back with something of this device, `None` when
    /// nothing was to do. The index is stale after it.
    pub(super) fn take_out_of_removals(
        &mut self,
        before: &HashMap<String, TreeID>,
        had: &VersionVector,
        cleared: &HashSet<String>,
    ) -> Result<Option<Vec<TreeID>>, AppError> {
        let removed: Vec<TreeID> = before
            .iter()
            .filter(|(id, node)| self.index.get(*id) != Some(node))
            .map(|(_, node)| *node)
            .collect();
        let mut removals = self.removals(&removed);
        let still_there = |engine: &Self, id: &String| {
            let node = engine.node_in_tree(id)?;
            (before.get(id) == Some(&node)).then_some(node)
        };
        let refill = cleared.iter().any(|id| still_there(self, id).is_some());
        if removals.is_empty() && !refill {
            return Ok(None);
        }
        let failed = |e| AppError::validation(format!("loro: keep a removed block: {e}"));
        let ours = self.doc_as_of(&self.doc.vv_to_frontiers(had))?;
        let last = self.writes_beyond(&removals, &ours)?;
        let own = own_before(self.doc.peer_id(), self.converted_spaces.values());
        let was_in = ours.get_tree(BLOCKS_TREE_ROOT);
        // What a block was below is back before the block.
        removals.sort_by_key(|removal| (above(&was_in, removal.node).count(), removal.node));
        let (mut changed, mut kept) = (false, Vec::new());
        for removal in &removals {
            let below = self.unseen_below(removal, &last);
            let mut unseen_by = below.iter().flat_map(|block| &block.unseen_by).peekable();
            if unseen_by.peek().is_some() {
                // Else it moved, or a device that saw this first took it back.
                let gone = self.node_in_tree(&removal.block_id).is_none();
                if gone {
                    self.take_node_back(removal, &was_in)?;
                    changed = true;
                    if unseen_by.any(|peer| own.contains(peer)) {
                        kept.push(removal.node);
                    }
                }
                changed |= self.take_over(&below, gone)?;
            }
            changed |= self.carry_own(removal, &below, &ours, &last, &own)?;
        }
        for id in cleared {
            if let Some(node) = still_there(self, id) {
                self.carry_filed(node, id, &ours, None).map_err(failed)?;
                changed = true;
            }
        }
        self.doc.commit();
        Ok(changed.then_some(kept))
    }

    /// The blocks of `removal`, each below the one that held it, with who wrote
    /// on it what neither the removal nor a purge of it, or of a block above
    /// it, had seen.
    fn unseen_below(&self, removal: &Removal, last: &LastWrites) -> Vec<Below> {
        let tree = self.tree();
        let purged = self.seen_by_purges();
        let mut seen: HashMap<TreeID, VersionVector> = HashMap::new();
        let mut below = Vec::new();
        for (node, block_id) in self.subtree(removal.node) {
            let above = match tree.parent(node) {
                Some(TreeParentId::Node(parent)) => seen.get(&parent),
                _ => None,
            };
            let mut seen_here = above.unwrap_or(&removal.seen).clone();
            if let Some(purge) = purged.get(&block_id) {
                seen_here.merge(purge);
            }
            below.push(Below {
                unseen_by: self.unseen_on(node, &block_id, &seen_here, last),
                node,
                block_id,
            });
            seen.insert(node, seen_here);
        }
        below
    }

    /// Put what a removal took under the nodes its parents have now: all of it
    /// when its top is back (`all`), else what the removal had not seen.
    fn take_over(&mut self, below: &[Below], all: bool) -> Result<bool, AppError> {
        let tree = self.tree();
        let failed = |e| AppError::validation(format!("loro: keep a removed block: {e}"));
        let mut changed = false;
        for block in below {
            if self.node_in_tree(&block.block_id).is_some() {
                continue;
            }
            let Some(TreeParentId::Node(parent)) = tree.parent(block.node) else {
                continue;
            };
            let parent_id = read_string(&tree.get_meta(parent).map_err(failed)?, FIELD_BLOCK_ID)?;
            let Some(parent_now) = self.node_in_tree(&parent_id) else {
                continue;
            };
            if !all && block.unseen_by.is_empty() {
                continue;
            }
            if parent_now != parent {
                tree.mov(block.node, parent_now).map_err(failed)?;
                changed = true;
            }
            self.index.insert(block.block_id.clone(), block.node);
        }
        Ok(changed)
    }

    /// Write what this device wrote on the old nodes of `below` onto the ones
    /// their blocks have now.
    fn carry_own(
        &mut self,
        removal: &Removal,
        below: &[Below],
        ours: &LoroDoc,
        last: &LastWrites,
        own: &HashSet<PeerID>,
    ) -> Result<bool, AppError> {
        let failed = |e| AppError::validation(format!("loro: keep a removed block: {e}"));
        let mut changed = false;
        let wrote = |written| {
            let by: Option<&HashMap<PeerID, _>> = last.get(&written);
            by.is_some_and(|by| by.keys().any(|peer| own.contains(peer)))
        };
        let wrote_filed =
            |id: &String| wrote(Written::Block(id.clone())) || wrote(Written::Off(id.clone()));
        let elsewhere = |engine: &Self, block: &&Below| {
            let now = engine.node_in_tree(&block.block_id);
            now.is_some_and(|now| now != block.node)
        };
        let copied: Vec<&Below> = below
            .iter()
            .filter(|b| wrote(Written::Node(b.node)) || wrote_filed(&b.block_id))
            .filter(|b| elsewhere(self, b))
            .collect();
        if copied.is_empty() {
            return Ok(false);
        }
        let seen = self.doc_as_of(&self.doc.vv_to_frontiers(&removal.seen))?;
        // The removal emptied what was filed for the block, so what this device
        // took out shows against what it had in common with the other.
        let common = ours.oplog_vv().intersection(&removal.seen);
        let common = self.doc_as_of(&self.doc.vv_to_frontiers(&common))?;
        for Below {
            node: old,
            block_id: id,
            ..
        } in copied
        {
            changed |= self.carry_text(*old, id, &removal.seen, &seen, own)?;
            if wrote_filed(id) {
                self.carry_filed(*old, id, ours, Some(&common))
                    .map_err(failed)?;
                changed = true;
            }
        }
        Ok(changed)
    }

    /// The last writes on what `removals` took that one of them lacks. Loro
    /// does not tell which block a map or a text of a deleted node belongs to;
    /// `ours`, from before the removals, does.
    fn writes_beyond(&self, removals: &[Removal], ours: &LoroDoc) -> Result<LastWrites, AppError> {
        let mut owners = HashMap::new();
        for (node, block_id) in removals.iter().flat_map(|r| self.subtree(r.node)) {
            let meta = self
                .tree()
                .get_meta(node)
                .map_err(|e| AppError::validation(format!("loro: read a removed block: {e}")))?;
            if let Some(text) = text_of(&meta) {
                owners.insert(text.id(), Some(Written::Node(node)));
            }
            owners.insert(meta.id(), Some(Written::Node(node)));
            for base in PER_BLOCK_ROOTS {
                let mut maps: Vec<LoroMap> =
                    filed_in(ours, base, node, &block_id).into_iter().collect();
                while let Some(map) = maps.pop() {
                    owners.insert(map.id(), Some(Written::Block(block_id.clone())));
                    maps.extend(map.keys().filter_map(|key| map_in(&map, &key)));
                }
            }
        }
        let seen: Vec<_> = removals.iter().map(|removal| &removal.seen).collect();
        Ok(self.last_writes(&seen, owners))
    }

    /// File for `block_id`, which had the node `old`, what `ours` files for it
    /// and `seen` does not.
    fn carry_filed(
        &mut self,
        old: TreeID,
        block_id: &str,
        ours: &LoroDoc,
        seen: Option<&LoroDoc>,
    ) -> loro::LoroResult<()> {
        for base in PER_BLOCK_ROOTS {
            let slots = |doc| match filed_in(doc, base, old, block_id)?.get_deep_value() {
                LoroValue::Map(slots) => Some(slots),
                _ => None,
            };
            let ours = slots(ours).unwrap_or_default();
            let seen = seen.map(|seen| slots(seen).unwrap_or_default());
            if ours == *seen.as_ref().unwrap_or(&LoroMapValue::default()) {
                continue;
            }
            let root = self.root_of(base, block_id);
            let filed = match map_in(&root, block_id) {
                Some(filed) => filed,
                None => root.ensure_mergeable_map(block_id)?,
            };
            put(&filed, &ours, seen.as_ref())?;
        }
        Ok(())
    }

    /// Put the node of `removal` back where it was in `was_in`. A tree of Loro
    /// takes an operation on a deleted node from a peer but offers no call that
    /// makes one, so it is imported: a move, later than the delete. It is the
    /// same node with all it held, so devices that each do this agree.
    fn take_node_back(&mut self, removal: &Removal, was_in: &LoroTree) -> Result<(), AppError> {
        let (node, block_id) = (removal.node, &removal.block_id);
        let failed = |e: String| AppError::validation(format!("loro: take {block_id} back: {e}"));
        self.doc.commit();
        let tree = self.tree();
        let parent = match was_in.parent(node) {
            Some(TreeParentId::Node(parent)) => tree
                .get_meta(parent)
                .ok()
                .and_then(|meta| read_string(&meta, FIELD_BLOCK_ID).ok())
                .and_then(|parent| self.node_in_tree(&parent)),
            _ => None,
        };
        let deps: Vec<ID> = self.doc.oplog_frontiers().iter().collect();
        let after = |id: &ID| {
            let change = self.doc.get_change(*id)?;
            Some(change.lamport + u32::try_from(id.counter - change.id.counter).ok()? + 1)
        };
        let peer = self.doc.peer_id();
        let counter = self.doc.oplog_vv().get(&peer).copied().unwrap_or(0);
        let update = serde_json::json!({
            "schema_version": 1,
            "start_version": {},
            "changes": [{
                "id": ID::new(peer, counter).to_string(),
                "timestamp": 0,
                "deps": deps.iter().map(ToString::to_string).collect::<Vec<_>>(),
                "lamport": deps.iter().filter_map(after).max().unwrap_or(0),
                "msg": null,
                "ops": [{
                    "container": tree.id().to_string(),
                    "counter": counter,
                    "content": {
                        "type": "move",
                        "target": node.to_string(),
                        "parent": parent.map(|parent| parent.to_string()),
                        "fractional_index": was_in.fractional_index(node).unwrap_or_else(|| "80".to_owned()),
                    },
                }],
            }],
        });
        let status = self
            .doc
            .import_json_updates(update.to_string())
            .map_err(|e| failed(e.to_string()))?;
        if status.pending.is_some() || tree.is_node_deleted(&node).unwrap_or(true) {
            return Err(failed("it stays deleted".to_owned()));
        }
        self.index.insert(block_id.clone(), node);
        Ok(())
    }

    /// The deletes the nodes of `removed` fell to. The merge of a page's
    /// copies sees what is on the one it deletes and leaves it there, so to it
    /// all that was written since the conversion is unseen.
    fn removals(&self, removed: &[TreeID]) -> Vec<Removal> {
        let tree = self.tree();
        let mut converted = self.doc.oplog_vv();
        converted.retain(|peer, _| converted_from(*peer).is_some());
        let tops: HashSet<TreeID> = removed
            .iter()
            .filter(|node| tree.is_node_deleted(node).unwrap_or(false))
            .map(|node| above(&tree, *node).last().unwrap_or(*node))
            .collect();
        tops.into_iter()
            .filter_map(|node| {
                let block_id = read_string(&tree.get_meta(node).ok()?, FIELD_BLOCK_ID).ok()?;
                let by = tree.get_last_move_id(&node)?;
                let seen = self.doc.frontiers_to_vv(&Frontiers::from_id(by))?;
                let merged = converted_from(by.peer).is_none()
                    && self
                        .node_in_tree(&block_id)
                        .is_some_and(|now| seen.includes_id(ID::new(now.peer, now.counter)));
                Some(Removal {
                    node,
                    block_id,
                    seen: if merged { converted.clone() } else { seen },
                })
            })
            .collect()
    }

    /// Write the text typed on `old` since `seen` onto the node `block_id` has
    /// now. A device does it for what it typed, unless another one had that and
    /// typed on.
    fn carry_text(
        &mut self,
        old: TreeID,
        block_id: &str,
        seen: &VersionVector,
        then: &LoroDoc,
        own: &HashSet<PeerID>,
    ) -> Result<bool, AppError> {
        let meta = self.tree().get_meta(old).ok();
        let Some(text) = meta.as_ref().and_then(text_of).map(|text| text.id()) else {
            return Ok(false);
        };
        let Some(at) = self.typed_last(&text, seen, own) else {
            return Ok(false);
        };
        let text_in = |doc: &LoroDoc| {
            let text = doc.try_get_text(text.clone());
            text.map(|text| text.to_string()).unwrap_or_default()
        };
        let base = text_in(then);
        // With what the removal had seen: what is missing was taken out by them.
        let mut typed = self
            .doc
            .frontiers_to_vv(&Frontiers::from_id(at))
            .unwrap_or_default();
        typed.merge(seen);
        let typed = text_in(&self.doc_as_of(&self.doc.vv_to_frontiers(&typed))?);
        let now = self.read_block_content(block_id)?.unwrap_or_default();
        // Another device may have brought the first part of it.
        let both = if typed.contains(&now) {
            typed
        } else {
            // Where both changed the same words, both are kept.
            rebase_edit(&base, &typed, &now).unwrap_or_else(|| format!("{now} {typed}"))
        };
        self.apply_edit_via_diff_splice(block_id, &both)?;
        Ok(true)
    }

    /// The last change that one of `own` made to `text` beyond `seen`, unless
    /// another device had it and typed on.
    fn typed_last(
        &self,
        text: &ContainerID,
        seen: &VersionVector,
        own: &HashSet<PeerID>,
    ) -> Option<ID> {
        let typed = |op: &loro::JsonOp| {
            &op.container == text && matches!(op.content, JsonOpContent::Text(_))
        };
        let vv = self.doc.oplog_vv();
        let last: Vec<ID> = vv
            .iter()
            .filter_map(|(peer, end)| {
                let start = seen.get(peer).copied().unwrap_or(0);
                let span = (start < *end).then(|| IdSpan::new(*peer, start, *end))?;
                let changes = self.doc.export_json_in_id_span(span);
                let mut ops = changes.iter().rev().flat_map(|c| c.ops.iter().rev());
                let op = ops.find(|op| typed(op))?;
                let len = Counter::try_from(op.content.op_len()).unwrap_or(1);
                Some(ID::new(*peer, op.counter + len - 1))
            })
            .collect();
        let knew = |by: &ID, id: &ID| {
            by != id
                && self
                    .doc
                    .frontiers_to_vv(&Frontiers::from_id(*by))
                    .is_some_and(|vv| vv.includes_id(*id))
        };
        last.iter()
            .find(|id| own.contains(&id.peer) && !last.iter().any(|by| knew(by, id)))
            .copied()
    }
}
