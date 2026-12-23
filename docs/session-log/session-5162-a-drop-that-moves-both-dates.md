# Session 5162 — the toast of a drop that moves both dates

#7616, on session 5079; the three notes of its PR on #7338. A drop that moves both of a task's dates said "is due" and named one. When the scheduled date was refused after the due date went in, it said the same, and only the log knew.

**Decisions and traps**

- With both moved, the toast names no date: "“Submit report” moved to Mon, Feb 1", as it already did for several tasks.
- With the second refused, it is a failure toast that names the scheduled date, and its *Undo* takes back the due date, as *Move to today* does. The due date is written first, so the one refused after it is always the scheduled one: one text, not two.
- A task dropped with others on the day it is on already is not counted: the toast and *Undo* are about the ones that moved (the review's finding).
- The date editor of #7603 can clear both dates of a row; that toast now says "has no date", not "has no due date".
- `useBlockReschedule.ts` held no hook: it is `task-dates.ts`. The row menu asks `movedFields` which date it moves, in place of `movedDates` with an empty date.
- main's run on 1f0a792a was red on `journal-day-dates.spec.ts` ("beside the notes … takes one line", off by 591): after the resize the list draws its rows anew, and a button measured as its row was taken out has its middle at 0. The test measures the row in one step now, and again while a part has no box.

**Red first:** the seven cases in `block-value-write.test.ts` that name the new texts, before the change. Then `just falsify <file> <old> <new> -- <command>`, one break at a time.

| Broken | Red |
| --- | --- |
| `block-value-write.ts`: the refusal is a plain toast | the five cases with the scheduled date refused |
| `block-value-write.ts`: a second date that moved is not looked at | by both dates … says it moved to; names no date when a task moved both and the other its due one |
| `block-value-write.ts`: a task that was there already is counted | leaves out one of several that was there already; writes and says nothing for a task that is there already |
| `block-value-write.ts`: every task counts as refused | names the one task of several whose scheduled date was refused |
| `task-dates.ts`: the refusal is not handed back | the cases with the scheduled date refused |
| `BlockListItem.tsx`: the menu always says *Due today* | says no due date where it moves the scheduled one |
