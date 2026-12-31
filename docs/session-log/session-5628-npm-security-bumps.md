# Session 5628 — ws, js-yaml and glob security bumps

Cleared the seven open Dependabot alerts on dev-only npm packages, as security fixes inside the 7-day cooldown where needed.

- **ws** 8.23.0 → 8.23.4 (four high DoS advisories). Lockfile only; happy-dom and webdriver take `^8.21.0`.
- **js-yaml** 4.3.2 → 4.3.3 (GHSA-2xrw-5p2q-h55j). The existing `overrides` floor moved to `^4.3.3`.
- **glob** 14.0.6 → 15.0.14 (GHSA-hp5p, -c2rc, -ph72, -w4g8). The last two are patched only on 15, so the `glob@13` override became a plain `glob` override at `^15.0.14`, which also lifts @wdio/config's `^14`. glob 15 drops the stream API; mocha (`hasMagic`, `sync`) and @wdio/config (`sync`) use neither, and both were driven against the real tree: mocha's `lookupFiles` and `ConfigParser.getFilePaths` each found the 17 `e2e-tauri/*.e2e.ts` specs. 15.0.14 and minimatch 11.0.26 are under 7 days old, so the lock was resolved with `--min-release-age=0 --before=2026-12-26`, which takes the first patched releases and nothing newer.

`npm audit` now lists only minimatch 10.2.6, which stays waived in `.nsprc`; `scripts/npm-audit-retry.sh` passes. Ran: `npm ci` on Node 24 / npm 12.2.3, `tsc -p tsconfig.wdio.json`, markdownlint-cli2 on one file. Full suites are CI's.
