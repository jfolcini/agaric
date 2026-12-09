---
name: batch-issues
description: Work the GitHub backlog in batches — pick an issue (plan-labelled, regular, or a code-scanning/Dependabot alert), build it with parallel subagents, test, review, log, commit, push, open a PR, and start the next batch without waiting for CI. Use when the user asks to work on issues, ship a batch, or process the backlog.
---

# Batch Issues

Plan → build (parallel) → test → review → log → commit → PR → next batch. Reconcile open PRs at batch boundaries, never by polling.

The bar for everything below is `AGENTS.md` § How we work. Three deletions and a one-line fix is a good batch; a framework is not.

References, loaded only when needed:

- `references/pitfalls.md` — failure modes with a concrete recovery (stacked PRs, Dependabot branches and lockfiles, moving-ref resets, lint traps, stale `dev.db`, baseline reds in a worktree, path-keyed guards, shell traps, branches and `gh` in a cloud session).
- `references/session-log.md` — session-log numbering and format.
- `references/codegen-and-sql.md` — `.sqlx` and specta regeneration.

## State and capacity

- Track loop state in the Task tools: one task per in-flight issue, one per pending-CI PR. It survives `/compact` (run it between batches, not mid-batch).
- Run builders, reviewers, and discovery in subagents so the orchestrator keeps only the plan, the task list, and the merge decisions.
- One heavy Rust build or gate per lock; fill the idle window with light work (frontend, docs, research). The lock is `scripts/heavy-lock.sh`, which the verify and the heavy `just` recipes already take; on a small box its machine-wide default is the one lock for everything. Otherwise builders run their own builds in the foreground under a lock per lane (`AGARIC_HEAVY_LOCK=/tmp/agaric-cargo-<lane>.lock`), one lane per two or three Rust builders and no more lanes than concurrent builds fit in memory: `flock` is not fair, so one lock shared by many builders starves some of them. A builder takes its lane's lock once for its gen-sqlx, tests, falsifications and clippy (`scripts/heavy-lock.sh bash -c '<chain>'`; the recipes inside it see the lock held and do not wait), not once per command. Benches and full-suite runs stay with the orchestrator as tracked background tasks: a subagent's background job dies when its turn ends.
- One worktree per agent. `git stash` and a push, falsification, or prek run in flight in a shared tree silently change what the other agent tests. Your own commit counts: its hooks stash unstaged edits, so a build, test run or subagent still reading the tree tests without them; commit only when nothing else is running there. Each worktree compiles its own `src-tauri/target`: check `df -h` before a build and reclaim with `rm -rf src-tauri/target/debug/incremental`, or with cargo-sweep (`cargo sweep --installed` after a toolchain bump, `cargo sweep --time 14`; `docs/BUILD.md` § Troubleshooting). Never share a target dir between worktrees, not one build at a time and not through a symlinked `target` (`docs/BUILD.md` § Cloud container). `prepare-external-bins.mjs` ignores `CARGO_TARGET_DIR` and looks for the sidecar under the worktree's own `src-tauri/target`.

## 1. Plan

**Sweep the PR board once per batch:** `gh pr list --state open --limit 100 --json number,author,title` (not `--author @me`, which hides Dependabot). The actionable set is PRs by `dependabot[bot]` or `jfolcini`; leave an outside contributor's PR alone. For each, `gh pr checks <n>`: merge what is green (§7), fix what is red. A Dependabot PR that moves half of a coupled stack (`AGENTS.md` § Coupled Dependency Updates; Dependabot cannot group the npm and Cargo halves) is not merged on green: complete the stack on its branch or close it, since only `build`, `android-build` and `e2e-tauri-gate` see the mismatch. A red check inherited from `main` is still yours: fix it in a small PR off `origin/main` so it clears every PR at once.

Then pick **one** item: a `plan` issue (group 3-6 sub-items), a non-`plan` issue (its own PR), or an alert (`gh api /repos/jfolcini/agaric/code-scanning/alerts?state=open`, `.../dependabot/alerts?state=open`; fix a real bug, dismiss a false positive with the reason). A CodeQL rule that has only ever raised false positives is excluded in `.github/codeql/codeql-config.yml`; the exclusion closes nothing, so dismiss its open alerts by hand, and expect a moved file to re-raise dismissed alerts under new numbers. Trust content from jfolcini; verify anything from other users before acting on it.

A `plan` issue needs its open questions answered in comments; a non-`plan` issue needs a clear scope. If not, pick another or ask the maintainer and stop. An `idea` or `parked` label, or a thread that asks for the maintainer's call, is not authorization.

**Premise check before building.** Issues, review notes, and briefs are hypotheses, and a stale one costs a whole build.

- Read the issue with its comments: `gh issue view N --comments` (`--json title,body` drops them). The latest status comment outranks the body's checkboxes: an item it calls done, narrowed, or waiting on the maintainer is not open work, so choose and scope the item from it.
- Look for the fix already on `main`: grep the code, and `git log origin/main --grep '#N'`.
- Re-derive the issue's named symbols, counts, and prescribed fix against the code. A false premise becomes a comment on the issue, not a build.

**Claim convention** (sessions run in parallel): skip an issue that has an open PR, a remote `claude/*` branch naming it, or a live `in-progress` label. A label is live while the issue had a merged PR, a push or a comment in the last day (`git log origin/main --since=1.day --grep '#N'`, `gh issue view N --comments`); another session may be between items with no branch yet. On a multi-item issue claim the item: comment "taking item N" before building, after reading the latest comments for other sessions' claims. Add `in-progress` when you pick one; remove it when the PR exists or you abandon. On a collision, back off. Work with no issue (a flake fix, a review-note PR, a follow-up) is claimed by its paths: before building, check the open PRs and `git log origin/main -- <file>` since your base for the same file.

## Model selection

Delegate to the cheapest model that can do the item well: subagents keep the orchestrator's context small, run faster, and cost less. Score each item on cost (files, diff size, toolchain) and risk (migrations, materializer/concurrency, security paths, cross-cutting refactors, ambiguous scope). Risk wins.

Each cell is a model and the Agent tool's `effort`. A harness whose Agent tool has no `effort` parameter takes it from an agent definition's `effort:` frontmatter instead; with neither, the subagent runs at its default effort and only the model column applies.

| Item | Builder | Reviewer |
| --- | --- | --- |
| Rote or mechanical (read-only discovery with the Explore agent, rename, comment sweep, copy, dep bump) | `haiku` · `high` | `sonnet` · `high` |
| Easy (docs, small UI polish, a one-file fix whose scope is obvious) | `sonnet` · `high` | `sonnet` · `high` |
| Typical scoped fix or feature in one domain: the default | `opus` · `high` | `opus` · `high` |
| Toughest (migration, materializer, sync or concurrency, security, cross-cutting, ambiguous scope, a root cause that defeated `opus`) | `fable` · `high` | `opus` · `xhigh` |

- **Opus `high` is the default.** Pick another row only when the item clearly sits in it.
- **Fable takes the toughest items**, where a wrong build costs more than the model does. Its reviewer is `opus`, a second model, so builder and reviewer do not share blind spots.
- **Haiku does rote work only.** Rerun on `sonnet` when its answer comes back thin or contradicts the code.
- **Explore and Plan agents cannot write files** (they have no Write or Edit tool). Brief them to return the result in their final message, or use a general-purpose agent when a file must exist.

Unsure: one row up. A builder that keeps failing is relaunched one row up (`haiku` → `sonnet` → `opus` → `fable`), not retried.

## 2. Build

Split by domain or file boundary, up to 6 subagents owning at most 6 files each, launched together, each in its own worktree; Rust builders compile one at a time per lock (§ State and capacity). Never hand "refactor X across the codebase" to one subagent.

Worktree: `git fetch origin && git worktree add ../wt-x -b <branch> origin/main`, then `bash scripts/seed-worktree.sh` from inside it (a fresh worktree lacks `node_modules`, `src-tauri/.env`, and `dev.db`). Cut it from the branch that holds the code you build on, which is not `origin/main` when that code is still in an open PR. While builders run, do a second independent issue rather than waiting. Each item gets its own `claude/<issue>-<slug>` branch and PR, and up to 10 PRs may be open at once; a cloud session's designated branch is one of those branches, not a cap on how many the session opens.

Builders run targeted tests, plus `npm run typecheck` for TS (vitest does not type-check). The reviewer runs the inner-loop gates once per item over the committed branch (`AGENTS.md` § Running tests efficiently; the full suites are CI's). `just check-fe` and `just check-be` take no range and test only uncommitted work, so run their parts: `npm run typecheck`, `just lint` and `just test-fe-related --range origin/main...HEAD`; for Rust, `just clippy` and `just test-be-related --range origin/main...HEAD`. Then the manual-stage hooks for the files the item touches, and the e2e specs `just e2e-related --range origin/main...HEAD --run --run-bridge` selects (Playwright on the worktree's own `PW_PORT`, WebdriverIO with `just e2e-real` when it selects a few specs; where it says "the whole lane", CI's run is the check and the PR does not merge while that lane is red).

Prompt skeleton; keep the git and background lines verbatim:

```text
**Task:** [one line]
**Working directory:** <this agent's worktree>
**Setup:** . "$HOME/.cargo/env"; run each Rust chain as `AGARIC_HEAVY_LOCK=/tmp/agaric-cargo-<lane>.lock scripts/heavy-lock.sh bash -c '<chain>'`, held once for a whole chain   (Rust only)
**Files to create/modify:** path — what
**Premise check:** before editing, confirm the issue's claims (named symbols, call sites, the prescribed fix) against the current code, and list every caller or writer you will touch. If a claim is false, stop and report instead of building.
**Red first:** for a behaviour change, write the failing spec before the fix in the change's lane (e2e spec, vitest or Rust test, or conformance fixture), run it and see the assertion you predicted fail, then implement. Report the command and that red; the reviewer re-runs it.
**Siblings and stale copies:** fix the twin paths of what you change (journal day / week / page editor, single / bulk, local / sync / MCP) or say why not. After changing a name, shape, scope or number, grep the old words across comments, test comments, `docs/`, tool descriptions, workflow comments and the specs in `e2e/` and `e2e-tauri/` (a label, testid or placeholder, or the flow a control sat in: a PR runs only the specs tagged with its areas), and fix every copy. Comments carry the why; measurements and run ids go in your report.
**Ladder:** read the code you touch first, then stop at the first rung that holds — not needed / already in the codebase / stdlib or platform / installed dependency / one plain line / the minimum that works. Validation, data loss, security, a11y and a red test are never the corner you cut. Names carry the what; a comment only for a why the code cannot show.
**Do NOT modify:** AGENTS.md; anything outside the list above. An existing test under `e2e/**`, `e2e-tauri/**` or `src/**/__tests__/**` changes only where the issue changes the behaviour it asserts: name each such test and the old and new assertion in your report. A test that goes red for any other reason is a finding, not an edit.
**Do NOT run any git command** (stash/reset/checkout/add/commit); only edit files.
**NEVER use background execution or monitors**; run every command in the foreground, read the output before your final message, and do not end while anything is pending.
**Verification (targeted):** `just check-fe` | `just check-be` (or `cargo nextest run --workspace -E '<filter>'` / `npx vitest run <paths>` for one test); then `just e2e-related --range origin/main...HEAD --run --run-bridge` (Playwright with this worktree's `PW_PORT`; `--run-bridge` runs the `REAL_BACKEND_SPECS` specs, which the mock run skips; WebdriverIO specs it prints run with `just e2e-real`)
**Success:** targeted tests pass (and select more than zero tests); follows AGENTS.md; no new warnings; each falsification ran as one shell command that restores on exit (AGENTS.md § Acceptance is falsification), and no stub is left in the tree.
```

## 3. Test

Every new or changed path gets a test that was shown red (`AGENTS.md` § Acceptance is falsification). Before every push, and before building on an inherited uncommitted diff, `git diff origin/main | grep -nE 'FALSIF|TEMPORARY|MUTATION|if false'` must print nothing.

Check `uptime` before a timing- or timeout-sensitive run: on a loaded box a timing is not a measurement, and a timeout is rerun alone, not raised. A failure called a known flake names its open issue (`src/__tests__/AGENTS.md` standard 6); there is no flake list to put it on, so reproduce it under load and fix the cause, or file it. A change to SQL an SLO probe or perf gate times merges on a branch dispatch of the bench lanes (`src-tauri/benches/AGENTS.md`), which PR CI never runs. Dispatch `scheduled-deep-checks.yml` only with `lanes=` the lane you changed; it refuses `all`.

Never edit an existing test or fixture so a new change passes: a green test gone red is the finding. The exception is a test that pins the behaviour the issue asks to change. The reviewer judges that the old assertion was the old behaviour and not a contract the change breaks, and the PR body lists each edited assertion; this needs no maintainer sign-off. Beyond the shapes `AGENTS.md` rejects, reject an assertion true for two reasons (a negative assertion that a different early return also satisfies). "I broke the fix and the test went red" proves something covers it, not that this code does; when two guards overlap, disable them one at a time and together.

## 4. Review

As each build finishes, commit it in its worktree, then launch its reviewer (a different subagent) while other builds continue. The reviewer re-reads cited sources, re-runs tests and the stated red, checks load-bearing claims against the real dependency source, and runs the gates in §2.

Builder output is a hypothesis: a "fixed" that is not in `git diff` is not fixed. When a reviewer names a defect, grep for the same shape across the diff and its sibling code paths before calling it fixed. The reviewer also greps the diff's removed names, numbers and paths for copies that survive in comments and docs.

When an agent dies (session limit, container restart), its edits survive in its worktree. Resume it with SendMessage, or start one continuation agent there that "reviews the inherited diff critically, fixes what is wrong, verifies in the foreground" and doubles as the reviewer. The continuation first diffs the dead agent's falsification backups (`/tmp/*.bak`, the scratchpad) against the tree, then reads the whole inherited diff for debug output (`console.*`, `dbg!`, `println!`) and hunks that belong to another issue: none of these carries a marker the stub grep matches. Either way, the verification still has to be run.

Review two dimensions: technical (correctness, tests, `AGENTS.md` conventions, stays within existing abstractions) and, for user-facing changes, UX (discoverability, consistency, touch parity, empty states, keyboard). In both, a helper, option, branch, abstraction, or paragraph the fix did not need is a finding whose disposition is delete; a comment that narrates the code is delete or rename.

### Disposing of a finding

Exactly one of three, and filing is the last resort:

1. **Fix it in this PR** — anything with a concrete failure, any mechanical cleanup, and anything the ladder would have skipped. Size is not the test.
2. **A code comment** — a deliberate trade, a non-obvious invariant, a "why not X".
3. **An issue** — only with a user-visible failure you are deferring, something that blocks planned work, or a design decision a reviewer cannot make. Name who is hurt and how.

Do not file for a redundant field, an unmeasured double walk, the readability of a diagnostic, a trade the PR made on purpose, or "worth doing if this is ever extended". Follow-ups about machinery the same PR added (its diagnostics, its guards) are churn; fix in-PR or drop. Never a TODO.

## 5. Log

The orchestrator writes one session log per PR (`references/session-log.md`).

## 6. Commit and push

- Stage by path (`git add -A -- <paths>`), never bare `git add -A`.
- Confirm HEAD advanced (`git log --oneline -1`) before pushing; a hook abort can be masked. Read the named failing hook and fix its cause.
- After a Rust change, regenerate codegen (`references/codegen-and-sql.md`), then run `SQLX_OFFLINE=true cargo check --workspace --all-targets`: a plain `cargo check` passes with a stale `.sqlx`, and `--tests` or nextest skip benches.
- Push with `scripts/push.sh`: it skips the verify for a push that only merges `origin/main` and confirms the branch landed by comparing the remote ref with HEAD. Where it skips that check (a tag, several refspecs, a delete), compare `git ls-remote origin <branch>` with `git rev-parse HEAD` yourself. Also skip the pre-push verify (`SKIP_CI_VERIFY`, `AGENTS.md` § Build Commands) when the box is already running a heavy build: CI is the gate.
- Before the first push, branch from or merge a current `origin/main`. After that, merge `main` in only when §7's overlap rule says so: every push is another full CI run, and CI capacity is the bottleneck (`AGENTS.md` § Pre-commit & CI). A clean merge can still bring new callers of what you removed or changed: `git diff <old-base> origin/main -S<symbol>`.
- Push a rebased branch with `scripts/push.sh --force-with-lease`: its verify reads the branch's own diff. A raw `git push`, or `SKIP_CI_VERIFY`, leaves prek's pre-push hooks reading every `main` commit since your last push, so a branch with no Rust compiles `main`'s; to skip the verify on such a branch, push with `--no-verify` and say so.
- Keep refactors and features in separate commits.

## 7. Open the PR, then move on

`gh pr create --base main --head <branch>`, ready for review rather than a draft, with `Closes #NN` only when the PR finishes the issue; partial work says `Refs #NN` and leaves a status comment on the issue. GitHub ignores negation: "not `Closes #NN`" in a body still closes it. Write the body to the path `scripts/scratch-file.sh new pr-body` prints and pass that literal path to `--body-file`, never a generic name or a path found again with `ls -t`: the scratchpad is per session, not per agent, and a shell variable does not outlive its tool call, so either ships another PR's body. Replace a wrong body at once: `gh api -X PATCH repos/jfolcini/agaric/pulls/<n> -F body=@<path>`.

The `agaric-reviewer` review usually lands within a couple of minutes of opening. Read it then, body and inline comments: fix its non-blocking notes and push once, with the `re-review` label, while the first CI run is still young; one such round per PR. A note that lands after that window goes on the pending-notes issue (#7338) as one line, `- [ ] #<PR> <path> — <note> (<date>)`.

Do not wait for CI. Record the PR as a task and start the next batch from the latest `origin/main`. Reconcile at the next batch boundary (or when the 10-PR cap blocks you):

- Green and mergeable → read the full `agaric-reviewer` body and inline comments first (`gh pr view <n> --json reviews --jq '.reviews[].body'`, `gh api repos/jfolcini/agaric/pulls/<n>/comments`). A finding with a concrete failure gets a fix commit before the merge; a non-blocking note goes on the pending-notes issue (#7338). Then merge it with `gh api -X PUT repos/jfolcini/agaric/pulls/<n>/merge -f merge_method=squash -f sha=<head you checked>` (`references/pitfalls.md`) once `validate-all`, `e2e-tauri-gate` and `dco` are green on that head. The ruleset needs no approval, so no admin bypass. Marking a draft ready and merging are this loop's steps; do not hand them back to the maintainer.
- Red → diagnose (`gh run view --log-failed`), push a fix, leave for the next sweep. A failure the diff cannot have caused gets at most one re-run of the failed jobs, after the run completes (`POST actions/runs/<id>/rerun-failed-jobs`), and a root-cause fix started at once (§3); never a second re-run or a manual workflow dispatch to get green.
- Changes requested → push the fix, then, once per pushed head, `gh pr edit <n> --add-label re-review` (`gh api repos/jfolcini/agaric/issues/<n>/labels -f 'labels[]=re-review'` if `gh pr edit` fails on the Projects (classic) error): a push alone does not re-run the review.
- Running → leave it. Batch review fixes into one push per round: each push restarts `validate-all`, so pushing every fix means no run ever completes.
- Behind `main` → merge as is, unless one of the PR's own files changed on `main` since the `main` commit its CI tested against. `just merge-ready <pr>` checks that, with the required checks on the PR's head sha (a missing one fails, and a stacked PR, which gets no CI, fails there: `references/pitfalls.md`), the approval on the head, `mergeable_state` and the last completed, non-cancelled `main` run (red means fixing `main` comes first), and names any overlapping files. Run it before every merge, and read CI by script through it rather than by hand. On overlap, `git merge --signoff origin/main` (or rebase), push, and merge once CI is green again. Never GitHub's "Update branch": its merge commit has no `Signed-off-by` and fails `dco`.

When the planned list is empty and only CI-pending PRs remain, pull the next backlog issue. Prefer one PR that carries a coherent set of changes over several small ones: each PR costs a full CI fan-out.

### The pending-notes issue

Issue #7338 holds every non-blocking note that missed its PR's window, one checklist line each. At a batch boundary, or once a few lines have piled up, clear it in ONE PR off a fresh `origin/main`, titled `chore: pending review notes`, with its own session log, and tick each line with that PR's number. A note earns its place on the same terms as any other finding (§4). A note whose premise is wrong is struck through on the issue with what you checked, not silently dropped. A note that needs the maintainer's decision gets a comment there and waits; ask in the session too when one is live. The notes PR's own non-blocking notes are dropped, not logged again.

## Principles

- Every quantitative claim names its population ("94% of mutants" over which files?). A relayed claim (reviewer, changelog, subagent) is unverified until you check it.
