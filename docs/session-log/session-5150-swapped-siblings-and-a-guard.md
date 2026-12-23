# Session 5150 — Siblings swapped before #7559, and a guard that never fired

Two review notes on merged PRs.

**Swapped siblings (#7559).** #7559 stopped a purge from leaving a gap in its siblings' `position`, the gap an import's dense rank could collide with. A pair already swapped stayed swapped: a purge now ranks its groups again in the *stored* order, a boot replay ranks only the groups its ops touch, and `rebuild_derived_state_inner` rebuilds caches and never writes `blocks`. The integrity check named both blocks after a boot and after a rebuild. Gaps from old purges stayed too, so the next import over one could still swap a pair.

`repair::sibling_order` gives every block its engine's rank at boot, once, behind an `app_settings` marker like the hydration's. SQL only and no op, because the engine already holds the order every device agrees on. It writes ranks and not just places, which closes the gaps as well. A block ranks only from the doc of its own SQL space and under the parent SQL has, because a page two devices moved between spaces sits in both docs.

**`ToolCompletionGuard` (#7573).** Removed with its test. Its `Drop` emitted a tool call's activity entry when the connection future was dropped mid-call. rmcp runs each handler in a detached task, so dropping the connection drops nothing of the call, and a panic aborts the release build, so nothing reached that `Drop`. The test dropped the dispatch future by hand, which no caller does. `disconnect_signal_drops_after_grace_period_when_call_hangs` now shows the real thing: the call outlives its connection and its entry reaches the feed.

**Reds.**
- `cargo nextest run -p agaric --lib -E 'test(boot_gives_swapped)'` with the repair taken out of the boot: the pair stays swapped, so `main`'s boot does not heal it. A scratch call of `rebuild_derived_state_inner` before the boot left it swapped too.
- `just falsify` on the `UPDATE` of `sibling_order.rs`: without the space condition a block takes its rank in the wrong doc; without the parent condition a block SQL has under another parent is ranked. Both redden `only_the_doc_of_a_blocks_own_group_ranks_it`.
- `cargo mutants --in-diff`, engine and app crate: 38 mutants, 36 caught, 2 that do not compile.

**Suites run.** Workspace clippy and `just test-be-related` over the range: 6983 tests run: 6983 passed. The bridge and WebdriverIO lanes are picked whole, so CI runs them.
