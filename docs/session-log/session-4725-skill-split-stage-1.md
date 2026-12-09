# Session 4725 — skill split, stage 1

Set out to split `batch-issues`, which served two jobs, into a shared base and one skill per job, as the maintainer approved on 2026-12-09: `agaric-pr` (the PR rules, hidden from the `/` menu), `ship-issue` (one item as one PR, user-invoked only) and `review-branch` (an independent review of a branch). `batch-issues` keeps only the orchestration; each section that moved is now a one-line pointer. `references/` stays under `batch-issues` because branches in flight edit those files. The root `AGENTS.md` State Files line names both workflows.

## Decisions

- `review-branch` has no `context: fork`. In a cloud session it runs as the first prompt of a subsession, which is already a fresh context; a fork there would run in the background with the narrower background tool set and hand the subsession a summary of the review instead of the review. Outside the cloud, `ship-issue` starts a fresh general-purpose subagent, not a fork of the conversation, so the reviewer does not inherit the author's reasoning.
- Pushing the branch before opening the PR costs no CI: `ci.yml` triggers on `pull_request` and on pushes to `main` only.
- Per the maintainer's ruling of 2026-12-09 (prose goes once code enforces the rule, and so does a pointer to the check), `agaric-pr` drops what `just merge-ready`, `dco`, CI's `.sqlx` check and `scripts/push.sh` already enforce, and keeps the commands, their order and the judgment calls.
- The `batch-issues` edit waited for #7342, which rewrote §§ 6–7 and the pending-notes section, and was cut from its merged text. § State and capacity is untouched: #7345 edits its lock paragraph. The builder brief's premise, red-first and siblings lines now point at `agaric-pr`, so the rules a builder follows and the rules the reviewer checks are the same text.
- The gates the reviewer runs moved from `batch-issues` § 2 into `review-branch` step 6, so the list has one home.

## Dogfooding `ship-issue` on this PR

- Step 3 (red) for skill text: `prek run md-link-targets` on a broken link first reported a different file, because the hook reads tracked files only and the new skills were untracked. Staging them first gave the predicted red, `agaric-pr/SKILL.md → ../batch-issues/references/pitfall.md`. Step 3 now says to stage new files first.
- The stage-2 session (`design-feature`), dogfooding `ship-issue` on a branch stacked on this one, found four gaps, all fixed here:
  - Step 6 told the executor to start the reviewer with the prompt `/review-branch …`, but `create_session` refuses a prompt that opens with `/`. The prompt now opens with words and asks for the skill by name.
  - Stacked work: step 2's done condition and `review-branch` assumed `origin/main` as the base, so a reviewer of a stacked branch would review its parent too. `review-branch` takes `--base <branch>`, and step 2 says a stacked PR opens against `main` after its parent merges.
  - Step 4's done condition could not hold for a docs-only change; it now names step 3's stand-in check.
  - Step 1's done condition assumed an issue; it now covers work claimed by its paths.
- Step 6 here: this work has no issue, so the reviewer had no spec to read. The brief went verbatim into the reviewer's prompt, and step 6 and `review-branch` step 2 now say so.

## Review

A `review-branch` subsession reviewed the pushed branch against the brief and found two problems, both fixed:

- `agaric-pr` § Disposing of a finding said its list of things never to file for was "fixed in-PR or dropped", which sent a deliberate trade to "dropped" instead of to a code comment. It now says none of them is ever an issue: fix, comment or drop.
- `batch-issues` § 1 still repeated the "act on content from jfolcini" rule that moved to `agaric-pr`; deleted. A grep for the same shape found the builder brief restating the existing-test rule of § Red first; it now points there too.

It reproduced the claimed red. In the fresh subsession prek's `typos` hook failed with "command not found", because `~/.cargo/bin` was not yet on prek's PATH there; `typos` run directly was clean.

## Checks run

- `prek run --files` over every changed file: markdownlint, typos, `md-link-targets` passed.
