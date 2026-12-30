# Session 5608 — batch-issues assigns work, builders own it

Asked by the maintainer: the orchestrator assigns work and seldom coordinates; builders check their own PRs and know when to fix them.

What went wrong before: the skill had the orchestrator relay every conflict and turn a conflicting PR into a draft. On 30 December it also handed out an order, "push once after #x has merged", to save CI runs. Five of ten open PRs then stood in conflict and three were red, with the fixes finished and unpushed in their builders' trees.

- `batch-issues` is Pick, Assign, Leave them alone, Close out. It names the four cases in which the orchestrator steps in and what it never does. The part on subagent builders moved to its own reference file unchanged, but for what follows from the new split.
- What a builder needs for that is in `agaric-pr` (§ What you decide, § Watch your PR, who fixes a red `main`) and in `ship-issue` step 11, which closes the issue out.
- `scripts/watch-prs.sh <pr>` watches one PR and ends with its first line, so a background run wakes the session that owns it. Tried on PRs that were in conflict, red, ready, merged and still in CI.
- Session-log numbers are no longer handed out: a clash stops nothing since #8192.

Given up: merging several ready PRs as one tested tree. Each builder tests its own against `main`, which costs more local runs and needs nobody in the middle.
