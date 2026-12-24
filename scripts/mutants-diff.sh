#!/usr/bin/env bash
# Mutation-tests the Rust a branch changed: `just mutants-diff`.
#
# Each changed package runs alone, in a throwaway worktree of HEAD, because
# `--in-place` writes every mutant into the checkout and copy mode cannot build
# (src-tauri/tests/AGENTS.md § Mutants). What a bare
# `cargo mutants --in-diff` gets wrong, and this does not:
#   - repo-relative diff paths match no file: 0 mutants, exit 0;
#   - `.cargo/mutants.toml` limits the run to the weekly lane's files;
#   - the app crate's tests are partly in `agaric-tests`, which a mutant's own
#     package run leaves out;
#   - a worktree with no node_modules fails `conformance_fuzz` on every mutant,
#     which counts as a kill.
#
# Usage: scripts/mutants-diff.sh [--range REVSPEC] [cargo-mutants args…]
#   --range  the commits to take the diff from, ending at HEAD (default
#            origin/main...HEAD). Uncommitted work is refused, not skipped.
#   The rest goes to every `cargo mutants` call: `--list` previews, `--shard 0/2`
#   splits a run, `-- -E 'test(name)'` narrows the tests.
# Exits as cargo-mutants does (2: a mutant survived, 3: one timed out), with the
# last failing package's code; 1 when there was nothing to mutate.
set -euo pipefail

range="origin/main...HEAD"
if [ "${1:-}" = "--range" ]; then
  range="${2:?--range needs a revspec}"
  shift 2
fi

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root/src-tauri"
if ! command -v cargo-mutants >/dev/null; then
  echo "mutants-diff: cargo-mutants is missing: cargo install --locked cargo-mutants@$("$root/scripts/pins.sh" version cargo-mutants)" >&2
  exit 1
fi
if [ -n "$(git status --porcelain -- '*.rs')" ]; then
  echo "mutants-diff: commit the changed .rs files first; the run mutates HEAD in a worktree." >&2
  exit 1
fi

out=$(mktemp -d "${TMPDIR:-/tmp}/mutants-diff.XXXXXX")
git diff --relative "$range" -- '*.rs' >"$out/range.diff"

# Every member package with a changed file: "<name> <dir>/", the app crate's
# dir empty.
mapfile -t files < <(git diff --relative --name-only --diff-filter=d "$range" -- '*.rs')
packages=$(cargo metadata --no-deps --format-version 1 | node -e '
  const { packages, workspace_root } = JSON.parse(require("fs").readFileSync(0, "utf8"))
  const dirs = packages
    .map((p) => [p.name, p.manifest_path.slice(workspace_root.length + 1, -"Cargo.toml".length)])
    .sort((a, b) => b[1].length - a[1].length)
  const files = process.argv.slice(1)
  const hit = new Set(files.map((f) => dirs.find(([, dir]) => f.startsWith(dir))[0]))
  console.log([...hit].filter((name) => name !== "agaric-tests").join("\n"))
' -- "${files[@]}")
if [ -z "$packages" ]; then
  echo "mutants-diff: no Rust source changed in $range." >&2
  exit 1
fi

work="$out/worktree"
trap 'git -C "$root" worktree remove --force "$work"' EXIT
git worktree add --quiet --detach "$work" HEAD
(cd "$work" && bash scripts/seed-worktree.sh && node scripts/prepare-external-bins.mjs --placeholder-only) >"$out/seed.log" 2>&1 \
  || { cat "$out/seed.log" >&2 && exit 1; }
cd "$work/src-tauri"

status=0
found=0
for package in $packages; do
  args=(--no-config --in-place --in-diff "$out/range.diff" -p "$package"
    -e '**/tests.rs' -e '**/tests/**' -e '**/*_tests.rs' -e '**/*proptest*.rs')
  mutants=$(cargo mutants "${args[@]}" --list | grep -c . || true)
  echo "mutants-diff: $package: $mutants mutants in $range"
  [ "$mutants" -gt 0 ] || continue
  found=1
  # `--in-place` turns off the timeout cargo-mutants derives from the baseline;
  # 300 s is too short for the app crate's whole suite (#3057).
  args+=(--test-tool nextest --profile mutants --timeout 900 --output "$out/$package")
  mkdir "$out/$package"
  [ "$package" != agaric ] || args+=(--test-package agaric --test-package agaric-tests)
  "$root/scripts/heavy-lock.sh" cargo mutants "${args[@]}" "$@" || status=$?
done

if [ "$found" = 0 ]; then
  echo "mutants-diff: nothing was mutated. cargo-mutants changes no SQL and few match arms: use \`just falsify\` there." >&2
  exit 1
fi
echo "mutants-diff: lists and logs in $out"
exit "$status"
