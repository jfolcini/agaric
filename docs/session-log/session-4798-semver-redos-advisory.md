# Session 4798 — semver 7.8.6 for the ReDoS advisory that redded npm-audit

GHSA-rfgr-cjwv-66j6 (node-semver ReDoS in range parsing, moderate, `>=7.0.0 <7.8.6`) was published on 2026-12-16 and turned the lint job's `npm-audit` step red on every branch. The lock held one copy, `node_modules/semver` 7.8.0 (dev-only). `npm update semver --package-lock-only` under Node 24 and npm 12.2.3 moved it to 7.8.6, the patched release; 7.8.6 shipped on 2026-11-02, so the 7-day cooldown does not come into it. No waiver needed.

**Ran.** `bash scripts/npm-audit-retry.sh` (the `npm-audit` hook): red on `main` with only the semver row unwaived, green after the bump.
