# Session 5471 — writing starts where you click, and a capture reads like a paste

Issue #8037: faults of the journal, Quick capture and templates, and the dots of the date picker.

- **Quick capture:** `quick_capture_block_inner` hands its text to `append_markdown_inner`, the paste's own reader, so a list is a block for each item and `#tag` and `[[page]]` are the tag and the page. The capture's own reading of one checkbox is gone. Checkboxes that open the text get their `- ` first: nobody types it on a phone.
- **A click below the notes:** the links under a day were stretched to the height of the tasks beside it, and took the click. An empty day's room is a `WriteBelow` too; its message lets the click through, its buttons do not.
- **Week:** the list opens on today through `openMode`, which the tabs, the menu, the palette and the picker's week numbers call; Back and *Journal* do not. The columns keep their day heads, for which their frame clips instead of hiding its overflow: `hidden` would have been the scroller they stick to.
- **Month and the date picker:** days of the months beside are at 80 % and 70 %, and in Month a press opens them. The picker's dots come from `countsOf`, which Month uses, so a task has its dot under one day.
- **Templates:** the view lists a page with either flag, and *Stop using* deletes those it has.
- **Query blocks:** `{{query tag:x}}` names a tag, which made the block one of its tagged blocks. The defaults, the offers and *Set on tagged blocks* leave it out where they leave saved views out.
- **Ctrl+N on an empty day** was fixed by #8073 already, with its test.

Traps:

- A click on an empty day saves it, so a stray one leaves an empty day. That is J2-24, planned for later.
- In columns the request to scroll to today is answered with the top. Scrolling to the day's column would cut the title.
- On Monday (or the first day of the week) Week opens at its top: a scroll to that day only hides the title.
- Two Vite builds in one checkout refuse each other, so a bridge run and a mock run cannot start together.

Suites: whole Vitest, the mock and bridge specs of the changed areas.

Reds, on `main`'s code in a worktree with the new specs: the click below the notes at 1440 px, on an empty day and on its message; the day heads; a press on a neighbour day; the picker's two-date task; the captured list and names; the journal-only template. `just falsify`: `weekOpensOn` turned round, `useJournalScrollTargets(false)`, `openMode` without its `mode` check, `NOT GLOB` in `tag_defaults.rs` (a query for the tag got `draft`), and the rows' `scroll-mt`. Mutation of `task-buckets` and `template-utils` leaves no survivor that is not in `mutation-accepted.tsv`.

Review:

- The day heads that stay covered the row the arrow keys go up to. The rows have a scroll margin of the head's height. Fixed, with a red test.
- The week number of the date picker opened this week at its Monday. It goes through `openMode` now. Fixed, with a red test.
- A space whose journal was left in Week opens at its top when you switch to it. Left: a switch keeps no place of either space, and the tab or Today is one press away.
- The bot: a list item among the bare checkboxes a capture opens with ended the run, so the bare one after it was text. Fixed, red in Rust and in the mock.
