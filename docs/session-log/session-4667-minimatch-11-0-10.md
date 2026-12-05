# Session 4667 — minimatch 11.0.10 clears a new audit advisory on main

GHSA-3924-r96c-gp9w (low; minimatch 11.0.6 to 11.0.9) was published on 2026-12-04 and turned `lint`'s `npm audit` red on `main`. The lockfile's two 11.x copies, under `@wdio/cli` and `glob`, move to 11.0.10, the patched release, which both accept. It is younger than `.npmrc`'s 7-day `min-release-age`, so it was taken with `npm update minimatch --min-release-age=0 --package-lock-only`, as that file's comment describes. The waiver note for GHSA-c859-jr93-m5j4 named the 11.x copies' old version; it now names 11.0.10.

Checks: `bash scripts/npm-audit-retry.sh` (the `npm-audit` hook) exits 0 with only the two waived advisories left, and fails on `main` with this one.
