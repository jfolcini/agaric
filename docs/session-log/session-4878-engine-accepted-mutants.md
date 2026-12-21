# Session 4878 — Kill the accepted mutants in reverse/ and loro/engine/

Group 7 of the sweep that empties `mutation-accepted.tsv`: the twelve Rust entries for `agaric-engine/src/reverse/{batch,attachment_ops}.rs` and `agaric-engine/src/loro/engine/{sync,tree,snapshot,mod}.rs`. All twelve lines are gone: one killed by a new test, one by reordering code so the mutant changes behaviour, ten by deleting or hoisting code that had no observable effect.

- `tree.rs` `ranked_slot` `<` to `<=`: killed by `legacy_slot_does_not_count_a_sibling_with_the_same_key`, which asks for the slot of a key a sibling already holds. Red under `node scripts/falsify.mjs` (left 2, right 1).
- `snapshot.rs` `reject_unknown_format_version` `>` to `>=`: the `v == supported` early return made the `>` arm unreachable at equality. Dropping it lets the fall-through accept the current version, so `>=` now rejects every snapshot this build writes (falsified: the convergence and attachment tests go red).
- `mod.rs` `init_sibling_ordering` to `()`: Loro's tree state starts as `GenerateFractionalIndex { jitter: 0 }` (`loro-internal` `TreeState::new`), so enabling it with jitter 0 changed nothing. Deleted with its constant; the jitter note moved to the struct docs, and `concurrent_reorder_converges` plus the ordering tests go red if a Loro bump changes the default.
- `sync.rs` `advance_base` `>` to `>=`: at equality both assign the same value. Now `max`. `declared_end_vv` `counter > 0`: loro's `set_last` removes a key whose end is `0`, so the filter never dropped anything; deleted, with `oplog_shortfall`'s `needed <= 0` skip, which `have < needed` already makes a no-op.
- `attachment_ops.rs` `!=` / `||`: they only gated a `tracing::debug!`. Deleted.
- `batch.rs` five `/` to `%`: a smaller chunk only issues more statements. The chunk sizes are now module `const`s, which cargo-mutants does not mutate, and a `const` assert replaces the prose that each stays under `SQLITE_MAX_COMPOUND_SELECT`.

Ran: `cargo nextest run -p agaric-engine` (all pass), and `cargo mutants --package agaric-engine --in-place` over the touched functions in a throwaway worktree.
