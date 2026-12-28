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

use super::filed::{converted_from, converted_peer, filed_root, own_before};
use super::purged::{LastWrites, Written};
use super::*;
use crate::edit_rebase::{keep_both, rebase_edit};

/// A deleted node, and what the device that deleted it had seen.
struct Removal {
    node: TreeID,
    block_id: String,
    seen: VersionVector,
    /// It was the merge into another copy. When that one is gone too, no device
    /// wanted this.
    merge: bool,
}

/// The moves between two documents before the conversion.
#[derive(Default)]
struct Moves {
    /// What the device had seen of the documents the page was in, as far as
    /// this one holds it, by the time of the move.
    saw: HashMap<i64, VersionVector>,
    /// The nodes of each block, with when a move took one out.
    nodes: HashMap<String, Vec<(Option<i64>, TreeID)>>,
}

impl Moves {
    /// The node of `block_id` that the move at `at` copied, and what the move
    /// had seen.
    fn source(&self, block_id: &str, at: i64) -> Option<(&VersionVector, TreeID)> {
        let saw = self.saw.get(&at)?;
        let nodes = self.nodes.get(block_id)?.iter();
        let known = nodes.filter(|(_, node)| saw.includes_id(ID::new(node.peer, node.counter)));
        // The document it left may not be here yet.
        let (_, node) = known.max_by_key(|(left_at, node)| (left_at.is_none(), *left_at, *node))?;
        Some((saw, *node))
    }
}

/// The nodes [`LoroEngine::merge_twins`] merged into others of their blocks.
#[derive(Default)]
pub struct MergedCopies {
    /// The history before it did.
    had: VersionVector,
    nodes: Vec<(TreeID, String)>,
}

impl MergedCopies {
    pub(super) fn new(had: VersionVector, nodes: Vec<(TreeID, String)>) -> Self {
        Self { had, nodes }
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }
}

/// What a device had seen of the document.
struct Seen {
    vv: VersionVector,
    then: LoroEngine,
    /// [`Self::then`] short of what this device had not got yet.
    common: LoroEngine,
}

impl Seen {
    /// What `block_id`, whose node `old` is on its way out, was before this
    /// device wrote on it. A copy that a move made since is not in [`Self::then`],
    /// but the node it was made from is. One deleted there still has its text.
    /// `None` for one it made itself.
    fn base(&self, block_id: &str, old: TreeID) -> Option<(&LoroEngine, TreeID)> {
        if self.then.tree().is_node_deleted(&old).is_ok() {
            return Some((&self.then, old));
        }
        Some((&self.common, self.common.node_for(block_id)?))
    }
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

pub(super) fn id_of(tree: &LoroTree, node: TreeID) -> Option<String> {
    read_string(&tree.get_meta(node).ok()?, FIELD_BLOCK_ID).ok()
}

/// The siblings of `node` before it, the nearest first.
pub(super) fn siblings_before(tree: &LoroTree, node: TreeID) -> Vec<TreeID> {
    let parent = tree.parent(node).unwrap_or(TreeParentId::Root);
    let mut before = tree.children(parent).unwrap_or_default();
    before.truncate(before.iter().position(|n| *n == node).unwrap_or(0));
    before.reverse();
    before
}

/// The slot for `node` under `parent` after the first of `before` that is
/// there, else the first.
pub(super) fn slot_after(
    tree: &LoroTree,
    parent: TreeParentId,
    node: TreeID,
    mut before: impl Iterator<Item = TreeID>,
) -> usize {
    let mut others = tree.children(parent).unwrap_or_default();
    others.retain(|other| *other != node);
    before
        .find_map(|before| others.iter().position(|other| *other == before))
        .map_or(0, |at| at + 1)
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
        let (began, mut kept) = (self.doc.oplog_vv(), Vec::new());
        // The blocks of a page have one answer, and each reads all the document.
        let mut views: Vec<Seen> = Vec::new();
        for removal in &removals {
            let below = self.unseen_below(removal, &last);
            let mut unseen_by = below.iter().flat_map(|block| &block.unseen_by).peekable();
            if removal.merge || unseen_by.peek().is_some() {
                // Else it moved, or a device that saw this first took it back.
                let gone = self.node_in_tree(&removal.block_id).is_none();
                if gone {
                    let parent = match was_in.parent(removal.node) {
                        Some(TreeParentId::Node(parent)) => {
                            id_of(&was_in, parent).and_then(|parent| self.node_in_tree(&parent))
                        }
                        _ => None,
                    };
                    let index = was_in.fractional_index(removal.node);
                    self.take_node_back(removal.node, &removal.block_id, parent, index)?;
                    if unseen_by.any(|peer| own.contains(peer)) {
                        kept.push(removal.node);
                    }
                }
                self.take_over(&below, gone)?;
            }
            self.carry_own(removal, &below, &ours, &last, &own, &mut views)?;
        }
        for id in cleared {
            if let Some(node) = still_there(self, id) {
                self.carry_filed(node, id, &ours, None, &own)
                    .map_err(failed)?;
            }
        }
        self.doc.commit();
        Ok((self.doc.oplog_vv() != began).then_some(kept))
    }

    /// Bring over what this device wrote on the `copies` that
    /// [`Self::merge_twins`] merged into others.
    pub fn carry_from_copies(&mut self, mut copies: MergedCopies) -> Result<(), AppError> {
        // A block can have more than one, and this answers for one of each.
        while !copies.is_empty() {
            let mut before = HashMap::new();
            copies.nodes.retain(|(node, block_id)| {
                let taken = before.contains_key(block_id);
                before.entry(block_id.clone()).or_insert(*node);
                taken
            });
            self.take_out_of_removals(&before, &copies.had, &HashSet::new())?;
            if copies.is_empty() {
                copies = self.merge_twins()?;
            }
        }
        Ok(())
    }

    /// The blocks of `removal`, each below the one that held it, with who wrote
    /// on it what the removal had not seen. A purge of it, or of a block above
    /// it, asks for something of its own: that one had not seen.
    fn unseen_below(&self, removal: &Removal, last: &LastWrites) -> Vec<Below> {
        let tree = self.tree();
        let purged = self.seen_by_purges();
        let mut purges: HashMap<TreeID, VersionVector> = HashMap::new();
        let mut below = Vec::new();
        for (node, block_id) in self.subtree(removal.node) {
            let above = match tree.parent(node) {
                Some(TreeParentId::Node(parent)) => purges.get(&parent),
                _ => None,
            };
            let mut purge = above.cloned();
            if let Some(seen) = purged.get(&block_id) {
                purge.get_or_insert_default().merge(seen);
            }
            let mut unseen_by = self.unseen_on(node, &block_id, &removal.seen, last);
            if let Some(seen) = purge {
                if !unseen_by.is_empty() {
                    unseen_by = self.unseen_on(node, &block_id, &seen, last);
                }
                purges.insert(node, seen);
            }
            below.push(Below {
                node,
                block_id,
                unseen_by,
            });
        }
        below
    }

    /// Put what a removal took under the nodes its parents have now: all of it
    /// when its top is back (`all`), else what the removal had not seen.
    fn take_over(&mut self, below: &[Below], all: bool) -> Result<(), AppError> {
        let tree = self.tree();
        let failed = |e| AppError::validation(format!("loro: keep a removed block: {e}"));
        // Read before one of them leaves the others.
        let before: Vec<Vec<TreeID>> = below
            .iter()
            .map(|block| siblings_before(&tree, block.node))
            .collect();
        for (block, before) in below.iter().zip(before) {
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
                let before = before.into_iter();
                let before = before.filter_map(|node| self.node_in_tree(&id_of(&tree, node)?));
                let target = TreeParentId::Node(parent_now);
                let slot = slot_after(&tree, target, block.node, before);
                tree.mov_to(block.node, target, slot).map_err(failed)?;
            }
            self.index.insert(block.block_id.clone(), block.node);
        }
        Ok(())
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
        views: &mut Vec<Seen>,
    ) -> Result<(), AppError> {
        let failed = |e| AppError::validation(format!("loro: keep a removed block: {e}"));
        let seen = &removal.seen;
        let was_in = ours.get_tree(BLOCKS_TREE_ROOT);
        let wrote = |written| {
            let by: Option<&HashMap<PeerID, _>> = last.get(&written);
            by.is_some_and(|by| by.keys().any(|peer| own.contains(peer)))
        };
        let wrote_filed =
            |id: &String| wrote(Written::Block(id.clone())) || wrote(Written::Off(id.clone()));
        let marked = |engine: &Self, node: TreeID| {
            let meta = engine.tree().get_meta(node).ok();
            let by = meta.and_then(|meta| meta.get_last_editor(FIELD_DELETED_AT));
            by.is_some_and(|peer| own.contains(&peer))
        };
        // The last to place it, unless that was seen.
        let placed = |node: TreeID| {
            let by = was_in.get_last_move_id(&node)?;
            (own.contains(&by.peer) && !seen.includes_id(by)).then_some(by)
        };
        let elsewhere = |engine: &Self, block: &&Below| {
            let now = engine.node_in_tree(&block.block_id);
            now.is_some_and(|now| now != block.node)
        };
        let copied: Vec<&Below> = below
            .iter()
            .filter(|b| elsewhere(self, b))
            .filter(|b| {
                wrote(Written::Node(b.node))
                    || wrote_filed(&b.block_id)
                    || marked(self, b.node)
                    || placed(b.node).is_some()
            })
            .collect();
        if copied.is_empty() {
            return Ok(());
        }
        let view = self.view_of(seen, ours, views)?;
        for Below {
            node: old,
            block_id: id,
            ..
        } in copied
        {
            self.carry_text(*old, id, view, own)?;
            if wrote_filed(id) {
                self.carry_filed(*old, id, ours, Some(view), own)
                    .map_err(failed)?;
            }
            if marked(self, *old) {
                self.carry_mark(*old, id, view)?;
            }
            if let Some(by) = placed(*old) {
                let by_hand = |node| placed(node).is_some();
                self.carry_place(*old, id, by, &was_in, view, by_hand)?;
            }
        }
        Ok(())
    }

    /// What a removal had `seen`, read once for all the blocks of a page.
    fn view_of<'a>(
        &self,
        seen: &VersionVector,
        ours: &LoroDoc,
        views: &'a mut Vec<Seen>,
    ) -> Result<&'a Seen, AppError> {
        let at = if let Some(at) = views.iter().position(|view| view.vv == *seen) {
            at
        } else {
            // The removal emptied what was filed for the block, so what this
            // device took out shows against what it had in common with the other.
            let common = ours.oplog_vv().intersection(seen);
            views.push(Seen {
                vv: seen.clone(),
                then: self.as_of(seen)?,
                common: self.as_of(&common)?,
            });
            views.len() - 1
        };
        Ok(&views[at])
    }

    /// Put `block_id` in the Trash or take it out of it as this device did on
    /// `old`, unless the node it has now went another way.
    fn carry_mark(&mut self, old: TreeID, block_id: &str, seen: &Seen) -> Result<(), AppError> {
        let ours = self.delete_mark(old)?;
        let seen = match seen.base(block_id, old) {
            Some((then, node)) => then.delete_mark(node)?,
            None => None,
        };
        let Some(now) = self.node_in_tree(block_id).filter(|_| ours != seen) else {
            return Ok(());
        };
        if self.delete_mark(now)? != seen {
            return Ok(());
        }
        let failed = |e| AppError::validation(format!("loro: carry the delete of {block_id}: {e}"));
        let meta = self.tree().get_meta(now).map_err(failed)?;
        let mark = ours.map_or(LoroValue::Null, LoroValue::from);
        meta.insert(FIELD_DELETED_AT, mark).map_err(failed)?;
        Ok(())
    }

    /// Put `block_id` where this device put `old` with the operation `by`:
    /// under the same block, after the first of the siblings before it that is
    /// there. A copy that a move made was put there by hand (`placed`) only when
    /// the node it was made from was, or when that is under another block.
    fn carry_place(
        &mut self,
        old: TreeID,
        block_id: &str,
        by: ID,
        was_in: &LoroTree,
        seen: &Seen,
        placed: impl Fn(TreeID) -> bool,
    ) -> Result<(), AppError> {
        let failed = |e| AppError::validation(format!("loro: carry the place of {block_id}: {e}"));
        let id_of = |node| id_of(was_in, node);
        let parent = match was_in.parent(old) {
            Some(TreeParentId::Node(parent)) => id_of(parent),
            _ => None,
        };
        if let Some((then, copy_of)) = seen.base(block_id, old)
            && parent == then.parent_block_id_of(copy_of)?
        {
            let made = by == ID::new(old.peer, old.counter);
            if parent.is_none() || made && !placed(copy_of) {
                return Ok(());
            }
        }
        let target = match &parent {
            None => TreeParentId::Root,
            Some(parent) => match self.node_in_tree(parent) {
                Some(node) => TreeParentId::Node(node),
                None => return Ok(()),
            },
        };
        let Some(now) = self.node_in_tree(block_id) else {
            return Ok(());
        };
        let before = siblings_before(was_in, old).into_iter();
        let before = before.filter_map(|node| self.node_in_tree(&id_of(node)?));
        let tree = self.tree();
        let slot = slot_after(&tree, target, now, before);
        match tree.mov_to(now, target, slot) {
            Ok(()) => Ok(()),
            // Another device put that block below this one.
            Err(e) if is_cyclic_move(&e) => Ok(()),
            Err(e) => Err(failed(e)),
        }
    }

    /// The last writes on what `removals` took that one of them, or a purge,
    /// lacks. Loro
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
        let purged = self.seen_by_purges();
        let seen = removals.iter().map(|removal| &removal.seen);
        let seen: Vec<_> = seen.chain(purged.values()).collect();
        Ok(self.last_writes(&seen, owners))
    }

    /// File for `block_id`, which had the node `old`, what `ours` files for it
    /// and `seen` does not.
    fn carry_filed(
        &mut self,
        old: TreeID,
        block_id: &str,
        ours: &LoroDoc,
        seen: Option<&Seen>,
        own: &HashSet<PeerID>,
    ) -> loro::LoroResult<()> {
        for base in PER_BLOCK_ROOTS {
            let slots = |doc, node| match filed_in(doc, base, node, block_id)?.get_deep_value() {
                LoroValue::Map(slots) => Some(slots),
                _ => None,
            };
            let all = ours.get_map(filed_root(base, converted_from(old.peer)));
            let held = map_in(&all, block_id);
            let mut ours = slots(ours, old).unwrap_or_default();
            let seen = seen.map(|seen| {
                let node = seen.common.node_for(block_id).unwrap_or(old);
                slots(&seen.common.doc, node).unwrap_or_default()
            });
            // The delete of a block empties all it has, and takes nothing out
            // of it. What its copy never had, the device that made it did.
            let emptied = held.is_none() && all.get_last_editor(block_id).is_some();
            let took_out = |key: &String| {
                let by = held.as_ref().and_then(|held| held.get_last_editor(key));
                !emptied && own.contains(&by.unwrap_or(old.peer))
            };
            for (key, value) in seen.iter().flat_map(|seen| seen.iter()) {
                if !ours.contains_key(key) && !took_out(key) {
                    ours.make_mut().insert(key.clone(), value.clone());
                }
            }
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

    /// Put the deleted `node` of `block_id` back under `parent`, at the place
    /// the fractional index `index` names. A tree of Loro takes an operation on
    /// a deleted node from a peer but offers no call that makes one, so it is
    /// imported: a move, later than the delete. It is the same node with all it
    /// held, so devices that each do this agree.
    pub(super) fn take_node_back(
        &mut self,
        node: TreeID,
        block_id: &str,
        parent: Option<TreeID>,
        index: Option<String>,
    ) -> Result<(), AppError> {
        let failed = |e: String| AppError::validation(format!("loro: take {block_id} back: {e}"));
        self.doc.commit();
        let tree = self.tree();
        let peer = self.doc.peer_id();
        let counter = self.doc.oplog_vv().get(&peer).copied().unwrap_or(0);
        let update = serde_json::json!({
            "schema_version": 1,
            "start_version": {},
            "changes": [{
                "id": ID::new(peer, counter).to_string(),
                "timestamp": 0,
                "deps": self.doc.oplog_frontiers().iter().map(|id| id.to_string()).collect::<Vec<_>>(),
                // Loro works it out from the deps.
                "lamport": 0,
                "msg": null,
                "ops": [{
                    "container": tree.id().to_string(),
                    "counter": counter,
                    "content": {
                        "type": "move",
                        "target": node.to_string(),
                        "parent": parent.map(|parent| parent.to_string()),
                        "fractional_index": index.unwrap_or_else(|| "80".to_owned()),
                    },
                }],
            }],
        });
        self.doc
            .import_json_updates(update.to_string())
            .map_err(|e| failed(e.to_string()))?;
        if tree.is_node_deleted(&node).unwrap_or(true) {
            return Err(failed("it stays deleted".to_owned()));
        }
        self.index.insert(block_id.to_owned(), node);
        Ok(())
    }

    fn moves_before_the_conversion(&self) -> Moves {
        let tree = self.tree();
        let have = self.doc.oplog_vv();
        let mut moves = Moves::default();
        for node in tree.nodes() {
            let Ok(meta) = tree.get_meta(node) else {
                continue;
            };
            if let Ok(id) = read_string(&meta, FIELD_BLOCK_ID) {
                let top = above(&tree, node).last().unwrap_or(node);
                let left_at = tree.get_meta(top).ok();
                let left_at = left_at.and_then(|meta| read_i64(&meta, FIELD_LEFT_AT).ok());
                moves.nodes.entry(id).or_default().push((left_at, node));
            }
            let saw = meta.get(FIELD_MOVE_SAW).and_then(|v| v.into_value().ok());
            let (Some(LoroValue::Map(docs)), Some(at)) = (saw, self.moved_at(node)) else {
                continue;
            };
            let saw = moves.saw.entry(at).or_default();
            for (space, vv) in docs.iter() {
                let LoroValue::Binary(vv) = vv else { continue };
                let mut here = VersionVector::new();
                for (peer, end) in VersionVector::decode(vv).unwrap_or_default().iter() {
                    here.insert(converted_peer(*peer, space), *end);
                }
                saw.merge(&here.intersection(&have));
            }
        }
        moves
    }

    /// `node` and those that moves before the conversion made it from, the last
    /// first, each with what the move that copied it had seen.
    fn lineage(
        &self,
        node: TreeID,
        block_id: &str,
        moves: &Moves,
    ) -> Vec<(TreeID, Option<VersionVector>)> {
        let mut nodes = vec![(node, None)];
        while let Some((saw, from)) = self
            .moved_at(nodes[nodes.len() - 1].0)
            .and_then(|at| moves.source(block_id, at))
            .filter(|(_, from)| nodes.iter().all(|(node, _)| node != from))
        {
            nodes.push((from, Some(saw.clone())));
        }
        nodes
    }

    /// What `now` holds of what was written on `node`, which is merged into it:
    /// what the moves that made them of one node had seen. When none is, one
    /// that no move made has what was written in its document, and the device
    /// that moved the page had not heard of `node`: a block written there since,
    /// or a page made anew for one deleted for good.
    fn merged_into(
        &self,
        now: TreeID,
        node: TreeID,
        block_id: &str,
        moves: &Moves,
    ) -> VersionVector {
        let of_now = self.lineage(now, block_id, moves);
        let of_node = self.lineage(node, block_id, moves);
        let both = of_node.iter().find_map(|(from, copied)| {
            let (_, saw) = of_now.iter().find(|(other, _)| other == from)?;
            Some((copied.as_ref(), saw.as_ref()))
        });
        match both {
            Some((Some(copied), Some(saw))) => saw.intersection(copied),
            Some((Some(saw), None) | (None, Some(saw))) => saw.clone(),
            _ => VersionVector::new(),
        }
    }

    /// The deletes the nodes of `removed` fell to. The merge of a page's
    /// copies leaves what is on the one it deletes there, so what it has seen
    /// is what the other one holds.
    fn removals(&self, removed: &[TreeID]) -> Vec<Removal> {
        let tree = self.tree();
        let own = own_before(self.doc.peer_id(), self.converted_spaces.values());
        let came_at = |node| {
            let now = self.node_in_tree(&id_of(&tree, node)?)?;
            let at = self.moved_at(now);
            // 1.0 leaves no time: then it tells whether this device made it.
            Some((at, at.is_none() && own.contains(&now.peer)))
        };
        // Two devices moved the page, and one had a block in it that the other
        // had not: that block came with the move the page did not come with, or
        // with none.
        let came_apart = |node, top| {
            let at = came_at(node).filter(|at| came_at(top).is_some_and(|top| top != *at))?;
            let path = std::iter::once(node).chain(above(&tree, node));
            path.filter(|node| came_at(*node) == Some(at)).last()
        };
        let tops: HashSet<TreeID> = removed
            .iter()
            .filter(|node| tree.is_node_deleted(node).unwrap_or(false))
            .flat_map(|node| {
                let top = above(&tree, *node).last().unwrap_or(*node);
                std::iter::once(top).chain(came_apart(*node, top))
            })
            .collect();
        let moves = if tops.is_empty() {
            Moves::default()
        } else {
            self.moves_before_the_conversion()
        };
        tops.into_iter()
            .filter_map(|node| {
                let block_id = read_string(&tree.get_meta(node).ok()?, FIELD_BLOCK_ID).ok()?;
                let by = tree.get_last_move_id(&node)?;
                let seen = self.doc.frontiers_to_vv(&Frontiers::from_id(by))?;
                let now = self.node_in_tree(&block_id);
                let merged = now.filter(|now| {
                    let held = seen.includes_id(ID::new(now.peer, now.counter));
                    match converted_from(by.peer) {
                        // 1.0 leaves no time on a copy. It deleted one with the
                        // other in its document: a merge too.
                        Some(_) => held || self.moved_at(*now).is_some(),
                        None => held,
                    }
                });
                let seen = match merged {
                    Some(now) => {
                        let merged = self.merged_into(now, node, &block_id, &moves);
                        // A delete from before the conversion knows its own
                        // document only.
                        match converted_from(by.peer) {
                            Some(_) => merged,
                            None => seen.intersection(&merged),
                        }
                    }
                    None => seen,
                };
                // What a purge deletes was in the Trash.
                let merge = converted_from(by.peer).is_none()
                    && self.delete_mark(node).is_ok_and(|mark| mark.is_none());
                Some(Removal {
                    node,
                    block_id,
                    seen,
                    merge,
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
        seen: &Seen,
        own: &HashSet<PeerID>,
    ) -> Result<(), AppError> {
        let on = |node| text_of(&self.tree().get_meta(node).ok()?).map(|text| text.id());
        let Some(text) = on(old) else {
            return Ok(());
        };
        let text_in = |doc: &LoroDoc, text: &ContainerID| {
            let text = doc.try_get_text(text.clone());
            text.map(|text| text.to_string()).unwrap_or_default()
        };
        let base = seen.base(block_id, old);
        let base = base.and_then(|(then, node)| Some(text_in(&then.doc, &on(node)?)));
        let base = base.unwrap_or_default();
        if text_in(&self.doc, &text) == base {
            return Ok(());
        }
        // Nothing is typed on a copy that was made without a text.
        let made = ID::new(old.peer, old.counter);
        let erased = text_in(&self.doc, &text).is_empty() && !seen.vv.includes_id(made);
        let typed = self.typed_last(&text, &seen.vv, own);
        let Some(at) = typed.or(erased.then_some(made)) else {
            return Ok(());
        };
        // With what the removal had seen: what is missing was taken out by them.
        let mut typed = self
            .doc
            .frontiers_to_vv(&Frontiers::from_id(at))
            .unwrap_or_default();
        typed.merge(&seen.vv);
        let typed = text_in(&self.doc_as_of(&self.doc.vv_to_frontiers(&typed))?, &text);
        if typed == base {
            return Ok(());
        }
        // Also when it is gone here for a purge that this may overrule.
        let now = self.node_in_tree(block_id).and_then(on);
        let now = now.map(|text| text_in(&self.doc, &text));
        let now = now.unwrap_or_default();
        // Another device may have brought the first part of it.
        let both = if typed.contains(&now) {
            typed
        } else {
            // Where both changed the same words, both are kept.
            // Without a base the words of both may be from one text.
            rebase_edit(&base, &typed, &now)
                .filter(|_| !base.is_empty())
                .unwrap_or_else(|| keep_both(&typed, &now))
        };
        // Else a purged page would be back on this device alone.
        if both != now {
            self.apply_edit_via_diff_splice(block_id, &both)?;
        }
        Ok(())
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
                let changes = self
                    .doc
                    .export_json_in_id_span(IdSpan::new(*peer, start, *end));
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
