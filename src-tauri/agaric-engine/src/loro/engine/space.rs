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
