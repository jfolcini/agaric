//! What a remote purge must not take: what this device wrote that the purging
//! device never received.
//!
//! A purge deletes one tree node, and every block under it dies with it. A
//! dead node can still be moved out, so a block is kept: moved under a new
//! page in the Trash, with the blocks below it that pass the same test. A page
//! renamed here is its own Trash page.
//!
//! A block is kept only when this device created it, or put text, a tag or a
//! file on it, by an op the purge had not seen, which the doc records: the
//! delete names what the purging device had. Anything else is purged: a block
//! the purge had seen must stay purged, or the two devices would trade it back
//! and forth.
//!
//! A block whose page left for another space is not kept: it follows the page
//! (`unseen.rs`).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use loro::{
    ContainerID, ContainerTrait, Counter, Frontiers, IdSpan, JsonMapOp, JsonOpContent, LoroDoc,
    LoroValue, PeerID, TreeID, TreeParentId, VersionVector,
};

use super::{
    BLOCK_ATTACHMENTS_ROOT, BLOCK_TAGS_ROOT, FIELD_BLOCK_ID, FIELD_BLOCK_TYPE, FIELD_CONTENT,
    FIELD_DELETED_AT, LoroEngine, read_string, read_text,
};

/// A page in the Trash that now holds blocks a remote purge would have taken.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeptLocalText {
    pub page_id: BlockId,
    /// The purged page's title, or the first line of the purged parent block.
    pub title: String,
}

impl LoroEngine {
    /// Deletes `node` for good, with what is under it. It goes under a node of
    /// its own, and that one is deleted: Loro moves no node that was deleted
    /// itself, only one below it, so a device that wrote on the block meanwhile
    /// can still take it out. What the block holds beside its node stays, for
    /// that device. Does not commit.
    pub(super) fn bury(&self, node: TreeID) -> loro::LoroResult<()> {
        let tree = self.tree();
        let grave = tree.create(TreeParentId::Root)?;
        tree.mov(node, grave)?;
        tree.delete(grave)
    }

    /// Keeps the blocks of `before` (the index as it stood before an import)
    /// that the import orphaned and that hold something of this device's the
    /// purge never saw. The caller rebuilds the index when the result is not
    /// empty.
    pub(super) fn keep_unseen_local_blocks(
        &mut self,
        before: &HashMap<String, TreeID>,
    ) -> Result<Vec<KeptLocalText>, AppError> {
        let mut purges = Purges::default();
        let mut unseen = HashSet::new();
        for (id, &node) in before {
            if !self.index.contains_key(id)
                && !self.left_for_another_space(node)
                && purges.missed(self, id, node)
            {
                unseen.insert(node);
            }
        }
        let tree = self.tree();
        // One Trash page per purged page, in a stable order.
        let mut by_origin: BTreeMap<TreeID, Vec<TreeID>> = BTreeMap::new();
        for &node in &unseen {
            let under_kept =
                matches!(tree.parent(node), Some(TreeParentId::Node(p)) if unseen.contains(&p));
            if !under_kept && self.holds_something(node, &unseen)? {
                let renamed = self.is_page(node) && node.peer != self.doc.peer_id();
                let origin = if renamed {
                    node
                } else {
                    self.purged_page_above(node)
                };
                by_origin.entry(origin).or_default().push(node);
            }
        }
        let mut kept = Vec::new();
        for (origin, mut roots) in by_origin {
            roots.sort_unstable();
            let title = self
                .first_line(origin)
                .or_else(|| self.first_line_under(roots[0], &unseen))
                .unwrap_or_default();
            let had = purge_had(self, origin).unwrap_or_default();
            let own_page = roots.contains(&origin) && self.is_page(origin);
            let page_id = self
                .block_id_at(origin)
                .filter(|_| own_page)
                .map_or_else(BlockId::new, |id| BlockId::from_trusted(&id));
            let ctx = |e| AppError::validation(format!("loro: keep block under {page_id}: {e}"));
            if own_page {
                tree.mov(origin, TreeParentId::Root).map_err(ctx)?;
                self.index.insert(page_id.as_str().to_owned(), origin);
            } else {
                self.apply_create_block_at(page_id.as_str(), "page", &title, None, usize::MAX)?;
                if let Some(space) = self.space_at_a_purge(origin) {
                    self.place_in_space(page_id.as_str(), &space, agaric_store::db::now_ms())?;
                }
            }
            let page = self.node_for(page_id.as_str()).unwrap_or(origin);
            for root in roots {
                if root != page {
                    tree.mov(root, page).map_err(ctx)?;
                }
                self.settle_kept(root, &unseen, &mut purges, &had)
                    .map_err(ctx)?;
            }
            self.doc.commit();
            self.apply_delete_block(page_id.as_str(), &agaric_store::db::now_ms().to_string())?;
            kept.push(KeptLocalText { page_id, title });
        }
        Ok(kept)
    }

    /// Under `node`, taken out of a purge, only what the purge had not seen
    /// stays. That includes what another device wrote: that device keeps it
    /// too, and a purge of it here could win over that. A block the purging
    /// device had put in the Trash itself is there with its page alone, so that
    /// a restore of the page brings it back.
    fn settle_kept(
        &self,
        node: TreeID,
        unseen: &HashSet<TreeID>,
        purges: &mut Purges,
        had: &VersionVector,
    ) -> loro::LoroResult<()> {
        let tree = self.tree();
        let meta = tree.get_meta(node)?;
        if meta.get(FIELD_DELETED_AT).is_some()
            && !purges.trashed_here(self.doc.peer_id(), &meta.id())
        {
            meta.insert(FIELD_DELETED_AT, LoroValue::Null)?;
        }
        for child in tree.children(TreeParentId::Node(node)).unwrap_or_default() {
            if unseen.contains(&child) || purges.missed_of_anyone(self, child, had) {
                self.settle_kept(child, unseen, purges, had)?;
            } else {
                self.bury(child)?;
            }
        }
        Ok(())
    }

    /// Whether `node`, or a kept block under it, has text, a tag or a file.
    fn holds_something(&self, node: TreeID, unseen: &HashSet<TreeID>) -> Result<bool, AppError> {
        if self.first_line(node).is_some() {
            return Ok(true);
        }
        let id = self.block_id_at(node).unwrap_or_default();
        let files = self.read_attachments(&id)?.unwrap_or_default();
        if !self.read_tags(&id)?.is_empty() || files.iter().any(|file| file.deleted_at.is_none()) {
            return Ok(true);
        }
        let below = self.tree().children(TreeParentId::Node(node));
        for child in below.unwrap_or_default() {
            if unseen.contains(&child) && self.holds_something(child, unseen)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Write onto the node a block has now the text this device wrote on the
    /// node it had before the import, when a space move seeded that node here
    /// and the text came after the move. Two devices that each moved a page
    /// into this space each seeded a node per block, and one is kept; a
    /// device that moved a page away and back seeded new ones. Either way the
    /// text stands on a deleted node nobody reads. Only the device that
    /// wrote it carries it, so it arrives once.
    pub(super) fn carry_text_to_replacing_nodes(&mut self, before: &HashMap<String, TreeID>) {
        let tree = self.tree();
        let own = self.doc.peer_id();
        let (mut metas, mut texts) = (HashMap::new(), HashMap::new());
        let mut from = loro::Counter::MAX;
        for (block_id, old) in before {
            let replaced = self.index.get(block_id).is_some_and(|now| now != old);
            let (true, true, Ok(meta)) = (old.peer == own, replaced, tree.get_meta(*old)) else {
                continue;
            };
            let Some(Ok(text)) = meta
                .get(FIELD_CONTENT)
                .map(loro::ValueOrContainer::into_container)
            else {
                continue;
            };
            metas.insert(meta.id(), block_id.as_str());
            texts.insert(text.id(), (block_id.as_str(), meta));
            from = from.min(old.counter);
        }
        let written = self.doc.oplog_vv().get(&own).copied().unwrap_or(0);
        if texts.is_empty() {
            return;
        }
        let (mut moved, mut carried) = (HashSet::<&str>::new(), BTreeMap::new());
        for change in self
            .doc
            .export_json_in_id_span(loro::IdSpan::new(own, from, written))
        {
            for op in change.ops {
                match op.content {
                    loro::JsonOpContent::Map(loro::JsonMapOp::Insert { key, .. })
                        if key == super::FIELD_MOVED_AT =>
                    {
                        moved.extend(metas.get(&op.container).copied());
                    }
                    loro::JsonOpContent::Text(_) => {
                        if let Some((block_id, meta)) = texts.get(&op.container)
                            && moved.contains(block_id)
                            && let Ok(text) = read_text(meta, FIELD_CONTENT)
                        {
                            carried.insert((*block_id).to_owned(), text);
                        }
                    }
                    _ => {}
                }
            }
        }
        for (block_id, text) in carried {
            if let Err(e) = self.apply_edit_via_diff_splice(&block_id, &text) {
                tracing::warn!(block_id, error = %e, "text written before a merge was not carried");
            }
        }
    }

    /// The nearest page above `node`, or the deleted block at the top of its
    /// chain when no page lies between.
    fn purged_page_above(&self, node: TreeID) -> TreeID {
        let tree = self.tree();
        let mut top = node;
        while let Some(TreeParentId::Node(parent)) = tree.parent(top)
            && self.block_id_at(parent).is_some()
        {
            top = parent;
            if self.is_page(top) {
                break;
            }
        }
        top
    }

    /// The space `node`, dead by a purge, was in: the purge wrote it on the
    /// block it named, the last below the grave.
    fn space_at_a_purge(&self, node: TreeID) -> Option<String> {
        let tree = self.tree();
        let mut top = node;
        while let Some(TreeParentId::Node(parent)) = tree.parent(top)
            && self.block_id_at(parent).is_some()
        {
            top = parent;
        }
        self.space_of_node_itself(top)
    }

    fn is_page(&self, node: TreeID) -> bool {
        self.node_string(node, FIELD_BLOCK_TYPE).as_deref() == Some("page")
    }

    fn block_id_at(&self, node: TreeID) -> Option<String> {
        self.node_string(node, FIELD_BLOCK_ID)
    }

    pub(super) fn node_string(&self, node: TreeID, field: &str) -> Option<String> {
        read_string(&self.tree().get_meta(node).ok()?, field).ok()
    }

    /// The first line of text in `node` or the kept blocks under it.
    fn first_line_under(&self, node: TreeID, unseen: &HashSet<TreeID>) -> Option<String> {
        self.first_line(node).or_else(|| {
            self.tree()
                .children(TreeParentId::Node(node))
                .unwrap_or_default()
                .into_iter()
                .filter(|child| unseen.contains(child))
                .find_map(|child| self.first_line_under(child, unseen))
        })
    }

    fn first_line(&self, node: TreeID) -> Option<String> {
        let text = self.node_text(node)?;
        text.lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .map(str::to_owned)
    }

    fn node_text(&self, node: TreeID) -> Option<String> {
        let meta = self.tree().get_meta(node).ok()?;
        read_text(&meta, FIELD_CONTENT).ok()
    }
}

/// The writes that each purge of one import had not seen, by the device that
/// wrote them and how many of its ops the purge had.
#[derive(Default)]
struct Purges(BTreeMap<(PeerID, Counter), Written>);

/// What the device that purged `node` had seen when it did.
fn purge_had(engine: &LoroEngine, node: TreeID) -> Option<VersionVector> {
    let tree = engine.tree();
    let mut top = node;
    while let Some(TreeParentId::Node(parent)) = tree.parent(top) {
        top = parent;
    }
    let purge = tree.get_last_move_id(&top)?;
    engine.doc.frontiers_to_vv(&Frontiers::from_id(purge))
}

/// The containers a span of this device's ops wrote.
#[derive(Default)]
struct Written {
    texts: HashSet<ContainerID>,
    /// The keys set in each map.
    set: HashMap<ContainerID, BTreeSet<String>>,
}

impl Purges {
    /// Whether this device created `node`, of `block_id`, or put text, a tag or
    /// a file on it that is still there, by an op the purge that took it had
    /// not seen.
    fn missed(&mut self, engine: &LoroEngine, block_id: &str, node: TreeID) -> bool {
        purge_had(engine, node)
            .is_some_and(|had| self.missed_of(engine, block_id, node, &had, engine.doc.peer_id()))
    }

    /// [`Self::missed`] of any device's writes, for a purge that `had` seen this
    /// much.
    fn missed_of_anyone(&mut self, engine: &LoroEngine, node: TreeID, had: &VersionVector) -> bool {
        let Some(id) = engine.block_id_at(node) else {
            return false;
        };
        let writers: Vec<PeerID> = engine.doc.oplog_vv().keys().copied().collect();
        writers
            .into_iter()
            .any(|writer| self.missed_of(engine, &id, node, had, writer))
    }

    fn missed_of(
        &mut self,
        engine: &LoroEngine,
        block_id: &str,
        node: TreeID,
        had: &VersionVector,
        writer: PeerID,
    ) -> bool {
        let (tree, doc) = (engine.tree(), &engine.doc);
        let seen = had.get(&writer).copied().unwrap_or(0);
        if node.peer == writer && node.counter >= seen {
            return true;
        }
        let written = self.0.entry((writer, seen)).or_insert_with(|| {
            let end = doc.oplog_vv().get(&writer).copied().unwrap_or(0);
            Written::by(doc, IdSpan::new(writer, seen, end))
        });
        let text = tree
            .get_meta(node)
            .ok()
            .and_then(|meta| meta.get(FIELD_CONTENT)?.into_container().ok());
        if text.is_some_and(|text| written.texts.contains(&text.id())) {
            return true;
        }
        let map = |root: &str| {
            let map = doc.get_map(root).get(block_id)?.into_container().ok()?;
            map.into_map().ok()
        };
        let tagged = map(BLOCK_TAGS_ROOT).is_some_and(|tags| {
            let mut set = written.set.get(&tags.id()).into_iter().flatten();
            set.any(|key| tags.get(key).is_some())
        });
        let mut filed = false;
        if let Some(files) = map(BLOCK_ATTACHMENTS_ROOT) {
            files.for_each(|_, file| {
                let file = file.into_container().ok().and_then(|f| f.into_map().ok());
                filed |= file.is_some_and(|file| {
                    written.set.contains_key(&file.id()) && file.get(FIELD_DELETED_AT).is_none()
                });
            });
        }
        tagged || filed
    }

    /// Whether this device put the block of `meta` in the Trash, or took it out,
    /// without the purge having seen it.
    fn trashed_here(&self, own: PeerID, meta: &ContainerID) -> bool {
        let own = self.0.iter().filter(|((writer, _), _)| *writer == own);
        let mut writes = own.filter_map(|(_, written)| written.set.get(meta));
        writes.any(|keys| keys.contains(FIELD_DELETED_AT))
    }
}

impl Written {
    fn by(doc: &LoroDoc, ops: IdSpan) -> Self {
        let mut written = Self::default();
        let changes = doc.export_json_in_id_span(ops);
        for op in changes.into_iter().flat_map(|change| change.ops) {
            match op.content {
                JsonOpContent::Map(JsonMapOp::Insert { key, .. }) => {
                    written.set.entry(op.container).or_default().insert(key);
                }
                JsonOpContent::Text(_) => {
                    written.texts.insert(op.container);
                }
                _ => {}
            }
        }
        written
    }
}

#[cfg(test)]
mod tests {
    use super::super::{ImportDelta, LoroEngine, PropertyValue};

    /// A holds page `P` ("Trip notes") with the block `OLD`; B starts from A's
    /// snapshot.
    fn pair() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("P", "page", "Trip notes", None, 0)
            .unwrap();
        a.apply_create_block("OLD", "content", "both have this", Some("P"), 0)
            .unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        (a, b)
    }

    fn pull(from: &LoroEngine, to: &mut LoroEngine) -> ImportDelta {
        let update = from.export_update_since(&to.version_vector()).unwrap();
        to.import_with_changed_purged_tagscope(&update).unwrap()
    }

    fn ids(blocks: &[agaric_core::ulid::BlockId]) -> Vec<String> {
        let mut ids: Vec<String> = blocks.iter().map(|b| b.as_str().to_owned()).collect();
        ids.sort();
        ids
    }

    /// Both devices seeded `block` under a page a space move brought here.
    fn seeded_twice() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        for engine in [&mut a, &mut b] {
            engine
                .apply_create_block("P", "page", "Trip notes", None, 0)
                .unwrap();
            engine
                .apply_create_block("TWIN", "content", "as both had it", Some("P"), 0)
                .unwrap();
            engine.stamp_moved_at("P", 10).unwrap();
        }
        (a, b)
    }

    fn text(engine: &LoroEngine, id: &str) -> String {
        engine.read_block_content(id).unwrap().unwrap()
    }

    /// Whichever device's node is kept, the text written after the move is
    /// on it, on both. The device that wrote nothing carries nothing: the
    /// text its node was seeded with is no edit.
    #[test]
    fn text_written_on_a_twin_after_the_move_is_on_the_kept_node_7586() {
        for writer_is_a in [true, false] {
            let (mut a, mut b) = seeded_twice();
            let writer = if writer_is_a { &mut a } else { &mut b };
            writer
                .apply_edit_via_diff_splice("TWIN", "written after the move")
                .unwrap();

            pull(&a, &mut b);
            pull(&b, &mut a);
            pull(&a, &mut b);

            for engine in [&a, &b] {
                assert_eq!(
                    text(engine, "TWIN"),
                    "written after the move",
                    "written on A: {writer_is_a}"
                );
            }
        }
    }

    #[test]
    fn a_block_written_here_that_the_purge_never_saw_is_kept_in_the_trash_6561() {
        let (mut a, mut b) = pair();
        b.apply_create_block("NEW", "content", "written on B", Some("P"), 1)
            .unwrap();
        b.apply_create_block("NEWCHILD", "content", "and its child", Some("NEW"), 0)
            .unwrap();
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(
            delta.kept.len(),
            1,
            "one Trash page for the one purged page"
        );
        let page = delta.kept[0].page_id.as_str();
        assert_eq!(delta.kept[0].title, "Trip notes");
        assert_eq!(ids(&delta.purged), vec!["OLD", "P"], "what A had is purged");
        let snapshot = b.read_block(page).unwrap().expect("the Trash page exists");
        assert_eq!(
            (snapshot.block_type.as_str(), snapshot.content.as_str()),
            ("page", "Trip notes")
        );
        assert!(
            b.read_deleted_at(page).unwrap().is_some(),
            "the page is in the Trash"
        );
        assert_eq!(b.read_parent("NEW").unwrap().as_deref(), Some(page));
        assert_eq!(b.read_parent("NEWCHILD").unwrap().as_deref(), Some("NEW"));
        assert_eq!(
            b.read_block("NEW").unwrap().unwrap().content,
            "written on B",
            "same block, same text"
        );
        let mut changed = ids(&delta.changed);
        changed.retain(|id| id != page);
        assert_eq!(
            changed,
            vec!["NEW", "NEWCHILD"],
            "the kept blocks reproject"
        );
    }

    /// Of blocks both devices had, the one B edited is kept, with what the
    /// purge deleted beside it; the block above it is not.
    #[test]
    fn a_block_edited_here_that_the_purge_never_saw_is_kept_with_what_it_held_7901() {
        let (mut a, mut b) = pair();
        a.apply_create_block("EDITED", "content", "as both had it", Some("OLD"), 0)
            .unwrap();
        a.apply_set_property("EDITED", "kind", Some("from A"))
            .unwrap();
        a.apply_add_tag("EDITED", "TAG").unwrap();
        pull(&a, &mut b);
        b.apply_edit_via_diff_splice("EDITED", "edited on B")
            .unwrap();
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);
        pull(&b, &mut a);

        let page = delta.kept[0].page_id.as_str();
        assert_eq!(ids(&delta.purged), ["OLD", "P"]);
        for engine in [&a, &b] {
            assert_eq!(text(engine, "EDITED"), "edited on B");
            assert_eq!(engine.read_parent("EDITED").unwrap().as_deref(), Some(page));
            assert_eq!(
                engine.read_property_typed("EDITED", "kind").unwrap(),
                Some(PropertyValue::Str("from A".into()))
            );
            assert_eq!(engine.read_tags("EDITED").unwrap(), ["TAG"]);
        }
    }

    /// The purge named the edited block itself.
    #[test]
    fn an_edited_block_purged_by_itself_is_kept_with_what_was_written_under_it_7901() {
        let (mut a, mut b) = pair();
        b.apply_edit_via_diff_splice("OLD", "edited on B").unwrap();
        b.apply_create_block("NEW", "content", "written on B", Some("OLD"), 0)
            .unwrap();
        a.apply_purge_block("OLD").unwrap();

        let delta = pull(&a, &mut b);
        pull(&b, &mut a);

        assert_eq!(ids(&delta.purged), [""; 0]);
        for engine in [&a, &b] {
            assert_eq!(text(engine, "OLD"), "edited on B");
            assert_eq!(
                engine.read_parent("OLD").unwrap().as_deref(),
                Some(delta.kept[0].page_id.as_str())
            );
            assert_eq!(engine.read_parent("NEW").unwrap().as_deref(), Some("OLD"));
        }
    }

    /// Of a page and of a block below it alike: what the purge leaves is in
    /// the space it was in.
    #[test]
    fn the_trash_page_a_purge_leaves_is_in_the_space_of_what_it_purged_7901() {
        for purged in ["P", "OLD"] {
            let (mut a, mut b) = pair();
            a.place_in_space("P", "WORK", 1).unwrap();
            pull(&a, &mut b);
            a.apply_delete_block(purged, "2").unwrap();
            b.apply_create_block("NEW", "content", "written on B", Some("OLD"), 0)
                .unwrap();
            a.apply_purge_block(purged).unwrap();

            let delta = pull(&a, &mut b);
            pull(&b, &mut a);

            for engine in [&a, &b] {
                let page = delta.kept[0].page_id.as_str();
                assert_eq!(engine.placed(page).unwrap().space, "WORK", "{purged}");
                assert_eq!(engine.space_of("NEW").as_deref(), Some("WORK"));
            }
        }
    }

    /// A page renamed here is its own Trash page, without the blocks the
    /// purge had seen.
    #[test]
    fn a_page_renamed_here_is_kept_as_itself_7901() {
        let (mut a, mut b) = pair();
        b.apply_edit_via_diff_splice("P", "Trip to Rome").unwrap();
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);
        pull(&b, &mut a);

        assert_eq!(delta.kept[0].page_id.as_str(), "P");
        for engine in [&a, &b] {
            assert_eq!(text(engine, "P"), "Trip to Rome");
            assert!(engine.read_deleted("P").unwrap());
            assert!(!engine.contains_block("OLD"));
        }
    }

    /// Taking a tag off, or a move, writes nothing a purge would lose.
    #[test]
    fn a_block_only_untagged_here_is_purged_7901() {
        let (mut a, mut b) = pair();
        a.apply_add_tag("OLD", "TAG").unwrap();
        pull(&a, &mut b);
        b.apply_remove_tag("OLD", "TAG").unwrap();
        a.apply_purge_block("P").unwrap();

        assert_eq!(pull(&a, &mut b).kept, []);
    }

    #[test]
    fn a_block_the_purging_device_had_received_is_purged_6561() {
        let (mut a, mut b) = pair();
        b.apply_create_block("NEW", "content", "written on B", Some("P"), 1)
            .unwrap();
        pull(&b, &mut a);
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(delta.kept, Vec::new());
        assert_eq!(ids(&delta.purged), vec!["NEW", "OLD", "P"]);
        assert!(!b.contains_block("NEW"));
    }

    #[test]
    fn a_block_another_device_wrote_is_not_kept_here_6561() {
        let (mut a, mut b) = pair();
        let mut c = LoroEngine::with_peer_id("DEV-C").unwrap();
        c.import(&a.export_snapshot().unwrap()).unwrap();
        c.apply_create_block("FROMC", "content", "written on C", Some("P"), 1)
            .unwrap();
        pull(&c, &mut b);
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(
            delta.kept,
            Vec::new(),
            "only the device that wrote it keeps it"
        );
        assert_eq!(ids(&delta.purged), vec!["FROMC", "OLD", "P"]);
    }

    #[test]
    fn a_block_only_moved_under_the_purged_page_is_purged_6561() {
        let (mut a, mut b) = pair();
        b.apply_create_block("Q", "page", "Other page", None, 1)
            .unwrap();
        b.apply_create_block("MOVED", "content", "written on B, synced", Some("Q"), 0)
            .unwrap();
        pull(&b, &mut a);
        b.apply_move_block("MOVED", Some("P"), 1).unwrap();
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(delta.kept, Vec::new(), "deleted wins for a move");
        assert_eq!(ids(&delta.purged), vec!["MOVED", "OLD", "P"]);
    }

    #[test]
    fn a_blank_block_is_not_kept_6561() {
        let (mut a, mut b) = pair();
        b.apply_create_block("EMPTY", "content", "  ", Some("P"), 1)
            .unwrap();
        b.apply_create_block("EMPTYCHILD", "content", "", Some("EMPTY"), 0)
            .unwrap();
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(delta.kept, Vec::new());
        assert_eq!(ids(&delta.purged), vec!["EMPTY", "EMPTYCHILD", "OLD", "P"]);
    }

    #[test]
    fn a_purged_parent_block_titles_the_trash_page_with_its_first_line_6561() {
        let (mut a, mut b) = pair();
        b.apply_create_block("NEW", "content", "under the old block", Some("OLD"), 0)
            .unwrap();
        a.apply_purge_block("OLD").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(delta.kept.len(), 1);
        assert_eq!(delta.kept[0].title, "both have this");
        assert!(b.contains_block("P"), "the page was not purged");
        assert_eq!(
            b.read_parent("NEW").unwrap().as_deref(),
            Some(delta.kept[0].page_id.as_str())
        );
    }

    #[test]
    fn a_blank_purged_parent_leaves_the_title_to_the_first_kept_line_6561() {
        let (mut a, mut b) = pair();
        a.apply_create_block("BLANK", "content", "", Some("P"), 1)
            .unwrap();
        pull(&a, &mut b);
        b.apply_create_block(
            "NEW",
            "content",
            "\n  kept line  \nsecond line",
            Some("BLANK"),
            0,
        )
        .unwrap();
        a.apply_purge_block("BLANK").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(delta.kept.len(), 1);
        assert_eq!(delta.kept[0].title, "kept line");
    }

    #[test]
    fn the_nearest_purged_page_titles_the_trash_page_6561() {
        let (mut a, mut b) = pair();
        a.apply_create_block("INNER", "page", "Inner page", Some("P"), 1)
            .unwrap();
        pull(&a, &mut b);
        b.apply_create_block("NEW", "content", "under the inner page", Some("INNER"), 0)
            .unwrap();
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(delta.kept.len(), 1);
        assert_eq!(delta.kept[0].title, "Inner page");
    }

    /// B indented a block A had under a new one, and wrote under it. Only what
    /// A never received is kept: the block A purged stays purged.
    #[test]
    fn a_block_the_purge_had_seen_does_not_ride_back_under_a_kept_one_6561() {
        let (mut a, mut b) = pair();
        b.apply_create_block("NEW", "content", "written on B", Some("P"), 1)
            .unwrap();
        b.apply_move_block("OLD", Some("NEW"), 0).unwrap();
        b.apply_create_block("DEEP", "content", "deeper, on B", Some("OLD"), 0)
            .unwrap();
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(delta.kept.len(), 1);
        let page = delta.kept[0].page_id.as_str();
        assert_eq!(ids(&delta.purged), vec!["OLD", "P"]);
        assert_eq!(b.read_parent("NEW").unwrap().as_deref(), Some(page));
        assert_eq!(b.read_parent("DEEP").unwrap().as_deref(), Some(page));
        pull(&b, &mut a);
        assert!(!a.contains_block("OLD"), "nor does it come back on A");
        assert_eq!(a.read_parent("DEEP").unwrap().as_deref(), Some(page));
    }

    #[test]
    fn a_blank_block_holding_only_text_the_purge_had_seen_is_not_kept_6561() {
        let (mut a, mut b) = pair();
        b.apply_create_block("EMPTY", "content", "", Some("P"), 1)
            .unwrap();
        b.apply_move_block("OLD", Some("EMPTY"), 0).unwrap();
        a.apply_purge_block("P").unwrap();

        let delta = pull(&a, &mut b);

        assert_eq!(delta.kept, Vec::new());
        assert_eq!(ids(&delta.purged), vec!["EMPTY", "OLD", "P"]);
    }

    #[test]
    fn each_purged_page_gets_one_trash_page_for_all_its_kept_blocks_6561() {
        let (mut a, mut b) = pair();
        a.apply_create_block("Q", "page", "Other page", None, 1)
            .unwrap();
        pull(&a, &mut b);
        for (id, parent) in [("N1", "P"), ("N2", "P"), ("N3", "Q")] {
            b.apply_create_block(id, "content", "written on B", Some(parent), 5)
                .unwrap();
        }
        a.apply_purge_block("P").unwrap();
        a.apply_purge_block("Q").unwrap();

        let delta = pull(&a, &mut b);

        let mut titles: Vec<&str> = delta.kept.iter().map(|k| k.title.as_str()).collect();
        titles.sort_unstable();
        assert_eq!(titles, vec!["Other page", "Trip notes"]);
        let under = |id| b.read_parent(id).unwrap();
        assert_eq!(under("N1"), under("N2"), "one page for P's two blocks");
        assert_ne!(under("N1"), under("N3"));
    }

    /// B keeps the block it wrote on; what C wrote under it, which the purge had
    /// not seen either, is C's to keep, and B takes none of it away.
    #[test]
    fn two_devices_each_keep_what_they_wrote_under_one_purged_page_7901() {
        for c_first in [true, false] {
            let (mut a, mut b) = pair();
            let mut c = LoroEngine::with_peer_id("DEV-C").unwrap();
            pull(&a, &mut c);
            a.apply_create_block("SEEN", "content", "as A had it", Some("OLD"), 0)
                .unwrap();
            c.apply_create_block("NEW", "content", "written on C", Some("OLD"), 0)
                .unwrap();
            b.apply_edit_via_diff_splice("OLD", "edited on B").unwrap();
            pull(&a, &mut b);
            a.apply_purge_block("P").unwrap();

            pull(&c, &mut b);
            if c_first {
                pull(&a, &mut c);
                pull(&a, &mut b);
            } else {
                pull(&a, &mut b);
                pull(&a, &mut c);
            }
            for _ in 0..2 {
                pull(&b, &mut c);
                pull(&c, &mut b);
                pull(&b, &mut a);
            }

            for engine in [&a, &b, &c] {
                assert_eq!(text(engine, "OLD"), "edited on B");
                assert_eq!(text(engine, "NEW"), "written on C");
                assert!(!engine.contains_block("SEEN"), "the purge had seen it");
            }
        }
    }

    /// The rescue reaches A as ordinary ops, A purging the kept page then
    /// purges it on B for good, and no round creates a second Trash page.
    #[test]
    fn both_devices_converge_and_a_later_purge_is_final_6561() {
        let (mut a, mut b) = pair();
        b.apply_create_block("NEW", "content", "written on B", Some("P"), 1)
            .unwrap();
        a.apply_purge_block("P").unwrap();
        let page = pull(&a, &mut b).kept[0].page_id.clone();

        let on_a = pull(&b, &mut a);
        assert_eq!(on_a.kept, Vec::new(), "A rescues nothing");
        assert_eq!(
            a.read_parent("NEW").unwrap().as_deref(),
            Some(page.as_str())
        );
        assert_eq!(
            a.read_deleted_at(page.as_str()).unwrap(),
            b.read_deleted_at(page.as_str()).unwrap(),
            "in the Trash on A as on B"
        );
        let echo = pull(&a, &mut b);
        assert_eq!(
            (echo.kept.len(), echo.purged.len()),
            (0, 0),
            "nothing more to do"
        );
        assert_eq!(a.version_vector(), b.version_vector());

        a.apply_purge_block(page.as_str()).unwrap();
        let last = pull(&a, &mut b);
        assert_eq!(last.kept, Vec::new(), "A had seen it: purged for good");
        let mut expected = vec!["NEW".to_owned(), page.as_str().to_owned()];
        expected.sort();
        assert_eq!(ids(&last.purged), expected);
        pull(&b, &mut a);
        assert_eq!(a.version_vector(), b.version_vector());
        assert!(!a.contains_block("NEW") && !b.contains_block("NEW"));
    }
}
