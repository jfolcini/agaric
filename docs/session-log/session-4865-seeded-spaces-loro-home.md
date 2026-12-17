# Session 4865 — Personal and Work get a block in their own doc

Step one of retiring the op-log replay in `db/recovery/` (#7457). The replay stayed because Personal and Work were in no Loro doc: every device mints them under one ULID, so a device that created their tree nodes itself would hold two nodes for the block after its first merge. Javier chose to give them a Loro home over a targeted op-log read.

**Shape.** Each seeded block comes from a fixed Loro change made once under a reserved peer (`SEEDED_GENESIS_PEER`) and committed as bytes (`agaric-engine/src/loro/engine/seeded/*.loro`). Every device imports the same change, so their docs share one node; a rename or recolour after it is the editing device's own op. `give_seeded_spaces_their_doc` imports it at boot (before the first bootstrap's accent ops, and on every boot for vaults bootstrapped earlier) and writes a name or colour the device changed before the block had a doc on top. The name replaces the block's text container rather than splicing into it: the reviewer caught that two devices that had both renamed Work to "Job" would otherwise merge to "JobJob"; the container slot is last-writer-wins, so the docs converge on one device's name whole (`two_devices_renaming_before_the_genesis_converge_on_one_name_7457`, red as "JobJob" with a splice). No new root, op, migration or format bump: a 1.0.10 peer projects the block as it does a user space's (#4775). The bytes are frozen: a different change under the same peer and counters would make docs disagree.

Prototyped first on loro 1.20 in a scratch crate: two docs with their own content each import the genesis, one renames, one recolours, and after a merge both hold one node with both edits; the generation is byte-deterministic.

**Side effect fixed.** A rename or recolour of Personal or Work never reached peers: the block was absent from its doc, so the edit took `EngineMissingTarget`. The fallback counter's exemption for the two ids went with it.

**Red.** `cargo nextest run -p agaric --lib -E 'test(7457)'` with `import_seeded_genesis` skipped: both new `spaces::tests` go red on the picker row (`the rename and the recolour must both reach every device`, `Work's own name and colour must survive and travel`). Skipping only the name or only the colour carry-over reddens the second.

**Ran.** `cargo nextest run --workspace`: one failure from this change, the MCP `get_page` snapshot, whose page now ranks second among its space's roots after the space block, as a user space's pages already do; and one flake, `a_reset_stays_within_its_budget` under load (#7513), green three times alone. `cargo test -p agaric-engine --lib seeded`, `just clippy`, `just gen-sqlx`.

The recovery rewrite (project each doc's space block first, delete the replay) is the next PR.
