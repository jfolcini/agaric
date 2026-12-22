# Session 4898 — A vault from 0.4.0 or older is refused, and the pre-update backup is whole or absent

Opening a vault last opened by Agaric 0.4.0 or older with a current build ran every migration. 0073, 0080, 0085 and 0089 each `DROP TABLE blocks` with foreign keys on, which empties `block_properties`, `block_tags` and `attachments`. 0.5.0 replayed them from the op log after its migrations (`recover_derived_state_from_op_log`); no later build does, so the vault came up with every page filed under Personal, as ops that sync.

`init_pools` now refuses a vault whose newest applied migration is below 0089, before the backup, the pool or a migration touches it, and the boot failure dialog shows why: open it once with 0.5.0, then update. The bound is 0089, not 0085: a vault a stopped 0.5.0 update left at 0085 to 0088 still has 0089's `DROP` ahead of it. Checked with the real migration files: a property, a tag and an attachment seeded at 0088 are gone after 0089.

What 0.5.0 does: its replay reads every device's ops, so a vault synced on 0.1.19 or older comes back too, and its spaces with it. It has no `remove_tag` arm, so a removed tag is on its block again. `docs/TROUBLESHOOTING.md` § 8 says so, with aliases, unsaved drafts and compacted history.

0.5.0 itself stops on migration 0062 when the vault holds a `block_properties` row with every value NULL (a ref whose target was purged, vaults from 0.1.22 or older). Reproduced at 0047 and 0061; after deleting those rows 0062 to 0089 run. No build of ours runs before 0.5.0 does, so the fix is the `sqlite3` line in TROUBLESHOOTING.

On Android nothing shows and there is no way back: an older APK does not install over a newer one, and uninstalling deletes the vault. A paired phone pairs again.

The pre-update backup:

- It is written as the daily snapshot is: skipped when the disk has less free space than the vault, written to `notes.db.pre-migration.partial`, flushed, then renamed. The two share `has_room_for_a_copy` and `write_whole_or_nothing` in `db/pool.rs`. A half copy a killed launch left is removed before the disk is measured: it is the size of the vault, and on a disk with room for one copy it was the reason the next launch took none. The daily snapshot measures first, as on `main`; there the cost is one day's snapshot, not an update with no backup.
- Nothing is pruned after a backup that was not taken. Before, a failed backup still deleted the oldest good one.
- Its name carries the schema the update leads to, `notes.db.pre-migration-<time>-to-<schema>`, and pruning keeps the first backup of that update and the newest two others. Before, three failed starts after an update pushed out the one backup the version before could open.

Migration 0099 added `op_log.is_replicated` with every row local. A vault synced on 0.1.19 or older holds its peers' ops in `op_log`, so boot replay refused it on every start ("op_log spans 2 devices", #412) and never set the saved-rows marker. `heal_and_replay` now flags other devices' rows as replicated first, through the op-log bypass. Trade-off: History cannot revert those rows, as for any replicated op. Only a log whose local rows span more than one device is touched: a data folder copied to make a new device (`docs/features/sync.md`) holds one identity's ops, none of them this device's, and flagging them left the replay nothing to walk where it had replayed them all before. agaric-reviewer's note pointed at that folder. Two recovery tests used a two-device log to make the replay abort; they now lose the apply cursor instead.

The missing-`blocks` refusal in `db/recovery/blocks_table.rs` names 1.0.10 for a vault below 0089. A vault that old is now refused before that check runs, so the text is not reached; the file is unchanged.

`upgrade_walk_tests.rs` walks the schemas releases ended at. 0047, 0061, 0071, 0082, 0085 and 0088 are refused with the file byte for byte unchanged and their backups untouched. 0089, 0102 and 0121 are booted as the app boots and every user table is compared column by column. The old vault is the released 1.0.12 fixture copied into a database migrated to that level. Trap: its engine snapshot is still 1.0.12's, so it knows a `url` definition the schema before 0120 cannot hold, and the walk expects that one disagreement by name. Boot appends a `set_property_def` for each definition the engine lacks; the walk counts them.

No accepted vault runs 0089 any more, so nothing can show its column copy wrong. The walk went red with `value_text` and `value_date` swapped in 0133's copy instead.

Red first, on the unchanged code: a vault at 0047 booted; a backup that could not be written pruned three good ones; boot over a two-device log aborted with #412.

Falsified with `just falsify`, eleven mutations, each red on its predicted assertion: the 0133 swap, the bound at 0085, the refusal after the backup, pruning after a skipped backup, each of the three partial-file removals, the leftover half copy kept until after the disk is measured, `set_ignore_missing`, the newest backup of the update kept in place of the first, and the flag set on this device's own ops. Two survived their first run. `a_disk_with_less_room_than_the_vault_takes_no_backup_and_prunes_none` called `take_backup` and never reached the prune, so `backup_given_free_space` now takes the reading of the free space, as the daily snapshot's seam takes the figure. `a_partial_backup_left_by_a_killed_launch_is_replaced` passed with the leftover in place, because `VACUUM INTO` refused it and the raw-copy fallback wrote over it; it now asserts the backup holds a table that is only in the `-wal`.

Not falsified: the failed-migration test pins sqlx's one transaction per migration, which no line of ours decides. The flush before the rename has no test.

`cargo mutants --in-place --in-diff` over the changed lines, in a throwaway worktree, one package at a time with that package's tests: 49 mutants, 43 caught, 6 unviable, none missed, none timed out, so `mutation-accepted.tsv` is unchanged. `agaric` 44 (39 caught, 5 unviable), `agaric-sync` 3 (2 caught, 1 unviable), `agaric-store` 2 caught. Trap: at about four minutes a mutant the app crate's run outlasts a two-hour background task, so it was finished in a second pass, and the function the review fix changed was run again on the final code. Four of the unviable ones are the whole-body replacements of `applied_migrations`, which do not compile, so only the falsifications of the bound cover its result.

Suites: the whole workspace (8601 passed) before the last small moves; after them the pre-push verify's related tests (4176 passed), and on the merge of `main` the tests of the changed areas (309 passed) and clippy.

The table-ownership guard refused the `UPDATE op_log` in `agaric-sync`, so it lives in `agaric-store/src/op_log/bypass.rs` beside `prune`, with its own test there: a mutant runs only its package's tests.
