# CI and GitHub configuration

> Workflows, composite actions (`actions/`), Dependabot, zizmor and CodeQL config. What each lane runs is in the header of [`workflows/_validate.yml`](workflows/_validate.yml) and root [`AGENTS.md`](../AGENTS.md) § Pre-commit & CI; what runs locally and what only CI runs is in [`docs/BUILD.md`](../docs/BUILD.md#pre-commit--ci). This file holds what an edit here can break.

## The gate

- **The required context is the check run's full name, `validate / validate-all`,** because `ci.yml`'s `validate` job calls `_validate.yml`; a bare `validate-all` never matched it (#5853). A script that reads CI matches the name by suffix and counts a missing check as a failure, never a pass. `branch-protection-assert.yml` pins the contexts (`EXPECTED_CONTEXTS`: `dco`, `e2e-tauri-gate`, `validate / validate-all`) with the rest of the ruleset.
- **`validate-all` aggregates the `_validate.yml` jobs and fails closed per category.** A job that must gate goes into its `needs`, plus a `check_job` line with its category's skip rule; a job left out gates nothing. It also gets a `stop-after-<job>` job calling `_stop-pr-ci.yml`, and a matrix job sets `fail-fast` on a PR, or a red one leaves every other lane running to the end. Aggregators run `if: always()`: a skipped aggregator (a needed job failed) counts as passing.
- **Gate by path through `scripts/classify-changes.sh`, never `on: paths:` on a workflow that gates.** A workflow skipped by `paths` reports no check run, and a required context that never reports blocks the merge forever (#4671); `mutation-pr.yml` can use `paths:` because it gates nothing. The classifier fails closed: a diff it cannot compute runs everything. Before marking a path inert to a lane, grep what reads it (a guard, a test reading it through `fs`, a config): under-selection hides a defect, over-selection costs only minutes. `_validate.yml`'s `detect-changes` and `e2e-tauri-weekly.yml` both read it, and `src/__tests__/classify-changes.test.ts` tests it, so a new category lands with a test there. To preview a branch's lanes: `git diff --name-only origin/main...HEAD | bash scripts/classify-changes.sh --stdin`.
- **The real-binary smoke lane (`e2e-tauri-weekly.yml`) reports on every PR** through its `e2e-tauri-gate` job, a required context (#4671), and runs where the diff touches what only the binary shows, or just the specs tagged with a UI path's areas; the gate accepts a skipped lane only when `real_backend` is the literal `false`: a renamed output reads empty, and "not `true`" would skip the lane on every PR with the gate green. It also gates releases: `release.yml` calls it over every spec, and `publish-release` requires it. `ci.yml` calls it over every spec on each `main` run that tests.
- **`_validate.yml` has two callers, `ci.yml` and `release.yml`,** so a change to its inputs or outputs must work for both. `e2e-tauri-weekly.yml` has the same two callers, under `contents: read`: a job-level permission above that, or a required input or secret, makes the next tag's release fail to load.
- **A PR behind `main` merges as is unless its own files moved.** `strict_required_status_checks_policy` is off, because requiring every PR to be up to date sent all of them behind on each merge, and a personal-account repo has no merge queue. If any of the PR's files changed on `main` since the `main` commit its CI tested against (`just merge-ready <pr>` checks it), merge `main` in and let CI re-run before merging.
- **DCO:** every commit in a PR carries a `Signed-off-by:` that matches its author. Never use GitHub's "Update branch": its merge commit has no sign-off and fails `dco`. Rebase, or run `git merge --signoff origin/main`.

## Runner slots

- **Slots are scarce; minutes are not.** Standard runners are free on a public repo, but every workflow and PR shares the account's concurrent-job limit ([plan limits](https://docs.github.com/en/actions/reference/limits#job-concurrency-limits-for-github-hosted-runners)), and an uncapped matrix queues every PR gate behind it (`max-parallel` in `scheduled-deep-checks.yml`). A new matrix leg, job or workflow takes a slot in every run: justify it by the critical-path time it saves, measured on a dispatch run.
- **A PR's newer push cancels its superseded run; a `main` run that starts testing always finishes.** On `main` a newer merge cancels a run only while it waits out its 15-minute debounce or its turn in the test queue, and the newer run covers its merges, because every `main` run takes the full set (`detect-changes` hands the classifier an empty base). The ordering is in `ci.yml`'s comment above `untested`. A tool reading recent `main` runs must look past the cancelled ones, and the last *completed* one lags the newest merge by the wait, the queue and the run.
- **The `main` ordering lives in job-level `concurrency` groups, `ci-main-debounce` and `ci-main-tests`; on a PR such a job takes a group of its own run,** or every PR would queue behind `main`. A called workflow's own top-level group applies in the caller's context, so `e2e-tauri-weekly.yml` keys every non-PR run by run id: keyed by ref, a `main` run's lane would cancel the previous run's. Every job after the debounce jobs keeps running on a PR, where they are skipped, through an explicit `if:` on `needs.<job>.result`: the implicit `success()` would read the skipped jobs and skip it too.
- Every job sets `timeout-minutes`, sized for a slow apt mirror rather than a typical run.
- A check that is a few lines of shell is a step of an existing job, never a job of its own: each job takes a slot and a checkout (`detect-changes` carries the version check).

## Caches

- **Each job class has its own `Swatinem/rust-cache` `shared-key` (#813); only `main` writes it (`save-if: github.ref == 'refs/heads/main'`) and PRs read it.** List them with `grep -rn 'shared-key' .github/`. A PR restores `main`'s entries but never another PR's, because a PR's saves are scoped to `refs/pull/N/merge`. A full-suite lane in `scheduled-deep-checks.yml` takes no key: a key of its own would hold a whole `target/` tree in the shared quota for that lane alone.
- **All keys share one cache quota per repo, evicted least-recently-used** ([limits](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#usage-limits-and-eviction-policy)). Each Rust key holds a whole `target/` tree and a `Cargo.lock` change starts a new generation of every key, so past the quota `main`'s Rust caches are evicted and PR lanes build cold. A new key, or a cache every PR run saves, costs every other lane.
- **After every `main` push, `ci.yml`'s `cache-prune` job keeps the newest `refs/heads/main` entry of each `v0-rust-<shared-key>-` family and deletes the rest, PR copies included;** `mutants-merge` deletes `rust-mutants` once the shards finish. It reads keys as `<family>-Linux-x64-<env>-<lock>` and fails on any other shape, so a rust-cache bump that changes the key format reds `main` until the pattern is updated.
- **Data read only weekly does not belong in the Actions cache:** past the quota the least-recently-used entries go first, so a weekly reader finds nothing. The fuzz corpus is a 90-day `fuzz-corpus` artifact, and the fuzz job restores the newest one `main` uploaded.
- **`Swatinem/rust-cache` hashes every `CARGO*` / `RUST*` variable and `.cargo/config.toml` into its key,** so a lane restoring another job's key copies that job's environment and toolchain setup order (mold before the cache step), or it never matches. A `--config` flag or profile change it does not hash needs a renamed `shared-key` in the same PR (`rust-cov-deps-o2`): the full match restores a tree built the old way, rust-cache saves nothing, and every run rebuilds.
- **The real-backend lane's build restores `rust-mcp` with `save-if: false`:** a key of its own never hit while only `main`'s weekly run saved it (#5853). Its runtime `.debs` are saved on a miss by `main`'s runs of the lane: a PR's run restores that cache but cannot save it.
- `actions/apt-install` with `cache: 'true'` caches the `.debs` with the package lists they were resolved from, keyed on what the runner image's own lists resolve to, so a lane's package set or an image update picks its key with no suffix to bump; on a hit it installs with no `apt-get update` and no network.
- A cache-poisoning suppression is an inline `# zizmor: ignore[cache-poisoning]` on its step, never an entry in `zizmor.yml`. Only a job that never signs or publishes may restore a cache; `release.yml`'s own jobs restore none (#3542); the workflows it calls restore caches but ship nothing.

## Pins

- **Every third-party `uses:` is pinned to a full commit SHA with its `# vX.Y.Z` comment.** zizmor checks that the comment matches the SHA, and Dependabot (`dependabot.yml`) bumps both. `actions/rust-toolchain` exists because a tag that moves under a pinned SHA failed that check after every move.
- The Rust toolchain is `rust-toolchain.toml`'s exact channel (#640), which every workflow except the nightly `fuzz` lane reads as `steps.pins.outputs.rust`; the `engines.node` floor lane reads package.json's floor as `steps.pins.outputs.node_floor`. Never type either version into a workflow. The crates' `rust-version` is not a copy of it (`src-tauri/Cargo.toml` says why).
- Tool versions and download digests live in `pins.txt`, which Dependabot cannot track: workflows read it through a `Read pins.txt` step (`steps.pins.outputs.<name>`), scripts and composite actions through `scripts/pins.sh`. Never write a version or sha256 into a workflow; bump with `just pin-bump`. actionlint is pinned by SHA in `prek.toml`.
- Every checkout sets `persist-credentials: false`. Each workflow's top-level `permissions` are read-only, and a job widens only what it needs.
- A job that runs `npm ci` uses the `./.github/actions/setup-node` composite, which installs the npm `package.json` pins (`engine-strict` refuses an older one); a job that only runs `node scripts/…` keeps the upstream `actions/setup-node` with `package-manager-cache: false`.
- apt installs go through `actions/prepare-apt` and `actions/apt-install`. Exit 75 with `AGARIC_APT_INFRA` means the mirror failed after a retry and an index refresh, or the runner's apt holds no index for the release pocket (`playwright-setup`'s `install-deps` emits it too); it is infra, not the diff: rerun the job.
- `workflow-watchdog.yml` watches every workflow with a cron, plus `ci.yml`'s post-merge run on `main`. `WATCHED` in `scripts/check-workflow-liveness.mjs` lists them keyed by filename, so adding a cron or renaming a workflow means updating it.

## Console output

On CI the console carries only warnings and errors; the rest goes to an uploaded file or a log printed on failure. Quiet each tool with its own switch (the `env` block atop `_validate.yml`), never `/dev/null` for a tool whose errors go to stdout, and never quiet cargo: its `-q` also drops its own warnings.

## Reading a run

`gh run view --log` refuses while the run is in progress. The job-log endpoint serves a finished job mid-run (`gh api` takes the same paths):

```sh
curl -sS "https://api.github.com/repos/jfolcini/agaric/actions/runs/<run_id>/jobs?per_page=100" \
  | jq '.jobs[] | {id, name, conclusion, created_at, started_at}'
curl -sSL "https://api.github.com/repos/jfolcini/agaric/actions/jobs/<job_id>/logs" > job.log
```

- `started_at` minus `created_at` is how long a job waited for a slot.
- A Rust lane's cache state is its restore line: `Restored from cache key "…" full match: true`.
- To show a workflow change working, use `workflow_dispatch` on its branch where the workflow has one. Every dispatch takes slots. `scheduled-deep-checks.yml` requires `lanes` and refuses `all`: dispatch only the lane you changed, since every lane at once holds most of the account's runners for hours.
- A PR that changes `src/components`, `src/editor` or `src/index.css` gets a screenshot of each passing test of its related Playwright specs, uploaded as the playwright job's `ui-screenshots-shard-N` artifact and linked from the run summary.
