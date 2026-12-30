# Session 5543 — page mode and Edit as Markdown

Asked: issue #8045, its third heading, *Page mode and Edit as Markdown* (sessions 5525, 5526 and 5542 have the others).

## What changed

- **`[ ] ` becomes the checkbox on its space in page mode**, as `- ` becomes a bullet there and as in block mode. `Ctrl+Z` gives the brackets back and takes the checkbox off; they then stay text. A pasted list's last task, where the caret stays, becomes the checkbox with the paste's save, with its dates. Only a paste does that: text a phone's keyboard composes, and brackets that come to a block's start by Enter, are left alone until the caret leaves. What lists had for undo and redo is now `TakenMarkers`, for both.
- **The Blocks | Page switch holds until the app closes**, for each page and day, in a map of the module: no setting and no store.
- **A switch at the top of a page leaves the title where it is**, and scrolling right after the press counts: the place is read again as page mode takes over, and after the save on the way back. A zoomed block is a place with nothing scrolled.
- **Text is as wide in both modes with a mouse**, so its lines break at the same words.
- **Page mode's grip has block mode's tooltip**, on a layer of React's over the plain button. A unit test alone cannot show it: the compiler the build runs is off there, so `page-mode-gutter` holds it too.
- **The line where a dragged block lands** is 2 px high with no halo, in both modes, and in page mode it ends where the text does.
- ***Delete* in page mode's menu counts the blocks under the selected ones.** Block mode's question before *Delete* says them (session 5526).
- **The block editor's keys for marks work in *Edit as Markdown***: around a selection, or at the caret, where the same key ends the mark again; bold and italic go around each other. `Ctrl+K` does nothing there, as before.

## Gone before

- The empty line under a divider in page mode (#8070).

## Left out

- `...` for `…` in every text (E5-39): the block menu's own row is done (session 5526); the rest is some forty texts in five languages for a difference nobody trips over.
- Block mode's wider margin on a phone: the block row's own work.
- No test holds that page mode calls `placeToOpen` as it takes over; what it answers is tested.
