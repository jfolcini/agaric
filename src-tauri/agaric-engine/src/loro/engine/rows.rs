//! The way back from the rows of `blocks` to the document.
//!
//! The rows follow the document, so they are asked only where the document has
//! no block: SQL alone holds it, or a version before format 11 took it out of
//! one document and stopped before the next one brought it
//! ([`LoroEngine::put_back`]).

use std::collections::HashSet;

use loro::{Frontiers, ID};

use super::removals::{above, id_of};
use super::*;
use crate::edit_rebase::keep_both;

/// A block as its rows have it.
pub struct BlockRow {
    pub id: String,
    pub block_type: String,
    pub content: String,
    pub parent_id: Option<String>,
    pub position: i64,
    /// When it went to the Trash.
    pub tombstone: Option<i64>,
    pub properties: Vec<(String, PropertyValue)>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    /// `(attachment_id, fields)`.
    pub attachments: Vec<(String, AttachmentFields)>,
}

impl LoroEngine {
    /// Give the block of `row`, new here or just back, what its rows have.
    pub fn put_row(&mut self, row: &BlockRow) -> Result<(), AppError> {
        for (key, value) in &row.properties {
            self.apply_set_property_typed(&row.id, key, value)?;
        }
        for tag_id in &row.tags {
            self.apply_add_tag(&row.id, tag_id)?;
        }
        for alias in &row.aliases {
            self.apply_add_page_alias(&row.id, alias)?;
        }
        for (attachment_id, fields) in &row.attachments {
            self.apply_add_attachment(&row.id, attachment_id, fields)?;
        }
        // A map the block held when it was last here can be back with its old
        // entries. One that is live with no row was deleted meanwhile.
        let stale: Vec<String> = self
            .read_attachments(&row.id)?
            .unwrap_or_default()
            .into_iter()
            .filter(|e| e.deleted_at.is_none())
            .map(|e| e.attachment_id)
            .filter(|id| !row.attachments.iter().any(|(held, _)| held == id))
            .collect();
        let now = agaric_store::db::now_ms();
        for attachment_id in stale {
            self.apply_delete_attachment(&row.id, &attachment_id, now)?;
        }
        // A doc holds no mark for what is deleted for lying below a deleted
        // block; SQL has the same time on both.
        let above = self.deleted_at_ms(&row.id)?;
        if let Some(deleted_at) = row.tombstone.filter(|at| Some(*at) != above) {
            self.apply_delete_block(&row.id, &deleted_at.to_string())?;
        }
        Ok(())
    }

    /// Put the blocks of `rows` back that a removal in a document of format 10
    /// took: the page went to another space, whose document this device has
    /// not got. It gets the page's other node with a later sync, and what this
    /// device wrote goes over to that one. A page that was deleted for good
    /// comes back in the Trash when `edited` has a block of it, else it is
    /// gone. On the blocks of `written` this device wrote after the removal,
    /// which only the rows have.
    ///
    /// `rows` has a parent before its children, and `ranks` the rank of each
    /// sibling. Returns the blocks that are gone.
    pub fn put_back(
        &mut self,
        rows: &[BlockRow],
        edited: &HashSet<&str>,
        written: &HashSet<&str>,
        ranks: &HashMap<String, i64>,
    ) -> Result<Vec<String>, AppError> {
        let tree = self.tree();
        let missing: Vec<&BlockRow> = rows
            .iter()
            .filter(|row| !self.contains_block(&row.id))
            .collect();
        let nodes = self.removed_nodes(
            &missing.iter().map(|row| row.id.as_str()).collect(),
            |_, _| true,
        );
        // The deleted node each block is under. One that never was in the
        // document was made below one that was.
        let mut under: HashMap<&str, TreeID> = HashMap::new();
        for row in &missing {
            let top = match nodes.get(&row.id) {
                Some(node) => above(&tree, *node).last().unwrap_or(*node),
                None => match row.parent_id.as_deref().and_then(|p| under.get(p)) {
                    Some(top) => *top,
                    None => continue,
                },
            };
            under.insert(&row.id, top);
        }
        let was = self.take_pages_back(rows, &under, edited)?;
        // Below a page that is back can be a copy of a block another has.
        let copies = self.merge_twins()?;
        self.carry_from_copies(copies)?;
        for row in rows {
            let was_missing = under.contains_key(row.id.as_str());
            let parent = row.parent_id.as_deref();
            let wrote = written.contains(row.id.as_str());
            if parent.is_some_and(|parent| !self.contains_block(parent)) {
                continue;
            }
            if !self.contains_block(&row.id) {
                if !was_missing || nodes.contains_key(&row.id) {
                    continue;
                }
                let (id, kind, text) = (&row.id, &row.block_type, &row.content);
                self.apply_seed_block(id, kind, text, parent, row.position, ranks)?;
            } else {
                if wrote && self.read_parent(&row.id)?.as_deref() != parent {
                    let target = self.tree_parent_readonly(parent);
                    let node = self.node_for(&row.id);
                    let rank = |id: &str| ranks.get(id).copied();
                    let slot = self.ranked_slot(target, row.position, &row.id, node, rank);
                    if let Some(node) = node {
                        self.move_block_impl(&row.id, node, Some(target), slot)?;
                    }
                }
                if wrote && was_missing {
                    let was = under.get(row.id.as_str()).and_then(|top| was.get(top));
                    let was = was.map(|was| was.read_block_content(&row.id));
                    self.put_text(row, was.transpose()?.flatten())?;
                }
            }
            if was_missing {
                self.put_row(row)?;
            }
        }
        self.doc.commit();
        let gone = missing
            .iter()
            .filter(|row| under.contains_key(row.id.as_str()));
        let gone = gone.filter(|row| !self.contains_block(&row.id));
        Ok(gone.map(|row| row.id.clone()).collect())
    }

    /// Take the pages in `under`, the removed node each block is below, back
    /// that [`Self::put_back`] says come back, each with the engine as this
    /// device last wrote in its document.
    fn take_pages_back(
        &mut self,
        rows: &[BlockRow],
        under: &HashMap<&str, TreeID>,
        edited: &HashSet<&str>,
    ) -> Result<HashMap<TreeID, LoroEngine>, AppError> {
        let tree = self.tree();
        let mut back: HashSet<TreeID> = HashSet::new();
        for (block_id, top) in under {
            // What is deleted for good was in the Trash.
            let moved = self.delete_mark(*top)?.is_none();
            if moved || edited.contains(block_id) {
                back.insert(*top);
            }
        }
        let failed = |e| AppError::validation(format!("loro: put a page back: {e}"));
        let mut was: HashMap<TreeID, LoroEngine> = HashMap::new();
        // In the order of the rows, a page after the one it is below.
        for row in rows {
            let Some(top) = under.get(row.id.as_str()).filter(|top| back.remove(top)) else {
                continue;
            };
            let block_id = id_of(&tree, *top).unwrap_or_default();
            let row = rows.iter().find(|row| row.id == block_id);
            let parent = row.and_then(|row| self.node_for(row.parent_id.as_deref()?));
            // Of a copy made since it is not known what the text was.
            let had = tree
                .get_last_move_id(top)
                .and_then(|removal| self.own_history_before(removal))
                .filter(|had| had.includes_id(ID::new(top.peer, top.counter)));
            if let Some(had) = had {
                was.insert(*top, self.as_of(&had)?);
            }
            self.take_node_back(*top, &block_id, parent, None)?;
            // The copy that is still to come wins, also when the version that
            // made it left no time on it.
            for (node, _) in self.subtree(*top) {
                if self.moved_at(node).is_none() {
                    let meta = tree.get_meta(node).map_err(failed)?;
                    meta.insert(FIELD_MOVED_AT, -1_i64).map_err(failed)?;
                }
            }
        }
        Ok(was)
    }

    /// Write the text of `row` on its block, which had `was` when this device
    /// last wrote in a document: with what another device had typed there
    /// before it moved the page.
    fn put_text(&mut self, row: &BlockRow, was: Option<String>) -> Result<(), AppError> {
        let now = self.read_block_content(&row.id)?.unwrap_or_default();
        // Neither of them changed it, or it is not known what is whose.
        let text = match was {
            Some(was) if was == now => row.content.clone(),
            Some(was) if was == row.content => return Ok(()),
            _ => keep_both(&row.content, &now),
        };
        self.apply_edit_via_diff_splice(&row.id, &text)
    }

    /// Of the deleted nodes of each of `block_ids`, the last to go that is
    /// `wanted`, which gets it with the delete.
    fn removed_nodes(
        &self,
        block_ids: &HashSet<&str>,
        wanted: impl Fn(TreeID, ID) -> bool,
    ) -> HashMap<String, TreeID> {
        let tree = self.tree();
        let mut removed: HashMap<String, (_, TreeID)> = HashMap::new();
        for node in tree.nodes() {
            if tree.is_node_deleted(&node) != Ok(true) {
                continue;
            }
            let Some(id) = id_of(&tree, node).filter(|id| block_ids.contains(id.as_str())) else {
                continue;
            };
            let top = above(&tree, node).last().unwrap_or(node);
            let Some(by) = tree.get_last_move_id(&top).filter(|by| wanted(node, *by)) else {
                continue;
            };
            let change = self.doc.get_change(by);
            let at = change.map(|change| (change.lamport, by.counter));
            let last = removed.entry(id).or_insert((at, node));
            *last = (*last).max((at, node));
        }
        let nodes = removed.into_iter().map(|(id, (_, node))| (id, node));
        nodes.collect()
    }

    /// Put the blocks of `came` in the Trash that this device had deleted for
    /// good before the conversion, while another moved them. As from today, or
    /// what that one wrote on them could go with the next clean-up. A new device
    /// cannot tell whether they were restored since.
    pub(super) fn carry_own_purges(&mut self, came: &HashSet<&str>) -> Result<(), AppError> {
        let own = filed::own_before(self.doc.peer_id(), self.converted_spaces.values());
        let tree = self.tree();
        let deleted = |node, by: ID| {
            own.contains(&by.peer) && tree.parent(node) == Some(TreeParentId::Deleted)
        };
        for (block_id, node) in self.removed_nodes(came, deleted) {
            if self.delete_mark(node)?.is_some() && self.read_deleted_at(&block_id)?.is_none() {
                self.apply_delete_block(&block_id, &agaric_store::db::now_ms().to_string())?;
            }
        }
        Ok(())
    }

    /// Bring over what this device wrote on the removed nodes of `waiting`,
    /// blocks that another document brought back before the sync broke off.
    pub fn carry_from_waiting(&mut self, waiting: &HashSet<&str>) -> Result<(), AppError> {
        let held = waiting.iter().filter(|id| self.contains_block(id));
        // The page can have gone on from where this device had it.
        let had_it = |node: TreeID, removal| {
            let had = self.own_history_before(removal);
            had.is_some_and(|had| had.includes_id(ID::new(node.peer, node.counter)))
        };
        let nodes = self.removed_nodes(&held.copied().collect(), had_it);
        let tree = self.tree();
        // The blocks of a page fell to one removal, and are asked for at once.
        let mut pages: HashMap<TreeID, HashMap<String, TreeID>> = HashMap::new();
        for (block_id, node) in nodes {
            let top = above(&tree, node).last().unwrap_or(node);
            pages.entry(top).or_default().insert(block_id, node);
        }
        for (top, before) in pages {
            let Some(had) = tree
                .get_last_move_id(&top)
                .and_then(|removal| self.own_history_before(removal))
            else {
                continue;
            };
            self.take_out_of_removals(&before, &had, &HashSet::new())?;
        }
        Ok(())
    }

    /// This device's history at the last thing it wrote in the document of
    /// `removal` before it had that one.
    fn own_history_before(&self, removal: ID) -> Option<VersionVector> {
        let vv = self.doc.oplog_vv();
        let own = filed::own_before(self.doc.peer_id(), self.converted_spaces.values());
        let own = own.into_iter().find(|peer| {
            filed::converted_from(*peer) == filed::converted_from(removal.peer)
                && vv.get(peer).is_some()
        })?;
        let mut until = *vv.get(&own)?;
        while until > 0 {
            let change = self.doc.get_change(ID::new(own, until - 1))?;
            let had = self
                .doc
                .frontiers_to_vv(&Frontiers::from_id(ID::new(own, until - 1)))?;
            if !had.includes_id(removal) {
                return Some(had);
            }
            until = change.id.counter;
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = "01HZ0000000000000000000P01";
    const FILE: &str = "01HZ0000000000000000000F01";
    const GONE: &str = "01HZ0000000000000000000F02";

    fn row(content: &str) -> BlockRow {
        BlockRow {
            id: PAGE.into(),
            block_type: "page".into(),
            content: content.into(),
            parent_id: None,
            position: 1,
            tombstone: None,
            properties: Vec::new(),
            tags: Vec::new(),
            aliases: Vec::new(),
            attachments: Vec::new(),
        }
    }

    /// Deleted for good twice: the text of the last time comes back, whichever
    /// of the devices has the greater id.
    #[test]
    fn of_two_removed_nodes_the_last_comes_back_7901() {
        for (first, last) in [(1, 2), (2, 1)] {
            let mut engine = LoroEngine::new();
            for (peer, text) in [(first, "first"), (last, "last")] {
                engine.doc.set_peer_id(peer).unwrap();
                engine
                    .apply_create_block_at(PAGE, "page", text, None, 0)
                    .unwrap();
                engine.remove_block(PAGE);
                engine.doc.commit();
            }

            let edited = HashSet::from([PAGE]);
            engine
                .put_back(&[row("last")], &edited, &HashSet::new(), &HashMap::new())
                .unwrap();

            let block = engine.read_block(PAGE).unwrap().unwrap();
            assert_eq!(block.content, "last", "{first} and {last}");
        }
    }

    /// A file deleted while its block was away stays deleted, the others stay.
    #[test]
    fn a_block_has_the_files_its_rows_have_7901() {
        let mut engine = LoroEngine::new();
        engine
            .apply_create_block_at(PAGE, "page", "", None, 0)
            .unwrap();
        let fields = AttachmentFields {
            filename: "a.png".into(),
            mime_type: "image/png".into(),
            fs_path: "a.png".into(),
            size_bytes: 1,
            created_at: 1,
            content_hash: None,
        };
        for file in [FILE, GONE] {
            engine.apply_add_attachment(PAGE, file, &fields).unwrap();
        }

        let mut row = row("");
        row.attachments = vec![(FILE.into(), fields)];
        engine.put_row(&row).unwrap();

        let files = engine.read_attachments(PAGE).unwrap().unwrap();
        let live = files.iter().filter(|file| file.deleted_at.is_none());
        let live: Vec<_> = live.map(|file| file.attachment_id.as_str()).collect();
        assert_eq!(live, [FILE]);
    }
}
