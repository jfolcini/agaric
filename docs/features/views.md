<!-- markdownlint-disable MD060 -->
# Views

Agaric has a fixed set of views, plus a **Page Editor** view that's reached by navigation.
The sidebar lists the daily ones — Journal, Agenda (the journal's agenda mode), Pages, Search, Tags — then the user's bookmarks, and at its foot Graph and Trash (with the trash count) above the Sync and Settings rows of its footer.
The row of the view on screen is marked, and on an open page its bookmark, or *Pages* where it has none.
On desktop, drag the sidebar's edge to resize it, down to the width the views' names need, or collapse it to an icon rail with its collapse button or `Ctrl+B` (outside the editor, where `Ctrl+B` is bold); the next start keeps both.
**Focus mode** hides it, with everything else around the notes ([Focus mode](#focus-mode)).
On a phone, upright or in landscape, the sidebar is a drawer that shows the same.
A touch phone has a bar at the bottom for the daily ones: *Journal*, *Agenda*, the red *Quick capture* button, *Pages* (lit on an open page too) and *Search*, which opens the search sheet on *All pages*; its drawer keeps the rest.
Tapping the lit one scrolls the view to its top, and on *Journal* also goes to today, as a second click on *Journal* in the sidebar does; on an open page a second tap on *Pages* opens the list.
The bar hides while you type, gives its place to the actions of a selection, and on a phone on its side slides away as you scroll down.
On a touch tablet *Quick capture* is a row beside *New page* in the sidebar.
Templates and Advanced Query are not in the sidebar: they open from buttons in the Pages header (in its ⋮ menu in a narrow window), and Templates also from the template picker's *Manage templates…*.
History opens from the *Edit history* button in the Trash, or for one page from its menu.
Every view is space-scoped — switching the active space refreshes what each shows.
See [spaces.md](spaces.md) for the partition model.

The **Journal** view (default landing) and the **Agenda** mode inside it have their own file: [journal-and-agenda.md](journal-and-agenda.md).

This file covers the other views and the page editor.

Views read in a centred column, wider for lists than for pages, the journal and Settings; the journal's Month view and the Graph use the full width.
On a phone the top bar names the view.
There an open page has its bookmark and ⋮ in that bar, and its name once its title has scrolled away; a tap on the name goes back to the top.
An arrow back stands in place of the menu button when you came to the page from somewhere, and leads there.
On a phone on its side the bar hides while you type in a block.

## Search

Reachable from the sidebar, a phone's bottom bar or `Ctrl+Shift+F`; `Ctrl+F` is the separate find in the open page, and `Ctrl+K` the palette.
[../SEARCH.md](../SEARCH.md) is the full reference.

- Full-text search over every block in the active space as you type (Enter searches at once), matching the text as the editor shows it; one- and two-letter terms work too ([Short terms](../SEARCH.md#short-terms)).
- Filters typed into the box (`tag:#urgent`, `state:TODO`, `due:this-week`, `path:Projects/*`, …) or added with **Add filter**, shown as chips; `AND`, `OR`, `NOT` and parentheses combine them ([OR and NOT between filters](../SEARCH.md#or-and-not-between-filters)).
- Case-sensitive, whole-word and regex toggles beside the box; the `?` button opens the in-app help.
- On a phone the toggles and **Add filter** are in a sheet behind the **Filters** button, which shows how many are on; the chips stay on one line under the box.
- With the box empty, a line under it shows how to filter, your recent pages show, and `↑` / `↓` recall this space's recent searches.
- A result opens its page at the block; *Load more* fetches the next results.
- Replace in the open page with `Ctrl+H` in its find bar ([Replace](../SEARCH.md#replace)), or across pages from this view, with a preview and one Undo ([Replace across pages](../SEARCH.md#replace-across-pages)).
- On a touch device one sheet has *This page* and *All pages* segments: a phone opens it from the bottom bar, a tablet with no keyboard from the header ([Mobile](../SEARCH.md#mobile)).
  On Android, *Search* behind [Agaric's icon](agent-access.md#what-you-can-do) opens it on *All pages*.

## Pages

Browse every page in the active space.
Its filter chips are detailed in [../PAGES.md](../PAGES.md).
The first row is search, then sort, saved views and a **New page** button, which shrinks to an icon in a narrow window.
Search takes focus when you open the view with a mouse or trackpad, never on a touch screen, so a phone's keyboard does not cover the list.
Search looks through every page, loading the rest of the list while it finds few or none.
If a part of the list fails to load, an error card offers *Retry*.
While the search text names no page, the results start with a **Create page "…"** row that opens the New page dialog with that title.
A saved view keeps the list's sort and filters; like an Advanced Query saved view, it is a page of its space that syncs between devices and stays out of every page list, the `[[` picker, the graph and search, and a deleted one waits in the Trash.

- **Folders**: a `/` in a title puts the page in a folder, e.g. `Projects/Website/Backlog`.
  A page in a folder is the same row as any other, indented; a folder shows how many pages it holds.
  The arrow folds a folder, and this device remembers which ones are folded in each space.
  An open page inside a folder has its path above the title: a folder there opens the page with that title, or *Pages* with only what that folder holds when there is no such page.
  A `+` on a folder creates a page in it through the New page dialog.
- **A page's menu**: right-click a row for *Open in new tab*, *Bookmark*, *Copy link*, *Rename*, *Move to space…* and *Delete*, or on a touch phone hold it, where *Select* comes first.
- **Sort**: Alphabetical, Last opened, Created, Last edited, Most linked, Most content.
  Every sort orders all the pages in the space, not just the loaded ones.
  Alphabetical ignores accents and case (`Émile` sorts with E); Last edited counts an edit to any block on the page; Last opened is this device's own history, never synced.
- **Filter chips** narrow the list.
  A space starts with *Exclude journal pages*, which hides the `YYYY-MM-DD` pages until you remove it.
  On a phone they are in a sheet behind the **Filters** button beside the search box, which shows how many you added; *Exclude journal pages* is a switch there and does not count, and the filters you added also stand on one line under the box.
- **Multi-select** pages with their checkboxes, `Ctrl`/`Shift`+click on the row, or on a touch phone with *Select* in the menu a hold opens.
  The bar that appears, above the list or on a phone at the foot of the screen, trashes them (asking first, with Undo), adds a tag, sets or clears a property, bookmarks them, or moves them to another space.
- **Rename** a page from its menu, or by editing its title in the page editor: Enter saves it, and so does leaving the title or the page.
  A right-click on the title offers *Insert emoji…*, *Paste* and, on selected text, *Cut* and *Copy*.
  Titles are unique in a space, ignoring case and spaces at the ends, and a title cannot be another page's alias.
  Renaming onto a taken name is refused, and creating one (`[[name]]` included) opens the page that has it.
  Two devices can still each make the same title while apart; after they sync, one of them renames its newer page `Title (2)` ([Sync](sync.md#how-sync-runs)).
  When other pages stand under the old title (`Health/Sleep` under `Health`), a question shows what each would be called: *Rename 2 pages* renames them all, at every depth, and *Only this page* or Escape leaves them.
  A page whose new title is taken keeps its name, and the question says so.
  One `Ctrl+Z` on the renamed page puts all the titles back; past 200 pages, a second one does the rest.
- **Bookmarks**: bookmarked pages appear in a separate flat list above the others.
  A bookmark is stored on its page, so your bookmarks, and their order in the sidebar's Bookmarks list, sync to your other devices.
  Bookmarks reorder by dragging a row of the sidebar's list, or from the keyboard with Space, the arrow keys and Space again.

To create a new page: the *New Page* button in the sidebar or in the Pages header, `Ctrl+N`, the palette's *Create new page*, or the palette's *Create page "…"*, offered when its search matches nothing, below any view the search names.
Each opens the **New page** dialog; the last fills in the search text.
As you type a title it lists up to five pages with a similar name (the same matching as the `[[` link picker, aliases included), each with an *Open* button.
When a page already has that title or alias, the dialog says so and offers *Open it* in place of *Create*.
In a space with [templates](#templates), *Start from* under the title makes the page with a template's blocks in it; it starts at *Empty page* every time.
Enter creates the page, which opens in the active tab; a blank title makes the first free `Untitled N`.
A folder's `+`, here or in the *Pages tree* under a page, and *Create page under …* in the menu of a page that holds others, open the dialog with the folder filled in and show the parent path.

## Tags

Browse every tag and the blocks that carry them.

- **Tag list**: all tags in the active space, nested by name, with usage counts and colour swatches.
- **Create, recolour, rename or delete** a tag from its row in the list; the field at the top creates one.
- **Per-tag page**: clicking a tag opens its page, with its notes and what carries it — see [tags-and-links.md](tags-and-links.md#tags).
- **Boolean tag queries** live in Search: `tag:`, `under:`, `not-tag:` and `OR` — see [tags-and-links.md](tags-and-links.md#boolean-tag-queries).

## Query (advanced query)

A dedicated builder for queries too complex for the search box.

- **Results first**: once a query has run, or a saved view is loaded, the view opens on its results under a one-line summary of the query (its conditions, full-text term, sort and grouping); *Edit query* unfolds the builder and the controls.
  A new, empty query opens with them unfolded.
  On a phone each section's *Add* button sits under its rows, at the start of the column.
- **Nested boolean tree**: arbitrary AND / OR / NOT groups over filter leaves, composed visually.
  Template pages and their blocks are left out, and so are the journal template's tasks; the *Templates* view lists template pages.
  A group with no condition yet changes nothing.
  *Linked from* a page matches what any block on that page links to, its title included; *Links to* a page matches the blocks that link to the page itself.
  *On a page that…*, *Links to a page that…*, *Linked from a page that…*, *Property is a page that…*, *Has a block below that…* and *Has parent matching* hold a filter of their own: open tasks on the pages tagged `#client`, books whose author is from Spain ([Filters on another block](../SEARCH.md#filters-on-another-block)).
- **Controls bar**: full-text term, sort (created, last edited, position, priority, page title, text, state, due date, scheduled, or any property, in the order of its type, with what has no value last), group-by (tag, page, state, block type, priority, a property picked from the space's list, or a date bucket — due / scheduled / created / last edited, by day, week, or month), summaries (count, sum, average, minimum, maximum).
  *Then by* splits each group by a second key, and *Sort groups by* orders the groups, on both levels, by their number of blocks or by a summary, either way: pages by their number of open tasks, most first.
  A group with no value for the summary comes last. A group shows the first ten groups inside it and says how many more there are. A board has neither.
- **Results pane**: flat with a global summary bar, or grouped with per-group headers, counts, and summary chips.
  A result is a row of the shared list, marked as a page, a journal page, a tag or a block, a task by its [checkbox](editor.md#markdown-surface), which ticks it there.
  A task's priority and dates stand after its text and change there, as in [the Agenda](journal-and-agenda.md#task-rows).
  Tab goes from a row to its checkbox, its priority and its dates; the arrow keys move between rows and Enter opens one.
  A result opens in a background tab with a middle click or `Ctrl` + click, and in the side pane with `Shift` + click, in every layout.
  Right-click it, or hold it on touch, for *Open in new tab*, and on a task for the menu of [the Agenda's rows](journal-and-agenda.md#task-rows).
  A group shows its first ten results in the query's order; *Show all 22* under them lists the rest there.
- **Table**: *View › Table* gives each property a column, as in a [query block's table](tags-and-links.md#inline-query-blocks): a heading sorts the whole result, and its menu filters it, moves the column or hides it; a cell edits its block, and the button after the last heading picks the columns.
  The heading's sort is the controls bar's.
  A filter stands as a chip above the results in every layout, where its × takes it away.
  A table shows no groups.
- **Board**: with the results grouped by state or by a select property that holds one value, *View › Board* lays them out as columns, wider than the list column: one per task state or per option, in the options' order, then the blocks with no value, then (when there are any) the ones whose value is not an option.
  The columns are as tall as the tallest, and at least half the window.
  A column shows its count and the summaries, loads more on its own, and keeps the query's sort; Tab moves between columns, the arrow keys within one, and Enter opens the card's page.
  A task's priority and dates stand on the card's second line, before the page.
  A task card's checkbox, one `Shift+Tab` before the card, ticks it or sets any state.
  A card's *Move to…* button, one more Tab from the card, lists the other columns: picking one sets the task state or the property (*No value* clears it) and leaves the card where the sort puts it in that column.
  Dragging a card onto another column does the same, with a mouse or, after a long press, a finger, so a swipe still scrolls: the card lands in the column it is let go over, also below its last card, and the board stays where it is; a drop on the card's own column or on *Other values* changes nothing, and the keyboard moves cards with the menu.
  The *Moved to …* toast offers Undo, and undo on the block's page takes the move back too when that page was already open.
  A card cannot be moved into *Other values*.
  *Board* with nothing chosen to group by groups by state.
  A saved view remembers the layout, and a table's columns and filters.
- **Saved views**, beside *Edit query*, is the menu [Pages](#pages) has: it applies a view, saves the current query as one, and is named after the view on screen.
  Once an opened view's query is changed, *Save changes to …* at the top of the menu keeps the changes in it; the message that says so has an *Undo*.
  A view's ⋯ renames or deletes it; the *Deleted view* toast offers Undo.
  Its *Copy as query block* puts the view on the clipboard as an [inline query block](tags-and-links.md#inline-query-blocks): pasted into an empty line of a page, it lists the blocks the view finds, live.
  It takes the view's table with it, or its list, in the same order and with the same columns and filters.
  The toast names what the view had besides (its groups, summaries or board), and, for a view with search words, a column or an order no word of the search syntax names.
  It is a copy: changing or deleting the view later leaves it as it is.
  The row is off, and says why, for a view with both search words and conditions the search syntax cannot express, as no block holds both, and for one whose search words alone fit in no block (`[[Page]]`).
  Each is a page of its space that syncs between devices and stays out of every page list, the `[[` picker, the graph and search; a deleted one waits in the Trash.

## Trash

Deleted pages and blocks.
A delete doesn't remove anything for good — it lands here.
Trash deletes items for good after 90 days, and says so under its title and when it is empty.

- **Roots-only listing**: a deleted page and its blocks appear as a single entry with a child count.
  Restoring the root brings the whole tree back together, and the message after it says where it went and offers to open it.
  Restoring a block whose page was deleted after it brings the page back too, with all that went with the page; what was deleted on its own stays in the Trash.
- **An empty block** (no text, children, files, properties, tags, task state, priority or dates) is not listed or counted; *Empty Trash* removes it with the rest.
- **Search** the trash with a text field.
- **Restore** or **Delete for good** a single item, or multi-select and do either to the batch; *Restore all* and *Empty Trash* sit in the header.
  Every delete asks first, and so does restoring more than five items at once.
- A deleted block's row names the page it came from; a page in the Trash too is named and marked *(deleted)*.
- The sidebar's **Trash** item shows a count badge.
- **Edit history**, under the header, opens [History](#history), for something you changed rather than deleted.

## History

Global operation log — every edit Agaric has applied, in reverse chronological order.
Opened from the Trash's *Edit history* button.

- **Page history**: the page menu's *Page history* opens the view scoped to that page.
  It names the page, lists and restores that page's operations only, and *Show all pages* goes back to the whole log.
- **Block history**: *History* in a block's menu (right-click, or long-press on touch) opens a sheet with only that block's edits.
- **Rows** name the operation in words (*Edit*, *Add tag*, …) with an icon per kind, and the device that made it: *This device*, or a synced op's paired-device name (its truncated id until it has one).
  An op an MCP agent wrote carries a badge with the agent's name.
  A property op shows the key and the value set (*Space → Work*), a page or space named by its title.
  A deletion names the page or shows the text it deleted, or says *(deleted for good)* once that is gone from the Trash too.
- **Filter bar**: filter by op type.
  There is no user-vs-agent or date-range filter.
- **Diff toggle**: word-level diff for edits.
- **Multi-select** + **batch revert** — selecting a set of ops and pressing Enter reverts them all, newest first.
- **Go back to here**: an entry's button (*Go back* on touch) undoes every operation after it, after a confirmation.
- **Blocks deleted for good** keep their history: *Deleted for good* is listed in the space its block was in, and in the history of the page it was deleted from, with the earlier operations of that block and of the blocks deleted with it.
  Those operations cannot be reverted: reverting one is refused, and *Go back to here* skips them.
  It also skips, and counts, an edit or move of a block another device has deleted, and a tag or link whose target was deleted for good.
- **Keys**: `j` / `k` for next / previous; `Home` / `End` for first / last; `PageDown` / `PageUp` to page.
- **Remove old history**: operations older than 90 days are removed in a daily pass while the app is idle.
  The collapsed card at the top of the whole log shows how many are old enough, and *Remove…* removes them after a confirmation.

## Templates

Pages marked as templates, that is, whose `template` property is `true`.

- **Browse**: each template is a page; the row shows a preview of its first child block, rendered as text without its Markdown.
  A search field narrows the list, and each row is badged *Journal template* or *Page template*.
  Below the templates, the first two placeholders a template can use (`<% today %>`, `<% time %>`) and a count of the rest; the ⓘ beside them lists all of them, each with what it fills in.
- **Create** a template from the name field and its *Create template* button beside it; *Stop using … as a template* on a row keeps the page.
- **Make a page a template**: the page menu's *Use as template*; *Stop using as template* undoes it.
- **Start a page from a template**: *Start from* in the [New page dialog](#pages).
  The page opens with the template's blocks, their task states, dates and properties included, and the caret where the template says `{{cursor}}`; the template page's own properties, tags and icon are not copied.
  One `Ctrl+Z` takes the blocks away and leaves the page; if they cannot be put in, the page opens empty and says so.
- **Insert a template**: in any block, type `/template` and pick one; the picker's last row, *Manage templates…*, opens this view.
  The template's blocks, with their task states, priorities, dates and properties, go right after the current block, or in its place when it is empty; a failed insert adds nothing and says so, and one `Ctrl+Z` removes a whole insert.
- **Variables**: `<% today %>`, `<% time %>`, `<% datetime %>`, `<% page title %>`, `<% weekday %>`, `<% month %>`, `<% isoweek %>` and `<% date+N %>` / `<% date-N %>` are filled in as the template is inserted.
  A date or time name takes a `:FORMAT`, such as `<% today:EEEE, MMMM d %>`, in date-fns or Moment tokens; with `{{date}}`, `{{time}}` and `{{title}}` also read, Obsidian templates work.
  In a journal day the dates are that day's, not today's, and day and month names are in English.
  A journal day or a meeting is made without a value its property no longer takes, such as text under a property that holds a link now, and a message names it.
- **Journal template**: the template page new daily pages in the space copy, nesting included.
  A space has one: setting another page takes the place of the last.
  Set it from the page menu (*Set as journal template*) or Settings › General › *Journal template* — see [spaces.md](spaces.md).

## Graph

A force-directed graph of pages and the links between them.

- **Nodes** are pages; **edges** are `[[link]]` references.
- **Node size** grows with the page's links on screen, in and out; journal pages, once the filter lets them in, take a colour of their own; the selected node, else the page open in the active tab, is marked in the accent colour.
- **Layout**: a well-linked page pushes its neighbours further out than an unlinked one, and separate clusters stay close together instead of drifting apart.
  The layout takes the canvas's shape, tall on an upright phone and wide on a desktop window.
- **Filter bar** above the canvas: filter by tag, state, priority, presence of a due date, presence of a scheduled date, presence of backlinks, exclude templates, and exclude journal pages (pages titled `YYYY-MM-DD`).
  Filters stack as removable pills; there is no date-range or content-match filter.
  A space with no saved graph filters starts with *Exclude journal pages*; removing it is remembered per space.
  On a phone they are in a sheet behind a **Filters** button, as on Pages.
- **Local graph**: *Focus on this page* narrows the graph to the open page's 1- or 2-hop neighbourhood.
  Selecting a node re-centres the neighbourhood on it, so you can walk the graph hop by hop; nodes that stay keep their place, and *Back to "…"* returns to the page you started from.
  *Show in graph* in the page menu (palette: *Show this page in graph*, `Ctrl+Shift+G`) opens it from the page; mode and depth are remembered per space, and a page the filters hide says so.
  Coming back to the graph shows the layout and zoom as they were left, for the session.
- **Zoom / pan** with mouse / trackpad / touch.
  A fresh layout is fitted to the view as it appears, and again once it settles unless you have moved it; *Fit to view* (`0`) frames every node again.
- **Labels** stay the same size on screen at every zoom, with a halo in the background colour so they read over edges.
  The open page, the hovered, focused and selected nodes, and their neighbours are always labelled; other nodes are labelled once they are big enough on screen, so hubs come first and more appear as you zoom in, and a label that would overlap one already shown is hidden.
- **Select, then open**: a click or tap selects a node, which takes the accent, keeps its neighbourhood highlighted and shows its full title.
  A second click on the selected node opens it in place; Ctrl/Cmd-click or middle-click opens it in a background tab (on mobile, in place).
- **Keyboard**: Tab enters the graph; the arrow keys move to the nearest node in that direction on screen, and typing moves to the next node whose name starts with what was typed; the node moved to pans into view.
  Space selects, Enter opens, and Escape clears the selection; a screen reader announces the selected node.
- **Reduced motion**: the simulation honours `prefers-reduced-motion` and skips the layout animation.

## Settings

Tabbed configuration view.
On desktop the tabs sit in a vertical rail, bucketed into four groups, which stays in view while the panel scrolls, and the open section's name heads its panel.
A phone opens on the same groups as a list of sections; tapping one opens it, with its name and an arrow back to the list in the top bar, where Android's Back also goes.
*Find a setting*, above the sections, finds one by its name or by an everyday word for it ("dark" the theme, "backup" the daily snapshot).
Each result shows its section; Enter or a click opens that section, scrolls to the setting and tints it for a moment.
Settings are rows, with the label and one sentence on what changes for you on the left and the control on the right (stacked on a phone); an ⓘ holds what more there is to know.
A setting that does nothing on this device is not shown.

- **Workspace**
  - **General** — language, *Open on startup* (where the app left off, which is the default, or the journal on today as a day, the stream or the agenda), *Open on launch* (the space: last used or one space), launch at login and *Keep running when I close the window* (desktop); under *Journal*, week start, journal date format, the space's journal template, *Hide empty days in the stream* and day headers.
    The journal date format changes how journal pages are named everywhere a title is shown.
    The page is still stored and searched as `YYYY-MM-DD`, and a link already in a block's text keeps the title it was written with.
    *Keep running when I close the window* is off by default and set per device: closing the window then hides it, and reminders, Quick Capture and sync go on.
    An icon in the system tray opens the window, *Quick capture* or *Today*, and quits Agaric; the first time the window hides, a notification says so.
    Starting Agaric again also brings the window back, which is the way on a desktop that shows no tray icons, such as GNOME without an extension.
  - **Appearance** — theme (the palette's *Toggle theme* cycles it too), look, note text size, note typeface, zoom (desktop), animations, tooltip delay (desktop) and custom CSS (see [appearance.md](appearance.md)).
  - **Editor** — *Edit pages as* blocks or one page (see [editor.md](editor.md#page-mode)), *Show Markdown syntax around the cursor*, the `:` emoji picker, *Tab indents blocks* (with a keyboard), external images (always, ask each time, or never, with a list of allowed domains; a block being edited loads its images whatever the setting), link previews on hover (desktop).
  - **Keyboard** — the system-wide Quick Capture hotkey (desktop), then full shortcut customisation (see [keyboard.md](keyboard.md)); on a touch device it shows once a hardware keyboard has been used.
  - **Tasks & reminders** — *Remind me about due tasks* (off by default, per device) announces each open task once on its due date at the reminder time, in the app's language, while Agaric is running or minimised, and on Android while it is closed too; also a test notification, and on a phone the system's permission.
  - **Spaces** — create, rename, recolour or delete spaces (see [spaces.md](spaces.md)).
    The space switcher's *Manage spaces…* opens it.
  - **Properties** — the property definitions of the space picked in *Definitions in* (the active space by default); see [properties.md](properties.md#where-to-manage-definitions).
- **Integrations**
  - **Agent access** (not on Android) — one switch for the MCP socket, which shows its path and connections while it is on, and the agents, each with its token, mode and spaces.
    The agent activity feed, with its revert controls, is a separate card, shown whether or not access is on (see [agent-access.md](agent-access.md)).
  - **GitHub & GitLab** — the services whose links show an issue's or pull request's state (see [editor.md](editor.md#issue-and-pull-request-status)).
    GitHub needs a token, and a read-only one is enough: read access to your repositories, plus Projects for *Issue in progress*.
    GitLab takes gitlab.com or a self-hosted server, with a token, or without one for public projects only.
    A saved token shows the account it belongs to; *Disconnect* forgets GitHub's, and *Remove* forgets a GitLab server and its token.
    Tokens stay on the device that saved them and are never synced.
- **Data & sync**
  - **Sync & devices** — once a device is paired, a status card (state, last sync, paired devices) that shows status only; then pair / unpair / rename peers, *Sync all* and per-device *Sync now* (the way to retry), manual addresses, the internet fallback, and this device's ID (see [sync.md](sync.md)).
  - **Data** — import, export, the Markdown mirror (desktop), and the daily snapshot (see [import-export.md](import-export.md)).
- **Help**
  - **About** — the version with a copy button; *Shortcuts and syntax*, which opens the [*Quick reference*](keyboard.md) (*Writing guide*, the syntax alone, on a touch device with no keyboard), *Guides*, which opens [the guides](../guides/README.md) in the browser, *Report a bug*, debug mode, show the welcome again, update check.
    On Android, which does not update itself, Agaric looks once a day for a newer release, announces one with a toast whose button opens the releases page, and names it in this row.
    A copy a store or package manager installed (Microsoft Store, Snap, Google Play) has no update check: the row says updates come from there.
  - **App health** — one sentence, *Everything is up to date.* or how many changes are still being worked through, then the integrity check (see [Diagnostics and bug report](#diagnostics-and-bug-report)).
    *Details for a bug report*, closed at first, holds the counters: queue depths, work done since the app started, and the writes the sync engine missed.
    Those last two stay at zero; otherwise the sentence says that changes may not reach your other devices, and to run the check.
    A tap, click or Enter on a metric's name explains it.

Open a tab directly with `agaric://settings/<tab>`; the ids are `general`, `appearance`, `editor`, `keyboard`, `notifications`, `spaces`, `properties`, `agent`, `integrations`, `sync`, `data`, `help` (About) and `status` (App health).
Settings reopens on the last-used tab; a phone left on its section list opens there again.

## Diagnostics and bug report

*Report a bug* in Settings › About opens a bug-report dialog that shows the exact Markdown body before it is shared.
The dialog copies the body, opens a prefilled GitHub issue form, and with *Include diagnostic logs* saves a ZIP of the logs to attach.
*Redact file paths and device ID* is on by default.
If one panel fails, it alone is replaced by a card saying your data is safe, with *Retry* and *Report this crash*, which opens the same dialog, prefilled.

The **integrity check** in Settings › App health runs only when you press *Run check*.
It rebuilds the derived data from your notes and compares your notes with the sync engine's copy, then sorts what it finds into out-of-date caches (with *Rebuild caches*), records of attachment files and spaces that no rebuild rewrites, disagreements with the sync engine, and blocks with a non-standard id; *Copy for a bug report* copies the result, and *Copy these rows* in each group copies that group alone.
A bug report filed from Settings › About after a run, before you leave Settings, carries the result: keys only (ids, hashes, dates), never your text, because the issue is public.

A vault that will not open stops boot.
On desktop a native dialog links [the recovery steps](../TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open) and offers *Open data folder* and *Copy details*, which copies the version, the platform, the error and that link.
Android only logs the error.

## Page Editor

The view that opens when you navigate to a single page.
Not a sidebar entry — reached by clicking a page chip, the title in a list, a deep link, or by creating a new page.

- **Editable title** in the page header — rich rendering of inline `[[links]]` survives.
  The title and what is under it scroll away with the text.
  Until you are back at them the top bar has the page's icon and name (the last part of a path; the whole of it on hover), its bookmark and its ⋮, which then also has *Blocks* and *Page*; a click on the name goes back to the top.
  A canvas scrolls inside its own frame, so its title stays unless the window is too low for both.
- **Icon**: one emoji before the title, set with the page menu's *Set icon…* and changed by a click on it or with *Change icon…*; *Remove icon* takes it away.
  It stands before the page's name in lists too: bookmarks, tabs, Pages, Search, the palette, recent pages, the Agenda and the page headings of grouped results.
  A link to the page shows it as well, and so do the `[[` list, the way back to the page from a zoomed block, and the name a graph node shows on hover; a link to another space's page does not.
  It is not part of the name: sorting and search do not see it, a copied link and *Find in page* leave it out, and the note's Markdown stays the same.
  Like a bookmark, it syncs to your other devices.
- **Breadcrumb** for namespaced titles (e.g. `Projects › Website › Backlog`).
- **Aliases** below the title.
- **Tag row**: inline tag editor for page-level tags.
- **Properties**: a *Properties N* chip ends the tag row when the page has any, and opens the page's properties in a dialog (a bottom sheet on a phone); the menu's *Properties…* opens the same surface with or without any, which is how the first one is added.
- **Block tree**: the editor proper.
  See [editor.md](editor.md).
- **Outline**: a slide-out sheet, opened from the page menu, showing the page's heading hierarchy, each heading with its links, tags and block refs by title and its formatting rendered.
- **References** below the page's own content, after a rule: a section per property that holds the page, *Incoming links*, *Incoming mentions* and *Outgoing links*, then a muted *words · blocks · created* line; see [tags-and-links.md](tags-and-links.md#references).
- **Page menu** (⋮), its rows in separated groups: Add (Add alias, Add tag, Properties…, Set icon…); View (Open outline, Page history, Show in graph, Open in new tab); Template (Use as template, Set as journal template, Canvas); Edit (Undo last page action and Redo last page action, for [what changed on this visit](editor.md#pitfalls-to-know), Edit as Markdown — the page as one markdown buffer, in place of its blocks, see [editor.md](editor.md#edit-as-markdown) — and Move to space when there is another space; on a phone also Edit as page / Edit as blocks).
  Then *Export*, a submenu that opens in place on a desktop and drills in on a phone's menu sheet: Copy app link (the page's `agaric://page/<id>` link; see [agent-access.md](agent-access.md#agaric-deep-links)), Copy as Markdown, Save as Markdown file (see [import-export.md](import-export.md#per-page-export)) and Print… (not on Android; see [appearance.md](appearance.md)).
  Delete page sits alone at the bottom.
- **Zoom into a block** to focus on a sub-tree: breadcrumb at the top, click parts to zoom out; each zoom is a Back / Forward step ([Back and Forward](#back-and-forward)).
- **Image lightbox / PDF viewer**: opens for inline attachments.

## Tabs

A tab bar above the active view holds open pages (hidden on a touch phone and when a single tab is open; a narrow mouse window keeps it).
Each tab persists per space — switching spaces restores that space's tabs.
While another view covers the page, its tab lies back among the others with a dot before its name: a click there returns to it.
A click on a tab opens it, and a middle click closes it.
When the tabs are wider than the window, the strip scrolls to the tab you switch to.
Drag a tab to reorder it; the order is kept with the tabs, and the tab keys (open, close, reopen, switch, move) are in [keyboard.md](keyboard.md).
The caret left of the tabs opens a switcher listing every open tab under a filter field: typing narrows the list to the tabs whose title or full path contains the text, ignoring case; the arrow keys move through the matches, Enter opens one, Escape closes, and each row's × closes its tab.

A middle click on anything that opens a page opens it in a **background tab**, as a browser does, leaving the current view on screen: a `[[link]]` or `((ref))` in a block, a Pages row or tree entry, a bookmark, a recent page, a search result, a query's result in a list, a table or a board, a reference, an agenda or task row, a page link in a list, a graph node.
Right-click (long-press on touch) offers *Open in new tab* for the same; on a block's link it is the first row of the block menu.
A `Ctrl+click` (`Cmd+click` on macOS) opens a background tab too, on a `[[link]]` or `((ref))` in a block or in page mode, a query's result, a recent page, a graph node, and a page or a result in the command palette, where `Ctrl+Enter` does the same.
A `((ref))` or a block result opens its page on that block once its tab is brought forward.
Dragged into the editor, a bookmark or a recent page links its page there (see [tags-and-links.md](tags-and-links.md#block--page-links)).
A touch phone shows no tabs, so there none of these applies.
On desktop, `Alt+Enter` follows the link at the cursor ([keyboard.md](keyboard.md)).

## Focus mode

*Focus mode* in the palette, or `F11`, leaves only a page's title, tags and notes, in the middle of the window.
In the journal it works on Day, Week and Stream.
The sidebar, the top bar, the tabs, the recent pages, the formatting toolbar, the buttons beside the title and everything under the notes (tasks, sub-pages, references, page details, a tag's lists) go; the column of a day's tasks goes too, and a wide Week is the list, which holds the notes.
An open side pane stays, find in page floats over the notes, and the place in the text and the caret stay where they were.

`F11` again, also while you type, *Exit Focus mode* at the top right, or `Escape` once nothing nearer takes it ([keyboard.md](keyboard.md#global-navigation)) leave it, and so does `Ctrl+B`.
Links, Back / Forward and switching tabs keep it on; another view, such as Settings, turns it off, and so does a restart.

On a tablet the toolbar above the keyboard stays, and the system Back leaves Focus mode after it has closed what is open and zoomed out.
A phone layout does not offer it, and narrowing the window to one turns it off.

## Side pane

A `Shift+click` on a page link or block reference, in a block or in page mode, opens its page in a **side pane** beside the current view, which stays editable.
The block menu of a page link offers the same as *Open in side pane*, right after *Open in new tab*, so the keyboard reaches it too.
The pane holds one page: opening another replaces it.
Its text cannot be edited, but a task's checkbox there works, since it changes no text: ticking it completes the task, and the view moves with it.
Its page links and block references are inert; a tag chip opens its tag in the view, and a web link opens in the browser.
Its close button or Escape inside it closes it; dragging its left edge, or `←` / `→` on that edge, resizes it, except on a touch screen, where it keeps its width.
It closes when the space is switched, and coming back does not reopen it; it closes when its page is trashed or moved to another space, and it is not kept across a restart.
A phone layout has no side pane, and there the menu row is absent; with a mouse, `Shift+click` on a link opens its page in a tab behind instead.

## Recent pages strip

Below the top bar on desktop, a horizontal strip of the recently-opened pages in the active space.
The page on screen is not in it; in any other view the page you came from is.
A page opened in a background tab counts as opened once you see its tab, here, in the palette's recent pages and in *Last opened* alike.
Click to re-open; Ctrl/Cmd-click or middle-click opens it in a background tab.
The strip slides away as you scroll down and comes back as you scroll up, or at the top, without moving the text.
While the formatting bar or the bar for selected blocks stands above the text it stays away until you reach the top, and a list that scrolls in itself, as in Pages, does not move it.
It gives way to the tab bar, which lists the open pages itself: from the second tab on it is gone, and it returns when one tab is left.
A touch phone and Settings do not show it; on a phone the search sheet's all-pages list and the command palette offer the same recent pages.

## Back and Forward

Browser-style **Back** and **Forward** arrows sit in the header on every view except on a touch phone, where an open page has Back alone.
They step through the journal days, pages and views visited in the current space.
Zooming a page into a block, or back out, is a step too: Back returns to the zoom before it, Forward goes back in, and the zoom stays with the page in its tab, through a tab switch, a closed tab reopened and a restart.
A journal day's zoom is not a step; there the back gesture zooms out first.
`Ctrl+Alt+←` / `Ctrl+Alt+→` and the mouse's back and forward buttons do the same ([keyboard.md](keyboard.md)).
Android's back gesture, the phone's way back, closes an open dialog, menu or popup first, then walks the same history.
Going back to the Pages, Search or Templates view finds its search text as it was left, with its filter chips and results, until a restart.

## First run

On first launch a welcome dialog says what the app is for. *Start writing* goes to today's page; under it, *Look around an example page*, *Bring in my notes* and *Connect my other device*. Settings › About › *Show the welcome again* opens it again.
It comes back at each start until you have closed it; on Android a shortcut behind the app's icon puts it away for that start only, or, when it started the app, waits until you have closed it.
The example page, *Start here*, has one line for each thing it teaches: a block, a task, a task due today, a nested line, `/`, a link to the page *Ideas*, the tag `#example`, undo and deleting. Asked for again, the same page opens; lines missing at its end are added back, the rest is left as it is.
Closing it gives the caret back to the block that had it.
On a phone, or a tablet with no keyboard, a sheet tells the two block gestures (swipe a line, hold a line) once, after you leave the first line you write and nothing else is open. *Show the welcome again* brings it back too, after the next line.

## Explanations and button names

Across the app an explanation, a help legend or the reason a control is disabled opens from an ⓘ beside it on a tap, click or Enter, never only on hover.
So do what blocks an agenda task, from its link icon, and a footnote no block defines, from its number ([editor.md](editor.md#markdown-surface)).
A History entry's time swaps to the exact date and time on a tap or Enter.
A broken `[[link]]` chip, in a block being edited or not, explains itself on a tap, with *Remove* inside ([spaces.md](spaces.md#cross-space-links)).
A row's control that a mouse finds by hovering the row (the palette's Recent pages bookmark, a tag's or an attachment's actions) shows at rest on touch.

An icon-only button names itself on a touch press-and-hold, and names its shortcut only where there is a keyboard.
A finger's press on it acts on its release, never after a hold that showed the name.
A cut or shortened line shows its full text on hover, and no other native hover title remains.
