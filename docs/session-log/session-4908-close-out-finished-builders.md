# Session 4908 — Close out finished builders

The maintainer asked that sessions be archived once their work is fully done, and that the orchestration skill say so for both kinds of builder. Neither `batch-issues` nor `ship-issue` did: a sweep with a dozen builders left merged ones in the session list beside the working ones.

- `batch-issues` § State and coordination: once a builder's PR has merged and it has nothing left to do, the orchestrator archives its subsession, or removes its subagent's worktree. `git worktree remove` without `--force` is the safe form, since it refuses while uncommitted work is left.
- `ship-issue` step 10: the session that created a review subsession archives it after the merge, not when the report arrives, because step 7 may still send it fixes for a second look.

Skill text only, so no suite ran; the stand-in check was `prek run --files` on the changed files.
