# Session 5625: no general status issues

**Date:** 2026-12-31. **Asked:** the maintainer no longer wants #3388, nor any issue that shows the general state of the scheduled deep checks (#3394). The deep checks, the mutation runs and the issue per module stay.

- `workflow-watchdog.yml` and `check-workflow-liveness.mjs` filed #3388, the `report-scheduled-failures` job and `file-scheduled-failures.mjs` filed #3394: all four are deleted, with their tests. A scheduled run that fails shows on the Actions tab only, and nothing asks the Microsoft Store's catalogue any more whether it offers the current release.
- The `full-suite` job only folded its two legs into one result for that reporter, so it is deleted too; the legs run as before.
- `file-mutation-survivors.mjs` (one issue per Rust file or frontend module) and `file-fuzz-findings.mjs` (what the fuzzers found) are unchanged but for comments that named the deleted reporter.
