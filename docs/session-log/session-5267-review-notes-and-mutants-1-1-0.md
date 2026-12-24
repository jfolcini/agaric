# Session 5267 — the last review notes and the mutants before 1.1.0

The eight notes of 24 December on #7338, and what the frontend mutation lane still listed.

- **A refused tag removal moved the cursor later.** Pressing × on a block's tag marked the chip as removed at once. When the write was refused the chip stayed, still marked, so closing the page with the focus on that × put the block cursor on a block of the closed page. `onRemove` of `FilterPill` may now resolve to `false`, which takes the mark back; `untagBlock` answers whether it wrote. Red first: `npx vitest run src/components/editor/__tests__/BlockTagChip.test.tsx`, "leaves the cursor alone when the page closes after a refused removal", expected `0000000000000000000B10CK01` to be null. The chips of the page header can be refused too, but where their focus goes on a closing page has no effect outside it.
- **`is_write_tool` matches names** instead of building every description. A write tool missing from the match would let an agent change a space it may only read, so `is_write_tool_knows_each_write_tool_and_no_read_tool` compares it with the tool list; it is red with `TOOL_MOVE_PAGE_TO_SPACE` left out.
- **One note was wrong.** The `?? undefined` in `paste-into-block.ts` and `QueryResult.tsx` turns a real `null` (`getMarkdown()`, a block's `content`) into what `edit` takes; without it the typecheck fails. Both stay.
- **The accepted entry of #7844's note is at column 59**, not 58: an entry at the wrong column matches nothing and says nothing. Check a new one against the lane's own `mutation.json`.
