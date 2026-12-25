//! What this device wrote on a block that the device which took the block out
//! of this doc had not seen.
//!
//! A page moved to another space is purged from this doc by the device that
//! moved it, which leaves the move's time on the purged node
//! ([`LoroEngine::mark_left_at`]). The node stays readable, and the purge's
//! own version vector tells which of this device's ops it had not seen.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ops::Range;

use agaric_core::error::AppError;
use loro::{
    ContainerID, ContainerTrait, Counter, Frontiers, ID, IdSpan, JsonMapOp, JsonOpContent,
    JsonTreeOp, Lamport, LoroDoc, LoroMap, LoroTree, LoroValue, PeerID, TreeID, TreeParentId,
    VersionVector,
};
use serde::{Deserialize, Serialize};

use super::attachments::{FIELD_CREATED_AT, FIELD_FILENAME, read_entry};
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

    /// It says what `other` does. The siblings a place names can have changed.
    pub fn repeats(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Place { parent: a, .. }, Self::Place { parent: b, .. }) => a == b,
            _ => self == other,
        }
    }

    /// The root of the map it is in, when it is kept by block: each of its nodes
    /// shares that.
    fn root(&self) -> Option<&'static str> {
        match self {
            Self::Text(_) | Self::Deleted(_) | Self::Place { .. } => None,
            Self::Property { .. } => Some(BLOCK_PROPERTIES_ROOT),
            Self::Tag { .. } => Some(BLOCK_TAGS_ROOT),
            Self::File { .. } => Some(BLOCK_ATTACHMENTS_ROOT),
            Self::Alias { .. } => Some(PAGE_ALIASES_ROOT),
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
    /// It did so by moving the block's page, and has not dragged it since: the
    /// place among `writes` is none it chose.
    pub as_seeded: bool,
    pub writes: Vec<BlockWrite>,
}

/// What a device that moved a block had of each doc: the version vector by
/// space id.
pub type MoveSaw = HashMap<String, Vec<u8>>;

/// A copy a device took from this doc because another doc has a newer one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DroppedCopy {
    /// The top block and the ones that went with it, each with its node.
    pub nodes: Vec<(String, TreeID)>,
    pub left_at: i64,
    /// What the move that made the newer copy had seen.
    pub saw: MoveSaw,
    /// This device's ops from this one on came after.
    pub until: Option<Counter>,
    pub on_kept: OnKept,
}

/// What this device wrote on the dropped nodes that is on the kept ones already.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum OnKept {
    Nothing,
    /// Merged into nodes that left with their page before this device could write
    /// on them. The maps are kept by block, so the purge answers for those.
    Maps,
    /// Merged into the newer copy, in this doc.
    All,
}

impl OnKept {
    pub fn has(self, write: &BlockWrite) -> bool {
        match self {
            Self::Nothing => false,
            Self::Maps => write.root().is_some(),
            Self::All => true,
        }
    }
}

/// What an import that merged the copies two devices' moves put here left to
/// be carried.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MergedCopies {
    /// For what this device wrote before its move.
    pub copies: Vec<DroppedCopy>,
    /// Where it put a block since, or where one it had dragged fell back to
    /// (`LoroEngine::fell_back`), under one that is not here any more.
    pub unplaced: Vec<(String, BlockWrite)>,
}

/// A page as it was before another device took it from a doc
/// ([`LoroEngine::before_the_purges`]).
pub struct BeforePurge {
    pub engine: LoroEngine,
    /// The blocks that went, each with whether this device had it.
    pub taken: Vec<(String, bool)>,
    pub stripped: Vec<String>,
}

/// The node a device had a block on when it moved it.
#[derive(Debug, Clone, PartialEq)]
pub struct NodeThen {
    pub node: TreeID,
    /// When a move put the block there.
    pub arrived_at: Option<i64>,
    /// `false` when the block was in no doc then: the device had its rows, as
    /// it last had the node.
    pub live: bool,
    /// How much of the doc the device's copy of the block reflected.
    pub shown: VersionVector,
}

/// What this device wrote on a node.
#[derive(Debug, Clone, PartialEq)]
pub struct NodeWrites {
    pub node: TreeID,
    /// When the block left it for another space.
    pub left_at: Option<i64>,
    pub writes: Vec<BlockWrite>,
}

/// The last node this device's own move gave a block, or took it from, that has
/// it no more.
#[derive(Debug, Clone, PartialEq)]
pub struct LastSeed {
    pub block_id: String,
    pub node: TreeID,
    pub at: i64,
    pub left_at: i64,
    /// By this device's own move, which then answers for the purge.
    pub taken: bool,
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

/// A block of which an import merged two nodes.
struct Merged {
    block_id: String,
    /// The one this device had.
    old: TreeID,
    other: TreeID,
    /// The delete of the one that was not kept.
    merge: ID,
}

/// The containers and keys a span of this device's ops wrote, each with the
/// number of the last op that did.
#[derive(Default)]
struct Touched {
    keys: HashMap<ContainerID, BTreeMap<String, Counter>>,
    /// The ops that put a value in a key.
    inserts: HashMap<(ContainerID, String), Vec<Counter>>,
    texts: HashMap<ContainerID, Counter>,
    places: HashMap<TreeID, Counter>,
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
    /// device had of each doc, as `(space, version vector)`:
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

    /// The older copies among the purges of `block_ids` that the doc has not
    /// `had` before.
    pub fn dropped_copies(
        &self,
        block_ids: &HashSet<&str>,
        had: &VersionVector,
    ) -> Vec<DroppedCopy> {
        let mut dropped: BTreeMap<TreeID, DroppedCopy> = BTreeMap::new();
        let purges = self.purges(block_ids).into_iter();
        let each = purges.flat_map(|(id, purges)| purges.into_iter().map(move |p| (id.clone(), p)));
        for (block_id, Purge { op, top, node, .. }) in each {
            if had.includes_id(op) || self.was_merged(node) {
                continue;
            }
            if let Some(copy) = dropped.get_mut(&top) {
                copy.nodes.push((block_id, node));
            } else if let (Some(saw), Some(left_at)) = (self.left_saw(top), self.left_at(top)) {
                let copy = DroppedCopy {
                    nodes: vec![(block_id, node)],
                    left_at,
                    saw,
                    // The import can have merged two copies: that came after.
                    until: had.get(&self.doc.peer_id()).copied(),
                    on_kept: OnKept::Nothing,
                };
                dropped.insert(top, copy);
            }
        }
        dropped.into_values().collect()
    }

    /// For each of `block_ids` this device's own moves put here or took from
    /// here, the last such node, where the block has left that for another space.
    pub fn last_seeds_taken(&self, block_ids: &HashSet<&str>) -> Vec<LastSeed> {
        let mut last: BTreeMap<String, LastSeed> = BTreeMap::new();
        for (block_id, purges) in self.purges(block_ids) {
            for purge in purges {
                let own = self.doc.peer_id();
                let moved_at = self.moved_here_at(purge.node);
                let taken = purge.op.peer == own;
                let seeded = purge.node.peer == own && moved_at.is_some();
                let Some(left_at) = self
                    .left_at(purge.top)
                    .filter(|_| (taken || seeded) && !self.was_merged(purge.node))
                else {
                    continue;
                };
                let at = moved_at.unwrap_or(i64::MIN);
                if last.get(&block_id).is_none_or(|last| last.at < at) {
                    let block_id = block_id.clone();
                    let node = purge.node;
                    let seed = LastSeed {
                        block_id: block_id.clone(),
                        node,
                        at,
                        left_at,
                        taken,
                    };
                    last.insert(block_id, seed);
                }
            }
        }
        last.into_values().collect()
    }

    /// What the move had seen that brought the node here each of `block_ids` had
    /// last, where that has gone: those blocks by move.
    pub fn what_gone_copies_saw(&self, block_ids: &HashSet<&str>) -> Vec<(MoveSaw, Vec<String>)> {
        let mut by_move: BTreeMap<i64, Vec<String>> = BTreeMap::new();
        for (id, purges) in self.purges(block_ids) {
            let last = purges.last().map(|purge| purge.node);
            if let Some(at) = last.and_then(|node| self.moved_here_at(node)) {
                by_move.entry(at).or_default().push(id);
            }
        }
        let saw = |(at, ids)| Some((self.what_the_move_saw(at)?, ids));
        by_move.into_iter().filter_map(saw).collect()
    }

    /// Those of `block_ids` whose node was in the `saw` of this doc.
    pub fn were_seen(&self, block_ids: &[String], saw: &[u8]) -> Result<Vec<String>, AppError> {
        let saw = decode_saw(saw)?;
        let seen = |id: &&String| {
            self.node_for(id)
                .is_some_and(|node| saw.includes_id(ID::new(node.peer, node.counter)))
        };
        Ok(block_ids.iter().filter(seen).cloned().collect())
    }

    /// The live nodes of `block_ids`.
    pub fn live_nodes(&self, block_ids: Vec<String>) -> Vec<(String, TreeID)> {
        let node = |id: String| self.node_for(&id).map(|node| (id, node));
        block_ids.into_iter().filter_map(node).collect()
    }

    /// The node each of `block_ids` was on for a device that had `saw` of this
    /// doc, `space_id`'s.
    pub fn nodes_as_of(
        &self,
        block_ids: &HashSet<&str>,
        (space_id, saw): (&str, &[u8]),
    ) -> Result<HashMap<String, NodeThen>, AppError> {
        let mut saw = decode_saw(saw)?;
        // The rest is on its way.
        let here = self.doc.oplog_vv();
        for (peer, seen) in saw.iter_mut() {
            *seen = (*seen).min(here.get(peer).copied().unwrap_or(0));
        }
        let doc = fork_at(&self.doc, &self.doc.vv_to_frontiers(&saw))?;
        let tree = doc.get_tree(super::BLOCKS_TREE_ROOT);
        let mut then: HashMap<String, NodeThen> = HashMap::new();
        for node in tree.nodes() {
            let Some(block_id) = self.block_id_of(node) else {
                continue;
            };
            let meta = tree.get_meta(node);
            let merged = meta.is_ok_and(|meta| meta.get(FIELD_MERGED).is_some());
            if merged || !block_ids.contains(block_id.as_str()) {
                continue;
            }
            let live = !matches!(tree.is_node_deleted(&node), Ok(true));
            let shown = if live {
                saw.clone()
            } else {
                self.shown_before_the_purge(&tree, node, space_id)?
            };
            // One that came under a page that had left was never on a page there.
            if !live && !shown.includes_id(ID::new(node.peer, node.counter)) {
                continue;
            }
            let arrived_at = self.moved_here_at(node);
            let better = |known: &NodeThen| (live, arrived_at) > (known.live, known.arrived_at);
            if then.get(&block_id).is_none_or(better) {
                let found = NodeThen {
                    node,
                    arrived_at,
                    live,
                    shown,
                };
                then.insert(block_id, found);
            }
        }
        Ok(then)
    }

    /// How much of this doc the rows of another device reflect that had the purge
    /// of `node` in `tree`: what the purge had, as an import brings the rows of
    /// the blocks it takes up to that ([`Self::before_the_purges`]). A copy
    /// dropped for a newer one was not shown: its rows had what that one's move
    /// saw.
    fn shown_before_the_purge(
        &self,
        tree: &LoroTree,
        node: TreeID,
        space_id: &str,
    ) -> Result<VersionVector, AppError> {
        let Some(top) = path_in(tree, node).last() else {
            return Ok(VersionVector::default());
        };
        if let Some(saw) = self.left_saw(top) {
            return decode_saw(saw.get(space_id).map_or(&[][..], Vec::as_slice));
        }
        Ok(tree
            .get_last_move_id(&top)
            .and_then(|purge| self.doc.frontiers_to_vv(&Frontiers::from_id(purge)))
            .unwrap_or_default())
    }

    /// For each page of `block_ids` that another device took to another space,
    /// which this one learns now, having `had` this much: the doc as it was
    /// with all that device wrote before, and the blocks it took, each with
    /// whether this one had it, and those it stripped (`stripped_by`). A
    /// page nothing was written on in between is left out.
    pub fn before_the_purges(
        &self,
        block_ids: &HashSet<&str>,
        had: &VersionVector,
    ) -> Result<Vec<BeforePurge>, AppError> {
        let mut tops = BTreeSet::new();
        for purge in self.purges(block_ids).into_values().flatten() {
            let new = purge.op.peer != self.doc.peer_id() && !had.includes_id(purge.op);
            if new && self.left_at(purge.top).is_some() {
                tops.insert((purge.op, purge.top));
            }
        }
        let mut found = Vec::new();
        for (purge, top) in tops {
            let stripped = self.stripped_by(purge, had);
            let Some((before, writes)) = self.written_before(purge, top, had) else {
                continue;
            };
            if !writes && stripped.is_empty() {
                continue;
            }
            let doc = fork_at(&self.doc, &self.doc.vv_to_frontiers(&before))?;
            let mut engine = LoroEngine {
                doc,
                ..LoroEngine::new()
            };
            engine.rebuild_index();
            // This device can have moved the page too: its own purge is in there.
            let taken = engine.answer_for_all_under(top).into_iter();
            let known = |node: TreeID| had.includes_id(ID::new(node.peer, node.counter));
            let taken = taken.map(|(id, node)| (id, known(node))).collect();
            found.push(BeforePurge {
                engine,
                taken,
                stripped,
            });
        }
        Ok(found)
    }

    /// Let `top` and each node under it, purged or not, answer for its block, and
    /// name those, parents first.
    fn answer_for_all_under(&mut self, top: TreeID) -> Vec<(String, TreeID)> {
        let tree = self.tree();
        let mut found = Vec::new();
        let mut pending = std::collections::VecDeque::from([top]);
        while let Some(node) = pending.pop_front() {
            if let Some(block_id) = self.block_id_of(node) {
                self.index.entry(block_id.clone()).or_insert(node);
                found.push((block_id, node));
            }
            pending.extend(tree.children(TreeParentId::Node(node)).unwrap_or_default());
        }
        found
    }

    /// `had` with what was written up to the mark the `purge` of `top` begins
    /// with, and whether that adds more than other purges.
    fn written_before(
        &self,
        purge: ID,
        top: TreeID,
        had: &VersionVector,
    ) -> Option<(VersionVector, bool)> {
        let known = had.get(&purge.peer).copied().unwrap_or(0);
        let mut mark = None;
        let mut writes = false;
        let span = IdSpan::new(purge.peer, known, purge.counter);
        let ops = self.doc.export_json_in_id_span(span).into_iter();
        for op in ops.flat_map(|change| change.ops) {
            match &op.content {
                JsonOpContent::Map(JsonMapOp::Insert { key, .. }) if key == FIELD_LEFT_AT => {
                    if op.container == top.associated_meta_container() {
                        mark = Some(op.counter);
                    }
                }
                JsonOpContent::Map(JsonMapOp::Insert { key, .. }) if key == FIELD_LEFT_SAW => {}
                JsonOpContent::Map(JsonMapOp::Delete { .. })
                | JsonOpContent::Tree(JsonTreeOp::Delete { .. }) => {}
                _ => writes = true,
            }
        }
        let mark = ID::new(purge.peer, mark?);
        let mut before = self.doc.frontiers_to_vv(&Frontiers::from_id(mark))?;
        let mut others = before.iter().filter(|(peer, _)| **peer != purge.peer);
        writes |= others.any(|(peer, ops)| had.get(peer).is_none_or(|had| had < ops));
        before.merge(had);
        Some((before, writes))
    }

    /// The blocks still on the node they had when the doc `had` this much, whose
    /// maps went with the `purge`: this device had dragged them off the page, and
    /// the maps are kept by block.
    fn stripped_by(&self, purge: ID, had: &VersionVector) -> Vec<String> {
        let end = self.doc.oplog_vv().get(&purge.peer).copied();
        let span = IdSpan::new(purge.peer, purge.counter, end.unwrap_or(purge.counter));
        let ops = self.doc.export_json_in_id_span(span).into_iter();
        let known = |node: TreeID| had.includes_id(ID::new(node.peer, node.counter));
        let mut stripped = BTreeSet::new();
        for op in ops.flat_map(|change| change.ops) {
            match (&op.content, &op.container) {
                // The next page.
                (JsonOpContent::Map(JsonMapOp::Insert { key, .. }), _) if key == FIELD_LEFT_AT => {
                    break;
                }
                (JsonOpContent::Map(JsonMapOp::Delete { key }), ContainerID::Root { .. })
                    if self.node_for(key).is_some_and(known) =>
                {
                    stripped.insert(key.clone());
                }
                _ => {}
            }
        }
        stripped.into_iter().collect()
    }

    /// What this device wrote on each node of `block_ids` that a move put here
    /// and that has gone since, with the time of that move.
    pub fn writes_on_nodes_left(
        &self,
        block_ids: &HashSet<&str>,
    ) -> Result<Vec<(String, i64, Vec<BlockWrite>)>, AppError> {
        let purges = self.purges(block_ids);
        let nodes: Vec<(&str, TreeID)> = purges
            .iter()
            .flat_map(|(id, purges)| purges.iter().map(|purge| (id.as_str(), purge.node)))
            .filter(|(_, node)| self.moved_here_at(*node).is_some() && !self.was_merged(*node))
            .collect();
        let on = self.writes_on(&nodes, None, None)?;
        let found = nodes.iter().zip(on).filter_map(|((id, node), on)| {
            Some(((*id).to_owned(), self.moved_here_at(*node)?, on.writes))
        });
        Ok(found.collect())
    }

    /// What this device wrote on each of `nodes` that a device which was `shown`
    /// this much had not, or all of it. The seed of a move made here is no
    /// write. This device's ops from `until` on do not count.
    pub fn writes_on(
        &self,
        nodes: &[(&str, TreeID)],
        shown: Option<&VersionVector>,
        until: Option<Counter>,
    ) -> Result<Vec<NodeWrites>, AppError> {
        let until = until.unwrap_or(self.own_ops());
        let seen = shown.and_then(|vv| vv.get(&self.doc.peer_id())).copied();
        let then = shown.map(|vv| self.doc.vv_to_frontiers(vv));
        // One start for the nodes a move seeded: they came together.
        let mut arrived: HashMap<(PeerID, Option<i64>), Counter> = HashMap::new();
        let mut readers: BTreeMap<Counter, OwnWrites<'_>> = BTreeMap::new();
        let mut found = Vec::new();
        for (block_id, node) in nodes {
            // The maps are kept by block: what was written in them before the
            // block came to this node was written on another.
            let at = self.moved_here_at(*node);
            let from = match (at, seen) {
                (None, Some(seen)) => seen,
                _ => {
                    let created = ID::new(node.peer, node.counter);
                    let from = arrived.entry((node.peer, at));
                    let from = *from.or_insert_with(|| self.own_ops_before(created));
                    from.max(seen.unwrap_or(0))
                }
            };
            let reader = readers
                .entry(from)
                .or_insert_with(|| OwnWrites::since(self, from..until.max(from), then.clone()));
            found.push(NodeWrites {
                node: *node,
                left_at: self.left_at(self.top_of(*node)),
                writes: reader.on(block_id, *node)?,
            });
        }
        Ok(found)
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
        let taken = self.taken_before(had)?;
        let mut by_cut: BTreeMap<ID, Vec<(String, Purge, Option<i64>)>> = BTreeMap::new();
        for (block_id, purges) in self.purges(block_ids) {
            let Some(last) = purges.last() else { continue };
            let gone = self.left_at(last.top).is_none();
            let last = last.op;
            for purge in purges {
                if self.left_saw(purge.top).is_some() && !self.was_merged(purge.node) {
                    continue;
                }
                let left_at = self.left_at(purge.top).filter(|_| !gone);
                let cut = if had.includes_id(purge.op) {
                    last
                } else {
                    let first = taken.get(&purge.node).copied();
                    let first = first.or_else(|| self.came_under(purge.node, &taken));
                    first.filter(|_| purge.op.peer != own).unwrap_or(purge.op)
                };
                let purged = (block_id.clone(), purge, left_at);
                by_cut.entry(cut).or_default().push(purged);
            }
        }
        let mut unseen = Vec::new();
        for (cut, purged) in by_cut {
            let ops = self.own_ops_seen_by(cut)..self.own_ops_before(cut);
            if ops.is_empty() {
                continue;
            }
            let seen = ops.start;
            let mut reader = OwnWrites::since(self, ops, Some(Frontiers::from_id(cut)));
            unseen.extend(self.given_up(&mut reader, &purged)?);
            for (block_id, purge, left_at) in purged {
                let created = purge.node.peer == own && purge.node.counter >= seen;
                let (writes, as_seeded) = if created {
                    self.on_created(&mut reader, &block_id, purge.node)?
                } else {
                    (reader.on(&block_id, purge.node)?, false)
                };
                if created || !writes.is_empty() {
                    unseen.push(UnseenWrites {
                        block_id,
                        left_at,
                        created,
                        as_seeded,
                        writes,
                    });
                }
            }
        }
        unseen.sort_by(|a, b| (&a.block_id, a.left_at).cmp(&(&b.block_id, b.left_at)));
        Ok(unseen)
    }

    /// The mark in `taken` of the block above `node` that had gone when this
    /// device put `node`, or one above it, there. The other device never showed
    /// what came with that.
    fn came_under(&self, node: TreeID, taken: &HashMap<TreeID, ID>) -> Option<ID> {
        let tree = self.tree();
        let mut put = Vec::new();
        for above in self.path_of(node) {
            if let Some(mark) = taken.get(&above) {
                let seen = self.own_ops_seen_by(*mark);
                let own = self.doc.peer_id();
                let after = |op: &ID| op.peer == own && op.counter >= seen;
                return put.iter().any(after).then_some(*mark);
            }
            put.extend(tree.get_last_move_id(&above));
        }
        None
    }

    /// The drags `reader` has onto a block of `purged` that the tree gave up,
    /// as another device had put that one under the dragged one: with the page
    /// gone from here the two make no ring.
    fn given_up(
        &self,
        reader: &mut OwnWrites<'_>,
        purged: &[(String, Purge, Option<i64>)],
    ) -> Result<Vec<UnseenWrites>, AppError> {
        let tree = self.tree();
        let mut found = Vec::new();
        let dragged: Vec<(TreeID, Counter)> = reader
            .touched
            .places
            .iter()
            .map(|(n, op)| (*n, *op))
            .collect();
        for (node, op) in dragged {
            let Some(block_id) = self.block_id_of(node) else {
                continue;
            };
            let op = ID::new(self.doc.peer_id(), op);
            let stands = tree.get_last_move_id(&node);
            if self.node_for(&block_id) != Some(node)
                || stands.and_then(|last| self.lamport_of(last)) >= self.lamport_of(op)
            {
                continue;
            }
            let then = reader.own_doc()?.get_tree(super::BLOCKS_TREE_ROOT);
            let Some(BlockWrite::Place { parent, after }) = self.own_place_in(&then, node) else {
                continue;
            };
            if let Some((_, _, left_at)) = purged.iter().find(|(id, ..)| *id == parent) {
                found.push(UnseenWrites {
                    block_id,
                    left_at: *left_at,
                    created: false,
                    as_seeded: false,
                    writes: vec![BlockWrite::Place { parent, after }],
                });
            }
        }
        Ok(found)
    }

    /// What `reader` tells of `node`, which this device created and the purge had
    /// not seen: where it is, and, where a move of this device's made it, what
    /// came after that. Its rows have the rest, but another device's move can
    /// have put a copy where it goes. Returns whether the place is the move's
    /// own ([`UnseenWrites::as_seeded`]), too.
    fn on_created(
        &self,
        reader: &mut OwnWrites<'_>,
        block_id: &str,
        node: TreeID,
    ) -> Result<(Vec<BlockWrite>, bool), AppError> {
        let is_place = |write: &BlockWrite| matches!(write, BlockWrite::Place { .. });
        let mut writes = Vec::new();
        let mut as_seeded = false;
        if self.moved_here_at(node).is_some() {
            writes = reader.on(block_id, node)?;
            as_seeded = !writes.iter().any(is_place) && self.came_with_the_one_above(node);
            writes.retain(|write| !is_place(write));
        }
        let mut place = reader.place(&self.tree(), node, reader.ops.start);
        // The ones beside it can have gone since this device put it there.
        let then = reader.own_doc()?.get_tree(super::BLOCKS_TREE_ROOT);
        if let Some(BlockWrite::Place { parent, after }) = &mut place
            && let Some(BlockWrite::Place {
                parent: under,
                after: beside,
            }) = self.own_place_in(&then, node)
            && *parent == under
        {
            *after = beside;
        }
        writes.extend(place);
        Ok((writes, as_seeded))
    }

    /// The nodes that another device took from this doc with a page, by the first
    /// of the marks that did, where it has got more of what this device wrote by
    /// a later one. A drag made here meanwhile can put the block on a page that
    /// left after: that purge had seen writes the first had not. Marks the doc
    /// `had` were asked about then.
    fn taken_before(&self, had: &VersionVector) -> Result<HashMap<TreeID, ID>, AppError> {
        let own = self.doc.peer_id();
        let mut marks: Vec<(Counter, ID, TreeID)> = Vec::new();
        for (peer, end) in self.doc.oplog_vv().iter().filter(|(peer, _)| **peer != own) {
            let known = had.get(peer).copied().unwrap_or(0);
            let span = IdSpan::new(*peer, known, *end);
            let ops = self.doc.export_json_in_id_span(span).into_iter();
            for op in ops.flat_map(|change| change.ops) {
                let ContainerID::Normal {
                    peer: by, counter, ..
                } = op.container
                else {
                    continue;
                };
                if let JsonOpContent::Map(JsonMapOp::Insert { key, .. }) = op.content
                    && key == FIELD_LEFT_AT
                {
                    let mark = ID::new(*peer, op.counter);
                    marks.push((self.own_ops_seen_by(mark), mark, TreeID::new(by, counter)));
                }
            }
        }
        marks.sort_unstable();
        let most = marks.last().map(|(seen, ..)| *seen);
        let mut taken = HashMap::new();
        for (_, mark, top) in marks.iter().filter(|(seen, ..)| Some(*seen) < most) {
            let doc = fork_at(&self.doc, &Frontiers::from_id(*mark))?;
            let tree = doc.get_tree(super::BLOCKS_TREE_ROOT);
            let mut pending = vec![*top];
            while let Some(node) = pending.pop() {
                taken.entry(node).or_insert(*mark);
                pending.extend(tree.children(TreeParentId::Node(node)).unwrap_or_default());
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
            own.insert((*block_id).to_owned(), reader.on(block_id, node)?);
        }
        Ok(own)
    }

    /// Write onto the node each block has now what this device wrote on the one
    /// it had `before` the import, once its own move had put that here. Two
    /// devices that each moved a page into this space each seeded a node per
    /// block, and one is kept: the text, place and Trash state on the other are
    /// on a deleted node nobody reads, and the seed of the other device can have
    /// written over the block's maps. Only the device that wrote carries, so it
    /// arrives once. Returns what is left to carry, and whether it wrote
    /// anything.
    pub(super) fn carry_to_kept_nodes(
        &mut self,
        before: &HashMap<String, TreeID>,
        had: &VersionVector,
    ) -> Result<(MergedCopies, bool), AppError> {
        let mut merged = self.merged_since(before, had);
        let until = had.get(&self.doc.peer_id()).copied().unwrap_or(0);
        let mut left = MergedCopies {
            copies: self.merged_copies(&merged, until),
            unplaced: Vec::new(),
        };
        // One whose page has left since has no node to write on: the purge tells
        // what it missed.
        merged.retain(|merged| {
            merged.old.peer == self.doc.peer_id() && self.node_for(&merged.block_id).is_some()
        });
        let Some(first) = merged.iter().map(|merged| merged.old.counter).min() else {
            return Ok((left, false));
        };
        let mut reader = OwnWrites::since(self, first..until, None);
        let mut as_merged: BTreeMap<PeerID, OwnWrites<'_>> = BTreeMap::new();
        for (peer, op) in last_by_peer(&merged) {
            let seen = self.own_ops_seen_by(op).min(until);
            if peer != self.doc.peer_id() && first < seen {
                let doc = fork_at(&self.doc, &Frontiers::from_id(op))?;
                let had_then = OwnWrites::since(self, first..seen, None);
                let own = Some(doc);
                as_merged.insert(peer, OwnWrites { own, ..had_then });
            }
        }
        let mut carried = Vec::new();
        for Merged {
            block_id,
            old,
            merge,
            ..
        } in &merged
        {
            let mut writes = reader.after_the_move(block_id, *old)?;
            // The device that merged the two had these, and what the maps hold
            // since is a later write.
            if let Some(shown) = as_merged.get_mut(&merge.peer) {
                let shown = shown.after_the_move(block_id, *old)?;
                writes.retain(|write| write.root().is_none() || !shown.contains(write));
            }
            if !writes.is_empty() {
                carried.push((block_id.as_str(), writes));
            }
        }
        // Left to right, so each block finds the one before it in place.
        carried.sort_by_key(|(_, writes)| {
            writes.iter().find_map(|write| match write {
                BlockWrite::Place { after, .. } => Some(after.len()),
                _ => None,
            })
        });
        for (block_id, writes) in &carried {
            for write in writes {
                match write {
                    BlockWrite::Place { parent, .. } if self.node_for(parent).is_none() => {
                        left.unplaced.push(((*block_id).to_owned(), write.clone()));
                    }
                    _ => self.apply_block_write(block_id, write)?,
                }
            }
        }
        Ok((left, !carried.is_empty()))
    }

    /// Take what this device put under a copy of a block to the copy that was
    /// kept, where the device that merged the two had not seen it: it is still
    /// under the one that went. `before` is the index as it stood before the
    /// import, when the doc `had` this much. Returns whether there was any.
    pub(super) fn follow_kept_copies(
        &mut self,
        before: &HashMap<String, TreeID>,
        had: &VersionVector,
    ) -> Result<bool, AppError> {
        let tree = self.tree();
        let own = self.doc.peer_id();
        let mut left: Vec<(&String, TreeID)> = Vec::new();
        for (block_id, node) in before {
            let placed_here = tree.get_last_move_id(node).is_some_and(|op| op.peer == own);
            let under = self.above(*node).filter(|under| self.was_merged(*under));
            let kept = under.and_then(|under| self.node_for(&self.block_id_of(under)?));
            if !self.index.contains_key(block_id) && placed_here && kept.is_some() {
                left.push((block_id, *node));
            }
        }
        if left.is_empty() {
            return Ok(false);
        }
        let then = fork_at(&self.doc, &self.doc.vv_to_frontiers(had))?;
        let then = then.get_tree(super::BLOCKS_TREE_ROOT);
        let mut places = Vec::new();
        for (block_id, node) in left {
            if let Some(BlockWrite::Place { parent, after }) = self.own_place_in(&then, node) {
                places.push((block_id, node, parent, after));
            }
        }
        // Left to right, so each block finds the one before it in place.
        places.sort_by_key(|(_, _, _, after)| after.len());
        for (block_id, node, parent, after) in &places {
            self.index.insert((*block_id).clone(), *node);
            self.place_after(block_id, parent, after)?;
        }
        Ok(!places.is_empty())
    }

    /// Write again what this device put in the maps of each of `unlinked`, with
    /// its seed or where the purge had not seen it, where another device's purge
    /// of an older node or of the page the block was on took them from the block:
    /// they are kept by block, not by node. Returns whether there was any.
    pub(super) fn restore_unlinked_maps(
        &mut self,
        unlinked: &HashSet<String>,
        had: &VersionVector,
    ) -> Result<bool, AppError> {
        // The first op of this device that counts, by block.
        let mut seeded: BTreeMap<&str, Counter> = BTreeMap::new();
        let mut dragged: HashSet<&str> = HashSet::new();
        for block_id in unlinked {
            let node = self.node_for(block_id);
            let known = |node: &TreeID| had.includes_id(ID::new(node.peer, node.counter));
            let Some(node) = node.filter(known) else {
                continue;
            };
            if self.is_seeded_here(block_id) {
                seeded.insert(block_id, node.counter);
            } else {
                dragged.insert(block_id);
            }
        }
        if !dragged.is_empty() {
            for (block_id, purge) in self.maps_taken_since(had, &dragged) {
                seeded.insert(block_id, self.own_ops_seen_by(purge));
            }
        }
        if seeded.is_empty() {
            return Ok(false);
        }
        // Of two seeds in one map the last stands, and each device carries what
        // it wrote.
        let tree = self.tree();
        for node in tree.nodes() {
            let merge = tree.get_last_move_id(&node);
            if merge.is_some_and(|op| !had.includes_id(op)) && self.was_merged(node) {
                let block_id = self.block_id_of(node).unwrap_or_default();
                seeded.remove(block_id.as_str());
            }
        }
        let Some(first) = seeded.values().min().copied() else {
            return Ok(false);
        };
        let until = had.get(&self.doc.peer_id()).copied().unwrap_or(0);
        let mut reader = OwnWrites::since(self, first..until, None);
        let mut lost = Vec::new();
        for (block_id, from) in seeded {
            for write in reader.in_maps(block_id, from)? {
                let Some(root) = write.root() else { continue };
                let had = reader.map(root, block_id)?.map(|map| map.id());
                let has = map_in(&self.doc.get_map(root), block_id).map(|map| map.id());
                if had != has && self.lacks(block_id, &write)? {
                    lost.push((block_id, write));
                }
            }
        }
        for (block_id, write) in &lost {
            self.apply_block_write(block_id, write)?;
        }
        Ok(!lost.is_empty())
    }

    /// The op by another device that took the maps of each of `block_ids`, among
    /// those the doc has not `had`.
    fn maps_taken_since<'b>(
        &self,
        had: &VersionVector,
        block_ids: &HashSet<&'b str>,
    ) -> BTreeMap<&'b str, ID> {
        let own = self.doc.peer_id();
        let mut taken = BTreeMap::new();
        for (peer, end) in self.doc.oplog_vv().iter().filter(|(peer, _)| **peer != own) {
            let known = had.get(peer).copied().unwrap_or(0);
            let span = IdSpan::new(*peer, known, *end);
            let ops = self.doc.export_json_in_id_span(span).into_iter();
            for op in ops.flat_map(|change| change.ops) {
                if let JsonOpContent::Map(JsonMapOp::Delete { key }) = &op.content
                    && let ContainerID::Root { .. } = op.container
                    && let Some(block_id) = block_ids.get(key.as_str())
                {
                    taken.insert(*block_id, ID::new(*peer, op.counter));
                }
            }
        }
        taken
    }

    /// This device's own move put the live node of `block_id` here.
    pub(super) fn is_seeded_here(&self, block_id: &str) -> bool {
        self.created_here(block_id) && self.moved_at(block_id).is_some()
    }

    /// `write` put something in a map of `block_id` that has nothing there now.
    fn lacks(&self, block_id: &str, write: &BlockWrite) -> Result<bool, AppError> {
        Ok(match write {
            BlockWrite::Property {
                key,
                value: Some(_),
            } => map_in(&self.doc.get_map(BLOCK_PROPERTIES_ROOT), block_id)
                .is_none_or(|map| map.get(key).is_none()),
            BlockWrite::Tag { id, on: true } => !self.read_tags(block_id)?.contains(id),
            BlockWrite::Alias { alias, on: true } => !self
                .read_page_aliases(block_id)?
                .unwrap_or_default()
                .contains(alias),
            BlockWrite::File {
                id,
                deleted_at: None,
                ..
            } => !self
                .read_attachments(block_id)?
                .unwrap_or_default()
                .iter()
                .any(|entry| entry.attachment_id == *id),
            _ => false,
        })
    }

    /// `merged` as copies, one for each move of another device and whether this
    /// one had moved the blocks here too. It had `until` ops before the import.
    fn merged_copies(&self, merged: &[Merged], until: Counter) -> Vec<DroppedCopy> {
        let mut copies: BTreeMap<(i64, OnKept), DroppedCopy> = BTreeMap::new();
        for Merged {
            block_id,
            old,
            other,
            ..
        } in merged
        {
            // A copy no move put here says nothing of this device's.
            let Some(at) = self.moved_here_at(*other) else {
                continue;
            };
            let moved_here = old.peer == self.doc.peer_id() && self.moved_here_at(*old).is_some();
            let on_kept = match self.node_for(block_id) {
                _ if !moved_here => OnKept::Nothing,
                Some(_) => OnKept::All,
                None => OnKept::Maps,
            };
            if let Some(copy) = copies.get_mut(&(at, on_kept)) {
                copy.nodes.push((block_id.clone(), *old));
            } else if let Some(saw) = self.what_the_move_saw(at) {
                let copy = DroppedCopy {
                    nodes: vec![(block_id.clone(), *old)],
                    left_at: at,
                    saw,
                    until: Some(until),
                    on_kept,
                };
                copies.insert((at, on_kept), copy);
            }
        }
        copies.into_values().collect()
    }

    /// The blocks this device had `before` an import, of which the import merged
    /// the node it had them on and another device's.
    fn merged_since(&self, before: &HashMap<String, TreeID>, had: &VersionVector) -> Vec<Merged> {
        let tree = self.tree();
        let mut merged = BTreeMap::new();
        for node in tree.nodes() {
            let merge = tree.get_last_move_id(&node);
            let Some(merge) = merge.filter(|op| self.was_merged(node) && !had.includes_id(*op))
            else {
                continue;
            };
            let Some(block_id) = self.block_id_of(node) else {
                continue;
            };
            let Some(old) = before.get(&block_id) else {
                continue;
            };
            let known = had.includes_id(ID::new(node.peer, node.counter));
            let other = if node == *old {
                // It can have left since, with its page.
                self.kept_copy_of(node)
            } else {
                (!known).then_some(node)
            };
            if let Some(other) = other {
                let found = Merged {
                    block_id: block_id.clone(),
                    old: *old,
                    other,
                    merge,
                };
                merged.insert(block_id, found);
            }
        }
        merged.into_values().collect()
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
            if let Entry::Vacant(entry) = at_purge.entry(purge.op) {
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
                let top = self.gone_with(node);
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
        // What it puts in a map it takes off first: an equal value is no write to
        // loro, and the next move has to find that this device wrote it.
        match write {
            BlockWrite::Text(text) => self.apply_edit_via_diff_splice(block_id, text),
            BlockWrite::Property { key, value } => match value {
                Some(value) => {
                    self.apply_delete_property(block_id, key)?;
                    self.apply_set_property_typed(block_id, key, value)
                }
                None => self.apply_delete_property(block_id, key),
            },
            BlockWrite::Tag { id, on: true } => {
                self.apply_remove_tag(block_id, id)?;
                self.apply_add_tag(block_id, id)
            }
            BlockWrite::Tag { id, on: false } => self.apply_remove_tag(block_id, id),
            BlockWrite::File {
                id,
                fields,
                deleted_at,
            } => match deleted_at {
                None => {
                    self.forget_attachment_time(block_id, id)?;
                    self.apply_add_attachment(block_id, id, fields)
                }
                Some(at) => self.apply_delete_attachment(block_id, id, *at),
            },
            BlockWrite::Alias { alias, on: true } => {
                self.apply_remove_page_alias(block_id, alias)?;
                self.apply_add_page_alias(block_id, alias)
            }
            BlockWrite::Alias { alias, on: false } => self.apply_remove_page_alias(block_id, alias),
            BlockWrite::Deleted(Some(at)) => self.apply_delete_block(block_id, &at.to_string()),
            BlockWrite::Deleted(None) => self.apply_restore_block(block_id),
            BlockWrite::Place { parent, after } => self.place_after(block_id, parent, after),
        }
    }

    /// Take `write` back on a block seeded with it: written again once the move is
    /// stamped, it is a write of this device to the next move. An equal value is
    /// no write to loro.
    pub fn undo_before_the_stamp(
        &mut self,
        block_id: &str,
        write: &BlockWrite,
    ) -> Result<(), AppError> {
        match write {
            BlockWrite::Text(text) => {
                self.apply_edit_via_diff_splice(block_id, &format!("{text} "))
            }
            BlockWrite::Property { key, value: None } => {
                self.apply_set_property_typed(block_id, key, &PropertyValue::Null)
            }
            BlockWrite::Tag { id, on: false } => self.apply_add_tag(block_id, id),
            BlockWrite::Alias { alias, on: false } => self.apply_add_page_alias(block_id, alias),
            BlockWrite::Deleted(Some(_)) => self.apply_restore_block(block_id),
            BlockWrite::Deleted(None) => self.apply_delete_block(block_id, "0"),
            // Written again, it is taken off first.
            _ => Ok(()),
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
        self.left_at(self.gone_with(node)).is_some()
    }

    /// When a move put the block of `node` there.
    pub fn moved_here_at(&self, node: TreeID) -> Option<i64> {
        self.node_i64(node, FIELD_MOVED_AT)
    }

    /// The move that made `node` put the block it was made under there too.
    fn came_with_the_one_above(&self, node: TreeID) -> bool {
        let span = IdSpan::new(node.peer, node.counter, node.counter + 1);
        let ops = self.doc.export_json_in_id_span(span).into_iter();
        let above = ops
            .flat_map(|change| change.ops)
            .find_map(|op| match op.content {
                JsonOpContent::Tree(JsonTreeOp::Create { parent, .. }) => parent,
                _ => None,
            });
        let at = self.moved_here_at(node);
        // One put on a page another device moved here has the time of that too.
        let above = above.filter(|above| above.peer == node.peer);
        at.is_some() && above.and_then(|above| self.moved_here_at(above)) == at
    }

    fn left_at(&self, node: TreeID) -> Option<i64> {
        self.node_i64(node, FIELD_LEFT_AT)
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
        path_in(&self.tree(), node)
    }

    /// The node at the top of `node`'s chain: the deleted one, for a purged
    /// node.
    fn top_of(&self, node: TreeID) -> TreeID {
        self.path_of(node).last().unwrap_or(node)
    }

    /// The node whose delete took `node`: [`Self::top_of`] it, or, under a copy
    /// that was merged into another, of the one kept.
    fn gone_with(&self, node: TreeID) -> TreeID {
        let mut top = self.top_of(node);
        while top != node && self.was_merged(top) {
            let Some(kept) = self.kept_copy_of(top) else {
                break;
            };
            top = self.top_of(kept);
        }
        top
    }

    /// The node the block of `merged` has, or the last it had here.
    fn kept_copy_of(&self, merged: TreeID) -> Option<TreeID> {
        let block_id = self.block_id_of(merged)?;
        self.node_for(&block_id).or_else(|| {
            let tree = self.tree();
            let went = |node: &TreeID| self.lamport_of(tree.get_last_move_id(&self.top_of(*node))?);
            tree.nodes()
                .into_iter()
                .filter(|node| self.block_id_of(*node).as_ref() == Some(&block_id))
                .filter(|node| !self.was_merged(*node))
                .max_by_key(|node| (went(node), *node))
        })
    }

    /// How many ops this device has written in this doc.
    fn own_ops(&self) -> Counter {
        let own = self.doc.peer_id();
        self.doc.oplog_vv().get(&own).copied().unwrap_or(0)
    }

    fn above(&self, node: TreeID) -> Option<TreeID> {
        path_in(&self.tree(), node).nth(1)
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
        self.path_of(node)
            .take_while(|node| *node != top)
            .filter_map(|node| tree.get_last_move_id(&node))
            .filter(|op| op.peer != own && !had.includes_id(*op))
            .max_by_key(|op| self.lamport_of(*op))
    }

    fn lamport_of(&self, op: ID) -> Option<Lamport> {
        let change = self.doc.get_change(op)?;
        let after = Lamport::try_from(op.counter - change.id.counter).ok()?;
        Some(change.lamport + after)
    }

    /// How many of them came before this device had `op`. An import writes on
    /// what it brought: it merges twins, and takes text to a node that came
    /// back.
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
            let top = self.gone_with(node);
            // Under a copy that went: what put it there takes it to the one kept.
            if !matches!(tree.is_node_deleted(&top), Ok(true)) {
                continue;
            }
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

    /// Where each block this device had `before` the import, somewhere else, is
    /// now under a page its own earlier move took away: two drags made a ring,
    /// and the one given up was made here. No other device tells of it.
    pub(super) fn fell_back(
        &self,
        before: &HashMap<String, TreeID>,
        had: &VersionVector,
    ) -> Vec<(String, BlockWrite)> {
        let tree = self.tree();
        let own = self.doc.peer_id();
        let gone = before
            .iter()
            .filter(|(id, _)| !self.index.contains_key(*id));
        let mut found: Vec<(String, BlockWrite)> = gone
            .filter_map(|(id, node)| {
                let top = self.gone_with(*node);
                let purge = tree.get_last_move_id(&top)?;
                let taken = purge.peer == own && had.includes_id(purge);
                let theirs = self.brought_under(*node, top, purge).is_some();
                let fell = taken && !theirs && self.left_at(top).is_some();
                Some((id.clone(), self.place_in(&tree, *node).filter(|_| fell)?))
            })
            .collect();
        found.sort_by(|(a, _), (b, _)| a.cmp(b));
        found
    }

    /// Where `node` is, when this device's op is the last that placed it.
    fn own_place_in(&self, tree: &LoroTree, node: TreeID) -> Option<BlockWrite> {
        let last = tree.get_last_move_id(&node)?;
        self.place_in(tree, node)
            .filter(|_| last.peer == self.doc.peer_id())
    }

    fn place_in(&self, tree: &LoroTree, node: TreeID) -> Option<BlockWrite> {
        // Dragged under a block that another device dragged under the node this
        // one had before: that drag stands, and the block stays where it was.
        let block_id = self.block_id_of(node);
        let node = path_in(tree, node)
            .skip(1)
            .find(|above| self.block_id_of(*above) == block_id)
            .unwrap_or(node);
        let Some(TreeParentId::Node(under)) = tree.parent(node) else {
            return None;
        };
        let siblings = tree.children(TreeParentId::Node(under)).unwrap_or_default();
        let before = siblings.iter().take_while(|sibling| **sibling != node);
        let mut after: Vec<String> = before.filter_map(|s| self.block_id_of(*s)).collect();
        after.reverse();
        self.block_id_of(under)
            .map(|parent| BlockWrite::Place { parent, after })
    }
}

/// Reads this device's writes from the op number it was made with on.
struct OwnWrites<'a> {
    engine: &'a LoroEngine,
    /// This device's ops it reads.
    ops: Range<Counter>,
    /// The one [`Self::own`] is the doc as of.
    last: Counter,
    touched: Touched,
    /// The doc as of `last`: a purge hides a block's
    /// property, tag, file and alias maps. Forked when a map is asked for.
    own: Option<LoroDoc>,
    /// The doc as the other device had it, for the id of a tag taken off
    /// since.
    then: Option<Frontiers>,
    then_doc: Option<LoroDoc>,
    /// Leave out what another device has written over.
    standing: bool,
    /// The same up to the op with which this device moved a page away: its
    /// purge then emptied the maps.
    before_leaving: BTreeMap<Counter, OwnWrites<'a>>,
}

impl<'a> OwnWrites<'a> {
    fn since(engine: &'a LoroEngine, ops: Range<Counter>, then: Option<Frontiers>) -> Self {
        let own = engine.doc.peer_id();
        let mut touched = Touched::default();
        let span = IdSpan::new(own, ops.start, ops.end);
        for change in engine.doc.export_json_in_id_span(span) {
            // A merge of twins hangs one's blocks under the other and then
            // marks the one: those moves are nobody's.
            let mut places = Vec::new();
            for op in change.ops {
                match &op.content {
                    JsonOpContent::Tree(
                        JsonTreeOp::Create { target, .. } | JsonTreeOp::Move { target, .. },
                    ) => {
                        places.push((*target, op.counter));
                        continue;
                    }
                    JsonOpContent::Map(JsonMapOp::Insert { key, .. }) if key == FIELD_MERGED => {
                        places.clear();
                    }
                    _ => {}
                }
                touched.places.extend(places.drain(..));
                let deleted = matches!(op.content, JsonOpContent::Map(JsonMapOp::Delete { .. }));
                match op.content {
                    JsonOpContent::Map(
                        JsonMapOp::Insert { key, .. } | JsonMapOp::Delete { key },
                    ) => {
                        if !deleted {
                            let of = (op.container.clone(), key.clone());
                            touched.inserts.entry(of).or_default().push(op.counter);
                        }
                        let keys = touched.keys.entry(op.container).or_default();
                        keys.insert(key, op.counter);
                    }
                    JsonOpContent::Text(_) => {
                        touched.texts.insert(op.container, op.counter);
                    }
                    _ => {}
                }
            }
            touched.places.extend(places);
        }
        Self {
            engine,
            last: ops.end - 1,
            ops,
            touched,
            own: None,
            then,
            then_doc: None,
            standing: false,
            before_leaving: BTreeMap::new(),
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

    /// [`Self::on`] a node that a move made here seeded; nothing on any other.
    fn after_the_move(
        &mut self,
        block_id: &str,
        node: TreeID,
    ) -> Result<Vec<BlockWrite>, AppError> {
        let meta = self.engine.tree().get_meta(node);
        let seeded = meta.is_ok_and(|meta| self.touched.key(&meta.id(), FIELD_MOVED_AT).is_some());
        if !seeded {
            return Ok(Vec::new());
        }
        self.on(block_id, node)
    }

    fn on(&mut self, block_id: &str, node: TreeID) -> Result<Vec<BlockWrite>, AppError> {
        let mut writes = Vec::new();
        let meta = self
            .engine
            .tree()
            .get_meta(node)
            .map_err(|e| AppError::validation(format!("loro: writes on {block_id}: {e}")))?;
        if let Some(before) = self.before_it_left(node)? {
            return before.on(block_id, node);
        }
        // A move made here ends its seed of the block with this.
        let seeded = self.touched.key(&meta.id(), FIELD_MOVED_AT);
        let from = seeded.map_or(self.ops.start, |op| self.ops.start.max(op));
        if from >= self.ops.end {
            return Ok(writes);
        }
        // Another device's move of the node, its delete included, hides ours.
        let tree = self.own_doc()?.get_tree(super::BLOCKS_TREE_ROOT);
        // A drag from another doc is a move too, of the block alone.
        let dragged_here = seeded.is_some() && !self.engine.came_with_the_one_above(node);
        let put = if dragged_here { self.ops.start } else { from };
        writes.extend(self.place(&tree, node, put));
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
        writes.extend(self.in_maps(block_id, from)?);
        Ok(writes)
    }

    /// The reader up to the op with which this device last moved a page away with
    /// `node` on it. Another device can have dragged the block off that page or
    /// onto it, so the doc as it is does not tell.
    fn before_it_left(&mut self, node: TreeID) -> Result<Option<&mut Self>, AppError> {
        let left = self.touched.keys.iter().filter_map(|(map, keys)| {
            let ContainerID::Normal { peer, counter, .. } = map else {
                return None;
            };
            let op = keys.get(FIELD_LEFT_AT)?;
            Some((*op, TreeID::new(*peer, *counter)))
        });
        let mut left: Vec<(Counter, TreeID)> = left.collect();
        left.sort_unstable_by(|a, b| b.cmp(a));
        for (op, top) in left {
            if !self.before_leaving.contains_key(&op) {
                let ops = self.ops.start.min(op)..op;
                // As of the mark itself: nothing is deleted yet.
                let before = OwnWrites {
                    last: op,
                    ..OwnWrites::since(self.engine, ops, self.then.clone())
                };
                self.before_leaving.insert(op, before);
            }
            let Some(before) = self.before_leaving.get_mut(&op) else {
                continue;
            };
            let tree = before.own_doc()?.get_tree(super::BLOCKS_TREE_ROOT);
            if path_in(&tree, node).any(|node| node == top) {
                return Ok(self.before_leaving.get_mut(&op));
            }
        }
        Ok(None)
    }

    /// The part of [`Self::on`] that is kept by block.
    fn in_maps(&mut self, block_id: &str, from: Counter) -> Result<Vec<BlockWrite>, AppError> {
        let mut writes = Vec::new();
        if let Some((map, keys)) = self.touched_map(BLOCK_PROPERTIES_ROOT, block_id, from)? {
            for key in keys {
                let value = map.get(&key).and_then(|v| v.into_value().ok());
                let value = value.map(PropertyValue::from_loro).transpose()?;
                writes.push(BlockWrite::Property { key, value });
            }
        }
        if let Some((map, keys)) = self.touched_map(BLOCK_TAGS_ROOT, block_id, from)? {
            writes.extend(self.tags((block_id, &map), keys, from)?);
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

    /// Where this device put `node`, by its op number `since` or a later one.
    fn place(&self, tree: &LoroTree, node: TreeID, since: Counter) -> Option<BlockWrite> {
        let placed = self.touched.places.get(&node);
        placed.filter(|op| **op >= since)?;
        // A drag that would make a ring is given up: an earlier place stands,
        // which is no later one than what is on record.
        let since = if self.standing { *placed? } else { since };
        let stands = tree.get_last_move_id(&node)?;
        self.engine
            .own_place_in(tree, node)
            .filter(|_| stands.counter >= since)
    }

    /// What `keys` of `block_id`'s tag map hold now.
    fn tags(
        &mut self,
        (block_id, map): (&str, &LoroMap),
        keys: BTreeSet<String>,
        from: Counter,
    ) -> Result<Vec<BlockWrite>, AppError> {
        let (mut off, mut on) = (Vec::new(), Vec::new());
        for key in keys {
            if let Ok(id) = read_string(map, &key) {
                on.push(BlockWrite::Tag { id, on: true });
            } else if let Some(id) = self.tag_then((block_id, map), &key, from)? {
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
            let last = ID::new(self.engine.doc.peer_id(), self.last);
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
    /// off, where it was there at the op `from`.
    fn tag_then(
        &mut self,
        (block_id, map): (&str, &LoroMap),
        key: &str,
        from: Counter,
    ) -> Result<Option<String>, AppError> {
        if !self.standing
            && self.then_doc.is_none()
            && let Some(then) = &self.then
        {
            self.then_doc = Some(fork_at(&self.engine.doc, then)?);
        }
        let had = self
            .then_doc
            .as_ref()
            .and_then(|doc| map_in(&doc.get_map(BLOCK_TAGS_ROOT), block_id));
        if let Some(tag) = had.and_then(|map| read_string(&map, key).ok()) {
            return Ok(Some(tag));
        }
        // An earlier move than the one that saw `then` can have taken the map. One
        // put on since is no news to anyone.
        let put_on = self.touched.inserts.get(&(map.id(), key.to_owned()));
        let brief = put_on.is_some_and(|ops| ops.iter().any(|op| *op >= from));
        let taken_off = self.touched.key(&map.id(), key);
        let taken_off = taken_off.filter(|_| self.standing || !brief);
        taken_off.map_or(Ok(None), |op| self.tag_before(op, block_id, key))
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

/// `node` and the nodes above it in `tree`.
fn path_in(tree: &LoroTree, node: TreeID) -> impl Iterator<Item = TreeID> + use<> {
    let tree = tree.clone();
    std::iter::successors(Some(node), move |node| match tree.parent(*node) {
        Some(TreeParentId::Node(parent)) => Some(parent),
        _ => None,
    })
}

/// The last delete in `merged` of each device.
fn last_by_peer(merged: &[Merged]) -> BTreeMap<PeerID, ID> {
    let mut last = BTreeMap::new();
    for Merged { merge, .. } in merged {
        let op = last.entry(merge.peer).or_insert(*merge);
        *op = (*op).max(*merge);
    }
    last
}

fn decode_saw(saw: &[u8]) -> Result<VersionVector, AppError> {
    if saw.is_empty() {
        return Ok(VersionVector::default());
    }
    VersionVector::decode(saw).map_err(|e| AppError::validation(format!("loro: move_saw: {e}")))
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
            as_seeded: false,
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
            .writes_on(
                &[("OLD", b.node_for("OLD").unwrap())],
                Some(&VersionVector::decode(&saw).unwrap()),
                None,
            )
            .unwrap();
        let gone = vec![tag("T-OLD", false)];
        assert_eq!(
            unseen.into_iter().map(|on| on.writes).collect::<Vec<_>>(),
            [gone]
        );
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

    fn ids<'a>(ids: &[&'a str]) -> HashSet<&'a str> {
        ids.iter().copied().collect()
    }

    /// What A did before it moved the page, and what B did beside it, with the
    /// block A dragged there.
    #[test]
    fn a_page_reads_as_it_was_before_it_left_7775() {
        let (mut a, mut b) = pair();
        a.apply_add_tag("OLD", "T").unwrap();
        a.apply_move_block_to("APART", Some("P"), 2).unwrap();
        leave(&mut a, 5);
        b.apply_edit_via_diff_splice("OTHER", "by B").unwrap();
        let had = b.doc.oplog_vv();
        pull(&a, &mut b);

        let mut found = b.before_the_purges(&ids(&ALL), &had).unwrap();
        assert_eq!(found.len(), 1);
        let BeforePurge {
            engine: before,
            taken,
            stripped,
        } = found.remove(0);
        assert_eq!(ids(&["P", "OLD", "OTHER", "APART"]), {
            taken.iter().map(|(id, _)| id.as_str()).collect()
        });
        assert_eq!(stripped, [""; 0]);
        assert_eq!(before.read_tags("OLD").unwrap(), ["T"]);
        assert_eq!(before.read_block("OTHER").unwrap().unwrap().content, "by B");
        let known = b.doc.oplog_vv();
        assert!(b.before_the_purges(&ids(&ALL), &known).unwrap().is_empty());
        let had = VersionVector::default();
        assert!(a.before_the_purges(&ids(&ALL), &had).unwrap().is_empty());
    }

    /// The maps are kept by block, so a page takes those of one B had dragged off
    /// it, also when A had written nothing since.
    #[test]
    fn a_block_dragged_off_a_page_that_left_is_named_as_stripped_7775() {
        let (mut a, mut b) = pair();
        a.apply_add_tag("OLD", "T").unwrap();
        pull(&a, &mut b);
        b.apply_move_block_to("OLD", Some("Q"), 0).unwrap();
        leave(&mut a, 5);
        let had = b.doc.oplog_vv();
        pull(&a, &mut b);
        assert_eq!(b.read_tags("OLD").unwrap(), [""; 0]);

        let found = b.before_the_purges(&ids(&ALL), &had).unwrap();
        let [page] = found.as_slice() else {
            panic!("one page left, found {}", found.len());
        };
        assert_eq!(page.stripped, ["OLD"]);
        assert_eq!(page.engine.read_tags("OLD").unwrap(), ["T"]);
        assert_eq!(page.engine.read_parent("OLD").unwrap(), Some("Q".into()));
    }

    /// The doc is not read again for a page whose rows cannot differ, nor for
    /// one purged for good.
    #[test]
    fn a_page_that_left_untouched_or_for_good_is_not_read_7775() {
        for for_good in [false, true] {
            let (mut a, mut b) = pair();
            if for_good {
                a.apply_edit_via_diff_splice("OLD", "by A").unwrap();
                a.apply_purge_block("P").unwrap();
            } else {
                a.apply_purge_block("Q").unwrap();
                leave(&mut a, 5);
            }
            let had = b.doc.oplog_vv();
            pull(&a, &mut b);
            let found = b.before_the_purges(&ids(&ALL), &had).unwrap();
            assert_eq!(found.len(), 0, "for good: {for_good}");
        }
    }

    /// A third device's writes count as well.
    #[test]
    fn what_a_third_device_wrote_is_in_a_page_before_it_left_7775() {
        let (mut a, mut b) = pair();
        let mut c = LoroEngine::with_peer_id("DEV-C").unwrap();
        pull(&a, &mut c);
        c.apply_edit_via_diff_splice("OLD", "by C").unwrap();
        pull(&c, &mut a);
        leave(&mut a, 5);
        let had = b.doc.oplog_vv();
        pull(&a, &mut b);

        let found = b.before_the_purges(&ids(&ALL), &had).unwrap();
        let read = |engine: &LoroEngine| engine.read_block("OLD").unwrap().map(|b| b.content);
        assert_eq!(
            found
                .iter()
                .map(|page| read(&page.engine))
                .collect::<Vec<_>>(),
            [Some("by C".to_owned())]
        );
    }

    /// A dropped its older copy, then the page came back and left once more.
    #[test]
    fn a_dropped_copy_is_named_though_the_page_left_again_7775() {
        let (mut a, mut b) = pair();
        let old = b.node_for("OLD").unwrap();
        b.apply_edit_via_diff_splice("OLD", "edited on B").unwrap();
        let saw: MoveSaw = [("S".to_owned(), vec![1])].into();
        a.mark_left_at("P", 5, Some(saw.clone())).unwrap();
        a.apply_purge_block("P").unwrap();
        for (id, parent) in [("P", None), ("OLD", Some("P"))] {
            a.apply_create_block_at(id, "content", "back", parent, 0)
                .unwrap();
        }
        leave(&mut a, 9);
        let had = b.doc.oplog_vv();
        pull(&a, &mut b);

        let dropped = DroppedCopy {
            nodes: vec![("OLD".to_owned(), old)],
            left_at: 5,
            saw,
            until: had.get(&b.doc.peer_id()).copied(),
            on_kept: OnKept::Nothing,
        };
        assert_eq!(b.dropped_copies(&ids(&["OLD"]), &had), [dropped]);
        assert_eq!(unseen_since(&b, &["OLD"], &had), []);
        let known = b.doc.oplog_vv();
        assert_eq!(b.dropped_copies(&ids(&["OLD"]), &known), []);
    }

    /// `UNDER` came with `NEW` by B's own move; then B dragged it, or not.
    #[test]
    fn a_place_a_move_gave_is_told_from_a_drag_7775() {
        for dragged in [false, true] {
            let (mut a, mut b) = pair();
            for (id, parent) in [("NEW", None), ("UNDER", Some("NEW"))] {
                b.apply_create_block_at(id, "content", "moved", parent, 0)
                    .unwrap();
            }
            b.stamp_moved_at("NEW", 3).unwrap();
            if dragged {
                b.apply_create_block_at("LAST", "content", "", Some("NEW"), 1)
                    .unwrap();
                b.apply_move_block_to("UNDER", Some("NEW"), 1).unwrap();
            }
            b.apply_move_block_to("NEW", Some("P"), 0).unwrap();
            leave(&mut a, 5);
            pull(&a, &mut b);
            let seeded: Vec<(String, bool)> = unseen(&b, &["NEW", "UNDER"])
                .into_iter()
                .map(|block| (block.block_id, block.as_seeded))
                .collect();
            let of = |id: &str, seeded| (id.to_owned(), seeded);
            assert_eq!(seeded, [of("NEW", false), of("UNDER", !dragged)]);
        }
    }

    /// One B put on a page A had moved here has that page's time.
    #[test]
    fn a_block_put_on_a_page_another_device_moved_is_a_drag_7775() {
        let (mut a, mut b) = pair();
        a.stamp_moved_at("P", 3).unwrap();
        pull(&a, &mut b);
        b.apply_create_block_at("NEW", "content", "", Some("P"), 0)
            .unwrap();
        b.stamp_moved_at("NEW", 3).unwrap();
        leave(&mut a, 5);
        pull(&a, &mut b);
        assert_eq!(unseen(&b, &["NEW"]).len(), 1);
        assert!(!unseen(&b, &["NEW"])[0].as_seeded);
    }

    /// Where a device had a block that had seen the page come, or go again.
    #[test]
    fn the_node_a_block_was_on_is_the_live_or_the_last_one_7775() {
        let (mut a, _) = pair();
        let first = a.node_for("OLD").unwrap();
        let before = a.doc.oplog_vv();
        leave(&mut a, 5);
        let gone = a.doc.oplog_vv();
        for (id, parent) in [("P", None), ("OLD", Some("P"))] {
            a.apply_create_block_at(id, "content", "back", parent, 0)
                .unwrap();
        }
        a.stamp_moved_at("P", 7).unwrap();
        let second = a.node_for("OLD").unwrap();
        let back = a.doc.oplog_vv();

        let then = |saw: &VersionVector| {
            let mut then = a.nodes_as_of(&ids(&["OLD"]), ("S", &saw.encode())).unwrap();
            then.remove("OLD").unwrap()
        };
        let at = |node, arrived_at, live| (node, arrived_at, live);
        let read = |then: &NodeThen| (then.node, then.arrived_at, then.live);
        assert_eq!(read(&then(&before)), at(first, None, true));
        assert_eq!(then(&before).shown, before);
        assert_eq!(read(&then(&gone)), at(first, None, false));
        assert_eq!(read(&then(&back)), at(second, Some(7), true));
        // A purged node shows what its purge had, not what came after.
        let own = a.doc.peer_id();
        assert_eq!(then(&gone).shown.get(&own), gone.get(&own));
        assert!(
            a.nodes_as_of(&ids(&["OLD"]), ("S", &[]))
                .unwrap()
                .is_empty()
        );

        // More than this device has is on its way.
        let mut ahead = back.clone();
        ahead.insert(own, back.get(&own).unwrap() + 10);
        assert_eq!(then(&ahead).shown, back);
    }

    /// The writes on each node, after what was shown and before `until`.
    #[test]
    fn writes_are_read_by_node_7775() {
        let (_, mut b) = pair();
        let first = b.node_for("OLD").unwrap();
        b.apply_add_tag("OLD", "T1").unwrap();
        let shown = b.doc.oplog_vv();
        b.apply_add_tag("OLD", "T2").unwrap();
        leave(&mut b, 5);
        for (id, parent) in [("P", None), ("OLD", Some("P"))] {
            b.apply_create_block_at(id, "content", "back", parent, 0)
                .unwrap();
        }
        b.stamp_moved_at("P", 7).unwrap();
        let second = b.node_for("OLD").unwrap();
        let seeded = b.own_ops();
        b.apply_add_tag("OLD", "T3").unwrap();

        let writes = |node, shown: Option<&VersionVector>, until| {
            let mut on = b.writes_on(&[("OLD", node)], shown, until).unwrap();
            let on = on.remove(0);
            (on.node, on.left_at, on.writes)
        };
        let (t1, t2, t3) = (tag("T1", true), tag("T2", true), tag("T3", true));
        assert_eq!(writes(first, None, None).2, [t1, t2.clone()]);
        assert_eq!(
            writes(first, Some(&shown), None),
            (first, Some(5), vec![t2])
        );
        assert_eq!(writes(second, None, None), (second, None, vec![t3]));
        assert_eq!(writes(second, None, Some(seeded)).2, []);
    }

    /// The last of the nodes this device's own moves gave a block or took it from.
    #[test]
    fn the_last_seed_a_block_has_no_more_is_named_7775() {
        let (mut a, _) = pair();
        assert_eq!(a.last_seeds_taken(&ids(&["OLD"])), []);
        let mut last = Some(LastSeed {
            block_id: "OLD".to_owned(),
            node: a.node_for("OLD").unwrap(),
            at: i64::MIN,
            left_at: 5,
            taken: true,
        });
        leave(&mut a, 5);
        assert_eq!(
            a.last_seeds_taken(&ids(&["OLD"])),
            Vec::from_iter(last.take()),
            "no move put it here, but one took it"
        );
        for (at, left_at) in [(6, 7), (8, 9)] {
            for (id, parent) in [("P", None), ("OLD", Some("P"))] {
                a.apply_create_block_at(id, "content", "back", parent, 0)
                    .unwrap();
            }
            a.stamp_moved_at("P", at).unwrap();
            let node = a.node_for("OLD").unwrap();
            leave(&mut a, left_at);
            last = Some(LastSeed {
                block_id: "OLD".to_owned(),
                node,
                at,
                left_at,
                taken: true,
            });
        }
        assert_eq!(a.last_seeds_taken(&ids(&["OLD"])), Vec::from_iter(last));
    }
}
