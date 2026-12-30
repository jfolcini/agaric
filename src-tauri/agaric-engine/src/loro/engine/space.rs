//! The space of a page, on its tree node.
//!
//! A block is in the space of the outermost block above it, so a page put
//! inside another one follows it. That block's meta holds one entry per
//! device that placed it: the space and the time of the move. The later time
//! wins, which one shared key could not promise: Loro keeps the write with
//! the higher counter, whenever it was made.

use super::*;

/// Prefix of the entries; the rest of the key is the writer's peer id.
const FIELD_SPACE_PREFIX: &str = "space/";

/// A page's space and when it was put there, in ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placed {
    pub space: String,
    pub at: i64,
}

impl LoroEngine {
    /// Record that this device put `block_id` in `space` at `at`. Boot replay
    /// writes a placement again: one earlier than this device's last is
    /// skipped.
    pub fn place_in_space(&mut self, block_id: &str, space: &str, at: i64) -> Result<(), AppError> {
        let meta = self.get_block_map(block_id, "place in space")?;
        let key = format!("{FIELD_SPACE_PREFIX}{}", self.doc.peer_id());
        let own = meta.get(&key).as_ref().and_then(read_placed);
        if own.is_some_and(|own| own.at > at) {
            return Ok(());
        }
        let entry = LoroValue::from(vec![LoroValue::from(space), LoroValue::from(at)]);
        meta.insert(&key, entry).map_err(|e| {
            AppError::validation(format!("loro: place block {block_id} in a space: {e}"))
        })?;
        self.doc.commit();
        Ok(())
    }

    /// The space of the outermost block above `block_id`, itself when it has
    /// none, and since when. `None` for a block the doc lacks and for a space's
    /// own block.
    pub fn placed(&self, block_id: &str) -> Option<Placed> {
        let tree = self.tree();
        let mut node = self.node_for(block_id)?;
        while let Some(TreeParentId::Node(parent)) = tree.parent(node) {
            node = parent;
        }
        self.own_placement(node)
    }

    /// The space `block_id` is in; a space's own block, which nothing places,
    /// is in the space it is. `None` for a block the doc lacks and for a page
    /// made without a space.
    pub fn space_of(&self, block_id: &str) -> Option<String> {
        self.node_for(block_id)
            .and_then(|node| self.space_of_node(node))
    }

    /// [`Self::space_of`], by node.
    pub(super) fn space_of_node(&self, mut node: TreeID) -> Option<String> {
        let tree = self.tree();
        while let Some(TreeParentId::Node(parent)) = tree.parent(node) {
            node = parent;
        }
        self.space_of_node_itself(node)
    }

    /// The space `node` says it is in, whatever is above it.
    pub(super) fn space_of_node_itself(&self, node: TreeID) -> Option<String> {
        if let Some(placed) = self.own_placement(node) {
            return Some(placed.space);
        }
        let own = read_string(&self.tree().get_meta(node).ok()?, FIELD_BLOCK_ID).ok()?;
        let is_space = self.read_property_typed(&own, "is_space").ok()??;
        (is_space == PropertyValue::Str("true".to_owned())).then_some(own)
    }

    /// The latest placement `node` itself carries; of two at one time, the one
    /// in the lower space id. The first of a node from before the conversion is
    /// the space of its document, since the move that brought it there.
    pub(super) fn own_placement(&self, node: TreeID) -> Option<Placed> {
        let meta = self.tree().get_meta(node).ok()?;
        let before = self.space_before(node);
        // A space's own block is placed nowhere.
        let itself = read_string(&meta, FIELD_BLOCK_ID).ok();
        let before = before.filter(|space| itself.as_deref() != Some(space));
        let mut latest = before.map(|space| Placed {
            space: space.to_owned(),
            at: self.moved_at(node).unwrap_or(0),
        });
        meta.for_each(|key, value| {
            if !key.starts_with(FIELD_SPACE_PREFIX) {
                return;
            }
            let Some(placed) = read_placed(&value) else {
                return;
            };
            let later = latest
                .as_ref()
                .is_none_or(|latest| (placed.at, &latest.space) > (latest.at, &placed.space));
            if later {
                latest = Some(placed);
            }
        });
        latest
    }

    /// When the move that put `node` in its document before the conversion was
    /// made.
    pub(super) fn moved_at(&self, node: TreeID) -> Option<i64> {
        read_i64(&self.tree().get_meta(node).ok()?, FIELD_MOVED_AT).ok()
    }

    /// `block_id` came out from under another block, where it was in the space
    /// `before`: it stays there. The time is the inherited one, or just after
    /// the block's own last placement, so a move of the block itself on
    /// another device still wins when it is later.
    pub(super) fn keep_space(
        &mut self,
        block_id: &str,
        before: Option<Placed>,
    ) -> Result<(), AppError> {
        let (Some(node), Some(before)) = (self.node_for(block_id), before) else {
            return Ok(());
        };
        let own = self.own_placement(node);
        if own.as_ref().is_some_and(|own| own.space == before.space) {
            return Ok(());
        }
        let at = own.map_or(before.at, |own| before.at.max(own.at.saturating_add(1)));
        self.place_in_space(block_id, &before.space, at)
    }

    /// A live page in a space that is in the Trash, or was deleted for good,
    /// brings the space back. A device deletes a space that holds no live
    /// page, so the delete and the page did not know of each other. The space
    /// is restored: a write on it, which a purge of it gives way to like any
    /// other. A day's page with nothing written on it does not count: the
    /// journal makes today's by itself.
    ///
    /// `touched` is what an import changed or took. Only the spaces among it,
    /// and those its blocks are in, are looked at. Returns whether one came
    /// back.
    pub(super) fn bring_back_spaces<'a>(
        &mut self,
        touched: impl Iterator<Item = &'a str>,
    ) -> Result<bool, AppError> {
        let mut deleted = std::collections::HashSet::new();
        for block_id in touched {
            let node = self.node_in_tree(block_id);
            let Some(space) = node.and_then(|node| self.space_of_node(node)) else {
                continue;
            };
            if let Some(node) = self.node_in_tree(&space)
                && (self.gone.contains(&node) || self.delete_mark(node)?.is_some())
            {
                deleted.insert(space);
            }
        }
        if deleted.is_empty() {
            return Ok(false);
        }
        let tree = self.tree();
        let mut back = Vec::new();
        for page in self.children_of(TreeParentId::Root).unwrap_or_default() {
            let is_page = tree
                .get_meta(page)
                .is_ok_and(|meta| read_string(&meta, FIELD_BLOCK_TYPE).is_ok_and(|t| t == "page"));
            if !is_page || self.delete_mark(page)?.is_some() {
                continue;
            }
            let space = self.own_placement(page).map(|placed| placed.space);
            let space = space.filter(|space| deleted.contains(space));
            if let Some(space) = space.filter(|_| !self.is_blank_day(page)) {
                deleted.remove(&space);
                back.push(space);
            }
        }
        for space in &back {
            self.take_back(space);
            self.apply_restore_block(space)?;
        }
        Ok(!back.is_empty())
    }

    /// Whether `page` is titled like a day of the journal and has no text and no file on it. One
    /// the user made reads the same as one the journal made.
    fn is_blank_day(&self, page: TreeID) -> bool {
        let text = |id: &str| {
            self.read_block_content(id)
                .ok()
                .flatten()
                .unwrap_or_default()
        };
        let has_file = |id: &str| {
            let files = self.read_attachments(id).ok().flatten().unwrap_or_default();
            files.iter().any(|file| file.deleted_at.is_none())
        };
        let mut blocks = self.subtree(page).into_iter().map(|(_, id)| id);
        let is_day = |id: String| chrono::NaiveDate::parse_from_str(&text(&id), "%Y-%m-%d").is_ok();
        blocks.next().is_some_and(is_day)
            && blocks.all(|id| text(&id).trim().is_empty() && !has_file(&id))
    }
}

/// The placement an entry of a page's meta holds.
fn read_placed(entry: &loro::ValueOrContainer) -> Option<Placed> {
    let loro::ValueOrContainer::Value(LoroValue::List(entry)) = entry else {
        return None;
    };
    match entry.as_slice() {
        [LoroValue::String(space), LoroValue::I64(at)] => Some(Placed {
            space: space.to_string(),
            at: *at,
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S1: &str = "SPACE-1";
    const S2: &str = "SPACE-2";

    /// Two devices that share the pages `O` and `P`, both in [`S1`] since 10.
    fn pair() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        for page in ["O", "P"] {
            a.apply_create_block(page, "page", page, None, 0).unwrap();
            a.place_in_space(page, S1, 10).unwrap();
        }
        b.import(&a.export_snapshot().unwrap()).unwrap();
        (a, b)
    }

    fn sync(a: &mut LoroEngine, b: &mut LoroEngine) {
        let (from_a, from_b) = (a.export_snapshot().unwrap(), b.export_snapshot().unwrap());
        a.import(&from_b).unwrap();
        b.import(&from_a).unwrap();
        for id in ["O", "P"] {
            assert_eq!(a.placed(id), b.placed(id), "the devices agree on {id}");
        }
    }

    fn placed(space: &str, at: i64) -> Option<Placed> {
        Some(Placed {
            space: space.to_owned(),
            at,
        })
    }

    /// The user sees a page among those of its own space, so a slot counts them
    /// alone.
    #[test]
    fn a_page_moves_to_a_slot_among_the_pages_of_its_space_7901() {
        let mut engine = LoroEngine::new();
        for (slot, (page, space)) in [("A", S2), ("B", S2), ("C", S1), ("D", S1), ("E", S1)]
            .into_iter()
            .enumerate()
        {
            engine
                .apply_create_block_at(page, "page", page, None, slot)
                .unwrap();
            engine.place_in_space(page, space, 10).unwrap();
        }

        engine.apply_move_block_to("E", None, 1).unwrap();

        assert_eq!(
            engine.children_ordered_block_ids(None).unwrap(),
            ["A", "B", "C", "E", "D"]
        );
    }

    #[test]
    fn a_block_is_in_the_space_of_its_outermost_page_7901() {
        let (mut a, _) = pair();
        a.apply_create_block("C", "content", "c", Some("P"), 0)
            .unwrap();
        a.place_in_space("O", S2, 20).unwrap();
        assert_eq!(a.placed("C"), placed(S1, 10));
        a.apply_move_block("P", Some("O"), 0).unwrap();
        assert_eq!(a.placed("C"), placed(S2, 20), "P follows O");
        assert_eq!(a.placed("GHOST"), None);
    }

    /// The device that wrote more has the higher counters, so Loro alone would
    /// keep its earlier move.
    #[test]
    fn of_two_moves_the_later_wins_whoever_wrote_more_7901() {
        let (mut a, mut b) = pair();
        for _ in 0..50 {
            a.apply_edit_via_diff_splice("O", "busy").unwrap();
            a.apply_edit_via_diff_splice("O", "very busy").unwrap();
        }
        a.place_in_space("P", "SPACE-3", 20).unwrap();
        b.place_in_space("P", S2, 30).unwrap();
        sync(&mut a, &mut b);
        assert_eq!(a.placed("P"), placed(S2, 30));
    }

    #[test]
    fn of_two_moves_at_one_time_the_lower_space_wins_7901() {
        for (of_a, of_b) in [(S2, "SPACE-3"), ("SPACE-3", S2)] {
            let (mut a, mut b) = pair();
            a.place_in_space("P", of_a, 20).unwrap();
            b.place_in_space("P", of_b, 20).unwrap();
            sync(&mut a, &mut b);
            assert_eq!(a.placed("P"), placed(S2, 20));
        }
    }

    #[test]
    fn a_placement_written_again_changes_nothing_7901() {
        let (mut a, _) = pair();
        a.place_in_space("P", S2, 20).unwrap();
        let before = a.version_vector();
        a.place_in_space("P", S1, 10).unwrap();
        a.place_in_space("P", S2, 20).unwrap();
        assert_eq!(a.version_vector(), before);
        assert_eq!(a.placed("P"), placed(S2, 20));
    }

    /// `P` followed `O` into another space; taken out, it stays where it is
    /// shown.
    #[test]
    fn a_page_taken_out_of_another_stays_in_its_space_7901() {
        let (mut a, _) = pair();
        a.apply_move_block("P", Some("O"), 0).unwrap();
        a.place_in_space("O", S2, 20).unwrap();
        a.apply_move_block("P", None, 0).unwrap();
        assert_eq!(a.placed("P"), placed(S2, 20));
    }

    /// `P` was placed in [`S1`] after `O` was in [`S2`]: the entry that keeps
    /// it in [`S2`] is later than that one.
    #[test]
    fn a_page_taken_out_outlives_its_own_later_placement_7901() {
        let (mut a, _) = pair();
        a.place_in_space("O", S2, 20).unwrap();
        a.place_in_space("P", S2, 30).unwrap();
        a.place_in_space("P", S1, 40).unwrap();
        a.apply_move_block("P", Some("O"), 0).unwrap();
        a.apply_move_block("P", None, 0).unwrap();
        assert_eq!(a.placed("P"), placed(S2, 41));
    }

    /// Put under another page, a page says nothing of its own space, so a move
    /// another device makes of it meanwhile meets no later entry.
    #[test]
    fn a_page_put_inside_another_writes_no_placement_7901() {
        let (mut a, mut b) = pair();
        a.apply_create_block("N", "page", "n", Some("O"), 0)
            .unwrap();
        a.place_in_space("O", S2, 20).unwrap();
        sync(&mut a, &mut b);
        a.apply_move_block("N", Some("P"), 0).unwrap();
        let node = a.node_for("N").unwrap();
        assert_eq!(a.own_placement(node), None);
    }

    const GARDEN: &str = "GARDEN";

    /// [`pair`], with the space [`GARDEN`], whose one page `T` is in the Trash.
    fn pair_with_a_garden() -> (LoroEngine, LoroEngine) {
        let (mut a, mut b) = pair();
        a.apply_create_block(GARDEN, "page", "Garden", None, 0)
            .unwrap();
        a.apply_set_property(GARDEN, "is_space", Some("true"))
            .unwrap();
        a.apply_create_block("T", "page", "T", None, 0).unwrap();
        a.place_in_space("T", GARDEN, 10).unwrap();
        a.apply_delete_block("T", "50").unwrap();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        (a, b)
    }

    fn delete_garden(engine: &mut LoroEngine, for_good: bool) {
        engine.apply_delete_block(GARDEN, "100").unwrap();
        if for_good {
            engine.apply_purge_block(GARDEN).unwrap();
        }
    }

    fn pull(to: &mut LoroEngine, from: &LoroEngine) -> ImportDelta {
        let update = from.export_update_since(&to.version_vector()).unwrap();
        to.import_with_changed_purged_tagscope(&update).unwrap()
    }

    fn ids(blocks: &[agaric_core::ulid::BlockId]) -> Vec<&str> {
        let mut ids: Vec<&str> = blocks
            .iter()
            .map(agaric_core::ulid::BlockId::as_str)
            .collect();
        ids.sort_unstable();
        ids
    }

    /// What B does, and its name.
    type Write = (&'static str, fn(&mut LoroEngine));

    fn garden_is_live(engine: &LoroEngine) -> bool {
        let is_space = engine.space_of(GARDEN).as_deref() == Some(GARDEN);
        is_space && !engine.read_deleted(GARDEN).unwrap()
    }

    /// A deletes [`GARDEN`], for good or not, while B does `write`. Each then
    /// pulls from the other, A first or B first, and a device that had neither
    /// pulls last. Returns whether the garden is live, on which all agree.
    fn garden_is_live_after(for_good: bool, write: fn(&mut LoroEngine)) -> bool {
        let mut answers = Vec::new();
        for a_first in [true, false] {
            let (mut a, mut b) = pair_with_a_garden();
            let mut c = LoroEngine::with_peer_id("DEV-C").unwrap();
            c.import(&a.export_snapshot().unwrap()).unwrap();
            delete_garden(&mut a, for_good);
            write(&mut b);
            if a_first {
                pull(&mut a, &b);
            }
            pull(&mut b, &a);
            pull(&mut a, &b);
            pull(&mut b, &a);
            pull(&mut c, &a);
            assert_eq!(c.version_vector(), a.version_vector(), "C wrote nothing");
            answers.extend([&a, &b, &c].map(garden_is_live));
        }
        assert!(
            answers.iter().all(|live| *live == answers[0]),
            "{answers:?}"
        );
        answers[0]
    }

    #[test]
    fn a_live_page_in_a_deleted_space_brings_the_space_back_7901() {
        let writes: [Write; 3] = [
            ("a page moved there", |b| {
                b.place_in_space("P", GARDEN, 20).unwrap();
            }),
            ("a page made there", |b| {
                b.apply_create_block("NEW", "page", "new", None, 0).unwrap();
                b.place_in_space("NEW", GARDEN, 20).unwrap();
            }),
            ("its page restored", |b| b.apply_restore_block("T").unwrap()),
        ];
        for (what, write) in writes {
            for for_good in [false, true] {
                assert!(garden_is_live_after(for_good, write), "{what}, {for_good}");
            }
        }
    }

    /// A tag stays where it is when its space is deleted, a page in the Trash
    /// is no page of the space, and the journal makes today's page unasked.
    #[test]
    fn a_deleted_space_stays_deleted_without_a_live_page_in_it_7901() {
        let writes: [Write; 5] = [
            ("nothing", |_| {}),
            ("a page moved elsewhere", |b| {
                b.place_in_space("P", S2, 20).unwrap();
            }),
            ("a tag made there", |b| {
                b.apply_create_block("TAG", "tag", "herb", None, 0).unwrap();
                b.place_in_space("TAG", GARDEN, 20).unwrap();
            }),
            ("a page moved there and deleted", |b| {
                b.place_in_space("P", GARDEN, 20).unwrap();
                b.apply_delete_block("P", "100").unwrap();
            }),
            ("a day's page with a blank line and a removed file", |b| {
                b.apply_create_block("DAY", "page", "2026-12-28", None, 0)
                    .unwrap();
                b.place_in_space("DAY", GARDEN, 20).unwrap();
                b.apply_create_block("LINE", "content", " ", Some("DAY"), 0)
                    .unwrap();
                b.apply_add_attachment("LINE", "NOTE", &a_voice_note())
                    .unwrap();
                b.apply_delete_attachment("LINE", "NOTE", 30).unwrap();
            }),
        ];
        for (what, write) in writes {
            for for_good in [false, true] {
                assert!(!garden_is_live_after(for_good, write), "{what}, {for_good}");
            }
        }
    }

    /// The import that brings the space back takes no row of it, and has all
    /// projected: the restore it wrote is in no diff.
    #[test]
    fn an_import_that_brings_a_space_back_reports_every_block_7901() {
        let (mut a, mut b) = pair_with_a_garden();
        delete_garden(&mut a, true);
        b.apply_restore_block("T").unwrap();

        let delta = pull(&mut b, &a);

        assert_eq!(ids(&delta.purged), Vec::<&str>::new());
        assert_eq!(ids(&delta.changed), [GARDEN, "O", "P", "T"]);
        assert_eq!(ids(&delta.rank_only), Vec::<&str>::new());
        assert_eq!(delta.tag_scope, TagScope::Global);
        let delta = pull(&mut a, &b);
        assert_eq!(ids(&delta.changed), [GARDEN, "O", "P", "T"]);
    }

    /// An import that deletes a space nobody wrote in reports what it changed
    /// and no more.
    #[test]
    fn an_import_that_deletes_a_space_reports_the_space_alone_7901() {
        let (mut a, mut b) = pair_with_a_garden();
        delete_garden(&mut a, false);
        assert_eq!(ids(&pull(&mut b, &a).changed), [GARDEN]);
        a.apply_purge_block(GARDEN).unwrap();
        let delta = pull(&mut b, &a);
        assert_eq!(ids(&delta.purged), [GARDEN]);
        assert_eq!(ids(&delta.changed), ["O", "P", "T"], "each moved up");
        assert_eq!(ids(&delta.rank_only), ["O", "P", "T"]);
    }

    /// The purge of a space that came back is forgotten without the space.
    #[test]
    fn a_space_that_came_back_outlives_its_purge_7901() {
        let (mut a, mut b) = pair_with_a_garden();
        delete_garden(&mut a, true);
        b.place_in_space("P", GARDEN, 20).unwrap();
        pull(&mut a, &b);
        let delta = pull(&mut b, &a);
        assert_eq!(
            delta.kept,
            [],
            "B is told nothing: the space is not in the Trash"
        );

        assert!(a.settle_purges(&[b.version_vector()]).unwrap());
        pull(&mut b, &a);

        for engine in [&a, &b] {
            assert!(!engine.has_purges());
            assert!(garden_is_live(engine));
            assert_eq!(engine.space_of("P").as_deref(), Some(GARDEN));
        }
    }

    fn a_voice_note() -> crate::loro::engine::AttachmentFields {
        crate::loro::engine::AttachmentFields {
            filename: "note.webm".into(),
            mime_type: "audio/webm".into(),
            fs_path: "p".into(),
            size_bytes: 3,
            created_at: 1,
            content_hash: None,
        }
    }

    /// A voice note or a dropped file writes no text on the day.
    #[test]
    fn a_day_page_with_a_file_on_it_counts_7901() {
        let (mut a, mut b) = pair_with_a_garden();
        delete_garden(&mut a, false);
        b.apply_create_block("DAY", "page", "2026-12-28", None, 0)
            .unwrap();
        b.place_in_space("DAY", GARDEN, 20).unwrap();
        b.apply_create_block("LINE", "content", "", Some("DAY"), 0)
            .unwrap();
        b.apply_add_attachment("LINE", "NOTE", &a_voice_note())
            .unwrap();

        pull(&mut a, &b);

        assert!(garden_is_live(&a));
    }

    /// The journal makes today's page by itself. What is typed on it later
    /// comes in an import of its own.
    #[test]
    fn a_day_page_counts_once_something_is_written_on_it_7901() {
        let (mut a, mut b) = pair_with_a_garden();
        delete_garden(&mut a, false);
        b.apply_create_block("DAY", "page", "2026-12-28", None, 0)
            .unwrap();
        b.place_in_space("DAY", GARDEN, 20).unwrap();
        b.apply_create_block("LINE", "content", "", Some("DAY"), 0)
            .unwrap();
        pull(&mut a, &b);
        assert!(!garden_is_live(&a));

        b.apply_edit_via_diff_splice("LINE", "sow beans").unwrap();
        pull(&mut a, &b);

        assert!(garden_is_live(&a));
    }

    /// A page nested in one that leaves keeps the space it was in, without an
    /// entry where its own says so.
    #[test]
    fn a_nested_page_left_behind_keeps_its_space_7901() {
        let (mut a, _) = pair();
        a.apply_create_block("N", "page", "n", Some("O"), 0)
            .unwrap();
        a.apply_move_block("P", Some("O"), 0).unwrap();
        a.detach_nested_pages("O").unwrap();
        a.place_in_space("O", S2, 20).unwrap();
        assert_eq!(a.placed("N"), placed(S1, 10));
        assert_eq!(a.placed("P"), placed(S1, 10));
    }
}
