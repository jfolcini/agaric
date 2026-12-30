# Session 5535 — tagging, bars, menus and row heights, second half of #8054's first heading

Asked: the small and medium entries of #8054. This is the second half of "Pages, Tags", on top of #8119: E4-20, V1-25, V8-13, N6-14, N6-13 with the small part of V1-34, W6-19, S6-18, S1-18, V1-22, S1-17, V1-32.

## Decisions

- **One chooser of tags for the pages bar and the blocks bar**, `TagSearchList`, which already stood in the block's bar. With `canCreate` it offers *Create* under what it found. In the pages bar a tag is now put on the pages at once, where before it was picked and then confirmed.
- **Every bar ends in the same ✕**, *Clear selection*. V1-34's larger part, one row of icons on a phone, is a new layout and stays open.
- **The number beside Trash counts rows**, by the rule the Trash lists by: a page deleted with its blocks is one.
- **A folder's menu renames every page in it, or none.** When one new title is taken, the dialog says so and nothing changes. *Undo* takes all of them back. A folder of pages that belong to tags has no *Rename*: their names follow the tag.
- **The name stands on top of the phone's menu** only where the row is the page, tag or folder the menu is about.

## Left out

- **S5-09, fixed row heights in Pages.** Measured with 700 pages at a quarter of the speed: 67 ms a frame with measured rows and 67 ms without measuring. S5-01 had taken the cost out before, and a fixed height would cut rows at larger text sizes.
- **C3-18, a lighter frame on the chosen segment.** The frame is what tells the chosen segment apart at 3:1; a lighter one needs its own value in every look, for a slightly quieter head.

## Tests

- 21 unit tests fail with `main`'s sources, among them the conformance fixture for the Trash's number, whose expected value the backend wrote.
- The three new or changed browser tests (a tag made in both bars, a folder renamed and put back, the Trash's number for a block deleted with its child) passed 20 repeats each on the real commands with twice as many workers as cores. The first two fail on `main`'s build.
- Ran: 1,118 Rust tests around the Trash, the fixtures and the commands; the unit tests of the changed files; the pages, tags and trash specs on the mock and on the real commands.
