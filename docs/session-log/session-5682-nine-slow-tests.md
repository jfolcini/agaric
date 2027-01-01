# Session 5682 — nine slow tests, and two seconds off a print

Nine tests took longer than the limits set before release 1.2.0: 6 s in a browser, 1 s for a unit test, 2 s in Rust. Each was timed step by step before it was changed. None lost an assertion.

**The print was slow, not its test.** Both *Print… puts on paper what the reader has not scrolled to* tests spent 2.07 s in `page.pdf()`, where other pages took 0.1 to 0.25 s. Leaving the page's parts out one at a time led to the picture. Chromium holds a print for two seconds when a picture was deferred by `loading="lazy"` and then switched to `eager`, even once it has loaded, and `fillPageForPrint` makes that switch. A bare page with one picture shows the same; a picture that was never lazy does not. Attached pictures and the pictures pasted into a line no longer ask for lazy loading, which did nothing for them: their bytes are already in memory when the `<img>` is drawn. The browser's part of the print fell from about 2,100 ms to between 70 and 185 ms, in both editing modes. A picture from the web keeps `loading="lazy"`, which saves a download, and so keeps the wait when it has not been scrolled to. Measured in Chromium only; WebView2 and Android's WebView are Chromium too, but nobody timed a print there.

**Waits in a row.** The dial-timeout test had ten cases of two dials, each dial waiting out its 200 ms. The cases run side by side now, each with a log subscriber of its own (`with_subscriber`), so a case still counts only its own warnings. The test of a peer announced on the old network gave 500 ms to dials that nobody can answer; `lone_device`, whose peer is nowhere, has the 200 ms the other such tests have.

**Several scenarios in one test** are tests of their own: the date editor by list, the caret and the scroll with the keyboard up, the icon set and the icon removed, and the histories of an unwritten sync by the command that follows it. The scroll test now also asserts that the page starts scrolled down, without which its swipes would prove nothing.

**Too much mounted.** The `Ctrl+A` test mounted 500 rows twice. The block it zooms into starts folded, so only the zoom mounts them. One real mount of 500 rows is left, which the test needs to go past the cap.

## Traps

- Mutating `write_before_a_command` to return at once makes the history tests time out, because a command waits until nothing is owed. That is no kill. Marking the debt as tried without replaying it is one.
- No mutation of the app that was tried turned the restore history red. It goes red when the search reads the rows ahead of what the sync owed, as in session 5672: it pins how the search judges that history.
- Nested `just falsify` runs report the opposite of each other, since a caught mutation exits 0. Read the failures. `just` also runs from the repository's root, so a `cargo` command under it needs `bash -c 'cd src-tauri && …'`.

## Reds

Each was one `just falsify` on the file named, running that test.

| Test | Broken | Red |
| --- | --- | --- |
| attached picture (`StaticBlock`, `GatedImage`) | `loading="lazy"` put back in `AttachmentRenderer.tsx`, `GatedImage.tsx` | expected `'lazy'` not to be `'lazy'` |
| print, both modes | `PRINT_FILL` not dispatched in `print-fill.ts` | `paper.pictures` is empty |
| date editor, all three | `onInteractOutside` prevented in `TaskRowMarks.tsx` | 2 editors, not 1 |
| caret above the keyboard | no resize listener in `useScrollIntoViewOnFocus.ts` | caret at 632, limit 462 |
| one scroll reaches the header | `touch-action: none` on the scroller | "the swipes reach the top": 725, not 0 |
| icon set | no `PageIcon` in `PageRow.tsx` | 🌱 not found |
| icon removed | *Remove icon* does nothing | 1 icon, not 0 |
| `Ctrl+A` | whole-page scope in `use-block-zoom.ts` | 512 ids, not 510 |
| `Ctrl+A` | ids cut at 500 in `use-block-tree-keyboard-shortcuts.ts` | 500 ids, not 510 |
| dial timeout | the away peer logs at `warn!` | 2 warnings, not 0 |
| dial timeout | `silent_but_there` ignored | `PeerAway`, not a failure |
| old network | `discovered.clear()` removed in `session_supervisor.rs` | `[(None, None)]`, not `PeerAway` |
| histories: undo, purge | the debt marked tried without a replay in `owed_rows.rs` | "text lost", "text lost to a purge" |
| history: restore | `rows_for_a_command(d)` made `rows(d)` in the test's own `restore` | `deleted_at mismatch` |

## Review

Three findings, none blocking, and it saw every changed test go red for itself. The comment in `useEnteredViewport.ts` still told of the lazy attribute: fixed. The reds were not in this log: added above. A picture from the web still costs a print two seconds: a deliberate trade, said in the comment in `GatedImage.tsx` and in the pull request.

The bot approved with two notes on comments, both fixed: a figure in `GatedImage.tsx`, and a half of `impatient_scheduler`'s doc comment that only explained who had stopped using it.

## Checks

`npm run typecheck`, lint, the 229 related vitest files, clippy, the three Rust files' tests, and the related Playwright specs on the mock and on the bridge. The times are in the pull request.
