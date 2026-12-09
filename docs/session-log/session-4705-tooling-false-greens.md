# Session 4705 — four tools that reported green on a failure

Part of #7341, Tier 1: each item replaces a prose warning with a tool that now fails.

## What changed

- **nextest retries.** `profile.default` now has `retries = 0`, as `profile.ci` already did. The weekly `bench-perf-gates` lane passes no `--profile`, so its perf gates were retried in CI, and a local run could report a race as `FLAKY` and still pass.
- **Playwright server reuse** is opt-in with `PW_REUSE=1`. Before, a run attached to whatever already listened on `PW_PORT`, such as a stale `vite preview` from a dead agent or another worktree's bundle, and tested that bundle.
- **Unused `.sqlx` entries.** `scripts/clippy-sqlx-check.sh` fails on a committed entry that no query produces; it used to only warn. Today's tree has none: 823 generated, 823 committed.
  Pre-push Phase E fails on sqlx-cli's "potentially unused queries" warning, so it no longer passes what CI fails.
- **knip on e2e code.** knip now scans `e2e/` and `e2e-tauri/`:
  - `ui-review` and the `.e2e.ts` smoke specs are entries;
  - the 16 unused exports knip flags in `e2e-tauri/helpers.ts` are deleted, with the 10 exports and the locals only they used;
  - the "knip scans only `src/`" sentence is gone.

## Docs trimmed to match

- `e2e/AGENTS.md` and `e2e-tauri/AGENTS.md`;
- `src-tauri/tests/AGENTS.md` and `src-tauri/benches/AGENTS.md`;
- `pitfalls.md` and `codegen-and-sql.md` in batch-issues.

Each claim was checked against its enforcer before the prose went:
- the `bench-lane-coverage` hook and the smoke shards' lane-union check;
- `devdb_migration_gap`;
- `.oxfmtrc.json` ignoring TOML;
- the pinned nextest's `--no-tests` default.

## Red, then green

Each was shown failing as AGENTS.md § Acceptance is falsification describes:

- **nextest:** a scratch test fails on its first try and passes on its second. `retries = 1` reports `1 passed (1 flaky)`, exit 0. The new config fails it.
- **Playwright:** with a `vite preview` already on the port, the old config reused it silently. The new config fails with port in use, and passes with `PW_REUSE=1`.
- **sqlx:** a cache entry copied under a bogus hash. The old check warns with exit 0; the new one emits an `::error` naming the file and exits 1.
- **knip:** the old config was clean on the old `helpers.ts`, a false green. The new config finds 16 unused exports and exits 1.

## Checks

- `npm run typecheck`
- `npx knip`
- `bash scripts/clippy-sqlx-check.sh`
- `node --test scripts/e2e-related.test.mjs`
- `npx vitest run e2e-tauri`
- one Playwright spec on its own port
- `prek run --files` on the changed files
- shellcheck

## Left alone

`knip.json` is not in `classify-changes.sh`'s `frontend_re`, so a change to `knip.json` alone runs no knip in CI. Nothing broke because of it, so it stays as is.
