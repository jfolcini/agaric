# Session 5397 — Slow tests that waited for nothing, and Load more pressed during a refresh

The maintainer asked for the slow tests and the flakes to be fixed. The rule was that no test gets faster by checking less: each changed test was seen red on the fault it is for.

**Rust.** Most slow tests waited for something that was not their subject.

- Nine refusals past the op cap built 5,000 blocks to reach it. `with_lowered_cap` (`agaric_store::pagination`, test builds only) runs a future with a cap of six. It is a task-local, so a task the future spawns keeps the real cap. `batch_refuses_malformed_ops_5399` still holds the real one: it goes red when the cap is raised.
- The pairing tests sat out the five seconds the QR waits for a sync endpoint no daemon would publish. They publish one.
- Two catch-up tests waited five seconds for a responder that waits for the initiator to hang up. They hang up.
- The tray tests waited the ten seconds a page gets to save. The limit is now a value the plugin is built with; a test pins the ten.
- `conformance_fixtures_match_backend` was one test over every fixture. It is now a module of eight tests, so the documented filter still selects all of them.
- `mirror_round_trip` imported the whole corpus once per case for one generated page. Each of the three encodings now has one vault with eight generated pages.

**Vitest.** `theme-contrast` cut each theme out of `index.css` again for every pair of colours. Four page-mode tests seeded 5,001 blocks; they lower the cap through the hook `VITE_E2E` builds already have. The large component files (App, CommandPalette, PageHeader, PageBlockMenu, PageModeEditor) were profiled: their time is React rendering, with no shared cost to take out.

**Counts on random draws.** One stood three standard deviations from its bound, in `page-lists.per-key.test.ts`; its blocks are now drawn to leave their list. The others stand five or more away.

**Browser.** The Settings sweep of `mobile-overflow` measured the Data tab as its loading skeleton, so nothing in that tab could fail it. It waits for the panel now, and walks the tabs in one boot. `views-axe` was already one test per view and theme.

`e2e/spec-durations.json` is rebuilt from a whole run of the mock lane, and the three shards now hold equal test time. The old file was not why a shard of `main` takes 16 to 18 minutes: over seven runs every shard took 12 to 13 most of the time, and the slow one was not always the same, so it is the runner. No single test comes near the 60-second limit; the slowest took 12 seconds.

**Load more (sibling of #7958).** The linked and unlinked references, Trash, the projected agenda and the outgoing links dropped a change when *Load more* was pressed while the list was being read again. They use `useLoadMore`.

**Left slow, for what they do:**

- `large_batch_fanout_tests`: a batch must outgrow the background queue.
- `mirror_convergence` and `conformance_fuzz`: their time is the random scripts they replay.
- `repeat_lines_tests::hundreds_of_lines…`: that 900 lines fit the real cap is its subject.
- `BlockTree.scale-envelope`: a mount of 10,000 rows is what it measures.
- `CanvasView`, 5,001 cards: it holds that a read of more cards than one call may name is split.
- `query-text.property`: the time is its random queries.
- `emoji-picker`: its first test pays the import of the module.

**For after the one-document work**, which changes their files: the proptests of `spaces::`, the compaction test in `loro/snapshot.rs`, `a_loro_payload_*` in `transport/session.rs`, and the MCP grace-period test. That work rewrites the first two and does not touch the payload and grace-period tests themselves, so those stay as slow as they are.
