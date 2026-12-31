# Session 5624 — Rust mutants, and the Rust leftovers of the last reviews

Kills the mutants that a complete run on `main` (a0895271cb, Actions run 52893199401) left alive in the Rust packages, and clears what the reviews of #8214 and #8216 left in Rust.

Most of the mutants sat in code that nothing needed, so that code is gone rather than tested:

- Disaster recovery (`db/recovery/engine.rs`) had two passes that gave back the tags and refs the foreign-key guard drops for a block projected later. Since the vault is one document (#7901), only a space's own block is projected before the blocks it can point at. The spaces are now projected once more at the end, and both passes are gone, with their error arms: a tag or property map that does not read has already skipped its block, which arms the retry. The counts of blocks were for the log alone; each skipped block has its own line.
- `Repair::label` was a second spelling of the variant's name, for the log. The log prints the variant.
- The agenda oracle's backward window ends today instead of yesterday: the forward window holds today too, and the result is a set, so `- 1` changed nothing.
- `resolve_changed_page_ids` counted its rounds for a warning only.

Killed by a test: the key an undo's notice names (`OpPayload::property_key`), and the log line that names the dangling edge after a foreign-key failure on a sync import, SQLite's own error naming no row.

Review leftovers:

- A tag prefix has one shape, `like_test`'s. `resolve_tag_prefix_leaves` had four more copies of its query, kept because `LIKE … ESCAPE` was said not to use the name index. It does: `prefix_leaf_probes_the_name_index` reads the plan.
- `delete_space_docs` checks in SQL again that the vault has its own document, and the test of that is back. Its one caller never calls it without one today; what it deletes would be the only copy.
- The mirror's held folders are a set. The merge's `ImportCtx` says `folder: false`: nothing a merge runs reads it.
- Two test messages named the group without a value `none`; its key is `""`.
