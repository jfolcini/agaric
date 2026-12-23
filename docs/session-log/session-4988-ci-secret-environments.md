# Session 4988 — secrets only main can read

Four secrets were repository secrets, which a workflow changed on any branch here can print: the reviewer app's ID and key, the Claude token and the Snap Store login. They move to two environments that accept only `main`: `review` and `snap-store`. The maintainer creates the environments and moves the secrets, following the steps in the pull request.

`claude-code-review.yml` moves to `pull_request_target`, because GitHub judges an environment's branch rule on `pull_request` against `refs/pull/N/merge`. `main` is now the workspace root and the PR's files sit in `pr/`. Since 2 December 2026 GitHub blocks `pull_request_target` in public repositories unless an Actions policy allows it, so that policy is one of the maintainer's steps.

How to keep the PR's files from loading as configuration was tested with the pinned action's own runner and Claude Code version against a mock API, with a marker in every kind of configuration file:

- The PR in `pr/` with no flag: reading a file there put its CLAUDE.md, CLAUDE.local.md, rules and skills into the context.
- `--add-dir pr`, which the action's docs recommend: the PR's skills, commands and agents loaded.
- `--setting-sources user` with no `--add-dir`, the workflow's arguments: nothing of the PR's ran or loaded, and its files could still be read and searched. The same held with the hostile files in the workspace root, where they did run hooks and an MCP server without the flag.

The review is now two jobs. `claude-review` runs the model with a read-only token and returns a verdict through `--json-schema`; `post-review` mints the app token and posts the verdict with the `commit_id` that was read. Two jobs and not two steps, because the action puts the job's own token in the model's environment, and because every secret a job names is on that job's machine. Clearing the `re-review` label needs a token that can write, so it is a third job. The reviewer posted no inline or issue comments on the last 40 pull requests, so the review and the findings check are all there is to keep.

A push now cancels a running review: `synchronize` is in the trigger and every job skips it, so the run only joins the concurrency group. GitHub's docs do not say what a run whose jobs are all skipped does to its group. In this workflow's history one cancelled a queued run (8518, for the skipped 8517); cancelling a review that is already running is untested. `post-review` also posts nothing once the head has moved.

The PR's files come from `git fetch` in a run step, not `actions/checkout`: Scorecard 5.7.0 gives `Dangerous-Workflow` 0 for the checkout and 10 for the fetch. The fetch uses no credential and takes no submodules or LFS files. With hostile `.gitattributes`, `.gitconfig`, hooks and submodule in the PR, nothing ran.

`id-token: write` went: the action only asks for an OIDC token when it is given no `github_token`. Pull requests into a branch other than `main` no longer get a review, since the action takes AGENTS.md from the base branch.

`docs/BUILD.md` and an error text in `release.yml` now name the `release` environment as the place for the Android signing secrets.

What only GitHub can show was not tested: the environments, the policy, a review on the new trigger and the cancelling push. The maintainer's step after the merge is a `re-review` on an open pull request, before the old secrets are deleted.
