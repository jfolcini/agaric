# Session 5439 — The reviewer is the builder's own subagent

In a cloud session each builder started a second subsession for its independent review. The maintainer decided that a subagent in the builder's own session does that job: it starts with a warm build, reports back to the builder directly, and leaves no session to archive.

`ship-issue` step 6 has one way to get a review now, in a cloud session and elsewhere: a fresh general-purpose subagent, not a fork, which runs `review-branch` in the builder's checkout while the builder waits. A second look goes to the same subagent. `review-branch` accepts such a checkout in place of a worktree of its own, and runs its gates in the foreground, because a subagent's background job dies with its turn. `batch-issues` keeps builders as subsessions.

Skills only; no suite was run.
