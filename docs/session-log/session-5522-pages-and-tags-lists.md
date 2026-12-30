# Session 5522 — the Pages and Tags lists, first half of #8054's first heading

Asked: the small and medium entries of #8054, one pull request per heading, the long headings in two. This is the first half of "Pages, Tags": V1-05, V1-06, V1-02, V1-36, V1-17, N7-16, V1-12, V1-15, C3-13, V1-16, V1-08, V1-26, V1-21, V1-09. Pull request #8119.

## Decisions

- **One range rule in every list.** Shift+click took a range in or out by the state of the row clicked, so a second one could not shrink the first. Pages, Trash and History now do what the block list does: the range from the row picked last to the one clicked, in place of what was selected. A range can no longer take rows out.
- **Space belongs to the page at the cursor.** On a folder's row, which cannot be selected, it still folds.
- **A press on a view another press just opened is dropped by its click count**, in `App`, for every view: the browser counts the second press of a double click as 2, also where it lands on something new. The row cannot do this, as it is gone by then.
- **The Created sort dates a page by its id**, which holds the time it was made; the list needs no new column.
- **With a mouse, chips and *Add filter* share a row in every filter bar**, not only in Pages, since all of them are one component. On touch they stay on two: a wrapped line needs room for the 44 px targets.
- **The Create row is under the results, in the list's own box** (`after` of `ViewListScrollArea`). Below the box it stood at the foot of the window, far from two results; the pictures showed it.
- **The rename dialog waits for the answer.** `onConfirm` may return a promise of why the name was refused. A failure that is not about the name still closes it and offers *Retry*. Until the answer comes the dialog cannot be closed or typed in.

## Tests

- Every new or changed unit test fails on `main`'s code (28 of 288), and so do the two browser tests for the press beside a control and the double click.
- `tag-name-whitespace` no longer makes the backend refuse a name with a space from the field: the field sends dashes. The backend's own refusal has its Rust test.
- "Create page stands right under what the search found" fails on `main`'s build. The three new browser tests and `tag-name-whitespace` passed 20 repeats each with more workers than cores.
- CI's first run failed `date-editor`'s "nothing moves while it is typed" every time: the Agenda's filter bar is a row shorter with a mouse, so the chip stood higher and its editor opened below it. The test needs it above, and now has a lower window.
- Its second run failed `focus-mode` on a tablet every time, and that was the app: the guard for the second press of a double click heard only presses inside the view, so a tap on a line right after one in the palette was dropped. It now hears the first press wherever it is.
- Ran: the unit tests of the Pages, Tags, Trash, History, filter and shared components and of the hooks (4,830), the pages, tags and filter-bar specs on the mock, and the 21 pages and tags specs on the real commands (188). The full suites are left to CI.

## Review

One independent review, no blocker.

- The rename dialog could be closed while the answer was on its way: the answer then closed the next rename, and a refusal had nowhere to stand. Fixed.
- A hold or a middle click inside a tag's ⋮ popover reached the row, which now has a menu and a new-tab click of its own. Fixed.
- A shift-click after *Select all* and an untick can take the unticked row back in. Kept: it is the block list's rule, the rows are highlighted, and *Delete forever* asks first.
- A quick second press on a page just opened does nothing. Kept, that is what V1-05 asked for.
