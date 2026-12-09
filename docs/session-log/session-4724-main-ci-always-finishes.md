# Session 4724 — `main` always finishes a run, and runs every test

The maintainer set three tiers of e2e: local runs the narrowest pick, PR CI a wider one, and `main` every test, as the safety net, so a `main` run must finish. In the week to 2026-12-09, `ci.yml`'s workflow-level `cancel-in-progress` cancelled 21 `main` runs after their tests had started, and one 20-hour gap left 8 merges untested.

## What shipped

- `ci.yml`: the workflow-level group is per ref on a PR and per run on `main`, so it cancels only PR runs. `main` ordering moved to job-level groups. `debounce` (the `ci-main-debounce` environment's 15-minute timer) sits in `ci-main-debounce` with `cancel-in-progress`, so a newer merge still cancels a run that has not started testing. `validate` sits in `ci-main-tests` without cancelling, so a run that started testing finishes and the next waits its turn; GitHub keeps only the newest waiting run, which covers every merge before it.
- The cap: a new `untested` job runs `scripts/ci-untested-merges.mjs`, which counts the merges no run has started testing (one per push run, back to the newest run with a `validate / …` job that ran). At `UNTESTED_MERGE_CAP` (5), `debounce-capped` replaces `debounce`: same group, so it still cancels an older debounce, and no environment. An API error counts as capped, so the run tests rather than waits.
- `ci.yml` calls `e2e-tauri-weekly.yml` on every `main` run that tests, after `validate` beside the bundle builds, so it adds no wall time and starts only once the run holds the queue. That workflow's own top-level group applies under the caller, so non-PR runs are now keyed by run id; keyed by ref, one `main` run's lane would cancel the previous one's.
- The nightly cron of the WebdriverIO lane is gone: `main` now runs it whole several times a day, so drift in the floating apt packages, WebKitGTK or the runner image shows on the next merge's run, and a day without merges has nothing to break. Its `WATCHED` entry in `scripts/check-workflow-liveness.mjs` went with it; the watchdog's `ci.yml` entry now covers the lane on `main`.
- `ci.yml`'s `e2e-tauri-apt-cache` job is deleted, with the `warm-only` input it alone used: `main`'s runs of the lane save the runtime `.deb` cache on a miss.
- `cache-prune` now keys on `validate` having run: with job-level cancels the run itself is no longer cancelled, so `!cancelled()` alone would have started a runner on every superseded run.
- Docs: `ci.yml`'s comments hold the rule; `.github/AGENTS.md`, the root `AGENTS.md` CI bullet (maintainer-approved), `docs/BUILD.md`, `docs/architecture/ci-and-tooling.md` and `e2e-tauri/AGENTS.md` point at it.

## Traps

- GitHub's docs do not say whether a job waiting on an environment's wait timer holds its job-level concurrency group. If it does not, a newer debounce cannot cancel an older one, and each merge's run tests 15 minutes after its merge, queued; nothing is cancelled after testing starts either way. The first `main` runs after the merge settle it.
- The jobs API names a called workflow's jobs `validate / <job>`, which is what the counter reads.

## Checks

- `node --test scripts/ci-untested-merges.test.mjs`: 5 tests. Dropping the `cancelled` exclusion failed "a run in its debounce, waiting its turn, or cut off before validate has not"; `count > cap` failed the cap test with `expected 5, actual 6`.
- The counter against live `main` runs: as run 12087 it counted 3 (12086 and 12085 were cancelled in their debounce, 12080 had started testing); as a run after 12087 it counted 1.
- `check-workflow-liveness.test.mjs` and `apt-install-action.test.mjs` pass; `assertWatchedSetMatchesDisk` passes on the tree.
- `prek run --files` and `prek run --hook-stage manual --files` over the changed files, actionlint and zizmor included, are clean.
