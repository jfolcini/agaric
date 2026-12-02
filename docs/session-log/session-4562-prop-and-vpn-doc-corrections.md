# Session 4562 — docs: Search's `prop:` takes `=` only; nothing says a VPN stops sync

Two doc claims were wrong.

- **`prop:start>…` in Search.** `docs/SEARCH.md` and `docs/features/properties.md` showed `prop:start>2026-11-14T09:30`. `parsePropToken` (`src/lib/search-query/register.ts`) needs `key=value`, so Search showed that token as invalid. On a Date & time key, `prop:` matches a day as the whole local day, or an exact minute (`read_datetime_operands_in`, #6758). Before and after work only where a filter compares: the query builder, the Pages view's filters, and the older query text's `property:key>value`. Both docs now show forms that parse.
- **VPNs.** The README, `docs/features/sync.md`, FEATURE-MAP and the internet fallback's description, in every locale, said a VPN that captures the LAN stops sync. The maintainer has not confirmed that a VPN breaks sync and will test it. Two reports first put down to a VPN were sync bugs, fixed in 0.24.0:
  - #6451: a passphrase pair gave up while the words were still being typed (#6458). It failed the same way with the VPN adapter removed.
  - #6764: the answering device never dialled back (c57555c3).

  Those copies now make no VPN claim. The sync pitfall is now the symptom: the other device appears and no sync starts. It keeps the #4299 routing diagnosis, whose message is the app's own text. The architecture docs' record of session 1345, the Rust module docs and the diagnosis message were left for the maintainer's test.

**Checks.** `prek` over the changed files, `node scripts/comparison-scorecard.mjs --check` and the i18n vitest files passed. Both fixes were confirmed to be in 0.24.0 and not in 0.23.0 (`git merge-base --is-ancestor`).
