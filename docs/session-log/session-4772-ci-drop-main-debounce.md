# Session 4772 — main CI drops its 15-minute wait

The maintainer chose to drop the wait #7400 had kept. #7400 had already removed the untested-merge cap, and with it the debounce's shared cancelling group. Without that group a newer merge cannot cancel a run's wait, so the wait no longer folds merges together. Every `main` run waited its 15 minutes and then joined the same queue, so it ran the same tests, only later.

The coalescing lives in `validate`'s `ci-main-tests` group. It never cancels a started run, and GitHub keeps one waiting run per group, the newest. The merges that land while a run tests are therefore tested once, by the run after it. Without the wait, the first merge of a burst gets a run of its own, which is the only extra run against the old cancellable debounce. That debounce needed the cap so `main` could not starve.

- `ci.yml`: the `debounce` job and its `ci-main-debounce` environment are gone. `validate` keys its group on `github.ref == 'refs/heads/main'` and has no `if:`. The bundle and Android builds and the WebdriverIO lane drop the explicit `!cancelled() && needs.validate.result == 'success'` form, which existed only because the implicit `success()` read the skipped debounce. The ordering comment now sits above `validate`.
- `.github/AGENTS.md`, the root `AGENTS.md` pointer and `docs/BUILD.md`: these no longer mention the wait, and they point at the comment above `validate`.
- The repository's `ci-main-debounce` environment is deleted once no `main` run is waiting in it.

Ran: `prek run` with the commit and manual stages over the touched files (actionlint, zizmor, the doc-citation hooks), `node --test scripts/check-workflow-liveness.test.mjs scripts/merge-ready.test.mjs` (30/30), and a YAML parse showing the jobs and conditions. The workflow's behaviour on `main` is checked by its first run after the merge.
