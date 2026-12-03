# Session 4651 — Review notes and flakes from the PRs merged in the last day

The maintainer asked for one PR to address the non-blocking findings still open from the 67 PRs merged since 2026-12-02T18:15Z, and the flakes seen in that window, ahead of the 1.0.2 release.

Three read-only agents went through #7211–#7280. Each one read every review body, inline comment, issue comment and "Left out" / "Not fixed" line, and checked them against main at 2dd275d22. Most findings were already fixed by #7236, #7240, #7261, #7263 or #7277, or decided in those PRs' logs. Six were still open and are fixed here:

- **Open link on attachments (#7259).** *Open link* on an `attachment:` link, from the block menu and from page mode's link bubble, now downloads the attachment as Ctrl+click does. Before, it handed the link to the system opener, which refuses it, so the user saw a failure toast. No other `openUrl` caller receives such a link: the static renderer and `external-link.ts` already branch on it, and the rest open file paths, http(s)/mailto links or fixed URLs.
- **A dead exit mock (#7272).** `useAndroidBackButton`'s test drops its `exit` mock. The hook stopped calling `exit`, so the mock's `not.toHaveBeenCalled()` could never fail.
- **Cleanups:** a single-child fragment in `PairingDialog` (#7268); the engine crate's self dev-dependency comment (#7264, #7277); a broken anchor in `properties.md` (#7243); an over-wide header in `page-mode-paste.spec.ts` (#7267).

Left to the maintainer:

- In page mode, a URL pasted with Shift is still turned into a link (#7267). Fixing it means changing the order the paste plugins run in, which also touches block mode.
- The phone logs `error sending mDNS: Operation not permitted` every 0.7 s (#7272). No issue tracks it.

Flakes:

- **#7271** (the block drawer's Add property click opens no popover, bridge lane) was the only open flake issue. It did not reproduce: 80 runs with the renderer throttled 4×, CI's bridge shard 3/3 twice (886 passed), and 300 runs on 4 workers, all at a load average of 12–16 on 4 vCPUs, with an `aria-expanded` check and an event log around the click. The issue is closed with the commands and a lead.
- **`mirror_convergence` and `large_batch_fanout`** timed out once in a local full verify that ran beside other builds. CI never saw them fail. `large_batch_fanout` loops to `MAX_BATCH_BLOCK_IDS`, which the ceiling PR raises to 5,000, so their timing is measured and handled there.
- Every other flake from the window was already fixed on main (#7225, #7238, #7257, #7276).

**Suites run:**
- vitest over `src/components/editor`, `src/editor/page-mode`, the dialogs and the Android Back hook: 2,993 tests.
- `npm run typecheck`, and prek on the changed files at both stages.
- Mock-lane Playwright for the link context menu, the page-mode bubbles and the editor link actions.

Both new tests were shown red with the attachment branch removed.
