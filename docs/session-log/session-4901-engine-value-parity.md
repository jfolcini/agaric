# Session 4901 — SQL and the Loro engine holding different values

Nine findings from a read of the code, none reproduced, each to start from a failing test. No issue: the brief came from the orchestrator and the evidence is in the PR body.

## What shipped

1. `project_property_row` deletes the row before its guarded insert, so a ref whose target has no row leaves no earlier value behind.
2. `rekey_stale_tag_entries` works out every move, deletes the old keys, then inserts, and skips a move only when the target key's holder really has that name.
3. A key rename beside SQL (`apply_rename_property_key_shown`) writes over a value SQL does not show. `visible_holders` moved to `loro::projection`, where the apply reads it too.
4. `refuse_unrenamable_option` counts a name held inside a list.
5. A date under a key with no definition, and a ref under a key not declared a ref, is stored as text, at the projection, so every write path gets it. Rows written before are moved at boot (`repair::as_text`), in SQL alone, and the agenda is rebuilt when a date moved. `create_property_def` takes a `date` over a key whose texts are all days and a `ref` over one whose texts are all ids of blocks of the space; the definition's apply already moves them. `admissible_rows` admits only `value_text` under a key that types neither. A ref's id is held to a select's options. Recurrence reads `repeat-origin`, a built-in text key it writes a ref under, from `value_text`.
6. A parked `set_property` or `delete_property` is applied under the key and option its value lives under now (`forwarded_property_op`), and is retired when a later write under that key already won.
7. The integrity check compares a definition's `multiple` and `description`, and reports a block the engine holds deleted and SQL shows live.
8. `attachment_blobs.*` and `spaces.row` are their own group in the integrity report, with no rebuild button.
9. In-crate tests for `project_rename_property_key_to_sql`, `reproject_attachments_from_engine` and `project_property_value_writes`.

## Decisions and traps

- **Where the date becomes text.** At `project_property_row`, not in each command: the op keeps `value_date`, and commands, MCP, import, undo and the retry sweep all pass through the one projection. The declared type is looked up through the block's page when its own `space_id` is not stamped yet (a block created in the same transaction), as `resolve_block_space` does. Without that a declared date written by `create_blocks_batch` would have landed as text; the projection test's `CREATED` row and the batch test pin it.
- **Existing rows.** No migration: one idempotent `UPDATE` at boot. A user who relied on an undeclared date showing in the agenda loses it there until the key is declared a date, which is the maintainer's decision as the orchestrator relayed it.
- **Declaring a date over text.** The orchestrator's answer to my question: accept when every text parses as a day, keep the refusal otherwise, `date` only. Nothing new converts: `retype_moves_str_values` already re-types from the engine on the device that wrote the definition and on every device that imports it, and undo of the definition returns the rows to text.
- **Refs.** The maintainer's answer, relayed by the orchestrator after the first push: text everywhere for refs too, under a key with no definition or one declared `text` or `select`. The projection writes the id as text under any key not declared a ref, which is where a reprojection puts it under every type. What these values stop doing, on the device that wrote them as on every other already: showing by title and opening on a click in the property panel, matching a ref filter, exporting as `[[Title]]`, and being deleted with their target. `blocked_by` has no built-in definition, so the "Blocked by" indicator and the completion warning read it only where the space declares it a ref; `e2e/touch-reachable-info.spec.ts` now declares it. A ref a select with options already held becomes a text outside the options, which Settings lists among the values that don't fit.
- **A search `prop:key=2026-03-04`** compared `value_date` for a value shaped like a day, so it stopped finding a date under an undeclared key on the device that wrote it. The orchestrator asked for the fix here: equality on a day reads `value_date` or `value_text` in `compile_property_eq`, the compiler search, the Pages filter and the advanced query share. Ordered comparisons, the References panel's own compiler (`backlink/projection.rs::prop_cmp`) and the query commands' (`commands/queries.rs`) are left on `value_date`, on the orchestrator's decision: a single day matched there while a range stays date-only would be half a fix. The docs say what stops and where to declare the key.
- **`blocked_by`** has no definition and four frontend readers that need `value_ref`. The reviewer's second look asked for the readers to take an id held as text, or a recorded decision; the orchestrator chose to leave them and document it. An existing test pins that a plain-text `blocked_by` shows nothing, so the reader change would have had to tell an id from other text.
- **The merge with `main` after #7578.** That PR added three queries that find a repeating task's series by `repeat-origin`, reading `value_ref` (`series_origin`, `series_has_open_task_on`, `next_occurrences`), and their twins in the mock. `repeat-origin` is a built-in `text` key, so here its id is text: the merge points all five at `value_text`, and #7578's two fixtures were re-authored. `git checkout --theirs` on a conflicted file drops the branch's other edits in it; resolve the hunk, not the file.
- **The merge with `main` after #7577.** Its restore refuses a reverse that would write a reference to a block purged since, and its test wrote that reference under a key with no definition. There the id is text now, needs no block, and the restore brings it back, so `a_restore_skips_a_reference_to_a_block_purged_since` declares its key a ref.
- **A merge of `main` can bring a new test that writes a ref or a date under a key with no definition.** #7582 added one to `e2e/touch-reachable-info.spec.ts` beside the test this branch had already fixed; the file merged cleanly, the Rust and vitest suites passed, and the PR's Playwright lane went red on it. After a merge, grep the incoming diff for `value_ref` and `value_date` writes and run the mock specs it touches.
- **The liveness arm** reads the node's own register. A register on the delete seed alone, with the cascade in SQL and not yet mirrored, reports the seed's children through the arm that already existed, not the new one; `a_block_deleted_in_the_engine_and_live_in_sql_is_reported` pins both. The whole workspace suite, which runs the oracle after real deletes, restores, imports and the reproject proptest, stayed clean.
- **Not changed, from finding 2:** a trashed tag and a new tag with the same name on one block are one entry in the engine and two rows in SQL. The device that wrote them keeps both rows; a device that syncs gets the one entry, so after the trashed tag is restored the block carries it on the first device and not on the second.
- **Known limit of 6:** a key merge that wrote nothing for the block leaves no write to follow, so the parked op applies under the key as logged.
- **Tests that asserted the old behaviour** now declare their key a date, or use a built-in date key where the block is in no space (a block in no space sees only the built-ins). Seven conformance fixtures were re-authored: three pin the text, and the four query fixtures gained a `create_property_def` so their date filters still have dates to match.
- **The fixes for 1, 2, 3 and 6 were written before their tests had been seen red.** Each was then shown red with `scripts/falsify.mjs` against the old behaviour, on the assertion predicted; 4, 5, 7 and 8 the same way or red before the change.

## Reds

`node scripts/falsify.mjs <file> <old> <new> -- cargo nextest run -p agaric-engine -E '<test>'`, each caught on its assertion:

- 1: the `DELETE` made a no-op → `project_set_property_dangling_value_ref_is_row_absent_no_fk_787`, "the value it replaces gone", 1 row not 0.
- 2: the skip back to "target key present" → `a_rename_chain_then_old_name_reuse_keeps_every_tag`, two tags not three.
- 3: `Some(shown)` to `None` → `a_rename_beside_sql_writes_over_a_value_sql_does_not_show` and `a_key_rename_moves_the_same_blocks_in_the_engine_and_sql`.
- 5, dates: `a_date_under_a_key_with_no_definition_projects_as_text` red before the change; the page fallback removed → red on the `CREATED` row; the built-in exclusion removed from the repair's date statement → one row too many moved.
- 5, refs: `a_ref_under_a_key_not_declared_a_ref_projects_as_text` and `validate_property_value_select_holds_a_ref_to_its_options` red before the change; the repair's `value_type = 'ref'` widened to any type → `only_a_date_or_ref_its_key_does_not_type_moves`, `note` still a ref; the space clause out of `texts_are_blocks` → `a_ref_under_an_undeclared_key_is_text_until_the_key_is_declared_a_ref`, the other space's id accepted; the recurrence read back on `value_ref` → `recurrence_preserves_repeat_origin_across_chain`.
- 6: the forward skipped → both `sweep_*_renamed_key` tests.
- 4, 7 (app crate, `-p agaric -p agaric-tests`): the list clause removed → `rename_refuses_a_name_a_list_holds`; `as_date` or `as_ref` back in `admissible_rows` → `each_property_row_drift_is_reported_by_column_and_value_6206`; an artefact name swapped → `the_task_columns_written_behind_the_engine_are_reported`, `each_attachment_field_behind_the_engine_is_reported`.
- 8: both vitest files red before the change.
- Mock: `conformance.test.ts` red on each change before its mirror (the list refusal, the text date, the select refusal of an id, `property_def_over_held_values` before `retypeKey`); the undo's `retypeKey` and the ref branch of `storedPropertyFields` removed → the same file, on the value's type.
- Search: `prop_filter_on_a_day_matches_it_held_as_text_too` with the `value_text` arm off → only the date row found; the mock's twin off → the fixture's Pages query for the text day empty.
- The merge: each of the three series queries put back on `value_ref` → #7578's own tests (`a_task_done_again_keeps_its_open_next_occurrence`, `an_open_next_occurrence_is_the_one_made_from_the_task`, `the_first_task_of_a_series_counts_as_its_occurrence` among them); each mock twin → the `recurrence_cancel_*` fixtures.
- End to end, on the bridge: `e2e/due-date-agenda.spec.ts` with the projection put back to `value_date` → "Expected: 0, Received: 1" Review counts; `e2e/search-filters.spec.ts` "prop: with a day keeps the block holding it as text" with the `value_text` arm off → no result.

## Review

An independent session reviewed the first commit and re-ran the reds and the gates. Its findings, all fixed here:

- Two `template-utils` tests were red: they wrote a date and a ref under undeclared keys and expected typed copies. They now declare the keys, as their Rust twins do. `PageModeEditor`'s ref-chip test needed the same once refs followed.
- The mock's `create_property_def` did not re-type the values a key already held, so a day stayed text after a `date` definition. It now does, on create and on undo (`retypeKey`), pinned by the fixture `property_def_over_held_values`.
- No end-to-end spec for the change: the bridge test above.
- The MCP `set_property` description did not say a date or a ref is held as text under a key that does not type it.
- This log lacked the app crate's mutation counts and the related frontend run.

Its second look, at the ref commit: the `blocked_by` readers (decided above), and two notes. The `text` and `select` arms of `unfit_values`' `CASE` still count a `value_ref`, which no row can hold now; left, because the `CASE` is the SQL twin of `declared_type_admits_shape`, which a test pins against what a write admits, and a write still admits a ref there. A ref a select with options held becomes a value that doesn't fit: in the PR body.

Its third look, at the search fix: nothing found; it re-ran the reds and the gates.

The reviewer bot's note on the PR, and the first look's before it: a parked `value_date` op replayed after its key went from date to text landed in `value_date`, where a reprojection holds text. Fixed after the PR opened: the projection keeps a date in `value_date` only under a key declared a date or a date and time, as it keeps a ref only under a key declared a ref (`a_date_under_a_key_with_no_definition_projects_as_text`, its `was` row red under the old rule).

Noted by the reviewer at the first look and left, no reachable failure shown: a forwarded parked op writes over a value the block already held under the new key, which only a peer can produce since `refuse_taken_key` refuses the local rename.

## Mutation

cargo-mutants over the branch's Rust diff (`--in-diff`), in a throwaway worktree: 83 mutants, 68 caught, 15 unviable, none missed, none timed out. Nothing added to `mutation-accepted.tsv`.

- `agaric-engine`, against its own tests: 42 mutants, 32 caught, 10 unviable. Six of them are #7578's series functions, in the diff since the merge pointed their queries at `value_text`.
- `agaric`, the oracle, the boot repair and the MCP tool, against the crate's tests: 18 mutants, 14 caught, 4 unviable.
- `agaric`, `commands/properties.rs` and `property_options.rs`, against `agaric-tests`: 22 mutants, 22 caught.
- `agaric-store`: one mutant, unviable. cargo-mutants makes none from a `matches!` or an SQL string, so the `value_text` arm of `compile_property_eq` rests on its falsification, which reddens four tests, two of them in the crate.

The app and store runs were on the head before the last merge of `main`; of this diff's Rust, that merge changed only `recurrence/compute.rs`, mutated again after it. A run of the whole app crate does not fit a two-hour background task here (about five minutes a mutant), so it went by file and by `--shard`.

Frontend, where Stryker has no module for the file: eight hand mutants of the integrity report's records group (`scripts/falsify.mjs` against its two test files). Seven caught; the eighth, the group's detail text swapped for the engine group's, survived until `IntegrityCheckSection.test.tsx` asserted the text.

## Suites run

On the final merge with `main` (through #7583 and #7629): `cargo nextest run --workspace` (8770 passed, 19 skipped), `just clippy`, `just gen-sqlx`, `npm run typecheck`, and vitest over the mock, `src/lib/__tests__` and the settings components (7760 passed). On the merge before it, through #7581: the whole of vitest (29,467 passed, 1 expected fail, 68 skipped), `npx oxlint`, `cargo test --doc --workspace` one merge earlier still. On the bridge, on the first merge: `task-repeat-cancel`, `search-filters` and `due-date-agenda` (35 passed); before it, `rename-invalidation` and `property-ref-boolean-chips`. Not run: the whole Playwright, bridge and WebdriverIO lanes, which `just e2e-related` picks whole for this diff, so the PR's CI run is their check.
