# Session 5543 — Links and references, second half (#8046)

The other entries under *Links, references, embeds* of #8046. The tables' half of S7-10 was gone: their cells write dates as the lists do.

## Decisions

- **Ctrl+click and Shift+click** work on a row of Incoming links and on an embed's *Open source* (E10-16, advice a). Outgoing links stay as they are: their rows jump within the page. *Open source* carries the attributes the link handlers of block and page mode look for, so it needs no handler of its own; page mode has it round the editor, where an embed’s clicks come up.
- **An embed's row in the link lists** (E10-12, advice a) shows the icon of `/embed` and the target's chip.
- **The row an unlocked embed edits** keeps its checkbox, its bullet, its chips and the embed's text size; only the text becomes the editor's.
- **A list whose row wears the ring draws none itself**, wherever a list has the shared cursor.

## Traps

- A React event in an embed drawn in page mode comes up beside the editor's element, not through it: TipTap's portals are its siblings.
- The build rewrites `:dir()` into a list of languages, so it never matches text whose direction comes from `dir="auto"`.

## Tests

Unit and component tests for each entry; `focus-moves-no-text` for the embed's row and `list-keys-views` for the ring.
