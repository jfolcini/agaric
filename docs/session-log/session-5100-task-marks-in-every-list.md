# Session 5100 — A task's priority and dates in every list

#7603, its fourth part. A task had its date and priority in the Agenda and lost them in Search, in a query's list, on a board card, on a tag's page and in the references.

`TaskRowMarks` is the part after a row's text: priority, due, scheduled, each when it is set. It came out of `BlockListItem`, which now uses it like the others. Given the task, each mark changes it, with the toast and *Undo* of the first part; without one they are pictures.

**Decisions and traps**

- Pictures in Search and on a board card: a search result is an option of the search field and a card is one button, and neither may hold a button. A search result draws its checkbox as a picture for the same reason.
- `SearchResultBlockRow` compares its props by hand, so the four new fields are in that comparison.
- A query row and a board card are named by an `aria-label`, which replaces their contents, so `useTaskMarkNames` puts the marks' words into it.
- A tap that closes a date's sheet on a phone reaches the row through React's tree (session 5070). The query and reference rows now take only clicks inside them too.
- The date chip kept every key from the list. It keeps Enter and Space now, as the priority badge does, so the arrow keys go on from it.
- The references are drawn by the tag page's row, so they have the marks as well.
- Sonner gives the focus back only when its last toast has gone. A press of *Undo* followed by a click on a date closed that date's editor a second later. The toaster's wrapper (`ui/sonner.tsx`) lets a pressed button go of the focus, so it goes back at once. The new spec on the real backend found it: it failed 2 times in 40, and passed 120 of 120 after.
- On a narrow window the marks stand under the text and the row aligns to its first line, but only a row that has marks: a plain one moved off its chevron's middle, which the before and after pictures showed.
- A row took two lines by the window's width only, so with the side pane open on a small laptop a task with all three marks kept 42 px for its text. `two-line` also asks the width of the list now (`@container/task-list`, on the three lists).
- *Clear* removes the chip while its editor still fades out with the focus in it, so *is the editor open* is the wrong question; the chip asks whether the focus is in it, and gives it to the row.
- A focus handed back, by the date's editor or by sonner, comes from no element (`relatedTarget`), and opens no tooltip. That took the place of the flag the editor set.

**Edited assertions**

- `query-block-text`: two clicks on a row aim at its text. Its middle is a date now, which opens the date's editor.
- `font-size-scaling`: a search result's text is one level deeper.

**Red first:** `just falsify <file> <old> <new> -- <test>`, one break at a time.

| Broken | Red |
| --- | --- |
| `SearchResultBlockRow.tsx`: each of the four fields out of the comparison; the task given to the marks | draws a task's state, priority and dates as pictures, and redraws each one that changes |
| `QueryResultList.tsx`: no marks in the row's name; the marks in the Tab order of every row; a click from outside the row taken | shows a task's priority and dates, names its row with them… |
| `QueryBoard.tsx`: no marks in the card's name; the second line always there | shows a card's priority and dates on a second line… |
| `BacklinkGroupRenderer.tsx`: a click from outside the row taken | steps a task's priority and opens its date there, without opening the row |
| `BacklinkGroupRenderer.tsx`: every row aligned to its first line | in a narrow window only a tag row with a date takes two lines (e2e) |
| `TaskRowMarks.tsx`: the chip keeps every key from the row; or none; the badge's place in the Tab order | the case of each list; stays out of the Tab order… |
| `TaskRowMarks.tsx`: the focus of the chip, or of its editor, not given to the row; given whatever has it | a date taken away: … (three cases) |
| `TaskRowMarks.tsx`: a focus handed back opens the tooltip | a task changes its priority on its tag's page and its date in a query list… (e2e) |
| each of the three lists without `@container/task-list` | beside the side pane a task keeps its text… (e2e) |
| `ui/sonner.tsx`: the pressed button keeps the focus | gives the focus back when Undo is pressed… |

On the real backend: a priority changed on a tag's page and a date in a query list, each with *Undo* (`task-rows-undo.spec.ts`).

**StrykerJS** on the changed lines. What survives: class names, the display names, and the parts of the date chip that moved from `BlockListItem` as they were (its sheet's title, the focus its editor hands back, the clicks inside the editor). Saving in the editor is held by the specs on the real backend.

`import-export` *exported content matches the page blocks…* failed once in the related run, 2 against 0: it read the blocks before the page had drawn them. It waits for the first now. Red without the wait with `load_page_subtree` held for 2 s.
