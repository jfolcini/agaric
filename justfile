# Agaric task runner — a thin, discoverable façade over the canonical dev
# commands. Every recipe shells out to the real entry point (npm scripts,
# cargo, prek, scripts/*), so package.json and prek.toml stay the single
# source of truth and this file cannot silently drift from them.
#
# Nothing in the build, CI, or git hooks depends on `just`, except that
# `just gen-sqlx` is the only way to regenerate the sqlx cache (a bare
# `cargo sqlx prepare` prunes queries; AGENTS.md § Build Commands).
# `scripts/setup.sh` installs it; run `just` (or `just --list`) to see every
# recipe below, grouped by purpose.

# Show the recipe list (grouped) when `just` is run with no arguments.
default:
    @just --list

# Fail fast where `npm run` would start on an npm older than `engines.npm`:
# `npm run` is not engine-gated, only `npm install` / `npm ci` are. Every recipe
# that runs npm (directly, or through `cargo tauri`) depends on this; `setup`
# does not, because it is what upgrades npm.
[private]
_require-npm:
    @bash scripts/require-npm.sh >/dev/null

# --- Bootstrap -------------------------------------------------------------

# One-shot post-clone setup (npm ci, Playwright, .env, dev DB). Idempotent.
[group('bootstrap')]
setup:
    npm run setup

# Set up the Android dev env (SDK, Rust targets, spike_test AVD); `--check` previews, `--init-project` regenerates gen/android.
[group('bootstrap')]
setup-android *ARGS:
    bash scripts/setup-android.sh {{ARGS}}

# Provision / refresh the local sqlx offline-check dev DB (needed before pushing Rust).
[group('bootstrap')]
setup-db:
    bash scripts/setup-dev-db.sh

# Install the prek hook TOOLCHAIN (prek + every host binary the hooks call:
# cargo-deny, sqruff, typos, zizmor, taplo, lychee, shellcheck, …) and wire
# the git hooks (pre-commit, pre-push, commit-msg, …).
# Install the prek hook toolchain and wire the git hooks; best-effort, `just setup` already calls it.
[group('bootstrap')]
install-hooks:
    bash scripts/setup-hooks.sh

# --- Develop ---------------------------------------------------------------

# Run the desktop app in dev mode with hot reload (Rust + frontend).
[group('develop')]
dev: _require-npm
    cargo tauri dev

# Run the Android app in dev mode.
[group('develop')]
android: _require-npm
    npm run android:dev

# --- Test ------------------------------------------------------------------

# Run the full test suite: frontend (Vitest), backend (cargo nextest), and Rust doc-tests.
[group('test')]
test: test-fe test-be test-doc

# Frontend unit tests (Vitest, single run); extra args go to vitest, e.g. `just test-fe src/lib/foo.test.ts`.
[group('test')]
[positional-arguments]
test-fe *ARGS: _require-npm
    npm run test -- "$@"

# Frontend tests that import what your uncommitted work touches, plus the tests reading a changed fixture or bindings.ts; `--dry` previews, `--range main...HEAD` checks a branch.
[group('test')]
[positional-arguments]
test-fe-related *ARGS: _require-npm
    bash scripts/test-related-ts.sh --worktree "$@"

# `--workspace` (#3212): bare `cargo nextest run` from `src-tauri/` (a workspace
# ROOT that is also the `agaric` root package) resolves to the `agaric` package
# ONLY — it silently skips agaric-core/store/engine/sync/observability/diagnostics
# entirely (measured: 3359 vs 5446 tests, zero agaric-engine tests without this flag).
# Backend tests (cargo nextest --workspace); extra args go to nextest, e.g. `just test-be -E 'test(name)'`. Needs the sqlx dev DB — run `just setup-db` first.
[group('test')]
[positional-arguments]
test-be *ARGS:
    cd src-tauri && ../scripts/heavy-lock.sh cargo nextest run --workspace "$@"

# Backend tests of the crates your uncommitted work touches, and of every crate depending on them; `--dry` previews, `--range main...HEAD` checks a branch.
[group('test')]
[positional-arguments]
test-be-related *ARGS:
    scripts/heavy-lock.sh bash scripts/test-related-rust.sh --worktree "$@"

# The e2e specs your uncommitted work can affect, a `src/` file's by what they execute (e2e/coverage-map.json) and the rest by area tag: prints one command per lane (Playwright, Bridge, WebdriverIO); `--run` runs the Playwright pick on the mock and `--run-bridge` the Bridge pick on the real commands, after printing its size, or says "CI runs the whole lane" and runs nothing when it is the whole lane; `--range main...HEAD` adds a branch's commits.
[group('test')]
[positional-arguments]
e2e-related *ARGS:
    bash scripts/e2e-related.sh --worktree "$@"

# Show a test can fail: replace OLD (exactly once) with NEW in FILE, run the command after `--`, restore FILE whatever happens. Exit 0 when the command failed.
[group('test')]
[positional-arguments]
falsify file old new *CMD:
    node scripts/falsify.mjs "$@"

# Mutation-test the Rust your branch changed (origin/main...HEAD, committed), one package at a time in a throwaway worktree; `--range REVSPEC` first picks another diff, other args go to cargo-mutants (`--list` previews, `--shard 0/2` splits a long run).
[group('test')]
[positional-arguments]
mutants-diff *ARGS:
    bash scripts/mutants-diff.sh "$@"

# Rebuild e2e/coverage-map.json, which `just e2e-related` picks Playwright specs by: runs the whole mock lane and the whole bridge lane with coverage on, about two hours, then records the `src/` files each spec executed.
[group('test')]
e2e-coverage-map: _require-npm
    bash scripts/e2e-coverage-map.sh

# Shoot every view, state and component, on a phone and a desktop, in light and dark, and in the other themes, sizes and languages where they can differ, into ui-review-out/report/index.html; `--base origin/main` shoots that ref too and shows what changed (e2e/AGENTS.md § UI review tour).
[group('test')]
[positional-arguments]
ui-review *ARGS: _require-npm
    node scripts/ui-review.mjs "$@"

# Take the README's pictures again, into docs/screenshots/, or with `appimagehub` that listing's, or with `stores` the Snap Store's and the Microsoft Store's into ui-review-out/stores/; needs pngquant, and ffmpeg for the stores' demo (e2e/ui-review/pictures.ts).
[group('test')]
pictures KIND="readme": _require-npm
    node scripts/ui-review.mjs --pictures {{KIND}}

# Rust doc-tests, which nextest does not run. Needs the sqlx dev DB, same as `test-be`.
[group('test')]
test-doc:
    cd src-tauri && ../scripts/heavy-lock.sh cargo test --doc --workspace

# Reach for this after promoting a `debug_assert!` (#4638) or auditing arithmetic
# on a trust boundary (#4640): the dev profile keeps assertions the shipped binary
# drops, so only this run exercises what release executes. Why `[profile.release]`
# itself cannot run tests is on `[profile.release-test]` in src-tauri/Cargo.toml.
# Needs the sqlx dev DB, same as `test-be` — run `just setup-db` first, or the
# `query!` macros fail with errors that say nothing about the profile.
# Slower than `test-be` (an optimised build of the world); not a per-change gate.
# Backend tests with RELEASE semantics: `debug_assertions` off, `overflow-checks` on.
[group('test')]
test-be-release:
    cd src-tauri && ../scripts/heavy-lock.sh cargo nextest run --workspace --cargo-profile release-test

# Build the embedded debug binary, then run one real-backend spec under Xvfb, e.g. `just e2e-real e2e-tauri/editor-durability.e2e.ts`; deps in e2e-tauri/AGENTS.md § Running.
[group('test')]
[positional-arguments]
e2e-real SPEC: _require-npm
    bash scripts/e2e-tauri-local.sh "$1"

# Build the bridge bin, then run Playwright specs on the real commands, e.g. `just e2e-bridge e2e/search-nested-result.spec.ts`; with none, every spec REAL_BACKEND_SPECS lists. `PW_PORT` picks the port, as for any Playwright run (e2e/AGENTS.md).
[group('test')]
[positional-arguments]
e2e-bridge *SPECS: _require-npm
    bash scripts/e2e-bridge.sh "$@"

# --- Lint & format ---------------------------------------------------------

# Lint JS/TS (oxlint).
[group('lint')]
lint: _require-npm
    npm run lint

# Typecheck every tsconfig project (tsc -b --noEmit). Bare `npx tsc --noEmit` checks NOTHING — see AGENTS.md.
[group('lint')]
typecheck: _require-npm
    npm run typecheck

# Format what you changed vs HEAD: oxfmt (JS/TS/JSON), taplo (TOML), and cargo fmt (all Rust, the fuzz workspace included).
[group('lint')]
fmt: _require-npm
    npm run format:changed
    npm run format:toml
    cd src-tauri && cargo fmt --all && cargo fmt --all --manifest-path fuzz/Cargo.toml

# Clippy exactly as CI runs it. `--lib` skips test code and `-p` skips the other crates; neither is enough.
[group('lint')]
clippy:
    cd src-tauri && ../scripts/heavy-lock.sh cargo clippy --workspace --all-targets -- -D warnings

# --- Verify ----------------------------------------------------------------

# Every pre-commit-stage prek hook over the whole tree. Not all of CI's validate job: pre-push and manual hooks (clippy, knip, lychee, npm-audit, …) and the sqlx lanes are not run. Needs the prek host binaries (typos-cli, shellcheck, …).
[group('verify')]
check: _require-npm
    prek run --all-files

# Frontend inner loop: typecheck, oxlint, then the tests your uncommitted work can break.
[group('verify')]
check-fe: typecheck lint test-fe-related

# Backend inner loop: cargo fmt --check, clippy as CI runs it, then the tests your uncommitted work can break.
[group('verify')]
check-be: && clippy test-be-related
    cd src-tauri && cargo fmt --all --check && cargo fmt --all --check --manifest-path fuzz/Cargo.toml

# Pre-push verifier: pre-commit hooks + vitest/nextest scoped to the push range + sqlx cache check (clippy, knip, lychee, npm-audit run only in the pre-push hook).
[group('verify')]
verify:
    bash scripts/verify-ci-equivalent.sh

# Verify-then-push. Runs the CI-equivalent verifier BEFORE opening the push
# connection, so a slow verify can't leave the SSH connection idle long enough
# for GitHub to drop it ("Connection closed by remote host"). Prefer this over
# raw `git push` for any .rs change.
# Verify, then push; extra args go to git push, e.g. `just push -- -u origin my-branch`.
[group('verify')]
push *ARGS:
    bash scripts/push.sh {{ARGS}}

# Can PR <pr> merge now? With `--merge`, squash-merges it if so. One line per check (required checks and review on the head sha, mergeable state, files moved on main, main's last completed CI run); exits non-zero on any failure. `--tested-with <main sha>`: the main commit whose merge with the PR you tested. Uses `gh api` only.
[group('verify')]
merge-ready pr *ARGS:
    bash scripts/merge-ready.sh {{pr}} {{ARGS}}

# --- Codegen ---------------------------------------------------------------

# Regenerate Tauri IPC TypeScript bindings (src/lib/bindings.ts) after changing IPC-exposed Rust types.
[group('codegen')]
gen-bindings:
    cd src-tauri && ../scripts/heavy-lock.sh cargo test --lib -- specta_tests --ignored

# After changing a command: bindings, conformance fixtures, mock tests, typecheck.
[group('codegen')]
ipc-check: gen-bindings _require-npm
    cd src-tauri && CONFORMANCE_UPDATE=1 ../scripts/heavy-lock.sh cargo nextest run --workspace --test command_integration -E 'test(conformance_fixtures_match_backend)'
    npx oxfmt --write conformance/fixtures/
    npx vitest run src/lib/tauri-mock
    npm run typecheck

# `src-tauri/.sqlx` is the only offline cache: sqlx's lookup falls back to the
# workspace root's `.sqlx`, for every member and for the separate fuzz workspace.
#
# `--workspace` (both to sqlx and cargo) is REQUIRED: offline builds
# (`cargo doc --workspace`, nextest) and CI's cache check compile every
# workspace member, so every workspace member's `query!` sites — including the leaf bin-only
# `diagnostics` crate that nothing depends on — must be in the shared
# workspace-root `.sqlx/`. A bare `cargo sqlx prepare` builds only the default
# member (`agaric`) + its deps and silently drops `diagnostics`'s queries,
# reddening `lint` on the next non-docs PR. sqlx's own `--workspace` only sets
# the write location; cargo's `--workspace` (after the `--`) is what forces the
# leaf crates to actually compile so their queries get captured. `--tests` so
# test-only query drift is captured too.
# A failed prepare (a compile error, Ctrl-C, a full disk) has already pruned
# every query it did not reach, so the recipe puts the cache back on failure.
# Regenerate the committed sqlx offline cache (src-tauri/.sqlx) after changing SQL.
[group('codegen')]
gen-sqlx:
    #!/usr/bin/env bash
    set -euo pipefail
    cd src-tauri
    snap="$(mktemp -d)"
    trap 'rm -rf "$snap"' EXIT
    cp -a .sqlx "$snap/"
    restore() {
      rm -rf .sqlx && cp -a "$snap/.sqlx" .
      echo "gen-sqlx did not finish; src-tauri/.sqlx is back as it was. Fix the build, then rerun." >&2
    }
    trap 'restore; exit 130' INT TERM
    if ! ../scripts/heavy-lock.sh cargo sqlx prepare --workspace -- --workspace --tests; then
      restore
      exit 1
    fi

# --- Supply-chain pins (AGENTS.md § Supply-chain pinning) -----------------

# Print the sha256 of each URL, to paste beside a pinned download when bumping it. Downloads to a temp dir; runs nothing.
[group('pins')]
pin-sha256 +urls:
    #!/usr/bin/env bash
    set -euo pipefail
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    for url in {{ urls }}; do
      curl -fsSL --proto '=https' --retry 3 -o "$tmp/file" "$url"
      if command -v sha256sum >/dev/null; then sum="$(sha256sum "$tmp/file")"; else sum="$(shasum -a 256 "$tmp/file")"; fi
      echo "${sum%% *}  $url"
    done

# Move a pin in pins.txt to <version> and recompute its sha256s from the new downloads (a file pin rewrites its own file: `node` .nvmrc, `rust` rust-toolchain.toml, `npm` package.json). Refuses a version younger than 7 days without --allow-young. Review the diff.
[group('pins')]
pin-bump name version *flags:
    node scripts/pins.mjs bump {{ name }} {{ version }} {{ flags }}

# List pins behind their upstream (the weekly scheduled-deep-checks lane runs the same).
[group('pins')]
pins-stale:
    node scripts/pins.mjs stale

# Regenerate src-tauri/gen/android/gradle/verification-metadata.xml after a Tauri, plugin or Android toolchain bump.
[group('pins')]
update-gradle-verification:
    bash scripts/update-gradle-verification.sh

# --- Reflection (.claude/skills/reflect) ----------------------------------

# Friction digest of the session logs in RANGE: new (after the last reflection), all, latest (the newest hundred), N or A-B. Archives and individual files alike. Extra args: --examples N, --notes N.
[group('reflect')]
session-digest range="new" *ARGS:
    node scripts/session-logs.mjs digest {{ range }} {{ ARGS }}

# Fold every closed hundred of session logs into its sessions-AAAA-BBBB.md archive and relink them; --dry-run previews. Prints the commit command.
[group('reflect')]
session-archive *ARGS:
    node scripts/session-logs.mjs archive {{ ARGS }}

# The oxlint and clippy rules on offer but not turned on, or only those whose name (and, for Rust, description) holds FILTER.
[group('reflect')]
lint-catalog filter="":
    node scripts/lint-catalog.mjs {{ filter }}
