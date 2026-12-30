# Session 5473 — mock browser specs a to l that failed by chance

The maintainer asked for every unreliable browser test to be fixed. This share is the mock lane's specs whose names begin with a to l. A test that failed was a fault of the app until shown otherwise.

How they were found: the whole share three times with the processor busy (2658 of 2658 passed), then once with every backend answer up to 300 ms late (`E2E_LATE_ANSWERS=300`) and once with every frame 80 ms late (`E2E_LATE_FRAMES=80`), then a reading of each spec for fixed waits, and once on each of four other days (31 January, 1 March and 31 May 2027, 29 February 2028), which found nothing. The two soaks found nearly everything; load alone found nothing.

The app was at fault five times. Each has a unit test that failed first:

- **Reminder switch:** a press before the stored settings had loaded was overwritten by them, and saved 09:00 over the stored time. The switch is off limits until they are there; when they cannot be read it opens on the defaults with a message, as before, since a switch locked for good would be worse. `InternetRelaySetting` has its own guard for this; the other settings rows show nothing before their load.
- **Picture viewer:** the set was taken at the press, so a picture that loaded a moment later was missing until the viewer was opened again. It is now read as it is: the picture shown keeps its place and its zoom, and one that goes closes the viewer for good. A picture too far down to have been read is still missing.
- **List style:** `/bullet-list`, `/numbered-list` and *Turn into* showed the marker only once the save before it had answered, so an Enter pressed meanwhile opened a plain block. `/h1` to `/h6` and `/callout`, which end a list, had the mirror fault: the Enter continued it. The toolbar held a copy of the slash command's conversion; it calls it now. Showing the style first lost the marker of the open editor, because `mount()` reset it for the block's own new text too; it resets it for another block only. CI found that, not this share's specs: run `just e2e-related` before the push.
- **A date from `/date`:** its page is looked up and made before the link goes in, and the link went to whatever the editor held by then: nothing, or the next block. It goes to the block it was picked for: where the caret was, or after the text when that has changed since or words were selected. In a table cell left that early, the link becomes an extra cell of the last row. The first fix only made the test wait for the link, which hid this; the review found it. Page mode's editor holds the whole page and names no block, so `activeBlockId` is undefined there, not null.
- **Week gliding to today:** a wheel turned on the way was obeyed, and then the smooth scroll went on and took the page back. `follow` stopped following on a wheel but left the scroll already under way. The spec came in from `main` during this session and failed once in CI.

The tests were at fault here:

- **A fixed wait for nothing to happen** (block drags, a plain click on a link, *Add block*): they now ask for a later answer of the page. "Dragging a block onto itself" never travelled the 8 px that start a drag, so it checked nothing; it now carries the block away and back.
- **A hold** is timed in the page (`holdStill`), whose timer starts after the app's own. The runner's clock could end it early.
- **Keys and reads that did not wait for what they act on:** the arrow keys between blocks, the first words of the new day, Space in the trash, the blocks of the heading keys (found by place while an empty block came and went), the marker in an embed, the pictures of a caption, the caret of an empty page, the journal's first two blocks, the week's notes before they are scrolled.
- **Text on the day's picture** was checked before the day's notes and tasks were there, so it could pass having looked at neither.

Traps:

- A soak's delay is a page timer, so under a paused `page.clock` an answer never comes: `android-phone` "a pressed Sync refused…" and `chrome-toast-actions` "Retry sync…" fail under `E2E_LATE_ANSWERS` and are sound.
- `batch-operations` "deleting the one selected block by its own swipe…" fails there too: the page's *Also known as* row comes late and moves the row between its measure and the press.
- A list of tasks draws only the rows in view, so their number depends on the window.

The reds CI had for this share are all accounted for: `journal-month-grid` by #8074, `list-view-width` by #8087, and `caret-stays` and `focus-mode` on the branches whose changes they followed.

Each changed test was seen red on the fault it is for, planted or in the soak that found it, and passed 60 of 60 with the processor busy.
