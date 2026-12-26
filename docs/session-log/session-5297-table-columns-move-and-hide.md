# Session 5297 — a table's columns move and hide from their headings

Step 3 of #7856: a heading drags its column to where a line shows, and its menu sorts, moves and hides, in a query block's table and in a tag's. The columns button, now on a tag's table too, brings a hidden one back.

What was not obvious:

- **On a touch screen a tap opens the heading's menu** instead of sorting at once. A second 44 px target in every heading would widen the table past the phone, and the menu is also the only way there to sort by a second column.
- **The drag's provider stands around the table**, not in its head: it renders the announcements for a screen reader, and a `<div>` is no child of a table row.
- **A table can stand in a note's block**, whose own hold and swipe start on the same touch, so a touch on a heading stops there. The browser scrolls the table on a swipe all the same.
- **The tag keeps its columns as an order and a list of hidden keys**, so a property the tag gets later shows, after the others, and hiding one leaves the tag's list of properties as it is.
- **Hiding a column takes it out of the sort**: with its arrow gone nothing on screen would say what orders the rows.
- **A key hidden in the table that leaves the tag and is added again shows.** An Undo of the removal keeps it hidden.
- **React bubbles a sheet's dimmed area to the heading it was opened from**, so a hold there lifted the column behind it.
- **The `index` bundle budget is raised, though startup loads less.** Rolldown folds small chunks that startup already loaded into `index`, and the budget reads only the file of that name. No import on the startup path is new, and everything loaded before the first paint is smaller together than on `main`.

Shown red, each on its named assertion, with `just falsify` or before the code was there:

- `npx vitest run src/components/query src/components/pages/__tests__/use-tag-table.test.ts src/components/pages/__tests__/TagPropertiesSection.test.tsx`: the sort of a hidden column (both tables), the focus after the first column is hidden, a right click in the menu reaching the block, a key added again.
- `just e2e-bridge e2e/query-table-columns.spec.ts`, the test with a finger: a hold on a heading without the stop opens the block's menu; a hold behind the sheet without the containment check moves the column.
