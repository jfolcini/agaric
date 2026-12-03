# Session 4627 — a press beside a card's text always puts the caret at the end

A canvas fix found while reviewing slice 9 of #7214: `e2e/canvas-edit.spec.ts`'s "around the text of the card being edited" failed about one run in seven on the bridge, with the typed letter at the start of the card instead of the end.

**Cause.** A press on the padding of the card being edited calls `caretToEnd`, which runs TipTap's `focus('end')`. After a caret key such as Ctrl+Home, the DOM's caret has moved but ProseMirror reads it only on the next `selectionchange`, which Chromium can deliver late. ProseMirror's selection is then still at the end, so `focus` sets nothing and writes the selection to the DOM only on the next frame. When the late `selectionchange` arrived first, ProseMirror took the key's caret and the frame wrote that back.

**Fix.** `caretToEnd` (`useCardEditor.ts`) calls `view.focus()` straight after `focus('end')`, which writes the selection to the DOM at once, so the late event reads the end. The test is unchanged.

**Ran:**
- on the bridge, that test 20 times before the fix (3 failed) and 30 times after it (all passed), and the whole `canvas-edit` spec;
- vitest over the canvas, typecheck, oxlint and oxfmt.

**Shown red:** with the fix undone, the test failed 2 runs in 30 on the bridge with the predicted text. A copy that sends a `selectionchange` right after the press failed 7 in 10 without the fix and passed 10 in 10 with it. That copy is not committed. The failure is a race, so the committed test catches a regression only some of the time.
