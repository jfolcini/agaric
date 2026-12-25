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
    ContainerID, ContainerTrait, ContainerType, Counter, Frontiers, ID, IdSpan, JsonChange,
    JsonMapOp, JsonOpContent, JsonTreeOp, Lamport, LoroDoc, LoroMap, LoroTree, LoroValue, PeerID,
    TreeID, TreeParentId, VersionVector,
};
use serde::{Deserialize, Serialize};

use super::attachments::{FIELD_CREATED_AT, FIELD_FILENAME, read_entry};
use super::{
    AttachmentFields, BLOCK_ATTACHMENTS_ROOT, BLOCK_PROPERTIES_ROOT, BLOCK_TAGS_ROOT,
    FIELD_BLOCK_ID, FIELD_CONTENT, FIELD_COPY_SAW, FIELD_DELETED_AT, FIELD_LEFT_AT, FIELD_MERGED,
    FIELD_MOVE_SAW, FIELD_MOVED_AT, FIELD_SEED_WROTE, LoroEngine, NO_EDIT, PAGE_ALIASES_ROOT,
    PropertyValue, read_deleted_at_meta, read_i64, read_string, read_text,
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

    /// It is on the node, not in a map kept by block, which twins share.
    pub fn is_on_the_node(&self) -> bool {
        matches!(self, Self::Text(_) | Self::Deleted(_) | Self::Place { .. })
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

/// What a move had not seen of this device's writes on one node of a block.
#[derive(Debug, Clone, PartialEq)]
pub struct Unseen {
    pub block_id: String,
    /// When a space move put the node in its doc, `0` for one no move brought:
    /// a block goes from node to node, so it orders the writes on them.
    pub came_at: i64,
    pub writes: Vec<BlockWrite>,
}

/// The blocks a space move put in this doc.
#[derive(Debug, Clone)]
pub struct Brought {
    pub at: i64,
    /// What the device that moved them had of each doc they were in.
    pub saw: MoveSaw,
    /// Each with the op that made its node.
    pub blocks: Vec<(String, ID)>,
}

/// A block a purge took from this doc, as [`LoroEngine::unseen_writes`]
/// answers for it.
#[derive(Debug, Clone, PartialEq)]
pub struct UnseenWrites {
    pub block_id: String,
    /// Its page left this doc for another space; `false` for a purge.
    pub left: bool,
    /// See [`Unseen::came_at`].
    pub came_at: i64,
    /// This device made the node, and the purge never saw that.
    pub created: bool,
    /// `writes` is the place alone that this device's own move gave it.
    pub as_seeded: bool,
    pub writes: Vec<BlockWrite>,
}

/// What a device that moved a block had of each doc the block was in: the
/// version vector by space id.
pub type MoveSaw = HashMap<String, Vec<u8>>;

/// One node a block has or had in a doc.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeTrace {
    pub block_id: String,
    pub node: TreeID,
    /// When a space move brought it here ([`LoroEngine::stamp_moved_at`]).
    pub moved_at: Option<i64>,
    /// The block whose purge took it, and when that one left for another
    /// space, if it did. `None` for a live node and for one merged into its
    /// twin, which goes on for it.
    pub purged: Option<(String, Option<i64>)>,
}

/// A node a block has or had in a doc.
pub struct BlockCopy {
    pub block_id: String,
    pub made: ID,
    pub live: bool,
    /// When a space move brought it here, if one did.
    pub moved_at: Option<i64>,
    /// How much of each other doc it was made from.
    pub saw: MoveSaw,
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

/// Nodes that went in one purge: the block, and whether its page left.
type Purged = Vec<(String, TreeID, bool)>;

/// The containers and keys a span of this device's ops wrote, each with the
/// number of the last op that did, short of its [`NO_EDIT`]s.
#[derive(Default)]
struct Touched {
    keys: HashMap<ContainerID, BTreeMap<String, Counter>>,
    texts: HashMap<ContainerID, Counter>,
    /// By node, the ops that placed it.
    placed: HashMap<TreeID, Vec<Counter>>,
}

impl Touched {
    fn by(doc: &LoroDoc, peer: PeerID, ops: Range<Counter>) -> Self {
        let changes = doc.export_json_in_id_span(IdSpan::new(peer, ops.start, ops.end));
        Self::in_changes(changes, &[])
    }

    /// Those of its user alone: a block's maps are kept by its id, so what a
    /// move seeded on a later node of it is in the maps of the one before.
    fn by_user(doc: &LoroDoc, peer: PeerID, ops: Range<Counter>) -> Self {
        let changes = doc.export_json_in_id_span(IdSpan::new(peer, ops.start, ops.end));
        let mut seeds = Vec::new();
        for op in changes.iter().flat_map(|change| &change.ops) {
            if let JsonOpContent::Map(JsonMapOp::Insert { key, .. }) = &op.content
                && key == FIELD_MOVED_AT
                && let ContainerID::Normal {
                    peer: by, counter, ..
                } = op.container
                && by == peer
            {
                seeds.push(counter..op.counter);
            }
        }
        Self::in_changes(changes, &seeds)
    }

    /// Without what `seeds` wrote in the maps kept by block.
    fn in_changes(changes: Vec<JsonChange>, seeds: &[Range<Counter>]) -> Self {
        let mut touched = Self::default();
        for change in changes {
            if change.msg.as_deref() == Some(NO_EDIT) {
                continue;
            }
            for op in change.ops {
                let seeded = matches!(op.container, ContainerID::Root { .. })
                    && seeds.iter().any(|seed| seed.contains(&op.counter));
                match op.content {
                    JsonOpContent::Map(_) if seeded => {}
                    JsonOpContent::Map(
                        JsonMapOp::Insert { key, .. } | JsonMapOp::Delete { key },
                    ) => {
                        let keys = touched.keys.entry(op.container).or_default();
                        keys.insert(key, op.counter);
                    }
                    JsonOpContent::Text(_) => {
                        touched.texts.insert(op.container, op.counter);
                    }
                    JsonOpContent::Tree(
                        JsonTreeOp::Create { target, .. } | JsonTreeOp::Move { target, .. },
                    ) => {
                        touched.placed.entry(target).or_default().push(op.counter);
                    }
                    _ => {}
                }
            }
        }
        touched
    }

    fn key(&self, map: &ContainerID, key: &str) -> Option<Counter> {
        self.keys.get(map)?.get(key).copied()
    }
}

impl LoroEngine {
    /// Record on `block_id`, about to be purged from this doc, that it left
    /// for another space at `at`: the time [`Self::stamp_moved_at`] gives it
    /// there.
    pub fn mark_left_at(&mut self, block_id: &str, at: i64) -> Result<(), AppError> {
        let failed = |e| AppError::validation(format!("loro: mark left_at on {block_id}: {e}"));
        let meta = self.get_block_map(block_id, "mark left_at")?;
        meta.insert(FIELD_LEFT_AT, LoroValue::from(at))
            .map_err(failed)?;
        self.doc.commit();
        Ok(())
    }

    /// Record on `block_id`, which a space move just put here, what the moving
    /// device had of each doc the block was in, as `(space, version vector)`:
    /// each device tells from it which of its writes the move had not
    /// seen ([`Self::brought_by_moves`]).
    pub fn note_what_the_move_saw(&mut self, block_id: &str, saw: MoveSaw) -> Result<(), AppError> {
        self.get_block_map(block_id, "note what the move saw")?
            .insert(FIELD_MOVE_SAW, saw_to_loro(saw))
            .map_err(|e| AppError::validation(format!("loro: move_saw on {block_id}: {e}")))?;
        self.doc.commit();
        Ok(())
    }

    /// Record on `block_id`, which goes where a space move took its page, how
    /// much of these docs the copy is from, where the move's own
    /// [`Self::note_what_the_move_saw`] does not tell: its rows waited for a new
    /// copy, or it was under a copy that a later move outdid.
    pub fn note_what_the_copy_saw(&mut self, block_id: &str, saw: MoveSaw) -> Result<(), AppError> {
        self.get_block_map(block_id, "note what the copy saw")?
            .insert(FIELD_COPY_SAW, saw_to_loro(saw))
            .map_err(|e| AppError::validation(format!("loro: copy_saw on {block_id}: {e}")))?;
        self.doc.commit();
        Ok(())
    }

    /// Record on `block_id`, which a space move just took along, what this device
    /// had written on it while no doc held it: only the seed has it.
    pub fn note_writes_in_the_seed(
        &mut self,
        block_id: &str,
        writes: &[BlockWrite],
    ) -> Result<(), AppError> {
        self.get_block_map(block_id, "note writes in the seed")?
            .insert(FIELD_SEED_WROTE, serde_json::to_string(writes)?)
            .map_err(|e| AppError::validation(format!("loro: seed_wrote on {block_id}: {e}")))?;
        self.doc.commit();
        Ok(())
    }

    /// The blocks a move put here on a node that came since the doc `had` this
    /// much.
    pub(super) fn arrived_by_moves(&self, had: &VersionVector) -> BTreeSet<String> {
        let nodes = self.tree().nodes().into_iter();
        nodes
            .filter(|node| !had.includes_id(ID::new(node.peer, node.counter)))
            .filter(|node| self.node_i64(*node, FIELD_MOVED_AT).is_some())
            .filter_map(|node| self.block_id_of(node))
            .collect()
    }

    /// Every node each of `asked` has or had here, with what it is a copy of.
    pub fn copies_made_from(&self, asked: &HashSet<&str>) -> Vec<BlockCopy> {
        let tree = self.tree();
        let mut saws = HashMap::new();
        let mut copies = Vec::new();
        for node in tree.nodes() {
            let Ok(meta) = tree.get_meta(node) else {
                continue;
            };
            let at = read_i64(&meta, FIELD_MOVED_AT).ok();
            if let (Some(at), Some(saw)) = (at, read_saw(&meta, FIELD_MOVE_SAW)) {
                saws.insert((at, node.peer), saw);
            }
            if let Ok(block_id) = read_string(&meta, FIELD_BLOCK_ID)
                && asked.contains(block_id.as_str())
            {
                copies.push(BlockCopy {
                    live: self.node_for(&block_id) == Some(node),
                    block_id,
                    made: ID::new(node.peer, node.counter),
                    moved_at: at,
                    saw: read_saw(&meta, FIELD_COPY_SAW).unwrap_or_default(),
                });
            }
        }
        for copy in &mut copies {
            let of_the_move = copy.moved_at.and_then(|at| saws.get(&(at, copy.made.peer)));
            for (doc, saw) in of_the_move.into_iter().flatten() {
                let less = copy.saw.entry(doc.clone());
                less.or_insert_with(|| saw.clone());
            }
        }
        copies
    }

    /// Put `block_id`, that a merge takes along with its parent, where
    /// [`Self::place_after`] does. This device's user did not.
    pub fn take_along(
        &mut self,
        block_id: &str,
        parent: &str,
        after: &[String],
    ) -> Result<(), AppError> {
        self.doc.set_next_commit_message(NO_EDIT);
        self.place_after(block_id, parent, after)
    }

    /// The nodes a move put here ([`Self::note_what_the_move_saw`]) that came
    /// since the doc `had` this much, and the live ones, of `asked`, by move
    /// and [`Self::note_what_the_copy_saw`].
    /// One whose page went on before it came is among them, and so is one
    /// merged into its twin: twins share the maps of their block, where its
    /// seed can have won.
    pub fn brought_by_moves(&self, asked: &HashSet<&str>, had: &VersionVector) -> Vec<Brought> {
        let tree = self.tree();
        let mut saws = HashMap::new();
        type Copies = BTreeMap<Vec<(String, Vec<u8>)>, Vec<(String, ID)>>;
        let mut moves: BTreeMap<(i64, PeerID), Copies> = BTreeMap::new();
        for node in tree.nodes() {
            let made = ID::new(node.peer, node.counter);
            let arrived = !had.includes_id(made);
            let Ok(meta) = tree.get_meta(node) else {
                continue;
            };
            let Ok(at) = read_i64(&meta, FIELD_MOVED_AT) else {
                continue;
            };
            if let Some(saw) = read_saw(&meta, FIELD_MOVE_SAW) {
                saws.insert((at, node.peer), saw);
            }
            if let Ok(block_id) = read_string(&meta, FIELD_BLOCK_ID)
                && asked.contains(block_id.as_str())
                && (arrived || self.node_for(&block_id) == Some(node))
            {
                let less = read_saw(&meta, FIELD_COPY_SAW).unwrap_or_default();
                let mut less: Vec<_> = less.into_iter().collect();
                less.sort_unstable();
                let copies = moves.entry((at, node.peer)).or_default();
                copies.entry(less).or_default().push((block_id, made));
            }
        }
        let mut brought = Vec::new();
        for ((at, peer), copies) in moves {
            let saw = saws.get(&(at, peer));
            for (less, blocks) in copies {
                let mut saw = saw.cloned().unwrap_or_default();
                saw.extend(less);
                if saw.is_empty() {
                    continue;
                }
                brought.push(Brought { at, saw, blocks });
            }
        }
        brought
    }

    /// What this device wrote on each of `block_ids` in this doc, short of its
    /// op number `until`, that a move which had `saw` of this doc, nothing for
    /// `None`, had not seen: for each node the block has or had here. The seed
    /// of a move made here is no write.
    pub fn writes_unseen_with(
        &self,
        space_id: &str,
        block_ids: &HashSet<&str>,
        saw: Option<&[u8]>,
        until: Option<Counter>,
    ) -> Result<Vec<Unseen>, AppError> {
        let saw = saw.map(VersionVector::decode).transpose();
        let saw = saw.map_err(|e| AppError::validation(format!("loro: move_saw: {e}")))?;
        let seen = saw.unwrap_or_default().get(&self.doc.peer_id()).copied();
        let seen = seen.unwrap_or(0);
        let until = until.unwrap_or_else(|| self.own_ops());
        if seen >= until {
            return Ok(Vec::new());
        }
        let mut nodes: Vec<(String, TreeID, Range<Counter>)> = Vec::new();
        // The maps are kept by block: what came before the node is on another.
        let from = |node: TreeID| seen.max(self.own_ops_before(ID::new(node.peer, node.counter)));
        let mut own_deletes = OwnDeletes::since(self, seen..until);
        for (block_id, purges) in self.purges(block_ids) {
            for purge in purges {
                // This device's own purge, where another's came last too: it
                // emptied the maps.
                let own = own_deletes.first_of(self, purge.node)?;
                let until = until.min(self.own_ops_before(purge.op));
                let until = own.map_or(until, |own| until.min(own));
                nodes.push((block_id.clone(), purge.node, from(purge.node)..until));
            }
        }
        for block_id in block_ids {
            if let Some(node) = self.node_for(block_id) {
                nodes.push(((*block_id).to_owned(), node, from(node)..until));
            }
        }
        let mut readers = BTreeMap::new();
        let mut unseen = Vec::new();
        for (block_id, node, ops) in nodes {
            if ops.is_empty() {
                continue;
            }
            let reader = readers
                .entry((ops.start, ops.end))
                .or_insert_with(|| OwnWrites::since(self, space_id, ops));
            let writes = reader.on(&block_id, node)?;
            if !writes.is_empty() {
                unseen.push(Unseen {
                    block_id,
                    came_at: self.came_at(node),
                    writes,
                });
            }
        }
        unseen.sort_by(|a, b| (&a.block_id, a.came_at).cmp(&(&b.block_id, b.came_at)));
        Ok(unseen)
    }

    /// What this device wrote on each of `block_ids` that the purge of the
    /// block from this doc had not seen, for each node it has had here, the one
    /// purged first at the front. Text answers as both devices left it. The doc
    /// `had` a purge
    /// before the import that took the blocks: what that one missed was named
    /// then.
    pub fn unseen_writes(
        &self,
        space_id: &str,
        block_ids: &HashSet<&str>,
        had: &VersionVector,
    ) -> Result<Vec<UnseenWrites>, AppError> {
        let own = self.doc.peer_id();
        let mut by_cut: BTreeMap<(ID, ID), Purged> = BTreeMap::new();
        let mut at_cut = BTreeMap::new();
        for (block_id, purges) in self.purges(block_ids) {
            let Some(last) = purges.last() else { continue };
            let gone = self.left_at(last.top).is_none();
            let last = last.op;
            for purge in purges {
                let left = !gone && self.left_at(purge.top).is_some();
                let answered = had.includes_id(purge.op) || self.was_merged(purge.node);
                if answered && self.contains_block(&block_id) {
                    continue;
                }
                let cut = if had.includes_id(purge.op) {
                    last
                } else {
                    purge.op
                };
                let purged = (block_id.clone(), purge.node, left);
                let took = self.took_it_before(cut, purge.node, &mut at_cut)?;
                let cuts = (cut, took.unwrap_or(cut));
                by_cut.entry(cuts).or_default().push(purged);
            }
        }
        let mut unseen = Vec::new();
        for ((cut, took), purged) in by_cut {
            // The import itself writes, to merge twins.
            let until = self.own_ops_before(cut);
            let until = until.min(had.get(&own).copied().unwrap_or(0));
            let seen = self.own_ops_seen_by(took);
            if seen >= until {
                continue;
            }
            let mut readers = BTreeMap::new();
            for (block_id, node, left) in purged {
                // The maps are kept by block: what came before the node is on
                // another.
                let from = seen.max(self.own_ops_before(ID::new(node.peer, node.counter)));
                if from >= until {
                    continue;
                }
                let reader = readers
                    .entry(from)
                    .or_insert_with(|| OwnWrites::since(self, space_id, from..until));
                let created = node.peer == own && node.counter >= seen;
                let seeded = created && self.node_i64(node, FIELD_MOVED_AT).is_some();
                let mut place = None;
                if created {
                    let tree = reader.own_doc()?.get_tree(super::BLOCKS_TREE_ROOT);
                    place = self.own_place_in(&tree, node, (&reader.touched, seen));
                }
                // The rows of a block created here have the rest.
                let writes = if created && !seeded {
                    place.take().into_iter().collect()
                } else {
                    reader.on(&block_id, node)?
                };
                let of = |writes: Vec<BlockWrite>, as_seeded| UnseenWrites {
                    block_id: block_id.clone(),
                    left,
                    came_at: self.came_at(node),
                    created,
                    as_seeded,
                    writes,
                };
                let placed = writes.iter().any(|w| matches!(w, BlockWrite::Place { .. }));
                unseen.extend(place.filter(|_| !placed).map(|place| of(vec![place], true)));
                if created || !writes.is_empty() {
                    unseen.push(of(writes, false));
                }
            }
        }
        unseen.sort_by(|a, b| (&a.block_id, a.came_at).cmp(&(&b.block_id, b.came_at)));
        Ok(unseen)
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

    /// A block's properties, tags, aliases and files hang on its id, so the
    /// purge of one node of it takes those a later move seeded on another along
    /// when neither device had seen the other. Put them back where the two
    /// meet: the import, before which the doc `had` this much, brought the seed
    /// (`asked`),
    /// or the purge, which `took` a map of the block, or keys of one (`thinned`):
    /// the two can have written in turn. So does the device whose
    /// user dragged the block off the page the purge took: it alone, as another
    /// would write over what is set there next. Returns whether it did.
    pub(super) fn bring_back_taken_maps(
        &mut self,
        mut asked: BTreeSet<String>,
        (took, thinned): (&HashSet<String>, &HashSet<String>),
        had: &VersionVector,
    ) -> Result<bool, AppError> {
        asked.extend(thinned.iter().cloned());
        if asked.is_empty() && took.is_empty() {
            return Ok(false);
        }
        // No purge of a node it had, none took anything.
        let before = self.purges(&asked.iter().map(String::as_str).collect());
        asked.retain(|id| before.contains_key(id));
        asked.extend(took.iter().cloned());
        let mut writes = Vec::new();
        // By the peer whose seed came, `None` for what was here.
        let mut views: BTreeMap<Option<PeerID>, LoroDoc> = BTreeMap::new();
        let mut touched: HashMap<PeerID, (Touched, Touched)> = HashMap::new();
        for id in &asked {
            let Some(node) = self.node_for(id) else {
                continue;
            };
            let dragged = took.contains(id) && self.placed_by_own_user(node, &mut touched);
            if !dragged && self.node_i64(node, FIELD_MOVED_AT).is_none() {
                continue;
            }
            let made = ID::new(node.peer, node.counter);
            let from = (!had.includes_id(made)).then_some(node.peer);
            for root in [
                BLOCK_PROPERTIES_ROOT,
                BLOCK_TAGS_ROOT,
                PAGE_ALIASES_ROOT,
                BLOCK_ATTACHMENTS_ROOT,
            ] {
                if let std::collections::btree_map::Entry::Vacant(view) = views.entry(from) {
                    let then = from.map_or_else(
                        || self.doc.vv_to_frontiers(had),
                        |peer| Frontiers::from_id(ID::new(peer, self.ops_of(peer) - 1)),
                    );
                    view.insert(fork_at(&self.doc, &then)?);
                }
                let Some(then) = map_in(&views[&from].get_map(root), id) else {
                    continue;
                };
                let seen = (!dragged).then_some(made);
                let taken = self.taken_from((root, id), &then, (seen, had), &mut touched)?;
                writes.extend(taken.into_iter().map(|write| (id.clone(), write)));
            }
        }
        for (id, write) in &writes {
            self.doc.set_next_commit_message(NO_EDIT);
            self.apply_block_write(id, write)?;
        }
        Ok(!writes.is_empty())
    }

    /// What `then`, `id`'s map under `root` as it was, held that it does not show
    /// now, short of what a device took off that had seen the node `made`; for
    /// none, short of what a user took off since the doc `had` this much.
    fn taken_from(
        &self,
        (root, id): (&str, &str),
        then: &LoroMap,
        (made, had): (Option<ID>, &VersionVector),
        touched: &mut HashMap<PeerID, (Touched, Touched)>,
    ) -> Result<Vec<BlockWrite>, AppError> {
        let shown = map_in(&self.doc.get_map(root), id);
        let shown = shown.map(|map| all_in(root, &map)).transpose()?;
        let now = self.doc.get_map(then.id());
        let hidden = all_in(root, &now)?;
        let mut taken = Vec::new();
        for (key, write) in all_in(root, then)? {
            let has =
                |(other, held): &(String, BlockWrite)| *other == key && held.adds() == write.adds();
            if shown.iter().flatten().any(has) {
                continue;
            }
            // An attachment is a map of its own, deleted by a mark in it.
            let (map, slot) = match map_in(&now, &key) {
                Some(entry) => (entry, FIELD_DELETED_AT),
                None => (now.clone(), key.as_str()),
            };
            let by = map.get_last_editor(slot);
            let unset = !hidden.iter().any(has);
            let taken_off = unset
                && by.is_some_and(|peer| {
                    let (any, edits) = self.touched_by(peer, touched);
                    let last = |touched: &Touched| {
                        let op = touched.key(&map.id(), slot);
                        op.map(|op| ID::new(peer, op))
                    };
                    match made {
                        Some(made) => last(any).is_some_and(|op| self.had_seen(op, made)),
                        None => last(edits).is_some_and(|op| !had.includes_id(op)),
                    }
                });
            if !taken_off {
                taken.push(write);
            }
        }
        Ok(taken)
    }

    /// All that `peer` wrote, and that short of its [`NO_EDIT`]s.
    fn touched_by<'t>(
        &self,
        peer: PeerID,
        touched: &'t mut HashMap<PeerID, (Touched, Touched)>,
    ) -> &'t (Touched, Touched) {
        touched.entry(peer).or_insert_with(|| {
            let ops = IdSpan::new(peer, 0, self.ops_of(peer));
            let mut changes = self.doc.export_json_in_id_span(ops);
            let edits = Touched::in_changes(changes.clone(), &[]);
            changes.iter_mut().for_each(|change| change.msg = None);
            (Touched::in_changes(changes, &[]), edits)
        })
    }

    /// This device's user put `node`, or one above it, where it is.
    fn placed_by_own_user(
        &self,
        node: TreeID,
        touched: &mut HashMap<PeerID, (Touched, Touched)>,
    ) -> bool {
        let own = self.doc.peer_id();
        let tree = self.tree();
        let (_, edits) = self.touched_by(own, touched);
        chain_in(&tree, node).any(|node| {
            let placed = edits.placed.get(&node).and_then(|ops| ops.last());
            let last = tree.get_last_move_id(&node);
            let made = ID::new(node.peer, node.counter);
            placed.is_some_and(|op| {
                let op = ID::new(own, *op);
                last == Some(op) && op != made
            })
        })
    }

    /// The device that wrote `op` had `other` by then.
    fn had_seen(&self, op: ID, other: ID) -> bool {
        let had = self.doc.frontiers_to_vv(&Frontiers::from_id(op));
        had.is_some_and(|had| had.includes_id(other))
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

    /// The doc still has a map of `block_id`'s properties or tags.
    pub fn has_properties_or_tags(&self, block_id: &str) -> bool {
        [BLOCK_PROPERTIES_ROOT, BLOCK_TAGS_ROOT]
            .iter()
            .any(|root| self.doc.get_map(*root).get(block_id).is_some())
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
                let top = self.went_with(self.top_of(node));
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
        let path: Vec<TreeID> = chain_in(&tree, node).collect();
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

    /// A move at `at` had brought `block_id` here, and a later one to this
    /// same space has written its own time over that.
    pub fn was_moved_here_before(&self, block_id: &str, at: i64) -> bool {
        let tree = self.tree();
        let of_block = |node: &TreeID| self.block_id_of(*node).as_deref() == Some(block_id);
        let later = |node: &TreeID| self.node_i64(*node, FIELD_MOVED_AT) > Some(at);
        let nodes = tree.nodes().into_iter();
        let metas: Vec<ContainerID> = nodes
            .filter(|node| of_block(node) && later(node))
            .filter_map(|node| Some(tree.get_meta(node).ok()?.id()))
            .collect();
        if metas.is_empty() {
            return false;
        }
        let ends = self.doc.oplog_vv();
        ends.iter().any(|(peer, end)| {
            let changes = self.doc.export_json_in_id_span(IdSpan::new(*peer, 0, *end));
            let mut ops = changes.into_iter().flat_map(|change| change.ops);
            ops.any(|op| match op.content {
                JsonOpContent::Map(JsonMapOp::Insert { key, value }) => {
                    key == FIELD_MOVED_AT
                        && value == LoroValue::from(at)
                        && metas.contains(&op.container)
                }
                _ => false,
            })
        })
    }

    /// Those of `block_ids` that a delete of this device's took from this doc
    /// last.
    pub fn taken_here(&self, block_ids: &HashSet<&str>) -> Vec<String> {
        let own = self.doc.peer_id();
        let here = |purges: &Vec<Purge>| purges.last().is_some_and(|last| last.op.peer == own);
        let purges = self.purges(block_ids).into_iter();
        purges
            .filter_map(|(id, p)| here(&p).then_some(id))
            .collect()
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

    /// [`Self::apply_block_write`] for a write this device carries here. It
    /// leaves an op of its own also where the doc holds the same already: the
    /// next move is asked what it had seen, and an earlier write on the same
    /// slot, in the doc the block left, would be all there is.
    pub fn carry_block_write(
        &mut self,
        block_id: &str,
        write: &BlockWrite,
    ) -> Result<(), AppError> {
        let before = self.own_ops();
        self.apply_block_write(block_id, write)?;
        if self.own_ops() > before {
            return Ok(());
        }
        let Some(node) = self.node_for(block_id) else {
            return Ok(());
        };
        let other = match write {
            BlockWrite::Place { .. } => {
                let tree = self.tree();
                let parent = tree.parent(node);
                let siblings = parent.and_then(|parent| tree.children(parent));
                let at = siblings.and_then(|all| all.iter().position(|one| *one == node));
                // A move to where it is writes nothing.
                tree.mov(node, TreeParentId::Root).map_err(|e| {
                    AppError::validation(format!("loro: place {block_id} again: {e}"))
                })?;
                return self.move_block_impl(block_id, node, parent, at.unwrap_or(0));
            }
            BlockWrite::Text(text) => BlockWrite::Text(format!("{text} ")),
            BlockWrite::Property { key, value } => BlockWrite::Property {
                key: key.clone(),
                value: match value {
                    Some(_) => None,
                    None => Some(PropertyValue::Str(String::new())),
                },
            },
            BlockWrite::Tag { id, on } => BlockWrite::Tag {
                id: id.clone(),
                on: !on,
            },
            BlockWrite::Alias { alias, on } => BlockWrite::Alias {
                alias: alias.clone(),
                on: !on,
            },
            BlockWrite::File {
                id,
                fields,
                deleted_at,
            } => BlockWrite::File {
                id: id.clone(),
                fields: fields.clone(),
                deleted_at: deleted_at.xor(Some(0)),
            },
            BlockWrite::Deleted(at) => BlockWrite::Deleted(at.xor(Some(0))),
        };
        self.apply_block_write(block_id, &other)?;
        self.apply_block_write(block_id, write)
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

    pub(super) fn came_at(&self, node: TreeID) -> i64 {
        self.node_i64(node, FIELD_MOVED_AT).unwrap_or(0)
    }

    /// When the block of the purged `node` left for another space. One merged
    /// into another node went where that one did.
    fn left_at(&self, node: TreeID) -> Option<i64> {
        self.node_i64(self.went_with(node), FIELD_LEFT_AT)
    }

    fn went_with(&self, node: TreeID) -> TreeID {
        if !self.was_merged(node) {
            return node;
        }
        let last = self.block_id_of(node).and_then(|block_id| {
            let asked = std::iter::once(block_id.as_str()).collect();
            let purges = self.purges(&asked).remove(&block_id)?;
            Some(purges.last()?.top)
        });
        last.unwrap_or(node)
    }

    fn node_i64(&self, node: TreeID, field: &str) -> Option<i64> {
        read_i64(&self.tree().get_meta(node).ok()?, field).ok()
    }

    pub(super) fn block_id_of(&self, node: TreeID) -> Option<String> {
        read_string(&self.tree().get_meta(node).ok()?, FIELD_BLOCK_ID).ok()
    }

    /// The node at the top of `node`'s chain: the deleted one, for a purged
    /// node.
    fn top_of(&self, node: TreeID) -> TreeID {
        chain_in(&self.tree(), node).last().unwrap_or(node)
    }

    /// The doc right before this device's op number `op`.
    fn right_before(&self, op: Counter) -> Frontiers {
        let id = ID::new(self.doc.peer_id(), op);
        match self.doc.get_change(id) {
            Some(change) if change.id == id => change.deps,
            _ => Frontiers::from_id(id.inc(-1)),
        }
    }

    pub fn oplog_vv(&self) -> VersionVector {
        self.doc.oplog_vv()
    }

    /// How many ops this device has written in this doc.
    pub fn own_ops(&self) -> Counter {
        self.ops_of(self.doc.peer_id())
    }

    fn ops_of(&self, peer: PeerID) -> Counter {
        self.doc.oplog_vv().get(&peer).copied().unwrap_or(0)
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
        chain_in(&tree, node)
            .take_while(|node| *node != top)
            .filter_map(|node| unseen_drag(node).or_else(|| self.voided_by(node, unseen_drag)))
            .max_by_key(|op| self.lamport_of(*op))
    }

    /// The `unseen_drag` that put a block under `node` which this device had put
    /// `node` under: of the two, that would make a ring, the later one is void.
    fn voided_by(&self, node: TreeID, unseen_drag: impl Fn(TreeID) -> Option<ID>) -> Option<ID> {
        let tree = self.tree();
        let mut pending = tree.children(TreeParentId::Node(node)).unwrap_or_default();
        while let Some(under) = pending.pop() {
            if let Some(op) = unseen_drag(under) {
                let unseen = self.own_ops_seen_by(op)..self.own_ops();
                let own = Touched::by(&self.doc, self.doc.peer_id(), unseen);
                if own.placed.contains_key(&node) {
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

    /// The delete that had taken `node` when the device made the later one at
    /// `cut`: a drag it had not seen put the block under what that one took. It
    /// had seen what was written on the block since, but on none of its pages.
    fn took_it_before(
        &self,
        cut: ID,
        node: TreeID,
        at_cut: &mut BTreeMap<ID, LoroDoc>,
    ) -> Result<Option<ID>, AppError> {
        let tree = self.tree();
        let Some(had) = self.doc.frontiers_to_vv(&Frontiers::from_id(cut)) else {
            return Ok(None);
        };
        let unseen = |node| {
            tree.get_last_move_id(&node)
                .is_some_and(|op| !had.includes_id(op))
        };
        if !chain_in(&tree, node).any(unseen) {
            return Ok(None);
        }
        let then = match at_cut.entry(cut) {
            Entry::Occupied(then) => then.into_mut(),
            Entry::Vacant(then) => then.insert(fork_at(&self.doc, &Frontiers::from_id(cut))?),
        };
        let then = then.get_tree(super::BLOCKS_TREE_ROOT);
        if !matches!(then.is_node_deleted(&node), Ok(true)) {
            return Ok(None);
        }
        let top = chain_in(&then, node).last().unwrap_or(node);
        Ok(then.get_last_move_id(&top))
    }

    pub(super) fn was_merged(&self, node: TreeID) -> bool {
        let meta = self.tree().get_meta(node);
        meta.is_ok_and(|meta| meta.get(FIELD_MERGED).is_some())
    }

    /// Where this device put `node`, when one of the ops it `touched` the doc
    /// with, its number `since` or later, placed it and no other device has
    /// after.
    fn own_place_in(
        &self,
        tree: &LoroTree,
        node: TreeID,
        (touched, since): (&Touched, Counter),
    ) -> Option<BlockWrite> {
        let placed = touched.placed.get(&node).and_then(|ops| ops.last());
        let placed_here = placed.is_some_and(|op| *op >= since)
            && tree
                .get_last_move_id(&node)
                .is_some_and(|op| op.peer == self.doc.peer_id());
        let (true, Some(TreeParentId::Node(under))) = (placed_here, tree.parent(node)) else {
            return None;
        };
        // Another device had put that block under this one: its drag stands, and
        // this one is where it was.
        let block_id = self.block_id_of(node);
        let now = self.tree();
        let was = chain_in(&now, under).find(|above| self.block_id_of(*above) == block_id);
        let (tree, node, under) = match was.map(|was| (was, now.parent(was))) {
            Some((was, Some(TreeParentId::Node(under)))) => (&now, was, under),
            Some(_) => return None,
            None => (tree, node, under),
        };
        let siblings = tree.children(TreeParentId::Node(under)).unwrap_or_default();
        let before = siblings.iter().take_while(|sibling| **sibling != node);
        let mut after: Vec<String> = before.filter_map(|s| self.block_id_of(*s)).collect();
        after.reverse();
        self.block_id_of(under)
            .map(|parent| BlockWrite::Place { parent, after })
    }
}

/// The nodes this device's ops deleted, in order, each with the number of the
/// op and the doc right before it, forked when asked for.
struct OwnDeletes(Vec<(Counter, TreeID, Option<LoroDoc>)>);

impl OwnDeletes {
    fn since(engine: &LoroEngine, ops: Range<Counter>) -> Self {
        let mut deletes = Vec::new();
        let span = IdSpan::new(engine.doc.peer_id(), ops.start, ops.end);
        for change in engine.doc.export_json_in_id_span(span) {
            for op in change.ops {
                if let JsonOpContent::Tree(JsonTreeOp::Delete { target }) = op.content {
                    deletes.push((op.counter, target, None));
                }
            }
        }
        Self(deletes)
    }

    /// The first that took `node`, itself or with one above it then: another
    /// device can have deleted it by itself since.
    fn first_of(&mut self, engine: &LoroEngine, node: TreeID) -> Result<Option<Counter>, AppError> {
        for (op, target, then) in &mut self.0 {
            if *target == node {
                return Ok(Some(*op));
            }
            if then.is_none() {
                let before = engine.right_before(*op);
                *then = Some(fork_at(&engine.doc, &before)?);
            }
            let Some(then) = then else { continue };
            let tree = then.get_tree(super::BLOCKS_TREE_ROOT);
            if tree.contains(node) && chain_in(&tree, node).any(|above| above == *target) {
                return Ok(Some(*op));
            }
        }
        Ok(None)
    }
}

/// `node` and the nodes above it.
fn chain_in(tree: &LoroTree, node: TreeID) -> impl Iterator<Item = TreeID> {
    std::iter::successors(Some(node), move |node| match tree.parent(*node) {
        Some(TreeParentId::Node(parent)) => Some(parent),
        _ => None,
    })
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
    /// Leave out what another device has written over.
    standing: bool,
    /// The space whose doc it is.
    space_id: &'a str,
    /// What the other devices wrote, for those it had to ask about.
    others: HashMap<PeerID, Touched>,
}

impl<'a> OwnWrites<'a> {
    fn since(engine: &'a LoroEngine, space_id: &'a str, ops: Range<Counter>) -> Self {
        let touched = Touched::by_user(&engine.doc, engine.doc.peer_id(), ops.clone());
        Self {
            engine,
            ops,
            touched,
            own: None,
            standing: false,
            space_id,
            others: HashMap::new(),
        }
    }

    /// Reads them off the doc as it is. The maps are kept by block, so a write
    /// on a node purged since can be in the one its live node has.
    fn standing(engine: &'a LoroEngine, from: Counter) -> Self {
        Self {
            own: Some(engine.doc.clone()),
            standing: true,
            ..Self::since(engine, "", from..engine.own_ops())
        }
    }

    fn on(&mut self, block_id: &str, node: TreeID) -> Result<Vec<BlockWrite>, AppError> {
        let mut writes = Vec::new();
        let meta = self
            .engine
            .tree()
            .get_meta(node)
            .map_err(|e| AppError::validation(format!("loro: writes on {block_id}: {e}")))?;
        // A move made here ends its seed of the block with this.
        let seeded = self.touched.key(&meta.id(), FIELD_MOVED_AT);
        let from = seeded.map_or(self.ops.start, |op| self.ops.start.max(op));
        if from >= self.ops.end {
            return Ok(writes);
        }
        if seeded.is_some()
            && let Ok(in_seed) = read_string(&meta, FIELD_SEED_WROTE)
        {
            writes = serde_json::from_str(&in_seed)?;
        }
        let in_seed = writes.len();
        // Another device's move of the node, its delete included, hides ours.
        let tree = self.own_doc()?.get_tree(super::BLOCKS_TREE_ROOT);
        let placed = (&self.touched, from);
        writes.extend(self.engine.own_place_in(&tree, node, placed));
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
                let map = self.as_written((BLOCK_PROPERTIES_ROOT, block_id), &map, &key)?;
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
                let map = self.as_written((PAGE_ALIASES_ROOT, block_id), &map, &key)?;
                let alias = read_string(&map, &key).ok();
                let on = alias.is_some();
                let alias = alias.unwrap_or(key);
                writes.push(BlockWrite::Alias { alias, on });
            }
        }
        writes.extend(self.files(block_id, from)?);
        let later = writes.split_off(in_seed);
        writes.retain(|write| !later.iter().any(|later| later.same_slot(write)));
        writes.extend(later);
        Ok(writes)
    }

    /// What this device wrote to `keys` of `block_id`'s tag map.
    fn tags(
        &mut self,
        block_id: &str,
        map: &LoroMap,
        keys: BTreeSet<String>,
    ) -> Result<Vec<BlockWrite>, AppError> {
        let (mut off, mut on) = (Vec::new(), Vec::new());
        for key in keys {
            let map = &self.as_written((BLOCK_TAGS_ROOT, block_id), map, &key)?;
            if let Ok(id) = read_string(map, &key) {
                on.push(BlockWrite::Tag { id, on: true });
            } else if let Some(op) = self.touched.key(&map.id(), &key)
                && let Some(id) = self.tag_before(op, block_id, &key)?
            {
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

    /// `map`, `block_id`'s under `root`, as this device last wrote `key` of it,
    /// when a device that had not seen that wrote over it: a move that brought
    /// the block back seeds the map it had here. Else `map`.
    fn as_written(
        &mut self,
        (root, block_id): (&str, &str),
        map: &LoroMap,
        key: &str,
    ) -> Result<LoroMap, AppError> {
        let own = self.engine.doc.peer_id();
        let (Some(op), Some(editor)) = (
            self.touched.key(&map.id(), key),
            map.get_last_editor(key).filter(|peer| *peer != own),
        ) else {
            return Ok(map.clone());
        };
        let op = ID::new(own, op);
        if self.standing || self.wrote_over(block_id, (map, key, editor), op)? {
            return Ok(map.clone());
        }
        let then = fork_at(&self.engine.doc, &Frontiers::from_id(op))?;
        Ok(map_in(&then.get_map(root), block_id).unwrap_or_else(|| map.clone()))
    }

    /// `editor`, the last to write `key` of `map`, had seen `op`; for the seed
    /// of a move, the copy it was made from had.
    fn wrote_over(
        &mut self,
        block_id: &str,
        (map, key, editor): (&LoroMap, &str, PeerID),
        op: ID,
    ) -> Result<bool, AppError> {
        let engine = self.engine;
        let theirs = self
            .others
            .entry(editor)
            .or_insert_with(|| Touched::by(&engine.doc, editor, 0..engine.ops_of(editor)));
        let Some(last) = theirs.key(&map.id(), key) else {
            return Ok(false);
        };
        for copy in engine.copies_made_from(&std::iter::once(block_id).collect()) {
            let node = TreeID::new(copy.made.peer, copy.made.counter);
            let meta = engine.tree().get_meta(node).map_err(|e| {
                AppError::validation(format!("loro: who wrote over {block_id}: {e}"))
            })?;
            let seeded = theirs.key(&meta.id(), FIELD_MOVED_AT);
            let in_seed = node.peer == editor
                && node.counter <= last
                && seeded.is_some_and(|seeded| last <= seeded);
            if in_seed {
                let saw = copy.saw.get(self.space_id);
                let saw = saw.and_then(|saw| VersionVector::decode(saw).ok());
                return Ok(saw.is_some_and(|saw| saw.includes_id(op)));
            }
        }
        Ok(engine.had_seen(ID::new(editor, last), op))
    }

    /// `block_id`'s map under `root` as of the last op it reads.
    fn map(&mut self, root: &str, block_id: &str) -> Result<Option<LoroMap>, AppError> {
        let root = self.own_doc()?.get_map(root);
        let map = map_in(&root, block_id);
        if map.is_some() || self.standing {
            return Ok(map);
        }
        // The purge of another node of the block took it.
        let id = ContainerID::new_mergeable(&root.id(), block_id, ContainerType::Map);
        // An attachment is a map of its own in it, named after it.
        let within = |map: &ContainerID| map.name().starts_with(id.name().as_str());
        let touched = self.touched.keys.iter().filter(|(map, _)| match map {
            ContainerID::Root { .. } => within(map),
            ContainerID::Normal { .. } => false,
        });
        let Some(last) = touched.flat_map(|(_, keys)| keys.values()).max() else {
            return Ok(None);
        };
        let then = ID::new(self.engine.doc.peer_id(), *last);
        let then = fork_at(&self.engine.doc, &Frontiers::from_id(then))?;
        let map = map_in(&then.get_map(root.id()), block_id);
        Ok(map)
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

    /// The tag `key` named on `block_id` right before this device's `op`.
    fn tag_before(
        &self,
        op: Counter,
        block_id: &str,
        key: &str,
    ) -> Result<Option<String>, AppError> {
        let doc = fork_at(&self.engine.doc, &self.engine.right_before(op))?;
        let tags = map_in(&doc.get_map(BLOCK_TAGS_ROOT), block_id);
        Ok(tags.and_then(|tags| read_string(&tags, key).ok()))
    }
}

/// Everything `map`, a block's under `root`, holds, by key, as writes on the
/// block.
fn all_in(root: &str, map: &LoroMap) -> Result<Vec<(String, BlockWrite)>, AppError> {
    let mut keys = Vec::new();
    map.for_each(|key, _| keys.push(key.to_owned()));
    let mut writes = Vec::new();
    for key in keys {
        let write = match root {
            BLOCK_PROPERTIES_ROOT => {
                let value = map.get(&key).and_then(|v| v.into_value().ok());
                let value = value.map(PropertyValue::from_loro).transpose()?;
                BlockWrite::Property {
                    key: key.clone(),
                    value,
                }
            }
            BLOCK_TAGS_ROOT => BlockWrite::Tag {
                id: read_string(map, &key)?,
                on: true,
            },
            PAGE_ALIASES_ROOT => BlockWrite::Alias {
                alias: read_string(map, &key)?,
                on: true,
            },
            _ => {
                let Some(entry) = map_in(map, &key) else {
                    continue;
                };
                let entry = read_entry(&entry, &key)?;
                if entry.deleted_at.is_some() {
                    continue;
                }
                BlockWrite::File {
                    id: key.clone(),
                    fields: entry.fields,
                    deleted_at: None,
                }
            }
        };
        writes.push((key, write));
    }
    Ok(writes)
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

pub(super) fn fork_at(doc: &LoroDoc, then: &Frontiers) -> Result<LoroDoc, AppError> {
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
        engine.mark_left_at("P", at).unwrap();
        engine.apply_purge_block("P").unwrap();
    }

    fn unseen(engine: &LoroEngine, ids: &[&str]) -> Vec<UnseenWrites> {
        // Its own ops alone: every purge of another device came since.
        let mut had = VersionVector::default();
        had.insert(engine.doc.peer_id(), engine.own_ops());
        unseen_since(engine, ids, &had)
    }

    fn unseen_since(engine: &LoroEngine, ids: &[&str], had: &VersionVector) -> Vec<UnseenWrites> {
        engine
            .unseen_writes("S", &ids.iter().copied().collect(), had)
            .unwrap()
    }

    const ALL: [&str; 6] = ["P", "OLD", "OTHER", "Q", "APART", "NEW"];

    fn wrote(block_id: &str, left: bool, writes: Vec<BlockWrite>) -> UnseenWrites {
        UnseenWrites {
            block_id: block_id.to_owned(),
            left,
            came_at: 0,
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
                wrote("OLD", true, old),
                wrote("OTHER", true, vec![place("P", &[])]),
                wrote("P", true, page),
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
            .writes_unseen_with("S", &["OLD"].into_iter().collect(), Some(&saw), None)
            .unwrap();
        let unseen: Vec<_> = unseen.into_iter().map(|block| block.writes).collect();
        assert_eq!(unseen, [own]);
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
        b.mark_left_at("Q", 9).unwrap();
        b.apply_purge_block("Q").unwrap();
        pull(&b, &mut a);

        let left = unseen(&a, &["OLD"]);
        let placed = UnseenWrites {
            created: true,
            ..wrote("OLD", true, vec![place("APART", &[])])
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
                true,
                vec![BlockWrite::Deleted(None), tag("T", true)]
            )]
        );
        let text = BlockWrite::Text("A, as synced, B".to_owned());
        assert_eq!(unseen(&b, &["OTHER"]), [wrote("OTHER", true, vec![text])]);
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
            ..wrote("NEW", true, vec![place("P", &["OLD"])])
        };
        assert_eq!(named, [wrote("APART", true, vec![place("NEW", &[])]), new]);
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
            [wrote("OLD", true, vec![place("OTHER", &[])])]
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
                Some(&wrote("OLD", true, vec![tag("T", true)]))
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
        assert_eq!(unseen(&b, &ALL), [wrote("OLD", true, vec![text])]);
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

    /// A moved the page here and on. B, which had seen neither, moved it here
    /// too, later. A's purge comes with later ops than B's seed and takes the
    /// maps of the block along.
    #[test]
    fn a_purge_of_another_copy_does_not_hide_what_a_later_move_brought_7775() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        for (engine, at) in [(&mut a, 10), (&mut b, 20)] {
            engine
                .apply_create_block_at("P", "page", "Trip", None, 0)
                .unwrap();
            let value = PropertyValue::Str("high".to_owned());
            engine
                .apply_set_property_typed("P", "priority", &value)
                .unwrap();
            engine.apply_add_tag("P", "T").unwrap();
            engine.apply_add_page_alias("P", "journey").unwrap();
            engine.stamp_moved_at("P", at).unwrap();
        }
        a.apply_edit_via_diff_splice("P", "a longer text, so that later ops follow")
            .unwrap();
        a.mark_left_at("P", 11).unwrap();
        a.apply_purge_block("P").unwrap();

        pull(&a, &mut b);
        pull(&b, &mut a);

        for engine in [&a, &b] {
            let properties = engine.read_all_properties_typed("P").unwrap();
            assert_eq!(properties.len(), 1);
            assert_eq!(engine.read_tags("P").unwrap(), ["T"]);
            assert_eq!(engine.read_page_aliases("P").unwrap().unwrap(), ["journey"]);
        }
    }
}
