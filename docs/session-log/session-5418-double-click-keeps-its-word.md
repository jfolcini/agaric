# Session 5418 — a double click keeps the word it selected

`e2e/copy-blocks.spec.ts` went red on `main` in CI run 52400556288: a double click on a block that was not being edited opened it with only a caret.

ProseMirror writes the editor's own selection over the page's 20 ms after it gets focus. When opening the block takes longer than the gap between the two presses, that timer runs after the second press and before the editor has read the word the browser selected, so the old caret replaces it. `markdown-reveal.ts` now gives the editor the word at the second press, so the timer has nothing else to write.

- Chromium leaves a range alone on a double press and then extends it by characters. Setting the word without giving the browser its caret back turned a double-press drag from `bravo charlie` into `bravo cha`, and selected nothing when dragged backwards. `copy-blocks.spec.ts` now drags on the second press.
- Page mode has the same race on the click that first focuses its editor, so the rule covers every double click, not only a first press on the static render.
- In the padding left of the text `posAtCoords` answers the block, position 0, on every line of it, which made the word lookup throw. `pressAt` reads such a press at the text's left edge, where the browser takes the line's first word. A double click in a quote's left padding in page mode now selects its first word too, where it selected nothing.
- happy-dom fires `selectionchange` at once where a browser queues it, so the unit tests hold the event back.

Reds: `npx vitest run src/editor/extensions/__tests__/markdown-reveal.test.ts` without the change fails four tests, one with the run's own `expected '' to be 'plain'`. Without the caret given back, `just e2e-bridge e2e/copy-blocks.spec.ts -g "words highlighted in a block"` gets `Second li` for `Second line`.

By hand, with the CPU throttled 16 times, double clicks that lost the word before and after: in a word 16 of 62 and 0 of 62, in the padding 5 of 20 and 0 of 20, in a wrapped line's padding 4 of 20 and 0 of 20. Page mode's first double click after a load lost it in 5 of 8 loads before and 0 of 8 after.

Ran: `just check-fe`; `copy-blocks`, `canvas-edit`, `canvas-create`, `page-mode-block-menu`, `palette-link-insert` and `insert-emoji` on the bridge; `markdown-reveal`, `page-mode-reveal`, `chip-reveal`, `block-syntax-reveal` and `click-caret` on the mock.

`e2e/editor-lifecycle.spec.ts` "a click on a block in another journal day" failed on every run on a Tuesday, on `main` too: today's section then lies between the two empty days it picks, and the day scrolled away draws a placeholder. It now scrolls to each day before reading it; it passes with the clock set to each day of the week.
