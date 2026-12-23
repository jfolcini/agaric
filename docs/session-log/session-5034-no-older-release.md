# Session 5034 — an older version is never published over a newer one

Part of #7646, a follow-up to #7655. `publish-release` marks what it publishes as latest, and the in-app updater reads that. A run of an older tag could do the same: it can wait up to 30 days for its approval while a newer version ships, or its last job can be run again. Installed apps would then be offered the old version. The job now refuses a version older than the newest release before it does anything else, by the comparison the store workflows use since #7656.

The job's steps were cut out of the workflow and run with a `gh` that has the real release list and only records the publish. For 1.0.11, whose draft is older than the published 1.0.12, the job published before and stops now; for 1.0.13 it publishes. GitHub re-runs an old run with the workflow file of its own tag, so runs of 1.0.12 and earlier do not have this check.
