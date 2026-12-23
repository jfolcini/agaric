# Session 5148 — A link from the palette goes into a block that leaving rewrote

A review note from #7572, still true on `main`. `Ctrl+O`, then `[[`, puts a link into the block being edited. Opening the palette leaves that block, and where that changed its text (a `key:: value` line, a second paragraph) `Enter` opened the picked page instead.

**Decisions and traps**

- The caret is mapped through what changed, by ProseMirror's own `findDiffStart` and `findDiffEnd`. A caret in the part that went lands at the end of the block's text, in the first part of a block that split.
- Text of the same length and letters keeps every position: marks, a heading's `#` and a task paragraph's marker take none. That replaced the hand-written comparison of the two documents.
- A mark or a kind of block that changed before the caret counts as the start of what changed, once the text changed too, so such a caret goes to the end as well. A closer mapping was not worth its code.
- `Escape` in the palette reopens such a block too, with its caret; it stayed closed before.
- With the block gone, a toast says the link was not inserted and the page stays.
- `[[` with nothing being edited still opens the page, as before: there is no block to put a link in.
- The note's typed `[ ] ` was never affected: it becomes a checkbox at once, and the link goes in on `main` too.

**Edited assertions** in `held-caret`: a block whose text changed, or that became a heading, was left alone. It opens now, with the caret mapped.

**Red first:** with `main`'s `held-caret.ts` and `CommandPalette.tsx`, the three new cases of `palette-link-insert` (real commands) end on *Linked from the palette*, the picked page. `held-caret`'s *puts a selection…* cases get no editor, and *says a link was not inserted…* gets no toast.

**StrykerJS** on `held-caret.ts` and the changed lines of the palette leaves the null checks of the two diffs, which only the types need: both are null for equal documents alone, and those have returned by then.
