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
    /// the same. Returns whether there were any.
    pub fn merge_twins(&mut self) -> Result<bool, AppError> {
        let twins = self.rebuild_index();
        if twins.is_empty() {
            return Ok(false);
        }
        let tree = self.tree();
        let failed = |e| AppError::validation(format!("loro: merge a page's copies: {e}"));
        for (twin, block_id) in twins {
            let Some(kept) = self.node_in_tree(&block_id) else {
                continue;
            };
            // One device has put a page below the copy that goes, another the
            // copy that stays below that page.
            if removals::above(&tree, kept).any(|node| node == twin) {
                let place = tree.parent(twin).unwrap_or(TreeParentId::Root);
                tree.mov(kept, place).map_err(failed)?;
            }
            for child in tree.children(TreeParentId::Node(twin)).unwrap_or_default() {
                tree.mov(child, kept).map_err(failed)?;
            }
            tree.delete(twin).map_err(failed)?;
        }
        self.doc.commit();
        self.rebuild_index();
        Ok(true)
    }

    /// Index the joined document.
    pub fn finish_join(&mut self) -> Result<(), AppError> {
        self.merge_twins()?;
        // Each document had its siblings in the tree's own order already.
        self.mark_sibling_order_current();
        self.stamp_format_version();
        self.doc.commit();
        Ok(())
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
                    engine.read_deleted_at(id)?,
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

    const PAGE: &str = "01HZ0000000000000000000P01";
    const BLOCK: &str = "01HZ0000000000000000000B01";
    const NEW: &str = "01HZ0000000000000000000B02";
    const TAG: &str = "01HZ0000000000000000000T01";
    const FILE: &str = "01HZ0000000000000000000F01";

    /// A device of the old format: a document per space.
    struct Old {
        name: String,
        docs: Vec<(&'static str, LoroEngine)>,
    }

    impl Old {
        fn new(name: &str) -> Self {
            Self {
                name: name.to_owned(),
                docs: [HOME, WORK].map(|space| (space, Self::empty(name))).into(),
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
                    (source.read_block(id).unwrap().unwrap(), props, tags, files)
                })
                .filter(|(b, ..)| b.block_id == page || b.parent_id.as_deref() == Some(page))
                .collect();
            remove_as_format_10_did(source, page);
            // A copy the version had not merged shows from here on.
            source.rebuild_index();
            let target = self.doc(to);
            for (b, props, tags, files) in blocks {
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
            }
            for (_, id) in target.subtree(target.node_for(page).unwrap()) {
                let meta = target.get_block_map(&id, "stamp").unwrap();
                meta.insert(FIELD_MOVED_AT, at).unwrap();
            }
        }
        fn join(&self) -> LoroEngine {
            let mut one = LoroEngine::with_peer_id(&self.name).unwrap();
            for (space, doc) in &self.docs {
                one.join_space(space, &doc.doc, &VersionVector::default())
                    .unwrap();
            }
            one.finish_join().unwrap();
            one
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

    /// The reason for the names per space. The write in the old space is later
    /// by Loro's clock than all of the new one's.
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
            1 => n.prop_map(Step::Convert),
        ]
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
        fn convert(&mut self) {
            if let Self::Old(old) = self {
                let mut old = old.reopened();
                for (_, doc) in &mut old.docs {
                    doc.merge_twins().unwrap();
                }
                let one = old.join();
                assert_eq!(old.differences(&one), Vec::<String>::new());
                *self = Self::One(Box::new(one));
            }
        }
        fn pull(&mut self, from: &mut Self) {
            match (self, from) {
                (Self::Old(to), Self::Old(from)) => {
                    for (space, doc) in &from.docs {
                        // A sync of format 11 keeps more of a purge than one of 10.
                        let to = to.doc(space);
                        to.import(&doc.export_snapshot().unwrap()).unwrap();
                        to.rebuild_index();
                    }
                }
                (Self::One(to), Self::One(from)) => {
                    let bytes = from.export_snapshot().unwrap();
                    to.import_with_changed_blocks(&bytes).unwrap();
                }
                // The handshake turns the old version away.
                _ => {}
            }
        }
    }

    /// What [`any_history_across_the_conversion_ends_in_one_vault_7901`] asks
    /// of one history.
    fn ends_in_one_vault(steps: &[Step], names: usize) {
        let mut devices: Vec<Device> = ["a", "b", "c"]
            .map(|name| Device::Old(Box::new(Old::new(&format!("dev-{name}{names}")))))
            .into();
        let mut typed = Vec::new();
        let mut tagged = Vec::new();
        // What a device saw of what it deleted for good.
        let mut purged = std::collections::HashSet::new();
        let (mut moved_before, mut purged_before) = (false, false);
        for (n, step) in steps.iter().enumerate() {
            let at = i64::try_from(n).unwrap() + 1;
            let new_id = format!("01HZ{n:0>22}");
            match *step {
                Step::Page(d) => {
                    let space = [HOME, WORK][d / 3 % 2];
                    let engine = devices[d % 3].at(space);
                    engine
                        .apply_create_block_at(&new_id, "page", "Page", None, 9)
                        .unwrap();
                    if matches!(devices[d % 3], Device::One(_)) {
                        devices[d % 3]
                            .at(space)
                            .place_in_space(&new_id, space, at)
                            .unwrap();
                    }
                }
                Step::Block(d, p) => {
                    if let Some((page, space)) = devices[d % 3].pick(p, true) {
                        devices[d % 3]
                            .at(&space)
                            .apply_create_block_at(&new_id, "content", "", Some(&page), 9)
                            .unwrap();
                    }
                }
                Step::Text(d, b) => {
                    // One in four is a title.
                    if let Some((id, space)) = devices[d % 3].pick(b / 4, b % 4 == 3) {
                        let engine = devices[d % 3].at(&space);
                        let word = format!("<{n}>");
                        let whole = text(engine, &id).unwrap() + &word;
                        engine.apply_edit_via_diff_splice(&id, &whole).unwrap();
                        typed.push((id, word, matches!(devices[d % 3], Device::One(_))));
                    }
                }
                Step::Set(d, b) => {
                    if let Some((id, space)) = devices[d % 3].pick(b, false) {
                        devices[d % 3]
                            .at(&space)
                            .apply_set_property(&id, "stage", Some(&n.to_string()))
                            .unwrap();
                        let tag = format!("TAG{n}");
                        devices[d % 3].at(&space).apply_add_tag(&id, &tag).unwrap();
                        tagged.push((id, tag, matches!(devices[d % 3], Device::One(_))));
                    }
                }
                Step::Trash(d, b) => {
                    if let Some((id, space)) = devices[d % 3].pick(b, false) {
                        devices[d % 3]
                            .at(&space)
                            .apply_delete_block(&id, "2026-01-01T00:00:00Z")
                            .unwrap();
                    }
                }
                Step::Drag(d, b, p) => {
                    let device = &mut devices[d % 3];
                    if let (Some((id, space)), Some((page, to))) =
                        (device.pick(b, false), device.pick(p, true))
                        && space == to
                    {
                        device
                            .at(&space)
                            .apply_move_block(&id, Some(&page), 0)
                            .unwrap();
                    }
                }
                Step::Move(d, p) => {
                    if let Some((page, space)) = devices[d % 3].pick(p, true) {
                        let to = if space == HOME { WORK } else { HOME };
                        match &mut devices[d % 3] {
                            Device::Old(old) => {
                                moved_before = true;
                                old.move_the_page(&page, &space, to, at);
                            }
                            Device::One(one) => one.place_in_space(&page, to, at).unwrap(),
                        }
                    }
                }
                Step::Purge(d, p) => {
                    if let Some((page, space)) = devices[d % 3].pick(p / 4, p % 4 != 3) {
                        let old = matches!(devices[d % 3], Device::Old(_));
                        let doc = devices[d % 3].at(&space);
                        for (_, id) in doc.subtree(doc.node_for(&page).unwrap()) {
                            let whole = text(doc, &id).unwrap_or_default();
                            let tags = doc.read_tags(&id).unwrap();
                            let on_it = typed.iter().chain(&tagged).filter(|(on, ..)| *on == id);
                            let held =
                                on_it.filter(|(_, w, _)| whole.contains(w) || tags.contains(w));
                            purged.extend(held.map(|(_, what, _)| what.clone()));
                        }
                        doc.apply_delete_block(&page, "1").unwrap();
                        if old {
                            purged_before = true;
                            remove_as_format_10_did(doc, &page);
                        } else {
                            doc.apply_purge_block(&page).unwrap();
                        }
                    }
                }
                Step::Sync(a, b) if a % 3 != b % 3 => {
                    let mut from =
                        std::mem::replace(&mut devices[b % 3], Device::One(Box::default()));
                    devices[a % 3].pull(&mut from);
                    from.pull(&mut devices[a % 3]);
                    devices[b % 3] = from;
                }
                Step::Sync(..) => {}
                Step::Convert(d) => devices[d % 3].convert(),
            }
        }
        let mut ones: Vec<LoroEngine> = devices
            .into_iter()
            .map(|mut device| {
                device.convert();
                let Device::One(one) = device else {
                    unreachable!()
                };
                *one
            })
            .collect();
        for _ in 0..3 {
            for (a, b) in [(0, 1), (1, 2), (2, 0)] {
                let bytes = ones[b].export_snapshot().unwrap();
                ones[a].import_with_changed_blocks(&bytes).unwrap();
                let bytes = ones[a].export_snapshot().unwrap();
                ones[b].import_with_changed_blocks(&bytes).unwrap();
            }
        }
        let shown = |one: &LoroEngine| {
            let mut ids: Vec<String> = one
                .live_blocks_preorder()
                .iter()
                .map(ToString::to_string)
                .collect();
            let count = ids.len();
            ids.sort();
            ids.dedup();
            assert_eq!(ids.len(), count, "each block once");
            ids.into_iter()
                .map(|id| {
                    (
                        one.read_block(&id).unwrap(),
                        one.space_of(&id),
                        prop(one, &id, "stage"),
                        one.read_tags(&id).unwrap(),
                        one.read_deleted_at(&id).unwrap(),
                    )
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(shown(&ones[0]), shown(&ones[1]));
        assert_eq!(shown(&ones[0]), shown(&ones[2]));
        for (id, word, since) in &typed {
            let whole = text(&ones[0], id).unwrap_or_default();
            // Two devices can each bring a word to the copy a move made.
            assert!(
                moved_before || whole.matches(word).count() < 2,
                "{id} doubled {word}: {whole}"
            );
            if (!(moved_before || purged_before) || *since) && !purged.contains(word) {
                assert!(whole.contains(word), "{id} lost {word}: {whole}");
            }
        }
        for (id, tag, since) in &tagged {
            if (!(moved_before || purged_before) || *since) && !purged.contains(tag) {
                assert!(
                    ones[0].read_tags(id).unwrap().contains(tag),
                    "{id} lost {tag}"
                );
            }
        }
    }

    proptest::proptest! {
        /// Three devices, each converted when it is: they end with one and the
        /// same vault, every page is once in it, and no word is lost that was
        /// typed after the conversion or, when nobody moved a page or deleted
        /// one for good before it, at any time.
        #[test]
        fn any_history_across_the_conversion_ends_in_one_vault_7901(
            steps in proptest::collection::vec(step(), 1..60),
            names in 0..1000_usize,
        ) {
            ends_in_one_vault(&steps, names);
        }
    }
}
