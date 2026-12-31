#!/usr/bin/env bash
# Prints one line per change on the open PRs, for the Monitor an orchestrator keeps running
# (.claude/skills/batch-issues/SKILL.md § Leave them alone): a PR that merged or closed, a failed
# check, a conflict with main, a PR that can merge, room in CI while drafts wait, a red main. The
# first pass prints the state as it is, so a restarted watch misses nothing.
#
# With a PR number it watches that PR alone and ends after its first line, for the session that owns
# the PR (.claude/skills/agaric-pr/SKILL.md § Watch your PR).
set -uo pipefail

R=repos/jfolcini/agaric
only=${1:-}
declare -A seen open
room=""
[ -n "$only" ] && open[$only]=1
say() {
  [ -n "${seen[$1]:-}" ] && return
  seen[$1]=1
  echo "$1"
  [ -n "$only" ] && exit 0
}

while true; do
  if ! prs=$(gh api "$R/pulls?state=open&per_page=100" --jq '.[] | "\(.number) \(.draft) \(.head.sha)"' 2>/dev/null); then
    [ -n "$only" ] || say "GitHub could not be read at $(date -u +%H:%M)"
    sleep 60
    continue
  fi
  main=$(gh api "$R/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=50" --jq '
    [.workflow_runs[] | select(.status == "completed" and .conclusion != "cancelled")][0] // empty | select(.conclusion != "success") | "\(.id) at \(.head_sha[0:7])"' 2>/dev/null)
  now=" " held=""
  while read -r n draft sha; do
    [ -n "$n" ] && [ "$n" = "${only:-$n}" ] || continue
    now+="$n "
    open[$n]=1
    [ "$draft" = true ] && held+=" #$n"
    # An aggregator only repeats the job behind it, so that job is named. A job that ran into its
    # time limit ends `cancelled`, as do those a failed one stops: they are named when nothing failed.
    # shellcheck disable=SC2016 # `$last` and the like are jq's
    red=$(gh api "$R/commits/$sha/check-runs?per_page=100" --jq '
      [.check_runs | group_by(.name)[] | max_by(.id)] as $last
      | [$last[] | select(.conclusion == "failure")] as $failed
      | [$failed[] | select(.name | test("validate-all$|^e2e-tauri-gate$") | not)] as $jobs
      | if $jobs != [] or $failed == [] then $jobs else [$last[] | select(.conclusion == "cancelled")] end
      | map(.name) | join(", ")' 2>/dev/null)
    [ -n "$red" ] && say "red: #$n at ${sha:0:7}: $red"
    case "$(gh api "$R/pulls/$n" --jq .mergeable_state 2>/dev/null)" in
      dirty) say "conflict with main: #$n at ${sha:0:7}" ;;
      # `merge-ready.sh` refuses while main is red, so its owner is not woken for it yet.
      clean | unstable) [ -n "$only" ] && [ -n "$main" ] || say "can merge: #$n at ${sha:0:7}" ;;
    esac
  done <<<"$prs"
  for n in "${!open[@]}"; do
    [[ "$now" == *" $n "* ]] && continue
    how=$(gh api "$R/pulls/$n" --jq 'if .merged then "merged" else "closed unmerged" end' 2>/dev/null) || continue
    say "$how: #$n"
    unset "open[$n]"
  done
  if [ -n "$only" ]; then
    sleep 60
    continue
  fi
  runs=$(gh api "$R/actions/workflows/ci.yml/runs?event=pull_request&per_page=100" --jq '[.workflow_runs[] | select(.status != "completed")] | length' 2>/dev/null)
  if [ "${runs:-9}" -ge 3 ]; then
    room="" # so that the same drafts are named again once CI has emptied
  else
    [ -n "$held" ] && [ "$held" != "$room" ] && echo "room in CI, held as drafts:$held"
    room=$held
  fi
  [ -n "$main" ] && say "main is red: run $main"
  sleep 120
done
