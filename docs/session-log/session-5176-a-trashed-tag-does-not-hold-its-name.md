# Session 5176 — a trashed tag does not hold its name

#7627 named this and left it, from reading the code: a block carries a tag; the tag goes to the Trash; a new tag of the same name is put on the same block; the first tag is restored. The device that did it shows both tags on the block, a device that synced shows only the new one.

## Shown on two devices

`spaces::trashed_tag_name_tests`, with the real commands on device A and pulls both ways. A restore is refused while a live tag holds the name, so the new tag is renamed before the first is restored. On `main`'s code: A shows `["soon", "urgent"]`, B shows `["soon"]`.

The cause: the engine keys a block's tags by the tag's name, and a trashed tag still answered to its name. Adding the new tag wrote over the trashed tag's entry. SQL on the device that wrote it is `INSERT OR IGNORE` and kept both rows; a device that syncs projects the engine's one entry.

## The rule

A name key belongs to a live tag. `tag_map_key_for` answers the id for a tag in the Trash, as it already does for a tag whose block is not in the doc. The re-key that `apply_add_tag` runs first then moves the trashed tag's entry to its id, and the new tag takes the name. After a restore the next add on the block moves the entry back under the name.

Both devices now hold both entries, which is what the writing device already showed, so there was no choice to put to the maintainer: the other rule, SQL following the engine, would take the restored tag off the block on both.

Two live tags of one name still share an entry (`same_name_distinct_tag_ids_coalesce_by_name`): that is the merge of two devices' `#project`, and it is unchanged.

Not repaired: a vault where this already happened. The engine there holds one entry; the integrity check compares the rows with the engine's entries (`engine.block_tags.row`), not run here against such a vault.

## Reds

`just falsify` taking the Trash condition out of `tag_map_key_for`:

- `agaric-engine`: `a_new_tag_under_a_trashed_tags_name_keeps_the_trashed_tag_on_the_block` (only the new tag is read) and `a_restored_tag_takes_its_name_back_from_a_tag_trashed_since` (the trashed tag holds the name, the restored one is gone).
- `agaric`: `a_restored_tag_whose_name_a_newer_tag_took_shows_on_both_devices_7627`, `left: ["soon"]`, `right: ["soon", "urgent"]`, as on `main`.

## Mutation

`cargo mutants --workspace --in-place --in-diff` over the diff, in a throwaway worktree: 3 mutants, 2 caught, 1 unviable, none missed. It makes no mutant from the `matches!` that is the rule; the falsification above stands for it.

## Suites run

`cargo nextest run --workspace` (8949 passed, 19 skipped), `just clippy`, the pre-commit hooks over the changed files. `just e2e-related` picks the whole bridge and WebdriverIO lanes for an engine file, so those are the PR's CI run. No end-to-end spec is added: the fault needs two devices, which the Rust two-device test has and the bridge does not.
