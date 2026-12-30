# Session 5488 — Unreliable browser tests p to z, and two faults behind them

Every browser spec of the real backend named p to z was run with the processor busy, and with the backend's answers late (`E2E_LATE_ANSWERS=300`).

**The app was at fault twice.**

- *The focus jumped back a frame after a block opened.* `mount()` in `use-roving-editor.ts` gave the editor the focus in the next frame whatever had been pressed since, so a menu opened in that frame closed.
  `page-icon.spec.ts` lost its ⋮ menu to it about once in 60 runs. `focus-soon.ts` now asks first whether the focus is free, or still on what asked for the mount.
  TipTap's `commands.focus()` has the same frame inside it, which is why `mount()` no longer calls it.
  An empty page opened in page mode took the focus the same way, and a clicked equation opened its LaTeX field whatever had been pressed since; both now ask first too.
- *A day being merged was shown empty.* `load_page_subtree` read whether the page was live, then its blocks.
  A sync that merged the day away between the two left a live page without blocks, and page mode took the lines just written off the screen until the next read.
  Both reads are now one snapshot. This is the moment #8098 describes in the two-device test; that test's wider look stays, as its two calls can still straddle the change.

**Three tests looked too early or at the wrong thing:** the property picker's filter, *Backspace deletes query character*, and the popup sampler of `suggestion-popup-stability.spec.ts`, which could stop having sampled one frame.

**The soak had a fault of its own:** a test that stops `page.clock` also stopped the soak's delays, so its answers never came.

Traps:

- An app built for these tests needs `VITE_E2E=1`; without it nothing boots, and every red means nothing.
- `spec`'s `onlyFailures` prints no durations for the real app's tests.

Ran: `page-icon.spec.ts:56` 240 times with the processor busy; the three tests 60 times each, and red once each on a planted fault; the editor's unit tests; the page commands' Rust tests, the new one red 3 of 3 without the fix.
