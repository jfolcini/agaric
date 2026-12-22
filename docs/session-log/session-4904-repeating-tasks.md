# Session 4904 — Repeating tasks: cancelling, duplicates and what an occurrence carries

Six defects in repeating tasks, found by reading the code. No issue; the evidence is in the PR body.

## What changed

- Cancelling a repeating task from one task's own control asks: end the series, or skip this occurrence. `setTodoState` (`src/lib/repeat-utils.ts`) asks, so every single-task path does. Dismissing the question throws `TaskStateKept` and the caller takes back what it showed.
- Cancelling ends the series on every path, asked or not. The open occurrence made from the task goes to the Trash in the same transaction (`end_series_in_tx`), so one undo restores it and one redo removes it again. `skip_occurrence` on `set_todo_state` makes the next occurrence instead.
- Projections, the reconciliation oracle and the second page of the projected agenda treat CANCELLED and a stale cache as they should.
- An occurrence carries tags, priority and properties, and a second DONE makes no second one.
- A batch says how many repeating tasks it completed without a next occurrence.

## Decisions and traps

- Nothing points from a task to the occurrence made from it: `repeat-origin` names the first task of the chain and `repeat-seq` exists only beside `repeat-count`. The date is no key either, because the user may move it and `.+` counts from the day of completion. `next_occurrences` takes the one that follows the task in the series, in id order. One trashed after it was closed still ends the search; one purged does not, so cancelling a task whose successor was purged reaches the one after it. The Trash and one undo bound that.
- Skipping a task that was DONE makes an occurrence only when it has none, which is the case after a batch. The date check alone let a moved one, or one already completed, be made twice. A reopened task goes by the date, as DONE does.
- `repeats_skipped` counts every repeating task a batch completed, the last of a series among them, so the toast says when an occurrence is made and does not promise one.
- A page source save ends the series after its other writes: the buffer may still edit the occurrence that goes.
- No derivation version was bumped. `Derivation::Agenda` versions `agenda_cache`; `projected_agenda_cache` is rebuilt at every boot (`src-tauri/src/lib.rs`), so an old cache does not outlive the update.
- Of the two places in `commands/agenda.rs`, the second is the dated half of the MCP `get_agenda`, not a projection. It hides CANCELLED too.
- The MCP `set_property` got no argument for skipping: `todo_state` shares its schema with every other key.
- `src/lib/agenda-filters.ts` still counts a cancelled task as Overdue in its own predicate; not part of this item.

## Reds

Each fails when the named line is put back; `just falsify <file> <old> <new> -- <command>` does it.

- Item 1: `e2e/task-repeat-cancel.spec.ts` on the bridge with `{ ask = false }` as `setTodoState`'s default: all three tests wait for a dialog that never opens. On the backend, `end_series_in_tx` returning `Ok(vec![])` fails `repeat_cancel_tests`.
- Item 2: `projected_agenda_cache_excludes_cancelled_blocks` (`left: 91, right: 0`), `agenda_range_returns_dated_and_projected_rows_once_5393` and `projected_agenda_reconciles_and_reports_a_dropped_occurrence_3345` (each lists the cancelled block).
- Item 3: `a_task_done_again_keeps_its_open_next_occurrence` and two siblings (`recurrence/compute.rs`) without the check (`left: Created, right: Skipped`).
- Item 4: `the_next_occurrence_keeps_priority_tags_and_properties` without `copy_tags` or `copy_properties`.
- Item 5: `projected_agenda_second_page_over_a_stale_cache_is_expanded_too` with `after.is_none()` back in the fallback.
- Item 6: `PageBrowserBatchToolbar.test.tsx` (no toast) and, on the backend, `warn_if_batch_skips_recurrence` returning `Ok(vec![])`.
- Skipping from DONE: `skipping_a_completed_task_makes_no_second_occurrence` without the `next_occurrences` check. In the mock, the `recurrence_cancel_edges` fixture without `fromState !== 'DONE'`.
- The same test's completed half, ignoring a completed next occurrence (`iter().any(|n| n.open)`): a second TODO on the DONE one's date. Its first version could not fail, because the moved case before it left an open task on that date; it needs its own vault.
- `batch_tag_ops_answer_the_block_and_the_tag` with `tag_result` returning `Ok(Value::default())`, the one app mutant that survived.
- `asks nothing for a task already cancelled` (`repeat-utils.test.ts`) without the `get_block` read.
- `takes no answer from the keys of someone still typing` (`RepeatCancelDialog.test.tsx`) without `focusContent` (#7580): the space presses *Skip this occurrence*, on desktop and phone.

## Suites

- The pre-push verify over the branch: vitest and nextest `--workspace`, both whole and green; the sqlx check; the MCP smoke.
- `e2e/task-repeat-cancel.spec.ts` on the bridge. The whole Playwright, bridge and WebdriverIO lanes are CI's.
- One vitest failure on a loaded machine, in a canvas double-tap test this diff does not touch: it taps twice on the real clock against a 300 ms window. #7566 fixed it on `main`.
