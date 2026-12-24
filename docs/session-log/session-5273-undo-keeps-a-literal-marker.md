# Session 5273 — undo keeps a marker held as text

#7846: in page mode, deleting a block that starts with a literal `[x]` and undoing it brought back a done task without the `[x]`.

- **Cause.** Page mode commits the markers of the blocks changed and left, against each block as it was before the change. A block an undo brings back had no "before", so it counted as newly typed and its text was committed. It did not matter whether the page had saved in between.
- **What was affected.** `[x] `, `[ ] `, `key:: value` and a literal `#name`, for one block or several, on a redo and second undo, and when only the marker had been deleted. A block cut and pasted elsewhere on the page went the same way. A `[#A]`, `[[page]]` or `((ref))` held as text and a real task's state came back right, and block mode and *Edit as Markdown* do not have the fault (tried on the mock).
- **Fix** (`PageModeEditor.tsx`). An undo no longer counts as typing, nor does a block page mode already knew coming back. A redo still does: it can put back a marker the user typed. A block deleted before its marker was committed stays on the list, so undoing the delete still makes the task.
- **Trade.** A marker typed and taken out again before the block was left stays text when a later undo brings it back; before, it became the task. The review found it: nothing tells it from a marker that was always text, and no text is lost.
- **Trap.** ProseMirror joins a delete to the typing next to it within 500 ms, so a test that types and deletes at machine speed needs `closeHistory` or one undo takes both back.

Red first: `npx vitest run src/editor/page-mode/__tests__/PageModeEditor.test.tsx -t 7846`. Each condition of the fix was broken in turn with `just falsify` and turned a test red; no mutation module covers `PageModeEditor.tsx`.
