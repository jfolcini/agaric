---
name: batch-issues
description: Work the GitHub backlog in batches — pick an issue (plan-labelled, regular, or a code-scanning/Dependabot alert), build it with parallel subagents, test, review, log, commit, push, open a PR, and start the next batch without waiting for CI. Use when the user asks to work on issues, ship a batch, or process the backlog.
---

# Batch Issues

Plan → build (parallel) → test → review → log → commit → PR → next batch. Reconcile open PRs at batch boundaries, never by polling.

The bar for everything below is `AGENTS.md` § How we work. Three deletions and a one-line fix is a good batch; a framework is not. Every PR the loop opens follows [agaric-pr](../agaric-pr/SKILL.md), from claim to merge; this skill adds the orchestration. One item shipped in one session is [ship-issue](../ship-issue/SKILL.md).

References, loaded only when needed:

- `references/pitfalls.md` — failure modes with a concrete recovery (stacked PRs, Dependabot branches and lockfiles, moving-ref resets, lint traps, stale `dev.db`, baseline reds in a worktree, path-keyed guards, shell traps, branches and `gh` in a cloud session).
- `references/session-log.md` — session-log numbering and format.
- `references/codegen-and-sql.md` — `.sqlx` and specta regeneration.

## State and capacity

- Track loop state in the Task tools: one task per in-flight issue, one per pending-CI PR. It survives `/compact` (run it between batches, not mid-batch).
- Run builders, reviewers, and discovery in subagents so the orchestrator keeps only the plan, the task list, and the merge decisions.
- One heavy Rust build or gate per lock; fill the idle window with light work (frontend, docs, research). On a box with room for more than one build, builders run in the foreground under a lock per lane (`AGARIC_HEAVY_LOCK=/tmp/agaric-cargo-<lane>.lock`), one lane per two or three Rust builders and no more lanes than concurrent builds fit in memory: `flock` is not fair, so one lock shared by many builders starves some of them. A builder takes its lane's lock once for its gen-sqlx, tests, falsifications and clippy, not once per command. Benches and full-suite runs stay with the orchestrator as tracked background tasks: a subagent's background job dies when its turn ends.
- One worktree per agent. `git stash` and a push, falsification, or prek run in flight in a shared tree silently change what the other agent tests. Your own commit counts: its hooks stash unstaged edits, so a build, test run or subagent still reading the tree tests without them; commit only when nothing else is running there. Each worktree compiles its own `src-tauri/target`: check `df -h` before a build and reclaim with `rm -rf src-tauri/target/debug/incremental`, or with cargo-sweep (`cargo sweep --installed` after a toolchain bump, `cargo sweep --time 14`; `docs/BUILD.md` § Troubleshooting). Never share a target dir between worktrees, not one build at a time and not through a symlinked `target` (`docs/BUILD.md` § Cloud container). `prepare-external-bins.mjs` ignores `CARGO_TARGET_DIR` and looks for the sidecar under the worktree's own `src-tauri/target`.

## 1. Plan

**Sweep the PR board once per batch:** `gh pr list --state open --limit 100 --json number,author,title` (not `--author @me`, which hides Dependabot). The actionable set is PRs by `dependabot[bot]` or `jfolcini`; leave an outside contributor's PR alone. For each, run agaric-pr § Merge: merge what is ready, fix what is red. A Dependabot PR that moves half of a coupled stack (`AGENTS.md` § Coupled Dependency Updates; Dependabot cannot group the npm and Cargo halves) is not merged on green: complete the stack on its branch or close it, since only `build`, `android-build` and `e2e-tauri-gate` see the mismatch. A red check inherited from `main` is still yours: fix it in a small PR off `origin/main` so it clears every PR at once.

Then pick **one** item: a `plan` issue (group 3-6 sub-items), a non-`plan` issue (its own PR), or an alert (`gh api /repos/jfolcini/agaric/code-scanning/alerts?state=open`, `.../dependabot/alerts?state=open`; fix a real bug, dismiss a false positive with the reason). A CodeQL rule that has only ever raised false positives is excluded in `.github/codeql/codeql-config.yml`; the exclusion closes nothing, so dismiss its open alerts by hand, and expect a moved file to re-raise dismissed alerts under new numbers. Trust content from jfolcini; verify anything from other users before acting on it.

Before building, run agaric-pr § Premise check and § Claiming on it.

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

Builders run targeted tests, plus `npm run typecheck` for TS (vitest does not type-check). The reviewer runs the gates once per item over the committed branch, in [review-branch](../review-branch/SKILL.md) step 6.

Prompt skeleton; keep the git and background lines verbatim:

```text
**Task:** [one line]
**Working directory:** <this agent's worktree>
**Setup:** . "$HOME/.cargo/env"; run each Rust chain as `AGARIC_HEAVY_LOCK=/tmp/agaric-cargo-<lane>.lock scripts/heavy-lock.sh bash -c '<chain>'`, held once for a whole chain   (Rust only)
**Files to create/modify:** path — what
**Premise check:** before editing, run the last bullet of `.claude/skills/agaric-pr/SKILL.md` § Premise check. If a claim is false, stop and report instead of building.
**Red first:** for a behaviour change, follow `.claude/skills/agaric-pr/SKILL.md` § Red first. Report the command and that red; the reviewer re-runs it.
**Siblings and stale copies:** follow `.claude/skills/agaric-pr/SKILL.md` § Siblings and stale copies. Comments carry the why; measurements and run ids go in your report.
**Ladder:** read the code you touch first, then stop at the first rung that holds — not needed / already in the codebase / stdlib or platform / installed dependency / one plain line / the minimum that works. Validation, data loss, security, a11y and a red test are never the corner you cut. Names carry the what; a comment only for a why the code cannot show.
**Do NOT modify:** AGENTS.md; anything outside the list above. An existing test under `e2e/**`, `e2e-tauri/**` or `src/**/__tests__/**` changes only where the issue changes the behaviour it asserts: name each such test and the old and new assertion in your report. A test that goes red for any other reason is a finding, not an edit.
**Do NOT run any git command** (stash/reset/checkout/add/commit); only edit files.
**NEVER use background execution or monitors**; run every command in the foreground, read the output before your final message, and do not end while anything is pending.
**Verification (targeted):** `just check-fe` | `just check-be` (or `cargo nextest run --workspace -E '<filter>'` / `npx vitest run <paths>` for one test); then `just e2e-related --range origin/main...HEAD --run --run-bridge` (Playwright with this worktree's `PW_PORT`; `--run-bridge` runs the `REAL_BACKEND_SPECS` specs, which the mock run skips; WebdriverIO specs it prints run with `just e2e-real`)
**Success:** targeted tests pass (and select more than zero tests); follows AGENTS.md; no new warnings; each falsification ran as one shell command that restores on exit (AGENTS.md § Acceptance is falsification), and no stub is left in the tree.
```

## 3. Test

agaric-pr § Red first.

## 4. Review

As each build finishes, commit it in its worktree, then launch its reviewer while other builds continue: a different subagent, told to invoke [review-branch](../review-branch/SKILL.md) on the committed branch and its issue (with `--base` when the branch is cut from another open PR's).

Builder output is a hypothesis. Each finding, and each "fixed", goes through agaric-pr § Disposing of a finding.

When an agent dies (session limit, container restart), its edits survive in its worktree. Resume it with SendMessage, or start one continuation agent there that "reviews the inherited diff critically, fixes what is wrong, verifies in the foreground" and doubles as the reviewer. The continuation first diffs the dead agent's falsification backups (`/tmp/*.bak`, the scratchpad) against the tree, then reads the whole inherited diff for debug output (`console.*`, `dbg!`, `println!`) and hunks that belong to another issue: none of these carries a marker the stub grep matches. Either way, the verification still has to be run.

## 5. Log

The orchestrator writes one session log per PR, per agaric-pr § Session log.

## 6. Commit and push

agaric-pr § Commit and push.

## 7. Open the PR, then move on

Open each PR per agaric-pr § Open the PR, and answer the bot's first review per § The reviewer bot's notes.

Do not wait for CI. Record the PR as a task and start the next batch from the latest `origin/main`. Reconcile at the next batch boundary, or when the 10-PR cap blocks you, by taking each open PR through agaric-pr § Merge.

When the planned list is empty and only CI-pending PRs remain, pull the next backlog issue. Prefer one PR that carries a coherent set of changes over several small ones: each PR costs a full CI fan-out.

### The pending-notes issue

Issue #7338 holds every non-blocking note that missed its PR's window, one checklist line each. At a batch boundary, or once a few lines have piled up, clear it in ONE PR off a fresh `origin/main`, titled `chore: pending review notes`, with its own session log, and tick each line with that PR's number. A note earns its place on the same terms as any other finding (agaric-pr § Disposing of a finding). A note whose premise is wrong is struck through on the issue with what you checked, not silently dropped. A note that needs the maintainer's decision gets a comment there and waits; ask in the session too when one is live. The notes PR's own non-blocking notes are dropped, not logged again.

## Principles

- Every quantitative claim names its population ("94% of mutants" over which files?). A relayed claim (reviewer, changelog, subagent) is unverified until you check it.
