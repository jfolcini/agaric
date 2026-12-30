# Session 5538 — The documents of the spaces are deleted

#7967: since #7961 a vault converted to one document kept the documents its spaces had, for one release. 1.1.1 and 1.1.2 kept them, so head deletes them.

**Premise check.** Nothing reads them in a converted vault. `joined_for_recovery` reads them only when the vault has no `VAULT` row, which is a vault not converted yet. The stamps of all `loro_doc_state` rows are read together (`lowest_saved_watermark`, the snapshot pass), and the vault's own is always the lowest of them, so their going changes neither. One production start exists (`recover_and_bootstrap`), and it converts before it loads.

**Where the delete is.** Not in `convert_saved_docs`' early return, as the issue put it, but at the end of `recover_and_bootstrap` (`boot_vault::delete_space_docs`), for a start that did not convert. In the early return it would run before the vault's own document has been loaded: someone who goes from 1.1.0 straight to this version and whose second start cannot read that document would have lost the only other copy first. Where it is, a start deletes only after it has opened the vault from its one document, replayed and bootstrapped. It is best-effort like the other steps there: a failure is logged and the next start tries again.

**What it deletes.** `delete_space_docs` is one statement, so one transaction: the rows of `loro_doc_state` under another key than `VAULT`, and none unless the `VAULT` row exists. That condition is in the SQL because it is the issue's own ("a start that finds the vault's own document"), and the function is public. The issue also names `loro_doc_delta`. A converted vault has no such rows of a space: the conversion folds them into the snapshots in its transaction, or the replay boot before it deletes them, in 1.1.1 as at head. The two-device test counts them on 1.1.0's files, thirteen and seven before the first start and none after it, so there is no statement for them.

**Real files.** `tests/fixtures/spaces-vault/` gained 1.1.0's two-device pair (`late/`, from the tag; `peer.db.gz` has delta rows and no snapshot), its attachment, and `converted-by-1.1.1/`: 1.1.0's vault after the tag 1.1.1 started and closed it, built in a worktree (the README there has the program). Eight tests in `upgrade_vault_tests` (the last line below is two), each through `boot`:

- 1.1.0 straight to head: three documents after the first start, one after the second; every row of the user tables and the op log as after the first; the blocks equal what 1.1.1 made of the same vault; the attachment reads; an edit goes through the engine and a third start has it.
- Converted by 1.1.1: one document after the first start, blocks as 1.1.1 left them.
- The newest release's vault, which never had the others: its own document stays.
- Killed after the conversion's commit, before the vault was loaded: the next start has all of it and deletes.
- The delete broken off at the second row (a trigger): both rows stay, the vault opens, the start after deletes.
- Two devices of 1.1.0, each converted and then without the old documents before they meet: they sync, and a later edit crosses.
- A daily snapshot from between conversion and delete, and one 1.1.0 took, restored over a vault that has deleted them: the first deletes again at once, the second is converted at that start, keeps, and deletes at the next.

**Reds** (`just falsify`, the command `cargo nextest run -p agaric --no-fail-fast -E 'test(/^upgrade_vault_tests::/)'`):

- `if converted {` to `if true {` in `boot_vault.rs`, so no start deletes: seven of the eight new tests fail, all but the third, on `saved_docs == ["VAULT"]`.
- `delete_space_docs(pools, converted);` to `delete_space_docs(pools, false);` there, so the converting start deletes too: four fail on the three documents that start keeps.
- `space_id != ?1` to `space_id = ?1` in the DELETE: ten fail, the third new test among them (`left: []`).
- The `EXISTS` clause removed, with `-p agaric-engine -E 'test(/convert::tests::the_documents_of_the_spaces_go/)'`: `left: 2, right: 0`, a vault that is not converted lost both documents.

**Edited tests.** `two_upgraded_devices_keep_the_work_the_last_release_had_not_saved` keeps its assertions; they moved into `both_hold_the_late_work`, which the 1.1.0 pair runs too. No assertion changed.

**Ran.** `just clippy`; the pre-push verify, whose `cargo doc` caught a link in a module comment that does not resolve; `just test-be-related` (7380 passed: `agaric-engine` and every crate that depends on it); `just e2e-related` picks no Playwright spec and the whole Bridge and WebdriverIO lanes, which are CI's.

**Review.** A fresh reviewer re-ran the four reds, the gates and the related suite, traced every reader of the old rows and every path that could delete a vault's only documents, and found neither. Its one finding was three wrong counts in this file, corrected above before the pull request opened.
