---
name: agaric-pr
description: The rules every Agaric pull request follows from claim to merge — premise check and claiming an issue, red-first tests, siblings and stale copies, disposing of a finding, the session log, commit and push, opening the PR, the reviewer bot's notes, and merging. Loaded by ship-issue, review-branch and batch-issues; read it before claiming an issue, pushing a branch, or merging a PR in this repo.
user-invocable: false
---

# Agaric PR rules

One place for each rule a PR follows, whichever workflow drives it. `AGENTS.md` sets the standards; this file adds what the PR workflow needs on top. [pitfalls](../batch-issues/references/pitfalls.md) holds the recovery for each trap named here and the `gh api` form of every command in a cloud session, where `gh pr` and `gh issue` fail.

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

Everything else is fixed in-PR or dropped: a redundant field, an unmeasured double walk, a diagnostic's readability, a deliberate trade, "worth doing if this is ever extended", a follow-up about machinery this PR added. A TODO is not a disposition.

A fix is done when `git diff` shows it and the same shape has been grepped across the diff and its sibling paths.

## Session log

One log per PR, written when you commit it, in the shape [session-log](../batch-issues/references/session-log.md) gives; `node scripts/next-session-log.mjs` prints its number unless a brief assigned one.

## Commit and push

- Stage by path (`git add -A -- <paths>`). Confirm HEAD advanced (`git log --oneline -1`): a hook abort can be masked. Read the failing hook and fix its cause.
- After a Rust change, regenerate codegen ([codegen-and-sql](../batch-issues/references/codegen-and-sql.md)), then `SQLX_OFFLINE=true cargo check --workspace --all-targets`: a plain `cargo check` passes with a stale `.sqlx`, and `--tests` or nextest skip benches.
- Push with `scripts/push.sh` (`-u origin <branch>` the first time): it skips the verify for a push that only merges `origin/main` and confirms the branch landed by comparing the remote ref with HEAD. Where it skips that check (a tag, several refspecs, a delete), compare `git ls-remote origin <branch>` with `git rev-parse HEAD` yourself. Also skip the pre-push verify (`SKIP_CI_VERIFY`, `AGENTS.md` § Build Commands) when the box is already running a heavy build: CI is the gate.
- Branch from a current `origin/main`. After the first push, merge `main` in only when § Merge's overlap rule says so: every push is another full CI run. A clean merge can still bring new callers of what you removed or changed: `git diff <old-base> origin/main -S<symbol>`.
- Push a rebased branch with `scripts/push.sh --force-with-lease`: its verify reads the branch's own diff. A raw `git push`, or `SKIP_CI_VERIFY`, leaves prek's pre-push hooks reading every `main` commit since your last push; to skip the verify on such a branch, push with `--no-verify` and say so.
- Keep refactors and features in separate commits.

## Open the PR

Open it ready for review: `gh api repos/jfolcini/agaric/pulls -f base=main -f head=<branch> -f title='<title>' -F body=@<path>`. The body says `Closes #N` only when the PR finishes the issue; partial work says `Refs #N` and leaves a status comment on the issue. GitHub ignores negation, so "not `Closes #N`" still closes it. Write the body to the path `scripts/scratch-file.sh new pr-body` prints and pass that literal path: the scratchpad is shared by every agent in the session, so a generic name or a path found again with `ls -t` can ship another PR's body. Replace a wrong body at once: `gh api -X PATCH repos/jfolcini/agaric/pulls/<n> -F body=@<path>`.

## The reviewer bot's notes

`agaric-reviewer` usually reviews within a couple of minutes of the PR opening; it skips a Markdown-only diff. Read it then, body and inline comments (`gh api repos/jfolcini/agaric/pulls/<n>/reviews`, `…/pulls/<n>/comments`): fix its notes and push once, while the first CI run is still young. One such round per PR. Of a note that lands after that window, a concrete failure gets a fix commit before the merge, and anything else goes on the pending-notes issue #7338 as one line, `- [ ] #<PR> <path> — <note> (<date>)`.

After each push that answers the bot, add the `re-review` label (`gh api repos/jfolcini/agaric/issues/<n>/labels -f 'labels[]=re-review'`): a push alone does not re-run the review, and `just merge-ready` wants its approval on the current head.

## Merge

Merging is this workflow's step; the ruleset needs no human approval.

1. `just merge-ready <pr>` passes. It reads the required checks on the PR's head sha, the reviewer's approval, `mergeable_state`, whether a PR file changed on `main` since the base CI tested, and the last completed `main` run. Read CI through it. A stacked PR gets no CI and fails here (pitfalls).
2. `gh api -X PUT repos/jfolcini/agaric/pulls/<n>/merge -f merge_method=squash -f sha=<the head it checked>`, so a push after the check is refused instead of merged unseen.

When it does not pass:

- **A PR file changed on `main`:** `git merge --signoff origin/main` (or rebase), push, merge once green again. GitHub's "Update branch" writes a merge commit without `Signed-off-by`, which fails `dco`.
- **`main` is red:** fixing `main` comes first, in a small PR off `origin/main`.
- **CI is red:** read the failed job's log and push a fix. A failure the diff cannot have caused gets at most one re-run of the failed jobs, after the run completes (`POST actions/runs/<id>/rerun-failed-jobs`), beside a root-cause fix started at once.
- **CI is running:** leave it, and batch the round's fixes into one push; each push restarts `validate-all`.
