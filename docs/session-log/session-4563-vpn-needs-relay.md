# Session 4563 — docs: some VPNs leave sync working, others need the internet fallback

The maintainer tested the internet fallback behind a VPN that blocked the direct path, and it carried the sync. Other VPNs leave the direct path working. #7202 had removed every claim that a VPN stops sync because none was confirmed. This one says what is now known.

- **`docs/features/sync.md`**:
  - The VPN pitfall says some VPNs leave sync working and others need the fallback. Which kind you have depends on whether the VPN sends local traffic through its tunnel.
  - The no-sync pitfall names that as one cause.
  - The verification note records the maintainer's test.
- **The README, FEATURE-MAP and the setting's description** (in all five locales) say the same.
- **Unchanged:** the claims that the relay is untried across two networks (#6519) still hold; this test was one network with a VPN.

**Checks.** `prek` over the changed files, `node scripts/comparison-scorecard.mjs --check`, and vitest on `src/lib/i18n` and `InternetRelaySetting` passed.
