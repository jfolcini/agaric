# Session 5484 — The frontend mutants that survived two days of merges

The complete run 52663272245 (`mutants-frontend`, `main` at 493f36b7) found 8 survivors in 5
modules. Three more were hidden in it: a mutant whose tests time out counts as caught, and on the
slow runner three of `page-tasks` that no test catches had timed out. One more came from the review
of #8091, in a file that is not enrolled, and one from #8082, which merged after that run. None of
the 13 showed a fault of the app.

Seven are caught by a test now, each seen red with its mutant:

- `block-value-write`: a task's row may be behind the task. A state picked there is written also
  when the block cannot be read first and the row shows that state already.
- `meeting-dialog` (two): a meeting whose link cannot be read is no page's undo step, and its
  message still takes it back.
- `page-keys`: with a picker open the indent key is the picker's. The test pressed the default key,
  which #8083 took away, so it had stopped testing anything; it sets one now.
- `page-tasks`: an attached picture put in the text goes from the list under it.
- `use-block-zoom-empty-seed` (#8091): the caret goes to the new line after the last line is deleted
  from its menu.
- `markdown-reveal` (#8082): a double click in the space above a line's letters is the editor's, or
  the browser would select a word of its own.

Two were code that changed nothing, and it is gone: `knownSpelling`'s early return for an exact
spelling, and the branch in `setRowTaskState` that left a null value out.

Four are in `mutation-accepted.tsv`: a fallback for the title of a new meeting's page, which always
has one, and the three hidden ones of `page-tasks`. Those had been accepted before; a later change
rewrote their line, so the old entries matched nothing.

For the next one: read the timeouts of a run too. Each of this run's was run again here, and those
that timed out again one at a time outside Stryker. The others are
caught, but for one of `page-tasks` that was accepted already.

The pull request's own CI run then failed on something else: `paste-lands.spec.ts` read "Brea" on
the real backend. It was the app's fault. After a paste the editor stays on the block pasted into
until the tree has reloaded and then opens on the last pasted block, and a letter typed in between
was lost. `pasteIntoBlock` now keeps it with `startTypeAhead` and types it where the caret goes. A
spec that holds the reload shows it red without the fix, and red again when the block is focused
without `flushSync`, as the letter was then shown but not saved.

The reds: `just falsify <file> <old> <new> -- npx vitest run <its test file>`, with

- `block-value-write.ts`: `now.status === 'ok' && current === state` → `current === state`
- `MeetingDialog.tsx`: `linkPage === null ? [] : [linkPage]` → `[linkPage]`, and → `['x']` for none
- `page-keys.ts`: `if (pickerOpen(view.state)) return false` in `handleKeyDown` → never
- `page-tasks.ts`: `a.inlineImages.join() === b.inlineImages.join()` → `true`
- `use-block-zoom-empty-seed.ts`: `|| zoomRootHasChildren` removed
- `markdown-reveal.ts`: `pressedLine(view, event) !== event.clientY` → `false`

Ran: Stryker over the five modules whole, and over the lines that changed in the other
enrolled ones from 8eec9b46f7 to 47916136; the changed test files; `npm run typecheck`; lint.
