# Session 5670 — The page lives with a screen reader on, and comes back when its process dies

Issue #8272: on Linux the page's process died within seconds of turning Orca on. Both parts ship: what killed it is gone from the block rows and the editors, and a page whose process dies for any reason is loaded again.

**What kills it.** WebKitGTK (read in 2.52.6, backtraces from Ubuntu's debug symbols) keeps a table from UTF-16 to character offsets for each text it exposes, one entry per character, and only for text with a character outside Latin-1. Two places index it with a number they do not hold to the text's length, and the vector's bounds check ends the process:

- `AccessibilityObjectAtspi::textAtOffset`: a line's start is kept above 0 but not below the length, its end the other way round. In a row both came from outside the row. At the row's end, because the row's last child is a block, so the text ends in a line break whose far side is the next row. At offset 0 of a row being edited, because the nearest place for a caret before the editor was in the row above, or for the first row in the page's header. Every row has a character outside Latin-1: a button or image counts as U+FFFC.
- `AccessibilityObjectAtspi::selectionChanged`, and the same count behind `CaretOffset`: an editor's text is its `innerText`, which has nothing for a button or an image, while the caret's place counts one for each. This one needs no question, only a caret moving near the end with accessibility on. A picture is two buttons and an image, and brings two of ProseMirror's own separator images.

**What changed in the markup.**

- `CaretStop`, an empty 1 px box no caret can enter but WebKit takes for a place for one, is the first and the last thing in a block row and in an embed's row. Each was taken out alone: without the last the end of a row is fatal, without the first a short first row being edited is. It is `aria-hidden`, which takes it out of the reader's tree and keeps its effect.
- `SpareText` ends every editor, in WebKitGTK only, with one line of 5000 spaces nobody sees: the caret's place may run past the words, but not past those. They come after every caret, so the lines the reader speaks are the ones it spoke before.

It took five versions, and each of the first four kept the page alive in the checks made for it:

- A filler per page-mode block and the fold button's name as text. The independent review heard Orca read other lines than `main` does, and found the button's name in page mode's find and in copied words.
- 5000 empty lines after the last block, for Orca to say "blank" there. Walking one editor on the bus took 14 seconds.
- The spaces, selectable. The text then ended inside them for the keys too: Ctrl+End, Ctrl+Shift+End and Shift+Down did nothing on Linux, reader or not, and the last line read empty (the review's second look). `user-select: none` gives the keys back.
- Unselectable spaces alone. A place asked about inside them became the next one on the page, past the text's end, and Orca asks: the page died. `role="img"` makes them one character in WebKit's places while the text keeps all 5000, so that place is inside the text again.

**The page's process.** `watch_page_process` reloads the window one second after the process ends. It ends the app instead when nobody listens any more (it is quitting, or the page never came up) or when the last end was under ten seconds ago. The second is there for a session's end, where the page's process can be told to end before the app is: killed 0.3 s before the app's SIGTERM, the app ended with no reload.

Checked with Orca 46 speaking in the real app, driven by the X server's keys: a new page, lines, arrows, clicks, tasks, bullets, a pasted picture, text in Cyrillic, then page mode over the same; and with the browser mock over Pages, Agenda, Search, Tags, Journal, Trash, Settings, references, queries and code. All of it lives; `main` dies at the first Enter.

Reds, each seen first:

- `e2e-tauri/smoke.e2e.ts` *tells a screen reader of lines within the row it asks about*, on a build of `main`: WebKit's process is gone from the bus at the question for a line.
- The same file's *keeps the page for a screen reader as the caret passes pictures and controls*: on `main`'s build the session is gone at the first key beside the pictures; on a build with the rows' part alone, at the caret's move in page mode. Its last parts on the builds before: the page's last line is not read at the caret after Ctrl+End with the spaces selectable, and the process is gone at the question for the editor's last place without `role="img"`.
- `e2e-tauri/keep-running.e2e.ts` *loads the page again when its process ends…*, on `main`'s build: "the page was not loaded again".
- `tray::…a_page_whose_process_ends_keeps_the_app_unless_it_ends_again_at_once`, `…while_the_app_quits_is_not_loaded_again`, `spare-text.test.ts`, and the two `CaretStop` tests in `SortableBlockWrapper.test.tsx` and `EmbedEditInPlace.test.tsx`.

Traps:

- The accessibility tree is built after the first question, and the second fault is silent until then: a test asks for the rows once before it moves the caret.
- The unit tests' DOM passes for WebKitGTK by its user agent, so their editors got the spare line too, and a test that read a canvas card while it was being edited failed by timing, once in CI. `src/test-setup.ts` takes it out. A real-app spec that wants an editor's text takes `getText()` or its paragraphs, never the editor's `textContent`: the two-device spec did, and failed in CI; the mock lane is Chromium, which has no spare line and cannot show what it does.
- A page that lives while the caret moves can still die of a question, so a change here is asked about every offset of an editor and heard in Orca, and its keys are compared with `main`'s.
- Orca's speech is only worth comparing with two Orcas at once at most: five starve each other.
- Orca 46 takes single letters for its own commands in a WebKitGTK window, a plain text field included, so its keys do not type; the run above pasted. That is Orca's, on `main` too.
- A second Orca's `--replace` ends the first: runs side by side need a PID namespace each.

Left, each fatal only if a reader asks for the line at that very place, which Orca did not do in any run: the *Exclude journal pages* chip and the list in Pages, the end of *Blocks linking to this page*, the end of the pane that holds the page, and the end of an empty bullet that is the page's last row and not being edited. `CaretStop` at the pane's end was tried and is not enough there, because the list in it dies first. On the canvas, a card being edited was asked about and typed in, but not heard in Orca. Asking a table's cell for its role's *name* is fatal too, on any page with a table; Orca asks for the number, and went through tables in both modes.

Beside checkboxes and pictures in page mode, Orca starts a line a few letters late, one for each control before it ("o" for "two"). The same with and without these changes: it is WebKit's two counts again.
