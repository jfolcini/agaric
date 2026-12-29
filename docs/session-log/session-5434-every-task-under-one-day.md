# Session 5434 — Every open task, under one day

Issue #8024. The Agenda left out overdue tasks once more than 200 were open, and it, the day's *Tasks*, Week and Month each had their own idea of the day a task is on. The maintainer decided two rules in it (29 December 2026): an open task without a date counts, in every list, for the day whose page it is on, from today on; and in the Agenda a task planned for one day and due on another is under the first of the two from today on. The brief for this work has Week, Month, the counts and a drag follow that second rule too, which the issue does not say.

## Fix

- **One rule.** `taskOnDay` (`task-buckets.ts`) gives a task its one day, and the dates a drag from there moves. The Agenda's groups and order, the day's *Tasks*, Week, Month, their counts and every drag ask it. Nothing is written: a task of a day's page still has no date.
- **All of them.** A list of open tasks is read to its end before it is grouped. One with finished tasks, or with no *State* filter, keeps its pages, *Load more* and the notice: those can be thousands.
- **The row.** `Ctrl+Enter` and `Ctrl+L` step the row's task as in the text, and both list hooks leave `Enter` with a modifier alone. A link in the text opens as in a page, through `openLinkTarget`, split out of the page's own hook. A date the heading says is left out of the row, a long address wraps, and a blank line is not listed.
- **The rest.** The Agenda turns with the day; a *Completed* date turns an untouched *State* filter to DONE; the list starts at the filter bar's edge.

## Traps

- **"First of its dates" is not the whole rule.** A task due last week and planned for tomorrow is late, not tomorrow's; one planned for last week and due next week is today's, or it would be under a day gone by without being late.
- **A drag takes the passed dates too.** Moving only the date the task stands by leaves it late, so it would not leave Overdue.
- **Month counts in SQL, by date kind.** A cell's count has each open task taken out by the dates it has and put back on its one day; dated lines that are no task stay. That needs the open tasks at every width, not only where a cell has room for words.
- **Titles before rows.** An undated task's day comes from its page's title, so the Agenda waits for the titles of its first rows; drawn before them, those tasks jump from *No date*.
- The mock hands out the row object it goes on writing to, so a test of a stale row needs a copy. Its `set_todo_state` writes no completion date, which the backend does.

## Tests

`e2e/agenda-every-task.spec.ts`, on the real backend too, has each fault of the issue; run on `main`'s code its tests fail but for the one at 1280 px, whose address had hyphens to break at; without them the address is red at all three widths when the row stops wrapping it. The rule itself is in `task-buckets.test.ts`. Conditions outside the mutation run's modules were each reverted with `just falsify`; four turned no test red and got one.

Specs that pinned the old rules changed with them: the seed's *Ship v2.0 release* and *Design new dashboard* are planned before they are due, so they moved up a group, and a row under *Today* or *Tomorrow* no longer says that date.

## Review

An independent review ran the reds and the gates again and had four points. The long address of the new spec had hyphens, so its half of the test could not fail: fixed. Three comments still said "dated that day": fixed. `Ctrl+Enter` on a row that is no task made it one, a page in a reference section among them: the row needs a state now, with a test. And with one day per task the due day no longer shows a task that is planned earlier, in Week, Month and that day's page, which `main` did and the issue does not mention: kept, as the brief asks for one rule in all of them, and said in the PR.

The reviewer bot approved with three notes. The rows *Load more* adds now wait for their titles as the first ones do, and an undated task's dot in Month is no longer the colour of a scheduled date. The third is the due day again: a decision for the maintainer, asked before the merge.
