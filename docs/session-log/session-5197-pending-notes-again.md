# Session 5197 — the pending review notes, again

A second sweep of #7338: the notes the first one left because an open PR was changing their files, and the newer ones.

- **An arrow key on a control of a task row** (#7728, #7738). The maintainer decided: from the date, the checkbox and the reschedule button alike it goes to the next or previous row and scrolls to it. It moved only the list's cursor, unseen, and on the reschedule button did nothing. It also counted from the cursor, which a click elsewhere leaves behind, so it now goes on from the row whose control has the focus. The Agenda, the day's panels, a week's days and a tag's pages share the row, and so the keys; a repeating task's coming rows have them too.
- **Enter twice in a page-mode task** (#7408). The state of the task Enter makes is written only once its block is saved; a second Enter before that took the block for a plain one and made another.
- Smaller: the boot error's advice (#7731), the ratchet's trigger in `test-related-ts.sh` (#7745), a doc comment (#7766).

Not taken, each tried or traced:

- `with_pages_staying` as a plain `extend` (#7718): five tests of `deferred_keep_tests` go red, as a page the rescue makes is also one that stays.
- `mark_unseen_additions` as an `UPDATE` (#7742): it needs a cached query as well, and marks nothing for a block that has no row yet.
- `copy(text)` in `AboutHeader.tsx` (#7731): the parameter is what makes the version a string there.
- `answer_if_not_found` only for a peer with a channel (#7756): a new method and a test, to save a sleeping task.
- `PageListens` cleared when a page load starts (#7767): the app would end ten seconds sooner behind a window already hidden, and the mock runtime loads no page to test it with.
