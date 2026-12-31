# Query (advanced query)

A dedicated builder for queries too complex for the search box.

- **Results first**: once a query has run, or a saved view is loaded, the view opens on its results under a one-line summary of the query (its conditions, full-text term, sort and grouping); *Edit query* unfolds the builder and the controls.
  A new, empty query opens with them unfolded.
  On a phone each section's *Add* button sits under its rows, at the start of the column.
- **Nested boolean tree**: arbitrary AND / OR / NOT groups over filter leaves, composed visually.
  Template pages and their blocks are left out, and so are the journal template's tasks; the *Templates* view lists template pages.
  A group with no condition yet changes nothing; *All* or *Any* and *NOT* come with the second condition.
  A press on a condition changes it, in the form that made it.
  A due or scheduled date can also be *in* a named stretch, such as *this week*, which a saved view reads anew each time.
  *Clear conditions* takes them all away and leaves the rest of the query.
  *Linked from* a page matches what any block on that page links to, its title included; *Links to* a page matches the blocks that link to the page itself.
  *On a page that…*, *Links to a page that…*, *Linked from a page that…*, *Property is a page that…*, *Has a block below that…* and *Has parent matching* hold a filter of their own: open tasks on the pages tagged `#client`, books whose author is from Spain ([Filters on another block](../SEARCH.md#filters-on-another-block)).
- **Controls bar**: full-text term, sort (created, last edited, position, priority, page title, text, state, due date, scheduled, or any property, in the order of its type, with what has no value last), group-by (tag, page, state, block type, priority, a property picked from the space's list, or a date bucket — due / scheduled / created / last edited, by day (headed *Today*, *Friday* or *Jan 15*), week (from the day [your weeks start on](settings.md), headed *This week*, *Next week* or *4 – 10 Jan*), or month (*December 2026*)), summaries (count, sum, average, minimum, maximum).
  *Then by* splits each group by a second key, and *Sort groups by* orders the groups, on both levels, by their number of blocks or by a summary, either way: pages by their number of open tasks, most first.
  The group of the blocks with no value to group by comes last, and a group with no value for the summary before it. A group shows the first ten groups inside it and says how many more there are. A board has neither.
- **Results pane**: flat with a global summary bar, or grouped with per-group headers, counts, and summary chips, each named after what it is of (*Sum of Cost*).
  Under a list with more to load stands how many are shown of how many.
  A result is a row of the shared list, marked as a page, a journal page, a tag or a block, a task by its [checkbox](editor.md#markdown-surface), which ticks it there.
  A task's priority and dates stand after its text and change there, as in [the Agenda](journal-and-agenda.md#task-rows).
  Tab goes from a row to its checkbox, its priority and its dates; the arrow keys move between rows and Enter opens one.
  A result opens in a background tab with a middle click or `Ctrl` + click, and in the side pane with `Shift` + click, in every layout.
  Right-click it, or hold it on touch, for *Open in new tab*, and on a task for the menu of [the Agenda's rows](journal-and-agenda.md#task-rows).
  A group shows its first ten results in the query's order; *Show all 22* under them lists the rest there.
  In every layout the results follow a change made elsewhere while the view is open: an undo or a redo, a sync, an edit in the side pane, an AI agent.
- **Table**: *View › Table* gives each property a column, as in a [query block's table](tags-and-links.md#inline-query-blocks): a heading sorts the whole result, and its menu filters it, moves the column or hides it; a cell edits its block, and the button after the last heading picks the columns.
  The heading's sort is the controls bar's.
  A filter stands as a chip above the results in every layout: a press on it changes it, its × takes it away.
  A table shows no groups.
- **Board**: with the results grouped by state or by a select property that holds one value, *View › Board* lays them out as columns, wider than the list column: one per task state or per option, in the options' order, then the blocks with no value, then (when there are any) the ones whose value is not an option.
  The columns are as tall as the tallest, and at least half the window.
  A column shows its count and the summaries, loads more on its own, and keeps the query's sort; Tab moves between columns, the arrow keys within one, and Enter opens the card's page.
  A task's priority and dates stand on the card's second line, before the page; so do up to three of the properties picked as the table's columns, with their names.
  A task card's checkbox, one `Shift+Tab` before the card, ticks it or sets any state.
  A card's *Move to…* button, one more Tab from the card, lists the other columns: picking one sets the task state or the property (*No value* clears it) and leaves the card where the sort puts it in that column.
  Dragging a card onto another column does the same, with a mouse or, after a long press, a finger, so a swipe still scrolls: the card lands in the column it is let go over, also below its last card, and the board stays where it is; a drop on the card's own column or on *Other values* changes nothing, and the keyboard moves cards with the menu.
  The *Moved to …* toast offers Undo, and `Ctrl+Z` takes the move back too.
  A card cannot be moved into *Other values*.
  *Board* with nothing chosen to group by groups by state.
  The whole view keeps to the board's left edge.
  A saved view remembers the layout, and a table's columns and filters.
- **Saved views**, beside *Edit query*, is the menu [Pages](pages.md) has: it applies a view, saves the current query as one, and is named after the view on screen; *New query* at its top starts from nothing.
  The command palette (`Ctrl+K`) finds a view by its name too.
  Once an opened view's query is changed, *Save changes to …* at the top of the menu keeps the changes in it; the message that says so has an *Undo*.
  A view's ⋯ renames or deletes it; the *Deleted view* toast offers Undo.
  Its *Copy as query block* puts the view on the clipboard as an [inline query block](tags-and-links.md#inline-query-blocks): pasted into an empty line of a page, it lists the blocks the view finds, live.
  It takes the view's table with it, or its list, in the same order and with the same columns and filters.
  The toast names what the view had besides (its groups, summaries or board), and, for a view with search words, a column or an order no word of the search syntax names.
  It is a copy: changing or deleting the view later leaves it as it is.
  The row is off, and says why, for a view with both search words and conditions the search syntax cannot express, as no block holds both, and for one whose search words alone fit in no block (`[[Page]]`).
  Each is a page of its space that syncs between devices and stays out of every page list, the `[[` picker, the graph and search; a deleted one waits in the Trash.
