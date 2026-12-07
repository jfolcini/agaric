<!-- markdownlint-disable MD060 -->
# Tags & Links

Agaric has four kinds of reference: **tags** (lightweight categorisation), **page / block links** (typed cross-references), **embeds** (a block's real content, transcluded from wherever it lives), and **inline query blocks** (live, filtered lists embedded in pages).
Inline references store the target's ULID and resolve its display name when rendering, so renaming a target doesn't break the reference.

## Tags

Tags are first-class entities — each tag is a record with its own page in the **Tags** view.

- **Inline insertion**: type `@` or `#` inside the editor to open the **AtTagPicker**.
  Pick an existing tag or create a new one; the *Create* row comes last, as in the `[[` picker, so `Enter` on a partial name takes the existing tag it starts (#7040).
  The `@` query ends at a space unless an existing tag's name goes on with it, and a query holding a space offers no *Create* row, so `meet @ 5pm` or `@alice about it` stays text and Enter splits the block (#6530).
- **Typed tags**: `#project` followed by a character that ends a name (a space, or punctuation other than `-`, `_` and `/`) becomes the tag `project` without picking (the existing tag of that name in any case, else a new one), and that character stays after it; `#[[multi word]]` becomes the existing tag `multi word`, else the tag `multi-word`.
  A `#project` still text when the block is saved (the picker dismissed, the caret moved away, the block left with Enter or a click) becomes the tag then.
  Typing reads tags by the rule import and paste use, Obsidian's: a tag starts the text or follows whitespace, and its name needs a non-digit.
  So `#42` stays text, and so do `a#b`, `(#tag)`, `"#tag`, `,#tag`, `x.com/#install`, `&#39;`, `\#tag` and a `#` inside a URL, a link destination, inline code, a code block or a `[[link]]`; `#[[multi word]]` works anywhere outside those.
  `#` and a space at the start of a block still make a heading.
  A phone keyboard's composed input follows the same rule: the tag is made when the character after the name arrives.
- **Tag chip**: a tag is one chip wherever it shows, in a block's text, in the page header and in the Tags list: a tint, in the tag's colour where it has one.
  Click to jump to the tag's page.
- **Notes on a tag**: a tag's page opens on **Notes**, what you have written about the tag.
  **Add notes** starts them and puts the caret in the first block; from then on the blocks are edited there like any page's, and stay when you come back.
  The notes are a page of their own, titled `Tag/` and the tag's name in the tag's space (`Tag/projects/web` for the tag `projects/web`), found by that title in any letter case: it is listed and searched like any page, and opened by itself it shows **Notes of the tag #tag**, which opens the tag.
  A page already titled that way is the tag's notes as soon as the tag exists, and nothing in it is rewritten.
  A tag holds no blocks of its own besides: its page lists the properties its blocks should have and what carries the tag (below).
- **Pages under `Tag/` belong to their tags**: creating a page whose title starts with `Tag/`, in any letter case, is refused with a message to create the tag instead, from the New page dialog, a meeting's title, a new file in the Markdown mirror's folder or an agent's `create_page` alike; so is renaming an ordinary page to such a title, and renaming a tag's notes off `Tag/` while the tag exists.
  A page titled just `Tag` is ordinary.
  Deleting the tag leaves its notes as an ordinary page, free to be renamed, and the tag's again if it comes back.
- **A `[[Tag/x]]` link makes its tag**, as `#x` does: one that names no page, typed (on its `]]`, or the `[[` picker's *Create*), pasted, saved from *Edit as Markdown*, written by an agent or imported, makes the tag `x` of the space, or takes the one it has in any case, and its page `Tag/x`, in one step, and links that page; `[[Tag/a/b]]` makes the tag `a/b`, nested under `a`.
  A name a new tag cannot take, one holding whitespace, is dashed: `[[Tag/deep work]]` makes the tag `deep-work` and links `Tag/deep-work`, which a toast says when typed and a warning when pasted, written by an agent or imported.
  An import makes the page of a file titled `Tag/x` the same way ([import-export.md](import-export.md#import-settings--data)).
  A Logseq graph's tag pages count too: a page of the graph that the graph makes a tag imports as that tag's `Tag/` page, with the tag ([import-export.md](import-export.md#import-settings--data)).
- **Properties for tagged blocks**: a tag's page names the properties its blocks should have, Logseq's classes.
  Add a key from the space's definitions (built-in keys and the app's own are not offered) and it shows as a removable chip; each add and remove offers Undo, and removing the last key removes the list.
  Every block tagged with the tag directly, attached or written inline, then shows each listed key it does not hold as an empty row of the key's type, marked *from #tag*, in the property drawer and the page's Properties table; nothing is written until you fill a row, and its × hides it for now.
  A tag nested under another, `book/novel` under `book`, also offers the keys `book` lists, at any depth and whether or not `book` exists as a tag; a key two tags list shows once, from the first by name.
  A block that only inherits the tag, a block in the Trash, a template page and a saved view are offered nothing.
  The list is not exported, since a tag has no file, and renaming or merging a key does not rewrite it: the tag then offers the old key, as a text row.
- **Set on tagged blocks**: the same section sets one of the tag's keys on every block tagged with it: pick the key (not a page reference, nor a key that holds several values) and a value, and, if you want, *Also blocks tagged with nested tags* and *Overwrite existing values* (off: only blocks without the key get it).
  The confirmation counts the blocks that will get it and, with overwrite, the values that will change; a block already holding that value is not counted, and when nothing would change a toast says so.
  Confirming writes them all at once, and the toast's Undo takes every block back, an overwritten value included.
  If the tagged blocks changed after the counts were shown, the dialog shows the new counts and asks again.
  The value must fit the key's definition, the Trash, template pages and saved views are left alone, and more blocks than one undo can take back (`MAX_REVERT_OPS`) are refused.
- **What a tag is on**: the tag page lists, in two panels, the pages and the blocks tagged with it directly — attached, or written inline as `#tag`.
  A block under a tagged page or block only inherits the tag and is not listed.
  Blocks are grouped by page, newest first, as Incoming links groups them, and each expands to show its children; both panels load more by cursor.
  **Search everything under #tag** opens Search on `under:#tag`, which also matches the blocks that only inherit the tag or carry a tag nested under it.
- **Nested tags**: `/` in a tag name nests it.
  `projects/website` is under `projects`, as in Obsidian: a tag filter on `projects` (`tag:#projects` in Search or a query block, a tag condition in the query builder or the Pages view) also matches blocks tagged `projects/website` or `projects/website/blog`, in any letter case, and the Tags view lists a tag indented under the name it extends.
  `projects` need not exist as a tag: the name then stands for the tags under it, and the Tags view shows it as a plain row above them.
  The hierarchy is read from the names alone, so renaming a tag moves it.
  Nothing is written to the block: tagging one `projects/website` does not attach `projects`, and a tag's own page lists and counts only the blocks carrying that exact tag.
- **Tag colour**: assign a colour in the Tags view; the chip uses it everywhere.
  The colour is the tag's `color` property, so it syncs to your other devices and survives a reinstall.
  A colour set by an older version that never reached the property still shows on the device that set it.
- **Usage count**: the Tags view shows how many pages and blocks carry each tag, attached or written inline: the rows the tag's own page lists.
  A template page and the blocks on it are not counted, as that page leaves them out.
- **Rename**: edit the title in the Tags view → tag page header, or rename the tag's notes page within `Tag/`: `Tag/old` to `Tag/new` renames the tag to `new`.
  Inline chips store only the tag's ULID and resolve the display name at render time, so every chip picks the new name up immediately.
  The tag and its notes are renamed in the same step from either one, so one Undo puts both back, and reverting either half from the History view reverts both; a tag nested under it keeps its name and its notes.
  When another page or tag already holds the new name, the rename is refused and says to rename or delete that one first.
- **No whitespace in a new name**: creating a tag in the Tags view, or renaming one there or by its page title, to a name holding a space is refused with a message to use `-` (`deep-work`), since Obsidian's `#tag` ends at a space; a picker's *Create* row (`@`, `#`, the page header's) offers the dashed name instead.
  An imported or pasted `#[[multi word]]` naming no tag becomes `multi-word`, and the import or paste names it in its warnings.
  A tag named with a space before this rule keeps working, `#[[…]]` still reads it, and the export writes it as `#[[name]]` until it is renamed.

## Boolean tag queries

Blocks are filtered by tag in **Search** (and in a `{{query …}}` block, which reads the same syntax; [SEARCH.md](../SEARCH.md#token-vocabulary)):

- `tag:#a tag:#b` — blocks carrying both tags
- `tag:#a OR tag:#b` — blocks carrying either; parentheses group (`state:TODO (tag:#a OR tag:#b)`)
- `not-tag:#a` — blocks without that tag; `tag:#a not-tag:#b` keeps the blocks tagged `a` and not `b`
- Each matches the tag or a tag nested under it, attached to the block: `not-tag:#projects` also drops a block tagged `projects/website`.

**`under:#tag`** widens a search to blocks nested under a tagged block and to the tag written inline: a tag on a block applies to every block beneath it, however deep, so a tag on a page's first block matches the entire page.
Only tags added to a block are inherited — an inline `@` tag chip in a block's text is not.
Inheritance and nesting are separate: a block under one tagged `projects/website` inherits `projects/website`, and `under:#projects` finds it because that tag is nested under `projects`.
`not-tag:` is never widened: beside `under:` it still drops only the blocks the tag is attached to.
The page header shows inherited tags as dashed, italic chips; a `tag:` search does not match them, `under:` does.

## Block & page links

- **Insert a page link**: type `[[` to open the **BlockLinkPicker**.
  Pick a page or paste a title.
- **Drag a page in**: on desktop, drag a bookmark from the sidebar or a recent page into the editor, and a link to its page lands there: in page mode and *Edit as Markdown* where it is dropped, in block mode at the end of the block it is dropped on.
- **Page chip**: links render as a chip with the target's title.
  Click to navigate; the page opens in the active tab.
- **Follow a link from the keyboard or into another tab**: `Alt+Enter` with the cursor on or right beside a page link or block reference follows it as a click does (rebind it in Settings → Keyboard).
  On desktop, `Ctrl+click` (`Cmd+click` on macOS) or a middle click opens the target in a tab behind the current one, and `Shift+click` opens its page in the [side pane](views.md#side-pane) beside the view.
  Each works in blocks and in page mode.
- **Insert a block reference**: type `((` to open the **BlockRefPicker**.
  Pick the block you want to point at.
- **Typed anchors**: typing `[[Page#Heading]]` or `[[Page#^ULID]]`, or picking the page after typing `[[Page#Heading`, makes a block reference to the block the anchor names on that page: the first block, in page order, whose first line is a heading of that text (case and spacing aside), or the block of that id.
  `[[#Heading]]` names a block of the page being edited.
  When no block matches, the link goes to the page, and `[[#Heading]]` stays text.
  An Obsidian `^name` anchor never matches, since import drops those markers.
- **Block reference**: renders as a one-line **chip** carrying the target block's title.
  It is a link with a nicer label — it shows no children and no live content.
  To pull a block's actual content onto another page, use an **embed** (below).
- **Peek a block reference**: hover a `((…))` chip for a moment — or focus it and press **Alt + ↓** — and a small popover opens with the target's full content, a *space › page* breadcrumb saying where it lives, its reference count, and **Open** / **Copy reference**.
  It is a look, not a jump: the pointer can move into it, **Escape** closes it and puts focus back on the chip, and a target in the Trash or in another space says so instead of showing content.
  On a phone, a long press on the chip opens the same content as a bottom sheet, with **Open** and **Copy reference**, and a tap still follows the chip; inside the block being edited the long press stays the system's text selection.
  Other touch devices keep the chip's tooltip.
- **Reference count**: a block that a `((ref))` or a block embed points at shows how many blocks on other pages do, beside its chips: always in block mode, and in page mode on the block the pointer, the cursor or the focus is in, as its property chips show.
  Activating it zooms the block, where its incoming links list (the journal's week and stream views show no references, so there it only zooms); in page mode the page switches to block mode first, as page mode has no zoom.
  A page's counts come in one read when it opens.
  Page links count in the Incoming links header instead.
- **Preview a page link**: hold **Ctrl** (**Cmd** on macOS) while hovering a `[[…]]` chip, or press it with the pointer already resting there, and the same popover shows the page's title and its first few top-level blocks, with **Open**, as Obsidian's page preview does in its editor.
  A plain hover opens nothing, nor does a quick tap of **Ctrl** or a shortcut such as **Ctrl + B** typed with the pointer there, which also closes an open preview; it has no keyboard chord, and touch devices do not show it.
  It works in block mode, page mode and the journal.
- **Aliases**: a page can declare aliases (via the **PageAliasSection** in the **PageHeader**).
  Picker results include the alias as a breadcrumb.
  Typing the alias matches the target page.
  An alias another page already holds, or that is another page's title in the space in any case, is refused.

## Embeds

An **embed** is transclusion: one source of truth rendered in many places.
Where a `((block reference))` shows a title chip, an embed renders the target block **and its whole subtree** inline, in a bordered container, kept live.

- **Insert**: `/embed`, or type `{{embed` and search.
  Either way one list covers both kinds of target — a page is a block here — and the block's content becomes the token `{{embed ((ULID))}}`.
  Typing `![[` (Obsidian's embed syntax) in an empty block opens the `[[` page picker instead, and the page picked becomes `{{embed [[ULID]]}}`, a form also accepted when written by hand.
  Typing the whole `![[Name]]` there does the same without the picker, creating the page when none has that name; a `|label` is dropped, and an anchored `![[Name#Heading]]` embeds the block the anchor names (`{{embed ((ULID))}}`), else the page.
  After or before other text, or in a heading, quote, list item, task or a block's second paragraph, `![[` makes a link.
  Pasted, written by an agent or saved in *Edit as Markdown*, a `![[Name]]` is read as import reads it: an embed when it is the whole block, `![[Name#Heading]]` and `![[Name#^id]]` of the block they name, and a link among other text ([import-export.md](import-export.md#import-settings--data)).
- **A block embed** renders the target block and every descendant.
  **A page embed** renders that page's top-level blocks; its header strip shows the page title alone.
- **The whole block becomes the embed.**
  Like `{{query …}}`, the token has to be the block's entire content — a mention of the syntax mid-sentence stays text.
- **Header strip**: reads *Embedded from {page}*, with an **Edit this embed in place** toggle, a collapse chevron and an **Open source** control.
  The container itself is one tab stop — **Enter** opens the source, **Space** collapses — and the edit toggle is the one control inside it with a tab stop of its own.
- **Editing in place**: the toggle unlocks this one embed.
  The rail takes the accent colour, the strip reads *Editing {page}*, and the caret lands on the first row so the keyboard alone can get in.
  Edits go to the block on the page that owns it, and every other view of that block updates with them.
  The unlock is per embed and per session — it is never saved, so a reload, a second view of the same source, or a second embed of the same block all start locked.
  Clicking away, or the toggle again, returns the embed to read-only.
- **Text edits only while unlocked.**
  Enter, Backspace, Tab and the block-move chords do nothing inside an embed: splitting, merging, indenting, moving or deleting a block there would be invisible on the page that actually holds it.
  The strip says so while unlocked; **Open source** is where you restructure.
- **Escape leaves, and keeps your edit.**
  Since Tab does nothing inside an unlocked embed, Escape is what gets you back out: it relocks the embed and puts focus on the container, from where Tab continues through the page as usual.
  Like Escape in an ordinary block, it keeps what you typed, and the edit lands on the page that owns the block.
  With a `/`, `[[`, `#` or `::` menu open, Escape closes the menu and leaves you where you are.
- **The embedded subtree re-bases its indentation to depth 0** inside the container.
  It does not continue the host page's indentation, and screen readers announce its rows relative to the host outline, not to the source page's depths.
- **Rows draw what the block's own row draws**: a task's checkbox, a bulleted or numbered block's marker, and the priority, due, scheduled and property chips.
  The checkbox works without unlocking the embed, since it changes no text: ticking it steps the task on the page that owns it, and every other view of it moves with it.
- **Live**: editing the source updates every mounted embed of it, including when the source page is open in another tab.
- **Backlinks**: an embed produces a link edge like any other reference.
  It is currently *indistinguishable* from a plain reference in the backlinks panel — both read "referenced by".
- **Degraded targets**: the container never silently disappears — the block's content still holds the token.
  A soft-deleted target shows *Source deleted* with a Restore control; a purged target, or one in another space, shows a non-navigating broken chip.
  Moving the target changes nothing: the token is a ULID.
- **Cycles and depth**: A embedding B embedding A renders an *Already shown above* stub exactly where the loop closes, with a chip and a route to the source.
  An unrepeated chain stops at three levels with a *Nested too deep* stub.

### Current limitations

- **No restructuring in place.**
  Only a row's text is editable inside an embed; every structural change goes through **Open source**.
- **Arrow-key navigation does not descend into an embed** — Down from the row above lands on the row below it, unlocked or not.
  The edit toggle is how you get in, and clicking a row is how you move between rows once you are.
- **Collapse applies to the whole container**, not to branches inside it.
  Container collapse is stored per host block, so it never touches the source page's own saved layout.
- Only the first 32 rows of an embed render; the rest are one click away in the source.
- **Attachments do not show in embedded rows**, and an embedded row's priority, date and property chips are read-only: change them on the source page.
- Embedding a block from a very large page loads that page's blocks to render the few you asked for.
- Embedded blocks do **not** count toward the host page's block count or its truncation notice — they are not that page's blocks.

## Cross-space links

A link whose target is in a different space **does not navigate** — it renders as a broken-link chip whose popover, opened by a tap or click, explains it and offers *Remove link* (`Ctrl+Z` restores it; a labelled link keeps its label as text).
To follow such a target, **switch space** first.
See [spaces.md](spaces.md) → *Cross-space links* for the full rule.
A link whose target was deleted renders and explains itself the same way, with the same *Remove link* and `Ctrl+Z`.

## References

Under a page's own content (its blocks, *Add block*, a date page's Due and Done panels, its child pages), a horizontal rule and a small **References** label head three independent collapsible sections.
Each header gives its count; a section with nothing to show is hidden, and with all three hidden the rule and the label go too.
The page's last line, below them, is a muted *words · blocks · created* line.

- **Incoming links** — every block that links to this page.
  Zoom into a block and the section retargets onto it, listing what links to *that block* instead; zoom back out and the page's own links return.
  Within a row, the chip naming the target is outlined, so a block that links several things shows which link earned it its place.
  Open by default; it stays while a filter or a link kind is set, so the controls can clear it.
  The journal's day view shows it too.
- **Incoming mentions** — every block that mentions this page's title or aliases as plain text (no chip), each with *Link it*.
  Collapsed by default.
- **Outgoing links** — what this page's blocks link to, grouped by the page each target lives on, each row naming the linking block and jumping to it; the same All / Page links / Block refs toggle as Incoming links, and no sort or filter.
  A target in the Trash, purged or in another space is listed under *Unresolved*.
  Collapsed by default, its first page read as the page opens; the count says `50+` while more are left to load.
  A save that adds or drops a link updates it in place.
  The journal's day view shows it too.
  A link whose target was purged after the link was written is not listed, since its source keeps no record of it until the block is edited.
  Outgoing mentions are not listed.

Each section's groups share one header: the chevron, the page's title (a link to it; plain text for *Unresolved*) and the group's count in the muted count tone.

### Filter dimensions

Incoming links and Incoming mentions share a **BacklinkFilterBuilder** with these dimensions:

| Filter | What it does |
| --- | --- |
| Status | Limit to TODO / DOING / DONE / CANCELLED |
| Priority | Limit to a priority |
| Due / scheduled / completed / created date | Date-preset filter |
| Tag | Boolean tag expression |
| Property | `key:value` |
| Source page | *is* a page shows only the references written on it, *is not* hides them; picked from the pages the references come from, one pill per page, so a page you excluded is offered again only once its pill is removed (Linked references only) |

The filter pills compose; clear with *"Clear all"*.

**Sort** orders the references within each source page; the pages themselves stay alphabetical.
The picker offers Created (the default, oldest first), Due date, Scheduled, Priority and Completed, then your own properties whose type has an order: number, date, and select (A to Z by option text).
Text, URL, reference and checkbox properties are not offered, nor is a property that holds several values, nor are the keys the app keeps for itself (`isSortablePropertyType` and `INTERNAL_PROPERTY_KEYS` in `src/lib/block-utils.ts`).
The arrow button beside it reverses the direction; references with no value for the field stay last either way.

The linked section also carries a separate **link kind** toggle — All / Page links (`[[…]]`) / Block refs (`((…))`).
It is not one of the pills above: it scopes the whole panel, header count included, rather than filtering within it.

## Inline query blocks

You can embed a live, filtered list inside any page with an `{{query …}}` block.
Inserted via `/query`, the block opens a **QueryBuilder** modal where you compose dimensions visually.
The block re-renders whenever the underlying data changes.

Supported query types:

- **Tag query** — list every block carrying tag X (with boolean expression).
- **Property query** — list every block where `key matches value`.
- **Backlink query** — list every block linking to a given page.

The result is paginated, sortable, and respects the active space.

A query can also be typed, in the search box's [filter syntax](../SEARCH.md#filter-syntax): `{{query tag:#work state:TODO}}` lists the TODO blocks tagged `work`.
The block keeps the text as typed, so it syncs, exports and shows in *Edit as Markdown* as written.
Its tokens AND together as in the search box: `tag:#name` or `#name` (the tag of that name or one nested under it, attached; a `#name` typed in the block becomes a tag chip, which follows a rename), `state:` / `not-state:` (`TODO`, `DOING`, `DONE`, `CANCELLED` in capitals, or `none`), `priority:` / `not-priority:`, `prop:key=value` / `not-prop:key=value` (`prop:key=` for any value), `under:#name` (the tag attached, written inline or inherited from a block above), `path:` / `not-path:` (the blocks on the pages whose name matches), and `due:` / `scheduled:` with a date (`due:<=2026-11-30`), `none`, or a relative date (`due:this-week`), which is read on the day the query runs and so stays true next week.
Any other words are searched for as text: `{{query tag:#work meeting notes}}` lists the blocks tagged `work` that hold both words.
`OR` joins filters, binding looser than the implicit AND, and parentheses group them: `{{query state:TODO (tag:#work OR tag:#home)}}` ([OR between filters](../SEARCH.md#or-between-filters)).
`table:true` shows the results as a table.
While you type, the block shows its text; once you leave it, the query runs.
A token it cannot read (a misspelt state, a half-typed date, a tag the space does not have) shows in its error state with its column.
The builder opens a typed query only when its form has a control for every part of it: free text, `under:`, a page name, a relative date and a name that stands only for the tags nested under it are edited as text, in the block.

Older query text runs as it always has.
A block reads as it when it uses one of its keys (`property:`, `type:`, `expr:`, `key:`, `value:`, `target:`, `operator:`, `date:`) or its only words with a key are `tag:` words without `#`: there `tag:work` lists the blocks whose tags start with `work`, attached or written inline.
The builder's simple form writes this older text.

The builder's *Advanced* tab writes the search syntax whenever the filter is groups of *All* and *Any* over conditions the syntax has (tag, state, priority, a property equal or not equal to a value or set at all, a due or scheduled date), and shows the text it will save: an *Any* group is its conditions joined by `OR`, in parentheses inside an *All*.
A filter the syntax cannot say (NOT on a condition or group, a range of dates, a comparison) is stored in a coded form instead, and the builder says so.
*Edit query* on a typed query opens it in the builder with the same conditions; a query using a token the builder has no control for is edited as text.

A query shown as a table derives its columns from the properties the loaded rows carry, until you pick them: the columns button beside the edit button shows, hides and orders them, and the choice is written into the query block, so it syncs with it and the table keeps its shape as rows change.
*Columns from the results* goes back to deriving them.
Content comes first and the page last either way.
Markdown export keeps the choice for a text query (`columns:a,b`) and for a structured (`v2:`) one.
A task's state shows in a list row as the block's checkbox, drawn but not clickable.

A table's cells edit their block.
A click on a property cell or the task-state cell, or `Enter` with the cell focused, opens the control the page's Properties table uses for the key's type: a select's options (a task's states), a date field that reads "next friday", a checkbox, a text or number field, a page picker for a ref.
Picking, or `Enter` in a field, writes that one value, and an emptied one removes the property; `Escape` closes the cell with nothing written.
A toast offers Undo, and the block's own page can undo the change too.
The content and page cells stay links, and a key the app keeps itself (`created_at`, a repeat's bookkeeping) is shown, not edited.

## Tag references in property values

A property of type *ref* can point at a tag as well as a page (e.g. a custom `area` key holding `@ops`).
Tag references resolve like page links: rename-safe, click-to-navigate.
Note the built-in `assignee` and `location` keys are plain text, not refs.

## Pitfalls to know

- **Two same-named tags from two devices merge.**
  A tag name is unique within its space, in any case.
  Two devices that each create `#project` while apart merge the two after they sync: the device that made the newer tag moves every chip and inline reference to the older one and deletes the newer, and a device that is gone, or a block of another space holding or naming the newer tag, leaves both tags in place ([Sync](sync.md#how-sync-runs)).
- **A tag filter cannot ask for one tag without the tags nested under it.**
  `tag:#projects` always includes `projects/website`.
  The tag's own page lists the blocks carrying exactly that tag.
- **A block reference is a link, not a copy.**
  The `((…))` chip carries the target's title and nothing else — no children, no live content.
  To pull a block's actual content onto another page, use an **embed**.
- **Incoming mentions are case-insensitive substring matches.**
  They can be noisy if a page title is a common word.
  Use page aliases (or rename) to disambiguate.
- **Backlink filters are local to the section.**
  Incoming links and Incoming mentions have independent filter state.
- **Picker can't find a page from another space.**
  Switch space first (intentional — see [spaces.md](spaces.md)).
