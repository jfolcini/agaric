# Session 5313 — keys and jumps that lost to a late frame

The ten-pass end-to-end round before 1.1.0 found one more failure after 1,696 clean tests on the real commands: `embed-and-link-pickers.spec.ts`, a second Escape sent before the editor had its focus back. That is a race with the next animation frame, so the whole suite was run with every frame 80 ms late, and again with every backend answer up to 300 ms late, which turns such races into failures that repeat. Most were tests that act within a frame of what they wait for. These were the app:

**A search result opened in the wrong place.** On a page last left scrolled elsewhere, clicking a result showed the old place, not the block. Restoring the page's scroll position overwrote the jump. The restore now gives way when the view scrolls itself. This needed no delay: 4 of 4 runs fail on `main`.

The same happened when the block was the page's first: it was on screen already, so nothing scrolled and the old place came back. 3 of 5 runs fail on `main`, none of 20 after. A view opened on a block or a day now starts at the top.

**A day's reference count landed at the top of the day.** The jump to the references ran once, before the tasks above them were read, and what loaded later pushed them down. The jump now follows its target until the content is there or the user acts. With answers 200 ms late, 5 of 5 fail before and none after.

**The Agenda lost its place, and gave it to the day.** Both shared one scroll position. A day opened as far down as the Agenda had been (10 of 10 before, none after), and the Agenda at its top when the day had loaded first.

**Keys typed as a block or a canvas card opened were lost.** The editor had the focus a frame after it showed. It now takes it as it moves into the row. With frames held back until the keys are in, *Add block* loses them in 20 of 20 runs before and a card in 5 of 5; none after. This changes who has the focus first, so a new view leaves it with its own editor, or with a field opened over it, instead of taking it a frame later.

**Enter in a picker took a row of the previous query.** The old rows stay listed while the next ones load, so `[[Quick` and Enter linked *Getting Started*. Enter and Tab now wait for the results of what was typed, and go to the editor when there are none. With answers 300 ms late, 3 of 3 before and none after.

**Erased text came back.** A pause of 0.7 s sends the text. Taken back before the answer, it read as unchanged when the block was left, so nothing was sent, and the text on its way won. Leaving a block now compares with that text too. Merging the block, *Turn into* and leaving after a save that failed brought it back the same way. With the first save held or refused, all 11 ways lose the correction before and none of 55 runs after.

**A property being added vanished.** Rows are read again after each save, which dropped a row added meanwhile that had no value yet, in the page's Properties and the block's. Such rows now stay. The settings-to-page spec fails 2 of 7 runs with late answers before and none of 20 after.

**An emoji went nowhere.** *Insert emoji…* on a block not being edited opens the picker and the editor together; when the picker came first, the editor never had the focus that makes it the active one, and the pick was dropped with only a log line. The picker now writes to the editor it was opened for. The spec failed 15 of 25 runs on `main` at normal speed, 13 of them this way.

**What opened late took the focus from what the user had opened.** Today's editor took the New page window's keys, and an empty page's first block closed a menu opened meanwhile.

**An undo right after *Code block* lost the bullet,** as the language picker cleared it a second time, after the undo. **A property or template created while its list still loaded vanished from the list** until Settings or Templates was reopened; *Create* now waits for the list.

The Page actions menu also scrolled back to its top a frame after it opened, under a tap on a lower row.

Each has a test that was seen failing without its fix. The specs that raced now wait for the frame, the focus or the blocks they need: `openPage` waits until the page has read its blocks, `saveBlock` until the block has the focus. Left alone: tests on the mock that fail only with answers delayed, since the mock answers at once.
