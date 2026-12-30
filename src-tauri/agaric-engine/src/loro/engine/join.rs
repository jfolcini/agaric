//! The documents of all spaces, joined into one (#7901).
//!
//! Up to format 10 every space had a document of its own. Each device joins
//! its own documents alone, at the first start of a build that keeps one, and
//! all of them have to end with the same operations: what a device had not
//! sent yet before then reaches the others afterwards. So the join takes over
//! every operation of the full history as it stands, with its time, and
//! rewrites only names, each a pinned function of the old name and the space:
//!
//! - the writer id ([`filed::converted_peer`]), because a device wrote under
//!   one id in all its documents;
//! - the roots of the per-block maps ([`filed::filed_root`]), because the maps
//!   of a block that has changed space are in two documents, and an old write
//!   would otherwise win over a newer one;
//! - the keys of the property definitions, which stay apart per space, and of
//!   the documents' own marks.
//!
//! Nothing is written, so nothing can win over a change another device has not
//! sent.

use super::*;

use loro::{ContainerID, JsonMapOp, JsonOpContent, JsonSchema};
use loro_common::{MERGEABLE_NAMESPACE_PREFIX, mergeable_marker, parse_mergeable_marker};

use super::filed::{converted_peer, filed_root, space_tag};

use super::property_defs::slot as def_slot;
use super::removals::MergedCopies;

/// How many operations of an old document are taken over at a time.
const OPS_AT_ONCE: usize = if cfg!(test) { 3 } else { 20_000 };

fn join_err(space: &str, e: impl std::fmt::Display) -> AppError {
    AppError::validation(format!("loro: join the document of space {space}: {e}"))
}

/// The name that root `name` of `space`'s document has in the one document.
fn joined_root(name: &str, space: &str) -> Option<String> {
    // A mergeable map is a root too, named after the path to it.
    if let Some(path) = name.strip_prefix(MERGEABLE_NAMESPACE_PREFIX) {
        let (root, keys) = path.strip_prefix('$')?.split_once('>')?;
        let root = joined_root(root, space)?;
        return Some(format!("{MERGEABLE_NAMESPACE_PREFIX}${root}>{keys}"));
    }
    match name {
        BLOCKS_TREE_ROOT | PROPERTY_DEFINITIONS_ROOT | ENGINE_META_ROOT => Some(name.to_owned()),
        // Empty, but in the history of a vault that began with format 1.
        LEGACY_BLOCKS_ROOT => Some(filed_root(name, Some(space_tag(space)))),
        _ if PER_BLOCK_ROOTS.contains(&name) => Some(filed_root(name, Some(space_tag(space)))),
        _ => None,
    }
}

fn joined_container(id: &ContainerID, space: &str) -> Result<ContainerID, AppError> {
    let ContainerID::Root {
        name,
        container_type,
    } = id
    else {
        return Ok(id.clone());
    };
    // Dropping what an unknown root holds would lose it in silence.
    let name = joined_root(name, space)
        .ok_or_else(|| join_err(space, format!("unknown root {name:?}")))?;
    Ok(ContainerID::Root {
        name: name.into(),
        container_type: *container_type,
    })
}

/// Rewrite the names in `json`, updates of `space`'s document, to those of the
/// one document.
fn rename(json: &mut JsonSchema, space: &str) -> Result<(), AppError> {
    let peers = json
        .peers
        .as_mut()
        .ok_or_else(|| join_err(space, "no writer table"))?;
    for peer in peers.iter_mut() {
        *peer = converted_peer(*peer, space);
    }
    let distinct: std::collections::HashSet<_> = peers.iter().collect();
    if distinct.len() != peers.len() {
        return Err(join_err(space, "two writers would share one id"));
    }
    let of_a_space = [PROPERTY_DEFINITIONS_ROOT, ENGINE_META_ROOT]
        .map(|root| ContainerID::new_root(root, loro::ContainerType::Map));
    for op in json.changes.iter_mut().flat_map(|change| &mut change.ops) {
        let joined = joined_container(&op.container, space)?;
        if let JsonOpContent::Map(JsonMapOp::Insert { key, .. } | JsonMapOp::Delete { key }) =
            &mut op.content
        {
            let old_key = key.clone();
            if of_a_space.contains(&op.container) {
                *key = def_slot(space, key);
            }
            // The mark that a slot holds a mergeable map names the map.
            if let JsonOpContent::Map(JsonMapOp::Insert { key, value }) = &mut op.content
                && let Some(kind) = parse_mergeable_marker(&op.container, &old_key, value)
            {
                *value = mergeable_marker(&joined, key, kind);
            }
        }
        op.container = joined;
    }
    Ok(())
}

impl LoroEngine {
    /// Take over what `doc`, the document of `space`, holds beyond `since`.
    /// The index is stale until [`Self::finish_join`].
    pub fn join_space(
        &mut self,
        space: &str,
        doc: &LoroDoc,
        since: &VersionVector,
    ) -> Result<(), AppError> {
        doc.commit();
        let mut json = doc
            .export_json_updates(since, &doc.oplog_vv())
            .map_err(|e| join_err(space, e))?;
        rename(&mut json, space)?;
        // Reading its history has unpacked all of it.
        doc.compact_change_store();
        // In pieces: all at once takes several times the memory that stays.
        let mut changes = std::mem::take(&mut json.changes);
        // A change is later than all it depends on.
        changes.sort_by_key(|change| change.lamport);
        let mut changes = changes.into_iter();
        while changes.len() > 0 {
            let mut piece = json.clone();
            let mut ops = 0;
            while ops < OPS_AT_ONCE
                && let Some(change) = changes.next()
            {
                ops += change.ops.len();
                piece.changes.push(change);
            }
            let status = self
                .doc
                .import_json_updates(piece)
                .map_err(|e| join_err(space, e))?;
            if let Some(pending) = status.pending {
                return Err(join_err(space, format!("changes left over: {pending:?}")));
            }
            self.doc.compact_change_store();
        }
        Ok(())
    }

    /// Rebuild the index, and merge the twins it finds: a page that two devices
    /// moved before they converted, or that a broken-off sync had brought from
    /// one space and not yet taken out of the other, has a node of each. What
    /// is under a twin goes under the node the index holds, and the twin is
    /// deleted. Every device keeps the same node, so what each writes here is
    /// the same. What was written on it stays there, for
    /// [`Self::carry_from_copies`]. Returns those there were.
    pub fn merge_twins(&mut self) -> Result<MergedCopies, AppError> {
        let had = self.doc.oplog_vv();
        let twins = self.rebuild_index();
        if twins.is_empty() {
            return Ok(MergedCopies::default());
        }
        let tree = self.tree();
        let failed = |e| AppError::validation(format!("loro: merge a page's copies: {e}"));
        for (twin, block_id) in &twins {
            let twin = *twin;
            let Some(kept) = self.node_in_tree(block_id) else {
                continue;
            };
            // One device has put a page below the copy that goes, another the
            // copy that stays below that page.
            if removals::above(&tree, kept).any(|node| node == twin) {
                let place = tree.parent(twin).unwrap_or(TreeParentId::Root);
                tree.mov(kept, place).map_err(failed)?;
            }
            let under = TreeParentId::Node(kept);
            let mut before: Vec<TreeID> = Vec::new();
            for child in tree.children(TreeParentId::Node(twin)).unwrap_or_default() {
                let above = before.iter().rev().copied();
                let slot = removals::slot_after(&tree, under, child, above);
                tree.mov_to(child, under, slot).map_err(failed)?;
                // A block both have is deleted here in its turn.
                let now = removals::id_of(&tree, child).and_then(|id| self.node_in_tree(&id));
                before.extend(now);
            }
            tree.delete(twin).map_err(failed)?;
        }
        self.doc.commit();
        self.rebuild_index();
        Ok(MergedCopies::new(had, twins))
    }

    /// What a build of format 1 wrote for a block and the next one took out.
    #[cfg(test)]
    pub fn write_and_leave_format_1(&mut self) {
        let blocks = self.doc.get_map(LEGACY_BLOCKS_ROOT);
        let block = blocks.insert_container("b", LoroMap::new()).unwrap();
        block.insert(FIELD_BLOCK_TYPE, "content").unwrap();
        let text = block
            .insert_container(FIELD_CONTENT, LoroText::new())
            .unwrap();
        text.insert(0, "text").unwrap();
        self.doc.commit();
        blocks.delete("b").unwrap();
        self.doc.commit();
    }

    /// Index the joined document. What was written on a copy of a page that is
    /// merged into another is not on that one before
    /// [`Self::carry_from_copies`].
    pub fn finish_join(&mut self) -> Result<MergedCopies, AppError> {
        let copies = self.merge_twins()?;
        // Each document had its siblings in the tree's own order already.
        self.mark_sibling_order_current();
        self.stamp_format_version();
        self.doc.commit();
        Ok(copies)
    }

    /// The blocks of `old`, the engine of `space`, that this joined one shows
    /// otherwise, by what differs. A block whose node here came from another
    /// space's document is that document's to compare.
    pub fn join_differences(&self, space: &str, old: &LoroEngine) -> Result<Vec<String>, AppError> {
        let node_here = |node: TreeID| TreeID::new(converted_peer(node.peer, space), node.counter);
        let is_here = |id: &str| {
            old.node_for(id)
                .map(node_here)
                .is_some_and(|n| self.node_for(id) == Some(n))
        };
        let children = |engine: &LoroEngine, parent: Option<&str>| {
            let mut ids = engine.children_ordered_block_ids(parent)?;
            ids.retain(|id| is_here(id));
            Ok::<_, AppError>(ids)
        };
        let mut differ = Vec::new();
        if children(old, None)? != children(self, None)? {
            differ.push(format!("{space}: order of its pages"));
        }
        for (id, node) in &old.index {
            if !is_here(id) {
                if self.node_for(id).is_none() {
                    differ.push(format!("{id}: gone"));
                }
                continue;
            }
            // Not `read_block`: it counts the siblings, and among the pages those
            // of every space.
            let read = |engine: &LoroEngine| {
                let node = engine.node_for(id);
                Ok::<_, AppError>((
                    node.and_then(|node| engine.tree().get_meta(node).ok())
                        .and_then(|meta| read_string(&meta, FIELD_BLOCK_TYPE).ok()),
                    (engine.read_block_content(id)?, engine.read_parent(id)?),
                    node.map(|node| engine.delete_mark(node)).transpose()?,
                    engine.read_all_properties_typed(id)?,
                    engine.read_tags(id)?,
                    engine.read_page_aliases(id)?,
                    engine.read_attachments(id)?,
                    node.map(|node| engine.moved_at(node)),
                ))
            };
            if read(old)? != read(self)? {
                differ.push(format!("{id}: what it holds"));
            }
            // The blocks below follow, also to a copy of the page kept elsewhere.
            if old.read_parent(id)?.is_none() && self.space_of(id).as_deref() != Some(space) {
                differ.push(format!("{id}: its space"));
            }
            // A block that has come under it differs in its parent.
            let below = old.tree().children_num(TreeParentId::Node(*node));
            if below.is_some_and(|n| n != 0)
                && children(old, Some(id))? != children(self, Some(id))?
            {
                differ.push(format!("{id}: order under it"));
            }
        }
        // In a document of one space the key alone was the slot.
        if old.defs_under("") != self.defs_under(&def_slot(space, "")) {
            differ.push(format!("{space}: property definitions"));
        }
        Ok(differ)
    }

    fn defs_under(&self, prefix: &str) -> std::collections::BTreeMap<String, LoroValue> {
        let mut defs = std::collections::BTreeMap::new();
        let root = self.doc.get_map(PROPERTY_DEFINITIONS_ROOT);
        root.for_each(|slot, def| {
            if let Some(key) = slot.strip_prefix(prefix) {
                defs.insert(key.to_owned(), def.get_deep_value());
            }
        });
        defs
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spaces::{SPACE_PERSONAL_ULID as HOME, SPACE_WORK_ULID as WORK};
    use agaric_store::op::PropertyDefState;
    use std::collections::HashSet;

    const PAGE: &str = "01HZ0000000000000000000P01";
    const BLOCK: &str = "01HZ0000000000000000000B01";
    const NEW: &str = "01HZ0000000000000000000B02";
    const TAG: &str = "01HZ0000000000000000000T01";
    const FILE: &str = "01HZ0000000000000000000F01";

    /// A device of the old format: a document per space.
    struct Old {
        name: String,
        docs: Vec<(&'static str, LoroEngine)>,
        /// 1.1.0 leaves the time of a move and what it had seen, 1.0 nothing.
        leaves_marks: bool,
    }

    impl Old {
        fn new(name: &str) -> Self {
            Self {
                name: name.to_owned(),
                docs: [HOME, WORK].map(|space| (space, Self::empty(name))).into(),
                leaves_marks: true,
            }
        }
        /// Half of the old writer ids have the bit that marks a converted one.
        fn empty(name: &str) -> LoroEngine {
            let engine = LoroEngine::with_peer_id(name).unwrap().of_one_space();
            let peer = xxhash_rust::xxh3::xxh3_64(name.as_bytes());
            engine.doc.set_peer_id(peer).unwrap();
            engine
        }
        fn doc(&mut self, space: &str) -> &mut LoroEngine {
            &mut self.docs.iter_mut().find(|(s, _)| *s == space).unwrap().1
        }
        /// The saved form of a device's documents, loaded again.
        fn reopened(&self) -> Self {
            let mut again = Self::new(&self.name);
            for (space, doc) in &self.docs {
                let saved = doc.export_snapshot().unwrap();
                again.doc(space).import(&saved).unwrap();
            }
            again
        }
        fn sync(&mut self, from: &Old) {
            for (space, doc) in &from.docs {
                self.doc(space)
                    .import(&doc.export_snapshot().unwrap())
                    .unwrap();
            }
        }
        /// Move the page as format 10 does: out of one document, a copy in the other.
        fn move_page(&mut self, from: &str, to: &str, at: i64) {
            self.move_the_page(PAGE, from, to, at);
        }
        fn move_the_page(&mut self, page: &str, from: &str, to: &str, at: i64) {
            let source = self.doc(from);
            let blocks: Vec<_> = source
                .live_blocks_preorder()
                .into_iter()
                .map(|id| {
                    let id = id.as_str();
                    let props = source.read_all_properties_typed(id).unwrap();
                    let tags = source.read_tags(id).unwrap();
                    let files = source.read_attachments(id).unwrap().unwrap_or_default();
                    let mark = source.delete_mark(source.node_for(id).unwrap()).unwrap();
                    let block = source.read_block(id).unwrap().unwrap();
                    let aliases = source.read_page_aliases(id).unwrap().unwrap_or_default();
                    (block, props, tags, files, mark, aliases)
                })
                .filter(|(b, ..)| b.block_id == page || b.parent_id.as_deref() == Some(page))
                .collect();
            let saw = self.what_a_move_sees(page);
            let leaves_marks = self.leaves_marks;
            let source = self.doc(from);
            if leaves_marks {
                let left = source.get_block_map(page, "left").unwrap();
                left.insert(FIELD_LEFT_AT, at).unwrap();
            }
            remove_as_format_10_did(source, page);
            // A copy the version had not merged shows from here on.
            source.rebuild_index();
            let target = self.doc(to);
            for (b, props, tags, files, mark, aliases) in blocks {
                let parent = b.parent_id.as_deref();
                target
                    .apply_create_block_at(&b.block_id, &b.block_type, &b.content, parent, 9)
                    .unwrap();
                for (key, value) in props {
                    target
                        .apply_set_property_typed(&b.block_id, &key, &value)
                        .unwrap();
                }
                for tag in tags {
                    target.apply_add_tag(&b.block_id, &tag).unwrap();
                }
                for file in files {
                    let (id, fields) = (&file.attachment_id, &file.fields);
                    target
                        .apply_add_attachment(&b.block_id, id, fields)
                        .unwrap();
                }
                for alias in aliases {
                    target.apply_add_page_alias(&b.block_id, &alias).unwrap();
                }
                if let Some(at) = mark {
                    target.apply_delete_block(&b.block_id, &at).unwrap();
                }
            }
            if !leaves_marks {
                target.doc.commit();
                return;
            }
            for (_, id) in target.subtree(target.node_for(page).unwrap()) {
                let meta = target.get_block_map(&id, "stamp").unwrap();
                meta.insert(FIELD_MOVED_AT, at).unwrap();
            }
            let moved = target.get_block_map(page, "saw").unwrap();
            moved.insert(FIELD_MOVE_SAW, saw).unwrap();
            target.doc.commit();
        }
        /// The history of each document that has or had the page.
        fn what_a_move_sees(&self, page: &str) -> LoroValue {
            let had = |doc: &LoroEngine| {
                doc.tree().nodes().into_iter().any(|node| {
                    let meta = doc.tree().get_meta(node).unwrap();
                    read_string(&meta, FIELD_BLOCK_ID).is_ok_and(|id| id == page)
                })
            };
            let docs = self.docs.iter().filter(|(_, doc)| had(doc));
            let saw: HashMap<String, LoroValue> = docs
                .map(|(space, doc)| ((*space).to_owned(), doc.doc.oplog_vv().encode().into()))
                .collect();
            saw.into()
        }
        fn join(&self) -> LoroEngine {
            let (mut one, copies) = self.joined();
            one.carry_from_copies(copies).unwrap();
            one
        }
        fn joined(&self) -> (LoroEngine, MergedCopies) {
            let mut one = LoroEngine::with_peer_id(&self.name).unwrap();
            for (space, doc) in &self.docs {
                one.join_space(space, &doc.doc, &VersionVector::default())
                    .unwrap();
            }
            let copies = one.finish_join().unwrap();
            (one, copies)
        }
        fn differences(&self, one: &LoroEngine) -> Vec<String> {
            let of = |(space, doc): &(&str, LoroEngine)| one.join_differences(space, doc).unwrap();
            self.docs.iter().flat_map(of).collect()
        }
    }

    /// A purge or a move out of a document before format 11: it emptied what
    /// was filed for each block, then took out the slots and the node.
    fn remove_as_format_10_did(doc: &mut LoroEngine, block_id: &str) {
        for (_, id) in doc.subtree(doc.node_for(block_id).unwrap()) {
            for file in doc.read_attachments(&id).unwrap().unwrap_or_default() {
                doc.apply_delete_attachment(&id, &file.attachment_id, 8)
                    .unwrap();
            }
            for base in [PAGE_ALIASES_ROOT, BLOCK_PROPERTIES_ROOT, BLOCK_TAGS_ROOT] {
                if let Some(slot) = doc.root_of(base, &id).get(&id) {
                    slot.into_container()
                        .unwrap()
                        .into_map()
                        .unwrap()
                        .clear()
                        .unwrap();
                }
            }
        }
        doc.remove_block(block_id);
    }

    fn text(e: &LoroEngine, id: &str) -> Option<String> {
        e.read_block(id).unwrap().map(|b| b.content)
    }
    fn prop(e: &LoroEngine, id: &str, key: &str) -> Option<String> {
        let value = e.read_property_typed(id, key).unwrap();
        value.and_then(|v| v.as_legacy_string())
    }
    fn meet(a: &mut LoroEngine, b: &mut LoroEngine) {
        let (of_a, of_b) = (a.export_snapshot().unwrap(), b.export_snapshot().unwrap());
        a.import(&of_b).unwrap();
        b.import(&of_a).unwrap();
        assert_eq!(
            a.doc.get_deep_value(),
            b.doc.get_deep_value(),
            "devices equal"
        );
    }

    fn pull(to: &mut LoroEngine, from: &LoroEngine) -> ImportDelta {
        let update = from.export_update_since(&to.version_vector()).unwrap();
        to.import_with_changed_purged_tagscope(&update).unwrap()
    }

    /// What each block has that is not its parent's.
    fn shows(one: &LoroEngine) -> std::collections::BTreeMap<String, String> {
        let ids = one.live_blocks_preorder();
        let of = |id: &str| {
            let mut block = one.read_block(id).unwrap().unwrap();
            block.space = block.space.filter(|_| block.parent_id.is_none());
            let shown = (
                block,
                one.delete_mark(one.node_for(id).unwrap()).unwrap(),
                prop(one, id, "stage"),
                one.read_tags(id).unwrap(),
                one.read_page_aliases(id).unwrap(),
            );
            format!("{shown:?}")
        };
        ids.iter()
            .map(|id| (id.to_string(), of(id.as_str())))
            .collect()
    }

    /// [`pull`], which names every block that shows something else after it.
    fn pull_and_tell(to: &mut LoroEngine, from: &LoroEngine) {
        let before = shows(to);
        let delta = pull(to, from);
        for (id, now) in shows(to) {
            assert!(
                before.get(&id) == Some(&now) || delta.changed.iter().any(|told| *told == *id),
                "{id} is {now} and was {:?}, and the import does not say so",
                before.get(&id)
            );
        }
    }

    /// A page with a block in Personal, both devices synced.
    fn two_devices() -> (Old, Old) {
        two_devices_named("dev-a", "dev-b")
    }

    fn two_devices_named(a: &str, b: &str) -> (Old, Old) {
        let (mut a, mut b) = (Old::new(a), Old::new(b));
        let home = a.doc(HOME);
        home.apply_create_block_at(PAGE, "page", "Page", None, 0)
            .unwrap();
        home.apply_create_block_at(BLOCK, "content", "text", Some(PAGE), 0)
            .unwrap();
        home.apply_set_property(BLOCK, "stage", Some("first"))
            .unwrap();
        b.sync(&a);
        (a, b)
    }

    #[test]
    fn the_joined_document_shows_what_every_document_showed_7901() {
        let mut a = Old::new("dev-a");
        for space in [HOME, WORK] {
            let id = |n: usize| format!("{space}{n}");
            let doc = a.doc(space);
            doc.apply_create_block_at(TAG, "tag", "Red", None, 0)
                .unwrap();
            for n in 0..4 {
                doc.apply_create_block_at(&id(n), "page", "Page", None, 0)
                    .unwrap();
            }
            doc.apply_create_block_at(&id(5), "content", "one", Some(&id(0)), 0)
                .unwrap();
            doc.apply_create_block_at(&id(6), "content", "two", Some(&id(0)), 0)
                .unwrap();
            doc.apply_edit_via_diff_splice(&id(5), "one and more")
                .unwrap();
            doc.apply_set_property_typed(&id(5), "n", &PropertyValue::Num(2.5))
                .unwrap();
            doc.apply_set_property_typed(&id(5), "on", &PropertyValue::Bool(true))
                .unwrap();
            doc.apply_add_tag(&id(5), TAG).unwrap();
            doc.seed_legacy_tag_list(&id(6), &[TAG]).unwrap();
            // A map from before #7838: a container of its own, not a mergeable one.
            let map = doc.doc.get_map(BLOCK_PROPERTIES_ROOT);
            let map = map.insert_container(&id(6), LoroMap::new()).unwrap();
            map.insert("kind", "book").unwrap();
            doc.apply_add_page_alias(&id(1), "Alias").unwrap();
            doc.apply_add_attachment(&id(5), FILE, &a_file()).unwrap();
            doc.apply_delete_block(&id(3), "2026-01-01T00:00:00Z")
                .unwrap();
            let def = PropertyDefState {
                value_type: if space == HOME { "text" } else { "number" }.into(),
                options: None,
                multiple: false,
                description: None,
            };
            let defs = doc.doc.get_map(PROPERTY_DEFINITIONS_ROOT);
            defs.insert("n", property_defs::def_to_loro(&def)).unwrap();
        }
        // One block is in one document.
        a.doc(WORK).remove_block(TAG);
        let one = a.reopened().join();
        assert_eq!(a.differences(&one), Vec::<String>::new());
        assert_eq!(one.count_alive_blocks().unwrap(), 11, "every block, once");
        assert_eq!(
            prop(&one, &format!("{WORK}6"), "kind").as_deref(),
            Some("book")
        );
        assert_eq!(
            one.read_attachments(&format!("{WORK}5"))
                .unwrap()
                .unwrap()
                .len(),
            1
        );
        // The readers of all blocks find what is filed under a space.
        assert!(one.attachment_block(FILE).is_some());
        let aliases = one.page_alias_claims();
        assert!(aliases.contains(&(format!("{WORK}1"), "Alias".into())));
        let definition = |space| one.read_property_def(space, "n").unwrap().unwrap();
        assert_ne!(
            definition(HOME),
            definition(WORK),
            "each space keeps its own"
        );
    }

    /// The mark a block has from above it goes with the copy of the page that
    /// is merged, and is no reason to refuse the vault.
    #[test]
    fn a_block_of_a_deleted_copy_of_a_page_is_no_difference_7901() {
        let (mut a, _) = two_devices();
        a.doc(HOME).apply_delete_block(PAGE, "7").unwrap();
        let work = a.doc(WORK);
        work.apply_create_block_at(PAGE, "page", "Page", None, 1)
            .unwrap();
        let meta = work.get_block_map(PAGE, "test").unwrap();
        meta.insert(FIELD_MOVED_AT, 9).unwrap();
        work.doc.commit();

        let one = a.joined().0;
        assert_eq!(a.differences(&one), Vec::<String>::new());
        assert_eq!(text(&one, BLOCK), Some("text".into()));
        assert_eq!(one.read_deleted_at(BLOCK).unwrap(), None);
    }

    #[test]
    fn a_difference_is_seen_7901() {
        const OTHER: &str = "01HZ0000000000000000000P02";
        type Change = fn(&mut LoroEngine);
        let (mut a, _) = two_devices();
        let home = a.doc(HOME);
        home.apply_create_block_at(NEW, "content", "", Some(PAGE), 1)
            .unwrap();
        home.apply_create_block_at(OTHER, "page", "", None, 1)
            .unwrap();
        let held = format!("{BLOCK}: what it holds");
        let changes: [(Change, String); 11] = [
            (
                |e| e.apply_edit_via_diff_splice(BLOCK, "x").unwrap(),
                held.clone(),
            ),
            (
                |e| e.apply_set_property(BLOCK, "stage", None).unwrap(),
                held.clone(),
            ),
            (|e| e.apply_add_tag(BLOCK, TAG).unwrap(), held.clone()),
            (
                |e| e.apply_add_page_alias(BLOCK, "x").unwrap(),
                held.clone(),
            ),
            (
                |e| e.apply_add_attachment(BLOCK, FILE, &a_file()).unwrap(),
                held.clone(),
            ),
            (|e| e.apply_delete_block(BLOCK, "7").unwrap(), held.clone()),
            (
                |e| {
                    let meta = e.get_block_map(BLOCK, "test").unwrap();
                    meta.insert(FIELD_MOVED_AT, 7).unwrap();
                },
                held,
            ),
            (
                |e| e.apply_move_block(NEW, Some(PAGE), 0).unwrap(),
                format!("{PAGE}: order under it"),
            ),
            (
                |e| e.apply_move_block(OTHER, None, 0).unwrap(),
                format!("{HOME}: order of its pages"),
            ),
            (
                |e| {
                    let defs = e.doc.get_map(PROPERTY_DEFINITIONS_ROOT);
                    defs.insert(&def_slot(HOME, "n"), 1).unwrap();
                },
                format!("{HOME}: property definitions"),
            ),
            (
                |e| e.apply_purge_block(OTHER).unwrap(),
                format!("{OTHER}: gone"),
            ),
        ];
        for (n, (change, expected)) in changes.into_iter().enumerate() {
            let mut one = a.join();
            assert_eq!(a.differences(&one), Vec::<String>::new());
            change(&mut one);
            assert_eq!(a.differences(&one), [expected], "{n}");
        }
        let mut one = a.join();
        one.place_in_space(OTHER, WORK, 7).unwrap();
        assert!(a.differences(&one).contains(&format!("{OTHER}: its space")));
    }

    fn a_file() -> AttachmentFields {
        AttachmentFields {
            filename: "a.png".into(),
            mime_type: "image/png".into(),
            fs_path: "p".into(),
            size_bytes: 3,
            created_at: 1,
            content_hash: Some("h".into()),
        }
    }

    /// Alone, at different times, with something unsent on each side.
    #[test]
    fn devices_that_convert_alone_end_with_one_history_7901() {
        let (mut a, mut b) = two_devices();
        a.doc(HOME)
            .apply_edit_via_diff_splice(BLOCK, "text of a")
            .unwrap();
        let mut one_a = a.join();
        one_a
            .apply_create_block_at(NEW, "content", "later", Some(PAGE), 0)
            .unwrap();
        one_a
            .apply_set_property(BLOCK, "stage", Some("a's"))
            .unwrap();
        // Weeks later.
        b.doc(HOME)
            .apply_edit_via_diff_splice(BLOCK, "b's text")
            .unwrap();
        b.doc(HOME)
            .apply_set_property(BLOCK, "place", Some("b's"))
            .unwrap();
        let mut one_b = b.join();
        meet(&mut one_a, &mut one_b);
        for one in [&one_a, &one_b] {
            assert_eq!(text(one, BLOCK).as_deref(), Some("b's text of a"));
            assert_eq!(text(one, NEW).as_deref(), Some("later"));
            assert_eq!(prop(one, BLOCK, "stage").as_deref(), Some("a's"));
            assert_eq!(prop(one, BLOCK, "place").as_deref(), Some("b's"));
        }
    }

    /// What two devices did at once, Loro settles by their writer ids.
    #[test]
    fn what_two_devices_did_at_once_comes_out_as_before_7901() {
        for n in 0..20 {
            let (mut a, mut b) = two_devices_named(&format!("a{n}"), &format!("b{n}"));
            for (device, new) in [(&mut a, NEW), (&mut b, "01HZ0000000000000000000B03")] {
                let name = device.name.clone();
                let doc = device.doc(HOME);
                doc.apply_edit_via_diff_splice(BLOCK, &format!("text {name}"))
                    .unwrap();
                doc.apply_set_property(BLOCK, "stage", Some(&name)).unwrap();
                doc.apply_create_block_at(new, "content", "", Some(PAGE), 1)
                    .unwrap();
            }
            b.sync(&a);
            assert_eq!(b.differences(&b.join()), Vec::<String>::new(), "{n}");
        }
    }

    /// Two devices each moved the page to one space, and neither version merged
    /// the copies. The words are typed on the one that is shown.
    #[test]
    fn copies_of_a_page_within_one_document_are_merged_7901() {
        for n in 0..20 {
            let (mut a, mut b) = two_devices_named(&format!("a{n}"), &format!("b{n}"));
            a.move_page(HOME, WORK, 5);
            b.move_page(HOME, WORK, 5);
            b.sync(&a);
            let work = b.doc(WORK);
            assert!(!work.rebuild_index().is_empty(), "two copies");
            for id in [PAGE, BLOCK] {
                work.apply_edit_via_diff_splice(id, "typed").unwrap();
            }

            work.merge_twins().unwrap();
            let one = b.join();

            assert_eq!(b.differences(&one), Vec::<String>::new(), "{n}");
            assert_eq!(one.count_alive_blocks().unwrap(), 2);
            for id in [PAGE, BLOCK] {
                assert_eq!(text(&one, id).as_deref(), Some("typed"), "{n}");
            }
        }
    }

    /// The copies of P, one per space it was moved to, are merged once the
    /// devices meet. Before that each put P and another page below each other.
    #[test]
    fn copies_of_a_page_above_and_below_another_page_are_merged_7901() {
        const OTHER: &str = "01HZ0000000000000000000P02";
        const CLUB: &str = "01HZ0000000000000000000S03";
        let (mut a, mut b) = two_devices();
        a.doc(HOME)
            .apply_create_block_at(OTHER, "page", "Other", None, 1)
            .unwrap();
        b.sync(&a);
        for device in [&mut a, &mut b] {
            device.docs.push((CLUB, Old::empty(&device.name)));
        }
        a.move_page(HOME, WORK, 5);
        b.move_page(HOME, CLUB, 9);
        let (mut one_a, mut one_b) = (a.join(), b.join());
        one_a.apply_move_block(OTHER, Some(PAGE), 0).unwrap();
        one_b.apply_move_block(PAGE, Some(OTHER), 0).unwrap();

        let (of_a, of_b) = (
            one_a.export_snapshot().unwrap(),
            one_b.export_snapshot().unwrap(),
        );
        one_a.import_with_changed_blocks(&of_b).unwrap();
        one_b.import_with_changed_blocks(&of_a).unwrap();
        meet(&mut one_a, &mut one_b);

        assert_eq!(one_a.count_alive_blocks().unwrap(), 3, "each once");
        assert_eq!(one_a.read_parent(OTHER).unwrap().as_deref(), Some(PAGE));
        assert_eq!(one_a.read_parent(BLOCK).unwrap().as_deref(), Some(PAGE));
        assert_eq!(one_a.read_parent(PAGE).unwrap(), None);
    }

    #[test]
    fn a_device_made_what_it_made_before_the_conversion_7901() {
        let (a, b) = two_devices();
        assert!(a.join().created_here(PAGE));
        assert!(!b.join().created_here(PAGE));
    }

    const QUEUE: &str = "01HZ0000000000000000000P02";
    const CLUB: &str = "01HZ0000000000000000000S03";

    /// [`two_devices`] with a second page, with one tag and one state set
    /// before both had it.
    fn two_pages() -> (Old, Old) {
        let (mut a, mut b) = two_devices();
        for device in [&mut a, &mut b] {
            device.docs.push((CLUB, Old::empty(&device.name)));
        }
        let home = a.doc(HOME);
        home.apply_create_block_at(QUEUE, "page", "Queue", None, 1)
            .unwrap();
        home.apply_create_block_at(NEW, "content", "second", Some(PAGE), 1)
            .unwrap();
        home.apply_add_tag(BLOCK, "OLD").unwrap();
        b.sync(&a);
        (a, b)
    }

    /// Everything a device can write on a page, each as one step.
    type OnThePage = (&'static str, fn(&mut LoroEngine));
    fn on_the_page() -> Vec<OnThePage> {
        vec![
            ("words", |e| {
                e.apply_edit_via_diff_splice(BLOCK, "text of a").unwrap();
            }),
            ("title", |e| {
                e.apply_edit_via_diff_splice(PAGE, "Page of a").unwrap();
            }),
            ("state", |e| {
                e.apply_set_property(BLOCK, "stage", Some("a's")).unwrap();
            }),
            ("tag", |e| e.apply_add_tag(BLOCK, TAG).unwrap()),
            ("tag off", |e| e.apply_remove_tag(BLOCK, "OLD").unwrap()),
            ("file", |e| {
                e.apply_add_attachment(BLOCK, FILE, &a_file()).unwrap();
            }),
            ("alias", |e| e.apply_add_page_alias(PAGE, "Plan").unwrap()),
            ("block deleted", |e| {
                e.apply_delete_block(BLOCK, "7").unwrap();
            }),
            ("page deleted", |e| e.apply_delete_block(PAGE, "7").unwrap()),
            ("dragged away", |e| {
                e.apply_move_block_to(BLOCK, Some(QUEUE), 0).unwrap();
            }),
            ("dragged down", |e| {
                e.apply_move_block_to(BLOCK, Some(PAGE), 1).unwrap();
            }),
            ("new block", |e| {
                let id = "01HZ0000000000000000000B09";
                e.apply_create_block_at(id, "content", "made", Some(PAGE), 0)
                    .unwrap();
            }),
        ]
    }

    /// What the user sees of the vault, without where the page is.
    fn seen(one: &LoroEngine) -> Vec<String> {
        let mut seen = Vec::new();
        for id in one.live_blocks_preorder() {
            let id = id.as_str();
            let block = one.read_block(id).unwrap().unwrap();
            let mut tags = one.read_tags(id).unwrap();
            tags.sort();
            let files = one.read_attachments(id).unwrap().unwrap_or_default();
            seen.push(format!(
                "{id} {:?} under {:?} at {} {:?} {tags:?} {:?} {:?} {:?}",
                block.content,
                block.parent_id,
                if block.parent_id.is_some() {
                    block.position
                } else {
                    0
                },
                prop(one, id, "stage"),
                files.iter().map(|f| &f.attachment_id).collect::<Vec<_>>(),
                one.read_page_aliases(id).unwrap().unwrap_or_default(),
                one.read_deleted_at(id).unwrap(),
            ));
        }
        seen.sort();
        seen
    }

    /// Each kind of write a device made on a page before it converted, which
    /// the other one moved without it, is there as if nobody had moved the
    /// page: whether the first device moved it as well, wrote before that or
    /// after, and whether its last sync brought all of the other one's
    /// documents, one or none.
    #[test]
    fn what_was_written_on_a_page_another_device_moved_is_there_7901() {
        let mut wrong = Vec::new();
        for (kind, write) in on_the_page() {
            let expected = {
                let (mut a, _) = two_pages();
                write(a.doc(HOME));
                seen(&a.join())
            };
            for own_move in ["none", "before", "after"] {
                for brought in [&[][..], &[HOME], &[WORK], &[HOME, WORK]] {
                    let (mut a, mut b) = two_pages();
                    b.move_page(HOME, WORK, 9);
                    if own_move == "before" {
                        a.move_page(HOME, CLUB, 5);
                        if kind == "dragged away" {
                            continue;
                        }
                        write(a.doc(CLUB));
                    } else {
                        write(a.doc(HOME));
                    }
                    if own_move == "after" {
                        a.move_page(HOME, CLUB, 5);
                    }
                    let what = format!("{kind}, own move {own_move}, brought {brought:?}");
                    // What a sync cut off after a document leaves; a delete that
                    // reached it alone is the business of the rows.
                    if own_move == "none" && brought.contains(&HOME) {
                        continue;
                    }
                    for space in brought {
                        let bytes = b.doc(space).export_snapshot().unwrap();
                        a.doc(space).import(&bytes).unwrap();
                    }
                    let (mut one_a, mut one_b) = (a.join(), b.join());
                    for _ in 0..2 {
                        pull_and_tell(&mut one_a, &one_b);
                        pull_and_tell(&mut one_b, &one_a);
                    }
                    for one in [&one_a, &one_b] {
                        if seen(one) != expected {
                            wrong.push(format!("{what}: {:#?} not {expected:#?}", seen(one)));
                        }
                        assert_eq!(one.space_of(PAGE).as_deref(), Some(WORK), "{what}");
                    }
                }
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    /// A moved the page there and back and B there, and the two had synced since.
    /// A's move back emptied what the block of B's copy had, tags included:
    /// nobody took them off.
    #[test]
    fn a_tag_that_a_move_emptied_stays_on_the_block_7901() {
        let (mut a, mut b) = two_devices();
        a.doc(HOME).apply_add_tag(BLOCK, TAG).unwrap();
        b.sync(&a);
        a.move_page(HOME, WORK, 5);
        b.move_page(HOME, WORK, 6);
        a.move_page(WORK, HOME, 7);
        a.sync(&b);
        b.sync(&a);

        let (mut one_a, mut one_b) = (a.join(), b.join());
        for _ in 0..2 {
            pull(&mut one_a, &one_b);
            pull(&mut one_b, &one_a);
        }

        for one in [&one_a, &one_b] {
            assert_eq!(one.space_of(PAGE).as_deref(), Some(HOME));
            assert_eq!(one.read_tags(BLOCK).unwrap(), [TAG]);
        }
    }

    /// The reason for the names per space. The write in the old space is later
    /// by Loro's clock than all of the new one's.
    /// Convert both and let them meet. What each block has below it.
    fn below_once_met(a: &Old, b: &Old, parent: Option<&str>) -> Vec<String> {
        let (mut one_a, mut one_b) = (a.join(), b.join());
        for _ in 0..2 {
            pull_and_tell(&mut one_a, &one_b);
            pull_and_tell(&mut one_b, &one_a);
        }
        let below = one_a.children_ordered_block_ids(parent).unwrap();
        assert_eq!(below, one_b.children_ordered_block_ids(parent).unwrap());
        below
    }

    /// Both moved the page, and one had dragged a block in it first. A copy that
    /// a move made is not a place the user chose.
    #[test]
    fn a_block_dragged_before_two_moves_stays_there_7901() {
        for (dragged_by, last) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
            let (mut a, mut b) = two_devices();
            a.doc(HOME)
                .apply_create_block_at(NEW, "content", "", Some(PAGE), 1)
                .unwrap();
            b.sync(&a);
            let mut both = [a, b];
            both[dragged_by]
                .doc(HOME)
                .apply_move_block(NEW, Some(PAGE), 0)
                .unwrap();
            both[1 - last].move_page(HOME, WORK, 5);
            both[last].move_page(HOME, WORK, 6);

            let order = below_once_met(&both[0], &both[1], Some(PAGE));
            assert_eq!(order, [NEW, BLOCK], "by {dragged_by}, last {last}");
        }
    }

    fn once_met(a: &Old, b: &Old) -> LoroEngine {
        let (mut one_a, mut one_b) = (a.join(), b.join());
        for _ in 0..2 {
            pull_and_tell(&mut one_a, &one_b);
            pull_and_tell(&mut one_b, &one_a);
        }
        assert_eq!(shows(&one_a), shows(&one_b));
        one_a
    }

    /// 1.0 leaves nothing on a page it moved. A sync that broke off brought the
    /// copy it made and not that the old one is gone: whichever of the two is
    /// kept, there is one.
    #[test]
    fn a_page_moved_by_an_old_version_is_there_7901() {
        for (from, to) in [(HOME, WORK), (WORK, HOME)] {
            let (mut a, mut b) = (Old::new("dev-a"), Old::new("dev-b"));
            a.leaves_marks = false;
            let doc = a.doc(from);
            doc.apply_create_block_at(PAGE, "page", "Page", None, 0)
                .unwrap();
            doc.apply_create_block_at(BLOCK, "content", "text", Some(PAGE), 0)
                .unwrap();
            b.sync(&a);
            a.move_page(from, to, 5);
            let came = a.doc(to).export_snapshot().unwrap();
            b.doc(to).import(&came).unwrap();

            let one = once_met(&a, &b);
            assert_eq!(text(&one, PAGE), Some("Page".into()), "from {from}");
            assert_eq!(text(&one, BLOCK), Some("text".into()), "from {from}");
            assert_eq!(one.read_parent(BLOCK).unwrap().as_deref(), Some(PAGE));
            assert_eq!(one.read_deleted_at(PAGE).unwrap(), None);
        }
    }

    /// Nor is it known then what two of its copies had in common.
    #[test]
    fn text_on_two_copies_of_an_old_version_is_there_once_7901() {
        for (a_types, b_types, there) in [("", " more", "text more"), (" more", "", "text more")] {
            let (mut a, mut b) = two_devices();
            (a.leaves_marks, b.leaves_marks) = (false, false);
            type_more(a.doc(HOME), BLOCK, a_types);
            type_more(b.doc(HOME), BLOCK, b_types);
            a.move_page(HOME, WORK, 5);
            b.move_page(HOME, WORK, 6);

            assert_eq!(text(&once_met(&a, &b), BLOCK), Some(there.into()));
        }
    }

    /// The text a block had as an old version moved it is known by the node it
    /// left.
    #[test]
    fn a_word_typed_before_an_old_move_is_there_once_7901() {
        for (mine, his) in [(" mine", " his"), (" his", " mine")] {
            for swapped in [false, true] {
                let (mut a, mut b) = two_devices();
                let (mover, other) = if swapped {
                    (&mut b, &mut a)
                } else {
                    (&mut a, &mut b)
                };
                mover.leaves_marks = false;
                type_more(mover.doc(HOME), BLOCK, mine);
                type_more(other.doc(HOME), BLOCK, his);
                mover.move_page(HOME, WORK, 5);

                let whole = text(&once_met(&a, &b), BLOCK).unwrap();
                for word in ["text", "mine", "his"] {
                    assert_eq!(whole.matches(word).count(), 1, "{word} in {whole}");
                }
            }
        }
    }

    /// Both moved the page, and one deleted it for good after its update. The
    /// text the other has to bring is there already, so it writes nothing.
    #[test]
    fn a_page_two_old_versions_moved_and_one_deleted_is_gone_7901() {
        for (one, other) in [("dev-a", "dev-b"), ("dev-b", "dev-a")] {
            let (mut a, mut b) = (Old::new(one), Old::new(other));
            (a.leaves_marks, b.leaves_marks) = (false, false);
            a.doc(HOME)
                .apply_create_block_at(PAGE, "page", "Page", None, 0)
                .unwrap();
            b.sync(&a);
            a.move_page(HOME, WORK, 5);
            b.move_page(HOME, WORK, 6);
            let (mut one_a, mut one_b) = (a.join(), b.join());
            one_a.apply_delete_block(PAGE, "7").unwrap();
            one_a.apply_purge_block(PAGE).unwrap();
            for _ in 0..2 {
                pull_and_tell(&mut one_b, &one_a);
                pull_and_tell(&mut one_a, &one_b);
            }
            assert_eq!(shows(&one_a), shows(&one_b), "{one} deleted it");
        }
    }

    /// On the old version, B made a page in a space while A deleted the
    /// space. The page has no placement of its own, and brings the space back
    /// all the same.
    #[test]
    fn a_page_from_before_the_conversion_brings_its_deleted_space_back_7901() {
        let (mut a, mut b) = (Old::new("dev-a"), Old::new("dev-b"));
        let work = a.doc(WORK);
        work.apply_create_block_at(WORK, "page", "Work", None, 0)
            .unwrap();
        work.apply_set_property(WORK, "is_space", Some("true"))
            .unwrap();
        b.sync(&a);
        b.doc(WORK)
            .apply_create_block_at(PAGE, "page", "Page", None, 0)
            .unwrap();
        a.doc(WORK).apply_delete_block(WORK, "5").unwrap();
        let (mut one_a, mut one_b) = (a.join(), b.join());

        pull(&mut one_b, &one_a);
        pull(&mut one_a, &one_b);

        for one in [&one_a, &one_b] {
            assert_eq!(one.space_of(PAGE).as_deref(), Some(WORK));
            assert_eq!(one.read_deleted_at(WORK).unwrap(), None);
        }
    }

    /// One erased the text of a block, and then both moved the page.
    #[test]
    fn text_erased_before_two_moves_stays_away_7901() {
        for (at_a, at_b) in [(5, 6), (6, 5)] {
            let (mut a, mut b) = two_devices();
            a.doc(HOME).apply_edit_via_diff_splice(BLOCK, "").unwrap();
            a.move_page(HOME, WORK, at_a);
            b.move_page(HOME, WORK, at_b);
            let one = once_met(&a, &b);
            assert_eq!(text(&one, BLOCK), Some(String::new()), "{at_a} {at_b}");
        }
    }

    /// Both moved the page, each to another space, and one of them had dropped
    /// the copy of the other.
    #[test]
    fn text_on_copies_in_two_spaces_is_there_once_7901() {
        const THIRD: &str = "01HZ0000000000000000000S03";
        let (mut a, mut b) = two_devices();
        for device in [&mut a, &mut b] {
            let doc = Old::empty(&device.name);
            device.docs.push((THIRD, doc));
        }
        let mine = "mine text";
        a.doc(HOME).apply_edit_via_diff_splice(BLOCK, mine).unwrap();
        type_more(b.doc(HOME), BLOCK, " his");
        a.move_page(HOME, THIRD, 5);
        b.move_page(HOME, WORK, 6);
        b.sync(&a);
        let third = b.doc(THIRD);
        third.rebuild_index();
        let left = third.get_block_map(PAGE, "left").unwrap();
        left.insert(FIELD_LEFT_AT, 6).unwrap();
        remove_as_format_10_did(third, PAGE);

        let one = once_met(&a, &b);
        assert_eq!(text(&one, BLOCK), Some("mine text his".into()));
    }

    /// One deleted a page for good that the other moved: it is in the Trash.
    #[test]
    fn a_page_deleted_for_good_and_moved_is_in_the_trash_7901() {
        let (mut a, mut b) = two_devices();
        a.move_page(HOME, WORK, 5);
        let home = b.doc(HOME);
        home.apply_delete_block(PAGE, "7").unwrap();
        remove_as_format_10_did(home, PAGE);

        let mut one = once_met(&b, &a);
        let deleted = one.deleted_at_ms(PAGE).unwrap().unwrap();
        assert!(deleted > 7, "it stays there as long as any other");
        assert_eq!(one.deleted_at_ms(BLOCK).unwrap(), Some(deleted));

        one.apply_restore_block(PAGE).unwrap();
        let mut other = LoroEngine::with_peer_id("dev-c").unwrap();
        pull(&mut other, &one);
        other
            .apply_create_block_at(NEW, "page", "", None, 1)
            .unwrap();
        pull_and_tell(&mut one, &other);
        for one in [&one, &other] {
            assert_eq!(one.read_deleted_at(PAGE).unwrap(), None, "it is restored");
        }
    }

    /// The page this device moved comes from another one. It was not deleted.
    #[test]
    fn a_page_this_device_moved_is_not_in_the_trash_7901() {
        let (mut a, mut b) = two_devices();
        a.move_page(HOME, WORK, 5);
        let home = b.doc(HOME);
        home.apply_create_block_at(NEW, "page", "so that its removal is the later", None, 1)
            .unwrap();
        remove_as_format_10_did(home, PAGE);

        let one = once_met(&b, &a);
        assert_eq!(text(&one, PAGE), Some("Page".into()));
        assert_eq!(one.read_deleted_at(PAGE).unwrap(), None);
    }

    /// Both moved the page, and one tagged a block on the copy of the other,
    /// which had typed there. The one that tagged has no text to bring.
    #[test]
    fn a_tag_on_the_copy_of_another_leaves_the_text_7901() {
        for (one, other) in [("dev-a", "dev-b"), ("dev-b", "dev-a")] {
            let (mut a, mut b) = (Old::new(one), Old::new(other));
            let doc = a.doc(HOME);
            doc.apply_create_block_at(PAGE, "page", "Page", None, 0)
                .unwrap();
            doc.apply_create_block_at(BLOCK, "content", "text", Some(PAGE), 0)
                .unwrap();
            b.sync(&a);
            a.move_page(HOME, WORK, 9);
            b.move_page(HOME, WORK, 5);
            type_more(b.doc(WORK), BLOCK, " his");
            a.sync(&b);
            let work = a.doc(WORK);
            let his = work.live_nodes_with_block_id().into_iter();
            let his = his.filter(|(node, id)| id == BLOCK && work.moved_at(*node) == Some(5));
            let his: Vec<_> = his.map(|(node, id)| (id, node)).collect();
            work.index.extend(his);
            work.apply_add_tag(BLOCK, TAG).unwrap();

            assert_eq!(text(&a.join(), BLOCK), Some("text".into()));
            let one = once_met(&a, &b);
            assert_eq!(text(&one, BLOCK), Some("text his".into()));
            assert_eq!(one.read_tags(BLOCK).unwrap(), [TAG]);
        }
    }

    /// The device that moved the page got the block another had dragged out of it
    /// and typed on, and kept the copy it had made.
    #[test]
    fn text_on_a_block_dragged_out_of_a_moved_page_is_there_7901() {
        const OTHER: &str = "01HZ0000000000000000000P02";
        let (mut a, mut b) = two_devices();
        a.doc(HOME)
            .apply_create_block_at(OTHER, "page", "", None, 1)
            .unwrap();
        b.sync(&a);
        a.move_page(HOME, WORK, 5);
        let home = b.doc(HOME);
        home.apply_move_block(BLOCK, Some(OTHER), 0).unwrap();
        type_more(home, BLOCK, " his");
        a.sync(&b);
        let home = a.doc(HOME);
        home.rebuild_index();
        let left = home.get_block_map(BLOCK, "left").unwrap();
        left.insert(FIELD_LEFT_AT, 5).unwrap();
        remove_as_format_10_did(home, BLOCK);

        let one = once_met(&a, &b);
        assert_eq!(text(&one, BLOCK), Some("text his".into()));
    }

    /// Both moved the page, and one had a block in it that the other, which
    /// moved it last, typed on where it was before.
    #[test]
    fn text_on_a_block_one_of_two_moves_took_along_is_there_7901() {
        const OTHER: &str = "01HZ0000000000000000000P02";
        for last in [0, 1] {
            let (mut a, mut b) = two_devices();
            let home = a.doc(HOME);
            home.apply_create_block_at(OTHER, "page", "", None, 1)
                .unwrap();
            home.apply_create_block_at(NEW, "content", "new", Some(OTHER), 0)
                .unwrap();
            b.sync(&a);
            type_more(a.doc(HOME), NEW, " mine");
            b.doc(HOME).apply_move_block(NEW, Some(PAGE), 0).unwrap();
            a.move_page(HOME, WORK, 5 + last);
            b.move_page(HOME, WORK, 6 - last);

            assert_eq!(below_once_met(&a, &b, Some(PAGE)), [NEW, BLOCK]);
            let mut one = a.join();
            pull(&mut one, &b.join());
            assert_eq!(text(&one, NEW), Some("new mine".into()), "{last}");
        }
    }

    /// Each put one of two blocks below the other: the copy that moved has it
    /// its way.
    #[test]
    fn two_blocks_put_below_each_other_go_by_the_move_7901() {
        let (mut a, mut b) = two_devices();
        a.doc(HOME)
            .apply_create_block_at(NEW, "content", "", Some(PAGE), 1)
            .unwrap();
        b.sync(&a);
        a.doc(HOME).apply_move_block(BLOCK, Some(NEW), 0).unwrap();
        b.move_page(HOME, WORK, 5);
        b.doc(WORK).apply_move_block(NEW, Some(BLOCK), 0).unwrap();

        assert_eq!(below_once_met(&a, &b, Some(PAGE)), [BLOCK]);
        assert_eq!(below_once_met(&a, &b, Some(BLOCK)), [NEW]);
    }

    /// One takes a page out of the page the other moves with it.
    #[test]
    fn a_page_taken_out_of_a_moved_page_is_below_none_7901() {
        let (mut a, mut b) = two_devices();
        a.doc(HOME)
            .apply_create_block_at(NEW, "page", "", Some(PAGE), 1)
            .unwrap();
        b.sync(&a);
        a.doc(HOME).apply_move_block(NEW, None, 0).unwrap();
        b.move_page(HOME, WORK, 5);

        let pages = below_once_met(&a, &b, None);
        assert!(pages.contains(&NEW.to_owned()));
        assert_eq!(below_once_met(&a, &b, Some(PAGE)), [BLOCK]);
    }

    /// Two pages moved one after the other, each with something the other
    /// device had typed on it: each is measured against what its own move saw.
    #[test]
    fn text_on_two_moved_pages_goes_by_the_move_of_each_7901() {
        for (first, second) in [(PAGE, NEW), (NEW, PAGE)] {
            let (mut a, mut b) = two_devices();
            a.doc(HOME)
                .apply_create_block_at(NEW, "page", "Page", None, 1)
                .unwrap();
            b.sync(&a);
            b.move_the_page(first, HOME, WORK, 5);
            type_more(a.doc(HOME), second, " two");
            b.sync(&a);
            b.move_the_page(second, HOME, WORK, 6);
            type_more(b.doc(WORK), second, " his");
            type_more(a.doc(HOME), first, " mine");
            type_more(a.doc(HOME), second, " three");

            let (mut one_a, mut one_b) = (a.join(), b.join());
            for _ in 0..2 {
                pull_and_tell(&mut one_a, &one_b);
                pull_and_tell(&mut one_b, &one_a);
            }
            for one in [&one_a, &one_b] {
                assert_eq!(text(one, first), Some("Page mine".into()));
                assert_eq!(text(one, second), Some("Page two his three".into()));
            }
        }
    }

    fn type_more(doc: &mut LoroEngine, id: &str, more: &str) {
        let whole = text(doc, id).unwrap() + more;
        doc.apply_edit_via_diff_splice(id, &whole).unwrap();
    }

    #[test]
    fn what_was_written_in_the_space_left_does_not_come_back_7901() {
        let (mut a, _) = two_devices();
        for n in 0..50 {
            let value = format!("old {n}");
            a.doc(HOME)
                .apply_set_property(BLOCK, "stage", Some(&value))
                .unwrap();
        }
        a.move_page(HOME, WORK, 1);
        a.doc(WORK)
            .apply_set_property(BLOCK, "stage", Some("new"))
            .unwrap();
        let one = a.join();
        assert_eq!(a.differences(&one), Vec::<String>::new());
        assert_eq!(prop(&one, BLOCK, "stage").as_deref(), Some("new"));
        // Back again: the block's first maps are under the same name.
        a.move_page(WORK, HOME, 2);
        let one = a.join();
        assert_eq!(a.differences(&one), Vec::<String>::new());
        assert_eq!(prop(&one, BLOCK, "stage").as_deref(), Some("new"));
    }

    /// Two devices moved the page and had not met when they converted: the
    /// later move wins on both, and there is one page.
    #[test]
    fn of_two_moves_before_the_conversion_the_later_wins_7901() {
        const CLUB: &str = "01HZ0000000000000000000S03";
        for (at_a, at_b) in [(5, 9), (9, 5)] {
            let (mut a, mut b) = two_devices();
            for device in [&mut a, &mut b] {
                device.docs.push((CLUB, Old::empty(&device.name)));
            }
            a.move_page(HOME, WORK, at_a);
            b.move_page(HOME, CLUB, at_b);
            let (mut one_a, mut one_b) = (a.join(), b.join());
            meet(&mut one_a, &mut one_b);
            let winner = if at_a > at_b { WORK } else { CLUB };
            for one in [&mut one_a, &mut one_b] {
                one.finish_join().unwrap();
                for id in [PAGE, BLOCK] {
                    let node = one.node_for(id).unwrap();
                    assert_eq!(filed::converted_from(node.peer), Some(space_tag(winner)));
                    assert_eq!(one.space_of(id).as_deref(), Some(winner));
                }
                assert_eq!(one.count_alive_blocks().unwrap(), 2, "one page, one block");
                assert_eq!(one.read_parent(BLOCK).unwrap().as_deref(), Some(PAGE));
            }
        }
    }

    /// One device sleeps through the update. What it had moved or deleted for
    /// good before then, and what the other wrote there since, meet weeks
    /// later: nothing the other wrote is lost.
    #[test]
    fn what_was_written_since_the_conversion_outlives_an_older_removal_7901() {
        type Removal = fn(&mut Old);
        let moved: Removal = |old| old.move_page(HOME, WORK, 5);
        let purged: Removal = |old| {
            let home = old.doc(HOME);
            home.apply_delete_block(PAGE, "7").unwrap();
            remove_as_format_10_did(home, PAGE);
        };
        for (what, remove) in [("moved", moved), ("deleted for good", purged)] {
            for writer_first in [true, false] {
                let (a, mut b) = two_devices();
                let mut one_a = a.join();
                remove(&mut b);
                one_a
                    .apply_edit_via_diff_splice(BLOCK, "text, and more")
                    .unwrap();
                one_a
                    .apply_create_block_at(NEW, "content", "new", Some(BLOCK), 0)
                    .unwrap();
                let mut one_b = b.join();
                if what == "moved" {
                    one_b.apply_edit_via_diff_splice(BLOCK, "Our text").unwrap();
                }
                if writer_first {
                    pull(&mut one_b, &one_a);
                    pull(&mut one_a, &one_b);
                } else {
                    pull(&mut one_a, &one_b);
                    pull(&mut one_b, &one_a);
                }
                pull(&mut one_a, &one_b);
                pull(&mut one_b, &one_a);

                for one in [&one_a, &one_b] {
                    let shown = |id| text(one, id);
                    let both = if what == "moved" {
                        "Our text, and more"
                    } else {
                        "text, and more"
                    };
                    assert_eq!(shown(BLOCK).as_deref(), Some(both), "{what}");
                    assert_eq!(shown(NEW).as_deref(), Some("new"), "{what}");
                    assert_eq!(one.read_parent(NEW).unwrap().as_deref(), Some(BLOCK));
                    let trash = one.deleted_at_ms(NEW).unwrap().is_some();
                    assert_eq!(trash, what != "moved", "{what}");
                    let space = if trash { HOME } else { WORK };
                    assert_eq!(one.space_of(NEW).as_deref(), Some(space), "{what}");
                }
            }
        }
    }

    /// Each thing a device can write on such a page counts as a write on it, and
    /// is there afterwards: on the page itself, and on a block below it, written
    /// before the conversion or since.
    #[test]
    fn each_kind_of_write_outlives_an_older_removal_7901() {
        type Write = fn(&mut LoroEngine, &str);
        let writes: [(&str, Write); 8] = [
            ("text", |one, id| {
                one.apply_edit_via_diff_splice(id, "changed").unwrap();
            }),
            ("tag", |one, id| one.apply_add_tag(id, "TAG").unwrap()),
            ("property", |one, id| {
                one.apply_set_property(id, "stage", Some("9")).unwrap();
            }),
            ("alias", |one, id| {
                one.apply_add_page_alias(id, "Other").unwrap();
            }),
            ("file", |one, id| {
                let fields = AttachmentFields {
                    filename: "a.png".to_owned(),
                    mime_type: "image/png".to_owned(),
                    fs_path: "a.png".to_owned(),
                    size_bytes: 1,
                    created_at: 1,
                    content_hash: None,
                };
                one.apply_add_attachment(id, "FILE", &fields).unwrap();
            }),
            ("no tag", |one, id| one.apply_remove_tag(id, "OLD").unwrap()),
            ("no property", |one, id| {
                one.apply_set_property(id, "stage", None).unwrap();
            }),
            ("name of a file", |one, id| {
                one.apply_rename_attachment(id, "OLD", "new.png").unwrap();
            }),
        ];
        let holds = |one: &LoroEngine, id: &str| {
            (
                text(one, id),
                one.read_tags(id).unwrap(),
                prop(one, id, "stage"),
                one.read_page_aliases(id).unwrap().unwrap_or_default(),
                format!("{:?}", one.read_attachments(id).unwrap()),
            )
        };
        let cases = [true, false].map(|moved| [true, false].map(|first| (moved, first)));
        for (moved, written_first) in cases.into_iter().flatten() {
            for id in [PAGE, BLOCK] {
                for (what, write) in writes {
                    let (mut a, mut b) = two_devices();
                    a.doc(HOME).apply_add_tag(id, "OLD").unwrap();
                    let fields = AttachmentFields {
                        filename: "old.png".to_owned(),
                        mime_type: "image/png".to_owned(),
                        fs_path: "old.png".to_owned(),
                        size_bytes: 1,
                        created_at: 1,
                        content_hash: None,
                    };
                    let doc = a.doc(HOME);
                    doc.apply_add_attachment(id, "OLD", &fields).unwrap();
                    b.sync(&a);
                    if written_first {
                        write(a.doc(HOME), id);
                    }
                    let mut one_a = a.join();
                    if moved {
                        b.move_page(HOME, WORK, 5);
                    } else {
                        b.doc(HOME).apply_delete_block(PAGE, "7").unwrap();
                        remove_as_format_10_did(b.doc(HOME), PAGE);
                    }
                    if !written_first {
                        write(&mut one_a, id);
                    }
                    let wrote = holds(&one_a, id);
                    let mut one_b = b.join();
                    for _ in 0..2 {
                        pull(&mut one_b, &one_a);
                        pull(&mut one_a, &one_b);
                    }
                    for one in [&one_a, &one_b] {
                        let case = format!("{what} on {id}, {moved} {written_first}");
                        // Taking a tag off is no reason to keep a page.
                        if !moved && what == "no tag" {
                            assert!(one.read_block(id).unwrap().is_none(), "{case}");
                            continue;
                        }
                        assert_eq!(holds(one, id), wrote, "{case}");
                        assert_eq!(one.deleted_at_ms(id).unwrap().is_none(), moved, "{case}");
                    }
                }
            }
        }
    }

    /// Two devices typed on one block of a page that a third moved before the
    /// conversion, one of them without the other's words.
    #[test]
    fn what_two_devices_typed_on_a_moved_page_is_all_there_7901() {
        for typed_first in [true, false] {
            let (a, mut b) = two_devices();
            let mut c = Old::new("dev-c");
            c.sync(&a);
            b.move_page(HOME, WORK, 5);
            let (mut one_a, mut one_b, mut one_c) = (a.join(), b.join(), c.join());
            one_a.apply_edit_via_diff_splice(BLOCK, "text A").unwrap();
            if typed_first {
                one_c.apply_set_property(PAGE, "stage", Some("1")).unwrap();
            }
            one_c.apply_edit_via_diff_splice(BLOCK, "text C").unwrap();
            for _ in 0..2 {
                pull(&mut one_a, &one_b);
                pull(&mut one_c, &one_b);
                pull(&mut one_b, &one_a);
                pull(&mut one_b, &one_c);
            }
            pull(&mut one_a, &one_b);
            for one in [&one_a, &one_b, &one_c] {
                let whole = text(one, BLOCK).unwrap();
                assert!(whole.contains('A') && whole.contains('C'), "{whole}");
                assert_eq!(whole.matches("text").count(), 1, "{whole}");
            }
        }
    }

    /// C had what A typed on the old copy, and typed on. Whichever of the two
    /// meets the move first, the words are on the page once.
    #[test]
    fn text_that_another_device_typed_on_is_on_a_moved_page_once_7901() {
        for first in [0, 1] {
            let (a, mut b) = two_devices();
            let mut c = Old::new("dev-c");
            c.sync(&a);
            b.move_page(HOME, WORK, 5);
            let (mut one_a, one_b, mut one_c) = (a.join(), b.join(), c.join());
            one_a
                .apply_edit_via_diff_splice(BLOCK, "text and more")
                .unwrap();
            pull(&mut one_c, &one_a);
            one_c
                .apply_edit_via_diff_splice(BLOCK, "text and more, and yet more")
                .unwrap();
            let mut ones = [one_a, one_c, one_b];
            let update = ones[2].export_update_since(&ones[first].version_vector());
            ones[first]
                .import_with_changed_purged_tagscope(&update.unwrap())
                .unwrap();
            all_meet(&mut ones);
            let whole = text(&ones[0], BLOCK);
            assert_eq!(
                whole.as_deref(),
                Some("text and more, and yet more"),
                "{first}"
            );
        }
    }

    /// B holds both copies of the page and merges them, with what C wrote on
    /// the one that goes. The merge leaves that there, and C brings it over.
    #[test]
    fn what_a_merge_of_two_copies_left_behind_is_brought_over_7901() {
        let (mut a, b) = two_devices();
        let mut c = Old::new("dev-c");
        c.sync(&b);
        a.move_page(HOME, WORK, 5);
        let mut moved_alone = Old::new("dev-d");
        moved_alone
            .doc(WORK)
            .import(&a.doc(WORK).export_snapshot().unwrap())
            .unwrap();
        let (one_a, mut one_b, mut one_c) = (moved_alone.join(), b.join(), c.join());
        one_c.apply_add_tag(BLOCK, "LATER").unwrap();
        one_c.apply_edit_via_diff_splice(BLOCK, "text C").unwrap();
        pull(&mut one_b, &one_c);
        pull(&mut one_b, &one_a);

        let mut ones = [one_b, one_c, one_a];
        all_meet(&mut ones);
        assert_eq!(text(&ones[0], BLOCK).as_deref(), Some("text C"));
        assert!(
            ones[0]
                .read_tags(BLOCK)
                .unwrap()
                .contains(&"LATER".to_owned())
        );
    }

    /// The nodes go before this device hears of the purge, which had seen what
    /// it typed.
    #[test]
    fn a_page_another_device_has_settled_is_gone_7901() {
        let (a, b) = two_devices();
        let (mut one_a, mut one_b) = (a.join(), b.join());
        one_a.apply_edit_via_diff_splice(BLOCK, "text A").unwrap();
        pull(&mut one_b, &one_a);
        one_b.apply_delete_block(PAGE, "7").unwrap();
        one_b.apply_purge_block(PAGE).unwrap();
        assert!(one_b.settle_purges(&[]).unwrap());
        pull(&mut one_a, &one_b);
        assert!(one_a.live_blocks_preorder().is_empty());
    }

    /// What an old document held for a block goes with it.
    #[test]
    fn a_settled_purge_leaves_nothing_filed_for_the_page_7901() {
        let mut one = two_devices().0.join();
        let tag = Some(crate::loro::engine::filed::space_tag(HOME));
        let root = one.doc.get_map(filed_root(BLOCK_PROPERTIES_ROOT, tag));
        assert!(root.get(BLOCK).is_some());
        one.apply_delete_block(PAGE, "7").unwrap();
        one.apply_purge_block(PAGE).unwrap();
        assert!(one.settle_purges(&[]).unwrap());
        assert!(root.get(BLOCK).is_none());
    }

    /// B had the tag C put on the page, A had not. C hears of B's purge and of
    /// the page that A took out of it at once.
    #[test]
    fn a_tag_the_first_to_take_a_page_back_never_had_is_there_7901() {
        let (a, mut b) = two_devices();
        let mut c = Old::new("dev-c");
        c.sync(&a);
        c.doc(HOME).apply_add_tag(PAGE, "TAG").unwrap();
        b.sync(&c);
        b.doc(HOME).apply_delete_block(PAGE, "7").unwrap();
        remove_as_format_10_did(b.doc(HOME), PAGE);
        let (mut one_a, one_b, mut one_c) = (a.join(), b.join(), c.join());
        one_a.apply_edit_via_diff_splice(BLOCK, "text A").unwrap();
        pull(&mut one_a, &one_b);
        assert!(one_a.read_tags(PAGE).unwrap().is_empty());

        let news = pull(&mut one_c, &one_a);
        assert!(news.changed.iter().any(|id| id.as_str() == PAGE));
        let mut ones = [one_c, one_a, one_b];
        all_meet(&mut ones);
        for one in &ones {
            assert_eq!(one.read_tags(PAGE).unwrap(), ["TAG"]);
        }
    }

    /// What this device brings over to the other copy is news to its rows.
    #[test]
    fn text_brought_over_to_a_moved_page_is_reported_7901() {
        let (a, mut b) = two_devices();
        b.move_page(HOME, WORK, 5);
        let mut one_a = a.join();
        one_a.apply_edit_via_diff_splice(BLOCK, "text A").unwrap();
        let news = pull(&mut one_a, &b.join());
        assert_eq!(text(&one_a, BLOCK).as_deref(), Some("text A"));
        assert!(news.changed.iter().any(|id| id.as_str() == BLOCK));
        assert_eq!(news.changed.len(), one_a.live_blocks_preorder().len());
    }

    /// Loro puts an operation in order by its time, which has to be later than
    /// that of all it follows.
    #[test]
    fn a_page_taken_back_is_later_than_what_was_there_7901() {
        let (a, mut b) = two_devices();
        b.doc(HOME).apply_delete_block(PAGE, "7").unwrap();
        remove_as_format_10_did(b.doc(HOME), PAGE);
        let mut one_a = a.join();
        one_a
            .apply_edit_via_diff_splice(BLOCK, "a long text of A")
            .unwrap();
        let one_b = b.join();
        let end = |doc: &LoroDoc| {
            let changes = doc
                .export_json_updates(&VersionVector::default(), &doc.oplog_vv())
                .unwrap();
            let ends = changes.changes.iter().map(|change| {
                change.lamport
                    + change
                        .ops
                        .iter()
                        .map(|op| u32::try_from(op.content.op_len()).unwrap())
                        .sum::<u32>()
            });
            ends.max().unwrap()
        };
        let before = end(&one_a.doc).max(end(&one_b.doc));
        let had = one_a.doc.oplog_vv();
        pull(&mut one_a, &one_b);
        let peer = one_a.doc.peer_id();
        let first = loro::ID::new(peer, had.get(&peer).copied().unwrap());
        let change = one_a.doc.get_change(first).unwrap();
        let since = u32::try_from(first.counter - change.id.counter).unwrap();
        assert_eq!(change.lamport + since, before);
    }

    /// A page inside a page: both deleted for good before the update, the
    /// inner one first, or the inner one alone.
    #[test]
    fn a_page_in_a_page_is_back_in_its_place_7901() {
        const INNER: &str = "01HZ0000000000000000000P02";
        for both in [true, false] {
            let (mut a, mut b) = two_devices();
            for (id, kind, parent, at) in [
                ("NEXT", "content", PAGE, 1),
                (INNER, "page", PAGE, 2),
                ("LAST", "content", PAGE, 3),
                (NEW, "content", INNER, 0),
            ] {
                let doc = a.doc(HOME);
                doc.apply_create_block_at(id, kind, id, Some(parent), at)
                    .unwrap();
            }
            b.sync(&a);
            let home = b.doc(HOME);
            home.apply_delete_block(PAGE, "7").unwrap();
            remove_as_format_10_did(home, INNER);
            if both {
                remove_as_format_10_did(home, PAGE);
            }
            let (mut one_a, one_b) = (a.join(), b.join());
            for id in [BLOCK, NEW] {
                one_a.apply_edit_via_diff_splice(id, "typed").unwrap();
            }
            let mut ones = [one_a, one_b];
            all_meet(&mut ones);
            for one in &ones {
                let lines = one.children_ordered_block_ids(Some(PAGE)).unwrap();
                assert_eq!(lines, [BLOCK, "NEXT", INNER, "LAST"], "{both}");
                assert_eq!(text(one, NEW).as_deref(), Some("typed"));
            }
        }
    }

    /// What was on the page as it moved is not part of what the other device
    /// typed, and is no less there for that.
    #[test]
    fn text_from_before_a_move_stays_when_other_text_comes_to_it_7901() {
        let (a, mut b) = two_devices();
        b.doc(HOME)
            .apply_edit_via_diff_splice(BLOCK, "milk, text")
            .unwrap();
        b.move_page(HOME, WORK, 5);
        let mut one_a = a.join();
        one_a
            .apply_edit_via_diff_splice(BLOCK, "text, eggs")
            .unwrap();
        let mut ones = [one_a, b.join()];
        all_meet(&mut ones);
        assert_eq!(text(&ones[0], BLOCK).as_deref(), Some("milk, text, eggs"));
    }

    /// B moved the page before the update and deletes it, or its block, for
    /// good after it, without what A wrote on the node it had moved away from.
    #[test]
    fn a_purge_of_a_moved_page_takes_nothing_it_had_not_seen_7901() {
        type Write = fn(&mut LoroEngine);
        let writes: [(&str, Write); 3] = [
            (PAGE, |a| {
                a.apply_edit_via_diff_splice(PAGE, "Page A").unwrap();
            }),
            (BLOCK, |a| {
                a.apply_edit_via_diff_splice(BLOCK, "text A").unwrap();
            }),
            (NEW, |a| {
                a.apply_create_block_at(NEW, "content", "A", Some(BLOCK), 0)
                    .unwrap();
            }),
        ];
        for (id, write) in writes {
            for purged in [PAGE, BLOCK] {
                let mut old = [Old::new("dev-a"), Old::new("dev-b")];
                for (id, kind, parent) in [(PAGE, "page", None), (BLOCK, "content", Some(PAGE))] {
                    let made = old[0]
                        .doc(HOME)
                        .apply_create_block_at(id, kind, "text", parent, 0);
                    made.unwrap();
                }
                let [a, b] = &mut old;
                b.sync(a);
                b.move_page(HOME, WORK, 5);
                let mut ones = [a.join(), b.join()];
                write(&mut ones[0]);
                ones[1].apply_delete_block(purged, "7").unwrap();
                ones[1].apply_purge_block(purged).unwrap();
                all_meet(&mut ones);
                for one in &ones {
                    let whole = text(one, id).unwrap_or_default();
                    assert!(whole.contains('A'), "{id} of purged {purged}: {whole:?}");
                    let trash = one.deleted_at_ms(id).unwrap().is_some();
                    assert_eq!(trash, purged == PAGE || id != PAGE, "{id} of {purged}");
                    assert_eq!(
                        one.subtree(one.node_for(PAGE).unwrap()).len(),
                        if id == NEW { 3 } else { 2 }
                    );
                }
            }
        }
    }

    /// Everything between them, until nothing is news.
    fn all_meet(ones: &mut [LoroEngine]) {
        let count = ones.len();
        for _ in 0..3 {
            for (to, from) in (0..count).flat_map(|to| (0..count).map(move |from| (to, from))) {
                if to != from {
                    let since = ones[to].version_vector();
                    let update = ones[from].export_update_since(&since).unwrap();
                    ones[to]
                        .import_with_changed_purged_tagscope(&update)
                        .unwrap();
                }
            }
        }
        for one in ones.iter() {
            assert_eq!(one.doc.get_deep_value(), ones[0].doc.get_deep_value());
        }
    }

    fn purge_as_format_10_did(old: &mut Old) {
        let home = old.doc(HOME);
        home.apply_delete_block(PAGE, "7").unwrap();
        remove_as_format_10_did(home, PAGE);
    }

    /// Two devices take the page out of the same removal before they meet.
    #[test]
    fn what_two_devices_typed_on_a_purged_page_is_there_once_7901() {
        let (a, mut b) = two_devices();
        let mut c = Old::new("dev-c");
        c.sync(&a);
        purge_as_format_10_did(&mut b);
        let (mut one_a, one_b, mut one_c) = (a.join(), b.join(), c.join());
        for id in [PAGE, BLOCK] {
            let before = text(&one_a, id).unwrap();
            one_a
                .apply_edit_via_diff_splice(id, &format!("{before}, and more"))
                .unwrap();
            one_c
                .apply_edit_via_diff_splice(id, &format!("Our {before}"))
                .unwrap();
        }
        pull(&mut one_a, &one_b);
        pull(&mut one_c, &one_b);
        let mut ones = [one_a, one_b, one_c];
        all_meet(&mut ones);
        assert_eq!(text(&ones[1], BLOCK).as_deref(), Some("Our text, and more"));
        assert_eq!(text(&ones[1], PAGE).as_deref(), Some("Our Page, and more"));
    }

    /// The purge since the conversion saw all there was, the older one did not.
    #[test]
    fn an_older_purge_does_not_undo_a_later_one_7901() {
        for by_c in [true, false] {
            let (a, mut b) = two_devices();
            let mut c = Old::new("dev-c");
            c.sync(&a);
            purge_as_format_10_did(&mut b);
            let (mut one_a, one_b, mut one_c) = (a.join(), b.join(), c.join());
            one_c.apply_edit_via_diff_splice(BLOCK, "typed").unwrap();
            pull(&mut one_a, &one_c);
            one_c.apply_purge_block(PAGE).unwrap();
            pull(&mut one_c, &one_b);
            let from = if by_c { &one_c } else { &one_b };
            pull(&mut one_a, from);
            let mut ones = [one_a, one_b, one_c];
            all_meet(&mut ones);
            for one in &ones {
                // A device that heard of the older one first, and took the page
                // out of it, has written on it: it is in the Trash.
                let in_the_trash = one.deleted_at_ms(PAGE).unwrap().is_some();
                assert_eq!((one.contains_block(PAGE), in_the_trash), (!by_c, !by_c));
            }
        }
    }

    /// Of a page that an older removal took, the lines keep their order, and a
    /// block deleted for good on its own does not come back with it.
    #[test]
    fn a_page_out_of_an_older_removal_is_as_it_was_7901() {
        const LINES: [&str; 3] = ["L1", "L2", "L3"];
        const LATER: [&str; 3] = ["N1", "N2", "N3"];
        for moved in [true, false] {
            let (mut a, mut b) = two_devices();
            for (n, id) in LINES.iter().enumerate() {
                a.doc(HOME)
                    .apply_create_block_at(id, "content", id, Some(PAGE), n + 1)
                    .unwrap();
            }
            b.sync(&a);
            if moved {
                b.move_page(HOME, WORK, 5);
            } else {
                purge_as_format_10_did(&mut b);
            }
            let (mut one_a, one_b) = (a.join(), b.join());
            let before = one_b
                .children_ordered_block_ids(Some(PAGE))
                .unwrap_or_default();
            one_a.apply_edit_via_diff_splice("L2", "changed").unwrap();
            for (n, id) in LATER.iter().enumerate() {
                one_a
                    .apply_create_block_at(id, "content", id, Some(PAGE), n + 4)
                    .unwrap();
            }
            // The block on the moved page is another node, which nobody purged.
            if !moved {
                one_a.apply_purge_block(BLOCK).unwrap();
            }
            let gone = one_a
                .apply_create_block_at("N4", "content", "secret", Some(PAGE), 0)
                .and_then(|()| one_a.apply_purge_block("N4"));
            gone.unwrap();

            let mut ones = [one_a, one_b];
            all_meet(&mut ones);

            for one in &ones {
                let lines = one.children_ordered_block_ids(Some(PAGE)).unwrap();
                let first = if moved {
                    &before[..]
                } else {
                    &LINES.map(String::from)
                };
                assert_eq!(lines, [first, &LATER.map(String::from)].concat());
                assert_eq!(text(one, "L2").as_deref(), Some("changed"));
            }
        }
    }

    /// One device moved the page and put it below another one, which a second
    /// device put below the page.
    #[test]
    fn a_moved_page_above_and_below_another_page_is_there_once_7901() {
        const OTHER: &str = "01HZ0000000000000000000P02";
        let (mut a, mut b) = two_devices();
        a.doc(HOME)
            .apply_create_block_at(OTHER, "page", "Other", None, 1)
            .unwrap();
        b.sync(&a);
        b.move_page(HOME, WORK, 5);
        let (mut one_a, mut one_b) = (a.join(), b.join());
        one_a.apply_edit_via_diff_splice(BLOCK, "typed").unwrap();
        one_a.apply_move_block(OTHER, Some(PAGE), 0).unwrap();
        one_b.apply_move_block(PAGE, Some(OTHER), 0).unwrap();
        let mut ones = [one_a, one_b];
        all_meet(&mut ones);
        for one in &ones {
            assert_eq!(one.count_alive_blocks().unwrap(), 3, "each once");
            assert_eq!(text(one, BLOCK).as_deref(), Some("typed"));
        }
    }

    /// A converted page is where its document was, since the move that brought
    /// it there, until a move after the conversion.
    #[test]
    fn a_page_is_in_the_space_of_its_document_until_it_moves_7901() {
        let (mut a, _) = two_devices();
        let mut one = a.join();
        let placed = |space: &str, at| {
            Some(Placed {
                space: space.to_owned(),
                at,
            })
        };
        assert_eq!(one.placed(BLOCK), placed(HOME, 0));
        one.place_in_space(PAGE, WORK, 7).unwrap();
        assert_eq!(one.placed(BLOCK), placed(WORK, 7));

        a.move_page(HOME, WORK, 5);
        let mut one = a.join();
        assert_eq!(one.placed(BLOCK), placed(WORK, 5));
        one.place_in_space(PAGE, HOME, 6).unwrap();
        assert_eq!(one.placed(BLOCK), placed(HOME, 6));
        let mut again = LoroEngine::with_peer_id("dev-b").unwrap();
        again.import(&one.export_snapshot().unwrap()).unwrap();
        assert_eq!(again.placed(BLOCK), placed(HOME, 6));
    }

    /// A device set up on the new version and one converted from the old meet:
    /// each seeded space is one block.
    #[test]
    fn a_new_vault_and_a_converted_one_share_the_seeded_spaces_7901() {
        let mut old = Old::new("dev-a");
        for genesis in &SEEDED_GENESES {
            // As format 10 imported it.
            let doc = &old.doc(genesis.block_id).doc;
            doc.import(genesis.bytes()).unwrap();
        }
        let mut old = old.reopened();
        old.doc(WORK)
            .apply_edit_via_diff_splice(WORK, "Job")
            .unwrap();
        let mut converted = old.join();
        let mut new = LoroEngine::with_peer_id("dev-b").unwrap();
        for genesis in &SEEDED_GENESES {
            new.import_seeded_genesis(genesis, genesis.name).unwrap();
        }
        new.apply_set_property(WORK, "accent_color", Some("accent-violet"))
            .unwrap();
        meet(&mut converted, &mut new);
        for one in [&converted, &new] {
            assert_eq!(one.live_blocks_preorder().len(), 2, "no second node");
            assert_eq!(text(one, WORK).as_deref(), Some("Job"));
            assert_eq!(
                prop(one, WORK, "accent_color").as_deref(),
                Some("accent-violet")
            );
            for space in [HOME, WORK] {
                assert_eq!(one.space_of(space).as_deref(), Some(space));
                assert_eq!(one.placed(space), None, "nothing places a space");
            }
        }
    }

    /// Half of the writer ids of a vault that was not converted have the bit
    /// that marks a converted one, and its maps are under the plain names.
    #[test]
    fn an_old_document_whose_writer_id_looks_converted_is_read_7901() {
        let mut a = Old::new("dev-a");
        a.doc(HOME).doc.set_peer_id(u64::MAX - 1).unwrap();
        let home = a.doc(HOME);
        home.apply_create_block_at(PAGE, "page", "Page", None, 0)
            .unwrap();
        home.apply_set_property(PAGE, "stage", Some("first"))
            .unwrap();
        let held = home.doc.get_map(BLOCK_PROPERTIES_ROOT);
        assert!(held.get(PAGE).is_some(), "under the plain name");
        let one = a.join();
        assert_eq!(a.differences(&one), Vec::<String>::new());
        assert_eq!(prop(&one, PAGE, "stage").as_deref(), Some("first"));
        assert_eq!(filed::converted_from(one.peer_id()), None);
    }

    /// A vault of the first builds: its history has the blocks of format 1,
    /// written and taken out again, and tags that were a list.
    #[test]
    fn the_history_of_format_1_comes_along_7901() {
        let (mut a, mut b) = (Old::new("dev-a"), Old::new("dev-b"));
        for space in [HOME, WORK] {
            let doc = a.doc(space);
            doc.write_and_leave_format_1();
            let id = format!("{space}1");
            doc.apply_create_block_at(&id, "page", "Page", None, 0)
                .unwrap();
            doc.seed_legacy_tag_list(&id, &[TAG]).unwrap();
        }
        b.sync(&a);
        type_more(b.doc(HOME), &format!("{HOME}1"), ", b");
        type_more(a.doc(WORK), &format!("{WORK}1"), ", a");

        let mut one = once_met(&a, &b);
        let had = one.version_vector();
        one.join_space(HOME, &a.doc(HOME).doc, &VersionVector::default())
            .unwrap();
        assert_eq!(one.version_vector(), had);
        assert_eq!(text(&one, &format!("{HOME}1")), Some("Page, b".into()));
        assert_eq!(text(&one, &format!("{WORK}1")), Some("Page, a".into()));
        assert_eq!(one.read_tags(&format!("{HOME}1")).unwrap(), [TAG]);
        let saved = one.export_snapshot().unwrap();
        LoroEngine::new().import(&saved).unwrap();
    }

    #[test]
    fn an_unknown_root_stops_the_join_7901() {
        let (mut a, _) = two_devices();
        let doc = &a.doc(HOME).doc;
        doc.get_map("future_root").insert("k", 1).unwrap();
        let mut one = LoroEngine::new();
        let e = one
            .join_space(HOME, doc, &VersionVector::default())
            .unwrap_err();
        assert!(e.to_string().contains("future_root"), "{e}");
    }

    impl Old {
        /// The text of `id` in the document of `space`, and its tags.
        fn words(&mut self, space: &str, id: &str) -> String {
            let doc = self.doc(space);
            let tags = doc.read_tags(id).unwrap();
            text(doc, id).unwrap_or_default() + &tags.concat()
        }

        /// The rows of all blocks, a parent before its children.
        fn rows(&self) -> Vec<BlockRow> {
            let mut rows = Vec::new();
            for (_, doc) in &self.docs {
                for id in doc.live_blocks_preorder() {
                    let block = doc.read_block(id.as_str()).unwrap().unwrap();
                    let node = doc.node_for(id.as_str()).unwrap();
                    rows.push(BlockRow {
                        properties: doc.read_all_properties_typed(id.as_str()).unwrap(),
                        tags: doc.read_tags(id.as_str()).unwrap(),
                        aliases: Vec::new(),
                        attachments: Vec::new(),
                        tombstone: doc.delete_mark(node).unwrap().map(|_| 7),
                        id: block.block_id,
                        block_type: block.block_type,
                        content: block.content,
                        parent_id: block.parent_id,
                        position: block.position,
                    });
                }
            }
            rows
        }

        /// Take the first `count` documents of a sync. Returns the blocks one
        /// of them lost, by whether this device had written on them.
        /// Their rows stay.
        fn take(&mut self, from: &Self, count: usize) -> (HashMap<String, bool>, Vec<BlockRow>) {
            let mut rows = self.rows();
            let mut waiting = HashMap::new();
            for (space, theirs) in &from.docs[..count] {
                let doc = self.doc(space);
                let tree = doc.tree();
                let on = |doc: &LoroEngine, id: &str| {
                    let text = text(doc, id);
                    let tags = doc.read_tags(id).ok();
                    (text, tags, prop(doc, id, "stage"))
                };
                let live = |node: &TreeID| tree.is_node_deleted(node) == Ok(false);
                let before: Vec<_> = tree
                    .nodes()
                    .into_iter()
                    .filter(live)
                    .filter_map(|node| {
                        let id = removals::id_of(&tree, node)?;
                        let had = on(doc, &id);
                        Some((node, id, had))
                    })
                    .collect();
                doc.import(&theirs.export_snapshot().unwrap()).unwrap();
                doc.rebuild_index();
                for (node, id, had) in before {
                    if doc.node_in_tree(&id) == Some(node) {
                        continue;
                    }
                    let top = removals::above(&tree, node).last().unwrap_or(node);
                    let by = tree.get_last_move_id(&top).unwrap();
                    let seen = doc
                        .doc
                        .frontiers_to_vv(&loro::Frontiers::from_id(by))
                        .unwrap();
                    let seen = on(&doc.as_of(&seen).unwrap(), &id);
                    waiting.insert(id, seen != had);
                }
            }
            rows.retain(|row| waiting.contains_key(&row.id));
            (waiting, rows)
        }

        /// What the next start makes of a sync that took the blocks of `waiting`
        /// and came to no end.
        fn join_after(&self, waiting: &HashMap<String, bool>, rows: &[BlockRow]) -> LoroEngine {
            let mut one = self.join();
            let edited = waiting.iter().filter(|(_, wrote)| **wrote);
            let edited = edited.map(|(id, _)| id.as_str()).collect();
            let all = waiting.keys().map(String::as_str).collect();
            one.carry_from_waiting(&all).unwrap();
            let ranks = rows.iter().map(|r| (r.id.clone(), r.position)).collect();
            one.put_back(rows, &edited, &edited, &ranks).unwrap();
            one
        }

        /// Of the copies of a block in two documents 1.1.0 keeps the one moved
        /// last, with what is on the other and below it.
        fn keep_the_latest_copies(&mut self) {
            let ids = self.docs[0].1.live_blocks_preorder();
            for id in ids.iter().map(agaric_core::ulid::BlockId::as_str) {
                let moved = [0, 1].map(|at| {
                    let doc = &self.docs[at].1;
                    doc.node_for(id).map(|node| doc.moved_at(node))
                });
                let [Some(one), Some(other)] = moved else {
                    continue;
                };
                let (stale, kept, at) = if one > other {
                    (1, 0, one)
                } else {
                    (0, 1, other)
                };
                let [stale, kept] = self.docs.get_disjoint_mut([stale, kept]).unwrap();
                let (stale, kept) = (&mut stale.1, &mut kept.1);
                for (_, below) in stale.subtree(stale.node_for(id).unwrap()) {
                    let parent = stale.read_parent(&below).unwrap();
                    if !kept.contains_block(&below) {
                        let kind = stale.read_block(&below).unwrap().unwrap().block_type;
                        kept.apply_create_block_at(&below, &kind, "", parent.as_deref(), 9)
                            .unwrap();
                        if let Some(at) = at {
                            let meta = kept.get_block_map(&below, "stamp").unwrap();
                            meta.insert(FIELD_MOVED_AT, at).unwrap();
                        }
                    }
                    let mut whole = text(kept, &below).unwrap();
                    for word in text(stale, &below).unwrap().chars() {
                        if !whole.contains(word) {
                            whole.push(word);
                        }
                    }
                    kept.apply_edit_via_diff_splice(&below, &whole).unwrap();
                    for tag in stale.read_tags(&below).unwrap() {
                        kept.apply_add_tag(&below, &tag).unwrap();
                    }
                }
                let left = stale.get_block_map(id, "left").unwrap();
                left.insert(FIELD_LEFT_AT, at.unwrap_or(0)).unwrap();
                remove_as_format_10_did(stale, id);
            }
        }

        /// What format 10 does at the end of a sync: what this device wrote on
        /// a page that left a document is written on the one it went to, and a
        /// page that is in none is back in the Trash. Returns what it wrote on a
        /// page deleted for good that another device had made: that goes.
        fn sweep(&mut self, waiting: &HashMap<String, bool>, rows: &[BlockRow]) -> Vec<String> {
            let one = self.join_after(waiting, rows);
            for id in one.live_blocks_preorder() {
                let id = id.as_str();
                if !waiting.contains_key(id) {
                    continue;
                }
                let block = one.read_block(id).unwrap().unwrap();
                let parent = block.parent_id.as_deref();
                let holds = |id: &str| self.docs.iter().position(|(_, d)| d.contains_block(id));
                let at = holds(id).or_else(|| holds(parent?));
                let space = one.space_of(id);
                let its = self
                    .docs
                    .iter()
                    .position(|(s, _)| Some(*s) == space.as_deref());
                let at = its
                    .filter(|at| self.docs[*at].1.contains_block(id))
                    .or(at)
                    .or(its);
                let doc = &mut self.docs[at.unwrap()].1;
                if !doc.contains_block(id) {
                    // The device that put it there does that.
                    let own = filed::own_before(one.peer_id(), one.converted_spaces.values());
                    let by = one.node_for(id).unwrap().peer;
                    if !own.contains(&by) && by != one.peer_id() {
                        continue;
                    }
                    let title = if parent.is_none() { "Page" } else { "" };
                    doc.apply_create_block_at(id, &block.block_type, title, parent, 9)
                        .unwrap();
                    if let Some(at) = parent.and_then(|id| doc.moved_at(doc.node_for(id)?)) {
                        let meta = doc.get_block_map(id, "stamp").unwrap();
                        meta.insert(FIELD_MOVED_AT, at).unwrap();
                    }
                    let node = one.node_for(id).unwrap();
                    if let Some(at) = one.delete_mark(node).unwrap() {
                        doc.apply_delete_block(id, &at.to_string()).unwrap();
                    }
                }
                let mut whole = text(doc, id).unwrap();
                for word in block.content.chars() {
                    if !whole.contains(word) {
                        whole.push(word);
                    }
                }
                doc.apply_edit_via_diff_splice(id, &whole).unwrap();
                for (key, value) in one.read_all_properties_typed(id).unwrap() {
                    doc.apply_set_property_typed(id, &key, &value).unwrap();
                }
                for tag in one.read_tags(id).unwrap() {
                    doc.apply_add_tag(id, &tag).unwrap();
                }
            }
            for (_, doc) in &mut self.docs {
                doc.merge_twins().unwrap();
            }
            if self.leaves_marks {
                self.keep_the_latest_copies();
            }
            let held = |id: &str| self.docs.iter().any(|(_, doc)| doc.contains_block(id));
            let gone = rows.iter().filter(|row| !held(&row.id));
            let words = |row: &BlockRow| {
                let words = row.content.chars().map(String::from);
                words.chain(row.tags.clone()).collect::<Vec<_>>()
            };
            gone.flat_map(words).collect()
        }
    }

    /// One step of a random history. The numbers pick among what is there.
    #[derive(Debug, Clone)]
    enum Step {
        Page(usize),
        Block(usize, usize),
        Text(usize, usize),
        Set(usize, usize),
        Trash(usize, usize),
        Drag(usize, usize, usize),
        /// To the other space.
        Move(usize, usize),
        Purge(usize, usize),
        Sync(usize, usize),
        /// A sync that breaks off after one document, and the new version on
        /// the next start.
        Cut(usize, usize),
        Convert(usize),
    }

    fn step() -> impl proptest::strategy::Strategy<Value = Step> {
        use proptest::prelude::*;
        let n = 0..1000_usize;
        prop_oneof![
            2 => n.clone().prop_map(Step::Page),
            5 => (n.clone(), n.clone()).prop_map(|(d, p)| Step::Block(d, p)),
            6 => (n.clone(), n.clone()).prop_map(|(d, b)| Step::Text(d, b)),
            4 => (n.clone(), n.clone()).prop_map(|(d, b)| Step::Set(d, b)),
            1 => (n.clone(), n.clone()).prop_map(|(d, b)| Step::Trash(d, b)),
            3 => (n.clone(), n.clone(), n.clone()).prop_map(|(d, b, p)| Step::Drag(d, b, p)),
            3 => (n.clone(), n.clone()).prop_map(|(d, p)| Step::Move(d, p)),
            1 => (n.clone(), n.clone()).prop_map(|(d, p)| Step::Purge(d, p)),
            4 => (n.clone(), n.clone()).prop_map(|(a, b)| Step::Sync(a, b)),
            1 => (n.clone(), n.clone()).prop_map(|(a, b)| Step::Cut(a, b)),
            1 => n.prop_map(Step::Convert),
        ]
    }

    /// All that is in `doc`, also on the nodes that are deleted.
    fn all_held(doc: &LoroEngine) -> String {
        let tree = doc.tree();
        let nodes = tree.nodes().into_iter();
        let nodes = nodes.filter_map(|node| Some(tree.get_meta(node).ok()?.get_deep_value()));
        format!(
            "{:?} {:?}",
            doc.doc.get_deep_value(),
            nodes.collect::<Vec<_>>()
        )
    }

    /// A device before or after its conversion.
    enum Device {
        Old(Box<Old>),
        One(Box<LoroEngine>),
    }

    impl Device {
        fn engines(&mut self) -> Vec<(&'static str, &mut LoroEngine)> {
            match self {
                Self::Old(old) => old.docs.iter_mut().map(|(s, e)| (*s, e)).collect(),
                Self::One(one) => vec![(HOME, one)],
            }
        }
        /// The `n`th page or block below one, with its space and parent.
        fn pick(&mut self, n: usize, page: bool) -> Option<(String, String)> {
            let mut found = Vec::new();
            for (space, engine) in self.engines() {
                for id in engine.live_block_ids().unwrap() {
                    let block = engine.read_block(&id).unwrap().unwrap();
                    if (block.block_type == "page") == page {
                        let held = engine.space_of(&id).filter(|s| s == HOME || s == WORK);
                        found.push((id, held.unwrap_or_else(|| space.to_owned())));
                    }
                }
            }
            found.sort();
            (!found.is_empty()).then(|| found.swap_remove(n % found.len()))
        }
        fn at(&mut self, space: &str) -> &mut LoroEngine {
            match self {
                Self::Old(old) => old.doc(space),
                Self::One(one) => one,
            }
        }
        /// What is on its screen, nothing once it converted.
        fn rows(&self) -> Vec<BlockRow> {
            match self {
                Self::Old(old) => old.rows(),
                Self::One(_) => Vec::new(),
            }
        }
        fn convert(&mut self) {
            self.convert_after(&HashMap::new(), &[]);
        }
        fn convert_after(&mut self, waiting: &HashMap<String, bool>, rows: &[BlockRow]) {
            if let Self::Old(old) = self {
                let old = old.reopened();
                assert_eq!(old.differences(&old.joined().0), Vec::<String>::new());
                let one = old.join_after(waiting, rows);
                *self = Self::One(Box::new(one));
            }
        }
        /// What it holds, to send: a writer of its own for what a load writes.
        fn copy(&self) -> Self {
            let of = |engine: &LoroEngine, mut again: LoroEngine| {
                let saved = engine.export_snapshot().unwrap();
                again
                    .doc
                    .set_peer_id(xxhash_rust::xxh3::xxh3_64(&saved))
                    .unwrap();
                again.import(&saved).unwrap();
                again
            };
            match self {
                Self::Old(old) => {
                    let docs = old.docs.iter();
                    let docs = docs.map(|(s, e)| (*s, of(e, Old::empty("copy"))));
                    Self::Old(Box::new(Old {
                        name: "copy".to_owned(),
                        docs: docs.collect(),
                        leaves_marks: true,
                    }))
                }
                Self::One(one) => Self::One(Box::new(of(one, LoroEngine::new()))),
            }
        }
        fn pull(&mut self, from: &mut Self) -> Vec<String> {
            match (self, from) {
                (Self::Old(to), Self::Old(from)) => {
                    let (waiting, rows) = to.take(from, from.docs.len());
                    return to.sweep(&waiting, &rows);
                }
                (Self::One(to), Self::One(from)) => {
                    let bytes = from.export_snapshot().unwrap();
                    to.import_with_changed_blocks(&bytes).unwrap();
                }
                // The handshake turns the old version away.
                _ => {}
            }
            Vec::new()
        }
    }

    /// What [`any_history_across_the_conversion_ends_in_one_vault_7901`] asks
    /// of one history.
    fn ends_in_one_vault(steps: &[Step], names: usize) {
        let count = 2 + names % 2;
        let leaves_marks = names % 5 < 3;
        let mut devices: Vec<Device> = ["a", "b", "c"]
            .map(|name| {
                let mut old = Old::new(&format!("dev-{name}{names}"));
                old.leaves_marks = leaves_marks;
                Device::Old(Box::new(old))
            })
            .into();
        let mut typed = Vec::new();
        let mut tagged = Vec::new();
        // What a device saw of what it deleted for good.
        let mut purged = HashSet::new();
        // Who deleted each page for good, and the blocks one of them had in it.
        let mut purges: HashMap<String, (HashSet<usize>, HashSet<String>)> = HashMap::new();
        // Whether two devices met in format 10 after a move. `sweep` then writes
        // on the copy what both had typed, where 1.1.0 writes its own only.
        let mut met_since = false;
        // What was written in format 10, and what each device showed of it as
        // it converted: the rest was lost before.
        let mut before = HashSet::new();
        let mut showed: Vec<BlockRow> = Vec::new();
        // Who moved each block to another space before they converted.
        let mut moves: HashMap<String, Vec<usize>> = HashMap::new();
        // The page a block that such a move had copied was dragged onto, and
        // those of them whose new page a device then moved, before it
        // converted and without the news of the drag.
        let mut dragged: HashMap<String, String> = HashMap::new();
        let mut apart: HashSet<String> = HashSet::new();
        for (n, step) in steps.iter().enumerate() {
            let at = i64::try_from(n).unwrap() + 1;
            let new_id = format!("01HZ{n:0>22}");
            match *step {
                Step::Page(d) => {
                    let space = [HOME, WORK][d / 3 % 2];
                    let engine = devices[d % count].at(space);
                    engine
                        .apply_create_block_at(&new_id, "page", "Page", None, 9)
                        .unwrap();
                    if matches!(devices[d % count], Device::One(_)) {
                        devices[d % count]
                            .at(space)
                            .place_in_space(&new_id, space, at)
                            .unwrap();
                    }
                }
                Step::Block(d, p) => {
                    if let Some((page, space)) = devices[d % count].pick(p, true) {
                        devices[d % count]
                            .at(&space)
                            .apply_create_block_at(&new_id, "content", "", Some(&page), 9)
                            .unwrap();
                    }
                }
                Step::Text(d, b) => {
                    // One in four is a title.
                    if let Some((id, space)) = devices[d % count].pick(b / 4, b % 4 == 3) {
                        let engine = devices[d % count].at(&space);
                        // One letter, so no two words have a part in common.
                        let word = char::from_u32(0x4E00 + u32::try_from(n).unwrap());
                        let word = String::from(word.unwrap());
                        let whole = text(engine, &id).unwrap() + &word;
                        engine.apply_edit_via_diff_splice(&id, &whole).unwrap();
                        if matches!(devices[d % count], Device::Old(_)) {
                            before.insert(word.clone());
                        }
                        typed.push((id, word));
                    }
                }
                Step::Set(d, b) => {
                    if let Some((id, space)) = devices[d % count].pick(b, false) {
                        devices[d % count]
                            .at(&space)
                            .apply_set_property(&id, "stage", Some(&n.to_string()))
                            .unwrap();
                        let tag = format!("TAG{n}");
                        devices[d % count]
                            .at(&space)
                            .apply_add_tag(&id, &tag)
                            .unwrap();
                        if matches!(devices[d % count], Device::Old(_)) {
                            before.insert(tag.clone());
                        }
                        tagged.push((id, tag));
                    }
                }
                Step::Trash(d, b) => {
                    if let Some((id, space)) = devices[d % count].pick(b, false) {
                        devices[d % count]
                            .at(&space)
                            .apply_delete_block(&id, "2026-01-01T00:00:00Z")
                            .unwrap();
                    }
                }
                Step::Drag(d, b, p) => {
                    let device = &mut devices[d % count];
                    if let (Some((id, space)), Some((page, to))) =
                        (device.pick(b, false), device.pick(p, true))
                        && space == to
                    {
                        device
                            .at(&space)
                            .apply_move_block(&id, Some(&page), 0)
                            .unwrap();
                        dragged.remove(&id);
                        if moves.contains_key(&id) {
                            dragged.insert(id, page);
                        }
                    }
                }
                Step::Move(d, p) => {
                    if let Some((page, space)) = devices[d % count].pick(p, true) {
                        let to = if space == HOME { WORK } else { HOME };
                        match &mut devices[d % count] {
                            Device::Old(old) => {
                                let mut of_page = Vec::new();
                                let doc = old.doc(&space);
                                let held = doc.subtree(doc.node_for(&page).unwrap());
                                let held: HashSet<String> = held.into_iter().map(|b| b.1).collect();
                                let onto = dragged.iter().filter(|(_, onto)| **onto == page);
                                let unheard = onto.filter(|(block, _)| !held.contains(*block));
                                apart.extend(unheard.map(|(block, _)| block.clone()));
                                for (_, id) in doc.subtree(doc.node_for(&page).unwrap()) {
                                    // Format 10 writes it over the one that is there.
                                    let on =
                                        typed.iter().chain(&tagged).filter(|(on, _)| *on == id);
                                    let (from, there) =
                                        (old.words(&space, &id), old.words(to, &id));
                                    let over = on.filter(|(_, what)| {
                                        there.contains(what) && !from.contains(what)
                                    });
                                    purged.extend(over.map(|(_, what)| what.clone()));
                                    // As often as its page, which it may have come to late.
                                    let its = moves.entry(id).or_default();
                                    its.push(d % count);
                                    if of_page.len() > its.len() {
                                        its.clone_from(&of_page);
                                    }
                                    of_page.clone_from(its);
                                }
                                old.move_the_page(&page, &space, to, at);
                            }
                            Device::One(one) => one.place_in_space(&page, to, at).unwrap(),
                        }
                    }
                }
                Step::Purge(d, p) => {
                    if let Some((page, space)) = devices[d % count].pick(p / 4, p % 4 != 3) {
                        let old = matches!(devices[d % count], Device::Old(_));
                        let doc = devices[d % count].at(&space);
                        for (_, id) in doc.subtree(doc.node_for(&page).unwrap()) {
                            let whole = text(doc, &id).unwrap_or_default();
                            let tags = doc.read_tags(&id).unwrap();
                            let on_it = typed.iter().chain(&tagged).filter(|(on, _)| *on == id);
                            // The device that wrote on a copy that is gone
                            // brings it over: until then it is here unseen.
                            let unseen = if old { String::new() } else { all_held(doc) };
                            let held = on_it.filter(|(_, w)| {
                                whole.contains(w) || tags.contains(w) || unseen.contains(w)
                            });
                            purged.extend(held.map(|(_, what)| what.clone()));
                            let (by, blocks) = purges.entry(page.clone()).or_default();
                            by.insert(d % count);
                            blocks.insert(id);
                        }
                        doc.apply_delete_block(&page, "1").unwrap();
                        if old {
                            remove_as_format_10_did(doc, &page);
                        } else {
                            doc.apply_purge_block(&page).unwrap();
                        }
                    }
                }
                Step::Sync(a, b) if a % count != b % count => {
                    let mut from =
                        std::mem::replace(&mut devices[b % count], Device::One(Box::default()));
                    met_since |= !moves.is_empty()
                        && matches!(
                            (&devices[a % count], &from),
                            (Device::Old(_), Device::Old(_))
                        );
                    // Neither sends what it made of what it got.
                    let mut before = devices[a % count].copy();
                    purged.extend(devices[a % count].pull(&mut from.copy()));
                    purged.extend(from.pull(&mut before));
                    devices[b % count] = from;
                }
                Step::Cut(a, b) if a % count != b % count => {
                    let mut to =
                        std::mem::replace(&mut devices[a % count], Device::One(Box::default()));
                    if let (Device::Old(old), Device::Old(from)) = (&mut to, &devices[b % count]) {
                        let (mut waiting, mut rows) = old.take(from, 1);
                        // Two copies in one document it merges as they meet,
                        // which this leaves to the end of a sync.
                        if old
                            .docs
                            .iter_mut()
                            .any(|(_, doc)| !doc.rebuild_index().is_empty())
                        {
                            purged.extend(old.sweep(&waiting, &rows));
                            (waiting, rows) = Default::default();
                        }
                        showed.extend(to.rows());
                        to.convert_after(&waiting, &rows);
                        showed.extend(rows);
                    }
                    devices[a % count] = to;
                }
                Step::Sync(..) | Step::Cut(..) => {}
                Step::Convert(d) => {
                    showed.extend(devices[d % count].rows());
                    devices[d % count].convert();
                }
            }
        }
        let mut ones: Vec<LoroEngine> = devices
            .into_iter()
            .map(|mut device| {
                showed.extend(device.rows());
                device.convert();
                let Device::One(one) = device else {
                    unreachable!()
                };
                *one
            })
            .collect();
        for _ in 0..3 {
            for (a, b) in [(0, 1), (1, 2), (2, 0)] {
                for (to, from) in [(a, b), (b, a)] {
                    let mut to_one = std::mem::take(&mut ones[to]);
                    pull_and_tell(&mut to_one, &ones[from]);
                    ones[to] = to_one;
                }
            }
        }
        for one in &ones {
            let ids = one.live_blocks_preorder();
            assert_eq!(ids.len(), shows(one).len(), "each block once");
        }
        assert_eq!(shows(&ones[0]), shows(&ones[1]));
        assert_eq!(shows(&ones[0]), shows(&ones[2]));
        // Of three moves of a page or more, by more than one device, it is not
        // always found which copy was made of which.
        let mazy = |id: &String| {
            let by = moves.get(id).map_or(&[][..], Vec::as_slice);
            by.len() > 2 && by.iter().any(|device| *device != by[0])
        };
        // A block that one of two who deleted the page had dragged there goes
        // with what the other had typed on it where it was before.
        let shared = |id: &String| {
            let mut pages = purges.values();
            pages.any(|(by, blocks)| by.len() > 1 && blocks.contains(id))
        };
        let stays = |id: &String, what: &String| {
            let mut of = showed.iter().filter(|row| row.id == *id);
            !purged.contains(what)
                && !mazy(id)
                && !shared(id)
                && (!before.contains(what)
                    || of.any(|row| row.content.contains(what) || row.tags.contains(what)))
        };
        // 1.0 leaves nothing that tells what two copies had in common.
        let unknown = |id: &String| {
            let by = moves.get(id).map_or(&[][..], Vec::as_slice);
            !leaves_marks && by.iter().any(|device| *device != by[0])
        };
        for (id, word) in &typed {
            let whole = text(&ones[0], id).unwrap_or_default();
            // Two devices can each bring a word to the copy a third one made.
            assert!(
                count > 2
                    || met_since
                    || mazy(id)
                    || unknown(id)
                    || apart.contains(id)
                    || whole.matches(word).count() < 2,
                "{id} doubled {word}: {whole}"
            );
            if stays(id, word) {
                assert!(whole.contains(word), "{id} lost {word}: {whole}");
            }
        }
        for (id, tag) in &tagged {
            if stays(id, tag) {
                assert!(
                    ones[0].read_tags(id).unwrap().contains(tag),
                    "{id} lost {tag}"
                );
            }
        }
    }

    /// Two devices on 1.0 both moved a page to the same space and B typed on
    /// its title. A's sync with B broke off after the first document, right
    /// before A's update, and A had merged the two copies into its own. B took
    /// that for a delete that had seen what it typed.
    #[test]
    fn what_was_typed_on_a_copy_another_device_merged_on_1_0_is_there_7901() {
        use Step::{Cut, Move, Page, Sync, Text};
        let steps = [
            Page(201),
            Sync(5, 44),
            Move(29, 0),
            Move(716, 0),
            Text(61, 55),
            Cut(468, 649),
        ];
        ends_in_one_vault(&steps, 284);
    }

    /// Three devices, each converted when it is: they end with one and the
    /// same vault, every page is once in it, and no word is lost, unless
    /// it was on a page deleted for good.
    fn any_history_across_the_conversion_ends_in_one_vault_7901(
        part: agaric_store::test_support::Part,
    ) {
        use proptest::test_runner::{Config, RngSeed};
        let drawn = Config::default();
        // The same histories in every run: a pull request is not the place to
        // find a new one that fails. `PROPTEST_RNG_SEED` draws others.
        let seed = match drawn.rng_seed {
            RngSeed::Random => 7901,
            RngSeed::Fixed(given) => given,
        };
        let config = Config {
            rng_seed: RngSeed::Fixed(seed.wrapping_add(u64::from(part.number))),
            cases: part.share(drawn.cases),
            source_file: Some(file!()),
            ..drawn
        };
        proptest::proptest!(config, |(
            steps in proptest::collection::vec(step(), 1..60),
            names in 0..1000_usize,
        )| {
            ends_in_one_vault(&steps, names);
        });
    }
    agaric_store::in_parts! {
        any_history_across_the_conversion_ends_in_one_vault_7901:
            part_0 part_1 part_2 part_3
    }

    /// A known limit. Two devices on 1.1.0, with no sync between. A typed on a
    /// block. B typed on it, moved its page to the other space, dragged the
    /// block onto a page there, updated and typed on. A then moved that page.
    /// The block is back on its first page with all that was typed, and what B
    /// typed is on it twice: `apart` in [`ends_in_one_vault`] is this case.
    #[test]
    fn a_block_dragged_onto_a_page_the_other_device_moved_keeps_every_word_7901() {
        use Step::{Block, Convert, Drag, Move, Page, Sync, Text};
        let steps = [
            Page(249),
            Block(151, 0),
            Page(588),
            Sync(493, 104),
            Text(234, 4),
            Block(92, 0),
            Text(83, 0),
            Move(329, 254),
            Block(302, 0),
            Page(92),
            Drag(553, 0, 355),
            Convert(187),
            Text(13, 0),
            Move(84, 10),
        ];
        ends_in_one_vault(&steps, 50);
    }

    /// Before anyone converted, C typed on its page, A deleted that for good and
    /// B moved it, each without the others' news. C kept its page in the Trash
    /// when it heard of A's delete, on a new node, and what it typed goes from
    /// there onto the page B moved.
    #[test]
    fn a_page_typed_on_deleted_and_moved_at_once_has_the_text_7901() {
        use Step::{Move, Page, Purge, Sync, Text};
        let steps = [
            Page(764),
            Sync(132, 479),
            Sync(77, 601),
            Text(410, 91),
            Purge(63, 4),
            Move(319, 0),
            Sync(569, 3),
        ];
        ends_in_one_vault(&steps, 151);
    }

    /// A typed on a block C had made, and B moved the page before it had heard
    /// of the block. C put it on B's page; A's text goes there.
    #[test]
    fn a_block_the_moving_device_had_not_heard_of_has_the_text_7901() {
        use Step::{Block, Move, Page, Sync, Text};
        let steps = [
            Page(0),
            Sync(420, 40),
            Sync(2, 570),
            Block(248, 0),
            Sync(120, 65),
            Text(189, 140),
            Move(190, 0),
            Sync(281, 664),
        ];
        ends_in_one_vault(&steps, 761);
    }

    /// A converted device dragged a block onto a page and deleted it for good.
    /// Before the news came, another typed on the block and moved the page.
    #[test]
    fn text_on_a_block_dragged_and_deleted_for_good_is_in_the_trash_7901() {
        const OTHER: &str = "01HZ0000000000000000000P02";
        let (mut a, mut b) = two_devices();
        a.doc(HOME)
            .apply_create_block_at(OTHER, "page", "", None, 1)
            .unwrap();
        b.sync(&a);
        let mut one_b = b.join();
        one_b.apply_move_block(BLOCK, Some(OTHER), 0).unwrap();
        one_b.apply_delete_block(BLOCK, "7").unwrap();
        one_b.apply_purge_block(BLOCK).unwrap();
        type_more(a.doc(HOME), BLOCK, " mine");
        a.move_the_page(OTHER, HOME, WORK, 5);

        let mut one_a = a.join();
        for _ in 0..2 {
            pull_and_tell(&mut one_a, &one_b);
            pull_and_tell(&mut one_b, &one_a);
        }
        assert_eq!(shows(&one_a), shows(&one_b));
        assert_eq!(text(&one_a, BLOCK), Some("text mine".into()));
        assert!(one_a.read_deleted_at(BLOCK).unwrap().is_some());
    }

    /// A typed on a block and dragged it to another page, then moved the first
    /// page. B had dragged it back, C deleted that page for good and B kept it,
    /// with a copy of the block that no move made. A's text goes there.
    #[test]
    fn text_on_a_block_that_came_without_its_page_is_there_7901() {
        use Step::{Block, Drag, Move, Page, Purge, Sync, Text};
        let steps = [
            Page(262),
            Block(628, 0),
            Page(384),
            Sync(16, 209),
            Block(328, 0),
            Purge(20, 152),
            Move(444, 0),
            Sync(31, 87),
            Text(444, 340),
            Drag(108, 103, 71),
            Move(574, 1),
            Drag(682, 61, 338),
            Move(21, 500),
            Sync(145, 47),
        ];
        for names in [1, 153] {
            ends_in_one_vault(&steps, names);
        }
    }
}
