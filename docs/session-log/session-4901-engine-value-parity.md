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
- **A search `prop:key=2026-03-04`** compares `value_date` for a value shaped like a day, so it no longer finds a date under an undeclared key on the device that wrote it, as it never did on the others. Not changed: reported to the orchestrator.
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
- 5: `a_date_under_a_key_with_no_definition_projects_as_text` red before the change; the page fallback removed → red on the `CREATED` row; the built-in exclusion removed from the repair → 3 rows moved, not 2.
- 6: the forward skipped → both `sweep_*_renamed_key` tests.
- 4, 7 (app crate, `-p agaric -p agaric-tests`): the list clause removed → `rename_refuses_a_name_a_list_holds`; `as_date` back in `admissible_rows` → `each_property_row_drift_is_reported_by_column_and_value_6206`; an artefact name swapped → `the_task_columns_written_behind_the_engine_are_reported`, `each_attachment_field_behind_the_engine_is_reported`.
- 8: both vitest files red before the change; the two mock changes shown red against `conformance.test.ts` and `property-def-ops.test.ts`.

## Mutation

cargo-mutants 27.1.0, `--in-place --in-diff` over the branch's Rust diff, in a throwaway worktree with `examine_globs` lifted.

- `agaric-engine` (its own tests): 31 mutants, 23 caught, 7 unviable, 1 missed: `==` to `!=` on the ref-list test in `project_property_row`. `a_list_under_a_ref_key_keeps_only_the_targets_with_a_row` now kills it (shown with `falsify.mjs`).
- `agaric` (`--test-package agaric --test-package agaric-tests`): see the PR body; the run was still going at the first commit.
- SQL text is outside cargo-mutants' reach; the `falsify.mjs` runs above cover the changed statements.

## Suites run

`cargo nextest run --workspace` (8607 passed, 19 skipped), `cargo test --doc --workspace`, `just clippy`, `npm run typecheck`, `npx oxlint`, `npx vitest run src/lib/tauri-mock` and the touched frontend tests, `prek run` over the changed files. Not run locally: Playwright (the mock changed, so the pick is the whole lane, CI's), WebdriverIO, the bench binary (`property_def_bench` seeds days as text now).
