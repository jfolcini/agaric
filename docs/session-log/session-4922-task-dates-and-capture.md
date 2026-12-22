# Session 4922 — task dates, day counts, task rows and quick capture

Ten small defects from an audit of the task surfaces, checked in the code and shipped as one PR.

## What changed

- **Date editor**: `DateChipEditor` calls the text wrong only once it was edited, and `useDateInput` drops its preview when the text stops parsing, so Enter never applies an earlier date.
- **Row calendar**: `BlockListItem`'s calendar starts the week as the setting says and opens on the task's date. An undated task's row shows the button on hover and keyboard focus, in the Agenda too.
- **Taps**: a date chip's touch area starts at its own top edge (`touch-hit-below`).
- **Closed tasks**: `isClosedTaskState` keeps a finished or cancelled task's due date neutral, and the day counts leave such tasks out (Rust, mock, fixture).
- **Own-day drop**: a drag carries its day as a MIME type, the only thing `dragover` may read, and that day's zone ignores it.
- **Quick capture**: Escape, × and an outside click keep the text; a leading checkbox becomes the task state, block and state in one transaction.
- **Agenda filters**: kept in `localStorage` per space, beside grouping and sorting.

## What the brief had wrong

- Quick capture's text did not survive for a second reason: `App` unmounted the closed dialog. It now stays mounted once opened (`quickCaptureOpened`), still loaded on first use.
- A 36 px chip area still took taps on the next row's title. Chromium moves a tap to the best control its touch box covers, so the largest height that left both titles alone was measured with real touch events over the Agenda at 360 px: 32 px. The maintainer confirmed it on 2026-12-22, an exception to #7165 U5's 44 px.

## Traps

- `elementFromPoint` cannot show a stolen tap: it has no finger. The spec dispatches touch events through CDP.
- A reopened textarea holding text puts the caret before it; only the browser spec showed that.
- The old same-day drag spec dropped a task already due that day, so it could not tell a no-op from a write. It now drags an undated task with the mouse.
- `e2e/task-rows-chips.spec.ts` pinned the old 44 px area reaching over the next row, far from the spec that measures touch targets. A change to a hit area greps `expect44` and `hits44`.

## Reds and runs

- The new and changed unit tests on `main`'s code: 34 fail, each on its own assertion (`npx vitest run` over the changed `__tests__` files). The four browser tests for title taps, the own-day drag and the kept text fail there too.
- Day counts without the new SQL line: `count_agenda_batch_by_source_leaves_out_finished_and_cancelled_tasks` and the `query_keyed_counts` fixture fail.
- Quick capture without the checkbox split: `quick_capture_reads_a_leading_checkbox_as_the_task_state` fails, and so does the checkbox case of `capture-deep-link.spec.ts`.
- Mutants of the changed frontend lines, by an ad hoc Stryker run over those line ranges (only `page-tasks` and `task-states` are enrolled), before the review fixes: 208 of 212 caught. Left: the popover's close, which `agenda-filter-builder.spec.ts` checks; a layout class that only moved; a `?? ''` in the mock that no test reaches; and `DateChip`'s `date !== undefined`, equivalent and listed in `mutation-accepted.tsv`.
- Rust mutants of the two changed functions (`cargo mutants --in-diff`, whole bodies only): 11 caught, 1 does not build.
- `count_agenda_batch_by_source` at 100K blocks, `bench-slo` dispatched on the branch: passes its 40 ms budget.

## Review

An independent `review-branch` run reproduced the reds and found six things, all fixed:

- The merge of `main` did not build: #7578 had given `set_todo_state_in_tx` an argument, which is no textual conflict. A merge that touches Rust gets a `cargo check` before its push.
- An impossible date (`2026-02-30`) was offered and then refused in silence. The preview now parses it, as Enter does.
- Dating an undated task from the keyboard dropped the focus, because the button leaves with the missing date. The row takes it. The button also stays visible while its calendar is open.
- Two comments kept the 44 px, one said a tag filter holds ids, one said a later capture always starts empty.
- The equivalent mutant was not listed.
