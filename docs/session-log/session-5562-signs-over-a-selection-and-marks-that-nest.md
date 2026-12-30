# Session 5562 — signs over a selection, marks that nest, and menus that grey out

Second of five PRs for #8044: the first half of its heading "Formatting and Turn into".

A sign typed over selected words (`*`, `_`, `` ` ``, `~`, `=`, `[[`) formats them where it replaced them, `***both***` typed is bold and italic, and marks that start at one place are written nested by where they end, so `==**one** two==` no longer comes back as `**==one==**== two==`. `Ctrl+Shift+7` and `Ctrl+Shift+8` make a numbered or bulleted item, in blocks, page mode, on ticked blocks and in *Edit as Markdown*. *Format* and the selection bubble grey out what does nothing at the selection, and *Format* has the link button on touch. A callout of a type Agaric has no style for is headed by its own name. Page mode holds still as the caret goes into a code block or a callout without a title.

Decisions and traps:

- Signs over a selection are the first form #8044 lists: only the signs above, and each press stands in for the one before it, so one `Ctrl+Z` gives the words back, still selected. `Ctrl+Z` for each press would have walked through italic on the way back from bold.
- `addMark` on words in inline code takes the code off, as `Code` excludes every other mark. So a sign over words in inline code stays text.
- This TipTap version writes the typed sign first and an input rule's conversion as a history step of its own. One `Ctrl+Z` after `***both***` therefore gives the signs back.
- What is typed after a closing sign has the marks that sign was typed in. Taking them from the caret instead left `**bold *it*** x` italic to its end.
- The list keys put on the list style and never take it off, as the heading keys do. The stock TipTap list keys are stripped: they made a list node Agaric does not store.
- A mermaid block and a formula still change height as the caret enters: there a drawing gives way to its source, which is another thing than a line of syntax.

Red first, each with `just falsify` on the line that does the work: `wrap-selection.test.ts` (five), `flanking-marks.test.ts`, `markdown-inline-syntax.test.ts` (two), `markdown-reveal.test.ts`, `toolbar-config.test.ts`, `FormatMenu.test.tsx` (two), `callout.test.tsx`, `use-ticked-block-keys.test.ts`, `source-buffer-keys.test.ts`.

E7-17 (the link row under a selection moving the page) had gone with #8082, and E5-19 (`Ctrl+Z` after `- ` leaving the bullet) with #8070.
