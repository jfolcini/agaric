# Session 5036 — the week's tasks under each day

PR 1 of #7591: Week as a list. The seven columns are PR 2.

## What changed

- Each day in Week lists, under its own notes, the open tasks from other pages that are due or scheduled that day. After the seven days come *Overdue* and *No date*, folded, with counts. All of them can be dragged to another day.
- The due and scheduled counts are gone from Week's day headers. Counts of other dates and *N refs* stay.
- A saved day in Week and Stream has one ⋮ with *Bookmark* and *Move to Trash*, in place of the bookmark and the bin.
- An empty day's "+" sits at the right edge, under the ⋮ of the other days.
- A long task no longer shortens the name of its page: "Meetings" read "Me…" next to a title of two lines.

## Decisions

- A drag carries the dates that put the row in its list, not the day it stood under. A plan for a day before the week whose task is due later stands under today, and *Overdue* has no day at all: the day alone could not say which date to move.
- A task written in one of the week's own notes is left out of *Overdue* and *No date*: it is on screen already.
- The issue says that Stream keeps its due and scheduled counts. It never had any: `StreamView` passes none to `DaySection`. So nothing drew that chip any more, and `DateChip` lost its count form.

## Traps

- `agenda_cache` keeps one row per block and day. A block with two dates on one day counts once, under one of them.
- happy-dom's axe hangs on an element id with a space in it.

## Red first

`just e2e-bridge e2e/journal-week-tasks.spec.ts e2e/week-tasks-after-write.spec.ts` on `main`: 4 failed, on the missing *No date* list and on `day-task` rows not found under their day. On the branch all pass.

Unit tests were shown red by breaking the code they cover, with Stryker over the changed lines of `WeeklyView`, `DayTaskList`, `DayMenu`, `RescheduleDropZone` and `task-buckets`; what is left alive is equivalent, a log label or a class list.

## The independent review

- A failed read emptied the week without a word. `useOpenTasks` now says so, for Week, Month and the day's *Tasks* panel. Red: `npx vitest run src/hooks/__tests__/useOpenTasks.test.ts`, no message.
- Arrow keys did nothing in the day's ⋮. Red: `npx vitest run src/components/journal/__tests__/DayMenu.test.tsx`, *Move to Trash* not focused.
- Two stale names, a duplicate log and a hand-edited line of `e2e/coverage-map.json` are gone.
