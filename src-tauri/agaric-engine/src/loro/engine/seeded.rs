//! The seeded spaces' own blocks in the vault's doc.
//!
//! Every device mints Personal and Work under the same ULID, so a device that
//! created their tree nodes itself would hold a second node for the block
//! after its first merge. Instead each block comes from a fixed Loro change,
//! made once under [`SEEDED_GENESIS_PEER`] and committed as bytes: every
//! device imports the same change, so their docs share one node, and a rename
//! or recolour after it is an ordinary edit by the device that made it. The
//! change is for the document each space had before format 11, and is joined
//! as that document is ([`super::join`]), so a new vault and a converted one
//! share the nodes too.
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

#[cfg(test)]
impl SeededGenesis {
    pub(super) fn bytes(&self) -> &'static [u8] {
        self.bytes
    }
}

impl LoroEngine {
    /// Import `genesis` unless this doc already holds its block, naming the
    /// block `name`. `true` when it imported.
    ///
    /// A `name` other than the genesis's replaces the block's text container
    /// instead of editing it: two devices that each renamed the space before
    /// it had a doc would otherwise splice their names into one text
    /// ("HomeHome"). The containers race by last-writer-wins, so the docs
    /// converge on one device's name whole.
    pub fn import_seeded_genesis(
        &mut self,
        genesis: &SeededGenesis,
        name: &str,
    ) -> Result<bool, AppError> {
        if self.contains_block(genesis.block_id) {
            return Ok(false);
        }
        let doc = LoroDoc::new();
        doc.import(genesis.bytes)
            .map_err(|e| AppError::validation(format!("loro: seed {}: {e}", genesis.name)))?;
        self.join_space(genesis.block_id, &doc, &VersionVector::default())?;
        self.finish_join()?;
        if name != genesis.name {
            let meta = self.get_block_map(genesis.block_id, "seed name")?;
            let text: LoroText = meta
                .insert_container(FIELD_CONTENT, LoroText::new())
                .map_err(|e| AppError::validation(format!("loro: seed name: {e}")))?;
            text.insert(0, name)
                .map_err(|e| AppError::validation(format!("loro: seed name: {e}")))?;
            self.doc.commit();
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How [`SeededGenesis::bytes`] was made: write this for a new seeded
    /// space's genesis, never for an existing one.
    fn make_genesis(g: &SeededGenesis) -> Vec<u8> {
        let mut e = LoroEngine::new().of_one_space();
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

    /// The committed bytes hold the seeded block, from the genesis peer
    /// alone, and are what [`make_genesis`] makes. When the engine would now
    /// make a different change, keep the bytes (module doc) and change the
    /// recipe back.
    #[test]
    fn the_committed_geneses_hold_the_seeded_blocks_7457() {
        for g in &SEEDED_GENESES {
            let committed = imported(g.bytes);
            let peers: Vec<PeerID> = committed.oplog_vv().keys().copied().collect();
            assert_eq!(
                peers,
                vec![SEEDED_GENESIS_PEER],
                "{}: the genesis holds ops of its own peer alone",
                g.name
            );
            assert_eq!(
                committed.get_deep_value(),
                imported(&make_genesis(g)).get_deep_value(),
                "{}: the recipe makes the committed change",
                g.name
            );
            let mut e = LoroEngine::new();
            assert!(e.import_seeded_genesis(g, g.name).unwrap());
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
                !e.import_seeded_genesis(g, "Other").unwrap(),
                "{}: a doc holding the block imports nothing",
                g.name
            );
            assert_eq!(
                e.read_block_content(g.block_id).unwrap().as_deref(),
                Some(g.name)
            );
        }
    }

    /// One doc holds both seeded spaces, whichever came first.
    #[test]
    fn one_doc_holds_both_seeded_spaces_7901() {
        let mut e = LoroEngine::with_peer_id("device-A").unwrap();
        for g in &SEEDED_GENESES {
            assert!(e.import_seeded_genesis(g, g.name).unwrap(), "{}", g.name);
        }
        for g in &SEEDED_GENESES {
            assert_eq!(
                e.read_block_content(g.block_id).unwrap().as_deref(),
                Some(g.name)
            );
            assert_eq!(e.space_of(g.block_id).as_deref(), Some(g.block_id));
        }
    }

    /// Two devices that each named the space before it had a doc converge on
    /// one of the names whole, never a splice of both.
    #[test]
    fn two_devices_renaming_before_the_genesis_converge_on_one_name_7457() {
        let g = &SEEDED_GENESES[1];
        for (name_a, name_b) in [("Job", "Job"), ("Job", "Office")] {
            let mut a = LoroEngine::with_peer_id("device-A").unwrap();
            let mut b = LoroEngine::with_peer_id("device-B").unwrap();
            a.import_seeded_genesis(g, name_a).unwrap();
            b.import_seeded_genesis(g, name_b).unwrap();
            let from_a = a.export_snapshot().unwrap();
            let from_b = b.export_snapshot().unwrap();
            a.import(&from_b).unwrap();
            b.import(&from_a).unwrap();
            let merged_a = a.read_block_content(g.block_id).unwrap().unwrap();
            let merged_b = b.read_block_content(g.block_id).unwrap().unwrap();
            assert_eq!(merged_a, merged_b, "the devices converge");
            assert!(
                merged_a == name_a || merged_a == name_b,
                "one device's name whole, got {merged_a:?} from {name_a:?} and {name_b:?}"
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
        a.import_seeded_genesis(g, g.name).unwrap();
        b.import_seeded_genesis(g, g.name).unwrap();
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
