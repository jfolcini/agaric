# Session 4760 — the rest of #7370: per-job lane keys and per-file hooks

Issue #7370's top five shipped in #7380 (session 4745). The maintainer asked for the rest as one PR: P4, P5, P7 and L3–L11. L12, moving oxlint to pre-push, was declined; oxlint stays at pre-commit. L8 (`unrec_android`) shipped in #7380.

## What shipped

- **P4**: a new classifier output, `rust_build`, for a backend path a build compiles: neither test-only nor lint-only. `mcp-tests` and the bridge key on it, and `validate-all` takes `mcp-tests`' skip rule from it. A Rust test-only change runs cargo-tests and cargo-coverage alone. A mock change still reaches the bridge through the Playwright lane. `bridge-specs`' changed-specs-only mode keys on it too: a test-only Rust change never reaches the bridge bin. One existing assertion changed: `sync_daemon/tests.rs` ran the bridge, and now does not.
- **P5**: `verify-lockfiles` runs on `backend` alone. `_validate.yml` already sets every lane, `backend` included, for itself.
- **P7**: the scripts and Rust files `frontend_re` routes for their vitest tests run vitest, not Playwright; the Rust ones still reach the bridge through `rust_build`. The scripts that pick a PR's specs since #7395 keep the Playwright lane (`pw_reads_re`): its three, plus this classifier and the area lib `e2e-related.sh` sources, by the same reasoning. The review bot found one script the Vite build reads: `vite.config.ts` imports `scripts/vendor-chunk-groups.ts`, and Playwright's web server serves that build. It joined `pw_reads_re`, with a case shown red first. A sweep of `scripts/` against the configs, `src/`, `e2e/` and `e2e-tauri/` found no other. `conformance/` is a named category: vitest, the Rust suites and Playwright, with no build and no smoke lane. Production Rust reads the fixtures only from `#[cfg(test)]` modules. The verify's `FE_PATH_RE` takes `conformance/` as frontend, instead of failing closed.
- **L3**: `typos` checks the files prek passes (`types = ["text"]`, `--force-exclude`). The repo walk skipped `.github/`, where it found seven false positives. Each was reworded rather than allow-listed: `msis`, "catch-alls", and a base64 fragment in a comment.
- **L4**: `rustfmt --edition 2024` on the passed files replaces `cargo fmt --all`; `cargo-fmt-check` is deleted. Per-file `rustfmt` agreed with `cargo fmt --all --check` everywhere except two fuzz targets, the fuzz crate being its own workspace. Both were formatted here.
- **L5**: knip takes a `files` pattern. `types = ["ts", "tsx"]` is an AND, so it never ran on any file.
- **L6**: `tsc` and `oxlint` also run on a tsconfig, `package-lock.json`, and (oxlint) `.oxlintrc.json`.
- **L7**: the skip list keeps `tsc` whenever `ci` is set, since `tsconfig.scripts-js.json` checks `scripts/**/*.mjs`.
- **L9**: Phase D2 and `cargo-doc-links` key on `RS_LIB_RE`, the library sources and the manifests.
- **L10**: `RS_SCRIPT_RE`, `HOOK_OWNER_RS_RE` and the test-file-naming arm of `HOOK_OWNER_TS_RE` are gone, with their self-test checks. `prek run unsafe-allowlist` and `prek run test-file-naming` on their own scripts both report "no files to check"; `axe-presence` reads its script and keeps its route.
- **L8 follow-up** (#7380's bot note): the verify reads `android_only_re` from the classifier instead of a copy. An unreadable pattern matches nothing, so such a path fails closed. Shown with the flags harness: the path runs no local suite, and with the classifier variable renamed it fails closed.
- **L11**: `tsc-root-files` runs on a TS file, a tsconfig or the guard instead of always. A deletion cannot create either violation it checks. Dropping a project means editing `tsconfig.json`, which triggers it.
- **From the independent review:**
  - A fixture-only push had stopped running Phase D's Rust conformance tests locally. `conformance/` now sets `HAS_RS` too. The flags harness on a fixture-only range: `HAS_RS=0` before, `1` after.
  - `mcp-tests` runs its stub smoke under nextest's `ci` profile, so `src-tauri/.config/nextest.toml` sets `rust_build`. Its case was red first.
  - Stale comments in `_validate.yml`, `e2e/AGENTS.md`, the classifier test and `src-tauri/Cargo.toml` are corrected.

## Red first and falsification

Classifier (`npx vitest run src/__tests__/classify-changes.test.ts`, 206 pass after the rebase): the new cases were red before the change. One mutation per run, each caught by the predicted cases:

- `rust_build` set on test-only paths reddened both test-only cases;
- the bridge keyed back on `rust_tests` reddened them too;
- `vitest_only_re` disabled reddened the three script cases and the parsed-Rust case;
- the conformance branch disabled reddened the fixture case;
- `rust_build` dropped from the `_validate.yml` lanes reddened those three cases;
- `rust_build` dropped from fail-closed reddened the unclassifiable case.

Hooks, each shown with one restoring mutation:

- L3: `msis` restored; the old walk passed it, the new hook failed on it.
- L4: a misformatted fuzz `use`; `cargo fmt --all --check` passed, the new hook rewrote it.
- L5: an unused export; the old filter skipped knip, the new one reported it.
- L6: an unknown `types` entry in `tsconfig.app.json`, and a `no-magic-numbers` rule in `.oxlintrc.json`. The old filters skipped `tsc` and `oxlint`; the new ones failed.
- L7: `--print-skip 0 0 0 1` listed `tsc` before and does not now.

The verify body has no harness. L9 and L10 were traced with a copy of it that exits after the change detection and prints its flags, on one-commit scratch ranges. A test-only `.rs` range left `HAS_RS_LIB=0`, so D2 skips. A `setup-dev-db.sh` range had set `HAS_RS=1` under #7380's script and sets nothing Rust now. A first attempt that ran the whole body with a fake `cargo` stopped at Phase D, which parses cargo's output.

## Replay

`replay3.py` reran the 163 PRs merged 2026-12-02..09 through the baseline classifier and this branch's, each proposal alone and together. Rebased onto #7395 and rerun against `main`'s classifier, it skips: P4 19 job-min, P5 14, P7 11, together 53. P7 was 76 against #7380's classifier: #7266, its Playwright saving, touched the picker scripts. No job runs that did not run before. The figures are in the PR body.

## Checks run

The two suites above, `node --test scripts/lib/sqlx-query-range.test.mjs`, `npm run typecheck`, and the pre-commit and manual hooks over the changed files. The verify `--self-test` fails only its dev.db probes in this container, on `origin/main` too (node 22 against `.nvmrc`'s 24).
