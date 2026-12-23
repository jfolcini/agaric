# Session 4928 — pictures drawn once, whole words in tables, hanging lists, still text on focus

Four faults in how notes are drawn, each reproduced on `main` before its fix.

- **A pasted picture showed twice**, in the text and as the attached copy under it. `StaticBlockAttachments` now leaves out the images the block's text draws (`inlineImageIds`, read from the parsed text in block mode and from the document in page mode). Size, alignment and caption live on the attached copy only, so a block where one of them is set keeps the copy. The copy was also the one-click way to full screen, so the picture in the text has a button for it (`OpenImageButton`), and it no longer runs past the column.
- **Tables cut words in half**: `word-break: break-word` on the text box lets a column shrink to one letter. Tables break between words only. A query table's values break at the hyphen of a date and at `Due date`'s space too, so they are sized to their text up to 300 px, and the table scrolls in its own box.
- **Wrapped lines of a list item** started under the marker. The marker hangs in room the text box leaves (`--list-marker-width`, `--list-marker-gap`); in page mode it floats beside a text box of its own. The first line's text and the marker stay where they were.
- **Focus moved text**: highlight.js's stylesheet padded the static code block a second time, and `chip + chip` matches in the editor across bare text and misses touching chips, which ProseMirror puts its separator between.

Traps:

- The full-screen button takes the clicks of a picture smaller than itself: `inline-image-fold` and `linked-image-6342` went red on it. A container query on the picture's box hides it there.
- The viewer is the row's child in the React tree, so a click on its backdrop would start editing the block under it.
- A number from 10 on is wider than the marker's box. It sticks out before it: pushed into the text, it moved the first line only. The box undoes the inherited `word-break`, or `10.` breaks over two lines; `white-space` will not do, TipTap's stylesheet resets it on uneditable elements.
- TipTap's `EditorContent` drops the node views as it unmounts, so ProseMirror redraws an image as its `renderHTML`: leaving a block or page mode fetched a web image the external-image policy withholds. `renderHTML` is also what copy writes, so its `src` stays, and `loading="lazy"` stops the fetch: the redraw is never painted. Moving between blocks, leaving the page and leaving a canvas card fetched nothing before either; *Edit as Markdown* holds text, not images.

## Reds

Each spec was run on `main`'s `src/` and went red on its own assertion: `npx playwright test e2e/list-hang.spec.ts e2e/focus-moves-no-text.spec.ts e2e/pasted-image-once.spec.ts`, `… e2e/table-view-render.spec.ts -g "never narrower"`, and on the bridge `just e2e-bridge e2e/query-table-columns.spec.ts` (*query table cells hold their words whole*; the same spec was seen red on the mock). `inline-image-1434` and `attachment-paste-roundtrip` pinned the second picture, and now pin that there is none.

`npx playwright test e2e/external-image-policy.spec.ts -g "never requested"` listed the two leaks, *the block is left* and *page mode closes*, under both withholding policies.

Each CSS rule and class was then broken alone with `just falsify` and seen red. That found a `min-w-0` that did nothing, deleted, and `10.` broken over two lines, fixed. Three equivalent mutants in `page-tasks.ts` are in `mutation-accepted.tsv`.

## Review

An independent `review-branch` session reproduced every red and found no defect in the four fixes.

- Emptying a caption was refused by the backend (`set_property.value_text.empty`), so the copy the caption keeps could not be got rid of. Refused on `main` too. Fixed: an empty caption deletes the property; red on the bridge first, `just e2e-bridge e2e/inline-image-1434.spec.ts` (*emptying the caption stores none*).
- A picture that is a link has no full-screen button, and its copy is gone. Said in `docs/features/editor.md`; its press belongs to the link.
- A PDF written as `![x](attachment:id)` lost its chip while the text drew a broken image. Fixed: only images are left out.
