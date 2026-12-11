# Session 4781 — Run CodeQL on PRs for Actions and touched JS/TS

Scorecard's SAST check scored 7/10: CodeQL ran weekly only, so none of the last PRs carried a `github-code-scanning` check run, which is what the check counts. The maintainer chose to run CodeQL per PR, minus Rust.

Shipped: `codeql.yml` gains a `pull_request` trigger and a `languages` job that picks the matrix. A PR gets `actions` (under a minute) always, and `javascript-typescript` (about 6 min) only when its file list has a JS/TS extension; schedule and dispatch still run all three. Rust (20-26 min per run) stays weekly to spare runner slots. A newer push cancels the PR's scan in flight; scheduled runs keep queuing. `check-workflow-liveness.mjs` judges only `schedule`-event runs, so PR runs don't touch its verdict. `docs/architecture/ci-and-tooling.md` updated.

Ran: a YAML parse of the workflow; actionlint and zizmor run in CI's lint job (not installed here). The PR's own run is the end-to-end check: it must show `Analyze actions` and, since it touches no JS/TS, no `Analyze javascript-typescript`.
