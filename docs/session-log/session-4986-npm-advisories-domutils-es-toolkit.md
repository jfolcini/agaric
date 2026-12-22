# Session 4986 — npm advisories for es-toolkit and domutils

Six advisories published on 2026-12-22 failed `npm audit` on `main` and on every PR that changes a dependency manifest.

- **es-toolkit** (GHSA-mc5p-3gj7-h877, through mermaid, in the shipped app): `npm update es-toolkit` moves it to 1.54.0, inside mermaid's range and past the 7-day release age. Lockfile only.
- **domutils** (GHSA-42h4-gpjh-8xhf, GHSA-qx47-vpjg-465w, GHSA-f3vc-4w2g-4762, GHSA-5pwf-qwq7-cwxj, GHSA-pvqx-4ghw-x6gp, through webdriverio's cheerio, dev-only): waived in `.nsprc` until 2027-03-22. The fix is only in 4.1.0, and the newest cheerio declares ^3.2.2. Do not override it: 4.1.2 turns the audit green and breaks cheerio (`adapter.isTag is not a function`).

`osv-scanner.toml` is regenerated from `.nsprc` with `node scripts/sync-audit-from-deny.mjs`.

Ran: the CI audit step (`prek run --all-files --hook-stage pre-push npm-audit`), red before and green after; `npm audit signatures`; the VEX, waiver and audit-script tests; the mermaid component tests; and the Playwright mermaid specs on the mock.
