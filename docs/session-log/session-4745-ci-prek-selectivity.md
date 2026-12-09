# Session 4745 — CI and pre-push selectivity, issue #7370's top five

Issue #7370 audited a week of merged PRs for CI jobs and prek hooks that ran on work no changed file could reach. The maintainer approved its "Top five, both sides" as one PR: P1, P2, L2, L1 + P3, and P6 + L8. Main still takes the full set on every run; nothing here narrows it.

## What shipped

- **P1** (`scripts/classify-changes.sh`): the root lint configs (`.nsprc`, `osv-scanner.toml`, `.oxlintrc.json`, `.oxfmtrc.json`, `_typos.toml`), `.mcp.json`, `components.json` and `packaging/` are `ci`, no longer fail-closed. The Flathub metainfo also builds the Linux bundle (`fix-appimage-icons.sh` copies it). The `stryker.*.mjs` configs set `frontend` and run vitest alone. The same `ci` set went into `CI_PATH_RE`, whose self-test ratchets the two. `lint`'s npm-audit step also runs when `.nsprc` changed (`NSPRC_CHANGED`), so a waiver-only PR still audits. The issue's `|| DEPS_CHANGED` would also have run it, blocking, on every Cargo-only dependency PR; the bot's review caught that.
- **P2**: on a PR, `git diff base...head -- package.json package-lock.json` with no `@tauri-apps/` line means the npm manifests build no bundle. They still run the smoke lane, narrower than the issue asked: that lane is the only PR job running WebdriverIO, whose npm dependencies share the lockfile, and a nested one moves on a line naming neither package (#6264 bumped `@wdio/config`'s `glob`). The review caught it; the maintainer chose to keep it so (#7370). `--stdin` reads no patch and keeps the old answer, as does a failed diff. An `EVENT_NAME` guard was written and deleted: no non-PR event reaches that line with a diff.
- **P6 + L8**: `src-tauri/gen/android/` is `ci` plus `android`, no longer `backend`/`rust_tests`; the pre-push verify recognises it and runs no local suite.
- **L1 + P3**: Phase G and the PR's provenance step run only when an npm manifest moved. On `main` the step is unchanged.
- **L2, fixed rather than deleted**: `findWrapper` returned the first query-wrapping `macro_rules!` anywhere at HEAD (`live_tag_spaces!`), so `decide` answered `run` for every range. Now a wrapper's `macro_rules!` block and each call of it are spans like a query macro. Over the last 25 `main` commits touching Rust, the old gate ran all 25; the new one runs 10, each naming a path or a query span, and skips 15, none of which touched `.sqlx/`. Names come from HEAD only: a wrapper deleted in the range is a hunk inside its own old block.

## Falsification

Classifier (`npx vitest run src/__tests__/classify-changes.test.ts`): the root configs dropped from `ci_re` reddened the nine `alone is ci` cases and the metainfo case. The metainfo dropped from `desktop_re` reddened its case alone. The stryker branch disabled reddened the three stryker cases, and the `android_only_re` branch disabled reddened both gen/android cases. Ignoring `npm_inert` reddened the no-Tauri PR case, and so did letting it skip the smoke lane; forcing it on reddened the Tauri-bump case.

sqlx gate (`node --test scripts/lib/sqlx-query-range.test.mjs`): no wrapper names → the call edit skipped; no `macro_rules!` spans → the matcher edit skipped; every `macro_rules!` counted as a wrapper → the runtime macro's call edit ran. The last one survived until the test gained an `ancestors!` call.

The verify body has no harness, so L1 and L8 were shown by running it on a scratch one-commit range. A `gen/android` XML range under `origin/main`'s script failed closed into B, C2, C3, D and D2, and was killed at 120 s in the doc-test build. The new script ran A, A2 and C in 1.7 s with no Phase G. A `package.json` range ran Phase G.

## Replay

The issue's `collect.py` gathered the 163 PRs merged 2026-12-02..09. A new `replay.py` ran each PR's files through `origin/main`'s classifier and this branch's, with each proposal alone and all together. P2's verdict came from the PR's served patch, as in the issue's `analyze.py`. The skipped job runs were priced at the minutes they took: P1 472, P2 224, P6 55, together 751 of 12,234 gated job-min. The replay found no job the new classifier runs that the old did not. P3 skips 130 provenance steps (64.8 step-min). The figures and scripts are in the PR body.

## Checks run

`npx vitest run src/__tests__/classify-changes.test.ts` (183 pass), `node --test scripts/lib/sqlx-query-range.test.mjs` (12 pass), `npm run typecheck`, and the pre-commit and manual-stage hooks over the changed files. The verify `--self-test`'s dev.db-probe checks fail in this container on `origin/main` as well (node 22 prints an SQLite `ExperimentalWarning` into their output; `.nvmrc` pins 24). Its divergence ratchet and Phase E gate checks pass.
