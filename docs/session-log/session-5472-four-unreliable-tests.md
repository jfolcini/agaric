# Session 5472 — four unreliable tests

Four tests that failed now and then: three reported by the builder of #8089, the fourth from the CI of #8086. Three of them led to a fault of the app.

- **More's *Attach file…*** (`attachments.spec.ts`): not the picture's insertion, as the report read it; a picked file is never put in the text. The *More* menu gives the caret back to the editor once it has faded out, when nothing holds the focus. `blurEditors` leaves it nowhere, so under load its Escape and its blur came before that. The menu is right and the spec now waits for it to be gone, in the words #8086 uses, so the two merge.
- **A late insertion did take the keyboard**, elsewhere: a picture pasted or dropped in page mode focused the editor when its upload ended, wherever the person had gone, and the rest of a title went into the text. Page mode's guard reads the caret, which stays in its block without the focus. `processFileAttachments` now takes the focus only when `focusIsFree()`.
- **The PDF reader's keys**: the page count was drawn before the passive effect that listens for the keys had run, so the first key could go nowhere. It is a layout effect now. The unit test had an empty `act` that waited for the effect, which hid it.
- **The count also showed too soon**: it came with the document, and pdf.js turns a page down until it has laid the pages out (`pagesinit`), so a key then moved the count and not the page. The count comes with `pagesinit`. If the first page cannot be read, that never fires and `pagesPromise` rejects: the reader says so, where it stayed blank.
- **`use-block-multi-select.test.ts`**: three tests, not one, needed the space store or the resolve store as an earlier test had left it. Every test starts from both stores' initial state.
- **Agenda's *Load more projected occurrences*** (`agenda-projected-repeat.spec.ts`): the button moved 84 px between the mouse going down and coming up, so there was no click. The rows passed on the way to the foot are measured only then, and the virtualizer and the browser's scroll anchoring each made up for the difference. The agenda's list now turns the browser's off. The move came every time and only its moment was luck, so the spec measures it before it presses.

Trap: a trace taken with one more `page.evaluate` before the blur made the first failure go away (0 of 36). Log from an init script, and read it only after the failure.

Reds:

- `npx vitest run src/components/dialogs/__tests__/PdfViewerDialog.test.tsx` with `PdfViewerDialog.tsx` of `main`: 6 failed, among them "expected 1 to be 2" on the key pressed as the count shows. With only the layout effect undone: 4.
- `just falsify src/components/editor/EditableBlock.tsx` with the focus always taken, and never: one arm of "a picture put in the text" each.
- `just e2e-bridge e2e/page-mode-paste.spec.ts -g "stored late"` on `main`'s app: the title is "Late picture of", without " the lake".
- `just e2e-bridge e2e/agenda-projected-repeat.spec.ts -g "Load more projected"` without `[overflow-anchor:none]`: "Expected: 0, Received: 84".

Left alone: jumping down a long Due panel moves its rows the same way (`DuePanel.tsx`; the reviewer measured 16 px and 144 px on the day view). The anchoring to turn off there is the scroller's, `#main-content`, which every view shares. `DonePanel` uses the same hook and was not measured.
