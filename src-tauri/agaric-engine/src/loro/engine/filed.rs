//! Where a block's properties, tags, aliases and files are filed.
//!
//! One document holds every space since format 11. The conversion of a vault
//! that had a document per space (`crate::loro::join`) keeps each old
//! document's per-block maps under root names of their own, so that a write
//! made in one of them never meets one made in another. Which names a block's
//! maps have is read off its node: a node carries the writer that made it, and
//! a converted writer id carries a tag of the space it wrote in. A block made
//! since the conversion has a writer without a tag, and its maps are under the
//! plain names.

use super::*;

/// Set on every writer id the conversion makes, clear on every other one.
const CONVERTED: PeerID = 1 << 63;
/// Bits of a converted writer id that name the old writer within its space.
const WRITER_BITS: u32 = 35;
/// Bits that name the space. Two spaces under one tag would share maps, which
/// a block moved between just those two could notice; a vault of 20 spaces has
/// them with a chance below one in a million.
const SPACE_BITS: u32 = 63 - WRITER_BITS;

/// `peer` as this build writes: without the mark of a converted id.
pub(super) const fn native_peer(peer: PeerID) -> PeerID {
    peer & !CONVERTED
}

/// The tag of `space` in the writer ids of what its document held.
pub fn space_tag(space: &str) -> u32 {
    let hash = xxhash_rust::xxh3::xxh3_64(space.as_bytes()) >> (64 - SPACE_BITS);
    u32::try_from(hash).expect("SPACE_BITS fit a u32")
}

/// The writer id that `peer`'s operations in the document of `space` have in
/// the one document. A pinned function of the two, so devices that convert
/// alone give one operation one id. It keeps the high bits, and with them the
/// order of a document's writers: Loro settles by it what two of them did at
/// once.
pub fn converted_peer(peer: PeerID, space: &str) -> PeerID {
    let writer = peer >> (64 - WRITER_BITS);
    CONVERTED | u64::from(space_tag(space)) << WRITER_BITS | writer
}

/// Every writer id of the device that is `peer` now: that one, and those it
/// wrote under in the documents of `spaces`. The mark on a converted id may
/// have been a bit of the old one ([`native_peer`]).
pub(super) fn own_before<'a>(
    peer: PeerID,
    spaces: impl Iterator<Item = &'a String>,
) -> std::collections::HashSet<PeerID> {
    let before =
        spaces.flat_map(|space| [peer, peer | CONVERTED].map(|peer| converted_peer(peer, space)));
    before.chain([peer]).collect()
}

/// The tag of the space `peer` wrote in before the conversion, `None` for a
/// writer since.
pub fn converted_from(peer: PeerID) -> Option<u32> {
    let tag = (peer & !CONVERTED) >> WRITER_BITS;
    (peer & CONVERTED != 0).then(|| u32::try_from(tag).expect("SPACE_BITS fit a u32"))
}

/// The root that holds `base` for blocks filed under `tag`.
pub fn filed_root(base: &str, tag: Option<u32>) -> String {
    tag.map_or_else(|| base.to_owned(), |tag| format!("{base}@{tag:07x}"))
}

/// What a root holds, whoever filed it there: its name without the tag.
pub(super) fn root_base(name: &str) -> &str {
    name.split('@').next().unwrap_or(name)
}

impl LoroEngine {
    /// Read this document as one that held a single space, as every document
    /// did before format 11: its writer ids say nothing, and every map is
    /// under the plain name.
    #[must_use]
    pub fn of_one_space(mut self) -> Self {
        self.one_space = true;
        self
    }

    /// The space that `node` was in before the conversion, `None` for one made
    /// since.
    pub(super) fn space_before(&self, node: TreeID) -> Option<&str> {
        let tag = converted_from(node.peer).filter(|_| !self.one_space)?;
        self.converted_spaces.get(&tag).map(String::as_str)
    }

    /// The spaces whose documents were joined, by tag. Each document had marks
    /// of its own, which the join filed under its space.
    pub(super) fn find_converted_spaces(&mut self) {
        let mut spaces = HashMap::new();
        self.doc.get_map(ENGINE_META_ROOT).for_each(|key, _| {
            if let Some((space, _)) = def_slot_parts(key) {
                spaces.insert(space_tag(space), space.to_owned());
            }
        });
        self.converted_spaces = spaces;
    }

    /// The root map that holds `base` for `block_id`. Read it before the
    /// block's node goes: without the node the plain root answers.
    pub(super) fn root_of(&self, base: &str, block_id: &str) -> LoroMap {
        self.doc
            .get_map(filed_root(base, self.filed_under(block_id)))
    }

    /// [`Self::root_of`] for a write on the block, which brings back one that is
    /// gone ([`Self::take_back`]).
    pub(super) fn root_to_write(&mut self, base: &str, block_id: &str) -> LoroMap {
        self.take_back(block_id);
        self.root_of(base, block_id)
    }

    fn filed_under(&self, block_id: &str) -> Option<u32> {
        let node = self.node_in_tree(block_id).filter(|_| !self.one_space)?;
        converted_from(node.peer)
    }

    /// Call `f` for each block's slot under `base`, whichever root holds it.
    /// What a block has under another root than its own is a leftover of a
    /// space it has left, and is passed over. A block that is gone is not, so
    /// the callers ask the index.
    pub(super) fn for_each_slot(
        &self,
        base: &str,
        mut f: impl FnMut(&str, loro::ValueOrContainer),
    ) {
        let writers = self.index.values().filter(|_| !self.one_space);
        let tags: std::collections::BTreeSet<Option<u32>> = std::iter::once(None)
            .chain(writers.map(|node| converted_from(node.peer)))
            .collect();
        for tag in tags {
            self.doc
                .get_map(filed_root(base, tag))
                .for_each(|block_id, slot| {
                    if self.filed_under(block_id) == tag {
                        f(block_id, slot);
                    }
                });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Devices of any version have to compute the same ids.
    #[test]
    fn a_converted_writer_id_is_pinned_and_names_its_space_7901() {
        let work = crate::spaces::SPACE_WORK_ULID;
        let personal = crate::spaces::SPACE_PERSONAL_ULID;
        assert_eq!(
            converted_peer(0x5EED_5EED_0000_7457, work),
            16_749_094_113_074_935_656,
            "pinned"
        );
        assert_eq!(space_tag(work), 219_027_339, "pinned");
        for peer in [0, 1, u64::MAX, 0x5EED_5EED_0000_7457] {
            for space in [work, personal] {
                let converted = converted_peer(peer, space);
                assert_eq!(converted_from(converted), Some(space_tag(space)));
            }
            assert_ne!(converted_peer(peer, work), converted_peer(peer, personal));
        }
        assert_ne!(space_tag(work), space_tag(personal));
    }

    #[test]
    fn a_device_knows_what_it_wrote_before_the_conversion_7901() {
        const PEER: PeerID = 0x2EED_5EED_0000_7457;
        let spaces = ["HOME".to_owned(), "WORK".to_owned()];
        for old in [PEER, CONVERTED | PEER] {
            let own = own_before(native_peer(old), spaces.iter());
            assert!(own.contains(&native_peer(old)));
            for space in &spaces {
                assert!(own.contains(&converted_peer(old, space)), "{old:x}");
            }
        }
        let other = converted_peer(0x3EED_5EED_0000_7457, "HOME");
        assert!(!own_before(PEER, spaces.iter()).contains(&other));
    }

    #[test]
    fn converted_writers_keep_their_order_7901() {
        let old = [1, 0x2EED_5EED_0000_7457, 0x5EED_5EED_0000_7457, u64::MAX];
        let new = old.map(|peer| converted_peer(peer, "HOME"));
        assert!(new.is_sorted() && new[0] < new[1], "{new:x?}");
    }

    #[test]
    fn a_writer_of_this_build_has_no_tag_7901() {
        for peer in [1, u64::MAX, 0x5EED_5EED_0000_7457] {
            assert_eq!(converted_from(native_peer(peer)), None, "{peer:x}");
        }
        assert_eq!(filed_root(BLOCK_TAGS_ROOT, None), "block_tags");
        assert_eq!(
            filed_root(BLOCK_TAGS_ROOT, Some(0xab)),
            "block_tags@00000ab"
        );
    }
}
