# Session 4749 — e2e specs picked by what they execute

Issue #7340, part C: `scripts/e2e-related.sh` picked Playwright specs by area tag and ran a pick only when it was six specs or fewer, so in practice it ran nothing. This session replaced the tag pick for `src/` files with a map of what each spec executes, and removed the cap. The brief assigned log 4707; `main` had passed it, so this is 4749.

## What shipped

- `e2e/coverage.ts` and a `coverage` auto fixture in `e2e/helpers.ts`: with `E2E_COVERAGE_DIR` set, each test records the `src/` files whose functions ran in its pages (Chromium V8 coverage, mapped through source maps with `node:module`'s `SourceMap`; `source-map-js` is only a transitive dependency, and knip refused the import). `vite.config.ts` emits source maps for that run only. Unset, the fixture does nothing.
- `scripts/e2e-coverage-map.mjs` folds a run into `e2e/coverage-map.json`: for each `src/` file, the positions of the specs that ran it, as ranges. `scripts/e2e-coverage-map.sh` (`just e2e-coverage-map`) runs the mock lane and the bridge lane with coverage and rebuilds the map; the weekly `e2e-coverage-map` lane of `scheduled-deep-checks.yml` does the same, uploads the map, and goes red when the committed one would miss a spec the new one picks.
- `scripts/e2e-related.sh` picks a `src/` file's Playwright specs from the map. A file every spec runs is the whole lane; a file the map lacks falls back to its area tags. The bridge pick is the listed specs among those. The WebdriverIO lane and Rust paths keep the tags.
- `MAX_RUN_SPECS` is gone. `--run` and `--run-bridge` run a pick whatever its size, after printing its spec count and, for the mock lane, its test minutes (`playwright-shard.mjs --minutes`). A lane picked whole is still left to CI. `E2E_DEFER_TO_CI=1` leaves any pick to CI.
- `classify-changes.sh` runs no Playwright for a diff of only `e2e/coverage-map.json`.

## Decisions and traps

- **A file counts as executed when one of its functions was called.** Module-level code runs with its chunk in every spec, so counting it would put every file in every spec. The cost: a file of constants or types is not in the map and falls back to tags, and a change to the module-level code of a file that also has functions picks only the specs that called those functions.
- **A spec that runs no `src/` file stays out of the map.** `horizontal-overflow-helper.spec.ts` tests a helper on a page of its own. With it in the spec list, no file was run by every spec, and the whole-lane verdict could never fire.
- **The mock lane alone is not enough.** It runs a `REAL_BACKEND_SPECS` spec only for its `@mock-only` tests, so the map needs the bridge lane's run too.
- **Some chunks have no source map** (re-export chunks), and `vite preview` answers the missing `.map` with the app shell. The fixture reads such a chunk as holding no `src/` code, and throws only when the app ran and nothing at all mapped to `src/`.
- **`src-tauri/src/commands/queries.rs` was left without an area.** The issue comment lists it as a substring miss. The file holds backlinks, tasks, status and search commands, so no single area fits; with none it picks the whole bridge and WebdriverIO lanes, which is the safe answer.
- **CI treats `src/test-setup.ts` as product code and the local pick skips it.** Left as is: the classifier over-selects on purpose and says so, and the local pick is the accurate one.
- **Root `AGENTS.md`:** two sentences named `MAX_RUN_SPECS` and the tag-only pick. The orchestrator relayed the maintainer's approval for those two sentences.

## Measured on the last 80 merged PRs

Old and new selector over each PR's file list (`pulls/<n>/files`), Playwright lane:

| Pick | Tags | Map |
| --- | --- | --- |
| nothing | 24 | 24 |
| 1 to 6 specs | 2 | 2 |
| 7 to 50 | 2 | 4 |
| 51 to 150 | 5 | 3 |
| 151 or more | 15 | 10 |
| the whole lane | 32 | 37 |

- The whole-lane share did not fall. Of the 37, 25 touch shared infrastructure (the mock, `e2e/` helpers, a config or lockfile), 9 touch a file every spec runs, and 3 only a file the map lacks with no area.
- 12 of the 24 PRs the tags gave a pick for got a larger one: the map shows specs running a changed file that its tags did not name. Nine narrowed, six of them sharply (316 to 13, 314 to 18, 390 to 62, 384 to 61, 106 to 13, 102 to 24).
- Local runs: the cap let 2 of these PRs run anything. Without it 19 run their pick, 8 of them at 340 specs or more.
- A file-level map narrows a focused change and not a broad one: 287 of the 1,077 mapped files run in every spec, another 166 in 300 or more of the 466, and 485 in fewer than 50.

## Checks

- The map came from one clean run of both lanes with coverage: 1,423 mock tests and 1,339 bridge tests passed, none failed. `main` then added 14 specs and changed 29; those 43 ran again on both lanes into the same coverage directory (171 and 160 tests passed) and the map was rebuilt.
- Two coverage runs of the same 12 specs recorded the same files: 5,832 spec-and-file pairs, no difference.
- Each new or changed test was shown red by one mutation of the code it covers, restored on exit: 10 in `e2e-related.sh`, 7 in `e2e-coverage-map.mjs`, one each in `classify-changes.sh` and `playwright-shard.mjs`.
- `node --test scripts/e2e-related.test.mjs`, the three touched vitest files, `npm run typecheck`, and the pre-commit and manual-stage hooks over the changed files.
- Not run: the weekly lane itself. Its script ran here end to end; the workflow job is checked by actionlint and zizmor only, and its first cron run is the test.
