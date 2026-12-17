<!-- markdownlint-disable MD060 -->
# Views

Agaric has a fixed set of views, plus a **Page Editor** view that's reached by navigation.
The sidebar lists the daily ones — Journal, Agenda (the journal's agenda mode), Pages, Search, Tags — then the user's bookmarks, and at its foot Graph and Trash (with the trash count) above the Sync and Settings rows of its footer.
On a phone, upright or in landscape, the sidebar is a drawer that shows the same.
Templates is not in the sidebar: it opens from Settings › General.
Named buttons in the Pages header open Tags and Advanced Query (icons alone when the column is too narrow for the names, in a ⋮ menu on a phone); History opens from the *Open edit history* row in Settings › Data, or for one page from that page's kebab, and Status lives in the Settings › App health tab.
Every view is space-scoped — switching the active space refreshes what each shows.
See [spaces.md](spaces.md) for the partition model.

The **Journal** view (default landing) and the **Agenda** mode inside it have their own file: [journal-and-agenda.md](journal-and-agenda.md).

This file covers the other views and the page editor.

The list views (Pages, Search, Tags, Templates, Advanced Query, Trash and History) read in one capped, centred column (`max-w-list` in `src/index.css`, 960 px), their header with them, as a page reads in its narrower column.
The page editor, the journal and Settings read in the reading column (`max-w-reading`, 736 px), centred.
The journal's Month view and the Graph run full width.

Every view titles itself in its content, with its actions on the title row.
The desktop top bar names no view; a phone's header bar does.

## Search

Reachable via the sidebar Search icon or `Ctrl+Shift+F` (this is the find-across-pages view; `Ctrl+F` is the separate in-page find).
**[../SEARCH.md](../SEARCH.md) is the source of truth** for the full filter DSL, toggles, regex, and mobile behaviour — this is the view-level overview.

- **Full-text search** across every block in the active space, **debounced** as you type.
  **Press Enter** to commit immediately without waiting for the debounce.
  It matches the text as the editor shows it: escapes decoded, code as written, and a block reference by its target's first line.
  A term of one or two characters, such as `UI` or a two-character CJK word, is found by a scan of that text ([../SEARCH.md § Short terms](../SEARCH.md#short-terms)).
- **Inline filter DSL**: type structural filters straight into the input — `tag:#urgent`, `path:Journal/*`, `state:TODO`, `priority:1`, `due:this-week`, `scheduled:today`, `prop:key=value`, plus the `AND`/`OR`/`NOT` boolean operators.
  A query made only of filters still searches (returns matching blocks, most-recent first).
  **Filter-prefix autocomplete** suggests values as you type a recognised prefix.
  `OR` goes between filters too, and parentheses group them: `state:TODO (tag:#work OR tag:#home)` ([../SEARCH.md § OR between filters](../SEARCH.md#or-between-filters)).
- **Add filter builder**: a guided popover above the chip row adds the same filters without memorising the syntax.
  Every chip is a projection of the parsed query, so the query string stays canonical — copy-pasting a query reproduces every filter exactly.
- **Toggles** (right of the input): case-sensitive (`Aa`), whole-word (`Ab|`), and regex (`.*`).
  Preferences persist across windows in `localStorage`.
- **Filter chips**: *Page path (include)* and *Page path (exclude)* scope by page-title glob (`path:` / `not-path:`), several `path:` chips OR-combining; *Tag* chips AND-combine.
  Adding a chip, removing one, *Clear all* and the zero-results *Clear filters* re-run the search at once.
  **Alias resolution** surfaces a page's title from a typed alias.
- **Per-space history**: with the input empty, `↑` / `↓` recall the last 20 submitted queries (most-recent first), partitioned per space; `Delete` removes the recalled query from the history.
- **In-app help**: the `?` button in the toolbar opens a reference dialog (filter syntax, toggles, regex, boolean operators, tips).
- **CJK note**: full-text search does not currently tokenise CJK languages with word-boundary intelligence — substring matches still work, but whole word counts every CJK character as a letter, so it matches a CJK term only where a space or punctuation sets it apart.
- **Cursor pagination**: *Load more* fetches the next page.
  **Click a result** to navigate; the block scrolls into view and focuses.
- **Mobile**: touch devices reach search through a single Sheet (magnifying-glass, top-right) with *In this page* / *Across all pages* segments; the across-pages segment can escalate into this full find-across-pages view.

The in-page find bar (`Ctrl+F`) also replaces: its replace toggle or `Ctrl+H` shows **Replace** and **Replace all**, which rewrite the page's blocks as typing saves them, one `Ctrl+Z` taking back a Replace all; a match in a link, tag or block reference is left as it is ([../SEARCH.md § Replace](../SEARCH.md#replace)).
Replace works on the open page in block mode and in page mode alike.

The Search view replaces across pages: its replace toggle or `Ctrl+H` turns the results into a preview of the blocks that would change, each ticked, and **Replace in N blocks across M pages** writes the ticked ones in one step after a confirmation.
The toast's **Undo** takes the run back; a block that changed since the search is left alone ([../SEARCH.md § Replace across pages](../SEARCH.md#replace-across-pages)).
It finds literal text of any length, with the case and whole-word toggles.

## Pages

Browse every page in the active space.
The first row is search, then sort, saved views and a **New page** button.
Under 768 px wide, a phone included, the **New page** button is a ghost icon, so the capture button is the one filled create.
Search takes focus when you open the view with a mouse or trackpad, never on a touch screen, so a phone's keyboard does not cover the list.
While the search text names no page, the results start with a **Create page "…"** row that opens the New page dialog with that title.
A saved view keeps the list's sort and filters; like an Advanced Query saved view, it is a page of its space that syncs between devices and stays out of every page list, the `[[` picker, the graph and search, and a deleted one waits in the Trash.

- **Namespace tree**: pages are organised by `/`-delimited namespace, e.g. `Projects/Website/Backlog`.
  Folders show a count badge and a `+` button that creates a child page through the New page dialog.
- **Sort dropdown**: Alphabetical, Last opened, Created, Last edited, Most linked, Most content.
  Every sort orders all the pages in the space, not just the loaded ones.
  Alphabetical ignores accents and case (`Émile` sorts with E); Last edited counts an edit to any block on the page; Last opened is this device's own history, never synced.
- **Filter chips** narrow the list ([../PAGES.md](../PAGES.md)).
  A space starts with *Exclude journal pages*, which hides the `YYYY-MM-DD` pages until you remove it.
- **Virtualised list**: scrolls smoothly even with thousands of pages.
- **Multi-select** pages with `Ctrl/Shift+Click`; **batch delete** with confirmation.
- **Inline rename**: right-click → Rename, or click the page in the **PageEditor** and rename inline in the title.
  A title is unique within its space, in any case or Unicode form and ignoring spaces at its ends (`Foo`, `foo` and an NFD spelling are one name), and no page is titled with another page's alias there: renaming onto another page's title or alias is refused, creating a title (including via `[[name]]`) opens the page that holds it, and creating another page's alias is refused.
  Two devices can still each make the same title while apart; after they sync, one of them renames its newer page `Title (2)` ([Sync](sync.md#how-sync-runs)).
- **Bookmarks**: bookmarked pages appear in a separate flat list above the tree.
  A bookmark is stored on its page, so your bookmarks, and their order in the sidebar's Bookmarks list, sync to your other devices.
  Bookmarks reorder by dragging a row of the sidebar's list, or from the keyboard with Space, the arrow keys and Space again.

To create a new page: the *New Page* button in the sidebar or in the Pages header, `Ctrl+N`, the palette's *Create new page*, or the palette's *Create page "…"*, offered when its search matches nothing.
Each opens the **New page** dialog; the last fills in the search text.
As you type a title it lists up to five pages with a similar name (the same matching as the `[[` link picker, aliases included), each with an *Open* button.
When a page already has that title or alias, ignoring case, the dialog says so, *Open it* replaces *Create*, and Create is disabled.
Enter creates the page, which opens in the active tab; a blank title makes the first free `Untitled N`.
A namespace folder's `+` opens the dialog with the namespace filled in and shows the parent path.

## Tags

Browse every tag and the blocks that carry them.

- **Tag list**: all tags in the active space, nested by name, with usage counts and colour swatches.
- **Per-tag page**: clicking a tag opens its page, with its notes and what carries it — see [tags-and-links.md](tags-and-links.md#tags).
- **Boolean tag queries** live in Search: `tag:`, `under:`, `not-tag:` and `OR` — see [tags-and-links.md](tags-and-links.md#boolean-tag-queries).
- **Rename / recolour** a tag from its tag page header.

## Query (advanced query)

A dedicated builder for queries too complex for the search box.

- **Results first**: once a query has run, or a saved view is loaded, the view opens on its results under a one-line summary of the query (its conditions, full-text term, sort and grouping); *Edit query* unfolds the builder, the controls and the saved views.
  A new, empty query opens with them unfolded.
  On a phone each section's *Add* button sits under its rows, at the start of the column.
- **Nested boolean tree**: arbitrary AND / OR / NOT groups over filter leaves, composed visually.
  Template pages and their blocks are left out unless a filter asks for the `template` property.
  *Linked from* a page matches what any block on that page links to, its title included; *Links to* a page matches the blocks that link to the page itself.
- **Controls bar**: full-text term, sort, group-by (tag, page, state, block type, priority, a property key, or a date bucket — due / scheduled / created / last edited, by day, week, or month), summaries (count, sum, average, minimum, maximum).
- **Results pane**: flat with a global summary bar, or grouped with per-group headers, counts, and summary chips.
  A result is a row of the shared list, marked as a page, a journal page, a tag or a block, a task by its checkbox.
- **Board**: with the results grouped by state or by a select property that holds one value, *View › Board* lays them out as columns, wider than the list column: one per task state or per option, in the options' order, then the blocks with no value, then (when there are any) the ones whose value is not an option.
  A column shows its count and the summaries, loads more on its own, and keeps the query's sort; Tab moves between columns, the arrow keys within one, and Enter opens the card's page.
  A card's *Move to…* button, one more Tab from the card, lists the other columns: picking one sets the task state or the property (*No value* clears it) and leaves the card where the sort puts it in that column.
  Dragging a card onto another column does the same, with a mouse or, after a long press, a finger, so a swipe still scrolls; a drop on the card's own column or on *Other values* changes nothing, and the keyboard moves cards with the menu.
  The *Moved to …* toast offers Undo, and undo on the block's page takes the move back too.
  A card cannot be moved into *Other values*.
  A saved view remembers the layout.
- **Saved views** keep a query to load, rename or delete later.
  Each is a page of its space that syncs between devices and stays out of every page list, the `[[` picker, the graph and search; a deleted one waits in the Trash.

## Trash

Soft-deleted pages and blocks.
Deletes don't purge immediately — they land here.

- **Roots-only listing**: a deleted page and its blocks appear as a single entry with a child count.
  Restoring the root brings the whole tree back together.
- **Search** the trash with a debounced text input.
- **Restore** a single item, or multi-select and batch-restore.
- **Purge** a single item permanently (with confirmation), or batch-purge.
- **Restore All / Empty Trash** in the header for the nuclear options.
- Each row names the page the block was deleted from; a page in the Trash too is named and marked *(deleted)*.
- The sidebar's **Trash** item shows a count badge; large purges may trigger a "non-reversible" warning dialog before confirming.

## History

Global operation log — every edit Agaric has applied, in reverse chronological order.
Opened from Settings › Data › *Open edit history*.

- **Page history**: the page kebab's *Page history* opens the view scoped to that page.
  It names the page, lists and restores that page's operations only, leaves out the compaction card, and *Show all pages* goes back to the whole log.
- **Rows** name the operation in words (*Edit*, *Add tag*, …) with an icon per kind, and the device that made it: *This device*, or a synced op's paired-device name (its truncated id until it has one).
  An op an MCP agent wrote carries a badge with the agent's name.
  A property op shows the key and the value set (*Space → Work*), a page or space named by its title.
- **Remove old history** (the compaction card) sits collapsed at the top of the whole-log view and opens only when clicked.
- **Filter bar**: filter by op type.
  There is no user-vs-agent or date-range filter.
- **Purged blocks** keep their history: a purge is listed in the space its block was in, with the earlier operations of that block and of the blocks purged with it.
  Operations of a purge made before purges recorded this are listed in every space.
  A page's own history lists them too, for a block purged from that page; a purge made before purges recorded their page is left out of it.
  A purged block's operations cannot be reverted: reverting one is refused, and *Restore to here* skips them.
- **Multi-select** + **batch revert** — selecting a set of ops and pressing Enter reverts them all, newest first.
- **Diff toggle**: word-level diff for edits.
- **Restore to here**: every entry has a *"Restore to here"* button that reverts every op after that point.
  Use with care — it's a snapshot rollback.
- **Vim keys**: `j` / `k` for next / previous; `Home` / `End` for first / last; `PageDown` / `PageUp` to page.
- **Per-block history sheet**: from a block's toolbar → History — opens a sheet with only that block's edits.
- **Compaction**: ops older than 90 days are pruned automatically, in a daily background pass when the app is idle (`op_log_compact` in `src-tauri/src/maintenance.rs`).
  A card at the top of the whole log shows op-log stats and how many ops are eligible for compaction; *Compact* runs the same cleanup on demand.

## Templates

Pages tagged as templates.

- **Browse**: each template is a page; the row shows a preview of its first child block, rendered as text without its Markdown.
  Below the templates, the first two placeholders a template can use (`<% today %>`, `<% time %>`) and a count of the rest; the ⓘ beside them lists all of them, each with what it fills in.
- **Create** a template from the name field and its *Create template* button beside it; *Remove template status* on a row keeps the page.
- **Insert a template**: in any block, type `/template` → **TemplatePicker** → pick.
  The template's blocks land after the current block's last sibling, each with its task state, priority, dates and properties, all in one transaction: a failed insert lands nothing and says so, and one `Ctrl+Z` takes a whole insert back.
- **Toggle template status**: open the page → **PageHeaderMenu** kebab → *Toggle template*.
- **Journal template**: the template page new daily pages in the space copy, nesting included; it carries a *Journal template* badge.
  Set it from the page kebab (*Set as journal template*) or Settings › General › *Journal template* — see [spaces.md](spaces.md).

## Graph

A force-directed graph of pages and the links between them.

- **Nodes** are pages; **edges** are `[[link]]` references.
- **Node size** grows with the page's links on screen, in and out; journal pages, once the filter lets them in, take a colour of their own; the selected node, else the page open in the active tab, is marked in the accent colour.
  Edges are faint hairlines that stay one pixel wide at every zoom.
- **Layout**: a well-linked page pushes its neighbours further out than an unlinked one, and separate clusters stay close together instead of drifting apart.
  The layout takes the canvas's shape, tall on an upright phone and wide on a desktop window.
- **Filter bar** above the canvas: filter by tag, task status, priority, presence of a due date, presence of a scheduled date, presence of backlinks, exclude templates, and exclude journal pages (pages titled `YYYY-MM-DD`).
  Filters stack as removable pills; there is no date-range or content-match filter.
  A space with no saved graph filters starts with *Exclude journal pages*; removing it is remembered per space.
- **Local graph**: *Focus on this page* narrows the graph to the open page's 1- or 2-hop neighbourhood.
  Selecting a node re-centres the neighbourhood on it, so you can walk the graph hop by hop; nodes that stay keep their place, and *Back to "…"* returns to the page you started from.
  *Show in graph* in the page kebab (palette: *Show this page in graph*, `Ctrl+Shift+G`) opens it from the page; mode and depth are remembered per space, and a page the filters hide says so.
  Coming back to the graph shows the layout and zoom as they were left, for the session.
- **Zoom / pan** with mouse / trackpad / touch.
  A fresh layout is fitted to the view once it settles; *Fit to view* (`0`) frames every node again.
- **Labels** stay the same size on screen at every zoom, with a halo in the background colour so they read over edges.
  The open page, the hovered, focused and selected nodes, and their neighbours are always labelled; other nodes are labelled once they are big enough on screen, so hubs come first and more appear as you zoom in, and a label that would overlap one already shown is hidden.
  Labels are chosen again when the layout settles or a zoom ends.
- **Select, then open**: a click or tap selects a node, which takes the accent, keeps its neighbourhood highlighted and shows its full title.
  A second click on the selected node opens it in place; Ctrl/Cmd-click or middle-click opens it in a background tab (on mobile, in place).
- **Keyboard**: Tab enters the graph; the arrow keys move to the nearest node in that direction on screen, and typing moves to the next node whose name starts with what was typed; the node moved to pans into view.
  Space selects, Enter opens, and Escape clears the selection.
  The nodes are the options of a listbox, and a selection is announced.
- **Reduced motion**: the simulation honours `prefers-reduced-motion` and skips the layout animation.

## Status

Materializer metrics, in Settings › App health.
Useful for diagnosing slowness.

- **Materializer queue depth**: how far behind the read-side projection is (foreground and background queues).
- **Op counts**: total ops; ops dispatched.
- **Writes and cascades the sync engine missed**: changes saved to the database but not to the sync engine, which therefore never reach your other devices.
  Both stay at zero; anything else is worth an integrity check.
- Polls the backend periodically.
- A tap, click or Enter on a metric's label explains it.

Once a device is paired, the aggregated sync state (overall state, last successful sync, peer count) is the first card of Settings › Sync & devices.
It shows status only; to retry, use *Sync all* or a device's *Sync now* in the list below it.

## Settings

Tabbed configuration view.
On desktop the tabs sit in a vertical rail, bucketed into four groups, which stays in view while the panel scrolls; the title and the panel take the reading column on the journal's axis, the rail to their left.
A phone opens on the same groups as a list of sections; tapping one shows it under its title, with an arrow back to the list, where Android's Back also goes.
Each tab is named once, by the rail or the section title: panels carry no title of their own.
No capture button shows on Settings, whose switches it would cover.
Settings are rows, with the label and description on the left and the control on the right (stacked on a phone).

- **Workspace**
  - **General** — language, week start, journal date format, launch-at-login (desktop).
    The journal date format names a journal page wherever a list or picker shows its title (the `[[` picker, the Agenda, Search, references, History and Advanced Query), not in the journal alone; a page stays stored, searched and matched as `YYYY-MM-DD`, and a link chip in a block's text keeps that title, as the text holds it.
  - **Appearance** — theme (the palette's *Toggle theme* cycles it too), note text size, zoom (desktop), animations, tooltip delay and custom CSS (see [appearance.md](appearance.md)).
  - **Editor** — *Edit pages as* blocks or one page (see [editor.md](editor.md#page-mode)), the `:` emoji picker, *Tab indents blocks*, external images (the setting governs blocks as they render; while a block is being edited, the editor loads its external images whatever the setting), link previews on hover.
  - **Keyboard** — the system-wide Quick Capture hotkey (desktop), then full shortcut customisation (see [keyboard.md](keyboard.md)); on a touch device it shows once a hardware keyboard has been used.
  - **Tasks & reminders** (id `notifications`) — due-task reminders, written in the app's language, the reminder time, the OS permission and a test notification.
  - **Spaces** — the space this device opens in (*Open on launch*: last used or one space), and create, rename, recolour or delete spaces (see [spaces.md](spaces.md)).
    The SpaceSwitcher's *Manage spaces…* opens it.
  - **Properties** — the property definitions of the space picked in *Definitions in* (the active space by default); see [properties.md](properties.md#where-to-manage-definitions).
- **Integrations**
  - **Agent access** (not on phones and tablets) — one switch for the MCP socket, which shows its path and connections while it is on, and the agents, each with its token, mode and spaces.
    The activity feed with SessionRevertControls is a separate card, shown whether or not access is on (see [agent-access.md](agent-access.md)).
  - **GitHub & GitLab** (id `integrations`) — the services whose links show an issue's or pull request's state (see [editor.md](editor.md#issue-and-pull-request-status)).
    GitHub needs a token, and a read-only one is enough: read access to your repositories, plus Projects for *Issue in progress*.
    GitLab takes gitlab.com or a self-hosted server, with a token, or without one for public projects only.
    A saved token shows the account it belongs to; *Disconnect* forgets GitHub's, and *Remove* forgets a GitLab server and its token.
    Tokens stay on the device that saved them and are never synced.
- **Data & sync**
  - **Sync & devices** — the sync state once a device is paired, then pair / unpair / rename peers, *Sync all* and per-device *Sync now* (the way to retry), manual addresses, the internet fallback, and this device's ID (see [sync.md](sync.md)).
  - **Data** — import / export (see [import-export.md](import-export.md)), and *Open edit history*, which opens the History view.
- **Help**
  - **About** (id `help`) — *Report a bug*, debug mode, show the welcome tour again, update check.
    On Android, which does not update itself, Agaric looks once a day for a newer release, announces one with a toast whose button opens the releases page, and names it in this row.
    A copy a store or package manager installed (Microsoft Store, Snap, Google Play) has no update check: the row says updates come from there.
  - **App health** — the integrity check: *Run check* rebuilds every derived table from your notes, compares your notes with the sync engine's copy, and lists the rows that disagree.
    A bug report filed from Settings › About afterwards carries the result, until you leave Settings ([Diagnostics and bug report](#diagnostics-and-bug-report)).
    Materializer metrics follow it (see Status above).
    The tab's id is still `status`.

Tabs are deep-linkable via `?settings=<tab>` (parsed inside the Settings view itself, no router involved) and via `agaric://settings/<tab>`.
The last-used tab persists in `localStorage`; a phone left on its section list opens there again.

## Diagnostics and bug report

*Report a bug* in Settings › About opens a bug-report dialog that shows the exact Markdown body before it is shared.
The dialog copies the body, optionally saves a diagnostic ZIP, and opens a prefilled GitHub issue form.
The body carries the materializer's retry backlog, and the op log's table and index bytes with the rows and payload bytes per op type.

When the report is filed from Settings › About after a run of the **integrity check** in Settings › App health, the body also carries that run's reconciliation-oracle section.
The check rebuilds every derived table from the base tables and compares it, the `spaces` registry included.
It compares `blocks`, `attachments`, `block_tags`, `page_aliases`, `block_properties` and `property_definitions` with the Loro engine.
It reports divergence *keys* only — ids, hashes and dates, never the diverging values, because the issue is public.
The check runs only when you press Run, once the materializer has drained its queued work; the bug-report dialog never runs it.
Its result says in plain words which tables are out-of-date caches (rebuildable, with a **Rebuild caches** button), which rows disagree with the sync engine, and which blocks carry a non-standard id.
It shows one truncated rebuilt-versus-stored pair per table, on screen only.

A vault that will not open stops boot.
On desktop a native dialog links [the recovery steps](../TROUBLESHOOTING.md#8-agaric-failed-to-start-the-vault-will-not-open) and offers *Open data folder* and *Copy details*, which copies the version, the platform, the error and that link.
Android only logs the error.

Code: `src/components/dialogs/BugReportDialog.tsx`, `src/lib/bug-report.ts`, `src-tauri/src/reconciliation_oracle.rs`, `src-tauri/src/lib.rs` (`show_boot_failure_dialog`).

## Page Editor

The view that opens when you navigate to a single page.
Not a sidebar entry — reached by clicking a page chip, the title in a list, a deep link, or by creating a new page.

- **Editable title** in the page header — rich rendering of inline `[[links]]` survives.
- **Breadcrumb** for namespaced titles (e.g. `Projects › Website › Backlog`).
- **Alias section** below the title (managed via the **PageHeader**).
- **Tag row**: inline tag editor for page-level tags.
- **Properties**: a *Properties N* chip ends the tag row when the page has any, and opens the page's properties in a dialog (a bottom sheet on a phone); the kebab's *Properties…* opens the same surface with or without any, which is how the first one is added.
- **Block tree**: the editor proper.
  See [editor.md](editor.md).
- **Outline** (TOC): sheet slide-out, opened from the page kebab menu, showing the page's heading hierarchy, each heading with its links, tags and block refs by title and its formatting rendered.
- **References** below the page's own content, after a rule: *Incoming links*, *Incoming mentions* and *Outgoing links*, then a muted *words · blocks · created* line; see [tags-and-links.md](tags-and-links.md#references).
- **Page kebab menu (PageHeaderMenu)**, its rows in separated groups: Add (Add alias, Add tag, Properties…, Insert emoji); View (Open outline, Page history, Show in graph, Open in new tab); Template (Save as template, Set as journal template); Edit (Undo, Redo, Edit as page / Edit as blocks, Edit as Markdown — the page as one markdown buffer, in place of its blocks, see [editor.md](editor.md#edit-as-markdown) — and Move to space).
  Then *Export*, a submenu that opens in place on a desktop and drills in on a phone's menu sheet: Copy app link (the page's `agaric://page/<id>` link; see [agent-access.md](agent-access.md#agaric-deep-links)), Copy as Markdown, Save as Markdown file (see [import-export.md](import-export.md#per-page-export)) and Print… (not on Android; see [appearance.md](appearance.md)).
  Delete page sits alone at the bottom.
- **Zoom into a block** to focus on a sub-tree: breadcrumb at the top, click parts to zoom out; each zoom is a Back / Forward step ([Back and Forward](#back-and-forward)).
- **Image lightbox / PDF viewer**: opens for inline attachments.

## Tabs

A **TabBar** above the active view holds open pages (hidden on a touch phone and when a single tab is open; a narrow mouse window keeps it).
Each tab persists per space — switching spaces restores that space's tabs.
A click on a tab opens it, and a middle click closes it.
Dragging a tab moves it along the strip; from the keyboard, Space on a focused tab picks it up, `←` / `→` move it, Space drops it and Escape puts it back.
The order is kept with the tabs.
The caret left of the tabs opens a switcher listing every open tab under a filter field: typing narrows the list to the tabs whose title or full path contains the text, ignoring case; the arrow keys move through the matches, Enter opens one, Escape closes, and each row's × closes its tab.

A middle click on anything that opens a page opens it in a **background tab**, as a browser does, leaving the current view on screen: a `[[link]]` or `((ref))` in a block, a Pages row or tree entry, a bookmark, a recent page, a search result, a reference, an agenda or task row, a page link in a list, a graph node.
Right-click (long-press on touch) offers *Open in new tab* for the same; on a block's link it is the first row of the block menu.
A `Ctrl+click` (`Cmd+click` on macOS) opens a background tab too, on a `[[link]]` or `((ref))` in a block or in page mode, a recent page, a graph node, and a page or a result in the command palette, where `Ctrl+Enter` does the same.
A `((ref))` or a block result opens its page on that block once its tab is brought forward.
Dragged into the editor, a bookmark or a recent page links its page there (see [tags-and-links.md](tags-and-links.md#block--page-links)).
A touch phone shows no tabs, so there none of these applies.
On desktop, `Alt+Enter` follows the link at the cursor ([keyboard.md](keyboard.md)).

## Side pane

A `Shift+click` on a page link or block reference, in a block or in page mode, opens its page in a **side pane** beside the current view, which stays editable.
The block menu of a page link offers the same as *Open in side pane*, right after *Open in new tab*, so the keyboard reaches it too.
The pane holds one page: opening another replaces it.
Its text cannot be edited, but a task's checkbox there works, since it changes no text: ticking it steps the task, and the view moves with it.
Its page links and block references are inert; a tag chip opens its tag in the view, and a web link opens in the browser.
Its close button or Escape inside it closes it; dragging its left edge, or `←` / `→` on that edge, resizes it, except on a touch screen, where it keeps its width.
It closes when the space is switched, and coming back does not reopen it; it closes when its page is trashed or moved to another space, and it is not kept across a restart.
A phone layout has no side pane, and there the menu row is absent; with a mouse, `Shift+click` on a link opens its page in a tab behind instead.

Code: `src/hooks/useSidePane.tsx`, `src/components/layout/SidePane.tsx`, `src/components/pages/PageReader.tsx`

## Recent pages strip

Below the top bar on desktop, a horizontal strip of the recently-opened pages in the active space.
Click to re-open; Ctrl/Cmd-click or middle-click opens it in a background tab.
It gives way to the TabBar, which lists the open pages itself: from the second tab on it is gone, and it returns when one tab is left.
A touch phone and Settings do not show it; on a phone the search sheet's all-pages list and the command palette offer the same recent pages.

## Back and Forward

Browser-style **Back** and **Forward** arrows sit in the header on every view except on a touch phone.
They step through the journal days, pages and views visited in the current space.
Zooming a page into a block, or back out, is a step too: Back returns to the zoom before it, Forward goes back in, and the zoom stays with the page in its tab, through a tab switch, a closed tab reopened and a restart.
A journal day's zoom is not a step; there the back gesture zooms out first.
`Ctrl+Alt+←` / `Ctrl+Alt+→` and the mouse's back and forward buttons do the same ([keyboard.md](keyboard.md)).
Android's back gesture, the phone's way back, walks the same history.

Code: `src/stores/navigation-history.ts`

## Explanations and button names

Across the app an explanation, a help legend or the reason a control is disabled opens from an ⓘ beside it on a tap, click or Enter, never only on hover.
So do what blocks an agenda task, from its link icon, and a footnote no block defines, from its number ([editor.md](editor.md#markdown-surface)).
A History entry's time swaps to the exact date and time on a tap or Enter.
A broken `[[link]]` chip, in a block being edited or not, explains itself on a tap, with *Remove* inside ([spaces.md](spaces.md#cross-space-links)).
A row's control that a mouse finds by hovering the row (the palette's Recent pages bookmark, a tag's or an attachment's actions) shows at rest on touch.

An icon-only button names itself on a touch press-and-hold, and names its shortcut only where there is a keyboard.
A finger's press on it acts on its release, never after a hold that showed the name.
A cut or shortened line shows its full text on hover, and no other native hover title remains.
