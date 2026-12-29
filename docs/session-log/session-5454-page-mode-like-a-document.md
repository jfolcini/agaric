# Session 5454 — page mode writes and selects like a document

Issue #8031 lists fifteen places where page mode did not behave as one document: keys that did nothing beside a divider or a table, a selection of several lines where only the last one was acted on, presses that put the caret somewhere else than under the pointer. All fifteen reproduced and all fifteen are fixed.

Decisions:

- After Ctrl+A the task, priority and duplicate keys do nothing, as the issue keeps them; `Ctrl+Enter` there used to put a hard break in place of the whole page.
- A drag of several blocks takes its depth from the root of the one pressed, as block mode projects from the active block.
- The task and priority actions leave out what a collapsed block hides (`shownOf`). `selectedBlockIds` keeps it, because a delete, a move and a copy take a folded section along.
- What a selection of several blocks is lives in one place, `selectedBlockIds` (`page-block-actions.ts`). The task, priority and duplicate keys, the block menu, the toolbar and the grip read it. `draggedRun` says what a drag carries, for the drop line and for the drop alike.
- The roots of a dragged or duplicated run all take one depth, the drop's or the last block's. Keeping their depths against each other could leave one deeper than its new parent allows.
- `endsClosed` (`page-keys.ts`) counts a code block as an end the caret cannot leave, with a table, a divider and an equation: `↓` in its last line went nowhere either.
- A letter on a selected equation still writes nothing, as #8021 decided; on a divider or an image it starts a line below.
- `PageGrip.pressBeside` runs its own drag. Its `mousedown` is prevented, so the browser extends no selection from it.
- The half line between paragraphs is one CSS rule for the editor and the resting text. At rest the renderer marks the space between two paragraphs (`.paragraph-break`), because it draws them without a `<p>`.

Traps:

- A block mode double click is handled in `markdown-reveal.ts`, so ProseMirror counts the third press as a first. The triple click is handled there too.
- Playwright on the mock skips a spec whose first line is `// @real-backend`, with "No tests found".
- Highlighted code is one text node per token, so a test cannot look for a phrase in it.
- `deleteSelection` over all of a quote's text deletes the quote as well; a test that needs an empty quote deletes the text's range.

Checks:

- Red before the fixes, on the mock: 22 of the 23 tests the spec then had, run as `npx playwright test e2e/zz-red.spec.ts` on a copy of it without its `// @real-backend` line. Green since on the real backend.
- Mutation testing of the changed lines: `node scripts/run-mutation.mjs page-keys page-gutter page-tasks page-lists markdown-reveal`; six survivors accepted as equivalent.
- The page-mode specs on the mock and on the real backend, and vitest over `src/editor` and `src/components/editor`.
