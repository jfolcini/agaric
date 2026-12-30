# Session 5542 — blocks and page mode by finger

Asked: issue #8045, its second heading, *Blocks and page mode by finger* (sessions 5525 and 5526 have the first).

## What changed

- **Shift+Enter on a keyboard connected to an Android device.** Chrome there reports no usable keydown for Enter, ProseMirror passes over it, and the browser put a break of its own into the text: a stray empty line in a block, a raw break in *Edit as Markdown* that made its save refuse. `ShiftEnterInput` answers the `beforeinput` as the key, in all three editors. It does not read the caret from the page first, as the other keys do: ProseMirror takes a caret that moved within 100 ms of Android's Enter for that Enter, and runs it.
- **A full swipe deletes only past 60 % of the row**, and never short of the 200 px it was. Short of that, *Delete* shows and waits.
- **A drag scrolls the page with animations off too**, at one slow, even speed. A finger has no wheel, so a block could go no further than one screen.
- **The *This page changed* sheet shows what changed** on a short screen: its two explanations scroll with the list and no longer take its room.
- **Page mode on a phone.** The fold chevron always shows. *Indent* and *Outdent* stay on the bar together, before *Turn into* and the task button, which *Block actions* has too. The frame has no line of its own under the title's.
- **Undo and Redo start the toolbar's *More***.
- **The hint under *Edit as Markdown* names no key** until a keyboard has shown itself.

## Gone before

- The number of dragged blocks is whole and the card covers the row under it (#8077). The selection's bar takes no room above the blocks on a tablet (#8099). A row that shows *Delete* closes at a press elsewhere (session 5525).

## Left out

- Round marks for the selection (E3-12): a second, separate step in the issue; since session 5526 one selected block shows no second box while the ring is drawn.
- Ending the edit as the keyboard is put away (E3-14): voice typing and a connected keyboard put it away too.
- A drag by finger in page mode (E6-20): large, open.
