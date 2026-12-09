# Session 4761 — PR CI runs the e2e specs picked for the diff

Issue #7340, part E. Session 4749 built the coverage map and the local pick. This session was first briefed to shadow a wider PR-tier pick on PR CI and report what it would miss; that was built and reviewed, and then dropped when the maintainer decided on no shadow period: PR CI switches to the pick at once, `main` keeps running every spec, and PR CI logs what it skipped so a later audit can compare.

## What shipped

- `scripts/e2e-related.sh --pr-tier`: the wider pick. For a `src/` file the map holds, the specs that run it and the specs tagged with its areas; every spec on disk that the map does not hold yet; the changed specs; the whole lane where the local pick says so.
- `scripts/classify-changes.sh` computes that pick for the UI paths of a PR and emits it: `playwright_specs` (now the pick, where it was only a spec-only diff's changed specs), `playwright_shards`, `bridge_specs`, `bridge_shards`. The cap of twenty listed specs is gone, since a list is now dealt over shards.
- `scripts/playwright-shard.mjs` deals a given list of files, and `--legs` says how many of the three shards a pick needs, by its share of the lane's measured time. The bridge lane has no measured times, so its share is by count.
- `_validate.yml`: the `playwright` and `bridge-specs` matrices come from those outputs, and each shard runs its part of the pick. `detect-changes` installs Node, which the pick needs.
- The classifier's log (the `detect-changes` job) names the specs the pick left out.

## Decisions and traps

- **Only a list of specs narrows a lane.** The selector's whole-lane verdict, a pick of nothing, a spec named outside plain path characters, and a selector that fails all run the lane whole. The step sets "whole" before it asks and clears it only on a well-formed list.
- **The pick lives in the classifier,** so its fail-closed rules still decide: any path it runs Playwright for that is not a bundled `src/` or `public/` file (a config, the lockfile, the mock, shared test code, `_validate.yml`, an unrecognised path) keeps the lane whole, as before.
- **The string tables and the shortcut catalog run the lane whole.** `src/lib/i18n/` and `src/lib/keyboard-config*` are module-level data, which the map cannot record, read by every area: the accessible names specs select by and the chords they press. The reviewer showed a change to `sync.ts`'s strings missing a settings spec that asserts one of them, and a changed default chord missing eight of the nine specs that press it. The reviewer swept the other files the map lacks: types, barrels and small components with functions in mapped siblings, which still pick by area tag, as the tier is defined.
- **A Rust path keeps the whole bridge lane.** There is no map for Rust, and the area tags alone were too small on 12 of 24 frontend picks.
- **A stale map does not mean the whole lane, which departs from the maintainer's table.** `main` gained 12 specs in the hour the map took to rebuild, so "the map lacks a spec" is the normal state and every PR would run whole. A spec the map does not hold joins every pick instead; a map that cannot be read runs the lane whole. The maintainer agreed (recorded on the issue).
- **The three scripts the classifier picks with are routed to the suites** (`frontend_re`): its vitest file is the only test of `--legs` and `unknown`, and a change to them alone ran no vitest. A shard count that cannot be worked out runs the lane whole.
- **`detect-changes` needs a known Node.** On one that cannot run the scripts the classifier would run both lanes whole on every PR and say so only in its log.
- **The other caller of the classifier** (`e2e-tauri-weekly.yml`) reads only the smoke-lane outputs. It runs the pick too and ignores it.
- **The docs that said a running Playwright lane is whole unless the diff is only specs** (`docs/architecture/ci-and-tooling.md`, `docs/BUILD.md`) now say a PR runs the pick.
- **Dropped with the shadow period:** the report script, the JSON reporter and the two workflow steps. They are on no branch that merges.

## Measured on the last 80 merged PRs

The classifier before and after, over each PR's file list, both with #7380's routing:

| Mock lane | Before | After |
| --- | --- | --- |
| does not run | 20 | 20 |
| the whole lane, three shards | 58 | 45 |
| a list of 337 specs or more, three shards | 0 | 10 |
| a list of about 120 specs, two shards | 0 | 3 |
| a spec-only list, one shard | 2 | 2 |

The bridge lane ran on 65 of the 80; after, 53 run it whole, 9 run 157 or more of its 219 specs on three shards, and 3 run 39 to 66 specs on one shard. That is 3 of 176 mock shard-jobs and 6 of 195 bridge shard-jobs saved. The file-level map and the area tags are too coarse for more: 288 of the 1,077 mapped files run in every spec. A finer pick is what would change these numbers.

## Checks

- Red first, one mutation each, restored on exit. Classifier: the UI path sent to the whole lane; the fail-closed default flipped; the plain-name check removed; the Rust rule dropped from the bridge; the listed-spec intersection removed; the Playwright shard count ignored; the bridge shard count ignored; the skipped-spec log removed; each half of the data-module rule removed; the shard-count check removed; the three scripts taken back out of `frontend_re`. `playwright-shard.mjs`: the file-count bound and the time weighting. `--pr-tier`: the area union and the unknown specs.
- Edited assertions, each pinning behaviour this issue changes: the three whole-set constants in `classify-changes.test.ts` gained the three new outputs; "more than twenty changed specs run every shard" became "a long list of changed specs is still a list"; "a Playwright spec next to an app path runs every shard" was deleted, since a UI path no longer runs every shard by itself and the scratch-repository cases pin what it does; the bridge test's whole-lane example moved from `src/App.tsx`, whose verdict now comes from the generated map, to a mock path.
- An independent `review-branch` session reviewed the stacked diff, with a brief aimed at under-selection. Its six findings and the two of its second look were all taken: the string tables, and then the shortcut catalog; the unrouted scripts; a comment that said an empty shard runs nothing when it fails; the `--pr-tier` header still in shadow wording; two tests that passed only through the generated map; and the stale-map decision not yet on the issue, which is posted with the PR.
- The rewired job commands were run with `--list` for a pick and for the whole lane, on the mock and with the bridge project.
- `npx vitest run` on the two touched test files, `node --test` on the selector and map tests, `npm run typecheck`, oxlint, and `prek run --files` over the changed files with actionlint and zizmor on the workflow.
- Not run: the new matrices on CI before this PR's own run. This PR touches `_validate.yml`, so its own run takes every lane whole; the first PR after it with a narrowable diff is the first to run a pick.
