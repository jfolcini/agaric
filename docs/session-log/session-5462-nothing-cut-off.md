# Session 5462 — nothing is cut off or covered

The fourteen boxes of #8042: what a row, a bar, a title, a sheet or a list shows is whole on a phone, a tablet and a computer. No box is left out.

## Causes worth knowing

- **A list capped by a number of pixels.** Pages, Tags, Trash and History each took `100dvh` minus a guess at what stands above them, so the page scrolled too. The view is now a flex column and `ViewListScrollArea` takes what is left, at least 16rem.
- **Its minimum height has to be a set one.** With `min-height: auto` until the first row is there, the wrapper was as tall as the whole list for one frame, and the virtualizer mounted every row (239 of 300 tags). The spec watches the most rows any frame holds.
- **React holds a suspended part back for 300 ms** however fast its chunk comes, so fetching the chunk ahead is not enough: the component has to come through `lazyWithPreload`'s synchronous thenable. `lazyPart` does both.
- **"Sync" in every language.** The issue asked for the short label in German. The layout test showed the state cut off beside *Sincronizar* and *Synchroniser* as well.
- **A bar that fits by two mistakes.** The formatting bar left out the gaps between its buttons and most of its More button, and added 24 px each for a badge *Format* and *Turn into* no longer have. On a phone the two nearly cancelled out, at 600 and 820 px the More button hung over the edge. Counting only the gaps took Outdent off the bar at 412 px, so the reserve went as well.
- **An instant popover meets the closing one.** A date pressed within about 80 ms of an Escape in the Agenda's *View* closes again, as the closing popover takes the focus back. `main` does so from the second opening on; the 300 ms wait hid it for the first. `ungroupAgenda` waits until the popover is gone.
- **The performance API keeps 250 entries.** The dev server and the bundle both load more files than that, so a spec that looks for a late chunk there never finds it; `waitForResponse` does.

## Choices

- A confirmation keeps its words in a low window: only a sheet with a field hides its description there.
- A sheet's rule for a low window is `max-height: 299px` (`short`), which a keyboard leaves on a phone on its side.
- *Outgoing links* cuts its rows as *Incoming links* does, so it got the same two lines.
- The state while a device is paired and nothing has synced is *Never*; the issue names none.
- A row cuts at its second line, so a link that comes later in a long block is still not in it. The issue leaves starting the row near the link for later.
- *Incoming mentions* keeps its one line: the issue names the links alone.
- *Load more* in Trash and History stands under the list's room, so at the foot of the window when a filter leaves few rows.
- Giving the focus back to the line of a refused Markdown save, which the issue calls optional, is not built: the message stays in view, and it names the line.

## Red first

`e2e/nothing-cut-off.spec.ts` and the new test in `e2e/view-change.spec.ts` ran on a build of `main` first and failed on the numbers they measure: a chip's right edge at 1425 of 1080 px, 22 px of a field left over a keyboard, tabs 30 px tall, the page round a long list 8 px longer than its window (135 px for Pages on a computer, measured by hand). `useToolbarOverflow.test.ts` has the bar whose More button was a few pixels short.

`just falsify src/lib/lazy-with-preload.ts "const part = lazyWithPreload(load)" "const part = Object.assign(lazy(load), { preload: load })" -- npx playwright test e2e/view-change.spec.ts` goes red on the first frame of the calendar.

## Old behaviour that tests pinned

- `AppSidebar.test.tsx`, `App.test.tsx`, `sync-happy-paths`, `sync-events` and `sheets-drawer-rows`: the Sync row's long words.
- `phone-view-headers`: the page scrolling around the list of Pages.
- `recents-row-hides`: over Pages the row left when the page round the list scrolled. The case is the Agenda now, whose page still scrolls; a list with its own scroller never moved the row.
- `useToolbarOverflow.test.ts`: the test of the 24 px reserve went with it.
- `block-ref-chip-css.test.ts`: takes a length in `min(…)`.
