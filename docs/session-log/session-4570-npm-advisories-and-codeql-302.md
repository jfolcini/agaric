# Session 4570 — npm advisories that turned main's lint red, and CodeQL 302

Main's `lint` job went red from `fd63538ad` on: the `npm-audit` hook found new advisories in dev-only tooling (cross-spawn, tar, minimatch, glob, ws), the same packages as the open Dependabot alerts. Lint's failure cancelled every other job, so the Dependabot PRs read as red too.

**Lockfile:** ws 8.21.0 → 8.23.0, minimatch 11.0.5 → 11.0.9 under `@wdio/cli`, and the `@wdio/config` copies of glob 14.0.4 and minimatch 11.0.5 dropped in favour of the root glob 14.0.6. `npm update` would not move that nested glob and `npm dedupe glob` churned hundreds of lock lines, so the stale nested entries were deleted and the lock re-resolved with `npm install --package-lock-only`.

**Waivers in `.nsprc`** (each note is the VEX impact statement):

- tar 7.5.23, 18 GHSAs: only license-checker-rseidelsohn pulls it, through its exact pin of `@npmcli/arborist` 9.6.0 (pacote 21 and node-gyp 12 want tar ^7). The checker calls only `arb.loadActual()`, which reads the installed tree and never fetches or extracts a tarball. GHSA-ph3c-p786-j4rp expires sooner, since its in-range fix (7.5.24) clears the 7-day release-age gate on 2026-12-03.
- minimatch 10.2.6, GHSA-c859-jr93-m5j4: no patched 10.x, and the latest stryker, mocha and archiver still ask for 10.x; no consumer calls `minimatch.escape()`. The existing GHSA-g3hv-75wg-m249 entry for the same chain moved from 2026-12-10 to 2026-12-31, or it would have reddened main again in a week.
- cross-spawn 7.0.6, GHSA-ghv9-86vm-4v8m: the fix, 7.1.0, is inside `min-release-age=7` until 2026-12-05. Windows-only; CI runs stryker and create-wdio on Linux only. The entry expires 2026-12-12, so the unused-waiver check deletes it once Dependabot's cross-spawn bump lands.

`osv-scanner.toml` is regenerated from `.nsprc` by `scripts/sync-audit-from-deny.mjs`.

**CodeQL 302** (js/useless-assignment-to-local): `e2e/properties-system.spec.ts`'s first `let panel` was never read; the later read is now a `const`.

Ran: `prek run npm-audit --hook-stage pre-push --all-files` and `audit-toml-in-sync` (pass), `node --test` on the sbom, npm-audit-retry and prune-advisory-waivers tests (23/23), `npm run typecheck`, and `e2e/properties-system.spec.ts` on the bridge (19 passed; it is a `REAL_BACKEND_SPECS` spec, so the mock lane selects none).
