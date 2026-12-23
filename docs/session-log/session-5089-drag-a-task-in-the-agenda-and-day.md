# Session 5089 — a task dragged in the Agenda and in Day goes to another day

#7616, its second part, on what session 5079 built for Week. The provider moved up from `WeeklyView` to `JournalPage`, round every view. The Day arrows and the calendar are in the header, outside it: a day is found under the pointer, not through the provider.

**Decisions and traps**

- The Agenda's and Day's lists are virtual: no element is a whole day. `DropDayBoxes` draws one box per day behind the rows, from the virtualizer's measurements, and `dropDayAt` looks through a row to the box of the same list. A row of a list that is no day (*Overdue*, *This week*, *Later*, a page) has none, so nothing takes the task there.
- The calendar opens, and turns its month, for a task that stays on its button or an arrow (`useDropHold`). It closes on the same `pointerup` that drops; the drop reads its day first, because dnd-kit's listener was there first.
- The open calendar can hang over the notes. A pointer on it is off the notes, or a block let go there would be reordered under it.
- Day's notes are no target themselves, so their box says when a drag has left them: `data-day` is on the notes, not on the day's section, which holds *Tasks* too. A task let go on *Later* there reordered the notes.
- Which dates go is `placedInPanel` in `task-buckets.ts`. Today's page also lists a task whose planned day has passed, so a task due today and planned for a day gone by moves both.
- Day's tabs scroll sideways where they do not fit. `scrollAreaUnder` scrolls an area sideways only when it has a scrollbar for it: every other `ScrollArea` hides that overflow.
- *No date* on the tabs, its group under *All* and its list are three targets for one thing, all from `tabDay`.

**Red first:** `just falsify <file> <old> <new> -- <command>`, one break at a time; the spec is `e2e/drag-task-dates.spec.ts` on the real commands.

| Broken | Red |
| --- | --- |
| `AgendaResults.tsx`: a dated group is no day | an overdue task goes to *Tomorrow* (spec) |
| `DuePanel.tsx`: a tab is no day | a day's task goes to *No date* (spec) |
| `JournalCalendarDropdown.tsx`: a calendar day is no day | both specs that go through the calendar |
| `task-buckets.ts`: today's page ignores a plan gone by | `placedInPanel` for today, by a plan gone by |
| `use-block-dnd.ts`: the calendar over the notes counts as the notes | lands among the notes only on their own day |
| `use-block-dnd.ts`, one at a time: Day's own tab takes the task planned for it; its tabs do not scroll for a note; the whole section counts as the notes | in Day a task in the notes goes to the tabs that are a day, and to no other place (spec) |
| `useAutoScrollOnDrag.ts`: no sideways scroll | scrolls sideways only an area with a scrollbar for it |
| `DropDayBoxes.tsx`: a group that is no day gets a box | draws one box a day |
| `DuePanel.tsx`: a tab's own list is no day | takes a dragged task on Today and No date |
| `JournalControls.tsx`: the calendar opened for a drop closes at every later release | opens the calendar when held on its button |
| `useDropDay.ts`: a held arrow keeps its first month | does what it was last drawn with |

Stryker over the changed lines of the files above, by a temporary module entry. What survives: class names, the text of a private event, listener phases and cleanups the test DOM does not tell apart, and checks that only save work.
