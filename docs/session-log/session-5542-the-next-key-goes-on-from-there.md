# Session 5542 — the next key goes on from there

Asked: the second heading of #8057, *Where the keyboard goes when something closes; screen reader*.

- **What had the focus is gone.** Restore in the Trash, a filter's ×, a space's, a tag's or a bookmark's delete, a shortcut saved or reset, a space made, a tab closed by Delete and a block deleted from its menu each dropped the focus on the page, so the next key did nothing. `useFocusNear` gives it to the same button of the row now in that place: another of its buttons might delete for good. A block deleted from a menu or the bar leaves the cursor where the Delete key does (`removeKeepingPlace`). A row the wheel took out of view is not gone: the first version threw a long Trash back to it. Done and Esc in the aliases go to *Edit*, or to the page's ⋮.
- In Pages the filter row left while the list reloaded, and took the button just pressed with it. It stays.
- **Where the keys start.** The Agenda has the arrow keys as it opens. Tasks, Week and Month keep the focus as it was: a day opens to be written in. The Menu key in Pages opens the menu of the row the arrows are on. `Alt+F10` or `F6` goes from the text to the formatting bar, or to the bubble over a selection, and Escape goes back.
- **Back** opens the line that was being written, with its caret, as it did only for a page left through the palette. Not on touch, where it would bring the keyboard up, and not in page mode or a canvas, nor where the page comes back to another place than the line's. Once for each return: the first version opened a block again that had just been left for the title.
- **Read aloud.** A time is no live region any more, which read out every row each minute; pressing it says the other form. A block's handle, and the buttons on each row of Pages, History, Trash and Spaces, say which row.
- **Rings.** A list that marks its current row draws none round itself. A link in a clipped line draws its ring inside the line.

Left: a priority or a date button in a task row keeps its name, since it already says the value; the page's name on each would make a row of six long names. Back to a day of the Journal opens no line: it is a view of days, not a page.

## Checks

- `e2e/focus-goes-on.spec.ts` ran against the code before this branch: all ten failed, each on its own assertion. The unit tests likewise, one change at a time.
- Tests that asked for *Restore*, *Delete for good*, *Delete space*, *Go back to here* or a page's row by a loose name ask for the row's own now. The shortcuts list counts one more key.
