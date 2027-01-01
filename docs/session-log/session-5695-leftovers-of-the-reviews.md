# Session 5695 — leftovers of the reviews: join order, equations, pictures, find, zoomed text, two screens

Eight faults that reviews had left as notes. All eight held; seven were reproduced, the window on two screens was not (see below).

- **A first sub-block joined into its parent** gives its sub-blocks its own place. They went after the parent's other ones, so the page read in another order. The three that do this (Rust, the store, the mock) each ask for the block's place among the target's children, and append where it has none.
- **Enter after a display equation was written** starts a line under it in page mode too. The input rule left the caret in the block after the equation, where there was one, so a line begun there ran into that block: it now selects the equation in every place. An equation in a line of text still opens its LaTeX, as a split over that selection would delete it.
- **A picture edited out as Markdown** goes with its file. The delete runs under the undo hold of the save, and the message that offers *Undo* comes after the hold, since there is no entry to offer while it is open. Cut from the buffer, a picture counts as on the clipboard, as one cut from a block does. Not done for the mirror's ingest: the file is edited by another program, which may be halfway through moving a line.
- **Find in page**: at the page's top nothing is left to scroll, so the page starts lower while the bar is over a match there, and goes back as find closes. The scroller is the page's, as a table is a scroller of its own. A match in a block higher than the view is scrolled to itself, as the block's middle can be a screen away.
- **`useScrollIntoViewOnFocus`** takes its margins back as the focus goes.
- **Android's largest text**: the web view enlarges the line and no `rem` or `em` length, so `useFontSize` measures a line once and `--text-zoom` takes the first line's box along. Checkbox, arrow and bullet keep their size: twice as large they need a cell twice as wide, and every level would take 48 px of a phone's width from text that is already twice as wide. The chips have a row of their own under the text, and their height follows already (#8301).
- **A maximized window on a screen of another scale**, on Windows, leaves that state for a moment as the page first shows, gets its kept size, and is maximized again. That replaces #8232's try, which waited for the first `Resized` and so undid a tile. The screen's scale is kept beside the size, so it happens only where the scale differs. Windows delivers the `Resized` only once the window is maximized again, when the window-state plugin skips it, so the plugin is told to save the size before that; else the next start has the old one again. Left as it was on macOS, where tao queues each zoom until after the call and the two would cancel out. The save and the limit to Windows came from the review. No container has two screens of different scales: read in tao and the window-state plugin, tested for the file and the decision alone.
- **An inherited tag's chip** opens its tag, as the page's own do.

Traps:

- The `[data-text-zoom]` line is what an e2e spec enlarges; an `em` in that emulation doubles too, which the real web view does not do.
- `e2e/in-page-find.spec.ts` "Ctrl+F finds the selected text with its spaces as they are" fails on the Vite dev server, on `main` too: React's `flushSync` warning is an error for the fixture, and only the dev build prints it.
- ProseMirror hears of a selection made by a key a moment later, so a spec that cuts at once cuts what the browser has selected and no `cut` handler sees it. `removed-picture.spec.ts` waits for the editor's own selection.

Reds, each on the unchanged source:

- `npx vitest run src/components/pages/__tests__/PageTagSection.test.tsx src/hooks/__tests__/useScrollIntoViewOnFocus.test.ts src/editor/__tests__/math-keys.test.ts src/stores/__tests__/page-blocks-move.test.ts`: 6 red.
- `cargo nextest run --workspace -E 'test(conformance)'`: `merge_blocks` red against the old order.
- `npx playwright test e2e/page-mode-math.spec.ts -g "goes on under it"`, `e2e/in-page-find.spec.ts -g "find bar"` (three red), `e2e/nothing-cut-off.spec.ts -g "fold arrow"` (10.6 px off).
- `just e2e-bridge e2e/removed-picture.spec.ts -g Markdown`: the file stays when the delete is left out, and is gone after a cut when the buffer does not remember it.
- The review's table: `npx playwright test e2e/in-page-find.spec.ts -g "in a table"`, red on a phone with the match's own scroller.

The review found six things, all fixed here: the two on the window, the table, the stale line in `highlighter.ts`, a focus ring faded with the inherited chip, and the chips missing above. Its second look found the lost size that a resize after the correction would have brought.
