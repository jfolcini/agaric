# Session 5287 — a table's columns move and hide from their headings

Step 3 of #7856: a heading drags its column to where a line shows, and its menu sorts, moves and hides, in a query block's table and in a tag's. The columns button, now on a tag's table too, brings a hidden one back.

What was not obvious:

- **On a touch screen a tap opens the heading's menu** instead of sorting at once. A second 44 px target in every heading would widen the table past the phone, and the menu is also the only way there to sort by a second column.
- **The drag's provider stands around the table**, not in its head: it renders the announcements for a screen reader, and a `<div>` is no child of a table row.
- **A table can stand in a note's block**, whose own hold and swipe start on the same touch, so a touch on a heading stops there. The browser scrolls the table on a swipe all the same.
- **The tag keeps its columns as an order and a list of hidden keys**, so a property the tag gets later shows, after the others, and hiding one leaves the tag's list of properties as it is.
