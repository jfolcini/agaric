---
name: batch-issues
description: Runs a sweep of the Agaric backlog as an orchestrator — picks items (plan issues, regular issues, code-scanning or Dependabot alerts, PRs nobody works on), assigns each to a builder session that owns it until it has merged and its issue is closed out, and steps in only when a builder is stuck or the maintainer has to decide. Use when the user asks to work the backlog, ship a batch, or process several issues; one item in one session is ship-issue.
---

# Batch issues

You assign; builders own. A builder takes its item from the claim to the merged PR, the green `main` after it and the closed issue, through [ship-issue](../ship-issue/SKILL.md) under [agaric-pr](../agaric-pr/SKILL.md)'s rules, and makes every decision on the way that is not the maintainer's. You pick the items, write the briefs, bring the maintainer what only they can decide, and close the builders that are done. Whatever has to pass through you waits for you, so let nothing else pass through you. An idea not yet a `plan` issue goes to [design-feature](../design-feature/SKILL.md) first. Three deletions and a one-line fix is a good batch; a framework is not.

## 1. Pick

An item is one of:

- a `plan` issue (group 3–6 sub-items), or any other issue (its own PR);
- an open PR by `dependabot[bot]` or `jfolcini` that no live session works on; an outside contributor's PR is left alone. A Dependabot PR that moves half of a coupled stack (`AGENTS.md` § Coupled Dependency Updates; Dependabot cannot group the npm and Cargo halves) is completed on its branch or closed, not merged on green: only `build`, `android-build` and `e2e-tauri-gate` see the mismatch;
- an alert (`gh api repos/jfolcini/agaric/code-scanning/alerts?state=open`, `…/dependabot/alerts?state=open`): a real bug is fixed; a false positive goes to the maintainer with the reason, and is dismissed only on their yes. A CodeQL rule that has only raised false positives is excluded in `.github/codeql/codeql-config.yml`; the exclusion closes nothing, so ask to dismiss its open alerts too, and expect a moved file to re-raise dismissed alerts under new numbers;
- the pending review notes on #7338, once a few have piled up: ONE PR, `chore: pending review notes`, that ticks each line with its number. A note earns its place as any finding does (agaric-pr § Disposing of a finding); one whose premise is wrong is struck through with what was checked, and one that needs the maintainer gets a comment there and waits. That PR's own non-blocking notes are dropped.

Split so that builders do not meet: by domain or file boundary, never "refactor X across the codebase". An item that touches a builder's files is that builder's next item: two PRs over the same files cost a conflict, a push and a full CI run each. A change that sweeps the whole app starts when little else is open. Prefer one PR with a coherent set of changes over several small ones.

## 2. Assign

In a cloud session a builder is a subsession (`create_session`) with a container of its own: start one for every item whose files no other builder owns. The wait for room in CI (agaric-pr § Open the PR) paces them, not you. Elsewhere builders are subagents: [subagent-builders](references/subagent-builders.md).

The brief is the preamble below, then the item. It names the issue, what is in and out of scope, and every maintainer's decision the item needs; it does not say how to build. Hand data over through an issue comment: a subsession cannot read your files.

```text
You are a builder. The maintainer of jfolcini/agaric started this sweep; session <your id> assigned you the item below and does not supervise you. Read AGENTS.md, then take the item through every step of .claude/skills/ship-issue/SKILL.md. It is yours until its PR has merged, `main` is green with it and its issue is closed out. Nobody tells you about a conflict, a red check, a review or whose turn it is: you watch your PR (agaric-pr § Watch your PR), fix what it shows at once, and merge it. Decide what the repo's rules and common practice settle, and write the choice in the PR. Only what agaric-pr § What you decide leaves to the maintainer goes back: go on with the rest, and end your turn with that one question. Have one PR open at a time, and put what you finish meanwhile into the next one. Use `gh api` (REST) only. Your reviewer runs on <model> at <effort>. Your last message is the report: PRs merged, what is left out and why, checks only a real device can make, questions for the maintainer.
```

Give the builder the cheapest model that can do the item well. Score each item on cost (files, diff size, toolchain) and risk (migrations, materializer or concurrency, security paths, cross-cutting refactors, ambiguous scope); risk wins. Each cell is a model and its effort.

| Item | Builder | Reviewer |
| --- | --- | --- |
| Rote or mechanical (read-only discovery, rename, comment sweep, copy, dep bump) | `haiku` · `high` | `sonnet` · `high` |
| Easy (docs, small UI polish, a one-file fix whose scope is obvious) | `sonnet` · `high` | `sonnet` · `high` |
| Typical scoped fix or feature in one domain: the default | `opus` · `high` | `opus` · `high` |
| Toughest (migration, materializer, sync or concurrency, security, cross-cutting, ambiguous scope, a root cause that defeated `opus`) | `fable` · `high` | `opus` · `xhigh` |

Pick a row other than the default only when the item clearly sits in it; unsure, one row up. Fable's reviewer is a second model, so the two do not share blind spots. Rerun a `haiku` answer that comes back thin or contradicts the code on `sonnet`.

## 3. Leave them alone

Keep one task per builder in the Task tools (it survives `/compact`), and one Monitor on `bash scripts/watch-prs.sh`. What it prints is each builder's to handle; you read it for what stands still. Look at the builders' status (`list_sessions` with `children: true`) when one ends, or every half hour. Step in only when:

- **A builder asks.** Answer what the rules settle; take the rest to the maintainer, with your recommendation.
- **A PR has shown the same conflict or red check for half an hour.** Read what its builder is doing (`list_events`) before you write to it: usually the fix is under way.
- **A builder has died or keeps failing.** Relaunch the item, one model row up if it kept failing, with what the first one found.
- **Two builders work on the same cause or the same file.** Give it to one and tell the other.

Everything else you leave to them. In particular, do not hand out an order or a time to push, hold a fix back until another PR has merged, relay what a builder's own watch shows it, convert its PR to a draft, or test, push to or merge its PR. An order spares a few CI runs and leaves the PRs standing there in conflict and red, with nobody working on them. A PR waits for another one only when it is built on that one's branch, and its brief says so.

## 4. Close out

When a builder has reported, check its claims (the PR merged, `main`'s run with it green, the issue's boxes ticked), note its questions for the maintainer, and give it the next item in its area or archive it (`archive_session`): a finished session left open hides the ones still working. Merged PRs are the measure of a sweep, not open ones: while finished branches wait for room in CI, start nothing new.

Every quantitative claim names its population ("94% of mutants" over which files?), and a relayed claim (reviewer, changelog, builder) is unverified until you check it.
