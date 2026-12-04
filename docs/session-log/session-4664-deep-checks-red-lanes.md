# Session 4664 — the red lanes of a deep-checks run

A dispatched `scheduled-deep-checks.yml` run (47356868159) went red in four lanes. Three are fixed here:

- `bench-slo`: the `list_page_attachments` probe expected every seeded attachment on its first page. #7284 raised `PAGE_MODE_BLOCK_CAP` to 5,000, so the page holds 250 attachments, and a call capped at 100 returns 100. The probe now expects the first page to be full.
- `stale-pins`: Rust 1.100.0 → 1.100.1, with `rust-version` in each crate manifest.
- `full-suite-nextest (1)`: a real-backend canvas spec timed out in setup. The bridge's `reset` between tests ran the app's suspend-time `compact_when_due` on the vault it was about to delete, which compacts or waits for the background queue to drain, so the backlog a 5,001-block spec leaves landed in the next test's 60 s timeout. `reset` now calls `HeadlessApp::discard`, which closes the vault without compacting; `keep` still compacts the template. Run in one worker after the 5,001-block batch spec, the first canvas test took 27.0 s with the old `reset` and 2.7 s with the new one on a 16-core box, with the same busy-writer retries during the slow run as in CI's log.

The fourth, `mutants (agaric-engine, 1, 18)`, lost its runner after 46 minutes and left no log. Shards of that package took 30 to 57 minutes in the last full sweep, so its length is not a symptom.

Suites run: `prek` on the changed files.
