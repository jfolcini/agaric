# Session 5587 — Pull requests wait outside CI, not in its queue

The maintainer asked why so few pull requests merged and to improve the orchestration. The Actions API showed two causes: about a quarter of the day's machine time went to runs that were cancelled, and the runners were full because many builders opened pull requests at once.

What changed:

- A draft starts no CI. `ci.yml`, `e2e-tauri-weekly.yml`, `codeql.yml` and `mutation-pr.yml` skip their first job on one, and they also run on `converted_to_draft`, so the concurrency group cancels the run in flight. Marking the PR ready starts a run against the current `main`. DCO and the overlap comment still run on drafts: both take seconds.
- On a draft the `e2e-tauri-gate` check is skipped, which GitHub counts as passing. A draft cannot merge, and after it is marked ready `validate / validate-all` has to report first, so nothing merges on it. `merge-ready` now judges the newest run of each required check, because a hold leaves a skipped or cancelled one behind on the same head.
- `merge-ready` lists the files that changed on `main` with git once the compare API reaches its cap of 300. After one large merge it had asked for a local test of the combined tree for every open PR.
- The skills: a PR opens when CI has room, a builder has one PR open at a time, an item goes to the builder that owns its files, and a PR that starts to conflict becomes a draft until its builder has merged `main`.

Checks: `node --test scripts/merge-ready.test.mjs`, with the two new cases red on the old script. The draft behaviour cannot be tested locally; it was shown on this PR by converting it to a draft and back.
