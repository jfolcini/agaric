---
name: batch-issues
description: Runs a sweep of the Agaric backlog as an orchestrator — picks items (plan issues, regular issues, code-scanning or Dependabot alerts), hands each to a builder subsession or subagent that ships it as one PR, relays coordination between builders, and reconciles their PRs at batch boundaries without waiting on CI. Use when the user asks to work the backlog, ship a batch, or process several issues; one item in one session is ship-issue.
---

# Batch issues

You orchestrate; builders ship. Each item is one PR that a builder takes through [ship-issue](../ship-issue/SKILL.md)'s steps under [agaric-pr](../agaric-pr/SKILL.md)'s rules, reviewed by [review-branch](../review-branch/SKILL.md). You keep the plan, the task list, the coordination and the merge decisions. An idea not yet a `plan` issue goes to [design-feature](../design-feature/SKILL.md) first. Three deletions and a one-line fix is a good batch; a framework is not.

## Builders and reviewers

- In a cloud session, builders are subsessions (`create_session`): each gets its own container, so builds run side by side without sharing memory or a lock. Elsewhere they are subagents (§ Subagent builders).
- A reviewer is always a subagent: a builder subsession's own, in its container ([ship-issue](../ship-issue/SKILL.md) step 6), or yours when the builder is a subagent.
- Give each its model and effort from § Model selection (`create_session`'s `model` and `effort`, or the Agent tool's); a builder subsession's brief names its reviewer's.
- A brief is the preamble below, then the item text, kept apart, so one edit to the preamble reaches every builder.
- Hand data to a subsession through an issue comment: it cannot read your files or scratchpad.
- Give each builder its session-log number in the brief ([session-log](../agaric-pr/references/session-log.md)).

```text
You are a builder subsession, orchestrated by session <your id> on behalf of the maintainer of jfolcini/agaric. Read AGENTS.md, then follow .claude/skills/ship-issue/SKILL.md step by step on the item below. Use `gh api` (REST) only. Open your PR yourself once CI has room (agaric-pr § Open the PR); nobody hands out turns, except that it waits for <#PR, or none>. Have one PR open at a time, and put what you finish meanwhile into the next one. Your session log is <N>. Comment on issues; leave their bodies to the orchestrator. Message the orchestrator with send_message (session <your id>) once when the PR is open (number, one line), and once when it merges or is blocked.
```

## State and coordination

- Track the loop in the Task tools: one task per in-flight item, one per open PR. It survives `/compact`; run that between batches.
- Keep one Monitor on `bash scripts/watch-prs.sh` while a PR is open, and start it again when it expires. It reports merges, failed checks, conflicts, PRs that can merge, room in CI while drafts wait, and a red `main`. Subscribe to each PR you open yourself, and keep one `send_later` check-in armed as the fallback.
- A builder gets no event when its PR starts to conflict or when another PR merges, so pass both on. On a conflict, convert the PR to a draft, which stops a CI run that cannot lead to a merge, and tell the builder to merge `main`, push once and mark it ready. When the PR that another one waits for has merged, tell the waiting builder it can go.
- Every builder sees a red `main` and starts to look for its cause. Give it to one builder at once and tell the others to leave it alone.
- Builders open their PRs themselves; you only name the PR that one has to wait for. An orchestrator that hands out turns leaves the runners idle whenever it is busy.
- Merged PRs are the measure of a sweep, not open ones. While finished branches wait for room in CI, get the open PRs merged before you start another item.
- Builders cannot see each other's plans. When several work near the same files, keep a file-ownership table on the tracking issue, and relay what one needs from another.
- Tick an issue's checkboxes yourself, from the builders' reports.
- Close out a builder once its PR has merged and it has nothing left to do: archive its subsession (`archive_session`), or remove its subagent worktree (`git worktree remove ../wt-x`, which refuses while uncommitted work is left). A finished session left open hides the ones still working, and a finished worktree keeps its build on disk.

## 1. Plan

**Sweep the PR board once per batch** (`gh api` form in [pitfalls](../agaric-pr/references/pitfalls.md)). The actionable set is PRs by `dependabot[bot]` or `jfolcini`; leave an outside contributor's PR alone. Take each through agaric-pr § Merge: merge what is ready, fix what is red.

- A Dependabot PR that moves half of a coupled stack (`AGENTS.md` § Coupled Dependency Updates; Dependabot cannot group the npm and Cargo halves) is completed on its branch or closed, not merged on green: only `build`, `android-build` and `e2e-tauri-gate` see the mismatch.
- A red check inherited from `main` is yours to fix first (agaric-pr § Merge).

Then pick items: a `plan` issue (group 3–6 sub-items), a non-`plan` issue (its own PR), or an alert (`gh api repos/jfolcini/agaric/code-scanning/alerts?state=open`, `…/dependabot/alerts?state=open`; fix a real bug; for a false positive, give the maintainer the reason and dismiss it only on their yes). A CodeQL rule that has only raised false positives is excluded in `.github/codeql/codeql-config.yml`; the exclusion closes nothing, so ask to dismiss its open alerts too, and expect a moved file to re-raise dismissed alerts under new numbers. Claim each item yourself (agaric-pr § Premise check, § Claiming) before its builder starts.

## Model selection

Delegate to the cheapest model that can do the item well. Score each item on cost (files, diff size, toolchain) and risk (migrations, materializer or concurrency, security paths, cross-cutting refactors, ambiguous scope); risk wins. Each cell is a model and its effort.

| Item | Builder | Reviewer |
| --- | --- | --- |
| Rote or mechanical (read-only discovery, rename, comment sweep, copy, dep bump) | `haiku` · `high` | `sonnet` · `high` |
| Easy (docs, small UI polish, a one-file fix whose scope is obvious) | `sonnet` · `high` | `sonnet` · `high` |
| Typical scoped fix or feature in one domain: the default | `opus` · `high` | `opus` · `high` |
| Toughest (migration, materializer, sync or concurrency, security, cross-cutting, ambiguous scope, a root cause that defeated `opus`) | `fable` · `high` | `opus` · `xhigh` |

Pick a row other than the default only when the item clearly sits in it; unsure, one row up. Fable's reviewer is a second model, so the two do not share blind spots. Rerun a `haiku` answer that comes back thin or contradicts the code on `sonnet`, and relaunch a builder that keeps failing one row up rather than retrying it.

## 2. Build

Split by domain or file boundary, each builder owning at most 6 files, never one handed "refactor X across the codebase". In a cloud session, start a builder for every item whose files no other builder owns: each has its own container, and the wait for room in CI (agaric-pr § Open the PR) paces their PRs. An item that touches another builder's files goes to that builder: two PRs over the same files cost a conflict, a push and a full CI run each. Elsewhere run up to 6 at once, since they share one machine's memory and disk. Each item gets its own `claude/<issue>-<slug>` branch and PR; a cloud session's designated branch is one of them. A builder has one PR open at a time, and what it finishes meanwhile goes into its next one. A builder whose code depends on another open PR is cut from that PR's branch, and its reviewer gets `--base`. While builders run, plan the next item.

### Subagent builders

Outside a cloud session, builders are subagents in worktrees of their own: `git fetch origin && git worktree add ../wt-x -b <branch> origin/main`, then `bash scripts/seed-worktree.sh` inside it. A subagent edits and verifies; you write its session log, commit, push and launch its reviewer (a different subagent told to invoke `review-branch`), then take ship-issue steps 7–10 yourself. Explore and Plan agents have no Write or Edit tool: they return their result in their final message.

- Run one heavy Rust build or gate per lock, and fill the idle window with light work. On a box with room for more than one build, builders take a lock per lane (`AGARIC_HEAVY_LOCK=/tmp/agaric-cargo-<lane>.lock`), one lane per two or three Rust builders, no more lanes than concurrent builds fit in memory: `flock` is not fair, so one lock shared by many builders starves some. A builder holds its lane's lock once for its whole chain. Benches and full-suite runs stay with you as tracked background tasks, since a subagent's background job dies with its turn.
- One worktree per agent. A `git stash`, push, falsification or prek run in a shared tree changes what the other agent tests, and so does your own commit, whose hooks stash unstaged edits: commit only when nothing else runs there. Each worktree compiles its own `src-tauri/target`; check `df -h` before a build and reclaim with `rm -rf src-tauri/target/debug/incremental` or cargo-sweep (`docs/BUILD.md` § Troubleshooting). Keep target dirs apart, symlinks included; `prepare-external-bins.mjs` looks under the worktree's own `src-tauri/target`.
- An agent that dies leaves its edits in its worktree. Resume it with SendMessage, or start one continuation agent there that reviews the inherited diff critically, fixes what is wrong and verifies in the foreground. It first diffs the dead agent's falsification backups (`/tmp/*.bak`, the scratchpad) against the tree, then reads the whole diff for debug output (`console.*`, `dbg!`, `println!`) and hunks from another issue, none of which the stub grep catches.

Subagent brief; keep the git and background lines verbatim:

```text
**Task:** [one line]
**Working directory:** <this agent's worktree>
**Setup:** . "$HOME/.cargo/env"; run each Rust chain as `AGARIC_HEAVY_LOCK=/tmp/agaric-cargo-<lane>.lock scripts/heavy-lock.sh bash -c '<chain>'`   (Rust only)
**Files to create/modify:** path — what
**Rules:** `.claude/skills/agaric-pr/SKILL.md` § Premise check (last bullet), § Red first, § Siblings and stale copies. A false premise stops the build: report it.
**Ladder:** read the code you touch first, then stop at the first rung that holds (AGENTS.md § How we work).
**Do NOT modify:** AGENTS.md; anything outside the list above.
**Do NOT run any git command** (stash/reset/checkout/add/commit); only edit files.
**NEVER use background execution or monitors**; run every command in the foreground, read the output before your final message, and do not end while anything is pending.
**Verification:** `just check-fe` | `just check-be`, then `just e2e-related --run --run-bridge` with this worktree's `PW_PORT` (WebdriverIO specs it prints: `just e2e-real`).
**Report:** each red with its command, each existing test assertion changed (old and new), what you fixed in sibling paths, and the verification summary lines with test counts.
```

## 3. Reconcile

Do not wait for CI: record each PR as a task and start the next batch from the latest `origin/main`. At each batch boundary take every open PR through agaric-pr § Merge. When several are ready at once, for instance after a red `main`, squash each head onto `origin/main` in one local tree (`git merge --squash`, as GitHub will: a plain merge of branches that share commits can drop code without a conflict), test that once, and merge them one after another, each `--tested-with` the `main` the one before it left. Prefer one PR carrying a coherent set of changes over several small ones; each costs a full CI fan-out.

Issue #7338 holds every non-blocking note that missed its PR's window, one checklist line each. At a batch boundary, or once a few have piled up, clear them in ONE PR off a fresh `origin/main`, titled `chore: pending review notes`, with its own session log, and tick each line with that PR's number. A note earns its place as any finding does (agaric-pr § Disposing of a finding); one whose premise is wrong is struck through with what you checked. A note that needs the maintainer's decision gets a comment there and waits; ask in the session too when one is live. The notes PR's own non-blocking notes are dropped.

Every quantitative claim names its population ("94% of mutants" over which files?), and a relayed claim (reviewer, changelog, builder) is unverified until you check it.
