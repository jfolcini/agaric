# Session 5045 — the week in seven columns

PR 2 of #7591, after the list (session 5044).

## What changed

- In a pane of 1328 px or more, Week has seven day columns and, at their right, *Overdue* and *No date* to drag from. Below that it stays the list.
- A column has the first words of the day's notes and its open tasks. Its head opens the day; its "+" opens it with a new empty block.

## Decisions

- `JournalPage` picks the layout in React (`usePaneLayout`), since the list mounts a block tree a day and the columns none. Text being written is saved as the list goes, as on leaving the view.
- In the columns, *Overdue* and *No date* include tasks written in the week's own notes: the columns do not show those notes. The list leaves them out.
- A task from the day's own notes does not repeat the day as its page.
- In a week with nothing overdue or undated the side says "No tasks here." and stays, so the columns keep their width from week to week.
- The first words are out of the Tab order: the head above them opens the same day.
- On two lines a row's calendar button comes after the page's name. It is invisible until hovered, and before the name it left a gap of its own width. In a column it lies over the row's corner, since a line of its own was empty.

## Traps

- A `ScrollArea` cannot be sticky: Radix sets `position: relative` in its style. Its wrapper is.
- The disc of today is a fill, which forced colours drop. A transparent border is drawn there, so today's number has one, in Month too.

## Red first

- `npx playwright test e2e/journal-week-columns.spec.ts` on the list's branch: 8 failed, on the missing columns.
- `just e2e-bridge e2e/journal-week-tasks.spec.ts` there: its new case "in the columns" failed, on the missing *No date* list.
- `npx playwright test e2e/forced-colors.spec.ts --grep "mark today"`: red without the border in `WeekColumns`, and without it in `MonthlyDayCell`.
- `npx vitest run src/components/journal/__tests__/WeeklyView.test.tsx`: Stryker over `WeekColumns` killed 79, and left 5 and 2 not covered: class lists, a tooltip and fallbacks for types.
