# Session 4628 — cancel CI of closed branches

The maintainer asked for CI runs of pull requests and branches that are merged, closed or deleted to stop by themselves. GitHub cancels nothing on close, and runner slots are what every open PR queues for.

**What shipped.** `cancel-closed-branch-ci.yml` runs on `delete` of a branch and on `pull_request` `closed` without a merge. It lists the branch's workflow runs (`actions/runs?branch=`, which matches a PR run's head branch as well as a dispatch on the branch) and cancels every unfinished one but its own.

**Decisions:**
- **A merge is covered by its branch delete.** The repository deletes head branches on merge (`delete_branch_on_merge`), so the close event skips merged PRs and a merge starts one run, not two.
- **Only a head branch in this repository is matched.** A fork's head branch can be named `main`, and the branch filter would then cancel `main`'s runs. The step also refuses the default branch.
- **API failures warn and exit 0,** as in `_stop-pr-ci.yml`. A Dependabot or fork event gets a read-only token, and a run can finish between the listing and the cancel.
- **`pull_request`, not `pull_request_target`:** the job checks out nothing, but `pull_request_target` would still be zizmor's `dangerous-triggers`, and same-repository PRs, the ones that hold slots, get a write token on `pull_request`.

**Ran:**
- prek on the workflow (actionlint, zizmor, typos);
- the listing query against two open PR branches, without cancelling: it found each one's queued CI run.

The workflow first runs for real on the branch deletes and closes after it merges; this PR's own merge deletes its branch and is the first.
