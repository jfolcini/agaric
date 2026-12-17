//! The seeded spaces' own blocks in their docs.
//!
//! Every device mints Personal and Work under the same ULID, so a device that
//! created their tree nodes itself would hold a second node for the block
//! after its first merge. Instead each block comes from a fixed Loro change,
//! made once under [`SEEDED_GENESIS_PEER`] and committed as bytes: every
//! device imports the same change, so their docs share one node, and a rename
//! or recolour after it is an ordinary edit by the device that made it.
//!
//! The bytes never change. Another change under the same peer and counters
//! would make two devices' docs disagree about one op, so a new default
//! (a name, a colour) is an edit on top, never a new genesis.

use super::*;
use crate::spaces::{
    SPACE_PERSONAL_DEFAULT_ACCENT, SPACE_PERSONAL_ULID, SPACE_WORK_DEFAULT_ACCENT, SPACE_WORK_ULID,
};

/// The Loro peer that made the seeded spaces' genesis changes, and nothing else.
#[cfg(test)]
const SEEDED_GENESIS_PEER: PeerID = 0x5EED_5EED_0000_7457;

/// A seeded space's block as its genesis leaves it.
pub struct SeededGenesis {
    pub block_id: &'static str,
    pub name: &'static str,
    pub accent: &'static str,
    bytes: &'static [u8],
}

/// Personal and Work, as [`crate::spaces`] seeds them in SQL.
pub const SEEDED_GENESES: [SeededGenesis; 2] = [
    SeededGenesis {
        block_id: SPACE_PERSONAL_ULID,
        name: "Personal",
        accent: SPACE_PERSONAL_DEFAULT_ACCENT,
        bytes: include_bytes!("seeded/personal.loro"),
    },
    SeededGenesis {
        block_id: SPACE_WORK_ULID,
        name: "Work",
        accent: SPACE_WORK_DEFAULT_ACCENT,
        bytes: include_bytes!("seeded/work.loro"),
    },
];

impl LoroEngine {
    /// Import `genesis` unless this doc already holds its block. `true` when
    /// it imported.
    pub fn import_seeded_genesis(&mut self, genesis: &SeededGenesis) -> Result<bool, AppError> {
        if self.contains_block(genesis.block_id) {
            return Ok(false);
        }
        self.import(genesis.bytes)?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The change [`SeededGenesis::bytes`] holds, as this code would make it.
    fn make_genesis(g: &SeededGenesis) -> Vec<u8> {
        let mut e = LoroEngine::new();
        e.doc.set_peer_id(SEEDED_GENESIS_PEER).unwrap();
        e.apply_create_block_at(g.block_id, "page", g.name, None, 0)
            .unwrap();
        e.put_property(g.block_id, "is_space", &PropertyValue::Str("true".into()))
            .unwrap();
        e.put_property(
            g.block_id,
            "accent_color",
            &PropertyValue::Str(g.accent.into()),
        )
        .unwrap();
        e.doc.commit();
        e.doc.export(ExportMode::all_updates()).unwrap()
    }

    fn imported(bytes: &[u8]) -> LoroDoc {
        let doc = LoroDoc::new();
        doc.import(bytes).unwrap();
        doc
    }

    /// The committed bytes are frozen (module doc). This fails when the engine
    /// would now make a different change, which is fine: keep the bytes. Set
    /// `AGARIC_WRITE_SEEDED_GENESIS=1` only to make a genesis for a new seeded
    /// space.
    #[test]
    fn the_committed_geneses_hold_the_seeded_blocks_7457() {
        for g in &SEEDED_GENESES {
            if std::env::var_os("AGARIC_WRITE_SEEDED_GENESIS").is_some() {
                let file = if g.block_id == SPACE_PERSONAL_ULID {
                    "personal"
                } else {
                    "work"
                };
                let path = format!(
                    "{}/src/loro/engine/seeded/{file}.loro",
                    env!("CARGO_MANIFEST_DIR")
                );
                std::fs::write(path, make_genesis(g)).unwrap();
                continue;
            }
            let peers: Vec<PeerID> = imported(g.bytes).oplog_vv().keys().copied().collect();
            assert_eq!(
                peers,
                vec![SEEDED_GENESIS_PEER],
                "{}: the genesis holds ops of its own peer alone",
                g.name
            );
            let mut e = LoroEngine::new();
            assert!(e.import_seeded_genesis(g).unwrap());
            assert_eq!(
                e.read_block_content(g.block_id).unwrap().as_deref(),
                Some(g.name)
            );
            assert_eq!(
                e.read_all_properties_typed(g.block_id).unwrap(),
                vec![
                    (
                        "accent_color".to_owned(),
                        PropertyValue::Str(g.accent.into())
                    ),
                    ("is_space".to_owned(), PropertyValue::Str("true".into())),
                ],
                "{}: the genesis registers the space with its default colour",
                g.name
            );
            assert!(
                !e.import_seeded_genesis(g).unwrap(),
                "{}: a doc holding the block imports nothing",
                g.name
            );
        }
    }

    /// Two devices that each import a genesis into a doc of their own, then
    /// edit the block before they meet, hold one node with both edits after.
    #[test]
    fn two_devices_importing_one_genesis_share_one_block_7457() {
        let g = &SEEDED_GENESES[0];
        let mut a = LoroEngine::with_peer_id("device-A").unwrap();
        let mut b = LoroEngine::with_peer_id("device-B").unwrap();
        a.apply_create_block_at("PAGEA", "page", "a", None, 0)
            .unwrap();
        b.apply_create_block_at("PAGEB", "page", "b", None, 0)
            .unwrap();
        a.import_seeded_genesis(g).unwrap();
        b.import_seeded_genesis(g).unwrap();
        a.apply_edit_via_diff_splice(g.block_id, "Home").unwrap();
        b.apply_set_property(g.block_id, "accent_color", Some("accent-violet"))
            .unwrap();
        let from_a = a.export_snapshot().unwrap();
        let from_b = b.export_snapshot().unwrap();
        a.import(&from_b).unwrap();
        b.import(&from_a).unwrap();
        for (label, e) in [("A", &a), ("B", &b)] {
            let nodes = e
                .live_blocks_preorder()
                .iter()
                .filter(|id| id.as_str() == g.block_id)
                .count();
            assert_eq!(nodes, 1, "{label}: one node for the seeded block");
            assert_eq!(
                e.read_block_content(g.block_id).unwrap().as_deref(),
                Some("Home"),
                "{label}"
            );
            assert_eq!(
                e.read_property_typed(g.block_id, "accent_color").unwrap(),
                Some(PropertyValue::Str("accent-violet".into())),
                "{label}"
            );
        }
    }
}
