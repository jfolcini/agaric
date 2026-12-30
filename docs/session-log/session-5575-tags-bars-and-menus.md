# Session 5575 — tagging, bars, menus and row heights, second half of #8054's first heading

Asked: the small and medium entries of #8054. This is the second half of "Pages, Tags", on top of #8119: E4-20, V1-25, V8-13, N6-14, N6-13 with the small part of V1-34, W6-19, S6-18, S1-18, V1-22, S1-17, V1-32.

## Decisions

- **One chooser of tags for the pages bar and the blocks bar**, `TagSearchList`, which already stood in the block's bar. With `canCreate` it offers *Create* under what it found. In the pages bar a tag is now put on the pages at once, where before it was picked and then confirmed.
- **Every bar ends in the same ✕**, *Clear selection*. V1-34's larger part, one row of icons on a phone, is a new layout and stays open.
- **The number beside Trash counts rows**, by the rule the Trash lists by: a page deleted with its blocks is one.
- **A folder's menu renames every page in it, or none.** When one new title is taken, the dialog says so and nothing changes. *Undo* takes all of them back. A folder of pages that belong to tags has no *Rename*: their names follow the tag.
- **The name on top of a phone's menu (S1-18) is #8131's**, which built the same thing for every row at the same time. A folder's menu takes it over.

## Left out

- **S5-09, fixed row heights in Pages.** Measured with 700 pages at a quarter of the speed: 67 ms a frame with measured rows and 67 ms without measuring. S5-01 had taken the cost out before, and a fixed height would cut rows at larger text sizes.
- **C3-18, a lighter frame on the chosen segment.** The frame is what tells the chosen segment apart at 3:1; a lighter one needs its own value in every look, for a slightly quieter head.

## Tests

- 20 unit tests fail with the sources of the branch below this one (#8119), among them the conformance fixture for the Trash's number, whose expected value the backend wrote.
- The three new or changed browser tests (a tag made in both bars, a folder renamed and put back, the Trash's number for a block deleted with its child) passed 20 repeats each on the real commands with twice as many workers as cores. The first two fail on `main`'s build.
- Ran: 1,118 Rust tests around the Trash, the fixtures and the commands; the unit tests of the changed files; the pages, tags and trash specs on the mock and on the real commands.

## Review

One reviewer read the whole branch and ran it on the real commands. All its findings are fixed:

- Renaming a folder left out a page with the folder's own title that stands under Bookmarks. It is renamed with the others, also when the new name is that of a page inside.
- *Undo* of a folder's rename kept the new titles in tabs and recents after a newer change to one of the pages. Every page is told now, not only the first.
- After tagging pages the keyboard focus was lost with the bar. It goes to the list.
- A folder whose pages had gone meanwhile offered a *Try again* that could not work.
- A `#` typed before the name of a tag was offered as part of it. It is left out, as in Tags.
- Two notes for translators named buttons that are gone, and this log named the wrong base for its count of failing tests.

## *Save changes to …* for a saved view in Pages

Asked: a saved view of the Pages list can be updated the way one of Advanced Query can since #8027's work: the same words, in the same place, at once and with an Undo. An addition to #8054.

### Decisions

- **The save itself is one hook for both lists** (`useUpdateSavedView`), and the menu row was already in the shared dropdown. Only which view the list comes from had to be added.
- **The view last opened or saved is remembered per space on this device**, beside the chips and in the same store, as the chips it belongs to outlive a restart too. *Clear all* forgets it: a list with no filters comes from no view.
- **A folder opened from a page's path comes from no view**, so its chips cannot go into one.
- **Not offered while the list is empty**, where *Save current view…* is not either.

### Tests

- The browser test "a saved view restores its sort and filter chips, takes changes, …" fails without the change and passed 20 repeats with twice as many workers as cores, on the real commands.
- Ran: the unit tests of the changed files.

### Review

- A view saved from inside a folder was taken for the source of the space's own list, so *Save changes to …* could overwrite the folder's view with that list's filters. Fixed, with a test.
- Nothing held that the view is remembered over a restart. A test does now.
- Not changed: a view with a deleted tag opens without that tag's chip and so counts as changed at once. Saving that asks for a press and has an Undo.

## Review of the four parts together

- The slash commands that start an undo step of their own started one per line when run on several. No command that page mode runs on several lines does so today (*Turn into* and the callouts), so nobody met it; they share one step now, held by a unit test.
- An undo that joined two lines put the caret after a link the second one starts with. It stands before it.
- A closed row of several edits in History no longer shows the changes of its newest edit, and an open one stays open when *Load more* brings older edits.
- Trash showed "0 items found" above the full list while the first search was under way.
- After an undo of replaced text the caret stood inside the word that came back where both texts end alike ("one" for "three"). It stands after the word, and in an empty line above joined ones it stays there.
- A revert within five minutes of the edits it took back joined their row in History, and reverting that row changed nothing. Reverts are rows of their own (`HistoryEntry.is_undo`).
- The *Retry* of a folder's rename said nothing when the new name had been taken since.
- In History, rows that *Load more* adds to an open group are counted, and a group stays open when a revert splits it.
- Not changed: the bound of 100 on the walk to a found line's deleted row, which every walk over `blocks` has.
