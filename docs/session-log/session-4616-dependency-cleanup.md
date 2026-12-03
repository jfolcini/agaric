# Session 4616 — Dependency cleanup from the direct-dependency audit

The maintainer read a read-only direct-dependency audit and asked for one PR with its removals and housekeeping. This session built it from `origin/main` d5860d1.

## What shipped

- **sha2 and insta.** `sha2` had no use in any `.rs` file. The `[package.metadata.cargo-machete] ignored` block hid it, and the block's other three entries are used, so the whole block went once `cargo machete` passed without it. `agaric-sync` declared `insta` with no snapshot assertion.
- **license-checker-rseidelsohn → `scripts/check-npm-licenses.mjs`.** The new script reads `npm query ':root .prod'` and runs in the same manual-stage hook slot with the same allow list. SPDX `OR` passes on any allowed branch, `AND` only when every branch is allowed. A missing or unparseable license is a violation, and so is an exception that matches no package. Two trap cases: `khroma` has no `license` field, and `pako` is `(MIT AND Zlib)`, which the old checker admitted by substring match although `Zlib` is not on the JS list. Both are named exceptions with reasons, and the list itself is unchanged. Dropping the package removed 99 dev packages, among them the tar 7 chain behind 20 of the 22 `.nsprc` waivers. The two minimatch waivers stay, since `npm audit` still reaches minimatch 10 through stryker, mocha and readdir-glob.
- **TipTap shims.** Removed seven one-line re-export packages and declared `@tiptap/extension-list` and `@tiptap/extensions`. The editor had imported `@tiptap/extension-list` while relying on npm's auto-installed peers. `History` is `UndoRedo`. `@tiptap/extension-code-block` moved to the stack's `^3.35.0`.
- **url 2.5.9** retires waiver RUSTSEC-2026-0592 in both lockfiles. In the fuzz lock, a targeted `--precise` bump also re-pointed `data-encoding-macro-internal`'s `syn >=1, <4` edge to syn 1, as in the main lock. No package version moved beyond url and form_urlencoded.
- **`engines.node` is now `^22.23.4 || ^24.22.1 || >=26.12.1`.** license-checker's `>=24` was the only thing excluding Node 22. The new range is exactly the tree's intersection: every package's `engines.node` admits it, and @wdio rejects 22.23.3. The maintainer chose to widen it. `pins.sh` now gives the nightly floor lane `node_floor=22.23.4`. On that Node, with the pinned npm 12.2.3 (which declares `^22.22.2`), an engine-strict `npm ci --dry-run`, `npm run typecheck`, the touched script tests and 389 vitest files (`src/editor`, `src/lib`) all passed. `pako` stays a named exception, and `Zlib` stays off the JS allow list (maintainer's call).
- **Pins: zizmor 1.33.1, cargo-deny 0.22.1.** cargo-deny 0.22 narrows the default `unmaintained` scope, so six waivers for transitive unmaintained crates failed as "advisory not encountered". `unmaintained = "all"` keeps the whole-graph view that the waiver list shares with OSV and Scorecard.

## Not done, and why

- **pin-project-lite.** 0.2.17 and 0.2.18 are yanked, and 0.2.19 was released on 2026-12-02, inside the 7-day release-age gate. cargo-deny only warns on yanked crates, so the lock stays on 0.2.17 until 0.2.19 clears the gate on 2026-12-09.
- **esbuild (D15).** `conformance_fuzz.rs` runs `node_modules/.bin/esbuild` and the bridge's header says to bundle with `npx esbuild`. It is a direct consumer and stays declared.

## Suites run

All green:

- `npm run typecheck` and `just check-fe`.
- Related vitest over the range: 89 files, 2702 tests. `src/editor`: 128 files, 4476 tests.
- The `@editor` Playwright specs on the mock: 785 passed. `just e2e-related` called for the whole lane because `package.json` changed, so that is CI's.
- `cargo fmt --check`, plus related nextest over the range: 8608 passed.
- `SQLX_OFFLINE=true cargo check --workspace --all-targets` and `cargo clippy --workspace --all-targets -- -D warnings`.
- `prek run --all-files` and `prek run --hook-stage manual --all-files`.
- `cargo deny check` with 0.22.1.
- `node --test` on `check-npm-licenses`, `npm-audit-retry` and `pins`.
- A local replay of `verify-lockfiles` (`--locked` and an offline re-resolve) on both lockfiles.

The new license test went red twice and was restored each time: once with `AND` evaluated as `OR`, once with the non-string-license check narrowed to `null`.

## D5: cargo-audit removed

The first builder's permission classifier refused the file deletions, so a second session added this to the same branch. `cargo deny check` fetches the live RustSec database (no `--disable-fetch`, no `db-path`) and runs under the same gating the `Cargo audit` step had: on a backend diff in `lint`, blocking when `DEPS_CHANGED`, advisory-only otherwise, and whole-tree nightly in the deep checks. It reports yanked crates too. `advisory-waiver-prune.yml` already read cargo deny's diagnostics; it only stopped committing `audit.toml`.

- Deleted `scripts/cargo-audit-guard.sh`, `src-tauri/.cargo/audit.toml`, the `cargo-audit` pin, the CI step and both installs, and the warn-only `cargo audit --no-fetch` in the pre-push verifier's Phase G.
- `scripts/sync-audit-from-deny.mjs` now writes only the three `osv-scanner.toml` files Scorecard reads; its hook is `osv-scanner-toml-in-sync`.
- `src-tauri/.cargo/audit.toml` left the classifier's lint-only list and its test case.
