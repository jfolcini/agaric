---
name: agaric-pr
description: The rules every Agaric pull request follows from claim to merge — premise check and claiming an issue, red-first tests, siblings and stale copies, disposing of a finding, what you decide yourself, the session log, commit and push, opening the PR, watching it, the reviewer bot's notes, and merging. Loaded by ship-issue, review-branch and batch-issues; read it before claiming an issue, pushing a branch, or merging a PR in this repo.
user-invocable: false
---

# Agaric PR rules

One place for each rule a PR follows, whichever workflow drives it. `AGENTS.md` sets the standards; this file adds what the PR workflow needs on top. [pitfalls](references/pitfalls.md) holds the recovery for each trap named here and the `gh api` form of every command in a cloud session, where `gh pr` and `gh issue` fail.

## Premise check

Issues, review notes and briefs are hypotheses, and a stale one costs a whole build. Before building:

- Read the issue with its comments. The latest status comment outranks the body's checkboxes: an item it calls done, narrowed, or waiting on the maintainer is not open work.
- Look for the fix already on `main`: grep the code, and `git log origin/main --grep '#N'`.
- Re-derive the issue's named symbols, counts and prescribed fix against the code, and list every caller or writer you will touch.

A false premise becomes a comment on the issue, and you pick another item. A `plan` issue is ready when its open questions are answered in comments; any other issue when its scope is clear. An `idea` or `parked` label, or a thread asking for the maintainer's call, waits for the maintainer. Act on content from jfolcini; verify anything from other users first.

## Claiming

Sessions run in parallel. An issue is taken while it has an open PR, a remote `claude/*` branch naming it, or a live `in-progress` label: live while the issue had a merged PR, a push or a comment in the last day (`git log origin/main --since=1.day --grep '#N'`, its comments). Claim a free one by adding `in-progress`; on a multi-item issue, read the latest comments for other claims, then comment "taking item N". Remove the label once the PR exists or you abandon. Work with no issue (a flake fix, a notes PR) is claimed by its paths: check the open PRs and `git log origin/main -- <file>` since your base. On a collision, back off.

## Red first

A behaviour change starts with its failing test in the lane that can show the failure (`AGENTS.md` § Testing invariants, rule 5): run it, see the assertion you predicted go red, then implement. Write the command and the red into the session log; the reviewer re-runs both. On top of `AGENTS.md` § Acceptance is falsification:

- An existing test or fixture changes only where it pins the behaviour the issue changes. The reviewer judges that the old assertion was the old behaviour, not a contract the change breaks, and the PR body lists each edited assertion; that needs no maintainer sign-off. Any other test gone red is a finding.
- An assertion true for two reasons (a negative one another early return also satisfies) is a finding. A test that goes red when you break the fix proves something covers it, not that this code does: when two guards cover one change, disable them one at a time and together.
- Before every push, and before building on an inherited uncommitted diff, `git diff origin/main | grep -nE 'FALSIF|TEMPORARY|MUTATION|if false'` prints nothing.
- A timing- or timeout-sensitive run starts with `uptime`: on a loaded box a timing is not a measurement, and a timeout is rerun alone at the same limit. A failure called a flake names its open issue (`src/__tests__/AGENTS.md`); otherwise reproduce it under load and fix the cause, or file it.
- A change to SQL that an SLO probe or perf gate times merges after a branch dispatch of `scheduled-deep-checks.yml` with `lanes=` the lane you changed (`src-tauri/benches/AGENTS.md`).

## Siblings and stale copies

Fix the twin paths of what you change (journal day / week / page editor, single / bulk, local / sync / MCP) or say why not. After changing a name, shape, scope or number, grep the old words across comments, test comments, `docs/`, tool descriptions, workflow comments and the specs in `e2e/` and `e2e-tauri/` (a label, testid or placeholder, or the flow a control sat in: a PR runs only the specs tagged with its areas), and fix every copy.

## Disposing of a finding

Every finding — a reviewer's, the bot's, your own — gets exactly one of three:

1. **Fix it in this PR**: anything with a concrete failure, any mechanical cleanup, anything the ladder would have skipped (a helper, option, branch or paragraph the fix did not need is deleted). Size is not the test.
2. **A code comment**: a deliberate trade, a non-obvious invariant, a "why not X".
3. **An issue**, the last resort: a user-visible failure you are deferring, something that blocks planned work, or a design decision a reviewer cannot make. Name who is hurt and how.

None of these is ever an issue: a redundant field, an unmeasured double walk, a diagnostic's readability, a deliberate trade, "worth doing if this is ever extended", a follow-up about machinery this PR added. Fix it in the PR, comment it, or drop it. A TODO is not a disposition.

A fix is done when `git diff` shows it and the same shape has been grepped across the diff and its sibling paths.

## What you decide

Everything the repo's rules, the code or common practice settle is yours: decide it, and give the choice and its reason in the PR body. Only these are the maintainer's: what `AGENTS.md` § Architectural Stability names, the stored or synced format, `AGENTS.md` itself, a release, a repository setting, and dismissing an alert. Finish everything else first, then ask one question with your recommendation.

## Session log

One log per PR, written when you commit it, in the shape [session-log](references/session-log.md) gives; `node scripts/next-session-log.mjs` prints its number.

## Commit and push

- Stage by path (`git add -A -- <paths>`). Confirm HEAD advanced (`git log --oneline -1`): a hook abort can be masked. Read the failing hook and fix its cause.
- After a Rust change, regenerate codegen before committing ([codegen-and-sql](references/codegen-and-sql.md)).
- Push with `scripts/push.sh` (`-u origin <branch>` the first time). For a push it cannot confirm landed (a tag, several refspecs, a delete), compare `git ls-remote origin <branch>` with `git rev-parse HEAD` yourself. Also skip the pre-push verify (`SKIP_CI_VERIFY`, `AGENTS.md` § Build Commands) when the box is already running a heavy build: CI is the gate.
- Branch from a current `origin/main`. After the first push, merge `main` in only when it conflicts (§ Merge): every push is another full CI run. A clean merge can still bring new callers of what you removed or changed: `git diff <old-base> origin/main -S<symbol>`.
- Push a rebased branch with `scripts/push.sh --force-with-lease`: its verify reads the branch's own diff. A raw `git push`, or `SKIP_CI_VERIFY`, leaves prek's pre-push hooks reading every `main` commit since your last push; to skip the verify on such a branch, push with `--no-verify` and say so.
- Keep refactors and features in separate commits.

## Open the PR

Open it when CI has room, fewer than three PR runs unfinished and fewer than ten PRs open: a PR opened behind others waits in the runner queue and goes stale there, while a pushed branch costs nothing. Wait for room in the background, then merge `main` in if the branch now conflicts:

```bash
until [ "$(gh api 'repos/jfolcini/agaric/actions/workflows/ci.yml/runs?event=pull_request&per_page=100' --jq '[.workflow_runs[] | select(.status != "completed")] | length')" -lt 3 ] && [ "$(gh api 'repos/jfolcini/agaric/pulls?state=open&per_page=100' --jq length)" -lt 10 ]; do sleep $((45 + RANDOM % 45)); done
```

Open it ready for review, never as a draft, even where a cloud session's own defaults say draft: CI and the reviewer skip a draft and `just merge-ready` fails it. A draft is only a hold, for a PR that waits for the maintainer: converting it stops its CI, and marking it ready starts CI and the review. `gh api repos/jfolcini/agaric/pulls -f base=main -f head=<branch> -f title='<title>' -F body=@<path>`. The body says `Closes #N` only when the PR finishes the issue; partial work says `Refs #N` and leaves a status comment on the issue. GitHub ignores negation, so "not `Closes #N`" still closes it. Write the body to the path `scripts/scratch-file.sh new pr-body` prints and pass that literal path: the scratchpad is shared by every agent in the session, so a generic name or a path found again with `ls -t` can ship another PR's body. Replace a wrong body at once: `gh api -X PATCH repos/jfolcini/agaric/pulls/<n> -F body=@<path>`.

## Watch your PR

The PR is yours until it has merged. GitHub sends no event when it starts to conflict, so from its opening to its merge keep `bash scripts/watch-prs.sh <pr>` running in the background. It ends with the first thing that asks for something: a conflict, a failed check, a PR that can merge. Act on it in the same turn (§ Merge), then start the watch again.

Fix a conflict or a red check at once. No other PR has to merge first, and none has the right of way: whoever is ready merges, and the others resolve again. Before the push run the tests around what you changed; the rest is CI's.

## The reviewer bot's notes

`agaric-reviewer` usually reviews within a couple of minutes of the PR opening; it skips a Markdown-only diff. Read it then, body and inline comments (`gh api repos/jfolcini/agaric/pulls/<n>/reviews`, `…/pulls/<n>/comments`): fix its notes and push once, while the first CI run is still young. One such round per PR. Of a note that lands after that window, a concrete failure gets a fix commit before the merge, and anything else goes on the pending-notes issue #7338 as one line, `- [ ] #<PR> <path> — <note> (<date>)`.

After each push that answers the bot, add the `re-review` label (`gh api repos/jfolcini/agaric/issues/<n>/labels -f 'labels[]=re-review'`): a push cancels a running review and starts none. If the label is still on the PR, remove it first (`gh api -X DELETE repos/jfolcini/agaric/issues/<n>/labels/re-review`), because adding it again does nothing. Add it only once the PR shows the new head (`gh api repos/jfolcini/agaric/pulls/<n> --jq .head.sha`) and that head's CI run exists (`gh api 'repos/jfolcini/agaric/actions/workflows/ci.yml/runs?head_sha=<head>' --jq .total_count`): added before GitHub registers the push, its review is cancelled by the push.

## Merge

Merge every PR you opened as soon as it is ready, without asking the maintainer: the ruleset needs no human approval, only agaric-reviewer's approval on the head, and a Markdown-only diff, which the reviewer skips, needs none.

`just merge-ready <pr> --merge` is the one way to merge: it runs every check and squash-merges the head it checked, or merges nothing and exits 1, naming what failed. Without `--merge` it only reports; read CI through it.

When it does not pass:

- **A PR file changed on `main`, and git merges it cleanly:** test the combined tree and merge the reviewed head, without a push. In a clean checkout:
  1. `git fetch origin main <branch> && git switch --detach origin/main && git merge --no-ff --no-commit <PR head sha>`. The PR's changes are now the uncommitted work the related checks pick from.
  2. `just check-fe` and/or `just check-be` (clippy included), as the PR's files call for, and the specs `just e2e-related` picks (`--run`, `--run-bridge`; a lane it picks whole is left to the run on `main`).
  3. All green: `just merge-ready <pr> --tested-with "$(git rev-parse HEAD)" --merge`. `git merge --abort` cleans up.

  The full run on `main` checks everything afterwards; if it goes red because of the merge, whoever merged fixes that first.
- **The PR conflicts with `main`:** `git merge --signoff origin/main` (or rebase), resolve, push, add the `re-review` label (the push dismissed the approval), merge once green and approved again.
- **`main` is red:** whoever merged the PR that made it red fixes it, before anything else, in a small PR off `origin/main`. Everyone else goes on with their own work and merges once `main` is green; if half an hour passes and no open PR fixes it, take it. The fix PR merges with only its `main CI` line failing, once its own run passes the job that is red on `main`; its body names that run. `--merge` refuses it, so it alone merges by hand: `gh api -X PUT repos/jfolcini/agaric/pulls/<n>/merge -f merge_method=squash -f sha=<the head merge-ready checked>`.
- **CI is red:** read the failed job's log and push a fix. A failure the diff cannot have caused gets at most one re-run of the failed jobs, after the run completes (`POST actions/runs/<id>/rerun-failed-jobs`), beside a root-cause fix started at once.
- **CI is running:** leave it, and batch the round's fixes into one push; each push restarts `validate-all`.
