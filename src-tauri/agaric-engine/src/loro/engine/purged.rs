//! Deleted for good, as a mark.
//!
//! A purge does not take a block out of the document at once: another device
//! may have written on it, and a tree delete would hide that write from
//! everybody. It records what the purging device had seen, under
//! `purged[<block>/<id of the operation>]`. The block is gone for good while
//! nothing on it or below it was written outside what the purging devices had
//! seen, and is in the Trash with all it holds when something was. That is a
//! function of the document alone, so every device gives the same answer in
//! whatever order the changes reach it.
//!
//! What is gone is left out of [`LoroEngine::index`], so nothing else in the
//! engine has to ask. [`LoroEngine::settle_purges`] takes the nodes out once
//! no paired device can write on them any more.

use std::collections::{BTreeMap, HashMap, HashSet};

use loro::{ContainerID, Counter, ID, IdSpan, Index, JsonMapOp, JsonOpContent, JsonTreeOp};

use super::snapshot::{DiffCapture, note_sibling_shift};
use super::*;

/// Root map of the purges. See the module docs.
pub(super) const PURGED_ROOT: &str = "purged";

/// What an operation wrote on: a block's node, or its place in a root map.
#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) enum Written {
    Node(TreeID),
    Block(String),
    /// A tag taken off a block. That is no write a purge gives
    /// way to, but it goes along to the node a block moved to.
    Off(String),
}

/// The last operation of each writer on each block.
pub(super) type LastWrites = HashMap<Written, HashMap<PeerID, Counter>>;

/// A block another device deleted for good, in the Trash with what this device
/// wrote on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeptLocalText {
    pub page_id: agaric_core::ulid::BlockId,
    /// Its first line, or the first one below it.
    pub title: String,
}

/// A purged block that is still in the tree.
struct Weighed {
    node: TreeID,
    block_id: String,
    /// Who wrote on it or below it what no purging device had seen. Nobody
    /// when it is gone.
    unseen_by: HashSet<PeerID>,
}

/// One purge of one block.
struct Purge {
    key: String,
    block_id: String,
    /// The operation that made it.
    id: ID,
    seen: VersionVector,
}

impl LoroEngine {
    /// Delete `block_id` for good, with all below it: `PurgeBlock`. No op for
    /// a block that is gone already.
    pub fn apply_purge_block(&mut self, block_id: &str) -> Result<(), AppError> {
        let Some(node) = self.node_for(block_id) else {
            return Ok(());
        };
        self.doc.commit();
        let seen = self.doc.oplog_vv();
        let peer = self.doc.peer_id();
        let id = ID::new(peer, seen.get(&peer).copied().unwrap_or(0));
        self.doc
            .get_map(PURGED_ROOT)
            .insert(&format!("{block_id}/{id}"), seen.encode())
            .map_err(|e| AppError::validation(format!("loro: purge block {block_id}: {e}")))?;
        self.doc.commit();
        self.leave_out(node);
        Ok(())
    }

    /// Whether any purge waits for [`Self::settle_purges`].
    pub(super) fn has_purges(&self) -> bool {
        !self.doc.get_map(PURGED_ROOT).is_empty()
    }

    /// The node of `block_id`, also of one that is gone.
    pub(super) fn node_in_tree(&self, block_id: &str) -> Option<TreeID> {
        self.node_for(block_id)
            .or_else(|| self.gone_ids.get(block_id).copied())
    }

    /// `node` and what is below it out of the index.
    fn leave_out(&mut self, node: TreeID) {
        for (node, block_id) in self.subtree(node) {
            self.index.remove(&block_id);
            self.pending_parent.remove(&block_id);
            self.gone_ids.insert(block_id, node);
        }
        self.gone.insert(node);
    }

    /// A write on `block_id` or into it, which is gone here: a device that
    /// writes on the page while the purge is on its way to the rows. All of
    /// the page is back, as it is on every device the write reaches.
    pub(super) fn take_back(&mut self, block_id: &str) -> bool {
        let Some(node) = self.gone_ids.get(block_id).copied() else {
            return false;
        };
        let tree = self.tree();
        let mut top = node;
        for node in std::iter::once(node).chain(removals::above(&tree, node)) {
            if self.gone.remove(&node) {
                top = node;
            }
        }
        let below = self.subtree(top);
        for (node, block_id) in &below {
            self.gone_ids.remove(block_id);
            self.index.insert(block_id.clone(), *node);
        }
        // What was deleted for good below it on its own stays so.
        for (node, _) in below {
            if self.gone.contains(&node) {
                self.leave_out(node);
            }
        }
        true
    }

    /// Work out what is gone and leave it out of the index, which holds every
    /// block of the tree.
    pub(super) fn leave_out_purged(&mut self) {
        self.gone.clear();
        self.gone_ids.clear();
        if !self.has_purges() {
            return;
        }
        for block in self.weigh(&self.purge_marks()) {
            if block.unseen_by.is_empty() {
                self.leave_out(block.node);
            }
        }
    }

    /// Take out of the document what is gone and what no paired device can
    /// still write on, and forget the purges that are decided. `peers` is what
    /// each paired device last said it holds. A device that has a purge writes
    /// no more on what it took; what it wrote before is decided once this
    /// device holds all that the other one has. Returns whether it wrote.
    pub fn settle_purges(&mut self, peers: &[Vec<u8>]) -> Result<bool, AppError> {
        if !self.has_purges() {
            return Ok(false);
        }
        let peers: Vec<VersionVector> = peers
            .iter()
            .map(|peer| VersionVector::decode(peer))
            .collect::<Result<_, _>>()
            .map_err(|e| AppError::validation(format!("loro: what a device holds: {e}")))?;
        let own = self.doc.oplog_vv();
        let settled = |purge: &Purge| {
            peers
                .iter()
                .all(|peer| own.includes_vv(peer) && peer.includes_id(purge.id))
        };
        // Each purge of a block says what one device had seen, so they are
        // decided together.
        let mut by_block: BTreeMap<String, Vec<Purge>> = BTreeMap::new();
        for purge in self.purge_marks() {
            by_block
                .entry(purge.block_id.clone())
                .or_default()
                .push(purge);
        }
        by_block.retain(|_, purges| purges.iter().all(settled));
        if by_block.is_empty() {
            return Ok(false);
        }
        let mut names = HashMap::new();
        for (node, block_id) in self.live_nodes_with_block_id() {
            names.entry(block_id).or_insert(node);
        }
        let marks = self.doc.get_map(PURGED_ROOT);
        for (block_id, purges) in by_block {
            if let Some(node) = names.get(&block_id).filter(|node| self.gone.contains(node)) {
                self.remove_subtree(*node)?;
            }
            for purge in purges {
                marks.delete(&purge.key).map_err(|e| {
                    AppError::validation(format!("loro: forget the purge of {block_id}: {e}"))
                })?;
            }
        }
        self.doc.commit();
        self.rebuild_index();
        Ok(true)
    }

    /// Whether an import onto the history `had` changed what is gone, when it
    /// brought no other structure than the purges of the blocks `purges`. The
    /// operations are asked, not the import's diff: a write and its undo leave
    /// none, and are writes all the same.
    pub(super) fn purges_fall_otherwise(
        &mut self,
        had: &VersionVector,
        purges: &HashSet<String>,
    ) -> bool {
        if purges.is_empty() && !self.wrote_on_what_is_gone(had) {
            return false;
        }
        let before = std::mem::take(&mut self.gone);
        let gone = self.weigh(&self.purge_marks()).into_iter();
        let gone = gone.filter(|block| block.unseen_by.is_empty());
        let same = gone.map(|block| block.node).collect::<HashSet<_>>() == before;
        self.gone = before;
        !same
    }

    /// Whether anything beyond `had` was written on a block that is gone. It
    /// spares most imports the marks, which can be old and look far back.
    fn wrote_on_what_is_gone(&self, had: &VersionVector) -> bool {
        if self.gone.is_empty() {
            return false;
        }
        let nodes: HashSet<&TreeID> = self.gone_ids.values().collect();
        self.last_writes(&[had], HashMap::new())
            .keys()
            .any(|written| match written {
                Written::Node(node) => nodes.contains(node),
                Written::Block(block_id) => self.gone_ids.contains_key(block_id),
                Written::Off(_) => false,
            })
    }

    /// Add to an import's diff what it did to what is gone, compared with
    /// `before`: the siblings of each block that went or came back have
    /// another rank, and one that came back is news with all below it.
    pub(super) fn note_purges(&self, before: &HashSet<TreeID>, cap: &mut DiffCapture) {
        let tree = self.tree();
        for node in before.symmetric_difference(&self.gone) {
            let Some(parent) = tree.parent(*node) else {
                continue;
            };
            let siblings = tree.children(parent).unwrap_or_default();
            if let Some(index) = siblings.iter().position(|sibling| sibling == node) {
                note_sibling_shift(cap, parent, index);
            }
            if before.contains(node) {
                let back = self.subtree(*node).into_iter().map(|(node, _)| node);
                cap.struct_roots.extend(back);
            }
        }
    }

    fn purge_marks(&self) -> Vec<Purge> {
        let mut purges = Vec::new();
        self.doc
            .get_map(PURGED_ROOT)
            .for_each(|key, value| match read_purge(key, &value) {
                Some(purge) => purges.push(purge),
                None => tracing::error!(key, "loro: a purge is unreadable, so it takes nothing"),
            });
        purges
    }

    /// `node` out of the tree with what is below it, and what is filed under
    /// those blocks.
    fn remove_subtree(&self, node: TreeID) -> Result<(), AppError> {
        let failed = |e| AppError::validation(format!("loro: remove purged {node}: {e}"));
        let blocks = self.subtree(node);
        self.tree().delete(node).map_err(failed)?;
        for (node, block_id) in blocks {
            let tag = filed::converted_from(node.peer).filter(|_| !self.one_space);
            for base in PER_BLOCK_ROOTS {
                let root = self.doc.get_map(filed::filed_root(base, tag));
                if root.get(&block_id).is_some() {
                    root.delete(&block_id).map_err(failed)?;
                }
            }
        }
        Ok(())
    }

    /// `block_id` out of the tree at once, as a purge did before format 11.
    #[cfg(any(test, feature = "test-util"))]
    pub fn remove_block(&mut self, block_id: &str) {
        let node = self.node_for(block_id).expect("held");
        self.remove_subtree(node).unwrap();
        self.doc.commit();
        self.rebuild_index();
    }

    /// The blocks of `purged` that stay in the Trash for what this device
    /// wrote on them.
    pub(super) fn kept_for_local_text(&self, purged: &HashSet<String>) -> Vec<KeptLocalText> {
        if purged.is_empty() {
            return Vec::new();
        }
        let own = self.doc.peer_id();
        self.weigh(&self.purge_marks())
            .into_iter()
            .filter(|block| purged.contains(&block.block_id) && block.unseen_by.contains(&own))
            .filter_map(|block| self.kept_text(block.node, &block.block_id))
            .collect()
    }

    /// `node` of `block_id` as something kept: nothing without a line of text.
    pub(super) fn kept_text(&self, node: TreeID, block_id: &str) -> Option<KeptLocalText> {
        let text = |block_id: &str| {
            let content = self.read_block(block_id).ok()??.content;
            Some(content.lines().next()?.trim().to_owned()).filter(|line| !line.is_empty())
        };
        let mut lines = self.subtree(node).into_iter();
        Some(KeptLocalText {
            page_id: agaric_core::ulid::BlockId::from_trusted(block_id),
            title: lines.find_map(|(_, block_id)| text(&block_id))?,
        })
    }

    fn weigh(&self, purges: &[Purge]) -> Vec<Weighed> {
        let seen = seen_by(purges);
        let last = self.last_writes(&seen.values().collect::<Vec<_>>(), HashMap::new());
        seen.iter()
            .filter_map(|(block_id, seen)| {
                let node = self.node_in_tree(block_id)?;
                let below = self.subtree(node).into_iter();
                let unseen_by = below
                    .flat_map(|(node, block_id)| self.unseen_on(node, &block_id, seen, &last))
                    .collect();
                let block_id = block_id.clone();
                Some(Weighed {
                    node,
                    block_id,
                    unseen_by,
                })
            })
            .collect()
    }

    /// What the purges of each block had seen between them.
    pub(super) fn seen_by_purges(&self) -> HashMap<String, VersionVector> {
        seen_by(&self.purge_marks())
    }

    /// Who wrote on `block_id`, whose node is `node`, what `seen` lacks.
    pub(super) fn unseen_on(
        &self,
        node: TreeID,
        block_id: &str,
        seen: &VersionVector,
        last: &LastWrites,
    ) -> HashSet<PeerID> {
        [Written::Node(node), Written::Block(block_id.to_owned())]
            .iter()
            .filter_map(|written| last.get(written))
            .flatten()
            .filter(|(peer, counter)| !seen.includes_id(ID::new(**peer, **counter)))
            .map(|(peer, _)| *peer)
            .collect()
    }

    /// The last operation of each writer on each block, among those that are
    /// not in every one of `seen`. `owners` names the block that holds a map or
    /// a text where Loro does not tell: in a deleted node.
    pub(super) fn last_writes(
        &self,
        seen: &[&VersionVector],
        mut owners: HashMap<ContainerID, Option<Written>>,
    ) -> LastWrites {
        let mut last = LastWrites::new();
        for (peer, end) in self.doc.oplog_vv().iter() {
            let start = seen
                .iter()
                .map(|seen| seen.get(peer).copied().unwrap_or(0))
                .min()
                .unwrap_or(*end);
            if start >= *end {
                continue;
            }
            for change in self
                .doc
                .export_json_in_id_span(IdSpan::new(*peer, start, *end))
            {
                for op in change.ops {
                    let written = match &op.content {
                        JsonOpContent::Tree(
                            JsonTreeOp::Create { target, .. }
                            | JsonTreeOp::Move { target, .. }
                            | JsonTreeOp::Delete { target },
                        ) => Some(Written::Node(*target)),
                        // A second device that deletes the block has written
                        // nothing on it. One that restores it has.
                        JsonOpContent::Map(JsonMapOp::Insert { key, value })
                            if key == FIELD_DELETED_AT && !value.is_null() =>
                        {
                            None
                        }
                        _ => owners
                            .entry(op.container.clone())
                            .or_insert_with(|| self.written_in(&op.container))
                            .clone(),
                    };
                    let written = match (&op.content, written) {
                        (JsonOpContent::Map(JsonMapOp::Delete { .. }), written) => match written {
                            Some(Written::Block(block_id)) => Some(Written::Off(block_id)),
                            _ => None,
                        },
                        (_, written) => written,
                    };
                    // A page put in a space is a write on the space as well:
                    // a delete for good of the space that had not seen the
                    // page gives way to it.
                    let space = match &op.content {
                        JsonOpContent::Map(JsonMapOp::Insert { key, value }) => {
                            space::placed_by(key, value).map(Written::Block)
                        }
                        _ => None,
                    };
                    for written in written.into_iter().chain(space) {
                        let len = Counter::try_from(op.content.op_len()).unwrap_or(1);
                        let at = last.entry(written).or_default().entry(*peer).or_default();
                        *at = (*at).max(op.counter + len - 1);
                    }
                }
            }
        }
        last
    }

    /// The block that holds `container`, a map or a text of its own.
    fn written_in(&self, container: &ContainerID) -> Option<Written> {
        let path = self.doc.get_path_to_container(container)?;
        path.iter()
            .find_map(|(_, index)| match index {
                Index::Node(node) => Some(Written::Node(*node)),
                _ => None,
            })
            .or_else(|| match path.get(1) {
                Some((_, Index::Key(block_id))) => Some(Written::Block(block_id.to_string())),
                _ => None,
            })
    }
}

fn seen_by(purges: &[Purge]) -> HashMap<String, VersionVector> {
    let mut seen: HashMap<String, VersionVector> = HashMap::new();
    for purge in purges {
        let of_block = seen.entry(purge.block_id.clone()).or_default();
        of_block.merge(&purge.seen);
    }
    seen
}

/// The purge under `key`, `<block>/<counter>@<peer>`.
fn read_purge(key: &str, value: &loro::ValueOrContainer) -> Option<Purge> {
    let (block_id, id) = key.split_once('/')?;
    let loro::ValueOrContainer::Value(LoroValue::Binary(seen)) = value else {
        return None;
    };
    Some(Purge {
        key: key.to_owned(),
        block_id: block_id.to_owned(),
        id: ID::try_from(id).ok()?,
        seen: VersionVector::decode(seen).ok()?,
    })
}

#[cfg(test)]
mod tests {
    use super::super::AttachmentFields;
    use super::*;

    const LATER: &str = "100";

    /// Both devices hold the pages `P`, with `P1` over `P2`, and `Q` with
    /// `Q1`, then `R`. `P` is in the Trash.
    fn pair() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        for (id, kind, parent) in [
            ("P", "page", None),
            ("P1", "content", Some("P")),
            ("P2", "content", Some("P1")),
            ("Q", "page", None),
            ("Q1", "content", Some("Q")),
            ("R", "page", None),
        ] {
            a.apply_create_block_at(id, kind, &format!("text of {id}"), parent, usize::MAX)
                .unwrap();
        }
        // The maps of these are there before anybody purges.
        a.apply_add_tag("P1", "R").unwrap();
        a.apply_set_property("P1", "mood", Some("calm")).unwrap();
        add_file(&mut a, "F1");
        a.apply_delete_block("P", LATER).unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        (a, b)
    }

    fn add_file(engine: &mut LoroEngine, id: &str) {
        let fields = AttachmentFields {
            filename: id.to_owned(),
            mime_type: "image/png".to_owned(),
            fs_path: id.to_owned(),
            size_bytes: 1,
            created_at: 1,
            content_hash: None,
        };
        engine.apply_add_attachment("P1", id, &fields).unwrap();
    }

    fn copy(engine: &LoroEngine) -> LoroEngine {
        let mut copy = LoroEngine::with_peer_id("COPY").unwrap();
        copy.import(&engine.export_snapshot().unwrap()).unwrap();
        copy
    }

    fn pull(to: &mut LoroEngine, from: &LoroEngine) -> ImportDelta {
        let update = from.export_update_since(&to.version_vector()).unwrap();
        to.import_with_changed_purged_tagscope(&update).unwrap()
    }

    /// Every block with its parent, text and place in the Trash.
    fn rows(engine: &LoroEngine) -> Vec<String> {
        let blocks = engine.live_blocks_preorder();
        let mut rows = Vec::new();
        for id in blocks {
            let block = engine.read_block(id.as_str()).unwrap().unwrap();
            let trash = engine.deleted_at_ms(id.as_str()).unwrap().is_some();
            rows.push(format!(
                "{} {} {:?} {:?} {trash}",
                block.block_id, block.position, block.parent_id, block.content
            ));
        }
        rows
    }

    fn held(engine: &LoroEngine) -> Vec<String> {
        let blocks = engine.live_blocks_preorder();
        blocks.iter().map(|id| id.as_str().to_owned()).collect()
    }

    fn sorted(ids: &[agaric_core::ulid::BlockId]) -> Vec<&str> {
        let mut ids: Vec<&str> = ids.iter().map(agaric_core::ulid::BlockId::as_str).collect();
        ids.sort_unstable();
        ids
    }

    /// B purges `P` while A does `write`. Both then agree, also a device that
    /// gets the changes in the other order. Returns A.
    fn while_b_purges(write: impl Fn(&mut LoroEngine)) -> LoroEngine {
        let (mut a, mut b) = pair();
        let base = a.export_snapshot().unwrap();
        write(&mut a);
        b.apply_purge_block("P").unwrap();
        for (first, second) in [(&a, &b), (&b, &a)] {
            let mut c = LoroEngine::with_peer_id("DEV-C").unwrap();
            c.import(&base).unwrap();
            pull(&mut c, first);
            pull(&mut c, second);
            let (mut a, mut b) = (copy(&a), copy(&b));
            pull(&mut a, &b);
            pull(&mut b, &a);
            assert_eq!(rows(&a), rows(&b));
            assert_eq!(rows(&c), rows(&b));
        }
        pull(&mut a, &b);
        a
    }

    fn assert_p_is_in_the_trash_with(engine: &LoroEngine, block: &str) {
        for id in ["P", "P1", "P2", block] {
            assert!(engine.contains_block(id), "{id} is there");
            assert!(
                engine.deleted_at_ms(id).unwrap().is_some(),
                "{id} is in the Trash"
            );
        }
    }

    #[test]
    fn a_purged_page_is_no_root_7901() {
        let (mut a, _) = pair();
        assert_eq!(a.root_count(), 3);
        a.apply_purge_block("P").unwrap();
        assert_eq!(a.root_count(), 2);
    }

    #[test]
    fn a_page_nobody_else_wrote_on_is_gone_everywhere_7901() {
        let (mut a, mut b) = pair();
        b.apply_purge_block("P").unwrap();
        assert_eq!(held(&b), ["Q", "Q1", "R"]);

        let delta = pull(&mut a, &b);

        assert_eq!(held(&a), ["Q", "Q1", "R"]);
        assert_eq!(sorted(&delta.purged), ["P", "P1", "P2"]);
        assert_eq!(sorted(&delta.rank_only), ["Q", "R"], "each moved up");
        assert_eq!(a.read_block("R").unwrap().unwrap().position, 2);
        assert_eq!(a.children_ordered_block_ids(None).unwrap(), ["Q", "R"]);
    }

    #[test]
    fn what_another_device_wrote_keeps_the_page_in_the_trash_7901() {
        type Write = (&'static str, &'static str, fn(&mut LoroEngine));
        let writes: [Write; 9] = [
            ("text", "P2", |a| {
                a.apply_edit_via_diff_splice("P2", "written on A").unwrap();
            }),
            ("a block", "NEW", |a| {
                a.apply_create_block_at("NEW", "content", "new", Some("P1"), 0)
                    .unwrap();
            }),
            ("a block dragged there", "Q1", |a| {
                a.apply_move_block_to("Q1", Some("P1"), 0).unwrap();
            }),
            ("a property", "P2", |a| {
                a.apply_set_property("P2", "mood", Some("good")).unwrap();
            }),
            ("a second property", "P2", |a| {
                a.apply_set_property("P2", "mood", Some("good")).unwrap();
                a.apply_set_property("P2", "mood", Some("bad")).unwrap();
            }),
            ("a tag", "P2", |a| a.apply_add_tag("P2", "R").unwrap()),
            ("a second tag", "P1", |a| {
                a.apply_add_tag("P1", "Q").unwrap();
            }),
            ("a second file", "P1", |a| add_file(a, "F2")),
            ("another place", "P2", |a| {
                a.apply_move_block_to("P2", Some("P"), 0).unwrap();
            }),
        ];
        for (what, block, write) in writes {
            let a = while_b_purges(write);
            println!("{what}");
            assert_p_is_in_the_trash_with(&a, block);
            assert!(!a.gone.is_empty() || a.has_purges(), "{what}");
        }
    }

    #[test]
    fn what_was_taken_off_the_page_is_no_write_on_it_7901() {
        let a = while_b_purges(|a| {
            a.apply_remove_tag("P1", "R").unwrap();
            assert!(a.remove_property("P1", "mood").unwrap());
        });
        assert_eq!(held(&a), ["Q", "Q1", "R"]);
    }

    #[test]
    fn deleting_the_page_as_well_is_no_write_on_it_7901() {
        let a = while_b_purges(|a| {
            a.apply_delete_block("P1", LATER).unwrap();
            a.apply_delete_block("P2", LATER).unwrap();
        });
        assert_eq!(held(&a), ["Q", "Q1", "R"]);
    }

    #[test]
    fn a_page_another_device_restored_is_live_7901() {
        let a = while_b_purges(|a| a.apply_restore_block("P").unwrap());
        assert_eq!(held(&a), ["P", "P1", "P2", "Q", "Q1", "R"]);
        assert_eq!(a.deleted_at_ms("P").unwrap(), None);
    }

    #[test]
    fn a_block_dragged_off_the_page_stays_where_it_went_7901() {
        let a = while_b_purges(|a| a.apply_move_block_to("P2", Some("Q"), 0).unwrap());
        assert_eq!(held(&a), ["Q", "P2", "Q1", "R"]);
        assert_eq!(a.deleted_at_ms("P2").unwrap(), None);
    }

    /// Each threw away what it had seen, and together they saw it all.
    #[test]
    fn two_devices_that_both_purge_the_page_take_what_each_wrote_7901() {
        let a = while_b_purges(|a| {
            a.apply_edit_via_diff_splice("P1", "written on A").unwrap();
            a.apply_purge_block("P").unwrap();
        });
        assert_eq!(held(&a), ["Q", "Q1", "R"]);
    }

    #[test]
    fn the_page_comes_back_whole_when_the_write_arrives_after_the_purge_7901() {
        let (mut a, mut b) = pair();
        a.apply_edit_via_diff_splice("P2", "written on A").unwrap();
        b.apply_purge_block("P").unwrap();

        let delta = pull(&mut b, &a);

        assert_eq!(sorted(&delta.changed), ["P", "P1", "P2", "Q", "R"]);
        assert_eq!(sorted(&delta.rank_only), ["Q", "R"]);
        assert_eq!(b.read_block("P2").unwrap().unwrap().content, "written on A");
        b.apply_purge_block("P").unwrap();
        pull(&mut a, &b);
        assert_eq!(held(&a), ["Q", "Q1", "R"], "the second purge saw it");
    }

    #[test]
    fn a_purge_is_carried_out_once_every_device_has_it_7901() {
        let (mut a, mut b) = pair();
        let before = a.version_vector();
        let nodes = |engine: &LoroEngine| engine.live_nodes_with_block_id().len();
        b.apply_purge_block("P").unwrap();

        assert!(!b.settle_purges(&[before]).unwrap(), "A lacks the purge");
        pull(&mut a, &b);
        a.apply_edit_via_diff_splice("Q1", "since").unwrap();
        assert!(
            !b.settle_purges(&[a.version_vector()]).unwrap(),
            "B lacks a write of A"
        );
        assert_eq!((nodes(&b), b.has_purges()), (6, true));

        pull(&mut b, &a);
        assert!(b.settle_purges(&[a.version_vector()]).unwrap());
        assert_eq!((nodes(&b), b.has_purges()), (3, false));
        let delta = pull(&mut a, &b);
        assert_eq!((nodes(&a), a.has_purges()), (3, false));
        assert_eq!(
            sorted(&delta.purged),
            Vec::<&str>::new(),
            "it was gone already"
        );
        assert_eq!(rows(&a), rows(&b));
    }

    /// B is not paired with C, so it carries the purge out without C's word.
    #[test]
    fn what_a_device_unknown_to_the_purging_one_wrote_brings_the_page_back_7901() {
        let (mut a, mut b) = pair();
        let mut c = copy(&a);
        c.apply_edit_via_diff_splice("P2", "written on C").unwrap();
        c.apply_add_tag("P1", "TAG").unwrap();
        b.apply_purge_block("P").unwrap();
        pull(&mut a, &b);
        assert!(b.settle_purges(&[a.version_vector()]).unwrap());
        pull(&mut a, &b);

        let delta = pull(&mut c, &a);
        assert_eq!(delta.kept.len(), 1, "C is told");
        pull(&mut a, &c);
        pull(&mut b, &a);

        for engine in [&a, &b, &c] {
            assert_p_is_in_the_trash_with(engine, "P2");
            let text = engine.read_block_content("P2").unwrap();
            assert_eq!(text.as_deref(), Some("written on C"));
            assert!(engine.read_tags("P1").unwrap().contains(&"TAG".to_owned()));
            assert_eq!(rows(engine), rows(&a));
        }
    }

    #[test]
    fn a_page_that_was_kept_stays_kept_once_its_purge_is_decided_7901() {
        let (mut a, mut b) = pair();
        a.apply_edit_via_diff_splice("P2", "written on A").unwrap();
        b.apply_purge_block("P").unwrap();
        pull(&mut a, &b);
        pull(&mut b, &a);

        assert!(b.settle_purges(&[a.version_vector()]).unwrap());

        assert!(!b.has_purges());
        assert_p_is_in_the_trash_with(&b, "P2");
        pull(&mut a, &b);
        assert_eq!(rows(&a), rows(&b));
    }

    #[test]
    fn a_replayed_create_of_a_purged_block_makes_no_second_one_7901() {
        let (_, mut b) = pair();
        let nodes = b.live_nodes_with_block_id().len();
        b.apply_purge_block("P").unwrap();

        b.apply_create_block_at("P1", "content", "as it was then", Some("P"), 0)
            .unwrap();
        assert_p_is_in_the_trash_with(&b, "P1");
        b.apply_purge_block("P").unwrap();

        assert_eq!(held(&b), ["Q", "Q1", "R"]);
        assert_eq!(b.live_nodes_with_block_id().len(), nodes);
    }

    /// A create may name the id of a block that is gone: no row holds it.
    #[test]
    fn a_block_made_under_the_id_of_a_purged_one_is_live_where_it_was_put_7901() {
        let (_, mut b) = pair();
        for id in ["Q2", "Q3"] {
            b.apply_create_block_at(id, "content", id, Some("Q"), usize::MAX)
                .unwrap();
        }
        b.apply_delete_block("Q1", LATER).unwrap();
        b.apply_purge_block("Q1").unwrap();

        b.apply_create_block_at("Q1", "content", "new", Some("Q"), 1)
            .unwrap();
        let order = b.children_ordered_block_ids(Some("Q")).unwrap();
        assert_eq!(order, ["Q2", "Q1", "Q3"]);
        assert_eq!(b.deleted_at_ms("Q1").unwrap(), None);

        b.apply_purge_block("Q1").unwrap();
        b.apply_create_block_at("Q1", "page", "new", None, usize::MAX)
            .unwrap();
        assert_eq!(held(&b).last().map(String::as_str), Some("Q1"));
    }

    /// The import that brought the purge is not in the rows yet, so the page
    /// is still on the screen.
    #[test]
    fn a_write_on_a_page_that_is_gone_brings_it_back_7901() {
        type Write = (&'static str, fn(&mut LoroEngine));
        let writes: [Write; 8] = [
            ("text", |b| {
                b.apply_edit_via_diff_splice("P2", "late").unwrap()
            }),
            ("a new block", |b| {
                b.apply_create_block_at("NEW", "content", "new", Some("P1"), 0)
                    .unwrap();
            }),
            ("a block dragged there", |b| {
                b.apply_move_block_to("Q1", Some("P1"), 0).unwrap();
            }),
            ("another place", |b| {
                b.apply_move_block_to("P2", Some("P"), 0).unwrap();
            }),
            ("a property", |b| {
                b.apply_set_property("P2", "mood", Some("good")).unwrap();
            }),
            ("a tag", |b| b.apply_add_tag("P2", "R").unwrap()),
            ("an alias", |b| b.apply_add_page_alias("P", "Plan").unwrap()),
            ("a file", |b| add_file(b, "late")),
        ];
        for (what, write) in writes {
            let (mut a, mut b) = pair();
            b.apply_purge_block("P").unwrap();
            write(&mut b);
            for id in ["P", "P1", "P2"] {
                assert!(b.contains_block(id), "{id} after {what}");
            }
            assert_p_is_in_the_trash_with(&b, "P2");
            pull(&mut a, &b);
            assert_eq!(rows(&a), rows(&b), "{what}");
        }
    }

    /// Whoever wrote on the page is told, whether or not the import that
    /// brings the purge changes anything else. The others are not.
    #[test]
    fn the_device_that_wrote_on_a_purged_page_is_told_7901() {
        let kept = |delta: ImportDelta| -> Vec<(String, String)> {
            let name = |kept: KeptLocalText| (kept.page_id.as_str().to_owned(), kept.title);
            delta.kept.into_iter().map(name).collect()
        };
        let told = [("P".to_owned(), "text of P".to_owned())];
        for restructured in [false, true] {
            let (mut a, mut b) = pair();
            let mut c = copy(&a);
            a.apply_edit_via_diff_splice("P2", "written on A").unwrap();
            b.apply_purge_block("P").unwrap();
            if restructured {
                b.apply_move_block_to("R", None, 0).unwrap();
            }
            assert_eq!(kept(pull(&mut a, &b)), told, "{restructured}");
            assert_eq!(kept(pull(&mut b, &a)), [], "{restructured}");
            assert_eq!(kept(pull(&mut c, &a)), [], "{restructured}");
        }
    }

    #[test]
    fn a_write_and_its_undo_bring_the_page_back_7901() {
        let (mut a, mut b) = pair();
        a.apply_edit_via_diff_splice("P2", "text of P2!").unwrap();
        a.apply_edit_via_diff_splice("P2", "text of P2").unwrap();
        b.apply_purge_block("P").unwrap();

        let delta = pull(&mut b, &a);
        pull(&mut a, &b);

        assert_eq!(sorted(&delta.changed), ["P", "P1", "P2", "Q", "R"]);
        assert_eq!(rows(&a), rows(&b));
    }

    #[test]
    fn a_restore_of_the_page_leaves_out_a_block_that_is_gone_7901() {
        let (_, mut b) = pair();
        b.apply_restore_block("P").unwrap();
        // Each has the mark, as a version that marked every block left it.
        for id in ["P1", "P2", "P"] {
            b.apply_delete_block(id, LATER).unwrap();
        }
        b.apply_purge_block("P1").unwrap();

        b.apply_restore_from("P", 100).unwrap();

        assert!(!b.contains_block("P1"));
        assert_eq!(held(&b), ["P", "Q", "Q1", "R"]);
    }

    /// Slots count among all the nodes of a parent, also the one that is gone.
    #[test]
    fn a_block_lands_between_its_neighbours_past_one_that_is_gone_7901() {
        let siblings = || {
            let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
            a.apply_create_block_at("TOP", "page", "", None, 0).unwrap();
            for id in ["K1", "K2", "K3", "K4"] {
                a.apply_create_block_at(id, "content", id, Some("TOP"), usize::MAX)
                    .unwrap();
            }
            a.apply_purge_block("K2").unwrap();
            a
        };
        let order = |a: &LoroEngine| a.children_ordered_block_ids(Some("TOP")).unwrap();

        let mut a = siblings();
        a.apply_create_block_at("NEW", "content", "", Some("TOP"), 2)
            .unwrap();
        assert_eq!(order(&a), ["K1", "K3", "NEW", "K4"]);

        let mut a = siblings();
        a.apply_move_block_to("K1", Some("TOP"), 1).unwrap();
        assert_eq!(order(&a), ["K3", "K1", "K4"]);

        let mut a = siblings();
        let ranks = [("K1", 1), ("K3", 2), ("K4", 3)].map(|(id, rank)| (id.to_owned(), rank));
        a.apply_seed_block("J", "content", "", Some("TOP"), 3, &ranks.into())
            .unwrap();
        assert_eq!(order(&a), ["K1", "K3", "J", "K4"]);
    }

    #[test]
    fn a_page_appended_again_goes_last_7901() {
        let (mut a, _) = pair();
        a.apply_append_root_block("Q", "page", "text of Q", 1)
            .unwrap();
        let order = a.children_ordered_block_ids(None).unwrap();
        assert_eq!(order, ["P", "R", "Q"]);
    }

    /// The op log can be replayed onto a document that holds later purges.
    #[test]
    fn a_create_that_comes_again_leaves_what_the_document_says_7901() {
        for (id, kind, parent) in [
            ("P", "page", None),
            ("P1", "content", Some("P")),
            ("P1", "content", Some("Q")),
            ("Q1", "content", Some("P")),
        ] {
            let (_, mut b) = pair();
            b.apply_purge_block("P").unwrap();
            let text = format!("text of {id}");
            b.apply_create_block_at(id, kind, &text, parent, 0).unwrap();
            assert_eq!(rows(&copy(&b)), rows(&b), "{id} below {parent:?}");
        }
        let (mut a, _) = pair();
        a.apply_create_block_at("P", "page", "text of P", None, 0)
            .unwrap();
        assert!(a.read_deleted("P").unwrap(), "in the Trash, not gone");
    }

    /// A key renamed on every block is no write on one that is gone.
    #[test]
    fn a_renamed_property_leaves_a_purged_page_gone_7901() {
        let (_, mut b) = pair();
        let work = crate::spaces::SPACE_WORK_ULID;
        for page in ["P", "Q"] {
            b.place_in_space(page, work, 1).unwrap();
        }
        b.apply_set_property("Q1", "mood", Some("glad")).unwrap();
        b.apply_purge_block("P").unwrap();
        b.apply_rename_property_key(work, "mood", "temper").unwrap();
        let temper = |id| b.read_property_typed(id, "temper").unwrap();
        assert!(temper("Q1").is_some());
        assert!(temper("P1").is_none());
        let after = copy(&b);
        assert!(after.read_block("P").unwrap().is_none());
        assert_eq!(rows(&after), rows(&b));
    }

    /// Both deleted the page for good. While the other one lacks a purge, it
    /// decides without it, so none of the two goes.
    #[test]
    fn the_purges_of_a_page_are_settled_together_7901() {
        let (mut a, mut b) = pair();
        b.apply_purge_block("P").unwrap();
        a.apply_purge_block("P").unwrap();
        let a_had = a.version_vector();
        a.apply_edit_via_diff_splice("Q", "news").unwrap();
        pull(&mut a, &b);
        assert!(
            !a.settle_purges(&[a_had]).unwrap(),
            "one purge is news to it"
        );
        assert!(a.settle_purges(&[a.version_vector()]).unwrap());
    }

    #[test]
    fn what_was_filed_under_a_purged_block_goes_with_it_7901() {
        let (_, mut b) = pair();
        b.apply_set_property("P2", "mood", Some("good")).unwrap();
        b.apply_add_tag("P2", "R").unwrap();
        b.apply_purge_block("P").unwrap();
        let filed = |b: &LoroEngine| {
            let has = |base: &str| b.doc.get_map(base).get("P2").is_some();
            [has(BLOCK_PROPERTIES_ROOT), has(BLOCK_TAGS_ROOT)]
        };
        assert_eq!(filed(&b), [true, true]);

        assert!(b.settle_purges(&[]).unwrap(), "no other device to wait for");

        assert_eq!(filed(&b), [false, false]);
    }
}
