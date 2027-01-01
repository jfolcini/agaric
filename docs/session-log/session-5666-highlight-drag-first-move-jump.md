# Session 5666 — A drag out of the edited block highlights however far its first move goes

Left open by #8270 (session 5656): a press in the text of the block being edited, dragged down fast enough that the first movement the page hears is already on another block, dragged the text instead of highlighting it. Chromium only, so Windows and Android; WebKitGTK does not do it.

**Cause.** Chromium asks what a press drags at its first `mousemove`, after the page's `pointermove` handlers. `highlightDrag` draws its highlight there once the pointer leaves the block, so Chromium found the press inside a highlight and dragged it. A smaller first move stays in the block, where nothing is drawn.

**Fix,** in `use-block-drag-select.ts`: a `dragstart` is prevented once this hook has drawn a highlight, unless its target is itself `draggable`. A press past the end of a line gives a `dragstart` on an element, not a text node, so the target's type does not tell text from the rest. Both halves have a case: before anything is drawn, a drag is the browser's own, such as one from just past the last letter of highlighted text, which Chromium counts as on the highlight and `getClientRects` does not; and a linked picture can be dragged while another block is edited, where the highlight is drawn at the first move.

**Highlighted text pressed on** had the same fault in another form: a jumping first move replaced the highlight before Chromium asked, and it dragged the new one. The first move is now left to the browser. Only the first: after a second or third click Chromium drags nothing, and that drag still has to leave the block.

Reds seen first, `just e2e-bridge e2e/copy-blocks.spec.ts -g "first move"` on `main`'s hook:

- *that drag highlights too where its first move is already on the next block*: the highlight did not match, having stopped at the jump.
- *text highlighted in the editor before the press is dragged, however far the first move goes*: the small move passed; after the jump the editor's text was not `Second line`.

Falsified on the fixed hook (`-g "first move|linked picture is still"`), each red in the test it names: no `dragstart` listener (the jump out of the edited block); no `draggable` exception (the linked picture); preventing before anything is drawn (highlighted text pressed just past its end); not leaving the first move (highlighted text, the jumping drag); leaving every move on a highlight (the third click's drag stays in the block).

Ran: all of `copy-blocks.spec.ts` on the bridge, the drag tests of ten other specs on the mock, vitest `--changed`, typecheck, oxlint. Not checked: WebView2 and Android WebView themselves. Dragging down from a formula in the edited block highlights nothing, before and after.
