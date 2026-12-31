# Session 5627 — The editor points left from the mutants PR

The maintainer asked for the fourteen editor points noted while #8225 was built, and the reviewer's two notes on it, as one PR. None had been tried, so each was checked first: fixed with a test shown red, or struck with what was seen.

## Fixed

Every test named here is red on the old sources and green on the new.

- **A task marker in a new block whose first save is refused** was gone, with the block no task. It is put back as text and becomes the task at the next save. The refused block gets a new id in between (`rekeyRefused`), so the patch now says which id became which (`REKEYED`), and what was typed in the block follows it: without that the marker stayed text for good. A state write refused after the block was made is told as before. `PageModeEditor.test.tsx` "is text until read again", `page-tasks.test.tsx` "in a block no save makes".
- **`Ctrl+Z` before the save of a pasted `#name` answered** left the tag in the space. A new name is made a tag only after the undo.
- **`one<u>**two</u>six**`** keeps its bold. Over 60,000 random documents, 2,190 come out nearer to what they were, and none further.
- **One line `• milk` pasted in block mode's cell or list item** went to the block path. The point described it otherwise: one line and several both keep their sign. The picture pattern reads `src='file:` too.
- **A copy in *Edit as Markdown* with the text of the last cut** was pasted as that cut.
- **A property line taken from the middle of a list in one block** left its `\` behind.
- **A block menu opened again before *Copy* answered** was closed by it.
- **The date picker of a chip scrolled away** stayed open in page mode, with the focus out of sight. Block mode closes it when it lets go of the row, 200 px out, so the picker watches the chip by the same measure. `date-chip-target.spec.ts`.
- **What is typed in a block before the editor's code has loaded** was lost, and so was the first of two texts dropped on one line. A field that has the focus keeps its keys. `menus-popovers.spec.ts` "the line has what was typed before it was there", and `paste-from-programs.spec.ts` for the two drops: the first version pasted both but opened the block again in between, which put the old text back, and only a real editor shows that.
- **All of a block's text dragged onto an empty line** went under that line's id, and the block's own was deleted with its dates and links. It moves the block now, as cut and paste does and as the source buffer already did (`dragAway`, moved to `token-ids.ts`).
- **`Backspace` or `Delete` beside code that holds only blank lines or spaces** took the code away. Someone made that room, so it stays; code with nothing in it still goes.
- **`restoredIds`**: the guard `before === id` is back, as the reviewer's case mints a second id without it. The other, `before !== null`, changed no id in 6,000 random runs, so it stays out.
- The id rules no longer read the old document on a caret move, and three small clean-ups. A test for the one mutant `page-tasks.ts` still had.

## Struck

- **A list marker (`- `, `1. `) in a new block whose first save is refused** is lost as the task marker was. A save reads a task's marker out of the text and never a list's, so putting it back would leave `- ` as text for good; following the block to its next save is a mechanism of its own, for a save that was refused and said so.
- **`Shift+↓` back from a table `Shift+↑` took** (`extendPastTable`): the selection is then the same as one made upwards inside the table, which that key must shrink. Telling them apart needs a memory of where it began.
- **Undo of *Turn into › Page* leaves the empty page**: `onCreatePage` returns an id alone, and an undo entry is a fixed list of ops with no "if still blank", so undoing the creation could delete what was written there since. The guide says the page stays.
- **`placeToOpen`, `caretAfter`, `gainsTask`**: the first has tests of its own, the second keeps its caller under the complexity limit, and the third's null means something else to each of its two callers.
- **`rangeSelect(id, shownIds([]))`**: the empty list is what makes `id` the anchor. With the rows, the block being edited would be.
- **Undo of bold across an old line break**: tried in the editor with `one⏎two`, bold and a new tag. Two undos give both lines back.
