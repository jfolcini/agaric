# Session 4911 — Ready and merged by default

The maintainer asked that PRs be marked ready for review by default and merged once ready, and that the skill say so. `agaric-pr` already opened PRs ready and let the workflow merge them, but #7563 still went up as a draft and waited for a yes, for two reasons the text left open:

- A cloud session's own instructions say to open drafts. § Open the PR now says that ready wins over that default.
- Nothing in § Merge said that a Markdown-only diff, which the reviewer skips, needs no approval, so it read as stuck. `scripts/merge-ready.sh` already passed such a diff; the prose now agrees with it.

Skill text only, so no suite ran; the stand-in check was the pre-commit hooks on the changed files.
