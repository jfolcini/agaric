# Session 5176 — a trashed tag stays on its block when a new tag takes its name

#7627 named this and left it, from reading the code: a block carries a tag; the tag goes to the Trash; a new tag of the same name is put on the same block; the first tag is restored. The device that did it shows both tags on the block, a device that synced shows only the new one.

## Shown on two devices

`spaces::trashed_tag_name_tests`, with the real commands on device A and pulls both ways. A restore is refused while a live tag holds the name, so the new tag is renamed before the first is restored. On `main`'s code: A shows `["soon", "urgent"]`, B shows `["soon"]`.

The cause: the engine keys a block's tags by the tag's name, and a trashed tag still answered to its name. Adding the new tag wrote over the trashed tag's entry. SQL on the device that wrote it is `INSERT OR IGNORE` and kept both rows; a device that syncs projects the engine's one entry.

## The rule

A tag in the Trash keeps its name key until a new tag takes the name on the same block. `apply_add_tag` then writes the trashed tag's entry under its id before it writes the name key, where it wrote over it before. Tags are read by value, so both devices hold both tags, which is what the writing device already showed. There was no choice to put to the maintainer: the other rule, SQL following the engine, would take the restored tag off the block on both.

The entry stays under the id after a restore: `rekey_stale_tag_entries` no longer moves an entry off a tag's own id (below). Nothing is deleted and nothing else on the block is touched. Two live tags of one name still share an entry (`same_name_distinct_tag_ids_coalesce_by_name`): that is the merge of two devices' `#project`, and it is unchanged.

Not repaired: a vault where this already happened. The engine there holds one entry; the integrity check compares the rows with the engine's entries (`engine.block_tags.row`), not run here against such a vault.

## The first rule was too wide

The first commit made `tag_map_key_for` answer the id for every tag in the Trash, so the re-key an add runs moved every trashed tag on the block off its name, whether or not a new tag wanted it. The independent review ran a randomized comparison of the two rules on two engines and found the cost: the re-key deletes the name key, and that delete can beat another device's add.

- A live tag lost: B's `#soon` is in the Trash and B adds another tag to the block; A, apart, puts its own `#soon` on it. After a sync A's tag is gone from both. `main` keeps it. Now `an_add_that_takes_no_trashed_tags_name_leaves_its_entry_alone`, seen red on the first commit (`T0Y` where `T0X` is expected).
- A removed tag back: a trashed tag re-keyed by an unrelated add on A, restored and removed from the block on B, returns after a sync.

The rule above writes one entry more and deletes none. The reviewer ran the comparison again on it (5 seeds of 1100 scripts): no script loses a live tag `main` keeps, and 13 keep one `main` lost. `a_restored_tag_takes_its_name_back_from_a_tag_trashed_since` pinned the move back to the name and went with the wide rule.

## A kept tag stays under its id

The second look found the same delete once more, in `main`'s re-key. With the first tag restored and the tag that took its name renamed, the next add on the block moved the restored tag from its id back under its name, and another device's removal of the renamed tag, which deletes that name key, took the restored tag with it and left the removed one. `main` wrote over the tag earlier in that sequence, so it was no regression, but it is the tag this fix promises to keep. The re-key now skips an entry keyed by its own tag id: no other tag can take that key, and reads are by value. `a_restored_tag_kept_under_its_id_is_not_moved_back_to_its_name`, red before the skip.

## Still possible

A tag removed from a block on one device comes back when another device, not yet told of the removal and still seeing the tag in the Trash on the block, adds a new tag of its name there: it writes the tag under its id, and the removal deleted a different key. `main` wrote over the tag, so the removal held by accident. Any rule that keeps the entry races an unsynced removal this way; it takes the brief's scenario on one device and that removal on the other before a sync. Left as it is.

## Reds

`just falsify` on the condition in `apply_add_tag`, then on the skip in the re-key:

- the condition made `false`, so a trashed holder is written over as before: `a_new_tag_under_a_trashed_tags_name_keeps_the_trashed_tag_on_the_block` (only the new tag is read), and in `agaric` `a_restored_tag_whose_name_a_newer_tag_took_shows_on_both_devices_7627`, `left: ["soon"]`, `right: ["soon", "urgent"]`, as on `main`;
- the condition made `true`, so a live holder is kept too: `same_name_distinct_tag_ids_coalesce_by_name` (both tags where one is expected);
- the skip removed: `a_restored_tag_kept_under_its_id_is_not_moved_back_to_its_name` ("the restored #urgent stays on the block").

A third condition, that the holder is another tag than the one added, survived its removal: a trashed tag added again to a block that carries it gets a second entry under its id, which no read shows. It was deleted.

## Mutation

`cargo mutants --workspace --in-place --in-diff` over the diff, in a throwaway worktree: 6 mutants, 5 caught, 1 unviable, none missed. It makes no mutant from the `matches!` in `apply_add_tag`; the two falsifications of that condition stand for it.

## Suites run

`cargo nextest run --workspace` on the branch merged with `main` (8973 passed, 19 skipped), `just clippy`, the pre-commit hooks over the changed files. `just e2e-related` picks the whole bridge and WebdriverIO lanes for an engine file, so those are the PR's CI run. No end-to-end spec is added: the fault needs two devices, which the Rust two-device test has and the bridge does not.
