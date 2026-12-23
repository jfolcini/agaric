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
- In a column a row's calendar button lies over the row's corner, since a line of its own was empty. A title with nothing under it leaves room for the button.
- The columns leave out the list's two counts in a day's head, entries by another date property and *N refs*: the issue gives the head the weekday and the number only.

## Traps

- A `ScrollArea` cannot be sticky: Radix sets `position: relative` in its style. Its wrapper is.
- The disc of today is a fill, which forced colours drop. A transparent border is drawn there, so today's number has one, in Month too.

## Red first

- `npx playwright test e2e/journal-week-columns.spec.ts` on the list's branch: 8 failed, on the missing columns.
- `just e2e-bridge e2e/journal-week-tasks.spec.ts` there: its new case "in the columns" failed, on the missing *No date* list.
- `npx playwright test e2e/forced-colors.spec.ts --grep "mark today"`: red without the border in `WeekColumns`, and without it in `MonthlyDayCell`.
- `npx vitest run src/components/journal/__tests__/WeeklyView.test.tsx`: Stryker over `WeekColumns` killed 79, and left 5 and 2 not covered: class lists, a tooltip and fallbacks for types.
- `e2e/journal-day-beside.spec.ts` "end at one edge": red by 28 px while the calendar button came after the page's name on every two-line row.
- `e2e/journal-week-columns.spec.ts` "is kept when": red without the leave's save in `BlockTree`. "beside the title": red without the title's room.

## Review and pictures

- An independent review found nothing that blocks. Fixed: the calendar button over a title's end, a crossing test that folded the sidebar and so saved by losing the focus, a comment, a test's title.
- `just ui-review` against the list's branch: 23 of 469 shots changed. 21 showed the shifted page names in Day, now fixed; two were timing.
- Left as the issue has it: the day heads scroll away with a long week, and "+" is at the foot of the tallest day.
