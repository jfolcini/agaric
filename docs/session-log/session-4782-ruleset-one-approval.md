# Session 4782 — Require one approval on main for Scorecard Branch-Protection 5

Scorecard Branch-Protection was 3/10. The maintainer wants approvals only from himself or Claude, which caps it at 8 (tier 4 needs two approvers plus code-owner review). He chose 5: the `default` ruleset now requires one approving review and approval of the most recent push. The up-to-date-branch flag stays off for CI capacity, and the admin bypass stays.

He applied the ruleset change with his own `gh` login (session API writes to rulesets are refused). The approver is `agaric-reviewer[bot]`: his PRs are authored as him and GitHub forbids self-approval. Its approvals never counted because the app had Contents: read. Raising that to write is a GitHub App setting with no API, so he does it in the UI. After that, the reviewer workflow's token should request `permission-contents: write` as well; that change is held back because requesting more than the installation grants makes the token step fail.

Shipped: `branch-protection-assert.yml` expects the new `pull_request` parameters (otherwise its daily run goes red); `docs/architecture/ci-and-tooling.md` and the AGENTS.md Reviewer line drop the advisory-review claim (the maintainer approved the AGENTS.md edit in thread). Ran: a read-back of the live ruleset; the assert's jq runs in its own daily job.
