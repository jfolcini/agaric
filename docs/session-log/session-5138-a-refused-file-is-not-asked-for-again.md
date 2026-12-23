# Session 5138 — a refused file is not asked of that peer again

An audit of the PRs merged since 2026-12-16 named this in #7570 and left it: a peer whose copy of an attachment is damaged was asked for the file at every sync, sent it in full, and had it thrown away.

The receiver decides what it asks for, so no message changed. `sync_files::RefusedOffers` holds, per peer, the attachments whose offer this device refused for their size or hash, with the size and hash of the row at the time. `send_file_request` leaves those out. `SyncScheduler` keeps one record per peer under the peer's lock key, so the dialling and the answering side of a pair share it.

It is asked again when the file could have become right:

- from **another peer**, whose record is its own;
- once the attachment's **row changes** size or hash, which a record made against the old row no longer matches;
- after a **restart**: the record is memory only.

Only the peer's copy being wrong is remembered: an offer of other bytes than the row's, an offered size the row does not have, bytes that fail the offered hash. A file this device failed to store itself (no row, a temp file that would not open or rename) is asked for again at the next sync, as before.

Not covered: the peer's copy repaired while this app keeps running, with the row unchanged. This device then asks that peer again only after a restart. The peer cannot say its copy changed without a message for it, and a timer was not asked for.

## Decisions

- The record rides on `SyncOrchestrator` to the dialler's file phase (`with_refused_offers`), so `run_sync_session` keeps its signature and its callers.
- It does not hang on the peer's lock: `gc_unused_peer_locks` drops idle locks hourly.
- `RefusedOffers::holds` reads the row again instead of carrying size and hash on `MissingAttachment`, which would have pushed `find_missing_attachments` past clippy's line limit.
- The existing file-phase tests call three wrappers at the top of `sync_files_tests.rs` that pass a fresh record, so none of their call sites or assertions changed.

## Reds

On `main`'s code with only the new tests present, `cargo nextest run -p agaric-sync -E 'test(refused_file_7570)'`: `a_file_refused_by_the_dialler_is_not_asked_for_again` and `a_file_refused_by_the_answerer_is_not_asked_for_again` fail with `left: [1, 1]`, `right: [1, 0]`, the file counted in the second session's file phase too. `a_file_refused_from_one_peer_is_still_asked_of_another` passes there and guards the other direction.

With `just falsify`, each caught by the test named:

| Broken | Red |
|---|---|
| a refusal of other bytes is not remembered | `a_refused_file_is_not_asked_of_that_peer_again_and_is_asked_of_another` |
| a refusal for the size is not remembered | same |
| a refusal for the hash is not remembered | same, and both daemon tests |
| every failure to store is remembered | `a_file_this_device_failed_to_store_is_asked_for_again` |
| the request is not filtered | the three above |
| `holds` ignores the hash, or the size | `a_refused_file_is_asked_for_again_once_its_row_changes` |
| one record for every peer | `a_file_refused_from_one_peer_is_still_asked_of_another` |
| the answerer gets a fresh record | the answerer test |
| the dialler's orchestrator is not given the record | the dialler test |

## Mutation

`cargo mutants --workspace --in-place --in-diff`, in a throwaway worktree, with `-f` naming the five changed files (the config's `examine_globs` leave them out): 84 mutants, 19 caught, 60 unviable, 5 timed out, none missed. The five that timed out each replace the whole of `send_file_request` or `request_and_receive_files`, so no `FileRequest` is sent and both ends of the test's session wait on each other: a hang where the others fail. 58 of the unviable are `RefusedOffers::rows`, whose guard has no constructor to swap in. `with_refused_offers` was unviable too; the falsification of the dialler's record covers it.

## Review

An independent session reviewed the first commit, reproduced the reds on `main`'s code and two of the falsifications, and re-ran the gates. One finding, not blocking, fixed: the answering side keyed its record on the endpoint id's string where the lock beside it and the dialling side call `peer_lock_key`. The two were equal; both call the function now, so the two roles share a record by construction. A test of the two roles sharing one was not added: the test harness gives a device a different endpoint for each role.

## Suites run

`cargo nextest run --workspace` (8906 passed, 19 skipped), `just clippy`, the pre-commit hooks over the changed files. Not run here: the real-binary sync specs in `e2e-tauri/`, which the PR's `e2e-tauri-gate` runs.
