# Session 5067 — which copy of the review workflow runs, and which job signs

Text left over from #7642, Markdown only.

- `AGENTS.md`, *Reviewer*: the bot runs `main`'s copy of its workflow and only for PRs into `main`, so a stacked PR gets no review until it is retargeted and labelled. The maintainer approved the change to this file.
- `docs/BUILD.md`, *Android release signing*, and `SECURITY.md`, *Release gate*: both still named the build jobs as the ones that sign. Those hand their files on unsigned; `sign` alone reads the signing secrets, and it is the one that fails without the keystore.

Checked against `claude-code-review.yml` and `release.yml` on `main`. The pre-commit hooks ran on the changed files; no test covers this text.
