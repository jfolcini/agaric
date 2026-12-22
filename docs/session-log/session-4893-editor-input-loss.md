# Session 4893 — Stop four editor inputs losing text

Four findings from reading the code, none reproduced before; each went red on the predicted assertion first.

- **A typed `[[Name]]`, `#[[tag]]` or `((text))` left before its lookup answered was gone.** The pickers deleted the text, then dropped the token once the block was no longer there. Putting the text back at serialise time would have to cover every place a block is serialised (blur, split, draft autosave, page mode's save), so the text is no longer deleted: it stays until the token replaces it (`resolveAndInsertPickerToken`), and any answer that brings no token leaves it. While it waits it opens no picker (`isPending`), which is also what keeps a second Enter on a Create row from creating twice. The token's insert closes the history group, or one undo would take the typed text with it. Trap: a TipTap command that runs its own chain has its outer transaction dispatched after it, which puts the old selection back; the `…FromSelection` commands pass their own `chain`.
- **HTML pasted without a paragraph around it lost its links, marks and spaces.** `walkChildren` now collects the inline nodes and converts each run once, and descends into any element holding blocks. A link holding blocks links each block's text.
- **`$$ E $$` typed before existing text deleted that text.** TipTap matches only the text before the caret, so the rule now declines when text follows.
- **`/query` overwrote a block with text.** By the maintainer's decision the query goes into a new block below, and an empty block or a query is filled in place, in block mode, page mode (`writeBuiltQuery`) and *Edit as Markdown*'s toolbar (`insertQuery`), by one rule (`takesBuiltQuery`). Page mode reads the store again first: its saves do not write it. For a block with children the new block goes after them, where Enter's goes. The toolbar's *Insert query* left the block without saving what was typed in it, which the overwrite had hidden; it now saves first.

Mutation runs over the changed lines (temporary Stryker modules) found two gaps worth a fix: text typed right in front of a waiting `[[Name]]` made it lose its place, and nothing pinned page mode's read before the query is placed.

The picker unit tests asserted chain calls on a mock editor; they now read the document of a real one (`picker-editor.ts`).

The independent review's findings, all fixed here:

- Pasting a phrase copied from Google Docs, which wraps it in `<b style="font-weight:normal">`, came out bold now that the element itself is converted. A `<b>` or `<strong>` whose own style makes it plain is no mark.
- `/query` from a folded heading put the query in the section the fold hides. The heading now unfolds, by the callback Enter uses in block mode (`unfoldHeading`) and its twin in page mode; a folded block that is not a heading stays folded.
- `docs/UX.md` and `docs/UI-MAP.md` still taught the delete-then-insert picker.

Checked: vitest over what the branch affects, the picker, paste, math, toolbar and query specs on the mock, and the bridge specs that type a link, a tag or a query, page mode's included. Both e2e lanes are picked whole for this change, so CI runs the rest.

Reds, each with the code it covers put back to the old behaviour:

- `npx vitest run src/editor/__tests__/picker-pending-text.test.ts`: `` expected null to be 'see \[\[Name\]\]' ``
- `npx vitest run src/editor/__tests__/html-to-blocks.test.ts`: `text` for `[text](https://example.com)`, `line1line2`, `somelink`
- `npx vitest run src/editor/__tests__/math-input-rule.test.ts`: `expected '' to be '$$ E $$existing text'`
- `npx vitest run src/components/editor/__tests__/BlockTree.test.tsx -t "query builder"`: `my notes` replaced by the query; the page-mode table in `PageModeEditor.test.tsx` the same
- `npx vitest run src/components/pages/__tests__/PageSourceToolbar.test.tsx`: the query's line carries the block's id
- the same file, `-t "query it puts below"`, and `PageModeEditor.test.tsx -t "builder"`: the query stays hidden, `expected 3 to be +0`
- the same `html-to-blocks` file, Google Docs' wrapper: `expected [ '**plain**' ] to deeply equal [ 'plain' ]`
- the new tests in `html-paste-1439`, `page-link-create`, `query-blocks` and `toolbar-controls` on their lanes
