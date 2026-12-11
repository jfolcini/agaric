# Session 4785 — Fix the red deep-check lanes

The hand-dispatched `scheduled-deep-checks.yml` run 48736634915 (all lanes, `main` at d0ea2c2) went red on `e2e-coverage-map`: every spec passed in both lanes, but the committed `e2e/coverage-map.json` held none of the 22 specs added since #7386 built it, so `just e2e-related` could not pick them for any change.

Shipped: the run's `e2e-coverage-map` artifact, committed as is. Nothing on `main` after d0ea2c2 touches `e2e/`, so the artifact matches the tree. `node scripts/e2e-coverage-map.mjs unknown .` now names only `e2e/horizontal-overflow-helper.spec.ts`, which tests a helper on `setContent` fixtures and executes no app file, so no map can hold it.

## Stale pins

`stale-pins` named five tools past the 7-day cooldown: prek 0.6.1, typos-cli 1.53.0, cargo-deny 0.22.3, shellcheck 0.12.0, shfmt 3.15.0, bumped with `node scripts/pins.mjs bump` (the `just pin-bump` body; `just` was not installed here). Each new binary was run over the repo before committing:

- shellcheck 0.12.0 adds SC2337 (`grep -q`/`-m` at the end of a pipe races its producer under `pipefail`) and SC2336 (`cp -r`): 61 hits in `scripts/` and 15 more in workflow `run:` blocks (actionlint runs shellcheck on those; the first CI run caught them), all fixed by feeding grep with `<<<` or `< <(…)`, and `cp -R`. Lines that were not flagged stay as they were. `verify-ci-equivalent.sh --self-test` prints the same ok/FAIL list before and after (its 15 local FAILs are the node 22 SQLite warning in this box, not the change), and `dco-signoff.sh --self-test` passes.
- typos 1.53.0 and shfmt 3.15.0 report nothing; `prek validate-config` passes on 0.6.1 and `prek install-hooks` fetches the remote hooks. prek 0.6.0's only breaking change is `SSL_CERT_FILE` replacing the trust store, which nothing here sets.

One of the workflow hits was a live miss: `release.yml`'s secret scan ran `strings "$f" | grep -m 1`, so on a match grep exits, `strings` takes SIGPIPE, and under `pipefail` the `if` saw failure and reported no secret. It now reads `< <(strings …)`.
