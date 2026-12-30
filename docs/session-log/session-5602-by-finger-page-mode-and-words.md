# Session 5602 — the rest of selecting blocks, by finger, page mode and Edit as Markdown

Asked: issue #8045, all but the first twelve entries (session 5525).

## Selecting blocks, the block menu, dragging (entries 13 to 24)

- **The block menu's edges.** Two rows whose key has alternatives (`Ctrl+Enter/Ctrl+L`) ended 6 px before the others: `Kbd` put its padding classes together without `cn`, so the order in the stylesheet decided. The menu is as wide as its widest group from the start, where it shows keys. *Properties…* has the one sign.
- **Delete shows the key of a selected block**, `Delete/Backspace`. Page mode and *Edit as Markdown* have no such key and keep `Backspace (when empty)`.
- **On a phone the sheet slides away.** The menu was unmounted as it closed; it goes now once its sheet has gone, and asked for at another place before that it is open again.
- **A drag can start up to 40 px above the first block or below the last**, and `Escape` ends it: the key clears what the drag selected, and neither the moves after it nor the release do anything.
- **One block left by `Escape` shows the ring alone.** Its box gave a task two boxes side by side. It gives way only while the ring is drawn, so a selection is always seen, and stays from the second block on and after `Ctrl+click`.
- **The question before *Delete* counts what is inside**: "The 3 blocks inside them go too.", what a folded heading hides included, as the delete does.
- **Words.** An empty zoom says *Nothing inside this block yet.*; *Outdent* is the one word in English, as on the toolbar and the swipe.

Gone before:

- The page no longer scrolls under an open menu (#8088), a triple click beside a formula takes the whole line (#8080), and the grip's tooltip is beside it, not over the row (#8077).

Left out:

- Dragging a note, and not only a task, to another day of the journal (E4-27): a task dropped there changes its date, so one gesture would have two meanings. Cut and paste and *Move to page…* do it.
- Letters in the block menu, W2-20: #8122 gives every menu the same ones.

## Blocks and page mode by finger

- **Shift+Enter on a keyboard connected to an Android device.** Chrome there reports no usable keydown for Enter, ProseMirror passes over it, and the browser put a break of its own into the text: a stray empty line in a block, a raw break in *Edit as Markdown* that made its save refuse. `ShiftEnterInput` answers the `beforeinput` as the key, in all three editors. It does not read the caret from the page first, as the other keys do: ProseMirror takes a caret that moved within 100 ms of Android's Enter for that Enter, and runs it.
- **A full swipe deletes only past 60 % of the row**, and never short of the 200 px it was. Short of that, *Delete* shows and waits.
- **A drag scrolls the page with animations off too**, at one slow, even speed. A finger has no wheel, so a block could go no further than one screen.
- **The *This page changed* sheet shows what changed** on a short screen: its two explanations scroll with the list and no longer take its room.
- **Page mode on a phone.** The fold chevron always shows. *Indent* and *Outdent* stay on the bar together, before *Turn into* and the task button, which *Block actions* has too. The frame has no line of its own under the title's.
- **Undo and Redo start the toolbar's *More***.
- **The hint under *Edit as Markdown* names no key** until a keyboard has shown itself.

Gone before:

- The number of dragged blocks is whole and the card covers the row under it (#8077). The selection's bar takes no room above the blocks on a tablet (#8099). A row that shows *Delete* closes at a press elsewhere (session 5525).

Left out:

- Round marks for the selection (E3-12): a second, separate step in the issue; one selected block shows no second box while the ring is drawn.
- Ending the edit as the keyboard is put away (E3-14): voice typing and a connected keyboard put it away too.
- A drag by finger in page mode (E6-20): large, open.

## Page mode and *Edit as Markdown*

- **`[ ] ` becomes the checkbox on its space in page mode**, as `- ` becomes a bullet there and as in block mode. `Ctrl+Z` gives the brackets back and takes the checkbox off; they then stay text. A pasted list's last task, where the caret stays, becomes the checkbox with the paste's save, with its dates. Only a paste does that: text a phone's keyboard composes, and brackets that come to a block's start by Enter, are left alone until the caret leaves. Undo and redo use `GivenByMarker`, the class block mode's checkbox and the lists use.
- **The Blocks | Page switch holds until the app closes**, for each page and day, in a map of the module: no setting and no store.
- **A switch at the top of a page leaves the title where it is**, and scrolling right after the press counts: the place is read again as page mode takes over, and after the save on the way back. A zoomed block is a place with nothing scrolled.
- **Text is as wide in both modes with a mouse**, so its lines break at the same words.
- **Page mode's grip has block mode's tooltip**, on a layer of React's over the plain button. A unit test alone cannot show it: the compiler the build runs is off there, so `page-mode-gutter` holds it too.
- **The line where a dragged block lands** is 2 px high with no halo, in both modes, and in page mode it ends where the text does.
- ***Delete* in page mode's menu counts the blocks under the selected ones.** Block mode's question before *Delete* says them.
- **The block editor's keys for marks work in *Edit as Markdown***: around a selection, or at the caret, where the same key ends the mark again; bold and italic go around each other. `Ctrl+K` does nothing there, as before.

Gone before:

- The empty line under a divider in page mode (#8070).

Left out:

- `...` for `…` in every text (E5-39): the block menu's own row is done; the rest is some forty texts in five languages for a difference nobody trips over.
- Block mode's wider margin on a phone: the block row's own work.
- No test holds that page mode calls `placeToOpen` as it takes over; what it answers is tested.
