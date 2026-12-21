# Session 4875 — kill page mode's accepted mutants: ids, save, gutter, collapse, rendered, properties, attachments, tags

Javier asked for no accepted survivors ("Kill them"). This session took group 4 of that sweep: the 74 lines `mutation-accepted.tsv` held for `page-block-ids.ts`, `page-save.ts`, `page-gutter.ts`, `page-collapse.ts`, `page-rendered.ts`, `page-properties.ts`, `page-attachments.ts` and `page-tags.ts`. 66 are gone; 8 stay.

Where the mutated code had no effect, it went:

- `PageAttachments` and `PageProperties` hold a block's empty list instead of filtering it out; the property and tag commits' edit callbacks return nothing (`commitInlineProperties` and `commitTypedTags` take `Promise<boolean | void>`, as `saved` already read anything but `false` as saved); a new block's properties are all its `key::` lines (`parseInlineProperties`) rather than a diff against `''`.
- `page-save.ts`: `desiredBlocks` keeps a parents stack seeded with the page; `longestIncreasing` maps instead of filling an array; `createSaveState` looks a null id up like any other; `detach` and `slotAfter` lost guards nothing reaches; an edit op carries its `base`; `runBatch` takes the write as a closure, so no `ops[0]?.kind`; the restore loop holds the op, not `?.id`; `reread` saves restored rows and unknown ancestors in one loop; the delete chunks loop on what is left, and `losesText` bounds on `was[start] !== undefined`.
- `page-block-ids.ts`: `changesBlocks` reads a node attribute's depth (`resolve(pos).depth === 0`, the top level is all blocks) and trusts `from`/`to` to come with a `slice`; `known` holds `null`; `restoredIds` drops `rule === null`; `handlePaste` passes "in a block's content" for `atStart`, as the rules put back the id of a block whose start stays first.
- `page-collapse.ts`: the expand meta rides `pageCollapseKey` (a string toggles, a list expands), so `EXPAND` and its own `reshaped` clause went; `headingLevelOf` uses `child(0)`.
- `page-gutter.ts`: listeners end through one `AbortController`; the frame id is `0` for none; `show` branches on the drawn element; the grip's initial `hidden` went (it is detached until placed).
- `page-rendered.ts`: the `{{` sniff is the first child's `textContent`; the arrow direction is `=== 1`.

New tests observe the rest: `changesBlocks` over each step kind; typing appends nothing even over a doc the rules would change; a peer's patch with an undo in one pass; the tree mirror after a create; a block with no id yet; a split's selection moved, or left, past what a collapsed block hides; the chevron not turned on a text change and drawn collapsed from the first; the grip with no block, its hidden click, its once-per-block measure and insert, and its `data-page-grip-on`; `renderedText` serialising only a `{{` block.

Kept, with reasons in the test headers or the file: the extension names and plugin keys of `pageBlockIds`, `pageCollapse` and `pageRenderedKeys` and the `GRIP_MENU` event name (nothing looks them up; any name is the same); `!holdsPageBlock` in `handlePaste` made false (ProseMirror's default paste writes the same transaction); the grip's `pointerleave` `signal` (a destroyed grip's leave hides what is hidden).

Ran: `node scripts/run-mutation.mjs` for all eight modules (survivors only the kept eight), `file-mutation-survivors.mjs --dry-run` (no new findings), vitest over `src/editor` and `src/stores`, typecheck, oxlint.
