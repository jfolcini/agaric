# Session 5099 — The last of the seam's mutants

Third and last PR for #7587: `registry.rs`, `loro_apply.rs` and `loro_sync.rs`, which waited for #7586.

## What the survivors showed

The run was made as session 5095b describes: one build with every mutant behind a switch, then `cargo mutants` on what survived. Of 502 mutants 40 survived, none of them a bug. The tests now see what a user or another device would lose:

- **Imports.** A new space's page projected before the space's own block lands in no space. A tag or a ref whose target is in a space that syncs later never appears. An import that cannot save the blocks it kept from a peer's purge must fail and leave its slot for the next boot.
- **Moves and purges.** An undone move of a nested page leaves its old parent on it. A move or a repair ranks a group in another order than the doc's. A purge leaves its text in the search index.
- **Tags and warnings.** A tag removed on a page after it moved to another space comes back from the old space's doc. Creating a space makes App health warn that a change may not reach the other devices.
- **Edits.** An edit diffed against the row instead of the doc undoes a peer's text. A removed alias and a renamed or deleted attachment that stay in the doc come back.

`account_batch_survivors` looked each slot's declared version up in a list it was also given the keys of; it walks the list instead, and the lookup and its mutant are gone.

`the_tombstone_fan_out_skips_a_block_restored_since_its_projection_committed` failed about one run in fifty on a busy machine, which counted two harmless mutants as caught. The import could reach its fan-out before the test's restore had queued for the write lock. The test now queues both behind a held lock.

From the review of the second PR: `dispatch_restored` takes the cohort and the ancestors and joins them itself.

The review showed those two, which the first draft had accepted: "only repeats work" and "only a metric" were both false, and a counter is worth following to the view that shows it. What stays alive changes a log line, repeats work with the same result, or sits on an arm only a replay reaches. Each is in `mutation-accepted.tsv`.

## The weekly lane

The three files are in `examine_globs`, which completes the list in #7587. At about 62 s per engine mutant (session 5095b) a shard holds about 80 in its 90 minutes, so the engine goes from 18 shards to 22, of at most 72 mutants each. `agaric-sync` goes from 3 to 4, of 80 each, whose tests are shorter.

Ran: the engine and sync suites, the app tests for restore, undo and recovery, and clippy.

CI went red on two specs that raced the real backend. `e2e/checkbox-typing.spec.ts`: it read a block from the backend before the block's
create had landed, and a poll whose read throws fails at once. The read now answers `missing` until then.
`e2e/pages-reopen.spec.ts` counted the list calls of a return to Pages while the write's `blocks:changed`
was still on its way, and its arrival rightly started a second one. The return now waits for the backend
to settle. With the materializer 100 ms slower the old spec failed 2 times of 5, the new one 0 of 25.
