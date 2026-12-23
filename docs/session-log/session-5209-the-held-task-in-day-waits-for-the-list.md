# Session 5209 — the held task in Day waits for the whole list

`main` went red once on `e2e/drag-task-dates.spec.ts`, "in the Agenda and in Day a held task goes where a mouse takes it": no drag card at the first hold in Day. The run after it was green.

## The cause

Day's task panel shows the day's own tasks first (`list_blocks` for the date) and the rest once the open tasks are read (`useOpenTasks`). Since #7786 that read asks for the template pages too, one request more, so the first state lasts longer. The test scrolled the panel up and measured the task in it. With the short list the page cannot scroll the panel to the top, and the overdue tasks that arrive next push the task down, under the toast of the undo before. The hold lands on the toast or on another row.

The failed run's screenshot shows exactly that: the panel stopped short of the top and "Paint the door" under the toast.

## Shown

Load did not reproduce it: the test passed 52 times of 52, 40 of them with 10 workers on 4 cores. Stretching the gap did: with the template-pages request alone delayed by 600 ms the test fails at `expect(card(page)).toBeVisible()`, the assertion of the red run, at the first hold in Day in one run and at a later one in another. With the wait added it passes under the same delay.

## The fix

The test waits for the tab that only the late read fills (`No date 1`, the count it asserts again after its undo) before it scrolls and measures. Nothing in the app changes: a user does not hold a task within a request's time of opening Day.

## Suites run

The spec's touch tests on the real backend, three times each. No Rust or app code changed.
