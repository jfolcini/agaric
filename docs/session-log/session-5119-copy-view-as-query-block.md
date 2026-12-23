# Session 5119 — A saved query is copied into a page as a query block

#7619. A view in Query's *Saved views* menu has *Copy as query block*, beside *Rename* and *Delete*. The line it puts on the clipboard finds the blocks the view finds; what a block cannot hold is said, in the toast or, where nothing could be copied, on the row itself.

`viewQueryBlock` turns a view's payload into the line and the list of what it leaves out, and the menu only shows its answer. It tries the search syntax first and the coded form next, as *Build query* does. The coded form has no place for search words, so a view with both has no line.

`filterToQueryText` takes the words, writes them before the conditions, and keeps the text only when both read back. So words that read as a filter have no text, and an `OR` on either side is in parentheses. A group of one condition no longer gets any: `(state:TODO)` reads as a word, and a query on *Any* with one condition and words would have had no block. *Build query* saves a group of one inside another as text now, too; the results are the same.

A paste reads its line as Markdown, so `__init__` came out as bold and the block found nothing. Such a line is copied escaped, as the editor stores it typed; a `[[Page]]`, which a paste makes a link either way, takes the coded form in a condition and has no line among words.

Summaries is the word the form uses for the issue's sums. A board is named with its groups, as the view has both.

**Looked at**: the row on and off, the toast and the pasted block, on a desktop and a Pixel 7, light and dark.

**Tests.** `advanced-query-saved-views`, on the bridge: a view with words pasted in block mode, one with a NOT in page mode, one with groups; the pasted rows are the query's, in the order each has (best match first with words, newest first without, the view's groups not kept), and a task finished on its page leaves both. The `{{` picker stays shut over the paste. There is no older behaviour to be red against but the missing row.

**Mutants** (`just falsify`) on the text with words, the function and the row: all killed but two in `textWithWords` that change no result, since the text is read back: an empty *Any* taken for no conditions, and the early return for conditions with no text.
