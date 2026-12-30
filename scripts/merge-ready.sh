#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────
# "Can this PR merge now?" One line per check; exits 1 if any fails.
#
#   scripts/merge-ready.sh <pr-number> [--tested-with <main sha>] [--merge]
#   (or: just merge-ready …)
#
# `--merge` squash-merges the PR when every check passes, pinned to the head it
# checked, so a push after the check is refused instead of merged unseen; when
# one fails it merges nothing.
#
# `--tested-with` names the main commit whose merge with the PR head the author
# has tested (what to run: `.claude/skills/agaric-pr/SKILL.md` § Merge).
#
# Reads GitHub through `gh api` only (`gh pr` / `gh run` are unavailable in
# cloud sessions). A call that fails, or a field it cannot read, is a FAIL:
# "could not look" never reads as "nothing wrong".
#
#   required checks   `validate / validate-all`, `e2e-tauri-gate` and `dco` are
#                     all success on the PR's current head sha (a missing or
#                     still-running one fails)
#   other checks      every other check run on that head has completed as
#                     success, skipped or neutral (a running one fails)
#                     In both, the newest run of each name decides: a PR held as
#                     a draft leaves a skipped or cancelled one behind.
#   review            the newest APPROVED or CHANGES_REQUESTED review (a COMMENTED
#                     one decides nothing) is APPROVED on that same head
#                     sha, or every changed file is Markdown, which the
#                     reviewer skips (`claude-code-review.yml` paths-ignore)
#   mergeable         `mergeable_state` is not dirty; `unknown` (GitHub is still
#                     computing it) and `draft` fail too
#   main moved        no file the PR changes has changed on main since the main
#                     commit its CI tested against (the merge base when that is
#                     unknown, said in the line), or since the `--tested-with`
#                     commit, which must be on main. Main moving is fine; main
#                     changing a PR file is not: on a conflict merge main and
#                     push, else test the combined tree and pass its main sha
#                     (.github/AGENTS.md § The gate). Overlaps name the PRs.
#                     Markdown and the root `mutation-accepted.tsv` are left out,
#                     and named: they are not what CI tests, and a full run each
#                     costs more than the rare doc check that goes red on main
#   main is green     the newest completed `ci.yml` push run on main concluded
#                     success. In-progress runs are ignored; a cancelled run
#                     (a pending run replaced by a newer push) says nothing
#                     about main and is skipped, naming it.
# ─────────────────────────────────────────────────────────────────────
set -uo pipefail

REPO="jfolcini/agaric"
REQUIRED_CHECKS=("validate / validate-all" "e2e-tauri-gate" "dco")

usage() {
  echo "usage: scripts/merge-ready.sh <pr-number> [--tested-with <full main sha>] [--merge]" >&2
  exit 2
}
PR="${1:-}"
[[ "$PR" =~ ^[0-9]+$ ]] || usage
shift
TESTED_WITH=""
MERGE=false
while [ $# -gt 0 ]; do
  case "$1" in
    --merge) MERGE=true ;;
    --tested-with)
      # The full sha only: a branch name would compare as main itself and always pass.
      TESTED_WITH="${2:-}"
      [[ "$TESTED_WITH" =~ ^[0-9a-f]{40}$ ]] || usage
      shift
      ;;
    *) usage ;;
  esac
  shift
done

FAILED=0
pass() { printf 'ok    %s\n' "$*"; }
fail() {
  printf 'FAIL  %s\n' "$*"
  FAILED=1
}

# Every page of an endpoint, concatenated; callers slurp it with `jq -s`.
# Non-zero when the call fails, so an error never reads as an empty result.
api() { # <path>
  gh api --paginate "$1" 2>/dev/null
}

short() { printf '%.7s' "$1"; }

# ── the PR ──────────────────────────────────────────────────────────
if ! pr_json=$(api "repos/$REPO/pulls/$PR") || [ -z "$pr_json" ]; then
  fail "pull request #$PR: could not be read"
  exit 1
fi
read -r STATE DRAFT MSTATE HEAD BASE_REF < <(
  jq -r '[.state, .draft, .mergeable_state, .head.sha, .base.ref] | map(tostring) | join(" ")' <<<"$pr_json"
) || true
if [ -z "${HEAD:-}" ] || [ "$HEAD" = "null" ] || [ "${BASE_REF:-null}" = "null" ]; then
  fail "pull request #$PR: no head sha or base branch in the response"
  exit 1
fi
if [ "$STATE" = "open" ]; then
  pass "pull request #$PR is open at $(short "$HEAD")"
else
  fail "pull request #$PR is $STATE, not open"
fi

# ── required checks on the current head sha ────────────────────────
if ! raw=$(api "repos/$REPO/commits/$HEAD/check-runs?per_page=100") || ! runs=$(jq -s '[.[].check_runs[]?] | group_by(.name) | map(max_by(.id // 0))' <<<"$raw" 2>/dev/null); then
  for want in "${REQUIRED_CHECKS[@]}"; do
    fail "$want: check runs of $(short "$HEAD") could not be read"
  done
else
  for want in "${REQUIRED_CHECKS[@]}"; do
    # Matched by full name or by the suffix after " / ", never by substring:
    # `stop-after-dco` is not `dco`.
    verdict=$(jq -r --arg w "$want" '
      [.[] | select(.name == $w or (.name | endswith(" / " + $w)))] as $m
      | if ($m | length) == 0 then "missing"
        elif all($m[]; .status == "completed" and .conclusion == "success") then "success"
        else [$m[] | "\(.name) \(if .status == "completed" then .conclusion else .status end)"] | join(", ")
        end' <<<"$runs")
    case "$verdict" in
      success) pass "$want: success on $(short "$HEAD")" ;;
      missing) fail "$want: no check run on $(short "$HEAD")" ;;
      *) fail "$want: $verdict on $(short "$HEAD")" ;;
    esac
  done
  # Only `build` and `android-build` see a Tauri or Gradle mismatch, and neither
  # is required: a PR merged with them cancelled reddened main.
  required=$(printf '%s\n' "${REQUIRED_CHECKS[@]}" | jq -Rsc 'split("\n") | map(select(. != ""))')
  others=$(jq -r --argjson req "$required" '
    [.[]
      | select(.name as $n | any($req[]; . as $r | $n == $r or ($n | endswith(" / " + $r))) | not)
      | select(.status != "completed" or (.conclusion | IN("success", "skipped", "neutral") | not))
      | "\(.name) \(if .status == "completed" then .conclusion else .status end)"] | join(", ")' <<<"$runs")
  if [ -z "$others" ]; then
    pass "other checks: every other check run on $(short "$HEAD") finished without failing"
  else
    fail "other checks: $others on $(short "$HEAD")"
  fi
fi

# ── the review ─────────────────────────────────────────────────────
if ! raw=$(api "repos/$REPO/pulls/$PR/files?per_page=100") || ! files=$(jq -s '[.[][]? | {filename, previous_filename}]' <<<"$raw" 2>/dev/null); then
  files=""
  fail "review: the PR's changed files could not be read"
elif [ "$(jq 'length' <<<"$files")" -gt 0 ] && jq -e 'all(.[]; .filename | endswith(".md"))' <<<"$files" >/dev/null; then
  pass "review: not required, the diff is Markdown only (the reviewer skips it)"
elif ! raw=$(api "repos/$REPO/pulls/$PR/reviews?per_page=100") || ! reviews=$(jq -s '[.[][]?]' <<<"$raw" 2>/dev/null); then
  fail "review: the PR's reviews could not be read"
else
  # `submitted_at` is null on a pending review that nobody has submitted; a COMMENTED one
  # after an approval neither withdraws it nor asks for changes.
  newest=$(jq -c '[.[] | select(.submitted_at != null and (.state == "APPROVED" or .state == "CHANGES_REQUESTED"))] | sort_by(.submitted_at) | last // empty' <<<"$reviews")
  if [ -z "$newest" ]; then
    fail "review: none submitted that approves or requests changes"
  else
    read -r rstate rsha < <(jq -r '[.state, .commit_id] | join(" ")' <<<"$newest")
    if [ "$rstate" != "APPROVED" ]; then
      fail "review: the newest review is $rstate, not APPROVED"
    elif [ "$rsha" != "$HEAD" ]; then
      fail "review: approved $(short "$rsha"), but head is $(short "$HEAD")"
    else
      pass "review: newest is APPROVED on $(short "$HEAD")"
    fi
  fi
fi

# ── mergeable state ────────────────────────────────────────────────
if [ "$DRAFT" = "true" ]; then
  fail "mergeable: the PR is a draft"
else
  case "$MSTATE" in
    dirty) fail "mergeable: mergeable_state is dirty (conflicts with $BASE_REF)" ;;
    unknown | null) fail "mergeable: mergeable_state is $MSTATE (GitHub is still computing it; retry)" ;;
    *) pass "mergeable: mergeable_state is $MSTATE" ;;
  esac
fi

# ── files that moved on main since the one CI tested ───────────────
# PR CI tests the merge ref, the PR merged onto main as main stood when the run
# was created. Main moving since is harmless unless a file it changed is a file
# the PR changes. The API does not expose that merge commit, so the base is
# main's newest commit at or before the run's creation time (the run keeps its
# original `created_at` through re-runs, which reuse the same merge commit); when
# that cannot be found the check falls back to the merge base, a wider window,
# and says so.
tested_base() { # sets TESTED_BASE and BASE_LABEL; returns 1 with BASE_LABEL = why not
  local id created
  TESTED_BASE=""
  id=$(jq -r '[.[] | select(.name == "validate / validate-all") | .details_url][0] // ""' <<<"${runs:-[]}" \
    | sed -n 's#.*/actions/runs/\([0-9][0-9]*\).*#\1#p')
  [ -n "$id" ] || {
    BASE_LABEL="no run id on the validate / validate-all check"
    return 1
  }
  created=$(gh api "repos/$REPO/actions/runs/$id" 2>/dev/null | jq -er '.created_at') || {
    BASE_LABEL="run $id could not be read"
    return 1
  }
  TESTED_BASE=$(gh api "repos/$REPO/commits?sha=$BASE_REF&until=$created&per_page=1" 2>/dev/null | jq -er '.[0].sha') || {
    BASE_LABEL="no $BASE_REF commit found at or before $created"
    return 1
  }
  BASE_CREATED="$created"
  BASE_LABEL="the $BASE_REF commit $(short "$TESTED_BASE") that CI run $id tested against"
}

# `#NNN` of the squash commit's first line, else the short sha.
pr_of() { # <path>
  gh api "repos/$REPO/commits?sha=$BASE_REF&path=$1&since=$BASE_CREATED&per_page=20" 2>/dev/null \
    | jq -r --arg base "$TESTED_BASE" '[.[] | select(.sha != $base)
        | (.commit.message | split("\n")[0] | ((capture("\\(#(?<n>[0-9]+)\\)$") | .n)? // null)) as $n
        | if $n then "#" + $n else .sha[0:7] end] | unique | join(", ")' 2>/dev/null
}

# The files changed on main since a commit, in the compare API's shape, from git:
# the API lists at most 300. Fails when this clone lacks the commit.
git_main_files() { # <sha>
  local names
  git fetch -q origin "+refs/heads/$BASE_REF:refs/remotes/origin/$BASE_REF" 2>/dev/null \
    && names=$(git -c core.quotePath=false diff --name-status -M "$1" "origin/$BASE_REF" 2>/dev/null) \
    && jq -Rn '[inputs | split("\t") | {filename: .[-1], previous_filename: (if length == 3 then .[1] else null end)}]' <<<"$names"
}

WAYS_OUT="if it conflicts, merge $BASE_REF into the branch and push; if it merges cleanly, test the combined tree and pass --tested-with <$BASE_REF sha>"

if [ -z "$files" ]; then
  fail "main moved: not checked, the PR's changed files could not be read"
else
  if [ -n "$TESTED_WITH" ]; then
    since="$TESTED_WITH"
    TESTED_BASE="$TESTED_WITH"
    BASE_LABEL="the $BASE_REF commit $(short "$since") whose merge with the PR the author, not CI, tested"
  elif tested_base; then
    since="$TESTED_BASE"
  elif cmp_json=$(gh api "repos/$REPO/compare/$BASE_REF...$HEAD?per_page=1" 2>/dev/null) \
    && since=$(jq -er '.merge_base_commit.sha' <<<"$cmp_json" 2>/dev/null); then
    BASE_CREATED=""
    BASE_LABEL="the merge base $(short "$since") (the tested $BASE_REF commit could not be determined: $BASE_LABEL)"
  else
    since=""
  fi
  if [ -z "$since" ]; then
    fail "main moved: no base to compare $BASE_REF against could be found"
  elif ! raw=$(api "repos/$REPO/compare/$since...$BASE_REF?per_page=100") || ! main_files=$(jq -s '[.[].files[]? | {filename, previous_filename}]' <<<"$raw" 2>/dev/null); then
    fail "main moved: the files changed on $BASE_REF since $(short "$since") could not be read"
  elif [ -n "$TESTED_WITH" ] && ! jq -es 'length > 0 and all(.[]; .status == "ahead" or .status == "identical")' <<<"$raw" >/dev/null 2>&1; then
    fail "main moved: --tested-with $(short "$since") is not a commit on $BASE_REF"
  # A rename counts under both names, so a Markdown name that either side renames from or to
  # a code file is not left out: the merge carries the other side's edit into code. The lists
  # go in on stdin, not as arguments: a compare with large patches overflowed the argument
  # limit, jq failed, and an empty overlap passed.
  elif [ "$(jq 'length' <<<"$main_files")" -ge 300 ] && ! main_files=$(git_main_files "$since"); then
    fail "main moved: $BASE_REF changed 300 or more files since $(short "$since"), the most the compare API lists, and git could not list them (does this clone hold that commit?); $WAYS_OUT"
  elif ! overlap=$(printf '%s\n%s\n' "$files" "$main_files" | jq -sr '
      def names: map(.filename, .previous_filename) | map(select(. != null)) | unique;
      def untested: endswith(".md") or . == "mutation-accepted.tsv";
      (.[0] | names) as $a | (.[1] | names) as $b
      | (add | map(select([.] | names | all(untested) | not)) | names) as $code
      | ($a - ($a - $b)) as $both
      | ($both - $code | join(", ")), ($both - ($both - $code) | .[])'); then
    fail "main moved: comparing the PR's files with $BASE_REF's failed"
  else
    [ -n "$TESTED_WITH" ] && BASE_CREATED=$(jq -rs '.[0].base_commit.commit.committer.date // ""' <<<"$raw")
    moved=$(jq 'length' <<<"$main_files")
    # The first line is the overlap left out, the rest the overlap that counts.
    {
      IFS= read -r left_out
      overlap=$(cat)
    } <<<"$overlap"
    if [ -z "$overlap" ]; then
      pass "main moved: none of the $moved file(s) changed on $BASE_REF since $BASE_LABEL is a PR file${left_out:+ that CI tests (left out: $left_out)}; no re-merge needed"
    else
      fail "main moved: $(wc -l <<<"$overlap" | tr -d ' ') PR file(s) changed on $BASE_REF since $BASE_LABEL; $WAYS_OUT:"
      while IFS= read -r f; do
        prs=""
        [ -n "${BASE_CREATED:-}" ] && prs=$(pr_of "$f")
        printf '        %s%s\n' "$f" "${prs:+  (${prs})}"
      done <<<"$overlap"
    fi
  fi
fi

# ── the last completed CI run on main ──────────────────────────────
# One page, newest first: `--paginate` would walk every run the repo has. A full
# page, because each push to main cancels the run before it, so a busy day buries
# the last finished run under more than ten cancelled ones. No `status=completed`
# in the query: GitHub's status-filtered listing has left a finished run out for
# most of an hour, so the jq picks the completed runs instead.
if ! raw=$(gh api "repos/$REPO/actions/workflows/ci.yml/runs?branch=$BASE_REF&event=push&per_page=100" 2>/dev/null) \
  || ! run=$(jq -c '[.workflow_runs[]? | select(.status == "completed" and .conclusion != "cancelled")] | first // empty' <<<"$raw" 2>/dev/null); then
  fail "$BASE_REF CI: the ci.yml runs could not be read"
elif [ -z "$run" ]; then
  fail "$BASE_REF CI: no completed, non-cancelled ci.yml push run found"
else
  read -r rid rconc rsha rurl < <(jq -r '[.id, .conclusion, .head_sha, .html_url] | join(" ")' <<<"$run")
  if [ "$rconc" = "success" ]; then
    pass "$BASE_REF CI: run $rid on $(short "$rsha") succeeded ($rurl)"
  else
    fail "$BASE_REF CI: run $rid on $(short "$rsha") concluded $rconc ($rurl)"
  fi
fi

if [ "$FAILED" -ne 0 ]; then
  echo "not ready to merge"
  exit 1
fi
echo "ready to merge"
[ "$MERGE" = true ] || exit 0

# ── the merge ──────────────────────────────────────────────────────
answer=$(gh api -X PUT "repos/$REPO/pulls/$PR/merge" -f merge_method=squash -f sha="$HEAD" 2>&1)
if ! sha=$(jq -er 'select(.merged == true) | .sha' <<<"$answer" 2>/dev/null); then
  fail "merge: $answer"
  exit 1
fi
echo "merged #$PR as $sha"
