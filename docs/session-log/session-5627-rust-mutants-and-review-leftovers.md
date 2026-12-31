# Session 5627 — Rust mutants, and the Rust leftovers of the last reviews

Kills the mutants that a complete run on `main` (a0895271cb, Actions run 52893199401) left alive in the Rust packages, and clears what the reviews of #8214 and #8216 left in Rust.

The run's only mutants nobody had looked at were those of `OpPayload::property_key`. The others were in `mutation-accepted.tsv` already, as equivalent or as a log line's. Most of them sat in code that nothing needed, so that code is gone, and their entries with it:

- Disaster recovery (`db/recovery/engine.rs`) had two passes that gave back the tags and refs the foreign-key guard drops for a block projected later. Since the vault is one document (#7901), only a space's own block is projected before the blocks it can point at. The spaces are now projected once more at the end, and both passes are gone, with their error arms: a tag or property map that does not read has already skipped its block, which arms the retry. The counts of blocks were for the log alone; each skipped block has its own line.
- `Repair::label` was a second spelling of the variant's name, for the log. The log prints the variant.
- The agenda oracle's backward window ends today instead of yesterday: the forward window holds today too, and the result is a set, so `- 1` changed nothing.
- `resolve_changed_page_ids` counted its rounds for a warning only.
- `project_add_page_alias_to_sql` asked first who holds the alias. One upsert does it: it respells the page's own row and leaves another page's alone. The warning for the second case went: a replay or a merge that meets it leaves the row as it should be.
- The timer of an op apply lives in `agaric-observability`, beside the histogram it fills and the test that reads it; that test now checks the milliseconds.
- `rebuild_index` sorts the two copies of a block instead of comparing them: `<` and `<=` are the same, as two nodes never tie.
- The log line for an attachment name made safe on a reprojection is gone. The name is still made safe, which its test reads, and the op's own apply still logs it.
- `own_placement` takes the latest of a list, where it compared each with the best so far.
- `DELTA_COMPACTION_BYTES` is written out. It is a tuning value: a test of it would only repeat it.

Killed by a test: the key an undo's notice names (`OpPayload::property_key`), and the log line that names the dangling edge after a foreign-key failure on a sync import, SQLite's own error naming no row.

Review leftovers:

- A tag prefix has one shape, `like_test`'s. `resolve_tag_prefix_leaves` had four more copies of its query, kept because `LIKE … ESCAPE` was said not to use the name index. It does: `prefix_leaf_probes_the_name_index` reads the plan.
- `delete_space_docs` checks in SQL again that the vault has its own document, and the test of that is back. Its one caller never calls it without one today; what it deletes would be the only copy.
- The mirror's held folders are a set. The merge's `ImportCtx` says `folder: false`: nothing a merge runs reads it.
- Two test messages named the group without a value `none`; its key is `""`.
- Clippy for `x86_64-pc-windows-gnu` passes on the app's library: the `unnested_or_patterns` hit was gone since #8214, and `serve_pipe` was over the line limit, so making its next pipe is a function of its own (`next_pipe`). No lane lints Windows; `apt-get install gcc-mingw-w64-x86-64` and `rustup target add` are enough to run it here.

More leftovers, from a recheck of the last day's reviews:

- Searching the Trash folds each line once, and compares the time of deletion as the column gives it.
- The text of `BatchTooLarge` spoke of undo, but reads are refused with it too: it now says that it is too much at once, in each language.
- A meeting's summary text with no block to put it above is an error, where it was dropped. No path gives one today, so no test does.
- Struck: `query_block_guard` stays a function of its own, as inlining it breaks the line limit. The walk up the Trash keeps its bound of 100, which stops a parent chain that loops.
- Struck: a window maximized on a screen of one scale and restored on another can have the wrong size (#8196). Giving it the kept size at its first `Resized` was tried and taken out: a window that opens maximized and is then tiled to half the screen would lose the tile. Telling the two apart needs the scale kept beside the size, a change of `window-start.json`.
- Struck: a move undone after a blank line above its old place was tidied away lands one line too low. Putting that right needs to know where each line removed since had stood and which of them the same undo brings back, and `compute_reverse_batch` works out every inverse before one is applied; both undo kernels, the mock and a fixture would change for one line's place.

Shown red first with `just falsify`, each by the assertion meant:

- `recovery_keeps_the_tag_and_the_ref_of_a_spaces_own_block`: the second pass over the spaces taken out, `(None, None)` for the tag and the ref.
- `db::recovery` with `complete &=` as `|=`, then as `^=`: the retry stays unarmed after a skipped block, then is armed after a clean rebuild.
- `a_foreign_key_failure_logs_the_dangling_edge_and_no_other_failure_does_4083`: the foreign-key check negated, then removed.
- `only_a_set_and_a_delete_of_a_property_name_it`: a wrong key, then the delete arm removed.
- `prefix_leaf_probes_the_name_index`: `+tc.name`, which keeps SQLite off the index, 0 probes of 3.
- `list_tags_by_prefix_escapes_percent_in_prefix`: a pattern that contains instead of starts.
- `the_documents_of_the_spaces_go_once_the_vault_has_its_own_7967`: the `EXISTS` taken out, 2 documents deleted from a vault that has nothing else.
- `page_alias_projection_keeps_the_first_claim_and_respells_its_own`: the upsert as `DO NOTHING`, then without its `WHERE`.
- `record_before_register_does_not_pin_noop_meter`: `+ 1000.0` for `* 1000.0`, then nothing recorded.
- Ten twin tests of `agaric-engine`: the kept copy and the other swapped in `rebuild_index`.
