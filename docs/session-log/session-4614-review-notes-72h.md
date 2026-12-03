# Session 4614 — open items from the PRs merged 30 November to 3 December

One follow-up PR for what the PRs merged in the 72 hours to 3 December left open: reviewer notes, deferred items, surviving mutants and flaky tests. It covers 54 PRs, from #7183 to #7237.

- **#7209:** a JSX comment in `HelpTab` was left two spaces too deep after the `showsUpdater` guard was hoisted. It is re-indented.
- **#7223:** main took the same two notes (the `PLAYBACK_RATES` type for `rate`, and `useAttachmentText` guarding on `enabled`) in d5860d148 while this PR was open, so after the merge this PR changes neither file.
- **#7218, `tree-utils` mutants:** `stryker.modules.mjs` did not list `tree-utils.selection-runs.test.ts`, so the lane reported 120 of `selectionRuns`' and `planRunMove`'s mutants as uncovered. Listing the file left 13 open:
  - Two new tests kill three: a last child is not joined to a cousin, and a run whose block left the rows between moves is skipped. The second is reachable because `moveSelection` takes its runs from one snapshot and plans each one on the rows as they stand after the move before it.
  - `planRunMove`'s `siblingsOf` drops `&& s.depth === b.depth`. Rows that share a parent always share a depth, so the check was redundant and its mutant could not be killed.
  - The other eight are equivalent and go in `mutation-accepted.tsv`, each with its reason.
- **#7218, `page-save` mutant:** `<=` on the delete-chunk loop adds one empty last chunk, which `runBatch` and `runAll` turn into nothing. It goes in `mutation-accepted.tsv`.
- **The recording card in the real-binary lane:** cd393f311 renamed the summary body's test id to `recording-summary-body` and writes a seek label as `Seek to 0:01`, but `e2e-tauri/mcp-settings-channel.e2e.ts` still waited for `markdown-attachment-body` and `Seek to 00:00:01`. That PR did not trigger the real-binary lane and this one's `url` bump did, so the spec went red here first. Its two selectors now follow the card.
- **`url` 2.5.9:** the `RUSTSEC-2026-0592` waiver said the fix cleared the release-age gate on 27 November. Both lockfiles take it, and `form_urlencoded` moves to 1.2.3 with it. The waiver is deleted and `.cargo/audit.toml` and both `osv-scanner.toml` files are regenerated. The fuzz lock also moves `data-encoding-macro-internal` to `syn` 1.0.109, which is the resolution the main lock already has.
- **tar 7.5.24:** #7210 said to take it and delete the `GHSA-ph3c-p786-j4rp` waiver once it cleared npm's seven-day gate on the evening of 3 December. The maintainer asked for it a few hours early. Only `node_modules/tar` moves in `package-lock.json`, and the other 19 tar waivers now name 7.5.24. Only tar 8 fixes those 19, and the latest pacote and node-gyp still declare tar ^7, so they stay until their 31 December expiry.

Not acted on:
- **Flaky tests:** none on main. The one flake in the window, `micro-animations`' popover-origin test (159 against 160), was already fixed in #7225. The other reds were regressions that have since been fixed, work on branches, or infrastructure: Maven Central's 429, and the npm audit advisories that #7210 and #7213 cleared.
- **The review's suggestion to drop `planRunMove`'s `i < firstSlot - 1` bound,** which would remove three accepted mutants: the bound limits the `hidden` calls to the siblings above the run.
- **One `mutation-accepted.tsv` entry matched nothing in Monday's sweep.** Its source line still exists, so finding it needs that sweep's Stryker reports, and an unmatched entry is inert.
- **Dropped as "could happen", with no failure anyone has hit:**
  - #7211's double-pick window and empty-folder import;
  - #7218's chunked-delete timestamps and the unchunked Pages-view trash;
  - #7219's Load more race;
  - #7222's dev-mock toasts;
  - #7228's grid after a rejected first read;
  - #7237's far-tier wrap.
- **Owned by a planned canvas slice on #7214:** #7224's copied connectors, #7234's page-removed ids, and #7237's `formatEdge` merge and edge label.
- **Need a maintainer decision:** #7225's `motion-safe:` utilities following only the OS flag, and #7227's partial index on attachment ops, which needs a migration.

**Checks.** `npm run typecheck`; oxlint on the changed files; vitest on `tree-utils`, `attachments` and `settings`. `node scripts/run-mutation.mjs tree-utils` leaves no survivor outside `mutation-accepted.tsv`. The `npm-audit` hook passes on the new lockfile, and tar 7.5.24's integrity and SLSA provenance match the registry. For Rust: clippy, `cargo deny check advisories`, and the fuzz lock checked with `cargo metadata --locked`. Shown red once each:
- dropping the shallower-block stop in `nextSiblingId` reddened the cousin test;
- dropping `planRunMove`'s missing-block guard reddened the stale-run test;
- `mcp-settings-channel.e2e.ts` failed this PR's first CI run on the old selectors and passes on the real binary with the new ones.
