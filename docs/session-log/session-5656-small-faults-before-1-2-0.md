# Session 5656 — Small faults and notes left before release 1.2.0

One pull request for what the last device check and the pending-notes issue (#7338) still held.

- **A highlight dragged into the sidebar jumped to the top of the window** (#8264; #8127 fixed it on Chromium). WebKit takes a pointer over text it may not select for the next text it may, in document order: the top bar's. CSS alone (`user-select`, `pointer-events`, `inert`, `visibility`) moves the end to some other text but never to the pointer's height, so `highlightDrag` puts it there itself (`keepInNotes`). Once per `selectionchange` was not enough: near the pane's top WebKit scrolls on a timer of its own and sets the end again each time, which flickered; before each frame it did not. The first version of that loop outlived its drag (the end of the drag queued one more frame over the handle of the one already waiting): the next press brought the old highlight back and dragged its text. It showed only as another smoke test going red, the tooltip one, with GTK's drag icon under its pointer.
- The review found the same fault left on a scrolled page: a line scrolled under the top bar has the top bar's text at its place, and the end was worked out once, not as the browser scrolled on. The end is now looked up in each frame, and is the start of the line's row where something else stands there.
- **Pages found by name in Search had no page icon** (#8266). The other lists, and Search's own group headings, had it.
- **Ctrl+C with nothing selected emptied the clipboard** on WebKitGTK. `useAppKeyboardShortcuts` now stops that key press. It stands there and not in the outline's copy handler because the loss is the same in every view. It reads the key by `chordKey`, so a Russian or Greek layout is covered. It listens on `window`, after the outline's own copy of selected blocks on `document`.
- **Notes of #8252:** a block's grip and chevron cells are counted once, and `--block-task-shift`, a second name for `--block-cell`, is gone.
- **Notes of #8255:** `handlePriority` sets the priority through the command its comment described (`set_priority`); a task made with Enter whose save is refused has a test; and the `page-tasks` mutation run has two test files instead of four. Two short tests of the view's own wiring (the fold button, a picture moving from under the text into it) kill what only the other two files killed. Splitting the chevron's tests off, as the note proposed, was measured too: it saved 8 % on the same slice of the file, this 19 %.
- **Note of #8256:** `watch-prs.sh` took a red run for one still running where the run's id was part of a longer number.

Reds seen first, each by the assertion it names:

- `e2e-tauri/smoke.e2e.ts` (*keeps a highlight dragged into the sidebar in the notes*) on a build of `main`: the highlight also held the top bar's *Today*, the page's title and *Blocks*.
- `e2e-tauri/block-clipboard.e2e.ts` (*keeps what was copied when Ctrl+C is pressed with nothing selected*) on the same build: no text on the clipboard.
- `PageIcon.places.test.tsx` (*a page Search found by its name*): no icon in the row.
- `useSlashCommandProperty.test.ts`: `set_property` written where `set_priority` was expected.
- `watch-prs.test.mjs`: a pull request with a red check was reported as one that can merge.
- `e2e/copy-blocks.spec.ts` (*a highlight dragged into the sidebar stays in the notes, at the pointer’s height*), on Chromium: with `main`'s code the first line is missing at the top bar's height; with the loop left running the old highlight is back at the next press. Its neighbour (*on a scrolled page that highlight stays in the notes, and follows the scroll*) finds the end outside every row without the check for what stands there. The smoke test has the scrolled case too, red on a build of the version the review read.
- `e2e/page-icon.spec.ts`: no icon in the search result.

Text over the top bar, and an emptied clipboard, show only on WebKitGTK, so those two have their tests in `e2e-tauri/`.

Trap: `getSelection().toString()` leaves out rows out of sight (`content-visibility`), and a row not drawn yet has no text, so a test of a highlight on a long page compares the rows its ends are in.

Left: where the first move out of a block being edited is a jump, Chromium drags the text instead of highlighting it. `main` does the same.
