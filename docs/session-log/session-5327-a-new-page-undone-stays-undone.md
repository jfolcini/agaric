# Session 5327 — a new page undone stays undone

From the random everyday test before 1.1.0 (`claude/everyday-wider`), its steps that make a page or a tag and are then undone.

A new page is two ops, its create and its space, and Ctrl+Z after `[[New page]]`, a pasted link, a capture or a new tag takes back both, newest first. The undo of the space emptied the page's space, and the undo of the create then had no space to find the page's doc by: the rows said deleted, the doc said live. The next sync brought the page back, or left it on one device alone.

The undo of the first space now leaves it. Nothing in the app shows a page in no space, and the boot puts one that has none into the default space. A move to another space still goes back: its reverse is a `SetProperty`.

Test: `a_new_page_undone_with_its_space_stays_undone`, in `undo_keeps_moved_block_tests.rs`. Red without the change: "a pull leaves the page undone". `apply_reverse_routes_column_backed_keys_to_blocks_columns_604` pinned the emptied space and now expects it to stay.
