# Session 5543 — Links and references, second half (#8046)

The other entries under *Links, references, embeds* of #8046. The tables' half of S7-10 was gone: their cells write dates as the lists do.

## Decisions

- **Ctrl+click and Shift+click** work on a row of Incoming links and on an embed's *Open source* (E10-16, advice a). Outgoing links stay as they are: their rows jump within the page. *Open source* carries the attributes the link handlers of block and page mode look for, so it needs no handler of its own.
- **An embed's row in the link lists** (E10-12, advice a) shows the icon of `/embed` and the target's chip.
- **The row an unlocked embed edits** keeps its checkbox, its bullet, its chips and the embed's text size; only the text becomes the editor's.
- **A list whose row wears the ring draws none itself**, wherever a list has the shared cursor.
- **A web link's preview** closes on a press, and the focus that press brings does not open it again.

## Traps

- A highlight that starts in a chip with no text before it has no text position there: it starts at the block's start.

## Tests

Unit and component tests for each entry; `focus-moves-no-text` for the embed's row and `list-keys-views` for the ring.
