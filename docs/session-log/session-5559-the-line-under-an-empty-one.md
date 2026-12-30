# Session 5559 — An empty line and the line under it keep what each carries

`Backspace` at the start of a line under an empty one took the empty line away, and `Delete` on an empty line removed it, without a look at what the two carried. The rule is now one for both keys, the block menu's *Merge into previous*, and both modes:

- The empty line carries nothing: it goes, and the written line stays whole, one level out if it was under it.
- Only the empty line carries something (a date, a priority, a property, a tag, a file, a link to it): the text goes into it.
- Both do: nothing is joined, and the cursor goes to the empty line. A block has one due date, so a join would have to drop one.

**What was wrong.** In page mode the lower line's id always won, so an empty line's date and the links to it went without a word. A line with two sub-lines that came out from under an empty one left the second a level too deep: the depth rule only holds a block to one more than the block before it, so the shift is made for the whole sub-tree now. In block mode the join was made where both lines carried something, and `Delete` asked only for dates and a priority. `Delete` on an empty line over a divider took a dated line along in page mode.

**Choices.**

- `Backspace` *in* an empty line under a written one still deletes that line, whatever it carries: the key is pressed on the line itself, and one `Ctrl+Z` brings it back. Under another empty line, one with a date or priority stays and the plain one above goes. Block mode does not ask there for a property, a tag, a file or a link: a held `Backspace` over several empty lines would wait for each answer.
- A heading, a quote or spaces with no text count as an empty line, in both modes. A line begun as a heading and left looks as empty as a blank one, and took the date of the line under it as silently. A line that carries nothing still becomes that heading or quote: that is how one makes a heading of the next line. The heading keeps its own date, links and checkbox then. A task, a list item, a divider or code cannot be a heading as it is, so there the empty heading goes. An empty callout shows its title, so it is no empty line.
- The empty line's checkbox goes only to a line of text that has none: not to a divider, code or a table, and a done task stays done.
- A checkbox or a list style alone does not hold a line. In block mode the written line takes it over. Page mode keeps the empty line and puts the text in it, where the written line carries nothing: the look is the same, and the undo is the document's alone. Over a line with a date the empty checkbox goes.
- `created_at` and `completed_at` do not count: a checkbox leaves them behind.

**Traps.** Block mode asks the backend for properties, tags, files and links, so the answer comes after the key. A word begun meanwhile keeps the cursor where it is, or it would be cut in two. `Delete` keeps what is typed after it until then, and types it where the cursor ends up; a line left meanwhile, by `Escape` say, goes all the same. A second `Delete` pressed before the answer waits until the line is gone, as that line hands on its checkbox until then, and takes the next empty line. The letters do not wait: kept until then, they were lost to an `Escape` or a click. A line joined to a dated heading keeps the cursor where typing had moved it.
