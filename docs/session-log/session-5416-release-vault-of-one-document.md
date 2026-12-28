# Session 5416 — The release vault holds one document

`scripts/release.sh 1.1.1` stopped at its vault step, with nothing bumped, tagged or pushed. The generator asserted two saved engine snapshots, one for each space; since #7961 a vault has one document. Nothing runs the generator between releases, and the step stops the release as it is meant to.

A vault written by `main` also showed what the release commit would have broken:

- `the_released_vault_becomes_one_document_7901` had nothing to convert in it. 1.1.0's `notes.db.gz` stays in `spaces-vault/` for this test and for the one that rebuilds lost blocks from the documents of the spaces. A vault that skips 1.1.1 is converted by a later release.
- With the new vault no test would have seen the conversion missing from the app's start, so the test goes through `boot` now. Without the call in `recover_and_bootstrap` it fails.
- `upgrade_walk_tests` opens the vault too, and the script ran `upgrade_vault_tests` alone. It runs both now, as does `test-related-rust.sh`.

`release-vault-step.test.ts` pins the script's command and message; its red in CI was the one place this change had missed.

Every upgrade test passed on the vault of 1.1.0 and on one written by this commit.
