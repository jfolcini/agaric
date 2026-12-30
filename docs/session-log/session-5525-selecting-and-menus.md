# Session 5525 — selecting blocks, their menu and dragging, first half

Asked: issue #8045, 49 small findings of the UX review put off for later. This is the first twelve of *Selecting blocks, the block menu, dragging*. Each was read against today's code first; the test for each is red without its fix.

## What changed

- **The menu acts on what is marked.** A right click, the grip or the Menu key on a block outside the selection ends the selection. A hold does not: a finger ticks blocks one by one and would lose them to a slip.
- **A range crosses days.** `Shift+click` and the arrow keys go through the rows of every day on screen in Week and Stream (`rowsAround`), as a drag already did.
- **A drop leaves the block closed** and the selection as it was, by mouse as by finger. A block that was being written in opens again.
- **No zoom into a heading that has only a section.** The section stands beside it, so the zoom showed an empty page and made a line in it. A heading with blocks indented under it zooms as before, and so does the count of references on one.
- **The empty places of a row are its text's.** The row lights up as one; beside the chips a click now opens the block, and leaves the caret alone while it is edited. The press is handed to the text with its keys, so `Ctrl+click` there ticks.
- **An empty line is blank.** The hint shows only where the page holds nothing else, and is not printed. Embeds never show it.
- **A drag over text stops at the notes.** Beside a row the pointer is on that row's start or end: while such a drag runs, each row has an invisible strip to either side. Setting the highlight from the script during the browser's own drag makes it drag the text instead (`highlightDrag` says so), so this is CSS alone.
- A row that shows *Delete* closes at a press elsewhere; a dragged block scrolls the page above a phone's bottom bar, not on it; a press on a block reference opens no preview; the Menu key on a link offers the link's rows, in page mode too; a screen reader hears a dragged block as it reads, and nothing over its own place.
- `Alt+.` leaves the editor to the zoom, which saves it when it zooms: the key saved first, and in a heading it does not zoom into that took the editor off the block and lost what was typed next. The review found it.
