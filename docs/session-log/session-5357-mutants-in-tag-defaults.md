# Session 5357 — The mutants in a tag's defaults and an undo right after `/code`

Tests only, after session 5354: the code #7900 and #7918 changed, and two moves of blocks between spaces.

- #7900: *Set on tagged blocks* could offer a key that holds pages or a list, a tag's own property could be read as its defaults, a bulk tag that changed nothing could offer Undo, and a tag could be given another tag's defaults, all with every test green. Each has an assertion now.
- #7900, by hand in its SQL: a tag, a trashed block and the `#[ULID]` of a trashed tag or of a page could get or give a default, and a default date could miss the agenda until the next rebuild.
- A change that names no block, a property definition's, could be taken for no change at all.
- #7918: the message when `/code` cannot take the list style off had no test. That the restore waits for the page's writes is held by its spec on the real backend, seen red without the wait.
- A move inside one doc while another block waits, and what the mover wrote under a dragged block, had no test.
- What stays is in the browser mock (which values a tag's default takes there), in log fields and in defaults no input can tell apart. None of these files is in the weekly mutation run, so none needs a line in `mutation-accepted.tsv`.
