<!-- markdownlint-disable MD060 -->
# Tags & Links

Agaric has four kinds of reference: **tags** (lightweight categorisation), **page / block links** (typed cross-references), **embeds** (a block's real content, shown live wherever it is embedded), and **inline query blocks** (live, filtered lists embedded in pages).
Tag chips, links and embeds point at their target's id, not its name, so renaming a target never breaks them.

## Tags

Tags are first-class: each tag has its own page, reached from the **Tags** view.

- **Inline insertion**: type `@` or `#` to open the tag picker.
  Pick a tag or *Create* one; *Create* comes last while a tag has a word that starts with the text, or initials that do (`#qn` for `quick-notes`), so `Enter` on a partial name takes that tag; otherwise it comes first, above the tags that only hold the letters.
  A query holding a space offers no *Create*, so `meet @ 5pm` or `@alice about it` stays text.
- **Typed tags**: `#project` followed by a space or punctuation (other than `-`, `_`, `/`) becomes the tag `project`, the existing one in any case, else a new one.
  `#[[multi word]]` takes the tag `multi word`, else makes `multi-word`.
  A `#name` still text when the block is saved becomes a tag then.
  As in Obsidian, a tag starts the text or follows whitespace and its name needs a non-digit, so `#42`, `a#b`, `(#tag)` and a `#` in code, a URL or a link stay text.
  `#` and a space at the start of a block still make a heading.
- **Tag chip**: a tag is one chip wherever it shows (a block's text, the page header, the Tags list), tinted in the tag's colour where it has one.
  Click it to open the tag's page; `Ctrl+click`, a middle click and `Shift+click` open it in a tab behind or the side pane, as on a [page link](#block--page-links).
- **Tagging a page**: in the page menu's *Add tag*, `Enter` takes the tag of the name you typed, else the first match, and creates the tag when nothing matches; on the name of a tag the page has it adds nothing.
- **Tagging several blocks**: *Tag* in the bar of selected blocks puts a tag on all of them without changing their text.
  Its last row, *Create*, makes the tag you typed when none has that name; *Add tag* for several pages in *Pages* is the same search.
  Search and the tag's page find them; the toast's *Undo* takes the tag off again.
- **A tag attached to a block** shows as a chip under the block's text, beside its dates and properties, in block and page mode; one the text already holds is not shown twice.
  Its × (or `Delete` on the ×) takes the tag off that block, with *Undo*. Where a block shows read-only (an embed, the side reader, under a tag's page) the chip only opens its tag; a canvas card does not show it.
  A tag the block only inherits stays in the page header.
- **Managing tags**: the field of the Tags view finds a tag as you type, in any case and without its accents, and offers *Create "#name"* while no tag has exactly that name.
  `Enter` opens the tag of the name you typed, else the first match, and creates the tag when nothing matches.
  The list sorts by name (*Alphabetical*) or by use (*Most used*), and keeps your choice on this device.
  A row opens its tag; its ⋮ recolours (*Set tag color*), renames (*Rename tag*) or deletes (*Delete tag*) it, and so does a right-click on the row, or a hold on touch, which offers *Open in new tab* too, as a middle click does.
  A deleted tag goes to the Trash, with *Undo*: it comes off its blocks, shows struck through where it is written in their text, and is back on all of them once restored.
  It is not restored while another tag has its name.
- **A tag's page** has, from the top, the tag's notes, what the tag is on, *Search everything under #tag*, and **Fields and bulk edit**.
- **Notes on a tag**: *Add notes about this tag*, under the title, starts them.
  The notes are an ordinary page titled `Tag/<name>` (`Tag/projects/web` for the tag `projects/web`), listed and searched like any page; opened by itself it links back with **Notes of the tag #tag**.
  A page already titled that way becomes the tag's notes when the tag exists.
- **`Tag/` titles belong to tags**: creating a page titled `Tag/…` (in any case), or renaming a page to such a title, is refused with a hint to create the tag instead, and so is renaming a tag's notes out of `Tag/`.
  A page titled just `Tag` is ordinary.
  Deleting a tag leaves its notes as an ordinary page.
- **`[[Tag/x]]` makes the tag `x`** (and its notes page) when no such page exists, however the link is written: typed, picked, pasted, written by an agent or imported.
  `[[Tag/a/b]]` makes `a/b`, nested under `a`.
  A name with spaces is dashed (`[[Tag/deep work]]` makes `deep-work`), and you are told.
  Logseq tag pages import the same way ([import-export.md](import-export.md#import-settings--data)).
- **Properties for tagged blocks**: *Fields and bulk edit* on a tag's page names the properties its blocks should have, like Logseq's classes.
  The section is closed at first and then stays as you leave it, on every tag's page of this device.
  Add a property of the space, or create one there, and it shows as a removable chip with its *Default* beside it; each change offers Undo.
  Every block tagged directly with the tag then shows each listed key it lacks as an empty row, under a *From #tag* heading, in the property drawer and the page's Properties table.
  A page with the tag shows the listed properties it has a value for under its title, as the chips a block has; a click on one opens the page's Properties.
  Nothing is written until you fill a row, and the caret then goes to the next one; its × hides it for now.
  A nested tag (`book/novel`) also offers the keys its parents (`book`) list.
  Blocks that only inherit the tag, blocks in the Trash, template pages, saved views and query blocks are offered nothing.
  The list, its defaults and the tag whose pages each key takes travel in a space export ([import-export.md](import-export.md#export-as-zip-settings--data)).
  Renaming a property or merging it into another changes every tag that lists it, defaults, the tag it takes pages from and how the table shows it included, and the message's Undo takes all of it back; in History the tags are entries of their own. A tag that listed both keeps the default, and the column with its sort, of the one merged into; its filters by either stay.
- **A default for tagged blocks**: beside each key, set the value a block gets when it gets the tag and has none under the key, for example `stage: draft`.
  It is written as an ordinary value, however the tag is given: typed as `#book`, picked, by a bulk edit, pasted, captured, read back from a mirrored file or by an agent.
  One Undo takes back the tag and the value.
  A date can be *Day tagged*, the day the block gets the tag; properties that hold pages or several values take no default.
  A nested tag gives its own defaults first, then its parents'.
  A value the block holds stays, blocks already tagged stay as they are (*Set on tagged blocks* is for those), and nothing is written by sync, import, duplicating, on template pages, on a query block or on a block that only inherits the tag.
  Nor by a restore from the Trash, by splitting or joining a block that has the tag, or for text recovered after a crash.
  Restoring an older text from a block's History is an edit: a tag it brings back gives its defaults, and the message's Undo takes both back.
  A default that no longer fits its property, such as a removed option, is left out.
  A bulk change that would be more changes, defaults included, than one Undo takes back is refused whole: tag fewer blocks at a time.
  When you tag one block on two devices while they are apart, the later write of the key stands, so a default can replace a value typed on the other device.
- **The pages a property takes**: beside a key that holds pages, pick the tag whose pages it is for, for example *#person* for `author`.
  Every picker of that property then lists the pages tagged `#person` first, or with a tag nested under it, and every other page below, which can still be chosen.
  Typing a name no page has offers *Create new page "…" tagged #person*.
  The choice belongs to the property, so it is the same on each tag that lists it; *Any page* takes it away.
- **Set on tagged blocks**: the same section sets one of the tag's keys on every block tagged with it.
  Pick the key (not a page reference or a key holding several values) and a value, optionally with *Also blocks tagged with nested tags* and *Overwrite existing values* (off: only blocks without the key get it).
  The confirmation counts the blocks that will change; if they changed since, it shows new counts and asks again.
  One toast Undo takes every block back.
  The value must fit the key's type, the Trash, template pages, tasks on the journal template, saved views and query blocks are left alone, and a change to more blocks than one Undo can take back is refused.
- **What a tag is on**: the tag page lists, in two panels, the pages and the blocks tagged with it directly, attached or written inline; without blocks there is no block panel.
  A block under a tagged page or block only inherits the tag and is not listed.
  Blocks are grouped by page, newest first, and each expands to show its children.
  A task among them shows its checkbox, priority and dates, which [change there](journal-and-agenda.md#task-rows).
  A tag on nothing says in one line how to use it.
  **New**, below the pages, makes a page with the title you type and the tag; `Enter` makes it and leaves the field empty for the next one, `Escape` empties it.
  A page that has the title already gets the tag instead, with Undo.
  **Search everything under #tag** opens Search on `under:#tag`, which also finds blocks that inherit the tag or carry a tag nested under it.
- **The table of a tag**: a tag with *Properties for tagged blocks*, its own or those of the tags it nests under (`book` for `book/novel`), shows a table in place of those panels.
  Its columns are the title and those properties, the tag's own first; its rows are the tagged pages, and the tagged blocks that hold a value in one of them, with the page each is on.
  The other tagged blocks stay in a list below it, *Also tagged*: a to-do that only mentions `#book` is not a book.
  A block moves up once it holds a value and down once it holds none, when the cell being edited has closed.
  A title opens the page or the block, a task has its checkbox before the title, a value is edited in its cell as in [a query's table](#inline-query-blocks), and the `+` after the headings adds a property to the tag.
  In a wide window the table takes the room beside the page's column, and the title stays in view while you scroll sideways.
  The newest come first until a heading sorts, which the tag keeps, as [a query's table](#inline-query-blocks) sorts.
  Its headings also filter by a column, and move and hide columns, as there, and the columns button after the `+` brings a hidden one back; the tag keeps all of it, and still offers a hidden property to its blocks.
  **Include nested tags**, on a tag that others nest under, also lists what carries `book/novel` on the page of `book`; it is off until you turn it on, and the tag keeps that too.
  The menu of a page's title (a right click, or a hold on touch) also has *Remove #book*, while nested tags are off, and *Delete*, both with Undo.
  A page made with **New**, the table's last row, stands right above it until you sort, filter or open the tag again.
- **Nested tags**: `/` in a tag name nests it.
  `projects/website` is under `projects`, as in Obsidian: a tag filter on `projects` (in Search, a query block, the query builder or the Pages view) also matches `projects/website` and deeper, in any case, and there is no way to ask for `projects` alone.
  The Tags view indents a tag under its parent; a parent that is not itself a tag shows as a plain row.
  While you search the list, or sort it by use, it is flat and shows whole names.
  The hierarchy comes from the names alone: renaming a tag moves it, and tagging a block `projects/website` does not attach `projects`.
  A tag's own page lists only what carries that exact tag, unless its table includes nested tags (above).
- **Tag colour** is stored on the tag, so it syncs to your other devices, survives a reinstall, and travels in a space export.
- **Usage count**: the Tags view shows how many pages and blocks carry each tag, the rows its page lists (template pages are not counted).
- **Rename**: *Rename tag* in the ⋮ of its row in the Tags view, the title on the tag's page, or its notes page renamed within `Tag/` (`Tag/old` to `Tag/new`).
  Every chip shows the new name at once.
  The tag and its notes rename together, so one Undo puts both back.
  When tags are nested under it, a question offers to rename them too, with their notes; *Only this tag* leaves them.
  It works as for [pages](pages.md); a nested tag with a space in its name keeps it.
  A name another page or tag already holds is refused.
- **No spaces in a new name**: `#tag` ends at a space, so every *Create* row offers the name with dashes (`deep-work` for `deep work`), and a rename to a name with a space is refused with a hint to use `-`.
  An imported or pasted `#[[multi word]]` naming no tag becomes `multi-word`, with a warning.
  An existing tag whose name holds a space keeps working through `#[[…]]` until it is renamed.

## Boolean tag queries

Blocks are filtered by tag in **Search** (and in a `{{query …}}` block, which reads the same syntax; [SEARCH.md](../SEARCH.md#token-vocabulary)):

- `tag:#a tag:#b` — blocks carrying both tags
- `tag:#a OR tag:#b` — blocks carrying either; parentheses group (`state:TODO (tag:#a OR tag:#b)`)
- `not-tag:#a` — blocks without that tag; `tag:#a not-tag:#b` keeps the blocks tagged `a` and not `b`
- Each matches the tag or a tag nested under it, attached to the block or typed in its text: `not-tag:#projects` also drops a block tagged `projects/website`.
  A query block does not carry the tag it looks for, though the tag's page and its count include the block.

Where a tag is picked from a filter's list (*Add filter* in Search and Pages, the agenda, the graph, a page's backlinks, the query builder) or suggested after `tag:`, `under:#` or `not-tag:` in the search box, typing finds it by any part of its name: `web` finds `projects/website`, after the tags that start with `web`.
A picker shows 50 tags and says when there are more; the search box suggests 20.

**`under:#tag`** widens a search to blocks nested under a tagged block: a tag on a block applies to every block beneath it, however deep, so a tag on a page's first block matches the entire page.
Only tags added to a block are inherited, not a tag chip in a block's text.
Inheritance and nesting combine: a block under one tagged `projects/website` is found by `under:#projects`.
`not-tag:` is never widened: beside `under:` it still drops only the blocks that carry the tag themselves.
The page header shows inherited tags as dashed, italic chips, which open the tag as its own chips do; a `tag:` search does not match them, `under:` does.

## Block & page links

- **Insert a page link**: type `[[` to open the page picker, and pick a page or paste a title.
  `Ctrl+O` and `[[` while you edit a block do the same from the quick switcher: `Enter` puts the link where the caret was, or at the end of the block when leaving it took that text out (a second paragraph, a `key:: value` line).
- **Drag a page in**: on desktop, drag a bookmark or a recent page from the sidebar into the editor to link it: in page mode and *Edit as Markdown* where it is dropped, in block mode at the end of the block.
- **Page chip**: a link renders as a chip with the target's title; click it to open the page in the active tab.
  `[[Page|label]]` shows `label` instead of the title and still follows renames; `Ctrl+K` on a selected chip edits the label; a selected tag or block reference has none, and the key does nothing there.
- **Follow a link from the keyboard or into another tab**: `Alt+Enter` with the cursor on or beside a page link or block reference follows it (rebind it in Settings → Keyboard).
  On desktop, `Ctrl+click` (`Cmd+click` on macOS) or a middle click opens the target in a background tab, and `Shift+click` opens its page in the [side pane](moving-around.md#side-pane).
- **Link to a heading**: type `#` after the page's name in the page picker (`[[Page#`) and it lists that page's headings, then the page itself; more letters narrow them, and a pick makes a block reference to the heading, which follows it when it is renamed or moved.
  `[[#` lists the headings of the page you are on.
  It works the same in blocks, in page mode, in a canvas card and in *Edit as Markdown*.
- **Insert a block reference**: type `((` to open the block picker and pick the block, or paste one copied with the block menu's *Copy link* (*Copy block link* beside a page link), on its own, inside a sentence, or after a `((` or `[[` you already typed.
  A whole `((id))` typed by hand becomes the reference too.
- **Typed anchors**: `[[Page#Heading]]` or `[[Page#^id]]` (typed, or picked after typing `[[Page#Heading`) makes a block reference to the first block of that page whose first line is that heading (case and spacing aside), or to the block of that id.
  `[[#Heading]]` names a block of the current page.
  When no block matches, the link goes to the page, and `[[#Heading]]` stays text.
  An Obsidian `^name` anchor never matches, since import drops those markers.
- **Block reference**: renders as a one-line chip with the first line of the target block, its formatting left out and the pages, tags and blocks it links by name.
  It shows no children and no live content; to show a block's content on another page, use an **embed** (below).
- **Peek a block reference**: hover a `((…))` chip for a moment, or focus it and press **Alt + ↓**, and a popover shows the target's full content, a *space › page* breadcrumb, its reference count, and **Open** / **Copy reference**; it stays while the pointer is in it.
  The pointer can move into it, and **Escape** closes it and returns focus to the chip.
  A target in the Trash says so instead, and one deleted for good or in another space says that; a chip to a deleted block is struck through, in the text you write too.
  On a phone, a long press on the chip opens the same content as a bottom sheet, and a tap still follows the chip; other touch devices keep the chip's tooltip.
- **Reference count**: a block that a `((ref))` or a block embed points at shows how many blocks on other pages do, beside its chips (in page mode, on the block you are in or pointing at; on touch, always).
  Activating it zooms into the block, where its incoming links are listed.
  Page links are counted in the Incoming links header instead.
- **Preview a page link**: hold **Ctrl** (**Cmd** on macOS) while hovering a `[[…]]` chip, and a popover shows the page's title and first few top-level blocks, with **Open**, like Obsidian's page preview.
  A plain hover opens nothing; there is no keyboard chord and no touch version.
- **Aliases**: *Add alias* in the page's *Page actions* menu (⋮) gives a page other names, shown under its title as *Also known as:*.
  Typing an alias in the page picker finds the page, and the result shows the alias.
  *Done* adds the one you are typing too; `Esc` drops it.
  An alias another page already holds, or that is another page's title in the space (in any case), is refused; the page's own title, and an alias it has already, are not added, and a line under the field says so.

## Embeds

An **embed** shows a block's real content in another place, kept live: one source of truth, rendered in many places.
Where a `((block reference))` shows a title chip, an embed renders the target block **and its whole subtree** in a bordered container.

- **Insert**: `/embed`, or type `{{embed`, then search blocks and pages in one list; the block becomes `{{embed ((id))}}`.
  Obsidian's `![[Name]]` (or `![[Name#Heading]]`) as a whole block embeds that page (or that block), typed, pasted or imported, creating the page when none has that name; typing `![[` in an empty block opens the page picker.
  Among other text, `![[` makes a link.
- **A block embed** renders the target block and every descendant.
  **A page embed** renders that page's top-level blocks under its title.
- **The whole block becomes the embed.**
  Like `{{query …}}`, the token has to be the block's entire content; a mention of the syntax mid-sentence stays text.
- **Header strip**: reads *Embedded from {page}*, with an **Edit this embed in place** toggle, a collapse chevron and an **Open source** control, which opens in a tab behind or the side pane as a [page link](#block--page-links) does.
  The container is one tab stop (**Enter** opens the source, **Space** collapses); the edit toggle is the only control inside it with its own tab stop.
- **Editing in place**: the toggle unlocks this one embed.
  The strip reads *Editing {page}*, and the caret lands on the first row.
  Edits go to the block on the page that owns it, and every other view of that block updates.
  The unlock is never saved: a reload, another view of the same source, or another embed of the same block all start locked.
  Clicking away, or the toggle again, locks it.
- **Text edits only while unlocked.**
  Splitting (Enter), merging (Backspace at a row's start), indenting (Tab) and moving blocks do nothing inside an embed, since the change would be invisible on the page that holds the block.
  The strip says so while unlocked; **Open source** is where you restructure.
- **Escape leaves, and keeps your edit.**
  It relocks the embed and focuses the container, from where Tab continues through the page.
  With a `/`, `[[`, `#` or `::` menu open, Escape closes the menu first.
- **A failed load** says *Couldn't load the embedded content*, with **Retry**; *Source unavailable* means the block is gone or in another space.
- **Indentation starts over inside the container**: the embedded block sits at its left edge and its descendants indent from there, whatever their depth on the source page.
- **Rows draw what the block's own row draws**: a task's checkbox, a list marker, and the priority, date and property chips.
  The checkbox works without unlocking: it ticks the task on the page that owns it.
- **Live**: editing the source updates every embed of it, including on a page open in another tab.
- **Backlinks**: an embed counts as an incoming link (a block embed under *Block refs*, a page embed under *Page links*).
  Its row there shows a small icon and the target's name, not the `{{embed …}}` it is written as.
- **Degraded targets**: the container never silently disappears.
  A target in the Trash shows *Source deleted* and *Restore from Trash*, which opens the Trash; a purged target, or one in another space, shows a broken chip that does not navigate.
  Moving the target changes nothing.
- **Cycles and depth**: A embedding B embedding A shows an *Already shown above* stub where the loop closes, with a route to the source.
  A chain stops at three levels with a *Nested too deep* stub.

### Current limitations

- **No restructuring in place**: only a row's text is editable, and its list or task state by typing their marker, inside an embed; use **Open source** for anything else, as the message says when you pick a slash command there.
- **Arrow keys do not enter an embed**: Down from the row above lands on the row below it.
  The edit toggle gets you in, and a click moves between rows.
- **Collapse applies to the whole container**, not to branches inside it, and never touches the source page's own collapsed state.
- Only the first 32 rows of an embed render; the rest are one click away in the source.
- **Attachments do not show in embedded rows**, and an embedded row's priority, date and property chips are read-only.

## Cross-space links

A link whose target is in a different space, or was deleted, **does not navigate**: it renders as a broken-link chip whose popover explains it and offers *Remove link* ([spaces.md](spaces.md#cross-space-links)).
To follow a target in another space, **switch space** first.

## References

Under a page's own content (its blocks, *Add block*, a date page's *Tasks* and *Completed* panels, its child pages), a **References** label heads its collapsible sections.
Each header gives its count; a section with nothing to show is hidden, and with all of them hidden the label goes too.
The page's last line, below them, is a muted *words · blocks · created* line.

- **#book · Author**: what holds this page under a property, newest first, a section per property, headed by the tags that list it.
  A person's page lists the books with that person as `author`, each row opening where it is; one is written by setting the property, there or in the tag's table, never here.
- **Incoming links**: every block that links to this page.
  `Ctrl+click` or a middle click on a row opens its page in a tab behind, `Shift+click` in the side pane.
  Zoom into a block and the section lists what links to *that block* instead.
  A row shows two lines of its block.
  In it, the chip naming the target is outlined, so a block that links several things shows which link earned its place.
  Open by default; it stays visible while a filter or link kind is set, so you can clear it.
  The journal's day view shows it too.
- **Incoming mentions**: every block that mentions this page's title or aliases as plain text, each with *Link it*, which links the mention and keeps your words as the link's text.
  Collapsed by default.
- **Outgoing links**: what this page's blocks link to, grouped by the page each target is on, each row naming the linking block and jumping to it.
  It has the same link kind toggle as Incoming links, and no sort or filter.
  A target in the Trash, purged or in another space is listed under *Unresolved*.
  Collapsed by default; its count ends in `+` while more are left to load.
  The journal's day view shows it too.
  Outgoing mentions are not listed.

### Filter dimensions

Incoming links and Incoming mentions each have an *Add filter* menu, with their own filters.
It shows from six references up, with the sort and the link kind, or while one of them is set; below that there is only the list.

| Filter | What it does |
| --- | --- |
| Source page | *is* a page shows only the references written on it, *is not* hides them (Incoming links only) |
| Block type | Content, page or tag blocks |
| State / Priority | A task state, a priority, or none |
| Contains | Text in the block |
| Property | A property from the space's list, compared to a value of its type (a page property has no comparison), or whether the block has it |
| Created date | Created after one date, before another, or between the two ([typed words](journal-and-agenda.md#inline-date-editing) work, as in every date filter) |
| Has tag / Tag prefix | One tag, or the tags whose names start with some text |

The filter pills combine; *Clear all* removes them.

**Sort** orders the references within each source page; the pages themselves stay alphabetical.
The picker offers Created (the default, oldest first), Due date, Scheduled, Priority and Completed, then your own number, date and select properties (select sorts A to Z by option text).
Text, URL, reference and checkbox properties, properties holding several values, and the keys the app keeps for itself are not offered.
The arrow button beside it reverses the direction; references with no value stay last either way.

Incoming links and Outgoing links also carry a **link kind** toggle from six links up, All / Page links (`[[…]]`) / Block refs (`((…))`), which scopes the whole section, header count included.

## Inline query blocks

An `{{query …}}` block shows a live, filtered list inside any page.
`/query`, typing `{{`, or the toolbar's *Insert query* (in *Edit as Markdown* too) opens the *Build query* dialog to compose it; the list updates whenever the underlying data changes.
A saved query of the [Advanced Query](query.md) view becomes such a block with *Copy as query block* in its menu.
The query fills an empty block, or replaces the query a block already is; from a block with text, which keeps it, the query goes into a new block below, and a folded heading unfolds to show it.
Results load more on demand, under the count of those shown and of all ("50 of 73"), and stay in the active space.
A press on a result opens it, in a background tab with a middle click or `Ctrl` + click and in the side pane with `Shift` + click, as [in Advanced query](query.md).
A press on the block's header, where the query stands, edits its text; the chevron folds the results, which stay folded on this device, and the pencil is *Edit query*.
A heading of a table sorts the whole result by its column, up, then down, then not at all; `Shift` + click or `Shift` + `Enter` adds a column, which orders the rows the others leave level.
Numbers go by size, dates by time, options in the order of the property, a page by its title, text without regard to case; a row without a value is last either way.
A heading dragged with the mouse, or held and dragged on a touch screen, moves its column to where a line shows; the first column stays first.
A heading's menu sorts, moves its column left or right and hides it, out of the sort too: the arrow in the heading or a right click opens it, and on a touch screen a tap on the heading.
Its *Filter…* asks what fits the column: a text contains, is or starts with something; a number compares or lies between two; a date is on, before, after or between days, or in a named stretch such as *this week*; a select, a state or a priority is any or none of the options picked; a checkbox is checked or not; a page is or is not the one picked; and any column has a value or is empty.
A text *is* another, or *is not*, whatever the case of its letters, as *contains* reads them: `école` finds *École*, but `ecole` does not; the options of a select are told apart by case.
*None of*, *is not*, *≠* and *is not checked* also keep the rows with no value, and several values match when one of them does.
Each filter stands as a chip above the table: a press on it changes it in the same form, its × takes it away, and a row has to pass them all, over the whole result.
The sort and the filters are saved in the block, as its columns are.
An older text query that compares a priority or a state with anything but `=` has headings that do not sort or filter.

The dialog's *Simple* tab writes one of three queries: **Tag** (blocks with the tag picked from the space's list, or one nested under it), **Property** (a property picked from the space's list, compared to a value, which its type picks or types) or **Incoming links** (blocks linking to a page, picked by searching the space's pages by title).
Its *Advanced* tab combines conditions in groups of *All* and *Any*.
Wherever the dialog asks for a page, *This page* comes first: the page the block is on.
A date condition there can also be *in* a named stretch, such as *this week*, which is read anew each time the query runs.
A filter the search syntax cannot express (a value that holds a `"`, or two *State* conditions under *All*) is saved in a coded form, and the dialog says so; a block already saved in that form goes on working.

A query can also be typed in the search box's [filter syntax](../SEARCH.md#filter-syntax), with the same tokens, `OR`, `NOT` and parentheses: `{{query state:TODO (tag:#work OR tag:#home)}}`.
A filter can also be on another block: `state:TODO on-page:(tag:#client)` lists the open tasks on pages tagged `#client` ([Filters on another block](../SEARCH.md#filters-on-another-block)); the *Advanced* tab has it as *On a page that…*, beside the same for a page the block links to, is linked from or names in a property.
`this-page` is the page the block is on, so one [template](templates.md) can serve every client: `state:TODO prop:client=this-page` ([This page](../SEARCH.md#this-page)).
Other words are searched as text, and a relative date (`due:this-week`, `edited:7d`, `prop:review<=today`) is read when the query runs.
A page named in `[[…]]` may show the query block among its incoming links.
The block keeps the text as typed, so it syncs, exports and shows in *Edit as Markdown* as written.
`table:true` shows the results as a table; one wider than its column scrolls sideways in its own box, its first column staying in view; a long title there ends in "…", and with room takes a second line first.
While you type, the block shows its text; once you leave it, the query runs.
A token it cannot read (a misspelt state, a half-typed date, a tag or page the space does not have) shows as an error that names it, with *Edit query*, and so does a query in the coded form that is refused; a query that failed for another reason has *Retry*.
A block that looks for words never finds itself or another query block.
*Edit query* opens a typed query in the dialog only when the dialog has a control for every part of it (not free text, `under:`, a range of property values, a relative date the form does not list, such as `edited:7d`, or an `edited:` date); otherwise it is edited as text in the block.
The *Simple* tab's keyed form (`type:tag expr:work`, `property:…`) also still runs, with a `type:` query said in words over its results; in it `tag:work`, without `#`, lists blocks whose tags start with `work`, and a property's name may hold letters of any alphabet, digits, `_` and `-` (`property:due-date=2026-11-14`).

A table takes its columns from what the loaded rows hold, until you move or hide one, or pick them with the columns button beside the edit button: it shows, hides and orders them (one hidden and shown again is back in its place while the table is open), and the choice is saved in the block, so it syncs and survives export.
*Columns from the results* goes back to the automatic columns.
*State*, *Priority*, *Due date* and *Scheduled* are left out while no loaded row has one, and the button still offers them; a column whose last value you just removed stays until the page is opened again.
Content comes first and the page last either way, with no page column when every row is a page itself.
A task's [checkbox](editor.md#markdown-surface) stands before its text, in a list and in a table, and ticks it there.
In a list its priority and dates stand after the text and [change there](journal-and-agenda.md#task-rows) too.

A table writes a date in short, "Feb 14", with its year when that is not this one, and a priority as *P1*.
Numbers stand at the right of their column.
Its cells edit their block.
A click anywhere in a property or task-state cell (or `Enter` on it) opens the same editor the page's Properties table uses; a pick or `Enter` writes it, an emptied value removes it, and `Escape` cancels.
A checkbox property is a checkbox in its cell: a click or `Space` ticks it, with no editor to open.
The field fills the cell and the table keeps its place around it; several values, or a date with a time, open over the table, on a phone as a sheet.
A toast offers Undo, and `Ctrl+Z` takes the change back too.
A middle click or `Ctrl` + click on a cell that holds a web address or one page follows it, and `Shift` + click opens the page in the side pane.
The content and page cells stay links, and keys the app keeps for itself are shown, not edited.

## Pitfalls to know

- **Two same-named tags from two devices merge.**
  A tag name is unique within its space, in any case.
  Two devices that each create `#project` while apart merge them into the older tag after they sync; in rare cases both stay ([Sync](sync.md#how-sync-runs)).
- **Incoming mentions match the title's (or an alias's) words, in any case and order, accents ignored, anywhere in a block.**
  They can be noisy for a common word; an alias or a rename narrows them.
