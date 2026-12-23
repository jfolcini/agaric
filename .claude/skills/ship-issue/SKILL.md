---
name: ship-issue
description: Ships one Agaric issue as one PR, built in this session — premise check, red test, build, an independent review-branch run, fixes, a ready PR, the reviewer bot's notes, merge. Use when the user types /ship-issue with an issue number or a brief. It pushes and merges, so it starts only on that request; a sweep across several issues is batch-issues.
disable-model-invocation: true
argument-hint: <issue-number | brief>
---

# Ship an issue

The item is `$ARGUMENTS`: one item, one PR, built here rather than by subagents. Read [agaric-pr](../agaric-pr/SKILL.md) now; each step names the section it follows. Work the steps in order, and finish each on its done condition before starting the next. An idea that needs design before it has an issue goes to [design-feature](../design-feature/SKILL.md) first.

1. **Claim.** agaric-pr § Premise check, then § Claiming. Done when the item is claimed (by its issue, or by its paths when it has none) and each of its named symbols, counts and prescribed fixes has been checked against the code; or its false premise is reported, as a comment on the issue when there is one, and you stop.
2. **Branch.** `git fetch origin main && git switch -c claude/<issue>-<slug> origin/main`, or the session's designated branch if it has one. Work stacked on an unmerged branch cuts from that branch instead, and that branch is its base for the build and the review; its PR waits until that branch has merged, then opens against `main`. Done when `git merge-base HEAD <base>` equals `git rev-parse <base>` for the base you just fetched (`origin/main` unless stacked).
3. **Red.** agaric-pr § Red first. A change with no behaviour to pin (docs, skill text) names the check that stands in for its test, such as `prek run md-link-targets` seen failing on a broken link; stage new files first, since that hook reads tracked files only. Done when the test fails on the assertion you predicted and its command is noted for the session log.
4. **Build.** Climb the ladder in `AGENTS.md` § How we work, and apply agaric-pr § Siblings and stale copies. Done when the red test is green and the inner loop is green with a non-zero test count: `AGENTS.md` § Running tests efficiently, plus `just e2e-related --range <base>...HEAD --run --run-bridge`. For a change with no behaviour, done is step 3's stand-in check green, with `prek run --files <changed>`.
5. **Commit and push.** Write the session log, then agaric-pr § Commit and push. Push the branch with no PR yet: `ci.yml` runs on `pull_request` and on pushes to `main` only, so a bare branch costs no CI. Done when the remote ref equals HEAD.
6. **Independent review.** Hand the reviewer the branch and the issue, not your conclusions; work with no issue hands over its brief verbatim in the prompt.
   - In a cloud session: read your own session id with `get_session`, then `create_session` with `source_url` the repo's GitHub URL, `source_revision` the branch, a `prompt` that opens with words (`create_session` refuses one that opens with `/`), such as `Invoke the review-branch skill with args "<branch> #<issue>" and follow it.`, and an `append_system_prompt` asking for the report by `send_message` to your session id. End your turn; the report arrives as a turn of its own.
   - Elsewhere: an Agent call with a fresh general-purpose subagent (not a fork of this conversation, which would carry your reasoning) whose prompt is to invoke the `review-branch` skill on the branch and issue.
   - Stacked work adds `--base <base branch>` to the args, so the review covers only this item's diff.

   Done when the report is in hand.
7. **Fix.** Give every finding, blocking or not, its disposition under agaric-pr § Disposing of a finding, and record each in the session log. Push once. Send the reviewer each finding whose fix changed behaviour for a second look (`send_message` to the review session, or SendMessage to the subagent). Done when every finding has its disposition, the push is confirmed, and any second look came back clean.
8. **Open the PR.** agaric-pr § Open the PR, ready for review; its body lists the reds, the edited assertions and the reviewer's findings with their dispositions. In a cloud session, subscribe to the PR's activity. Done when the PR exists and `in-progress` is off the issue.
9. **Bot notes.** agaric-pr § The reviewer bot's notes. Done when its first review is answered by one push with `re-review`, or it had no notes, or it skipped the diff.
10. **Merge.** agaric-pr § Merge, then archive the review session you created in step 6 (`archive_session`; a subagent needs nothing). Done when `just merge-ready <pr> --merge` prints `merged #<pr>` and that session is archived.
