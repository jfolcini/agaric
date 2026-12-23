# Session 5002 — The store workflows check what they ship

The "Stores" part of #7646.

- **Snap.** `publish-snap.yml` installs the snap it built, starts it under Xvfb and waits for the end-of-boot log line, then for 20 s more, before it releases to `stable`.
- **Provenance.** The snap and Google Play jobs run the `gh attestation verify` the Microsoft Store job already ran. On the 1.0.12 `.deb` it passes; with another tag, or with a byte appended to the file, it exits 1.
- **Start conditions.** The three jobs run only for a push to this repository, and on their own ship only the newest release. "Newest" is by version, not `releases/latest`: `release.yml` ends with `gh release edit --latest`, so re-running an old tag's Release marks that release latest again, and a check against `releases/latest` would let through the case it is for.
- **Watchdog.** `WATCHED` lists the three on `--event workflow_run`, judged by conclusion only. Only on that event does it look past `skipped` runs: on a cron lane a skipped run means the checks did not run. It reads 100 runs instead of 10, still one API page. Its first report after the merge names `publish-msstore.yml`: the 1.0.12 submission failed on 2026-12-21 and was made by hand the next day, and a run by hand does not clear a failed one.
- **Scorecard.** The job names the environment `scorecard`, which changes its OIDC subject to one the store logins do not trust, and fails when the Scorecard API rejects the result.
- **Mutation lane.** `mutation-pr.yml` no longer comments on the PR and holds no write token; the report stays in the step summary. The selector's `unmutated` output only fed the comment's condition, so it went too.

Reds, each with `just falsify scripts/check-workflow-liveness.mjs … -- node --test scripts/check-workflow-liveness.test.mjs`: without the skipped filter, both "behind skipped runs" tests; with the filter on every lane, "a skipped run on any other lane is still a failure"; with the old `event !== 'push'` cron filter, "WATCHED matches the workflows on disk"; without `event` passed to `newestCompletedRunId`, both "behind skipped runs" tests.
