//! What this device wrote on a block that the device which took the block out
//! of this doc had not seen.
//!
//! A page moved to another space is purged from this doc by the device that
//! moved it, which leaves the move's time on the purged node
//! ([`LoroEngine::mark_left_at`]). The node stays readable, and the purge's
//! own version vector tells which of this device's ops it had not seen.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ops::Range;

use agaric_core::error::AppError;
use loro::{
    ContainerID, ContainerTrait, Counter, Frontiers, ID, IdSpan, JsonMapOp, JsonOpContent,
    JsonTreeOp, Lamport, LoroDoc, LoroMap, LoroTree, LoroValue, PeerID, TreeID, TreeParentId,
    VersionVector,
};
use serde::{Deserialize, Serialize};

use super::attachments::{EngineAttachment, FIELD_CREATED_AT, FIELD_FILENAME, read_entry};
use super::{
    AttachmentFields, BLOCK_ATTACHMENTS_ROOT, BLOCK_PROPERTIES_ROOT, BLOCK_TAGS_ROOT,
    FIELD_BLOCK_ID, FIELD_CONTENT, FIELD_DELETED_AT, FIELD_LEFT_AT, FIELD_LEFT_SAW, FIELD_MERGED,
    FIELD_MOVE_SAW, FIELD_MOVED_AT, LoroEngine, PAGE_ALIASES_ROOT, PropertyValue,
    read_deleted_at_meta, read_i64, read_string, read_text,
};

/// One thing a device did to a block.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockWrite {
    Text(String),
    /// `None` removed the property.
    Property {
        key: String,
        value: Option<PropertyValue>,
    },
    Tag {
        id: String,
        on: bool,
    },
    File {
        id: String,
        fields: AttachmentFields,
        deleted_at: Option<i64>,
    },
    Alias {
        alias: String,
        on: bool,
    },
    /// `None` took the block out of the Trash.
    Deleted(Option<i64>),
    /// Put under `parent`, behind the first of `after` that is there: the
    /// siblings before it, nearest first.
    Place {
        parent: String,
        after: Vec<String>,
    },
}

impl BlockWrite {
    /// Two writes of one slot are alternatives; the later one counts.
    pub fn same_slot(&self, other: &Self) -> bool {
        use BlockWrite::{Alias, Deleted, File, Place, Property, Tag, Text};
        match (self, other) {
            (Text(_), Text(_)) | (Deleted(_), Deleted(_)) | (Place { .. }, Place { .. }) => true,
            (Property { key: a, .. }, Property { key: b, .. })
            | (Tag { id: a, .. }, Tag { id: b, .. })
            | (File { id: a, .. }, File { id: b, .. }) => a == b,
            (Alias { alias: a, .. }, Alias { alias: b, .. }) => {
                super::page_alias_key(a) == super::page_alias_key(b)
            }
            _ => false,
        }
    }

    /// Whether it put text, a tag or a file on the block.
    pub fn adds(&self) -> bool {
        matches!(
            self,
            Self::Text(_)
                | Self::Tag { on: true, .. }
                | Self::File {
                    deleted_at: None,
                    ..
                }
        )
    }
}

/// A block a purge took from this doc, as [`LoroEngine::unseen_writes`]
/// answers for it.
#[derive(Debug, Clone, PartialEq)]
pub struct UnseenWrites {
    pub block_id: String,
    /// When the page left this doc for another space; `None` for a purge.
    pub left_at: Option<i64>,
    /// This device created the block, and the purge never saw that.
    pub created: bool,
    pub writes: Vec<BlockWrite>,
}

/// What a device that moved a block had of each doc the block was in: the
/// version vector by space id.
pub type MoveSaw = HashMap<String, Vec<u8>>;

/// A copy a device took from this doc because another doc has a newer one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DroppedCopy {
    pub blocks: Vec<String>,
    pub left_at: i64,
    /// What the move that made the newer copy had seen.
    pub saw: MoveSaw,
    /// This device's own move had put it here.
    pub moved_here: bool,
    /// This device's first op the merge of the copies made, if it merged them:
    /// that one and the later ones are no writes on it.
    pub until: Option<Counter>,
}

/// One node a block has or had in a doc.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeTrace {
    pub block_id: String,
    pub node: TreeID,
    /// When a space move brought it here ([`LoroEngine::stamp_moved_at`]).
    pub moved_at: Option<i64>,
    /// The block whose purge took it, and when that one left for another
    /// space, if it did. `None` for a live node.
    pub purged: Option<(String, Option<i64>)>,
}

/// The delete that took a node from the doc.
#[derive(Clone, Copy)]
struct Purge {
    /// The time of `op`, or of the node where that is later: a device whose
    /// clock is behind can purge a page that a node made since was put on.
    lamport: Lamport,
    op: ID,
    node: TreeID,
    /// The deleted node: `node` itself or one above it.
    top: TreeID,
}

/// The containers and keys a span of this device's ops wrote, each with the
/// number of the last op that did.
#[derive(Default)]
struct Touched {
    keys: HashMap<ContainerID, BTreeMap<String, Counter>>,
    texts: HashMap<ContainerID, Counter>,
    /// The moves that brought a twin's blocks under the node it was merged into.
    by_merges: HashSet<Counter>,
}

impl Touched {
    fn key(&self, map: &ContainerID, key: &str) -> Option<Counter> {
        self.keys.get(map)?.get(key).copied()
    }
}

impl LoroEngine {
    /// Record on `block_id`, about to be purged from this doc, that it left
    /// for another space at `at`: the time [`Self::stamp_moved_at`] gives it
    /// there. `saw` when this is the older of two copies: the device dropping
    /// it can have seen more of this doc than the move that made the newer one,
    /// and what that move lacks still has to be carried.
    pub fn mark_left_at(
        &mut self,
        block_id: &str,
        at: i64,
        saw: Option<MoveSaw>,
    ) -> Result<(), AppError> {
        let failed = |e| AppError::validation(format!("loro: mark left_at on {block_id}: {e}"));
        let meta = self.get_block_map(block_id, "mark left_at")?;
        meta.insert(FIELD_LEFT_AT, LoroValue::from(at))
            .map_err(failed)?;
        if let Some(saw) = saw {
            meta.insert(FIELD_LEFT_SAW, saw_to_loro(saw))
                .map_err(failed)?;
        }
        self.doc.commit();
        Ok(())
    }

    /// Record on `block_id`, which a space move just put here, what the moving
    /// device had of each doc the block was in, as `(space, version vector)`:
    /// a device that finds the block in two docs tells from it what the move
    /// had not seen, whether or not the purge there has reached it.
    pub fn note_what_the_move_saw(&mut self, block_id: &str, saw: MoveSaw) -> Result<(), AppError> {
        self.get_block_map(block_id, "note what the move saw")?
            .insert(FIELD_MOVE_SAW, saw_to_loro(saw))
            .map_err(|e| AppError::validation(format!("loro: move_saw on {block_id}: {e}")))?;
        self.doc.commit();
        Ok(())
    }

    /// What [`Self::note_what_the_move_saw`] recorded for the move that put
    /// blocks here at `at`.
    pub fn what_the_move_saw(&self, at: i64) -> Option<MoveSaw> {
        let tree = self.tree();
        tree.nodes().into_iter().find_map(|node| {
            if self.node_i64(node, FIELD_MOVED_AT) != Some(at) {
                return None;
            }
            read_saw(&tree.get_meta(node).ok()?, FIELD_MOVE_SAW)
        })
    }

    /// The older copies among the last purges of `block_ids`.
    pub fn dropped_copies(
        &self,
        block_ids: &HashSet<&str>,
        had: &VersionVector,
    ) -> Vec<DroppedCopy> {
        let mut dropped: BTreeMap<TreeID, DroppedCopy> = BTreeMap::new();
        for (block_id, purges) in self.purges(block_ids) {
            for Purge { top, .. } in purges.iter().filter(|purge| self.drops(purge, had)) {
                let (Some(saw), Some(left_at)) = (self.left_saw(*top), self.left_at(*top)) else {
                    continue;
                };
                let copy = dropped.entry(*top).or_insert_with(|| DroppedCopy {
                    blocks: Vec::new(),
                    left_at,
                    saw,
                    moved_here: top.peer == self.doc.peer_id(),
                    until: None,
                });
                copy.blocks.push(block_id.clone());
            }
        }
        dropped.into_values().collect()
    }

    /// `purge`, news to a doc that `had` its ops before an import, took a copy
    /// because another doc has a newer one.
    fn drops(&self, purge: &Purge, had: &VersionVector) -> bool {
        !had.includes_id(purge.op) && self.left_saw(purge.top).is_some()
    }

    /// What this device wrote on each of `block_ids` that a device which had
    /// `saw` of this doc, nothing for `None`, had not seen. A block can have
    /// been here more than once: each stay a purge of this device ended is read
    /// by itself, as of just before that purge, which empties the block's maps,
    /// and answers with the time the block left. What a move of this device
    /// seeded is no write, and it holds what was written before it in the stay.
    /// This device's op number `until` and later ones are left out.
    pub fn writes_unseen_with(
        &self,
        block_ids: &HashSet<&str>,
        saw: Option<&[u8]>,
        until: Option<Counter>,
    ) -> Result<Vec<UnseenWrites>, AppError> {
        let saw = saw.map(VersionVector::decode).transpose();
        let saw = saw.map_err(|e| AppError::validation(format!("loro: move_saw: {e}")))?;
        let saw = saw.unwrap_or_default();
        let seen = saw.get(&self.doc.peer_id()).copied().unwrap_or(0);
        let then = (saw <= self.doc.oplog_vv()).then(|| self.doc.vv_to_frontiers(&saw));
        let ops = seen..until.unwrap_or_else(|| self.own_ops());
        if ops.is_empty() {
            return Ok(Vec::new());
        }
        let purges = self.purges(block_ids);
        let mut whole = OwnWrites::since(self, ops.clone(), then.clone());
        // One reader for the blocks that came and went together.
        let mut readers: BTreeMap<(Counter, Counter), OwnWrites<'_>> = BTreeMap::new();
        let mut unseen = Vec::new();
        for block_id in block_ids {
            let nodes = self.nodes_of(block_id, &purges);
            for stay in whole.stays(&nodes)? {
                let left_at = stay.left_at;
                let reader = readers
                    .entry((stay.ops.start, stay.ops.end))
                    .or_insert_with(|| OwnWrites::since(self, stay.ops, then.clone()));
                let seeded = reader.last_seed(&nodes);
                let mut writes = Vec::new();
                for node in &nodes {
                    writes.extend(reader.on(block_id, *node, seeded)?);
                }
                if !writes.is_empty() {
                    unseen.push(UnseenWrites {
                        block_id: (*block_id).to_owned(),
                        left_at,
                        created: false,
                        writes,
                    });
                }
            }
        }
        unseen.sort_by(|a, b| a.block_id.cmp(&b.block_id));
        Ok(unseen)
    }

    /// Every node `block_id` has or had here, in the order of `purges`, the live
    /// one last.
    fn nodes_of(&self, block_id: &str, purges: &BTreeMap<String, Vec<Purge>>) -> Vec<TreeID> {
        let purged = purges.get(block_id).into_iter().flatten();
        let purged = purged.map(|purge| purge.node);
        purged.chain(self.node_for(block_id)).collect()
    }

    /// What this device wrote on each of `block_ids` that the purge of the
    /// block from this doc had not seen, for each node it has had here, the one
    /// purged first at the front. Text answers as both devices left it. A copy
    /// [`Self::dropped_copies`] names is left out. The doc `had` a purge
    /// before the import that took the blocks: what that one missed was named
    /// then.
    pub fn unseen_writes(
        &self,
        block_ids: &HashSet<&str>,
        had: &VersionVector,
    ) -> Result<Vec<UnseenWrites>, AppError> {
        let own = self.doc.peer_id();
        let mut by_cut: BTreeMap<ID, Vec<(String, Purge, Option<i64>)>> = BTreeMap::new();
        let all = self.purges(block_ids);
        for (block_id, purges) in &all {
            let Some(last) = purges.last() else { continue };
            let gone = self.left_at(last.top).is_none();
            let last = last.op;
            for purge in purges {
                if self.drops(purge, had) {
                    continue;
                }
                let left_at = self.left_at(purge.top).filter(|_| !gone);
                let cut = if had.includes_id(purge.op) {
                    last
                } else {
                    purge.op
                };
                let purged = (block_id.clone(), *purge, left_at);
                by_cut.entry(cut).or_default().push(purged);
            }
        }
        for (block_id, purge, left_at) in self.taken_off_before(block_ids, had)? {
            let cut = by_cut.entry(purge.op).or_default();
            cut.push((block_id, purge, Some(left_at)));
        }
        let mut unseen = Vec::new();
        for (cut, purged) in by_cut {
            let ops = self.own_ops_seen_by(cut)..self.own_ops_before(cut);
            if ops.is_empty() {
                continue;
            }
            let seen = ops.start;
            let then = Some(Frontiers::from_id(cut));
            let mut whole = OwnWrites::since(self, ops, then.clone());
            let mut readers: BTreeMap<(Counter, Counter), OwnWrites<'_>> = BTreeMap::new();
            for (block_id, purge, left_at) in purged {
                let created = purge.node.peer == own && purge.node.counter >= seen;
                let mut writes = Vec::new();
                if created {
                    // Its rows have the rest.
                    writes.extend(self.own_place_in(&self.tree(), purge.node, seen));
                } else {
                    let nodes = self.nodes_of(&block_id, &all);
                    // What an earlier stay lacked goes with the copy that this
                    // device's move made.
                    let stay = whole.stays(&nodes)?.pop();
                    if let Some(stay) = stay.filter(|stay| stay.nodes.contains(&purge.node)) {
                        let reader = readers
                            .entry((stay.ops.start, stay.ops.end))
                            .or_insert_with(|| OwnWrites::since(self, stay.ops, then.clone()));
                        let seeded = reader.last_seed(&nodes);
                        writes.extend(reader.on(&block_id, purge.node, seeded)?);
                    }
                }
                if created || !writes.is_empty() {
                    unseen.push(UnseenWrites {
                        block_id,
                        left_at,
                        created,
                        writes,
                    });
                }
            }
        }
        unseen.sort_by(|a, b| (&a.block_id, a.left_at).cmp(&(&b.block_id, b.left_at)));
        Ok(unseen)
    }

    /// An import after which the doc no longer has just the ops it `had` brought
    /// a block moved here from another space, or took one away for good.
    pub(super) fn a_block_came_or_went(&self, had: &VersionVector) -> bool {
        let latest = self.doc.oplog_vv();
        latest.iter().any(|(peer, end)| {
            let start = had.get(peer).copied().unwrap_or(0);
            let news = self
                .doc
                .export_json_in_id_span(IdSpan::new(*peer, start, *end));
            let mut ops = news.iter().flat_map(|change| &change.ops);
            start < *end
                && ops.any(|op| match &op.content {
                    JsonOpContent::Map(JsonMapOp::Insert { key, .. }) => key == FIELD_MOVED_AT,
                    JsonOpContent::Tree(JsonTreeOp::Delete { .. }) => true,
                    _ => false,
                })
        })
    }

    /// Put back what a device that left this doc took from the copy another one
    /// made here meanwhile, once an import brings the two together: its purge
    /// emptied the block's maps, and the copies share them. Both devices do so,
    /// and at once: what is on record for the block goes on top. A device that
    /// has written since it had the copy has done it, and what is not there
    /// then was removed. The doc `had` its ops before the import.
    pub(super) fn put_back_what_a_purge_hid(
        &mut self,
        had: &VersionVector,
    ) -> Result<(), AppError> {
        let own = self.doc.peer_id();
        let latest = self.doc.oplog_vv();
        let last = |peer: PeerID| Some(ID::new(peer, latest.get(&peer)?.checked_sub(1)?));
        let seen_by = |op: ID| self.doc.frontiers_to_vv(&Frontiers::from_id(op));
        let mut copies: BTreeMap<PeerID, Vec<(String, ID)>> = BTreeMap::new();
        for (block_id, node) in &self.index {
            if self.node_i64(*node, FIELD_MOVED_AT).is_some() {
                let made = (block_id.clone(), ID::new(node.peer, node.counter));
                copies.entry(node.peer).or_default().push(made);
            }
        }
        let ids = copies.values().flatten().map(|(id, _)| id.as_str());
        let purges = self.purges(&ids.collect());
        let mut hidden = Vec::new();
        for (maker, copies) in copies {
            let Some(made_last) = last(maker) else {
                continue;
            };
            let Some(maker_saw) = seen_by(made_last) else {
                continue;
            };
            // The two filters on what is news only save the fork: most imports
            // of a moved page bring nothing that was hidden.
            let mut concerned: BTreeSet<&str> = BTreeSet::new();
            for other in latest.keys().copied() {
                if other == maker || (other != own && maker != own) {
                    continue;
                }
                let Some(wrote_last) = last(other).filter(|op| !maker_saw.includes_id(*op)) else {
                    continue;
                };
                let Some(other_saw) = seen_by(wrote_last) else {
                    continue;
                };
                let hid = |block_id: &str, made: ID| {
                    let purged = purges.get(block_id).into_iter().flatten();
                    let purged = purged.filter(|purge| purge.op.peer == other);
                    purged
                        .filter(|purge| !had.includes_id(made) || !had.includes_id(purge.op))
                        .any(|purge| !maker_saw.includes_id(purge.op))
                };
                let apart = copies
                    .iter()
                    .filter(|(id, made)| !other_saw.includes_id(*made) && hid(id, *made));
                concerned.extend(apart.map(|(block_id, _)| block_id.as_str()));
            }
            if concerned.is_empty() {
                continue;
            }
            let theirs = Self {
                doc: fork_at(&self.doc, &Frontiers::from_id(made_last))?,
                index: HashMap::new(),
                pending_parent: HashMap::new(),
            };
            for block_id in concerned {
                let writes = self.lacking(&theirs, block_id)?;
                hidden.extend(writes.into_iter().map(|w| (block_id.to_owned(), w)));
            }
        }
        for (block_id, write) in hidden {
            self.apply_block_write(&block_id, &write)?;
        }
        Ok(())
    }

    /// The properties, tags, aliases and files `theirs` has on `block_id` that
    /// are not here.
    fn lacking(&self, theirs: &Self, block_id: &str) -> Result<Vec<BlockWrite>, AppError> {
        let mut writes = Vec::new();
        let here = self.read_all_properties_typed(block_id)?;
        for (key, value) in theirs.read_all_properties_typed(block_id)? {
            if !here.iter().any(|(held, _)| *held == key) {
                let value = Some(value);
                writes.push(BlockWrite::Property { key, value });
            }
        }
        let tags = self.read_tags(block_id)?;
        let on = theirs.read_tags(block_id)?.into_iter();
        let on = on.filter(|id| !tags.contains(id));
        writes.extend(on.map(|id| BlockWrite::Tag { id, on: true }));
        let aliases = self.read_page_aliases(block_id)?.unwrap_or_default();
        let on = theirs.read_page_aliases(block_id)?.unwrap_or_default();
        let on = on.into_iter().filter(|alias| !aliases.contains(alias));
        writes.extend(on.map(|alias| BlockWrite::Alias { alias, on: true }));
        let files = self.read_attachments(block_id)?.unwrap_or_default();
        let there = |id: &str| {
            let live = |file: &&EngineAttachment| file.deleted_at.is_none();
            files.iter().filter(live).any(|f| f.attachment_id == id)
        };
        for file in theirs.read_attachments(block_id)?.unwrap_or_default() {
            if file.deleted_at.is_none() && !there(&file.attachment_id) {
                writes.push(BlockWrite::File {
                    id: file.attachment_id,
                    fields: file.fields,
                    deleted_at: None,
                });
            }
        }
        Ok(writes)
    }

    /// The blocks another device's move brought here in an import, before which
    /// the doc `had` its ops, while this device had them here already: two
    /// moves to this space that had not seen each other.
    pub(super) fn moved_here_too(&self, had: &VersionVector) -> BTreeSet<String> {
        let brought = self.brought_by_a_move(had).into_iter();
        brought.map(|(block_id, ..)| block_id).collect()
    }

    /// Each block, its new node and the time of the move that brought it, for
    /// [`Self::moved_here_too`].
    fn brought_by_a_move(&self, had: &VersionVector) -> Vec<(String, TreeID, i64)> {
        let made = |node: &TreeID| ID::new(node.peer, node.counter);
        let brought = |node: TreeID| {
            if had.includes_id(made(&node)) {
                return None;
            }
            let at = self.node_i64(node, FIELD_MOVED_AT)?;
            Some((self.block_id_of(node)?, node, at))
        };
        self.tree()
            .nodes()
            .into_iter()
            .filter_map(brought)
            .collect()
    }

    /// Those of `block_ids` that both this device and another moved to this
    /// space, as copies the move that brought the other one had not seen all
    /// of. The later of the two moves is no matter: both copies are one now,
    /// and each device adds what the other's lacks.
    pub fn merged_copies(
        &self,
        block_ids: &HashSet<&str>,
        had: &VersionVector,
    ) -> Vec<DroppedCopy> {
        let mut brought = self.brought_by_a_move(had);
        brought.retain(|(block_id, ..)| block_ids.contains(block_id.as_str()));
        if brought.is_empty() {
            return Vec::new();
        }
        let mut here: HashMap<String, TreeID> = HashMap::new();
        for node in self.tree().nodes() {
            if had.includes_id(ID::new(node.peer, node.counter))
                && let Some(block_id) = self.block_id_of(node)
                && self.lives_or_was_merged(node)
            {
                here.insert(block_id, node);
            }
        }
        let mut copies: BTreeMap<(PeerID, i64, bool), DroppedCopy> = BTreeMap::new();
        for (block_id, node, at) in brought {
            let Some(old) = here.get(&block_id) else {
                continue;
            };
            let moved_here = old.peer == self.doc.peer_id();
            let left_at = self.node_i64(*old, FIELD_MOVED_AT).unwrap_or(at).max(at);
            let copy = copies
                .entry((node.peer, at, moved_here))
                .or_insert_with(|| DroppedCopy {
                    blocks: Vec::new(),
                    left_at,
                    saw: self.what_the_move_saw(at).unwrap_or_default(),
                    moved_here,
                    until: Some(had.get(&self.doc.peer_id()).copied().unwrap_or(0)),
                });
            copy.blocks.push(block_id);
        }
        copies.into_values().collect()
    }

    /// `node` is in the doc, or was until it was merged into another.
    fn lives_or_was_merged(&self, node: TreeID) -> bool {
        self.was_merged(node) || matches!(self.tree().is_node_deleted(&node), Ok(false))
    }

    /// The blocks this device had put elsewhere by the time an import, before
    /// which the doc `had` its ops, brought the news that their page left.
    pub(super) fn put_elsewhere(&self, had: &VersionVector) -> BTreeSet<String> {
        let mut from = self.own_ops();
        for (_, op) in self.pages_that_left(had) {
            from = from.min(self.own_ops_seen_by(op));
        }
        let own = self.doc.peer_id();
        let until = had.get(&own).copied().unwrap_or(0);
        let mut blocks = BTreeSet::new();
        if from >= until {
            return blocks;
        }
        let span = IdSpan::new(own, from, until);
        for change in self.doc.export_json_in_id_span(span) {
            for op in change.ops {
                let JsonOpContent::Tree(JsonTreeOp::Move { target, .. }) = op.content else {
                    continue;
                };
                let block_id = self.block_id_of(target);
                blocks.extend(block_id.into_iter().flat_map(|id| self.subtree_ids(&id)));
            }
        }
        blocks
    }

    /// The top nodes of the pages that another device's move took from this
    /// doc, each with that purge, short of the ones the doc `had`.
    fn pages_that_left(&self, had: &VersionVector) -> Vec<(TreeID, ID)> {
        let tree = self.tree();
        let left = |node: TreeID| {
            let op = tree.get_last_move_id(&node)?;
            let gone = tree.parent(node) == Some(TreeParentId::Deleted);
            let news = gone && !had.includes_id(op);
            (news && self.left_at(node).is_some()).then_some((node, op))
        };
        tree.nodes().into_iter().filter_map(left).collect()
    }

    /// Those of `block_ids` a move took along with their page as the moving
    /// device had it, while this device had put them elsewhere: that purge
    /// left their node alone. A later one that took it knew what that move had
    /// not carried.
    fn taken_off_before(
        &self,
        block_ids: &HashSet<&str>,
        had: &VersionVector,
    ) -> Result<Vec<(String, Purge, i64)>, AppError> {
        let mut taken = Vec::new();
        let tree = self.tree();
        let mut nodes: Vec<(String, TreeID)> = Vec::new();
        for node in tree.nodes() {
            if had.includes_id(ID::new(node.peer, node.counter))
                && let Some(block_id) = self.block_id_of(node)
                && block_ids.contains(block_id.as_str())
            {
                nodes.push((block_id, node));
            }
        }
        if nodes.is_empty() {
            return Ok(taken);
        }
        for (top, op) in self.pages_that_left(had) {
            let (Some(left_at), Some(lamport)) = (self.left_at(top), self.lamport_of(op)) else {
                continue;
            };
            let theirs = fork_at(&self.doc, &Frontiers::from_id(op))?;
            let theirs = theirs.get_tree(super::BLOCKS_TREE_ROOT);
            for (block_id, node) in &nodes {
                if top_in(&theirs, *node) == top && self.top_of(*node) != top {
                    let node = *node;
                    let purge = Purge {
                        lamport,
                        op,
                        node,
                        top,
                    };
                    taken.push((block_id.clone(), purge, left_at));
                }
            }
        }
        Ok(taken)
    }

    /// What this device wrote on the live node of each of `block_ids` since it
    /// has it, or since its own move put it here, as far as it still stands.
    pub fn own_writes(
        &self,
        block_ids: &[&str],
    ) -> Result<HashMap<String, Vec<BlockWrite>>, AppError> {
        // One reader for the nodes a move seeded: they came together.
        let mut readers: BTreeMap<Counter, OwnWrites<'_>> = BTreeMap::new();
        let mut own = HashMap::new();
        for block_id in block_ids {
            let Some(node) = self.node_for(block_id) else {
                continue;
            };
            let before = self.own_ops_before(ID::new(node.peer, node.counter));
            let reader = readers
                .entry(before)
                .or_insert_with(|| OwnWrites::standing(self, before));
            let seeded = reader.seeded(node);
            own.insert((*block_id).to_owned(), reader.on(block_id, node, seeded)?);
        }
        Ok(own)
    }

    /// The blocks under each of `block_ids` on its purged node, parents first,
    /// themselves included, short of those the purging device took from its own
    /// tree. A block another device wrote there may never have been live here.
    pub fn purged_subtrees(
        &self,
        block_ids: &HashSet<&str>,
    ) -> Result<Vec<(String, TreeID)>, AppError> {
        let tree = self.tree();
        let mut found = Vec::new();
        let mut known = HashSet::new();
        let mut at_purge: BTreeMap<ID, LoroDoc> = BTreeMap::new();
        let purges = self.purges(block_ids);
        for purge in purges.values().filter_map(|purges| purges.last()) {
            if let std::collections::btree_map::Entry::Vacant(entry) = at_purge.entry(purge.op) {
                entry.insert(fork_at(&self.doc, &Frontiers::from_id(purge.op))?);
            }
            let theirs = at_purge[&purge.op].get_tree(super::BLOCKS_TREE_ROOT);
            let mut pending = std::collections::VecDeque::from([purge.node]);
            while let Some(node) = pending.pop_front() {
                if !known.insert(node) {
                    continue;
                }
                let taken = matches!(theirs.is_node_deleted(&node), Ok(true));
                if let Some(block_id) = self.block_id_of(node).filter(|_| !taken) {
                    found.push((block_id, node));
                }
                pending.extend(tree.children(TreeParentId::Node(node)).unwrap_or_default());
            }
        }
        Ok(found)
    }

    /// Run `read` with each of `nodes`, purged from the doc, answering for its
    /// block, as a live node does.
    pub fn reading_purged<T>(
        &mut self,
        nodes: &[(String, TreeID)],
        read: impl FnOnce(&mut Self) -> T,
    ) -> T {
        let index = self.index.clone();
        for (block_id, node) in nodes {
            self.index.entry(block_id.clone()).or_insert(*node);
        }
        let out = read(self);
        self.index = index;
        out
    }

    /// `block_id` and the blocks under it.
    pub fn subtree_ids(&self, block_id: &str) -> Vec<String> {
        self.node_for(block_id)
            .map(|node| self.collect_subtree_block_ids(node))
            .unwrap_or_default()
    }

    /// Every node each of `block_ids` has or had in this doc.
    pub fn node_traces(&self, block_ids: &HashSet<&str>) -> Vec<NodeTrace> {
        let tree = self.tree();
        let mut traces = Vec::new();
        for node in tree.nodes() {
            let Some(block_id) = self.block_id_of(node) else {
                continue;
            };
            if !block_ids.contains(block_id.as_str()) {
                continue;
            }
            let purged = matches!(tree.is_node_deleted(&node), Ok(true)).then(|| {
                let top = self.top_of(node);
                (self.block_id_of(top).unwrap_or_default(), self.left_at(top))
            });
            traces.push(NodeTrace {
                block_id,
                node,
                moved_at: self.node_i64(node, FIELD_MOVED_AT),
                purged,
            });
        }
        traces
    }

    /// A device purged `node` for good where it is: its delete had seen it
    /// there, and no mark of a page leaving. Another device's move can have
    /// taken the same page, which then shows the mark of that one.
    pub fn purged_for_good(&self, node: TreeID) -> bool {
        let tree = self.tree();
        let had = |op| self.doc.frontiers_to_vv(&Frontiers::from_id(op));
        let path: Vec<TreeID> = self.path_of(node).collect();
        let Some(placed) = tree.get_last_move_id(&node).and_then(had) else {
            return false;
        };
        let (mut deletes, mut marks) = (Vec::new(), Vec::new());
        // Such a delete comes after what put the node there.
        for (peer, end) in self.doc.oplog_vv().iter() {
            let span = IdSpan::new(*peer, placed.get(peer).copied().unwrap_or(0), *end);
            let changes = self.doc.export_json_in_id_span(span);
            for op in changes.into_iter().flat_map(|change| change.ops) {
                let id = ID::new(*peer, op.counter);
                match op.content {
                    JsonOpContent::Tree(JsonTreeOp::Delete { target }) => {
                        deletes.push((id, target));
                    }
                    JsonOpContent::Map(JsonMapOp::Insert { key, .. }) if key == FIELD_LEFT_AT => {
                        marks.push((id, op.container));
                    }
                    _ => {}
                }
            }
        }
        deletes.into_iter().any(|(op, target)| {
            let (Some(depth), Some(had), Ok(meta)) = (
                path.iter().position(|above| *above == target),
                had(op),
                tree.get_meta(target),
            ) else {
                return false;
            };
            let on = meta.id();
            let marked = marks
                .iter()
                .any(|(mark, of)| *of == on && had.includes_id(*mark));
            let mut below = path[..depth].iter();
            !marked
                && below.all(|node| {
                    tree.get_last_move_id(node)
                        .is_some_and(|put| had.includes_id(put))
                })
        })
    }

    /// Write `write` onto the live node of `block_id`. A `Place` goes through
    /// [`Self::place_after`].
    pub fn apply_block_write(
        &mut self,
        block_id: &str,
        write: &BlockWrite,
    ) -> Result<(), AppError> {
        match write {
            BlockWrite::Text(text) => self.apply_edit_via_diff_splice(block_id, text),
            BlockWrite::Property { key, value } => match value {
                Some(value) => self.apply_set_property_typed(block_id, key, value),
                None => self.apply_delete_property(block_id, key),
            },
            BlockWrite::Tag { id, on: true } => self.apply_add_tag(block_id, id),
            BlockWrite::Tag { id, on: false } => self.apply_remove_tag(block_id, id),
            BlockWrite::File {
                id,
                fields,
                deleted_at,
            } => match deleted_at {
                None => self.apply_add_attachment(block_id, id, fields),
                Some(at) => self.apply_delete_attachment(block_id, id, *at),
            },
            BlockWrite::Alias { alias, on: true } => self.apply_add_page_alias(block_id, alias),
            BlockWrite::Alias { alias, on: false } => self.apply_remove_page_alias(block_id, alias),
            BlockWrite::Deleted(Some(at)) => self.apply_delete_block(block_id, &at.to_string()),
            BlockWrite::Deleted(None) => self.apply_restore_block(block_id),
            BlockWrite::Place { parent, after } => self.place_after(block_id, parent, after),
        }
    }

    /// Put `block_id` under `parent`, right behind the first of `after` that
    /// is there, or first when none is. No op when it is there already.
    pub fn place_after(
        &mut self,
        block_id: &str,
        parent: &str,
        after: &[String],
    ) -> Result<(), AppError> {
        let (Some(node), Some(under)) = (self.node_for(block_id), self.node_for(parent)) else {
            return Ok(());
        };
        let tree = self.tree();
        let under = TreeParentId::Node(under);
        let siblings = tree.children(under).unwrap_or_default();
        let at = siblings.iter().position(|sibling| *sibling == node);
        let others: Vec<TreeID> = siblings.into_iter().filter(|s| *s != node).collect();
        let slot = after
            .iter()
            .filter_map(|id| self.node_for(id))
            .find_map(|before| others.iter().position(|sibling| *sibling == before))
            .map_or(0, |before| before + 1);
        if at == Some(slot) {
            return Ok(());
        }
        self.move_block_impl(block_id, node, Some(under), slot)
    }

    /// The purge that took `node` was its page leaving for another space.
    pub(super) fn left_for_another_space(&self, node: TreeID) -> bool {
        self.left_at(self.top_of(node)).is_some()
    }

    fn left_at(&self, node: TreeID) -> Option<i64> {
        left_at(&self.tree(), node)
    }

    fn left_saw(&self, node: TreeID) -> Option<MoveSaw> {
        read_saw(&self.tree().get_meta(node).ok()?, FIELD_LEFT_SAW)
    }

    fn node_i64(&self, node: TreeID, field: &str) -> Option<i64> {
        read_i64(&self.tree().get_meta(node).ok()?, field).ok()
    }

    fn block_id_of(&self, node: TreeID) -> Option<String> {
        read_string(&self.tree().get_meta(node).ok()?, FIELD_BLOCK_ID).ok()
    }

    /// `node` and the nodes above it.
    fn path_of(&self, node: TreeID) -> impl Iterator<Item = TreeID> + use<> {
        path_in(self.tree(), node)
    }

    /// The node at the top of `node`'s chain: the deleted one, for a purged
    /// node.
    fn top_of(&self, node: TreeID) -> TreeID {
        self.path_of(node).last().unwrap_or(node)
    }

    /// How many ops this device has written in this doc.
    fn own_ops(&self) -> Counter {
        let own = self.doc.peer_id();
        self.doc.oplog_vv().get(&own).copied().unwrap_or(0)
    }

    /// The move by another device that put `node` under `top`, where this
    /// device's own `purge` of `top` had not seen it: that one took the block
    /// from the page this device had it on.
    fn brought_under(&self, node: TreeID, top: TreeID, purge: ID) -> Option<ID> {
        let own = self.doc.peer_id();
        if purge.peer != own {
            return None;
        }
        let had = self.doc.frontiers_to_vv(&Frontiers::from_id(purge))?;
        let tree = self.tree();
        let unseen_drag = |node: TreeID| {
            let op = tree.get_last_move_id(&node)?;
            (op.peer != own && !had.includes_id(op)).then_some(op)
        };
        let below = self.path_of(node).take_while(|node| *node != top);
        below
            .filter_map(|node| unseen_drag(node).or_else(|| self.voided_by(node, unseen_drag)))
            .max_by_key(|op| self.lamport_of(*op))
    }

    /// The `unseen_drag` that put a block under `node` which this device had
    /// put `node` under: its own drag, the later one, counts for nothing.
    fn voided_by(&self, node: TreeID, unseen_drag: impl Fn(TreeID) -> Option<ID>) -> Option<ID> {
        let tree = self.tree();
        let mut pending = tree.children(TreeParentId::Node(node)).unwrap_or_default();
        while let Some(under) = pending.pop() {
            if let Some(op) = unseen_drag(under) {
                let unseen = self.own_ops_seen_by(op)..self.own_ops();
                let span = IdSpan::new(self.doc.peer_id(), unseen.start, unseen.end);
                let changes = self.doc.export_json_in_id_span(span);
                let mut ops = changes.iter().flat_map(|change| &change.ops);
                if ops.any(|op| matches!(op.content, JsonOpContent::Tree(JsonTreeOp::Move { target, .. }) if target == node))
                {
                    return Some(op);
                }
            }
            pending.extend(tree.children(TreeParentId::Node(under)).unwrap_or_default());
        }
        None
    }

    fn lamport_of(&self, op: ID) -> Option<Lamport> {
        let change = self.doc.get_change(op)?;
        let after = Lamport::try_from(op.counter - change.id.counter).ok()?;
        Some(change.lamport + after)
    }

    /// How many of them came before this device had `op`. An import writes on
    /// what it brought: it merges twins.
    fn own_ops_before(&self, op: ID) -> Counter {
        let own = self.doc.peer_id();
        if op.peer == own {
            return op.counter;
        }
        let mut until = self.own_ops();
        while until > 0
            && let Some(change) = self.doc.get_change(ID::new(own, until - 1))
        {
            let had = self.doc.frontiers_to_vv(&Frontiers::from_id(change.id));
            if !had.is_some_and(|had| had.includes_id(op)) {
                break;
            }
            until = change.id.counter;
        }
        until
    }

    /// How many of them the device that wrote `op` had seen.
    fn own_ops_seen_by(&self, op: ID) -> Counter {
        let own = self.doc.peer_id();
        self.doc
            .frontiers_to_vv(&Frontiers::from_id(op))
            .and_then(|vv| vv.get(&own).copied())
            .unwrap_or(0)
    }

    /// The deletes that took the nodes of each of `block_ids` from this doc,
    /// in order. A node merged into another did not end the block: it goes
    /// before the rest.
    fn purges(&self, block_ids: &HashSet<&str>) -> BTreeMap<String, Vec<Purge>> {
        let tree = self.tree();
        let mut purges: BTreeMap<String, Vec<Purge>> = BTreeMap::new();
        for node in tree.nodes() {
            if !matches!(tree.is_node_deleted(&node), Ok(true)) {
                continue;
            }
            let Some(block_id) = self.block_id_of(node) else {
                continue;
            };
            if !block_ids.contains(block_id.as_str()) {
                continue;
            }
            let top = self.top_of(node);
            let Some(op) = tree.get_last_move_id(&top) else {
                continue;
            };
            let op = self.brought_under(node, top, op).unwrap_or(op);
            let made = self.lamport_of(ID::new(node.peer, node.counter));
            let Some(lamport) = self.lamport_of(op).max(made) else {
                continue;
            };
            purges.entry(block_id).or_default().push(Purge {
                lamport,
                op,
                node,
                top,
            });
        }
        for purges in purges.values_mut() {
            purges.sort_by_cached_key(|purge| {
                let ended = !self.was_merged(purge.node);
                (ended, purge.lamport, purge.op, purge.node)
            });
        }
        purges
    }

    fn was_merged(&self, node: TreeID) -> bool {
        let meta = self.tree().get_meta(node);
        meta.is_ok_and(|meta| meta.get(FIELD_MERGED).is_some())
    }

    /// Where this device put `node`, when its op number `since` or a later one
    /// is the last that placed it.
    fn own_place_in(&self, tree: &LoroTree, node: TreeID, since: Counter) -> Option<BlockWrite> {
        let placed_here = tree
            .get_last_move_id(&node)
            .is_some_and(|op| op.peer == self.doc.peer_id() && op.counter >= since);
        let (true, Some(TreeParentId::Node(mut under))) = (placed_here, tree.parent(node)) else {
            return None;
        };
        // Another device had put `under` below `node`: that drag stands, and
        // the block is where it was.
        let now = self.tree();
        let tree = if self.path_of(under).any(|above| above == node) {
            let Some(TreeParentId::Node(was)) = now.parent(node) else {
                return None;
            };
            under = was;
            &now
        } else {
            tree
        };
        let siblings = tree.children(TreeParentId::Node(under)).unwrap_or_default();
        let before = siblings.iter().take_while(|sibling| **sibling != node);
        let mut after: Vec<String> = before.filter_map(|s| self.block_id_of(*s)).collect();
        after.reverse();
        self.block_id_of(under)
            .map(|parent| BlockWrite::Place { parent, after })
    }
}

/// A time a block was in the doc.
struct Stay {
    /// This device's ops from when it had the block to the end.
    ops: Range<Counter>,
    /// When, if a move of this device ended it. Another device's later move of
    /// the same page has its own time on the node by now.
    left_at: Option<i64>,
    nodes: Vec<TreeID>,
}

/// Reads this device's writes from the op number it was made with on.
struct OwnWrites<'a> {
    engine: &'a LoroEngine,
    /// This device's ops it reads.
    ops: Range<Counter>,
    touched: Touched,
    /// The doc as of the last of them: a purge hides a block's
    /// property, tag, file and alias maps. Forked when a map is asked for.
    own: Option<LoroDoc>,
    /// The doc as the other device had it, for the id of a tag taken off
    /// since.
    then: Option<Frontiers>,
    then_doc: Option<LoroDoc>,
    /// Leave out what another device has written over.
    standing: bool,
}

impl<'a> OwnWrites<'a> {
    fn since(engine: &'a LoroEngine, ops: Range<Counter>, then: Option<Frontiers>) -> Self {
        let own = engine.doc.peer_id();
        let mut touched = Touched::default();
        let span = IdSpan::new(own, ops.start, ops.end);
        // A merge marks the twin, moves what is under it, and deletes it.
        let mut merging = false;
        for change in engine.doc.export_json_in_id_span(span) {
            for op in change.ops {
                match op.content {
                    JsonOpContent::Map(
                        JsonMapOp::Insert { key, .. } | JsonMapOp::Delete { key },
                    ) => {
                        merging |= key == FIELD_MERGED;
                        let keys = touched.keys.entry(op.container).or_default();
                        keys.insert(key, op.counter);
                    }
                    JsonOpContent::Text(_) => {
                        touched.texts.insert(op.container, op.counter);
                    }
                    JsonOpContent::Tree(JsonTreeOp::Delete { .. }) => merging = false,
                    JsonOpContent::Tree(JsonTreeOp::Move { .. }) if merging => {
                        touched.by_merges.insert(op.counter);
                    }
                    _ => {}
                }
            }
        }
        Self {
            engine,
            ops,
            touched,
            own: None,
            then,
            then_doc: None,
            standing: false,
        }
    }

    /// Reads them off the doc as it is. The maps are kept by block, so a write
    /// on a node purged since can be in the one its live node has.
    fn standing(engine: &'a LoroEngine, from: Counter) -> Self {
        Self {
            own: Some(engine.doc.clone()),
            standing: true,
            ..Self::since(engine, from..engine.own_ops(), None)
        }
    }

    /// The times one block, which had `nodes`, was here within the ops it
    /// reads: a purge of this device ends one, and the next begins when this
    /// device has the block again, after what that purge took from the block's
    /// maps. Read as of the last op: another device's purge can hide one since.
    fn stays(&mut self, nodes: &[TreeID]) -> Result<Vec<Stay>, AppError> {
        let tree = self.own_doc()?.get_tree(super::BLOCKS_TREE_ROOT);
        let engine = self.engine;
        let own = engine.doc.peer_id();
        let mut purges: BTreeMap<Counter, (TreeID, Vec<TreeID>)> = BTreeMap::new();
        let mut here = Vec::new();
        for node in nodes {
            let merged = engine.was_merged(*node);
            let top = top_in(&tree, *node);
            let purge = tree.get_last_move_id(&top).filter(|op| {
                let gone = tree.parent(top) == Some(TreeParentId::Deleted);
                !merged && gone && op.peer == own && self.ops.contains(&op.counter)
            });
            match purge {
                Some(op) => {
                    let (_, ended) = purges.entry(op.counter).or_insert((top, Vec::new()));
                    ended.push(*node);
                }
                None => here.push(*node),
            }
        }
        let mut start = self.ops.start;
        let mut stays = Vec::new();
        let ended = purges
            .into_iter()
            .map(|(purge, (top, nodes))| (purge, left_at(&tree, top), nodes));
        for (end, left_at, nodes) in ended.chain([(self.ops.end, None, here)]) {
            if start > self.ops.start {
                let had = |node: &TreeID| engine.own_ops_before(ID::new(node.peer, node.counter));
                start = nodes.iter().map(had).min().unwrap_or(end).max(start);
            }
            stays.push(Stay {
                ops: start..end,
                left_at,
                nodes,
            });
            start = end;
        }
        Ok(stays)
    }

    /// The op that ended the last seed this device made of any of `nodes`.
    fn last_seed(&self, nodes: &[TreeID]) -> Option<Counter> {
        nodes.iter().filter_map(|node| self.seeded(*node)).max()
    }

    /// The op that ended this device's seed of `node`, for one its move made.
    fn seeded(&self, node: TreeID) -> Option<Counter> {
        let meta = self.engine.tree().get_meta(node).ok()?;
        self.touched.key(&meta.id(), FIELD_MOVED_AT)
    }

    /// What it wrote on `node` of `block_id` after its op `seeded`.
    fn on(
        &mut self,
        block_id: &str,
        node: TreeID,
        seeded: Option<Counter>,
    ) -> Result<Vec<BlockWrite>, AppError> {
        let mut writes = Vec::new();
        let meta = self
            .engine
            .tree()
            .get_meta(node)
            .map_err(|e| AppError::validation(format!("loro: writes on {block_id}: {e}")))?;
        let from = seeded.map_or(self.ops.start, |op| self.ops.start.max(op));
        if from >= self.ops.end {
            return Ok(writes);
        }
        // Another device's move of the node, its delete included, hides ours.
        let tree = self.own_doc()?.get_tree(super::BLOCKS_TREE_ROOT);
        // Seeded with its page it is where the page had it; alone, where this
        // device had dragged it.
        let alone = match tree.parent(node) {
            Some(TreeParentId::Node(under)) => {
                self.engine.node_i64(under, FIELD_MOVED_AT)
                    != self.engine.node_i64(node, FIELD_MOVED_AT)
            }
            _ => false,
        };
        let placed = if alone { self.ops.start } else { from };
        let by_merge = tree
            .get_last_move_id(&node)
            .is_some_and(|op| self.touched.by_merges.contains(&op.counter));
        if !by_merge {
            writes.extend(self.engine.own_place_in(&tree, node, placed));
        }
        let since = |op: Option<Counter>| op.is_some_and(|op| op >= from);
        let text = meta
            .get(FIELD_CONTENT)
            .and_then(|v| v.into_container().ok());
        if text.is_some_and(|text| since(self.touched.texts.get(&text.id()).copied())) {
            writes.push(BlockWrite::Text(read_text(&meta, FIELD_CONTENT)?));
        }
        if since(self.touched.key(&meta.id(), FIELD_DELETED_AT)) {
            let deleted_at = read_deleted_at_meta(&meta, block_id)?;
            writes.push(BlockWrite::Deleted(
                deleted_at.map(|at| parse_ms(&at)).transpose()?,
            ));
        }
        if let Some((map, keys)) = self.touched_map(BLOCK_PROPERTIES_ROOT, block_id, from)? {
            for key in keys {
                let value = map.get(&key).and_then(|v| v.into_value().ok());
                let value = value.map(PropertyValue::from_loro).transpose()?;
                writes.push(BlockWrite::Property { key, value });
            }
        }
        if let Some((map, keys)) = self.touched_map(BLOCK_TAGS_ROOT, block_id, from)? {
            writes.extend(self.tags(block_id, &map, keys)?);
        }
        if let Some((map, keys)) = self.touched_map(PAGE_ALIASES_ROOT, block_id, from)? {
            for key in keys {
                let alias = read_string(&map, &key).ok();
                let on = alias.is_some();
                let alias = alias.unwrap_or(key);
                writes.push(BlockWrite::Alias { alias, on });
            }
        }
        writes.extend(self.files(block_id, from)?);
        Ok(writes)
    }

    /// What `keys` of `block_id`'s tag map hold now.
    fn tags(
        &mut self,
        block_id: &str,
        map: &LoroMap,
        keys: BTreeSet<String>,
    ) -> Result<Vec<BlockWrite>, AppError> {
        let (mut off, mut on) = (Vec::new(), Vec::new());
        for key in keys {
            if let Ok(id) = read_string(map, &key) {
                on.push(BlockWrite::Tag { id, on: true });
            } else if let Some(id) = self.tag_then(block_id, map, &key)? {
                off.push(BlockWrite::Tag { id, on: false });
            }
        }
        // A renamed tag is taken off its old name and put under the new.
        off.retain(|gone| !on.iter().any(|tag| tag.same_slot(gone)));
        off.append(&mut on);
        Ok(off)
    }

    /// The attachments of `block_id` written since `from`.
    fn files(&mut self, block_id: &str, from: Counter) -> Result<Vec<BlockWrite>, AppError> {
        let mut writes = Vec::new();
        let Some(files) = self.map(BLOCK_ATTACHMENTS_ROOT, block_id)? else {
            return Ok(writes);
        };
        let mut ids = Vec::new();
        files.for_each(|id, _| ids.push(id.to_owned()));
        for id in ids {
            let Some(entry) = map_in(&files, &id) else {
                continue;
            };
            let written = self.touched.keys.get(&entry.id());
            let last = written.and_then(|keys| keys.values().max().copied());
            let stands = self.stands(&entry, FIELD_CREATED_AT)
                && self.stands(&entry, FIELD_FILENAME)
                && self.stands(&entry, FIELD_DELETED_AT);
            if stands && last.is_some_and(|last| last >= from) {
                let entry = read_entry(&entry, &id)?;
                writes.push(BlockWrite::File {
                    id,
                    fields: entry.fields,
                    deleted_at: entry.deleted_at,
                });
            }
        }
        Ok(writes)
    }

    /// `block_id`'s map under `root` as of the last op it reads.
    fn map(&mut self, root: &str, block_id: &str) -> Result<Option<LoroMap>, AppError> {
        Ok(map_in(&self.own_doc()?.get_map(root), block_id))
    }

    fn own_doc(&mut self) -> Result<&LoroDoc, AppError> {
        if self.own.is_none() {
            let last = ID::new(self.engine.doc.peer_id(), self.ops.end - 1);
            self.own = Some(fork_at(&self.engine.doc, &Frontiers::from_id(last))?);
        }
        self.own
            .as_ref()
            .ok_or_else(|| AppError::validation("loro: this device's doc".to_owned()))
    }

    /// [`Self::map`] and the keys this device wrote in it since `from`, when
    /// it wrote any.
    fn touched_map(
        &mut self,
        root: &str,
        block_id: &str,
        from: Counter,
    ) -> Result<Option<(LoroMap, BTreeSet<String>)>, AppError> {
        let Some(map) = self.map(root, block_id)? else {
            return Ok(None);
        };
        let written = self.touched.keys.get(&map.id()).into_iter().flatten();
        let keys: BTreeSet<String> = written
            .filter(|(key, op)| **op >= from && self.stands(&map, key))
            .map(|(key, _)| key.clone())
            .collect();
        Ok((!keys.is_empty()).then_some((map, keys)))
    }

    fn stands(&self, map: &LoroMap, key: &str) -> bool {
        let editor = map.get_last_editor(key);
        !self.standing || editor.is_none_or(|peer| peer == self.engine.doc.peer_id())
    }

    /// The tag `key` of `map`, `block_id`'s, named before this device took it
    /// off.
    fn tag_then(
        &mut self,
        block_id: &str,
        map: &LoroMap,
        key: &str,
    ) -> Result<Option<String>, AppError> {
        if self.standing {
            let taken_off = self.touched.key(&map.id(), key);
            return taken_off.map_or(Ok(None), |op| self.tag_before(op, block_id, key));
        }
        if self.then_doc.is_none()
            && let Some(then) = &self.then
        {
            self.then_doc = Some(fork_at(&self.engine.doc, then)?);
        }
        let had = self
            .then_doc
            .as_ref()
            .and_then(|doc| map_in(&doc.get_map(BLOCK_TAGS_ROOT), block_id));
        Ok(had.and_then(|map| read_string(&map, key).ok()))
    }

    /// The tag `key` named on `block_id` right before this device's `op`.
    fn tag_before(
        &self,
        op: Counter,
        block_id: &str,
        key: &str,
    ) -> Result<Option<String>, AppError> {
        let doc = &self.engine.doc;
        let id = ID::new(doc.peer_id(), op);
        let before = match doc.get_change(id) {
            Some(change) if change.id == id => change.deps,
            _ => Frontiers::from_id(id.inc(-1)),
        };
        let doc = fork_at(doc, &before)?;
        let tags = map_in(&doc.get_map(BLOCK_TAGS_ROOT), block_id);
        Ok(tags.and_then(|tags| read_string(&tags, key).ok()))
    }
}

fn left_at(tree: &LoroTree, node: TreeID) -> Option<i64> {
    read_i64(&tree.get_meta(node).ok()?, FIELD_LEFT_AT).ok()
}

fn top_in(tree: &LoroTree, node: TreeID) -> TreeID {
    path_in(tree.clone(), node).last().unwrap_or(node)
}

fn path_in(tree: LoroTree, node: TreeID) -> impl Iterator<Item = TreeID> {
    std::iter::successors(Some(node), move |node| match tree.parent(*node) {
        Some(TreeParentId::Node(parent)) => Some(parent),
        _ => None,
    })
}

fn saw_to_loro(saw: MoveSaw) -> LoroValue {
    let saw = saw.into_iter().map(|(id, vv)| (id, LoroValue::from(vv)));
    LoroValue::from(saw.collect::<HashMap<String, LoroValue>>())
}

fn read_saw(meta: &LoroMap, field: &str) -> Option<MoveSaw> {
    let LoroValue::Map(docs) = meta.get(field)?.into_value().ok()? else {
        return None;
    };
    let vv = |value: &LoroValue| match value {
        LoroValue::Binary(vv) => vv.to_vec(),
        _ => Vec::new(),
    };
    Some(docs.iter().map(|(id, v)| (id.clone(), vv(v))).collect())
}

fn fork_at(doc: &LoroDoc, then: &Frontiers) -> Result<LoroDoc, AppError> {
    doc.fork_at(then)
        .map_err(|e| AppError::validation(format!("loro: read the doc as of {then:?}: {e}")))
}

fn map_in(map: &LoroMap, key: &str) -> Option<LoroMap> {
    map.get(key)?.into_container().ok()?.into_map().ok()
}

fn parse_ms(at: &str) -> Result<i64, AppError> {
    at.parse()
        .map_err(|e| AppError::validation(format!("loro: deleted_at {at:?}: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A holds page `P` with the blocks `OLD` and `OTHER`, and page `Q` with
    /// `APART`; B has it all from A.
    fn pair() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        for (id, kind, parent, at) in [
            ("P", "page", None, 0),
            ("OLD", "content", Some("P"), 0),
            ("OTHER", "content", Some("P"), 1),
            ("Q", "page", None, 1),
            ("APART", "content", Some("Q"), 0),
        ] {
            a.apply_create_block_at(id, kind, "as synced", parent, at)
                .unwrap();
        }
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        pull(&a, &mut b);
        (a, b)
    }

    fn pull(from: &LoroEngine, to: &mut LoroEngine) {
        let update = from.export_update_since(&to.version_vector()).unwrap();
        to.import_with_changed_purged_tagscope(&update).unwrap();
    }

    /// `P` leaves for another space at `at`.
    fn leave(engine: &mut LoroEngine, at: i64) {
        engine.mark_left_at("P", at, None).unwrap();
        engine.apply_purge_block("P").unwrap();
    }

    fn unseen(engine: &LoroEngine, ids: &[&str]) -> Vec<UnseenWrites> {
        unseen_since(engine, ids, &VersionVector::default())
    }

    fn unseen_since(engine: &LoroEngine, ids: &[&str], had: &VersionVector) -> Vec<UnseenWrites> {
        engine
            .unseen_writes(&ids.iter().copied().collect(), had)
            .unwrap()
    }

    const ALL: [&str; 6] = ["P", "OLD", "OTHER", "Q", "APART", "NEW"];

    fn wrote(block_id: &str, left_at: Option<i64>, writes: Vec<BlockWrite>) -> UnseenWrites {
        UnseenWrites {
            block_id: block_id.to_owned(),
            left_at,
            created: false,
            writes,
        }
    }

    fn file(name: &str) -> AttachmentFields {
        AttachmentFields {
            filename: name.to_owned(),
            mime_type: "image/png".to_owned(),
            fs_path: name.to_owned(),
            size_bytes: 1,
            created_at: 1,
            content_hash: None,
        }
    }

    fn property(key: &str, value: Option<&str>) -> BlockWrite {
        let value = value.map(|value| PropertyValue::Str(value.to_owned()));
        let key = key.to_owned();
        BlockWrite::Property { key, value }
    }

    fn tag(id: &str, on: bool) -> BlockWrite {
        let id = id.to_owned();
        BlockWrite::Tag { id, on }
    }

    fn put(id: &str, name: &str, deleted_at: Option<i64>) -> BlockWrite {
        BlockWrite::File {
            id: id.to_owned(),
            fields: file(name),
            deleted_at,
        }
    }

    fn alias(alias: &str, on: bool) -> BlockWrite {
        let alias = alias.to_owned();
        BlockWrite::Alias { alias, on }
    }

    fn place(parent: &str, after: &[&str]) -> BlockWrite {
        BlockWrite::Place {
            parent: parent.to_owned(),
            after: after.iter().map(|id| (*id).to_owned()).collect(),
        }
    }

    /// Every kind of write, on a block whose maps both devices knew. A adds a
    /// value beside each, and the ones B left alone are not named.
    #[test]
    fn each_thing_written_here_that_the_move_never_saw_is_named_7775() {
        let (mut a, mut b) = pair();
        for key in ["kept", "changed", "removed"] {
            let value = PropertyValue::Str("as synced".to_owned());
            a.apply_set_property_typed("OLD", key, &value).unwrap();
        }
        a.apply_add_tag("OLD", "T-KEPT").unwrap();
        a.apply_add_tag("OLD", "T-GONE").unwrap();
        a.apply_add_attachment("OLD", "F-KEPT", &file("kept.png"))
            .unwrap();
        a.apply_add_attachment("OLD", "F-GONE", &file("gone.png"))
            .unwrap();
        a.apply_add_page_alias("P", "Known").unwrap();
        pull(&a, &mut b);

        b.apply_edit_via_diff_splice("OLD", "edited on B").unwrap();
        for (key, value) in [("changed", "by B"), ("new", "by B")] {
            let value = PropertyValue::Str(value.to_owned());
            b.apply_set_property_typed("OLD", key, &value).unwrap();
        }
        b.apply_delete_property("OLD", "removed").unwrap();
        b.apply_add_tag("OLD", "T-NEW").unwrap();
        b.apply_remove_tag("OLD", "T-GONE").unwrap();
        b.apply_add_attachment("OLD", "F-NEW", &file("new.png"))
            .unwrap();
        b.apply_delete_attachment("OLD", "F-GONE", 7).unwrap();
        b.apply_delete_block("OLD", "8").unwrap();
        b.apply_add_page_alias("P", "Added").unwrap();
        b.apply_remove_page_alias("P", "Known").unwrap();
        b.apply_move_block_to("OTHER", Some("P"), 0).unwrap();
        assert_eq!(unseen(&b, &ALL), [], "nothing has left yet");
        a.apply_set_property_typed("OLD", "changed", &PropertyValue::Str("by A".to_owned()))
            .unwrap();
        leave(&mut a, 5);
        pull(&a, &mut b);

        let mut named = unseen(&b, &ALL);
        named.sort_by(|x, y| x.block_id.cmp(&y.block_id));
        for block in &mut named {
            block.writes.sort_by_key(|write| format!("{write:?}"));
        }
        let old = vec![
            BlockWrite::Deleted(Some(8)),
            put("F-GONE", "gone.png", Some(7)),
            put("F-NEW", "new.png", None),
            property("changed", Some("by B")),
            property("new", Some("by B")),
            property("removed", None),
            tag("T-GONE", false),
            tag("T-NEW", true),
            BlockWrite::Text("edited on B".to_owned()),
        ];
        let page = vec![alias("Added", true), alias("known", false)];
        assert_eq!(
            named,
            [
                wrote("OLD", Some(5), old),
                wrote("OTHER", Some(5), vec![place("P", &[])]),
                wrote("P", Some(5), page),
            ]
        );
        assert_eq!(unseen(&b, &["Q"]), [], "only the blocks asked for");
        pull(&b, &mut a);
        assert_eq!(unseen(&a, &ALL), [], "A wrote none of it");
    }

    /// A tag on a block that had none, a restore, and the text both edited.
    /// The doc has no value for a tag that is off, so its name is read from
    /// before it was taken off.
    #[test]
    fn a_tag_taken_off_is_named_7775() {
        let (mut a, mut b) = pair();
        a.apply_add_tag("OLD", "T-OLD").unwrap();
        pull(&a, &mut b);
        let saw = a.version_vector();

        // The first thing B does after a sync: its change starts at it.
        let mut first = LoroEngine::with_peer_id("DEV-C").unwrap();
        first
            .apply_create_block("C", "content", "c", None, 0)
            .unwrap();
        pull(&a, &mut first);
        first.apply_remove_tag("OLD", "T-OLD").unwrap();
        let own = first.own_writes(&["OLD"]).unwrap().remove("OLD");
        assert_eq!(own, Some(vec![tag("T-OLD", false)]));

        // One change of the doc holds all three.
        b.apply_add_tag("OLD", "T-BRIEF").unwrap();
        b.apply_remove_tag("OLD", "T-BRIEF").unwrap();
        b.apply_remove_tag("OLD", "T-OLD").unwrap();

        let own = b.own_writes(&["OLD"]).unwrap().remove("OLD").unwrap();
        assert_eq!(own, [tag("T-BRIEF", false), tag("T-OLD", false)]);
        let unseen = b
            .writes_unseen_with(&["OLD"].into_iter().collect(), Some(&saw), None)
            .unwrap();
        let gone = vec![tag("T-OLD", false)];
        assert_eq!(unseen, [wrote("OLD", None, gone)]);
    }

    /// A's change of what B had written came to B since, so B's no longer
    /// stands.
    #[test]
    fn what_another_device_has_written_over_is_no_own_write_7775() {
        let (mut a, mut b) = pair();
        for key in ["written over", "stands"] {
            let value = PropertyValue::Str("by B".to_owned());
            b.apply_set_property_typed("OLD", key, &value).unwrap();
        }
        for id in ["F-STANDS", "F-RENAMED", "F-GONE"] {
            b.apply_add_attachment("OLD", id, &file(id)).unwrap();
        }
        pull(&b, &mut a);
        let value = PropertyValue::Str("by A".to_owned());
        a.apply_set_property_typed("OLD", "written over", &value)
            .unwrap();
        a.apply_rename_attachment("OLD", "F-RENAMED", "by A.png")
            .unwrap();
        a.apply_delete_attachment("OLD", "F-GONE", 7).unwrap();
        pull(&a, &mut b);

        let own = b.own_writes(&["OLD"]).unwrap().remove("OLD").unwrap();
        assert_eq!(
            own,
            [
                property("stands", Some("by B")),
                put("F-STANDS", "F-STANDS", None)
            ]
        );
    }

    /// The page left and came back here, so its first purge has a later time
    /// than the one of B, which has written less.
    #[test]
    fn the_purge_of_the_newest_node_is_the_last_one_7775() {
        let (mut a, mut b) = pair();
        leave(&mut a, 5);
        a.apply_create_block_at("P", "page", "back", None, 0)
            .unwrap();
        a.apply_create_block_at("OLD", "content", "back", Some("P"), 0)
            .unwrap();
        a.apply_move_block_to("OLD", Some("APART"), 0).unwrap();
        b.mark_left_at("Q", 9, None).unwrap();
        b.apply_purge_block("Q").unwrap();
        pull(&b, &mut a);

        let left = unseen(&a, &["OLD"]);
        let placed = UnseenWrites {
            created: true,
            ..wrote("OLD", Some(9), vec![place("APART", &[])])
        };
        assert!(left.contains(&placed), "{left:?}");
    }

    #[test]
    fn a_first_tag_a_restore_and_the_merged_text_are_named_7775() {
        let (mut a, mut b) = pair();
        a.apply_delete_block("OLD", "3").unwrap();
        pull(&a, &mut b);
        b.apply_restore_block("OLD").unwrap();
        b.apply_add_tag("OLD", "T").unwrap();
        b.apply_edit_via_diff_splice("OTHER", "as synced, B")
            .unwrap();
        a.apply_edit_via_diff_splice("OTHER", "A, as synced")
            .unwrap();
        leave(&mut a, 5);
        pull(&a, &mut b);

        assert_eq!(
            unseen(&b, &["OLD"]),
            [wrote(
                "OLD",
                Some(5),
                vec![BlockWrite::Deleted(None), tag("T", true)]
            )]
        );
        let text = BlockWrite::Text("A, as synced, B".to_owned());
        assert_eq!(
            unseen(&b, &["OTHER"]),
            [wrote("OTHER", Some(5), vec![text])]
        );
    }

    #[test]
    fn a_block_put_on_the_page_here_names_its_place_7775() {
        let (mut a, mut b) = pair();
        b.apply_create_block_at("NEW", "content", "new", Some("P"), 1)
            .unwrap();
        b.apply_move_block_to("APART", Some("NEW"), 0).unwrap();
        leave(&mut a, 5);
        pull(&a, &mut b);
        pull(&b, &mut a);

        let mut named = unseen(&b, &ALL);
        named.sort_by(|x, y| x.block_id.cmp(&y.block_id));
        let new = UnseenWrites {
            created: true,
            ..wrote("NEW", Some(5), vec![place("P", &["OLD"])])
        };
        assert_eq!(
            named,
            [wrote("APART", Some(5), vec![place("NEW", &[])]), new]
        );
        assert_eq!(unseen(&a, &ALL), []);
    }

    #[test]
    fn what_the_move_had_seen_is_not_named_7775() {
        let (mut a, mut b) = pair();
        b.apply_edit_via_diff_splice("OLD", "edited on B").unwrap();
        b.apply_add_tag("OLD", "T").unwrap();
        b.apply_move_block_to("APART", Some("P"), 0).unwrap();
        pull(&b, &mut a);
        // B writes elsewhere after A saw that: the move misses this only.
        b.apply_edit_via_diff_splice("Q", "edited on B").unwrap();
        leave(&mut a, 5);
        pull(&a, &mut b);

        assert_eq!(unseen(&b, &ALL), []);
    }

    /// The page comes back to this doc and leaves again, all of it seen.
    #[test]
    fn the_node_that_left_last_answers_7586() {
        let (mut a, mut b) = pair();
        b.apply_edit_via_diff_splice("OLD", "edited on B").unwrap();
        leave(&mut a, 5);
        pull(&a, &mut b);
        assert_eq!(unseen(&b, &ALL).len(), 1);
        a.apply_create_block_at("P", "page", "back", None, 0)
            .unwrap();
        a.apply_create_block_at("OLD", "content", "back", Some("P"), 0)
            .unwrap();
        pull(&a, &mut b);
        pull(&b, &mut a);
        leave(&mut a, 9);
        let had = b.doc.oplog_vv();
        pull(&a, &mut b);

        assert_eq!(unseen_since(&b, &ALL, &had), []);
    }

    /// Both devices moved the page here, so each has two nodes of it, and B
    /// merges them later than A, which moves the page on.
    #[test]
    fn a_node_merged_after_the_page_left_is_not_a_purge_7775() {
        let (mut a, mut b) = pair();
        leave(&mut a, 5);
        pull(&a, &mut b);
        for engine in [&mut a, &mut b] {
            for (id, kind, parent, at) in [
                ("P", "page", None, 0),
                ("OLD", "content", Some("P"), 0),
                ("OTHER", "content", Some("P"), 1),
            ] {
                engine
                    .apply_create_block_at(id, kind, "moved here", parent, at)
                    .unwrap();
            }
        }
        let of_b = b.export_update_since(&a.version_vector()).unwrap();
        for n in 0..50 {
            b.apply_edit_via_diff_splice("Q", &format!("edit {n}"))
                .unwrap();
        }
        pull(&a, &mut b);
        b.apply_move_block_to("OLD", Some("OTHER"), 0).unwrap();
        a.import_with_changed_purged_tagscope(&of_b).unwrap();
        leave(&mut a, 9);
        let had = b.doc.oplog_vv();
        pull(&a, &mut b);

        assert_eq!(
            unseen_since(&b, &["OLD"], &had),
            [wrote("OLD", Some(9), vec![place("OTHER", &[])])]
        );
    }

    /// Purged for good, brought back, and then left: whichever device did which.
    #[test]
    fn the_later_purge_is_the_last_whichever_device_made_it_7775() {
        let (a, b) = pair();
        let (second_a, second_b) = pair();
        for (mut one, mut two) in [(a, b), (second_b, second_a)] {
            two.apply_add_tag("OTHER", "T").unwrap();
            pull(&two, &mut one);
            one.apply_purge_block("P").unwrap();
            pull(&one, &mut two);
            two.apply_create_block_at("P", "page", "back", None, 0)
                .unwrap();
            two.apply_create_block_at("OLD", "content", "back", Some("P"), 0)
                .unwrap();
            pull(&two, &mut one);
            one.apply_add_tag("OLD", "T").unwrap();
            leave(&mut two, 9);
            let had = one.doc.oplog_vv();
            pull(&two, &mut one);

            assert_eq!(
                unseen_since(&one, &["OLD"], &had).last(),
                Some(&wrote("OLD", Some(9), vec![tag("T", true)]))
            );
        }
    }

    /// Moved away, back and away again unseen: B wrote on the first node.
    #[test]
    fn a_write_on_a_node_purged_before_the_last_is_named_7775() {
        let (mut a, mut b) = pair();
        b.apply_edit_via_diff_splice("OLD", "edited on B").unwrap();
        leave(&mut a, 5);
        for (id, parent) in [("P", None), ("OLD", Some("P"))] {
            a.apply_create_block_at(id, "content", "back", parent, 0)
                .unwrap();
        }
        leave(&mut a, 9);
        pull(&a, &mut b);

        let text = BlockWrite::Text("edited on B".to_owned());
        assert_eq!(unseen(&b, &ALL), [wrote("OLD", Some(5), vec![text])]);
    }

    /// Both devices moved `P` here, and each writes on it once it has. The one
    /// whose node goes and the one whose node stays both name what they wrote,
    /// and neither names the values its move seeded.
    #[test]
    fn what_each_device_wrote_on_a_page_both_moved_here_is_named_7775() {
        let mut pair = ["DEV-A", "DEV-B"].map(|id| LoroEngine::with_peer_id(id).unwrap());
        for (at, engine) in (10..).zip(&mut pair) {
            for (id, kind, parent) in [("P", "page", None), ("OLD", "content", Some("P"))] {
                engine
                    .apply_create_block(id, kind, "as synced", parent, 0)
                    .unwrap();
            }
            let seed = PropertyValue::Str("seeded".to_owned());
            engine
                .apply_set_property_typed("OLD", "kind", &seed)
                .unwrap();
            engine.stamp_moved_at("P", at).unwrap();
        }
        let [mut a, mut b] = pair;
        a.apply_edit_via_diff_splice("OLD", "edited on A").unwrap();
        b.apply_add_tag("OLD", "T").unwrap();
        let had =
            [a.version_vector(), b.version_vector()].map(|vv| VersionVector::decode(&vv).unwrap());
        pull(&a, &mut b);
        pull(&b, &mut a);

        let named = |engine: &LoroEngine, had: &VersionVector| {
            let ids = ALL.into_iter().collect();
            assert_eq!(
                engine.moved_here_too(had),
                ["OLD".to_owned(), "P".to_owned()].into()
            );
            let copies = engine.merged_copies(&ids, had);
            let [copy] = copies.as_slice() else {
                panic!("one copy: {copies:?}");
            };
            assert!(copy.moved_here);
            assert_eq!((copy.left_at, copy.blocks.len()), (11, 2));
            let mut named = engine.writes_unseen_with(&ids, None, None).unwrap();
            // Once for each of the two nodes that share the block's maps.
            named.iter_mut().for_each(|block| block.writes.dedup());
            named
        };
        let text = BlockWrite::Text("edited on A".to_owned());
        assert_eq!(named(&a, &had[0]), [wrote("OLD", None, vec![text])]);
        assert_eq!(
            named(&b, &had[1]),
            [wrote("OLD", None, vec![tag("T", true)])]
        );
        let now = VersionVector::decode(&a.version_vector()).unwrap();
        assert_eq!(a.merged_copies(&ALL.into_iter().collect(), &now), []);
    }

    /// A had `P` here for a while, and B moved it here without knowing: A's
    /// purge empties the maps B's copy shares, but for what B, `ahead`, writes
    /// with a later clock; it deletes the file either way. Whichever hears of the other
    /// first puts back what is gone, and only that; a third device leaves it to
    /// them. What A takes off once it has B's copy stays off.
    #[test]
    fn a_purge_that_had_not_seen_a_copy_leaves_it_whole_7775() {
        let on = |engine: &LoroEngine| {
            let props = engine.read_all_properties_typed("OLD").unwrap();
            let files = engine.read_attachments("OLD").unwrap().unwrap_or_default();
            let live = |f: &&EngineAttachment| f.deleted_at.is_none();
            let files = files.iter().filter(live);
            (
                props.into_iter().map(|(key, _)| key).collect::<Vec<_>>(),
                engine.read_tags("OLD").unwrap(),
                files.map(|f| f.fields.filename.clone()).collect::<Vec<_>>(),
                engine.read_page_aliases("P").unwrap().unwrap_or_default(),
            )
        };
        let one = |text: &str| vec![text.to_owned()];
        let whole = (one("kind"), one("T"), one("f.png"), one("Alias"));
        let had = |engine: &LoroEngine| VersionVector::decode(&engine.version_vector()).unwrap();
        let seed = |engine: &mut LoroEngine, at: i64| {
            for (id, kind, parent) in [("P", "page", None), ("OLD", "content", Some("P"))] {
                engine
                    .apply_create_block(id, kind, "text", parent, 0)
                    .unwrap();
            }
            let value = PropertyValue::Str("value".to_owned());
            engine
                .apply_set_property_typed("OLD", "kind", &value)
                .unwrap();
            engine.apply_add_tag("OLD", "T").unwrap();
            for id in ["F", "GONE"] {
                let name = if id == "F" { "f.png" } else { "gone.png" };
                engine.apply_add_attachment("OLD", id, &file(name)).unwrap();
            }
            engine.apply_delete_attachment("OLD", "GONE", 3).unwrap();
            engine.apply_add_page_alias("P", "Alias").unwrap();
            engine.stamp_moved_at("P", at).unwrap();
        };
        for (a_first, hidden) in [(true, true), (false, true), (true, false)] {
            let case = format!("A first: {a_first}, hidden: {hidden}");
            let [mut a, mut b, mut c] =
                ["DEV-A", "DEV-B", "DEV-C"].map(|id| LoroEngine::with_peer_id(id).unwrap());
            // The device that has written more here wins a slot.
            let ahead = if hidden { &mut a } else { &mut b };
            for n in 0..40 {
                let id = format!("N{n}");
                ahead
                    .apply_create_block(&id, "content", "n", None, 0)
                    .unwrap();
            }
            seed(&mut a, 5);
            leave(&mut a, 6);
            seed(&mut b, 7);
            pull(&b, &mut c);
            pull(&a, &mut c);
            assert_ne!(on(&c), whole, "{case}: C leaves it");

            if a_first {
                let before = had(&a);
                pull(&b, &mut a);
                assert_eq!(on(&a), whole, "{case}: A, which purged it");
                let copies = a.merged_copies(&ALL.into_iter().collect(), &before);
                assert_eq!(copies, [], "{case}: A has no copy of its own");
                let roots = [
                    (BLOCK_PROPERTIES_ROOT, "OLD"),
                    (BLOCK_TAGS_ROOT, "OLD"),
                    (PAGE_ALIASES_ROOT, "P"),
                ];
                for (root, id) in roots {
                    let map = map_in(&a.doc.get_map(root), id).unwrap();
                    let by = map.keys().next().and_then(|key| map.get_last_editor(&key));
                    let maker = if hidden { &a } else { &b };
                    assert_eq!(by, Some(maker.doc.peer_id()), "{case}: {root}");
                }
            }
            pull(&a, &mut b);
            assert_eq!(on(&b), whole, "{case}: B");
            pull(&b, &mut a);
            assert_eq!(on(&a), whole, "{case}: A");

            a.apply_delete_property("OLD", "kind").unwrap();
            a.apply_remove_tag("OLD", "T").unwrap();
            a.apply_delete_attachment("OLD", "F", 9).unwrap();
            a.apply_remove_page_alias("P", "Alias").unwrap();
            // The index is read again only when the tree changed.
            a.apply_create_block("NEW", "content", "new", None, 0)
                .unwrap();
            pull(&a, &mut b);
            assert_eq!(on(&b), Default::default(), "{case}: taken off");
        }
    }

    /// B took `P` away and back while A changed a value with a later clock: it
    /// is not gone, so B's copy does not go over it.
    #[test]
    fn a_value_another_device_changed_meanwhile_is_not_put_back_7775() {
        let (mut a, mut b) = pair();
        leave(&mut b, 5);
        for (id, kind, parent) in [("P", "page", None), ("OLD", "content", Some("P"))] {
            b.apply_create_block(id, kind, "text", parent, 0).unwrap();
        }
        let value = |text: &str| PropertyValue::Str(text.to_owned());
        b.apply_set_property_typed("OLD", "kind", &value("copied"))
            .unwrap();
        b.stamp_moved_at("P", 6).unwrap();
        for n in 0..40 {
            a.apply_create_block(&format!("N{n}"), "content", "n", None, 0)
                .unwrap();
        }
        a.apply_set_property_typed("OLD", "kind", &value("by A"))
            .unwrap();
        pull(&a, &mut b);

        let kept = b.read_property_typed("OLD", "kind").unwrap();
        assert_eq!(kept, Some(value("by A")));
    }

    /// B dragged a block off `P` before it heard that `P` had left with it, so
    /// the purge left B's node alone.
    #[test]
    fn what_was_written_on_a_block_dragged_off_a_page_that_left_is_named_7775() {
        let (mut a, mut b) = pair();
        let value = PropertyValue::Str("by B".to_owned());
        b.apply_set_property_typed("OLD", "kind", &value).unwrap();
        for id in ["APART", "OTHER"] {
            b.apply_set_property_typed(id, "kind", &value).unwrap();
        }
        b.apply_move_block_to("OLD", Some("Q"), 0).unwrap();
        leave(&mut a, 5);
        let had = VersionVector::decode(&b.version_vector()).unwrap();
        pull(&a, &mut b);

        assert_eq!(b.put_elsewhere(&had), ["OLD".to_owned()].into());
        let writes = vec![place("Q", &[]), property("kind", Some("by B"))];
        assert_eq!(
            unseen_since(&b, &ALL, &had),
            [
                wrote("OLD", Some(5), writes),
                wrote("OTHER", Some(5), vec![property("kind", Some("by B"))]),
            ]
        );
        let now = VersionVector::decode(&b.version_vector()).unwrap();
        assert!(b.put_elsewhere(&now).is_empty());
        assert_eq!(unseen_since(&b, &["OLD"], &now), []);
    }

    /// The purge a device's own move makes empties the block's maps.
    #[test]
    fn what_was_written_before_an_own_move_took_the_page_is_named_7775() {
        let (_, mut b) = pair();
        let value = PropertyValue::Str("by B".to_owned());
        b.apply_set_property_typed("OLD", "kind", &value).unwrap();
        b.apply_add_tag("APART", "T").unwrap();
        leave(&mut b, 5);

        assert_eq!(
            b.writes_unseen_with(&ALL.into_iter().collect(), None, None)
                .unwrap(),
            [
                wrote("APART", None, vec![tag("T", true)]),
                wrote("OLD", Some(5), vec![property("kind", Some("by B"))]),
            ]
        );
    }

    /// The rows of a block dragged onto the page come off its purged node
    /// with what is under it, short of what the moving device took.
    #[test]
    fn a_purged_subtree_reads_as_a_live_one_7775() {
        let (mut a, mut b) = pair();
        a.apply_create_block_at("UNDER", "content", "under it", Some("APART"), 0)
            .unwrap();
        a.apply_edit_via_diff_splice("APART", "edited on A")
            .unwrap();
        b.apply_move_block_to("APART", Some("OLD"), 0).unwrap();
        leave(&mut a, 5);
        pull(&a, &mut b);

        let subtree = |ids: &[&str]| {
            let nodes = b.purged_subtrees(&ids.iter().copied().collect()).unwrap();
            nodes.into_iter().map(|(id, _)| id).collect::<Vec<_>>()
        };
        assert_eq!(subtree(&["APART"]), ["APART", "UNDER"]);
        assert_eq!(subtree(&["OLD"]), ["APART", "UNDER"], "A took OLD along");
        let nodes = b.purged_subtrees(&["APART"].into_iter().collect()).unwrap();
        let read = |engine: &LoroEngine| engine.read_block("APART").unwrap().map(|b| b.content);
        assert_eq!(
            b.reading_purged(&nodes, |engine| read(engine)).as_deref(),
            Some("edited on A")
        );
        assert_eq!(read(&b), None);
    }
}
