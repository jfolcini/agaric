#!/usr/bin/env bash
# Prints one line per change on the open PRs, for the Monitor an orchestrator keeps running
# (.claude/skills/batch-issues/SKILL.md § Leave them alone): a PR that merged or closed, a failed
# or cancelled check, a conflict with main, a PR that can merge, room in CI while drafts wait, a red
# main. The first pass prints the state as it is, so a restarted watch misses nothing.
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
  # The newest red run on main, then every red one since the last green, for `test`.
  if ! broken=$(gh api "$R/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=50" --jq '
    [.workflow_runs[] | select(.status == "completed" and .conclusion != "cancelled")]
    | .[:(map(.conclusion == "success") | index(true)) // length] | select(. != [])
    | "\(.[0].id) at \(.[0].head_sha[0:7])", (map(.id | tostring) | join("|"))' 2>/dev/null); then
    sleep 60
    continue
  fi
  main=${broken%%$'\n'*} reds=${broken#*$'\n'}
  now=" " held=""
  while read -r n draft sha; do
    [ -n "$n" ] && [ "$n" = "${only:-$n}" ] || continue
    now+="$n "
    open[$n]=1
    [ "$draft" = true ] && held+=" #$n"
    # An aggregator only repeats the job behind it, so that job is named. When no job failed, what
    # it repeats is a cancelled one: a job past its time limit ends so, as does a run somebody
    # stopped, and only the job's annotations tell which.
    # shellcheck disable=SC2016 # `$last` and the like are jq's
    red=$(gh api "$R/commits/$sha/check-runs?per_page=100" --jq '
      [.check_runs | group_by(.name)[] | max_by(.id)] as $last
      | [$last[] | select(.conclusion == "failure")] as $failed
      | [$failed[] | select(.name | test("validate-all$|^e2e-tauri-gate$") | not)] as $jobs
      | [$last[] | select(.conclusion == "cancelled")] as $stopped
      | if $jobs == [] and $failed != [] and $stopped != []
        then "cancelled", ($stopped[] | "\(.id) \(.name)")
        else (if $jobs == [] then $failed else $jobs end) | map(.name) | join(", ") end' 2>/dev/null) || continue
    if [[ "$red" == cancelled$'\n'* ]]; then
      late="" unread=""
      while read -r id name; do
        timed_out=$(gh api "$R/check-runs/$id/annotations" \
          --jq 'any(.[]; .message | contains("exceeded the maximum execution time"))' 2>/dev/null) || unread=1
        [ "$timed_out" = true ] && late+="${late:+, }$name"
      done <<<"${red#*$'\n'}"
      red=$late
      [ -n "$red$unread" ] || say "cancelled: #$n at ${sha:0:7}: no job failed, and its checks need another run"
    fi
    [ -n "$red" ] && say "red: #$n at ${sha:0:7}: $red"
    read -r state repairs < <(gh api "$R/pulls/$n" \
      --jq "\"\(.mergeable_state) \((.body // \"\") | test(\"$reds\"))\"" 2>/dev/null)
    case "${state:-}" in
      dirty) say "conflict with main: #$n at ${sha:0:7}" ;;
      # `merge-ready.sh` refuses while main is red, so its owner is not woken for it yet, unless
      # it is the PR that repairs main, whose body names a red run.
      clean | unstable)
        [ -n "$only" ] && [ -n "$main" ] && [ "$repairs" != true ] \
          || say "can merge: #$n at ${sha:0:7}"
        ;;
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
