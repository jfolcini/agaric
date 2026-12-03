#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────
# Picks the e2e specs a change can affect, in each lane, and prints the
# command that runs each lane's pick (`just e2e-related`). CI runs the full
# lanes; this is for choosing what to run before a push. It runs nothing, unless
# given `--run`: then it runs the Playwright pick on the mock when that is at most
# MAX_RUN_SPECS specs; or `--run-bridge`: then it builds the bridge bin and runs
# the Bridge pick on it the same way (`scripts/e2e-bridge.sh`). The whole lane,
# or more, prints "CI runs the whole lane" and runs nothing, exit 0. The
# WebdriverIO lane needs the real Tauri binary and a WebKit driver and is never
# run here.
#
# Every top-level test or describe title in `e2e/` and `e2e-tauri/` ends with
# its area tags, `… @editor @pages` (`scripts/lib/e2e-areas.sh` holds the
# vocabulary); Playwright reads them as native tags (`--grep @editor`).
# `scripts/e2e-related.test.mjs` (node:test, run by `lint`) fails a spec without a known one.
#
# A changed path selects specs by the first rule it matches:
#   *.md, vitest tests, Rust test-only files   nothing (no e2e lane runs them)
#   a spec that still exists                   that spec
#   e2e/helpers.ts, src/lib/tauri-mock*,       the whole Playwright lane
#   playwright.config.ts
#   any other e2e-tauri/*.ts, wdio.conf.ts,    the whole WebdriverIO lane
#   tsconfig.wdio.json
#   src-tauri/migrations/**                    the whole WebdriverIO and Bridge lanes
#   package.json, package-lock.json,           the whole Playwright and
#   tsconfig*.json, vite.config.ts, index.html, WebdriverIO lanes
#   src-tauri/tauri.conf.json
#   src/**, public/**                          both lanes' specs tagged with an
#                                              area whose word the path holds,
#                                              or both whole lanes if none does
#   src-tauri/**                               the same in the WebdriverIO and
#                                              Bridge lanes: the mock has no backend
#   anything else                              nothing
# The Bridge lane is the specs `REAL_BACKEND_SPECS` lists, on the real commands:
# those of the Playwright pick, and those a Rust path's areas tag. It is whole
# whenever the Playwright lane is. The mock runs a listed spec only for its
# @mock-only tests.
#
# Flags: `--run` and `--run-bridge` as above, with any diff source. Diff sources (`--range` with
# `--worktree` reads both; otherwise the last one given wins):
#   --cached         (default) files in the git index
#   --range REVSPEC  files differing in a commit range, e.g. `--range main...HEAD`
#   --worktree       uncommitted work: staged, unstaged and untracked files
#                    against HEAD (`just e2e-related`)
#   --stdin          one repo-relative path per line on stdin
# ─────────────────────────────────────────────────────────────────────
set -euo pipefail
export LC_ALL=C # byte-order sort, the same on every machine
# shellcheck source=lib/e2e-areas.sh
. "$(dirname "$0")/lib/e2e-areas.sh"

SOURCE="cached"
RANGE=""
WORKTREE=0
RUN=0
RUN_BRIDGE=0
MAX_RUN_SPECS=6

while [ $# -gt 0 ]; do
  case "$1" in
    --cached)
      SOURCE="cached"
      RANGE=""
      WORKTREE=0
      shift
      ;;
    --range)
      RANGE="${2:-}"
      [ -z "$RANGE" ] && {
        echo "ERROR: --range requires a revspec" >&2
        exit 2
      }
      SOURCE="git"
      shift 2
      ;;
    --worktree)
      SOURCE="git"
      WORKTREE=1
      shift
      ;;
    --run)
      RUN=1
      shift
      ;;
    --run-bridge)
      RUN_BRIDGE=1
      shift
      ;;
    --stdin)
      SOURCE="stdin"
      RANGE=""
      WORKTREE=0
      shift
      ;;
    *)
      echo "ERROR: unknown arg: $1" >&2
      exit 2
      ;;
  esac
done

case "$SOURCE" in
  cached) LABEL="staged" ;;
  stdin) LABEL="stdin" ;;
  git)
    LABEL="${RANGE:+range $RANGE}"
    [ "$WORKTREE" = 1 ] && LABEL="${LABEL:+$LABEL and }working tree"
    ;;
esac

if ! REPO_ROOT=$(git rev-parse --show-toplevel 2>/dev/null); then
  echo "ERROR: e2e-related.sh must run inside a Git worktree." >&2
  exit 2
fi

list_changed() {
  case "$SOURCE" in
    cached) git -C "$REPO_ROOT" diff --cached --name-only --no-renames ;;
    git)
      if [ -n "$RANGE" ]; then
        git -C "$REPO_ROOT" diff "$RANGE" --name-only --no-renames || return
      fi
      if [ "$WORKTREE" = 1 ]; then
        git -C "$REPO_ROOT" diff HEAD --name-only --no-renames \
          && git -C "$REPO_ROOT" ls-files --others --exclude-standard
      fi
      ;;
    stdin) cat ;;
  esac
}

# A git failure (a bad revspec) must not read as "nothing changed".
if ! CHANGED_RAW=$(list_changed); then
  echo "ERROR: could not list the $LABEL changes." >&2
  exit 2
fi
mapfile -t CHANGED <<<"$CHANGED_RAW"

PW_FULL="" WD_FULL="" BRIDGE_FULL=""
PW_AREAS=() WD_AREAS=() BRIDGE_AREAS=() PW_SPECS=() WD_SPECS=()
for f in "${CHANGED[@]}"; do
  case "$f" in
    '' | *.md | *.test.ts | *.test.tsx | */__tests__/* | src/test-setup.ts | */snapshots/* | */.sqlx/*) ;;
    src-tauri/tests/* | src-tauri/benches/* | src-tauri/fuzz/* | src-tauri/gen/*) ;;
    src-tauri/proptest-regressions/* | src-tauri/*.txt) ;;
    # Compiled into test targets only (`test_only_re` in classify-changes.sh).
    src-tauri/*/tests/* | src-tauri/*_tests/* | src-tauri/*/tests.rs | src-tauri/*_tests.rs) ;;
    e2e/*.spec.ts)
      if [ -f "$REPO_ROOT/$f" ]; then PW_SPECS+=("$f"); fi
      ;;
    e2e-tauri/*.e2e.ts)
      if [ -f "$REPO_ROOT/$f" ]; then WD_SPECS+=("$f"); fi
      ;;
    e2e/* | src/lib/tauri-mock* | playwright.config.ts)
      PW_FULL="$f"
      ;;
    e2e-tauri/*.ts | wdio.conf.ts | tsconfig.wdio.json)
      WD_FULL="$f"
      ;;
    src-tauri/migrations/*)
      WD_FULL="$f"
      BRIDGE_FULL="$f"
      ;;
    # `src-tauri/tauri.conf.json`: e2e/interface-zoom.spec.ts sizes its viewport from it.
    package.json | package-lock.json | tsconfig*.json | vite.config.ts | index.html | src-tauri/tauri.conf.json)
      PW_FULL="$f"
      WD_FULL="$f"
      ;;
    src/* | public/*)
      areas_of "$f"
      if [ ${#AREAS_OF[@]} -eq 0 ]; then
        PW_FULL="$f (no area)"
        WD_FULL="$f (no area)"
      else
        PW_AREAS+=("${AREAS_OF[@]}")
        WD_AREAS+=("${AREAS_OF[@]}")
      fi
      ;;
    src-tauri/*)
      areas_of "$f"
      if [ ${#AREAS_OF[@]} -eq 0 ]; then
        WD_FULL="$f (no area)"
        BRIDGE_FULL="$f (no area)"
      else
        WD_AREAS+=("${AREAS_OF[@]}")
        BRIDGE_AREAS+=("${AREAS_OF[@]}")
      fi
      ;;
  esac
done

# <lane> <whole-lane reason> <command> <spec files> <spec flag> <changed specs…> -- <areas…>
report_lane() {
  local lane=$1 full=$2 command=$3 files=$4 flag=$5
  shift 5
  local specs=() areas=() matched spec line why=""
  while [ "$1" != "--" ]; do
    specs+=("$1")
    shift
  done
  shift
  if [ ${#specs[@]} -gt 0 ]; then why="changed"; fi
  LANE_VERDICT=whole
  LANE_SPECS=()
  if [ -n "$full" ]; then
    echo "$lane: $full changed — the whole lane"
    echo "  $command"
    return
  fi
  if [ $# -gt 0 ]; then
    readarray -t areas < <(printf '%s\n' "$@" | sort -u)
    matched=$(cd "$REPO_ROOT" && tagged_specs "$files" "${areas[@]}")
    why="${why:+$why, or }tagged$(printf ' @%s' "${areas[@]}")"
    if [ -n "$matched" ]; then readarray -t -O "${#specs[@]}" specs <<<"$matched"; fi
  fi
  if [ ${#specs[@]} -eq 0 ]; then
    LANE_VERDICT=none
    echo "$lane: nothing to run"
    return
  fi
  readarray -t specs < <(printf '%s\n' "${specs[@]}" | sort -u)
  LANE_VERDICT=specs
  LANE_SPECS=("${specs[@]}")
  echo "$lane: ${#specs[@]} spec(s), $why"
  line="  $command${flag:+ --}"
  for spec in "${specs[@]}"; do line="$line${flag:+ $flag} $spec"; done
  echo "$line"
}

echo "e2e specs for the $LABEL changes:"
report_lane Playwright "$PW_FULL" 'npx playwright test' 'e2e/*.spec.ts' '' \
  ${PW_SPECS[@]+"${PW_SPECS[@]}"} -- ${PW_AREAS[@]+"${PW_AREAS[@]}"}
PW_VERDICT=$LANE_VERDICT
PW_PICK=(${LANE_SPECS[@]+"${LANE_SPECS[@]}"})

BRIDGE_FULL=${BRIDGE_FULL:-$PW_FULL}
listed=''
if [ -z "$BRIDGE_FULL" ] && ! listed=$(bash "$REPO_ROOT/scripts/real-backend-specs.sh" "$REPO_ROOT/playwright.config.ts"); then
  BRIDGE_VERDICT=whole
  BRIDGE_PICK=()
  echo "Bridge: REAL_BACKEND_SPECS unreadable — the whole lane"
  echo "  just e2e-bridge"
else
  changed_listed=()
  for spec in ${PW_SPECS[@]+"${PW_SPECS[@]}"}; do
    if grep -qxF -- "$spec" <<<"$listed"; then changed_listed+=("$spec"); fi
  done
  report_lane Bridge "$BRIDGE_FULL" 'just e2e-bridge' "$listed" '' \
    ${changed_listed[@]+"${changed_listed[@]}"} -- \
    ${PW_AREAS[@]+"${PW_AREAS[@]}"} ${BRIDGE_AREAS[@]+"${BRIDGE_AREAS[@]}"}
  BRIDGE_VERDICT=$LANE_VERDICT
  BRIDGE_PICK=(${LANE_SPECS[@]+"${LANE_SPECS[@]}"})
fi
report_lane WebdriverIO "$WD_FULL" 'npm run test:e2e-tauri' 'e2e-tauri/*.e2e.ts' '--spec' \
  ${WD_SPECS[@]+"${WD_SPECS[@]}"} -- ${WD_AREAS[@]+"${WD_AREAS[@]}"}

# <lane> <verdict> <flag> <command…> -- <pick…>: runs a pick of at most
# MAX_RUN_SPECS specs through the command, on one free port unless PW_PORT names
# one, so a server another worktree left on 5173 is never the one tested. A whole
# lane, or more, is CI's.
run_pick() {
  local lane=$1 verdict=$2 flag=$3 command=()
  shift 3
  while [ "$1" != "--" ]; do
    command+=("$1")
    shift
  done
  shift
  case "$verdict" in
    none) ;;
    specs)
      if [ $# -gt "$MAX_RUN_SPECS" ]; then
        echo "CI runs the whole lane ($# $lane specs selected, more than the $MAX_RUN_SPECS $flag runs)"
        return
      fi
      PW_PORT="${PW_PORT:-$(node -e 'const s=require("node:net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')}"
      export PW_PORT
      echo "running on port $PW_PORT: ${command[*]} $*"
      "${command[@]}" "$@"
      ;;
    *) echo "CI runs the whole lane ($lane: the selection is the whole lane)" ;;
  esac
}

if [ "$RUN" = 1 ]; then
  # A spec REAL_BACKEND_SPECS lists runs here only for its @mock-only tests, and may have none.
  run_pick Playwright "$PW_VERDICT" --run npx playwright test --trace off --pass-with-no-tests \
    -- ${PW_PICK[@]+"${PW_PICK[@]}"}
fi
if [ "$RUN_BRIDGE" = 1 ]; then
  run_pick Bridge "$BRIDGE_VERDICT" --run-bridge bash "$REPO_ROOT/scripts/e2e-bridge.sh" \
    -- ${BRIDGE_PICK[@]+"${BRIDGE_PICK[@]}"}
fi
