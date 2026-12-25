# Session 5318 — a save says what it was made from

`edit_block` with no base text overwrites whatever the block holds. Several callers sent none for a text they had computed from the old one, so a write that landed in between (a sync, an agent, the block open elsewhere) was lost.

Six now send the text they started from: *Link it* on a mention, *Undo* in the notice after restoring a version, moving links to another PDF, *Replace* / *Replace all*, removing a broken link from its chip, and dropping a page on a block. The last three went through the page store's `edit`, whose base is optional, so a search for the command alone does not find them. The other write is kept unless both changed the same words, where the save wins as before. After an *Undo* the page shows what was stored, not what was sent.

Five keep overwriting, because the user gave the text whole: renaming a tag, a space, a saved view or a page, and restoring a version.

A direct caller of the command can no longer leave the choice out: `editBlock` in `src/lib/edit-block.ts` takes `{ base }` or `{ replaceAll: true }`, and a lint rule sends callers of the generated command there. The page store's `edit` still takes the base as an option, and none means overwrite: requiring it touches 192 calls in 33 test files, too much right before a release. Its callers were read one by one instead. The Rust command keeps its optional argument: the fixtures, the mock and the bridge specs all speak it.

Each of the six has a test where another write lands between the read and the save, seen red with the base dropped: in the component tests, and the first two and *Replace all* also in `command-keeps-peer-edit.spec.ts` on the real commands.

Left as they are: an agent's `update_block_content`, which has no way to name a base; and the notice's *Undo*, which takes no click while the history sheet is still open.

Ran: typecheck, lint, vitest over components, stores, lib and page mode, `command-keeps-peer-edit.spec.ts` and `pdf-annotation-1452.spec.ts` on the bridge.
