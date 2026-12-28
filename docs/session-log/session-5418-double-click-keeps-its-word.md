# Session 5418 — a double click keeps the word it selected

`e2e/copy-blocks.spec.ts` went red on `main` in CI run 52400556288: a double click on a block that was not being edited opened it with only a caret.

ProseMirror writes the editor's own selection over the page's 20 ms after it gets focus. When opening the block takes longer than the gap between the two presses, that timer runs after the second press and before the editor has read the word the browser selected, so the old caret replaces it. `markdown-reveal.ts` now gives the editor the word at the second press, so the timer has nothing else to write.

- Chromium leaves a range alone on a double press and then extends it by characters. Setting the word without giving the browser its caret back turned a double-press drag from `bravo charlie` into `bravo cha`, and selected nothing when dragged backwards. `copy-blocks.spec.ts` now drags on the second press.
- Page mode has the same race on the click that first focuses its editor, so the rule covers every double click, not only a first press on the static render.
- happy-dom fires `selectionchange` at once where a browser queues it, so the unit tests hold the event back.

Reds: `npx vitest run src/editor/extensions/__tests__/markdown-reveal.test.ts` without the change fails three tests, one with the run's own `expected '' to be 'plain'`. Without the caret given back, `just e2e-bridge e2e/copy-blocks.spec.ts -g "words highlighted in a block"` gets `Second li` for `Second line`.

By hand, with the CPU throttled 16 times: a block lost the word in 15 of 42 double clicks before and 0 of 42 after; page mode's first double click after a load lost it in 5 of 8 loads before and 0 of 8 after.

Ran: `just check-fe`; `copy-blocks`, `canvas-edit`, `canvas-create`, `page-mode-block-menu`, `palette-link-insert` and `insert-emoji` on the bridge; `markdown-reveal`, `page-mode-reveal`, `chip-reveal`, `block-syntax-reveal` and `click-caret` on the mock.
