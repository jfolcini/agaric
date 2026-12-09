# Session 4732 — skill split, stage 3

Set out to slim `batch-issues` onto `agaric-pr` as an orchestrator of subsessions. This is stage 3 of the split the maintainer approved on 2026-12-09, after stage 1 (#7350) and stage 2 (#7355). Every rule `agaric-pr`, `ship-issue` or `review-branch` already holds is gone from `batch-issues` or is a pointer. What remains is orchestration: briefing builders, coordination, model selection, the subagent path and reconciling PRs. `references/` moved under `agaric-pr`, since no open PR touched it.

## Decisions

- Builders follow `ship-issue` by reading its file rather than invoking it. `disable-model-invocation` blocks Claude from loading the skill unless the message carries `/ship-issue` as a separate word, and `create_session` refuses a prompt that opens with `/`.
- The subagent path keeps its own section and brief. Subagents run no git, so the orchestrator commits, pushes and launches their reviewer. The lock and worktree rules apply only there; a subsession has a container of its own.
- The sweep's lessons each landed in one line where they fit: subsessions over subagents in the cloud, one shared preamble apart from the item text, hand-offs through issue comments, a file-ownership table and relayed coordination, the orchestrator ticking checkboxes, pre-assigned session-log numbers, a `send_later` check-in, and a PR subscription. A PR that fixes a red `main` may merge with only `merge-ready`'s `main CI` line failing, once its own run passes that job.
- Two lessons were already held elsewhere and stayed there: push before the PR so the review costs no CI (`ship-issue` steps 5 and 6), and one push per review round (`AGENTS.md` § Pre-commit & CI, `agaric-pr` § Merge).
- Premise check on "pre-allocate session-log numbers: `next-session-log.mjs` sees only `main`": false as worded, since the script also counts open PRs' logs. The true reason is that it cannot see a sibling still building without a PR. The session-log reference now says so, and says that a number a sibling overtakes moves with `--rename`.
- `pitfalls.md` dropped its copies of the PR-open, review-read and merge commands that `agaric-pr` holds. `codegen-and-sql.md` dropped a sentence naming which checks catch a wrong-scope prune, per the 2026-12-09 ruling on prose that a check enforces.

## Dogfooding `ship-issue`

- Step 3 (red): moving `references/` before repointing made `prek run md-link-targets --all-files` red on the three `agaric-pr` links, as predicted. The session-log README's path was a code span the hook cannot see, so a grep found it (step 4, siblings and stale copies).

- The brief assigned session log 4728, and another session's PR merged a 4728 first. The guard would have refused this log on its next commit, so `next-session-log.mjs --rename` moved it to 4732. This is the overtaken-number case the session-log reference now describes.

## Review

A `review-branch` subsession reviewed the pushed branch against the brief. It confirmed the false-premise claim about `next-session-log.mjs` and found three problems, all fixed:

- The exception that lets a fix for a red `main` merge lived only in `batch-issues`. A `ship-issue` builder reads `agaric-pr` § Merge and never `batch-issues`, so its fix PR would stall. The exception moved into § Merge's "`main` is red" bullet.
- The header of `scripts/next-session-log.mjs` still advised asking for a number at commit time, the opposite of the new reference. It now gives both cases.
- § Subagent builders stopped at launching the reviewer. A subagent runs no git, so the orchestrator writes the log and takes `ship-issue` steps 7–10 itself; the section now says so.

## Checks run

- `prek run --files` over every changed file.
