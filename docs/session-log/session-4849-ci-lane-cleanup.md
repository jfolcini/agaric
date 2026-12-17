# Session 4849 — fewer CI jobs per PR and per week (#7457)

The maintainer approved four CI cost cuts in #7457.

- **`pr-overlap.yml`'s `merge-result` job is gone,** with its stop job and `scripts/pr-merge-result-check.sh`. Every lane of the PR's own CI already builds `refs/pull/N/merge`, and `merge-result` also ran only at push time, so it re-checked a merge CI had just tested. #6566 had kept it, but on a different question: whether the overlap comment changes merge decisions. `compute` and `post` still post the overlap table, and `pr-overlap-diverged.sh` stays because `compute` runs it. With nothing left to read them, `post`'s job outputs and `pr-file-overlap.mjs`'s `$GITHUB_OUTPUT` keys are gone too.
- **The weekly `full-suite-playwright` and `full-suite-nextest` legs are dropped.** Every `main` run takes `_validate.yml`'s full set (`detect-changes` passes an empty base): Playwright, bridge, nextest and doc-tests all run whole. `full-suite-prek` and `full-suite-frontend` stay, because they cover the whole-tree pre-push stage and the `engines.node` floor, which `main`'s runs do not.
- **`verify-lockfiles` is now a step of `lint`, and `cargo-coverage` is folded into `cargo-tests`.** The lock check installs the toolchain and runs before the toolchain composite. That composite's rust-cache step runs `cargo metadata`, which could rewrite the lock before the snapshot is taken. Inside `cargo-tests`, the coverage steps keep the default `success()` gate, so a red suite is never ratcheted, and `lcov` joins the job's apt list. `validate-all` drops both jobs from its `needs`, and their stop jobs are deleted.
- **`lint`'s node:test step runs every tracked `scripts/*.test.mjs`** except `check-bundle-budget.test.mjs`, which runs in `vitest-coverage`. Today the glob picks the same 32 files as the old hand list.

**Ran.**
- `prek run --files` passed over the changed files, actionlint and zizmor included. So did `prek run --hook-stage manual --files`.
- The new node:test command: 32 files, 332 tests, all passing.
- `classify-changes.test.ts`: 210 tests passed.
- `pr-file-overlap.mjs` was smoke-run on a fixture.

The Playwright, bridge and WebdriverIO lanes are left to CI. Their only edits are comments in `playwright.config.ts` and `nextest.toml`, but those files pick the whole lane.
