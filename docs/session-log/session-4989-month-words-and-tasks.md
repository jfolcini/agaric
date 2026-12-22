# Session 4989 — a wide Month shows each day's first words and tasks

PR 2 of #7592. A month of notes and tasks showed marks and counts, so a day had to be opened to be read.

## What changed

- From 720 px of content, and not on a phone held either way, a day in Month shows the first words of its page and up to two open tasks due or scheduled that day, then "2 more"; the grid fills the window's height. Below that a cell is the phone's.
- `useOpenTasks` (the read the day's *Tasks* panel had), `useFirstBlocks`, `tasksByDay` and `isOverdue` (`task-buckets.ts`), and `firstLineText` (`src/lib/first-line-text.ts`, from `CardView.tsx`) are shared pieces for Week (#7591).

## Decisions

- Every week is as tall as the fullest one (104 px with words, two tasks and "2 more"), so none clips its days; the 96 px minimum of the issue holds for months with less.
- The due and scheduled counts stay in the accessible name, where the dots for them are gone.
- `journal-monthly.spec.ts` keeps its dot assertions in a 900 px window, where cells still have dots.
- `useOpenTasks` reports a failed read, so the day's panel still tells a failure from an empty day (#7590).
- A dated line that is no task keeps its dot, with its count: the issue drops the dots because the tasks are written out, and such a line is not. The count is the agenda's without the written tasks, so it needs #7633's counts, which leave out finished ones.
- `useOpenTasks` reads again on a saved text too, for a task renamed beside the open Month. The day's *Tasks* panel now follows a rename as well, for one read of the open tasks a save; it shows the last answer meanwhile.

## Traps

- `firstLineText` parses the whole block, not its first line: an equation's first line alone reads as the text `$$`.
- `a && useHook()` calls the hook conditionally; the pane hook answers false on the first render, so it crashed on the second.

## Checked

- Red first: `npx vitest run src/components/journal/__tests__/MonthlyDayCell.test.tsx`, 10 failed: no words, no tasks, dots still under the number.
- Falsified: every condition in `MonthlyDayCell`, `MonthlyView`, `useOpenTasks`, `useFirstBlocks`, `tasksByDay`, `isOverdue`, `firstLineText` (vitest); the height chain in `JournalPage`, `flex-1`, `auto-rows-fr`, `min-h-24`, `wrap-anywhere`, `truncate` (`e2e/journal-month-words.spec.ts`).
- Looked at: light, dark, German, a six-week month from Sunday, 1024 and 1440 px, 700 px high, a phone upright and on its side.
- The independent review found four things, all fixed: the dated line without a dot, a query or embed read as words, a renamed task left stale, and a name as long as the first line. Falsified again: `countsWithout`, `hasFindText`, the clamp, and every condition of the hook's `loading`.
