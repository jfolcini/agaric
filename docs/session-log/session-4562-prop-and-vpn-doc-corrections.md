# Session 4562 — docs: Search's `prop:` takes `=` only; a VPN that leaves the LAN alone does not stop sync

Two doc claims were wrong.

- **`prop:start>…` in Search.** `docs/SEARCH.md` and `docs/features/properties.md` showed `prop:start>2026-11-14T09:30`. `parsePropToken` (`src/lib/search-query/register.ts`) needs `key=value`, so Search showed that token as invalid. On a Date & time key, `prop:` matches a day as the whole local day, or an exact minute (`read_datetime_operands_in`, #6758). Before and after work only where a filter compares: the query builder, the Pages view's filters, and the older query text's `property:key>value`. Both docs now show forms that parse.
- **VPNs.** The README listed "a VPN that captures the LAN" among sync's limits, and nothing said that a VPN which leaves the LAN alone works. The maintainer reports daily sync with a VPN running. Two reports first put down to a VPN were sync bugs, fixed in 0.24.0:
  - #6451: a passphrase pair gave up while the words were still being typed (#6458). It failed the same way with the VPN adapter removed.
  - #6764: the answering device never dialled back (c57555c3). The reporter, with netbird's interface up, confirmed sync on 0.24.0.

  The README, a new pitfall in `docs/features/sync.md`, that file's verification note and both comparison matrices' "verified" rows now say so. The captured-LAN pitfall stays: a tunnel that routes the local network still stops direct sync.

**Checks.** `prek` over the changed files and `node scripts/comparison-scorecard.mjs --check` passed. Both fixes were confirmed to be in 0.24.0 and not in 0.23.0 (`git merge-base --is-ancestor`).
