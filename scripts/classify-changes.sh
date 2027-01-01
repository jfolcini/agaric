#!/usr/bin/env bash
# The one change classifier: which CI lanes a change set must run. Read by
# `_validate.yml`'s `detect-changes` (and, through its outputs, `ci.yml`'s two
# bundle jobs), `e2e-tauri-weekly.yml`'s relevance check, and the pre-push
# `verify-ci-equivalent.sh`, which reads `docs`, `frontend`, `backend` and `ci`.
#
# Usage:
#   classify-changes.sh           classify the GitHub event's diff (env below)
#   classify-changes.sh --stdin   classify a newline-separated path list
# Prints `key=value` lines on stdout, for `>> "$GITHUB_OUTPUT"`; the log goes
# to stderr.
#
# Event env: EVENT_NAME; PR_BASE_SHA and PR_HEAD_SHA on `pull_request`,
# PUSH_BEFORE and PUSH_AFTER on anything else. A caller that leaves
# PUSH_BEFORE unset gets the full set on every non-PR event.
#
# FAIL-CLOSED: every path where the diff cannot be computed (no base, an
# unreachable base, a failing `git diff`, an empty diff) emits the full set,
# and each class below that SKIPS work holds only when EVERY changed path
# matches its patterns. `validate-all` and `e2e-tauri-gate` also fail when the
# job running this did not succeed. A classifier error costs CI minutes, never
# a weakened gate.
set -euo pipefail
# shellcheck source=lib/e2e-areas.sh
. "$(dirname "$0")/lib/e2e-areas.sh"

# Outputs (OR semantics unless noted; a path may match several, except a docs
# path, which sets `docs` and nothing else unless a test reads it):
#   docs_only    every path matches the docs allowlist (drives lint/docs-lint).
#   docs         any docs path.
#   frontend     any src/, e2e/, e2e-tauri/, *.ts/tsx/js/jsx/css, package*.json,
#                vite/vitest/tailwind/postcss/tsconfig config, index.html, the
#                stryker configs.
#   backend      any src-tauri/, *.rs, Cargo.*, migrations, .sqlx/.
#   rust_tests   any backend path but the ones only `lint` reads
#                (`rust_lint_only_re`), and any `src/lib/tauri-mock/` path,
#                which the Rust conformance fuzz runs, and the conformance
#                fixtures: drives cargo-tests.
#   rust_build   a backend path a build compiles: neither test-only
#                (`test_only_re`) nor lint-only; and the nextest config,
#                whose `ci` profile mcp-tests runs. Drives mcp-tests and,
#                with the Playwright lane run whole, the bridge.
#   ci           any .github/, scripts/, .claude/, packaging/, prek.toml,
#                .taplo.toml, lychee.toml, .gitleaks.toml, justfile,
#                .editorconfig, .vscode/, the root lint configs (`ci_re`), and
#                the generated Android project. `_validate.yml` and the
#                composites its jobs run through also set every
#                `_validate.yml` lane (`validate_lanes_re`).
#   desktop      a dependency or Linux-bundle path: `ci.yml`'s `build`.
#   android      a dependency, Android-package or Android-only Rust path:
#                `ci.yml`'s `android-build`.
#   vitest       the whole sharded suite and its coverage gate: any `frontend`
#                path outside the three lane-local trees below, or a vitest
#                test file.
#   vitest_e2e_tauri  only `npx vitest run e2e-tauri`: the diff's vitest paths
#                are all `e2e-tauri/` non-specs. Never true with `vitest`.
#   playwright   the Playwright suite: any `frontend` path except vitest test
#                files and `e2e-tauri/`, and the non-frontend files a spec
#                reads (`pw_reads_re`).
#   playwright_specs  when non-empty, Playwright runs only these specs
#                (space-separated): the changed ones, and for a UI path the
#                ones `e2e-related.sh --pr-tier` picks (#7340). Empty with
#                `playwright` means the whole lane.
#   playwright_shards  the shard matrix for that lane, a JSON list: every
#                shard for the whole lane, the pick's share of them otherwise.
#   bridge       the bridge lane (`bridge-build`, `bridge-specs`), which runs
#                the specs with a `// @real-backend` line on the real commands:
#                `rust_build`, the Playwright lane run whole, or such a spec in
#                `playwright_specs`.
#   bridge_specs  when non-empty, that lane runs only these: the listed specs
#                among `playwright_specs`. A Rust build path runs the lane whole.
#   bridge_shards  its shard matrix, as `playwright_shards`.
#   real_backend the real-binary smoke lane: a path whose failure only the
#                binary shows (`real_backend_re`), the lane's own specs, or a
#                UI path one of its specs is tagged for.
#   real_backend_specs  when non-empty, that lane runs only these
#                `e2e-tauri/*.e2e.ts` specs: the changed ones, and those tagged
#                with a UI path's areas; empty means every spec.
# Run it from the repo root with the head checked out: a changed spec that is
# not on disk was deleted, so it is never listed.
# A backend change that regenerates src/lib/bindings.ts also flips frontend
# (bindings-drift / mock-parity tests run); keep that.

emit() {
  printf '%s\n' \
    "docs_only=$docs_only" "docs=$docs" "frontend=$frontend" "backend=$backend" \
    "rust_tests=$rust_tests" "ci=$ci" "desktop=$desktop" "android=$android" "vitest=$vitest" \
    "vitest_e2e_tauri=$vitest_e2e_tauri" "playwright=$playwright" \
    "playwright_specs=$playwright_specs" "playwright_shards=$playwright_shards" \
    "bridge=$bridge" "bridge_specs=$bridge_specs" "bridge_shards=$bridge_shards" \
    "real_backend=$real_backend" "real_backend_specs=$real_backend_specs" "rust_build=$rust_build"
}

# The shards a whole e2e lane is cut into; a pick takes its share of them. The
# bridge lane starts after its build job, and with three shards it finished last.
E2E_SHARDS=3
BRIDGE_SHARDS=6
# <count>: the matrix of that many shards, `[1, 2]` for 2.
shard_matrix() { printf '[%s]' "$(seq -s ', ' 1 "$1")"; }

# The "run everything" classification, then exit 0.
full_suite() {
  echo "$1" >&2
  docs_only=false docs=true frontend=true backend=true rust_tests=true rust_build=true ci=true desktop=true
  android=true
  vitest=true vitest_e2e_tauri=false playwright=true playwright_specs='' bridge=true
  playwright_shards=$(shard_matrix "$E2E_SHARDS") bridge_specs='' bridge_shards=$(shard_matrix "$BRIDGE_SHARDS")
  real_backend=true real_backend_specs=''
  emit
  exit 0
}

npm_inert=false
if [ "${1:-}" = "--stdin" ]; then
  diff_out="$(cat)"
elif [ "$#" -ne 0 ]; then
  echo "usage: $0 [--stdin]" >&2
  exit 2
else
  if [ "${EVENT_NAME:-}" = "pull_request" ]; then
    base="${PR_BASE_SHA:-}"
    head="${PR_HEAD_SHA:-}"
  else
    # push (feature branch / main), tag (release.yml), schedule, dispatch.
    # A tag or a schedule never resolves a meaningful `before`; fail-closed
    # handles it.
    base="${PUSH_BEFORE:-}"
    head="${PUSH_AFTER:-}"
  fi

  # New-branch / orphan push (`before` is all zeros), or an event with
  # nothing to diff against.
  if [ -z "$base" ] || [ -z "$head" ] || [ "$base" = "0000000000000000000000000000000000000000" ]; then
    full_suite "Base sha unresolved: running the full set (fail-closed)."
  fi

  # A force-push rewrote the old tip out of the runner clone.
  if ! git cat-file -e "$base" 2>/dev/null; then
    full_suite "Base sha $base unreachable: running the full set (fail-closed)."
  fi

  # Three-dot diff: only the files this branch changed relative to the
  # merge-base, never files where `main` moved ahead while the branch sat
  # behind; a two-dot diff would mislabel a code PR as docs-only whenever
  # main had unrelated doc churn. `--no-renames` lists both sides of a
  # rename: rename detection would print only the new name, so moving
  # `src/x.ts` to `docs/x.md` would read as docs-only. Checked explicitly:
  # a failed diff must fail closed, not vanish into a process substitution.
  if ! diff_out=$(git diff --no-renames --name-only "$base"..."$head"); then
    full_suite "::warning::git diff $base...$head failed: running the full set (fail-closed)."
  fi
  # An npm manifest change that moves no `@tauri-apps/` package cannot break a
  # bundle that the suites, `vite build` included, would not.
  # Only a PR gets here with a diff: `main` takes the full set above. A failed
  # diff keeps the bundles on.
  if npm_patch=$(git diff --no-renames "$base"..."$head" -- package.json package-lock.json) \
    && ! grep -qE '^[-+].*@tauri-apps/' <<<"$npm_patch"; then
    npm_inert=true
  fi
fi

changed=()
if [ -n "$diff_out" ]; then
  mapfile -t changed <<<"$diff_out"
fi

# An empty diff is more likely a base/head confusion than an intentional
# no-op PR, and there is nothing to fast-path.
if [ "${#changed[@]}" -eq 0 ]; then
  full_suite "Empty diff: running the full set (fail-closed)."
fi

echo "Changed files:" >&2
printf '  %s\n' "${changed[@]}" >&2

# Conservative docs allowlist, anchored at repo root: any Markdown file,
# anything under docs/, and the LICENSE / NOTICE / AUTHORS / CHANGELOG text
# files. NOT included: lockfiles, .toml/.yml/.yaml config, source, workflow
# YAML, prek.toml. When in doubt, a path is NOT docs and the full suite runs.
docs_re='^(docs/|.*\.md$|LICENSE([.-].*)?$|NOTICE$|AUTHORS$|CHANGELOG$)'

# `^src-tauri/` already subsumes the Cargo/migrations alternatives; they are
# listed so the intent is legible. `clippy-sqlx-check.sh` is
# `lint`'s clippy + sqlx cache step; `sqlx-offline-check` is the
# composite the weekly lane runs.
backend_re='(^src-tauri/|\.rs$|^src-tauri/Cargo\.(toml|lock)$|src-tauri/migrations/|\.sqlx/|^scripts/(check-unsafe-allowlist|clippy-sqlx-check)\.sh$|^scripts/coverage-ratchet\.mjs$|^scripts/coverage-baseline\.json$|^\.github/actions/sqlx-offline-check/)'
# Backend paths only `lint` reads, so they run its Rust half and no Rust
# suite, bundle build or real-backend lane: the benches (`test = false`, so
# nextest never builds them; clippy `--all-targets` does), the fuzz crate (its
# own workspace; `lint` cargo-checks it), the clippy / cargo-deny / OSV
# configs, the cargo-mutants config (`lint` and the weekly lane), the guard
# baselines its prek hooks ratchet against and the guard in `backend_re` above,
# the `.env.example` `scripts/setup.sh` copies, and the clippy + sqlx scripts and
# sqlx composite above. Nothing else under `src-tauri/.cargo/`: a `config.toml`
# there would set every build's flags.
rust_lint_only_re='^(src-tauri/(benches/|fuzz/|clippy\.toml$|deny\.toml$|osv-scanner\.toml$|\.cargo/mutants\.toml$|(dynamic-sql|migrations-test-coverage|table-ownership)-baseline\.txt$|unsafe-allowlist\.txt$|\.env\.example$)|scripts/(check-unsafe-allowlist|clippy-sqlx-check)\.sh$|\.github/actions/sqlx-offline-check/)'
frontend_re='(^src/|^e2e/|\.(ts|tsx|js|jsx|css)$|^package(-lock)?\.json$|^(vite|vitest|tailwind|postcss)\.config\.|^tsconfig.*\.json$|^index\.html$|^scripts/check-(axe-presence|test-file-naming)\.sh$|^scripts/axe-presence-baseline\.txt$|^scripts/(coverage-ratchet|print-coverage-thresholds|check-bundle-budget(\.test)?)\.mjs$|^scripts/(bundle-budgets|coverage-baseline)\.json$|^scripts/check-(bare-icon-buttons|import-cycles|store-layering|migrations-strict|mutants-scope|mutation-reports|stryker-modules)\.mjs$|^scripts/lib/((js-scanner|error-message|guard-file-source)\.mjs$|git-scratch-guard\.)|^scripts/(classify-changes|e2e-related|real-backend-specs|lib/e2e-areas|release|bump-version)\.sh$|^scripts/(e2e-coverage-map|playwright-shard|run-mutation)\.mjs$|^src-tauri/src/commands/(history|blocks/queries|pages/metadata)\.rs$|^src-tauri/agaric-store/src/(op|pagination/mod)\.rs$|^src-tauri/agaric-engine/tests/markdown-corpus/|^src-tauri/tests/commands/sync_cmd_tests\.rs$)'
# `scripts/` and `.claude/` are tooling: the guards and their manual-stage
# self-tests run in `lint` (a `scripts/*.test.mjs` runs wherever it is
# named: `pr-diff-base` in `lint`, `check-bundle-budget` in
# `vitest-coverage`), so a tooling-only PR is `ci` and pays no suite. The few
# files a suite consumes are routed to that suite above, data files included,
# so a re-baseline PR still runs the gate that reads it: the unsafe allowlist
# to backend; the axe/test-naming hook owners, the bundle-budget guard with
# its `bundle-budgets.json`, the two coverage
# scripts, and every script a `src/**/*.test.ts` imports or spawns, with what
# those load (the `check-*.mjs` guards with unit tests in `src/__tests__/`,
# `run-mutation.mjs`, the release scripts, the `scripts/lib/` modules, and this
# classifier with the scripts it picks a PR's e2e specs with) to frontend,
# since only the vitest shards run those tests, and likewise the Rust files and
# the Markdown corpus a vitest test reads: `conformance-coverage.test.ts` parses
# two for their dispatch (a Rust-only refactor of one, #4988, broke the 0.13.0
# release run) and looks for the commands its waivers cite in
# `sync_cmd_tests.rs`, `backend-caps.test.ts` and the `op.rs` parity tests compare
# constants (#7583 changed `history.rs` with vitest skipped). The first also
# scans all of `src-tauri/src` for command signatures, which is left to `main`:
# routing it would run vitest on nearly every Rust PR. The ratchet and its
# `coverage-baseline.json` go also to backend, since `cargo-tests` runs it with
# `--gate`. A vitest test that reads another file outside `src/` means adding
# that file here too, or to the loop's docs branch if it is a docs path. A script
# that no suite executes is linted by `lint`'s oxlint/oxfmt, which the shared
# SKIP list keeps on whenever `ci` is present.
# The root `justfile` is a façade nothing in CI runs, and `.editorconfig` and
# `.vscode/` are read only by editors and by oxfmt, which `lint` runs whenever
# `ci` is set.
# `.gitignore` and `.gitattributes` are not here, so both fail closed:
# `.gitignore` decides which files Tailwind's source scan reads (an edit can
# drop classes from the CSS) and which knip analyses, and `lint` runs knip
# only for `frontend`; `.gitattributes` sets `eol=` on the shell scripts and
# `-text` on test corpora.
# `mutation-accepted.tsv` is read only by the mutation lanes' scripts, never by a validate lane.
# The root lint configs (`.nsprc`, `osv-scanner.toml`, `.oxlintrc.json`,
# `.oxfmtrc.json`, `_typos.toml`) are read by `lint`'s hooks, which the shared
# SKIP list keeps on whenever `ci` is set; `components.json` by
# editor tooling; `packaging/` by the release and
# publish workflows, and the AppImage's metainfo also by the Linux bundle
# (`desktop_re`). `.sqruff`, `.markdownlint-cli2.jsonc`, `.nvmrc`, `.npmrc` and
# `pins.txt` stay fail-closed: the first two have hooks `ci` alone skips, the
# rest change a toolchain.
ci_re='(^\.github/|^scripts/|^\.claude/|^prek\.toml$|^\.taplo\.toml$|^lychee\.toml$|^\.gitleaks\.toml$|^justfile$|^\.editorconfig$|^\.vscode/|^mutation-accepted\.tsv$|^(\.nsprc|osv-scanner\.toml|\.oxlintrc\.json|\.oxfmtrc\.json|_typos\.toml|components\.json)$|^packaging/)'
# Read only by the vitest tests (`check-stryker-modules`, `run-mutation`,
# `page-blocks.reorder`) and the mutation lanes, which key on them themselves.
vitest_reads_re='^stryker\.(config|modules|vitest\.config)\.mjs$'
# The generated Android project: read by `android-build` alone, though
# `backend_re`'s `^src-tauri/` matches it.
android_only_re='^src-tauri/gen/android/'

# Bundle/packaging gates for `ci.yml`'s two build jobs on a PR (a `main` run
# takes the full set, so `main` builds both every time). Logic correctness
# lives in the suites above, so these name only what can break a bundle or a
# cross-compile without breaking a suite: the dependency graph (the manifests
# and lockfiles; npm's only when they move a Tauri package, `npm_inert`), the
# Tauri config, capabilities, icons and build script, the bundling scripts, the
# metainfo the AppImage copies, and the workflow and composites that run
# them, and for Android its generated project and the Rust files that compile
# only there. Ordinary Rust source, a `cfg(target_os = "android")` block in a
# shared file included, is left to `main`: the PR failures these jobs caught were
# dependency bumps, and no source change failed only here. A member
# crate's manifest moves `Cargo.lock` whenever it changes what resolves; the
# two that declare Android-only dependencies are named for Android.
# `scripts/check-android-trigger.mjs` asserts every literal path `android_re`
# lists still exists, so it names each one plainly.
desktop_re='^(packaging/appimagehub/[^/]*\.appdata\.xml$|src-tauri/(Cargo\.(toml|lock)|tauri(\.[a-z]+)?\.conf\.json|build\.rs|\.cargo/config\.toml)$|src-tauri/(capabilities|icons)/|src-tauri/scripts/appimage-xdg-open\.sh$|\.cargo/config\.toml\.example$|scripts/(in-jammy\.sh|fix-appimage-icons\.sh|check-appimage-media-plugins\.sh|prepare-external-bins\.mjs|sbom\.mjs|generate-vex\.mjs)$|package(-lock)?\.json$|\.github/workflows/ci\.yml$|\.github/actions/)'
android_re='^(src-tauri/gen/android/|src-tauri/tauri\.android\.conf\.json$|src-tauri/tauri\.conf\.json$|src-tauri/Cargo\.(toml|lock)$|src-tauri/(agaric-store|agaric-sync)/Cargo\.toml$|src-tauri/build\.rs$|src-tauri/capabilities/|src-tauri/src/android_jni\.rs$|src-tauri/agaric-sync/src/android_context\.rs$|src-tauri/agaric-sync/src/sync_daemon/(android_multicast|android_network_block)\.rs$|pins\.txt$|scripts/(patch-android-build|install-android-sdk)\.sh$|scripts/check-android-so-alignment\.mjs$|scripts/(prepare-external-bins|sbom|generate-vex)\.mjs$|package\.json$|package-lock\.json$|\.github/workflows/ci\.yml$|\.github/actions/|\.github/gradle/)'

# A lane's own definition: `_validate.yml` and the composites its jobs run
# through. Such a change runs every `_validate.yml` lane whole, so the PR that
# edits a job runs it. `playwright-setup` (Playwright alone) and
# `sqlx-offline-check` (lint alone) are routed above.
validate_lanes_re='^\.github/(workflows/_validate\.yml$|actions/)'
validate_lanes_routed_re='^\.github/actions/(playwright-setup|sqlx-offline-check)/'

# The real-binary smoke lane (`e2e-tauri-weekly.yml`) runs whole on a PR only
# for what the bridge lane cannot show, and nightly and on every tag over the
# rest (#6926); a UI path runs just the specs tagged for it (`ui_re` below).
# By class: the capabilities, `tauri.conf.json` and the build script
# that compiles them in; the Tauri and plugin stack's manifests (a path cannot
# see which dependency moved); the sync crate and the app's sync glue, with
# the second device's binary; MCP, in-app and the `agaric-mcp` sidecar; the
# mirror; boot (`lib.rs` and the private modules it boots with, `app_paths.rs`,
# recovery, snapshot restore); the
# main-thread emit, whose deadlock needs the real runtime's webview lock; the
# maintenance daemon and its notifier; the tray icon and the end of a Linux
# session, with its stand-in portal; the AppImage launcher env; media
# capture (the voice recorder with its WebKitGTK Ogg route, and the QR
# scanner's camera); the lane's runner and this workflow. `e2e-tauri/` is
# routed by the test-only classes below.
real_backend_re='^(src-tauri/(capabilities/|tauri\.conf\.json$|build\.rs$|Cargo\.(toml|lock)$|agaric-sync/|src/(lib|background_jobs|boot_failure|boot_vault|cache_gating|command_list|logging|wiring|main|main_thread|app_paths|sync_host|sync_event_sinks|maintenance|reminders|tray|linux_(session|fonts)|appimage_integration)\.rs$|src/(mcp|mirror)/|src/bin/agaric-mcp\.rs$|src/db/(recovery/|(snapshot_restore|daily_snapshot)\.rs$)|src/commands/(sync_cmds|mcp|mcp_agents|mirror|recovery|daily_snapshot|notifier|tray)\.rs$|diagnostics/src/bin/e2e_(sync_peer|session_portal)\.rs$|scripts/appimage-xdg-open\.sh$)|package(-lock)?\.json$|src/components/attachments/(voice-(recorder|recording|capture-worklet)|ogg-opus)\.ts$|src/components/peers/QrScanner\.tsx$|wdio\.conf\.ts$|\.github/workflows/e2e-tauri-weekly\.yml$)'

# Rust files that compile only into test targets, and the data only those
# targets read, so they cannot change what `build`, `android-build` or the
# real-backend lane produces: a crate's integration tests (`src-tauri/tests/`,
# `src-tauri/<crate>/tests/`), modules every one of whose `mod` declarations
# is `#[cfg(test)]` (`tests.rs`, `*_tests.rs`, and everything under a `tests/`
# or `*_tests/` directory), insta snapshots, proptest regression seeds, and
# the nextest config. A new module matching these names must be
# `#[cfg(test)]`. Classified by FILE, never by diff hunk: an edit inside the
# `mod tests` block of a production file is a production-file change.
test_only_re='^src-tauri/((.*/)?(tests/.*|[^/]*_tests/.*|tests\.rs|[^/]*_tests\.rs|snapshots/[^/]*\.snap|proptest-regressions/.*)|\.config/nextest\.toml)$'

# Test-only classes, which narrow the three frontend lanes. A test file can
# break only itself and its own lane's coverage, so each lane sees a path as
# one of: nothing it reads, one of its own specs (the lane may run just the
# changed specs), or anything else (the lane runs whole).
#   - `e2e-tauri/` is read only by the real-backend lane and by the
#     `e2e-tauri/*.test.ts` vitest files: a `*.e2e.ts` spec only by
#     WebdriverIO, a `*.test.ts` only by vitest, and the shared modules
#     (`helpers.ts`, `sync-peer.ts`, …) by both, whole.
#   - `e2e/` is read only by Playwright; no vitest test imports or reads it.
#     `helpers.ts` (or anything else not a spec) runs every shard, except the
#     coverage map (`pw_inert_re`).
#   - A vitest test file under `src/` runs the whole vitest suite, whose
#     coverage gate is a whole-suite number, and nothing else: test files are
#     not bundled. Every other `src/` file is product code, shared test
#     infrastructure (`test-setup.ts`, `__tests__/mocks/`, …) included, and so
#     is every test file under `src/lib/tauri-mock/`, the mock Playwright runs
#     against. The root configs (`vitest.config.ts`, `playwright.config.ts`,
#     `wdio.conf.ts`) are product code by default.
# A spec list reaches Playwright as regexes and WebdriverIO as a word-split
# list, so a spec named outside plain path characters runs its lane whole.
e2e_tauri_re='^e2e-tauri/'
wdio_spec_re='^e2e-tauri/[A-Za-z0-9._/-]+\.e2e\.ts$'
e2e_tauri_test_re='^e2e-tauri/.*\.test\.ts$'
e2e_re='^e2e/'
pw_spec_re='^e2e/[A-Za-z0-9._/-]+\.spec\.ts$'
# Read only by `scripts/e2e-related.sh`, whose node test `lint` runs: no spec reads it.
pw_inert_re='^e2e/coverage-map\.json$'
vitest_test_re='^src/.*\.(test|spec)\.tsx?$'
src_test_infra_re='^src/lib/tauri-mock/'
# The UI the binary bundles, minus the mock and the vitest setup and helpers,
# which it does not: a smoke spec drives it through its controls, so a path here
# runs the specs tagged with its areas (`scripts/lib/e2e-areas.sh`) on the PR
# that changes it. A path with no area runs none; the nightly and tag runs cover it.
ui_re='^(src|public)/'
ui_unbundled_re='^src/(lib/tauri-mock/|test-setup\.ts$)|/__tests__/'
# UI files the pick below cannot answer for. Both are module-level data, which
# the coverage map does not record, read by every area: the string tables hold
# the accessible names specs select by, and the shortcut catalog the chords
# they press.
pw_unpickable_re='^src/lib/(i18n/|keyboard-config)'
# The scripts and Rust files `frontend_re` routes for their vitest tests: they
# run no Playwright unless `pw_reads_re` names them, as it does each one a
# spec, the Vite build or the pick reads.
vitest_only_re='^(scripts/|src-tauri/)'
# Files the Playwright job reads, whatever else routes them:
# `e2e/interface-zoom.spec.ts` sizes its viewport from `tauri.conf.json`, the
# job sets up through the `playwright-setup` composite, its web server serves
# the Vite build that `vite.config.ts` splits with `vendor-chunk-groups.ts`,
# and these scripts pick and deal the specs it runs: this classifier,
# `e2e-related.sh` with the area lib it sources, and the coverage map and
# shard dealer.
pw_reads_re='^(src-tauri/tauri\.conf\.json$|\.github/actions/playwright-setup/|scripts/(vendor-chunk-groups\.ts|classify-changes\.sh|e2e-related\.sh|lib/e2e-areas\.sh|install-chromium\.sh|e2e-coverage-map\.mjs|playwright-shard\.mjs)$)'

# Single pass, no `break`: every path must be inspected. A docs path sets
# `docs` and nothing else, but for the two files a test reads: no other suite,
# build or lane reads Markdown, wherever it lives (`src/stores/AGENTS.md`, `.claude/skills/**.md`),
# and the prek hooks that do are keyed on `docs` or run in every `lint`. Any
# other path sticks the flags it matches; docs_only stays true only while
# EVERY path is docs.
#
# Each frontend lane takes a path through the test-only classes above: a path
# the lane reads that is not one of its specs sticks `*_full` (run whole), and
# a spec still on disk joins the lane's list. The list is emitted only while
# no path set `*_full`.
#
# FAIL-CLOSED default for UNRECOGNIZED non-docs paths: a file that is neither
# docs nor any known category (rust-toolchain.toml, .cargo/config.toml,
# rustfmt.toml, .gitattributes, .gitignore, a root Dockerfile / *.sh) is a
# build/toolchain change no single suite owns, so it pins
# frontend=backend=rust_tests=ci=true, every frontend lane whole, the
# smoke lane whole.
# Recognized-but-unsuited categories (a pure `ci` change like an edit to a
# workflow other than `_validate.yml`) do NOT trip this: `lint` (incl. zizmor)
# covers them.
docs_only=true
docs=false
frontend=false
backend=false
rust_tests=false
rust_build=false
ci=false
desktop=false
android=false
vitest_full=false
vitest_e2e_tauri_hit=false
pw_full=false
real_full=false
pw_specs=()
pw_ui=()
real_specs=()
real_areas=()
for f in "${changed[@]}"; do
  if [[ "$f" =~ $docs_re ]]; then
    docs=true
    # A Rust test pins the TROUBLESHOOTING.md anchor the startup-failure
    # dialog links to.
    if [ "$f" = docs/TROUBLESHOOTING.md ]; then
      rust_tests=true
      docs_only=false
    fi
    # `custom-css-tokens.test.ts` compares its token list with `src/styles/`.
    if [ "$f" = docs/features/appearance.md ]; then
      frontend=true
      vitest_full=true
      docs_only=false
    fi
    continue
  fi

  if [ "$docs_only" = "true" ]; then
    echo "Non-docs path detected: $f → docs_only=false (full lint suite)." >&2
  fi
  docs_only=false
  matched_cat=false
  test_only=false
  if [[ "$f" =~ $test_only_re ]]; then test_only=true; fi
  # A lint-only path builds nothing either, so the build gates treat it alike.
  if [[ "$f" =~ $rust_lint_only_re ]]; then test_only=true; fi
  # An npm manifest that moves no Tauri package builds no bundle either
  # (`npm_inert` above), but still runs the smoke lane: WebdriverIO's own npm
  # dependencies live in the same lockfile.
  bundle_inert="$test_only"
  if [ "$npm_inert" = "true" ] && [[ "$f" =~ ^package(-lock)?\.json$ ]]; then bundle_inert=true; fi
  if [[ "$f" =~ $frontend_re ]]; then
    frontend=true
    matched_cat=true
  fi
  if [[ "$f" =~ $vitest_reads_re ]]; then
    frontend=true
    vitest_full=true
    matched_cat=true
  fi
  if [[ "$f" =~ $android_only_re ]]; then
    ci=true
    matched_cat=true
  elif [[ "$f" =~ $backend_re ]]; then
    backend=true
    matched_cat=true
    if [[ ! "$f" =~ $rust_lint_only_re ]]; then rust_tests=true; fi
    if [ "$test_only" = "false" ]; then rust_build=true; fi
    # `mcp-tests` runs its stub smoke under this config's `ci` profile.
    if [[ "$f" =~ ^src-tauri/\.config/nextest\.toml$ ]]; then rust_build=true; fi
  fi
  # The Rust conformance fuzz drives the mock through node (#6567), so a mock
  # change can redden a Rust test; `ts_bindings_up_to_date` diffs the
  # bindings.
  if [[ "$f" =~ ^(src/lib/tauri-mock/|src/lib/bindings\.ts$) ]]; then rust_tests=true; fi
  if [[ "$f" =~ $ci_re ]]; then
    ci=true
    matched_cat=true
  fi
  if [[ "$f" =~ $validate_lanes_re ]] && [[ ! "$f" =~ $validate_lanes_routed_re ]]; then
    frontend=true
    backend=true
    rust_tests=true
    rust_build=true
    vitest_full=true
    pw_full=true
  fi
  # Build gates only: they never suppress the fail-closed branch below, and a
  # test-only file never makes a build relevant.
  if [ "$bundle_inert" = "false" ]; then
    if [[ "$f" =~ $desktop_re ]]; then desktop=true; fi
    if [[ "$f" =~ $android_re ]]; then android=true; fi
  fi
  if [[ "$f" =~ $e2e_tauri_re ]]; then
    if [[ "$f" =~ $wdio_spec_re ]]; then
      if [ -f "$f" ]; then real_specs+=("$f"); fi
    else
      vitest_e2e_tauri_hit=true
      if [[ ! "$f" =~ $e2e_tauri_test_re ]]; then real_full=true; fi
    fi
  elif [[ "$f" =~ $e2e_re ]]; then
    if [[ "$f" =~ $pw_spec_re ]]; then
      if [ -f "$f" ]; then pw_specs+=("$f"); fi
    elif [[ ! "$f" =~ $pw_inert_re ]]; then
      pw_full=true
    fi
  elif [[ "$f" =~ $vitest_test_re ]] && [[ ! "$f" =~ $src_test_infra_re ]]; then
    vitest_full=true
  else
    if [[ "$f" =~ $frontend_re ]]; then
      vitest_full=true
      # A UI file the app bundles runs the specs picked for it below. Any
      # other frontend path (a config, the lockfile, the mock, shared test
      # code) runs the lane whole, but for the scripts and Rust files only
      # vitest tests read (`vitest_only_re`).
      if [[ "$f" =~ $ui_re ]] && [[ ! "$f" =~ $ui_unbundled_re ]] && [[ ! "$f" =~ $pw_unpickable_re ]]; then
        pw_ui+=("$f")
      elif [[ ! "$f" =~ $vitest_only_re ]]; then
        pw_full=true
      fi
    fi
    if [[ "$f" =~ $pw_reads_re ]]; then pw_full=true; fi
    if [ "$test_only" = "false" ] && [[ "$f" =~ $real_backend_re ]]; then
      real_full=true
    elif [[ "$f" =~ $ui_re ]] && [[ ! "$f" =~ $ui_unbundled_re ]]; then
      areas_of "$f"
      real_areas+=(${AREAS_OF[@]+"${AREAS_OF[@]}"})
    fi
  fi
  # Read by the vitest and Rust conformance tests and by Playwright specs; the
  # binary never reads a fixture, so no build and no smoke lane.
  if [[ "$f" =~ ^conformance/ ]]; then
    frontend=true
    backend=true
    rust_tests=true
    vitest_full=true
    pw_full=true
    matched_cat=true
  fi
  if [ "$matched_cat" = "false" ]; then
    echo "Unrecognized non-docs path: $f → pinning frontend=backend=rust_tests=ci=true, every lane whole (fail-closed)." >&2
    frontend=true
    backend=true
    rust_tests=true
    rust_build=true
    ci=true
    vitest_full=true
    pw_full=true
    real_full=true
  fi
done

vitest="$vitest_full"
vitest_e2e_tauri=false
if [ "$vitest_full" = "false" ] && [ "$vitest_e2e_tauri_hit" = "true" ]; then vitest_e2e_tauri=true; fi

# The PR tier of #7340. A UI path runs the specs `e2e-related.sh --pr-tier`
# picks for it: those the coverage map says run the file, those tagged with its
# areas, and those the map does not hold yet, beside the changed specs. Only a
# list of specs narrows the lane: the selector's whole-lane verdict (a file
# every spec runs, or one the map lacks with no area), a pick of nothing, a
# spec it names outside plain path characters and a selector that fails all run
# the lane whole.
if [ "$pw_full" = "false" ] && [ "${#pw_ui[@]}" -gt 0 ]; then
  pw_full=true
  if picked=$(printf '%s\n' "${pw_ui[@]}" ${pw_specs[@]+"${pw_specs[@]}"} \
    | bash "$(dirname "$0")/e2e-related.sh" --stdin --pr-tier); then
    lane=$(grep -A1 -m1 '^Playwright: ' <<<"$picked" || true)
    count=$(sed -n '1s/^Playwright: \([0-9][0-9]*\) spec(s), .*/\1/p' <<<"$lane")
    read -r -a named < <(sed -n '2s/^  npx playwright test//p' <<<"$lane") || true
    plain=true
    for spec in ${named[@]+"${named[@]}"}; do
      if [[ ! "$spec" =~ $pw_spec_re ]]; then plain=false; fi
    done
    if [ -n "$count" ] && [ "$count" = "${#named[@]}" ] && [ "$plain" = "true" ]; then
      pw_full=false
      pw_specs=("${named[@]}")
    else
      echo "The e2e pick for the UI paths is not a list of specs: running the Playwright lane whole." >&2
    fi
  else
    echo "e2e-related.sh failed: running the Playwright lane whole (fail-closed)." >&2
  fi
fi

# The shards a list needs. Without that number the list cannot be dealt (a
# shard with no spec fails), so the lane runs whole.
if [ "$pw_full" = "false" ] && [ "${#pw_specs[@]}" -gt 0 ]; then
  legs=$(node "$(dirname "$0")/playwright-shard.mjs" --legs "$E2E_SHARDS" "${pw_specs[@]}") || legs=''
  if [[ ! "$legs" =~ ^[1-9][0-9]*$ ]]; then
    echo "playwright-shard.mjs --legs gave '$legs': running the Playwright lane whole (fail-closed)." >&2
    pw_full=true
  fi
fi

playwright="$pw_full"
playwright_specs=''
playwright_shards=$(shard_matrix "$E2E_SHARDS")
if [ "$pw_full" = "false" ] && [ "${#pw_specs[@]}" -gt 0 ]; then
  playwright=true
  playwright_specs="${pw_specs[*]}"
  playwright_shards=$(shard_matrix "$legs")
  # The record of what this PR's run left out, for an audit against `main`'s failures.
  echo "Playwright pick: ${#pw_specs[@]} spec(s) on shards $playwright_shards. Skipped: $(comm -23 \
    <(find e2e -maxdepth 1 -name '*.spec.ts' 2>/dev/null | LC_ALL=C sort) \
    <(printf '%s\n' "${pw_specs[@]}" | LC_ALL=C sort) | tr '\n' ' ')" >&2
fi

bridge=false
bridge_specs=''
bridge_shards=$(shard_matrix "$BRIDGE_SHARDS")
if [ "$rust_build" = "true" ] || [ "$pw_full" = "true" ]; then
  bridge=true
elif [ "${#pw_specs[@]}" -gt 0 ]; then
  if listed=$(bash "$(dirname "$0")/real-backend-specs.sh" e2e); then
    mapfile -t mine < <(printf '%s\n' "${pw_specs[@]}" | grep -xFf <(printf '%s\n' "$listed") || true)
    if [ "${#mine[@]}" -gt 0 ]; then
      bridge=true
      bridge_specs="${mine[*]}"
      # The bridge lane has no measured times: its share of the listed specs, by count.
      legs=$(((BRIDGE_SHARDS * ${#mine[@]} + $(wc -l <<<"$listed") - 1) / $(wc -l <<<"$listed")))
      bridge_shards=$(shard_matrix "$((legs < ${#mine[@]} ? legs : ${#mine[@]}))")
    fi
  else
    echo "No @real-backend spec found: running the bridge lane (fail-closed)." >&2
    bridge=true
  fi
fi

if [ "$real_full" = "false" ] && [ "${#real_areas[@]}" -gt 0 ]; then
  if tagged=$(tagged_specs 'e2e-tauri/*.e2e.ts' "${real_areas[@]}"); then
    if [ -n "$tagged" ]; then mapfile -t -O "${#real_specs[@]}" real_specs <<<"$tagged"; fi
  else
    echo "e2e-tauri spec tags unreadable: running every smoke spec (fail-closed)." >&2
    real_full=true
  fi
fi
if [ "${#real_specs[@]}" -gt 0 ]; then
  mapfile -t real_specs < <(printf '%s\n' "${real_specs[@]}" | LC_ALL=C sort -u)
fi

real_backend="$real_full"
real_backend_specs=''
if [ "$real_full" = "false" ] && [ "${#real_specs[@]}" -gt 0 ]; then
  real_backend=true
  real_backend_specs="${real_specs[*]}"
fi

emit | sed 's/^/  /' >&2
emit
