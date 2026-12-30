# Session 5459 — you come back to where you were

Issue #8038: fourteen places where leaving a view and coming back lost the place. The aim was one way to keep a place, used by every entry.

A place is the block at the top of the view and its offset, plus the day it is in for the journal (`scrollPlace` in `page-mode-switch.ts`). `holdScroll` puts the view back there each frame while content loads, for about three seconds or until a press, a key or a wheel. `useScrollRestore`, the zoom, Edit as Markdown and the Blocks / Page switch all go through it. A pixel offset could not do this: references, properties and placeholders above the block change height after the first paint.

Decisions:

- Only Back and Forward (`arrivedByStep`) return to a place inside the journal. The arrows and the mode tabs open a day or week at its top.
- A list returns to the row you opened only when you opened it with the keyboard. A pointer has no cursor to give back.
- Stream keeps the days it loaded for the session, or the day you left is not there to go back to.
- A folder from a page's path is a list of chips beside the saved ones, in memory only. Filters added while it shows go with it.
- The caret after the page switcher comes back in Blocks only. Page mode has no roving editor to give it to.

Traps:

- A scroller that sits lower than it was placed has not always been scrolled by the reader. The loading skeleton shrinks and the page fills in between two frames, so the hold saw a smaller `scrollTop` and let go, one time in three on a production build and never on the dev server. It now ignores that while the scroller was at its end.
- The dev server mounts twice (StrictMode), which leaves one Pages row at its estimated height, so `pages-scroll-restore.spec.ts` is 8 px off there. Run the scroll specs on the build Playwright makes.
- Playwright's own click scrolls a tab that is out of view, so the settings test needs a window tall enough to pin the rail, or it passes without the fix.

Cancel in Edit as Markdown was checked in WebKitGTK (MiniBrowser on the mock) as well as Chromium: it came back to the same place in 4 of 4 tries.

Each entry has a test that was seen red with its fix taken out. Run: typecheck, oxlint, the vitest files of the changed areas, and the related specs on the mock and on the bridge. The full suites were left to CI.
