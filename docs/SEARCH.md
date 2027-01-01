<!-- markdownlint-disable MD060 -->
# Search

Agaric has three search surfaces:

- **In-page find (`Ctrl+F`)**: a find bar that highlights matches in the open page ([In-page find](#in-page-find)).
- **Find across pages (`Ctrl+Shift+F`)**: the Search view, a full-text search over every block and page title in the current space.
  It does not look inside attachments: the text of an attached file (a Markdown note, a transcript, a PDF) is not indexed, though the block that holds the file is searched as usual.
- **Palette (`Ctrl+K`)**: quick navigation to a page or block ([Quick palette](#quick-palette)).

Open the Search view from the sidebar or with `Ctrl+Shift+F`, type a query, and results appear grouped by page.
A result shows its block's text with the matches highlighted, a long text only around its first match, and a page header opens that page.
Tags whose name matches stand together under *Tags*; one opens the tag's page.
`Ctrl+click` (`Cmd+click` on macOS) on a result or a page header opens it in a background tab.
`↓` goes from the box to the first result, and `↑` on the first result goes back to the box.
Coming to the view again selects the words of the last search, so typing replaces them; text selected in a page when you press `Ctrl+Shift+F` is searched for instead.
*Back* returns to the search as you left it.
Case and accents are ignored: `cafe` finds *Café*, and `café` finds *cafe* ([Accents](#accents)).
A block that is a task shows its checkbox, priority and dates; they change on the page, not here.
Above the results stands how many there are, or *First 50 matches* while more can be loaded.
Where nothing matches, a button clears the filters, or creates a page of the words you searched for, and *Look in the Trash* opens the Trash with those words filled in (not for a search with an `OR` or a `NOT`, which the Trash does not read).
Opening a result marks the words that led there for two seconds, and `Ctrl+F` finds them again.
A query that is exactly a page's alias also lists that page, marked *via alias*.
Filters can be typed into the box (`tag:#urgent path:Projects/*`) or added with **Add filter** ([Filter syntax](#filter-syntax)).
On a phone **Add filter** and the toggles are in the **Filters** sheet, behind the button beside the box.
The `?` button in the search toolbar opens an in-app help: three examples, then the filter syntax, toggles, regex syntax, boolean operators and tips.

## Quick palette

`Ctrl+K` opens a small dialog (a sheet on a phone) for jumping to a page or block you already have in mind; the Search view is for systematic searches.
The palette has no filter chips and no toggles.

- **Empty input** lists your recent pages without the one on screen, so opening the palette and pressing `Enter` goes back and forth between two pages.
- **Typed query** lists matching pages, each with a few of its matching blocks; a *+N more in this page* pill opens the rest.
  A page is found by its aliases too, and its row shows the alias.
- **Commands**: from three letters on, up to three commands stand above the pages when the text begins a word of their name, or of another name they have: `set` lists *Open Settings*, `dark` the theme.
  A row of Settings is one of the three when no more than two others match, and opens Settings at that row: `backup` finds *Settings › Daily snapshot*.
  A page or tag named exactly as you typed comes before them, so `Enter` opens the page, or lists what has the tag.
  Opened with `Ctrl+O` or `Ctrl+T`, the palette puts every page with a word that begins with the text before the commands.
- **Saved views**: a saved view of [Advanced query](features/query.md) is found by its name, below the commands, and `Enter` opens it.
- **Days**: a day in words or numbers (`tomorrow`, `fri`, `15 Apr`, `25.12.`) offers that day of the Journal above the commands, the other pages and *Create page*.
- **Ranking**: an exact title or alias first, then titles starting with the text, then titles containing it, then content-only matches. Among those alike, the pages you opened recently come first.
  The letters that match are marked in the title.
  A page in a folder ranks by its own name as well: `recipes` lists *Home/Recipes* before *Old recipes*.
  Marks in a title need not be typed: `whats next` finds *What's next?* and `nodejs` *Node.js*.
- **Operators** are words here: `not today` finds text with *not* in it.
- **New page**: *Create page "…"*, below the matches, offers the text as a new page unless a page has that very name or alias.
- **Keyboard**: `↑` / `↓` walk the list, `Page Up` / `Page Down` go ten rows, `Enter` opens the lit row, `Esc` or a second `Ctrl+K` closes.
  `Home` and `End` move in the text once there is some.
  Pressed before the results of what you typed are in, `Enter` waits for them and opens the first; typing on or `Esc` takes it back.
- **New tab**: `Ctrl+click` (`Cmd+click` on macOS) or `Ctrl+Enter` or a middle click opens the row in a background tab.
- **Row actions**: `Tab` on a row, a right click or a hold opens its actions: open, open in a new tab, reveal in the Pages view, copy a page or block link, bookmark, and remove from recents.
- **Page links**: typing `[[` and a title switches the palette to linking, and `Enter` puts a link to the page where your cursor was, in a block, page mode, a canvas card or *Edit as Markdown*. In a code block it writes the plain text `[[Title]]`.
  From inside a block, open the palette with `Ctrl+O` (in the editor `Ctrl+K` inserts a link instead).
  With no cursor to return to, `Enter` opens the page; if no page matches, the palette says so.
  To open a page while linking, take *Open* or *Open in new tab* from its row actions.
- **Footer**: *Search all pages, with filters* opens the Search view with the query filled in, and so does `Ctrl+Shift+F`.
- **Other shortcuts** that act on the page, such as `Ctrl+N`, `Ctrl+W` or `Ctrl+E`, close the palette first.

**Prefix modes.** A leading `>` lists commands (`Ctrl+P` opens the palette that way), the ones you ran last first; `#` lists the tags used most, and searches them all once you type; `?` lists the keyboard shortcuts. `Backspace` in the empty box leads back from each.
The commands open every view (the journal's Agenda, Week, Month and Stream too) and every section of Settings, switch to another space, start a quick capture, a sync or an import, and more.
With a page open they do to it what its *Page actions* menu does: rename it, add an alias or a tag, set its icon, show its properties, outline or history, collapse or expand its headings, copy its app link, save it as Markdown, print it, move it to another space or delete it; and bookmark it.
The sections of Settings stand below the other commands, and typed text also finds each row in them.
Some commands are also found by everyday words: the theme by `dark mode`, `light` or `colours`, *Open Month* by `calendar`, *Copy page as Markdown* by `export`, *Keyboard shortcuts* by `help`, the Trash by `bin`, `deleted` or `restore`, the History by `versions` or `changes`.
The field's grey text says what the mode looks for.

## In-page find

`Ctrl+F` (`Cmd+F` on macOS) opens a find bar at the top right, over the notes, which do not move: in the empty end of the formatting toolbar's row on desktop, below the top bar on a phone.
On a touch device the search sheet holds it ([Mobile](#mobile)).
It highlights every match in the open page (a page, the journal, …) as you type; the current match is stronger and kept in view.
Unlike the Search view it tells accents apart: `cafe` does not find *café*.

Find searches every block of the page, including rows scrolled away and the children of collapsed blocks, but not buttons or the References sections.
Moving to a match expands and scrolls to it.
The first match shown is the next one from your cursor, or from the top of what you see when the cursor is elsewhere; a match you step to is where the next words start from.
Words that are not found, or deleted again, take the page back to where it was.
In page mode and the journal's month grid it searches the visible text.
What the app shows around your text (the pages that link here, statistics, hints) is not searched.

### Bindings

| Key | Action |
|---|---|
| `Ctrl+F` | Open the find bar. The selected text, if any, becomes the query; otherwise the previous query comes back. In the open bar it selects the words, to type new ones over. In a view that has no text of its own it goes to the view's search box instead, or does nothing where there is none. |
| `Ctrl+Shift+F` | Open the Search view. |
| `F3` / `Shift+F3` | Next / previous match while the bar is open, even with focus outside it. |
| `Enter` / `Shift+Enter` | Next / previous match from the bar's input. |
| `Esc` or the bar's `✕` | Close the bar with the current match selected in its block, to go on typing there; without a match, the cursor goes back where it was. |
| `Ctrl+H` (`⌘⌥F` on macOS) | Open the bar with its replace row (see [Replace](#replace)). |

### Toggles

The bar has the same three toggles as the Search view:

- **`Aa` Case-sensitive**, off by default.
- **`Ab|` Whole word**: a match must not touch a letter, digit or `_` on either side (accented and CJK letters count as letters).
- **`.*` Regex**: JavaScript regular expressions, which support lookaround and backreferences.
  `^` and `$` match the start and end of the block, and `.` does not cross a line break.

Each block is searched on its own, so a match never runs from one block into the next.
Within a block a match may cross formatting (`**bold**tail` matches `boldtail`).

To keep the page responsive in regex mode, an over-long pattern is refused, very long blocks are skipped (the bar says how many), and a pattern that runs too long stops early.
On long pages, anchor the pattern (`^foo`, `\bword\b`).

Matches are painted with the browser's highlight API.
On a Linux system whose WebKitGTK predates it (for example Ubuntu 22.04 or Debian 12), find still counts and steps through matches but does not paint them; a newer distribution paints them.

### Replace

The bar's replace toggle, or `Ctrl+H` (`⌘⌥F` on macOS), shows a second row: the replacement text, **Replace** (`Enter` in the field) and **Replace all** (`Ctrl+Alt+Enter`).
Replace changes the current match and moves past the new text to the next match, so a replacement that itself matches is not replaced again.
Replace all changes every match in the page, scrolled-away rows included.
Case, whole word and regex apply as they do to find; in regex mode the replacement can use `$1`, `$<name>`, `$&` and `$$`.
In plain mode the replacement is inserted as typed: Markdown in it is text, not formatting.

Replace saves each changed block as typing does.
A match that spans formatting takes the formatting of its first character (`**ne**edle` becomes `**pin**`).
One `Ctrl+Z` undoes a Replace all (a very large one may take a few).
A save that fails stops the run, leaving the later blocks as they were, and the row says how many were replaced.

A match is replaced only when it lies wholly in the block's own text.
One in a chip's label (a tag, a page link, a block reference), or one that runs into a chip, across a line break or into the block's next paragraph, is found but left alone, and the row counts it.
Links and tags are ids, so rewriting their label would rename nothing.

In page mode a replace is one edit in the page's editor, undone by one `Ctrl+Z`; a match in a chip or the page title is left alone.
Where there is nothing to edit (*Edit as Markdown*, the journal's month grid), the bar says replace is not available.

## Filter syntax

The Search view accepts filters mixed freely with free text and the boolean operators.
The query text is the whole state: each chip shows one filter from it, with `NOT` before one that a `NOT` turns around, and copying the query copies every filter.

A query block takes the same syntax (`{{query tag:#work state:TODO}}`, [Tags & links](features/tags-and-links.md#inline-query-blocks)) and returns the blocks the search box returns for it; a relative date (`due:this-week`) is read on the day the query runs.
The case, whole-word and regex toggles belong to the search box alone.

**Filters alone search too.** A query of only filters lists every block matching them, most recent first: `tag:#urgent state:TODO` lists the open `#urgent` blocks.

### Token vocabulary

| Token | Meaning | Notes |
|---|---|---|
| `tag:#name` | The block carries the tag `name`, or a tag nested under it (`name/sub`), attached or written in its text as `#name`. A query block does not carry the tag it looks for. | Repeats AND-combine. `name` need not be a tag itself when tags are nested under it. There is no way to ask for the tag without its nested tags. |
| `#name` | Short for `tag:#name`. | |
| `under:#name` | What `tag:#name` finds, and also the blocks that inherit such a tag from their page or a parent block. | What a tag's *Search everything under #tag* link opens. Repeats AND-combine. Cannot sit beside `tag:#` or a bare `#name`: those chips turn invalid. |
| `not-tag:#name` | The block carries neither the tag nor a tag nested under it, attached or written in its text. | Repeats drop a block carrying any of them. Inherited tags do not count. |
| `path:GLOB` | The page title matches the glob ([Glob matching](#glob-matching)). | Comma-separated globs in one token OR-combine. |
| `not-path:GLOB` | The page title does not match the glob. | Keeps blocks on no page, such as tags. |
| `state:VALUE` | The block's task state is `TODO`, `DOING`, `DONE` or `CANCELLED` (upper case), or `none` for no state. | Repeats OR-combine. Any other value is an invalid chip. |
| `not-state:VALUE` | The block's task state is not `VALUE`. | Keeps blocks with no state. Repeats extend the exclusion. `not-state:none` keeps blocks that have a state. |
| `priority:VALUE` | The block's priority is `1`, `2` or `3`, or `none` for no priority. | Repeats OR-combine. Any other value is an invalid chip. |
| `not-priority:VALUE` | The block's priority is not `VALUE`. | Keeps blocks with no priority. |
| `due:RANGE` | The block's due date matches `RANGE` ([Date predicates](#date-predicates)). | |
| `scheduled:RANGE` | The block's scheduled date matches `RANGE`. | A repeating task matches on its stored date, not on its future occurrences. |
| `edited:RANGE` | The block itself last changed in `RANGE` ([Last edited](#last-edited)). | |
| `created:RANGE` | The block was created in `RANGE`: a date, a comparison or two dates, as in [Date predicates](#date-predicates). | Counts days in your device's time zone. A block keeps its creation date when it is edited or moved. |
| `prop:KEY=VALUE` | The block has property `KEY` with that value ([Property filter typing](#property-filter-typing)). | Repeats AND-combine. `prop:KEY=` matches any block with the key. |
| `prop:KEY>=VALUE` | The value compares so: `<`, `<=`, `>`, `>=`, `~=` (contains) or `^=` (starts with). | `prop:KEY=FROM..TO` is a range, both ends included. |
| `not-prop:KEY=VALUE` | The block does not have that property value. | Takes every comparison `prop:` takes. |
| `block-type:VALUE` | The block is a `page`, a `tag` or `content` (any other block). | Repeats OR-combine. |
| `not-block-type:VALUE` | The block is not one. | |
| `links-to:[[Page]]` | The block's text links to the page. | A query block does not link to the page it looks for. |
| `linked-from:[[Page]]` | A block on that page links to this one. | |
| `"phrase"` | The exact phrase. | A phrase under three characters is a [short term](#short-terms). |
| `AND` / `OR` / `NOT` | Boolean operators ([Boolean operators](#boolean-operators)). | `OR`, `NOT` and parentheses also combine filters ([OR and NOT between filters](#or-and-not-between-filters)). |

### OR and NOT between filters

`OR` joins filters too: `tag:#work OR tag:#home`.
`NOT` before a filter or a group keeps what it does not find: `NOT due:overdue`, `NOT (state:DONE OR tag:#later)`.
This applies only to a query that holds the word `OR` or has a `NOT` before a filter or a group of filters (in any case); without one, a query reads as above and a `(` or `)` in it is plain text.

- **AND binds tighter than `OR`**: `state:TODO tag:#work OR tag:#home` is *(TODO and work) or home*.
- **Parentheses group**: `state:TODO (tag:#work OR tag:#home)` is *TODO and (work or home)*.
  A parenthesis starts or ends a word, or is a word of its own; a value that starts or ends with one is quoted (`tag:#"a)"`), and a quote right before `)` closes (`(tag:#x OR tag:#"my tag")`).
- **Inside one AND run nothing changes**: repeated `state:`, `priority:` and `path:` still OR, repeated `tag:` and `prop:` still AND, and each run takes one `due:`, one `scheduled:` and one `edited:` (`due:today OR due:overdue` is fine).
  `under:` and `tag:` may sit in different branches.
- **Free text is one full-text expression**, with its own `OR` and `NOT`, AND-ed with the filters.
  An `OR` joins two words or two filters, never one of each: `meeting (tag:#work OR tag:#home)` searches *meeting* under either tag, while `meeting tag:#work OR tag:#home` turns *meeting* invalid.
- **Words in parentheses** are the full-text expression when the parentheses hold every word of the query: `(cats OR dogs) tag:#work`.
  Without them, `cats OR dogs tag:#work` turns `cats` and `dogs` invalid.
- **`NOT` takes the next filter or group**: `NOT state:TODO tag:#work` is *(not TODO) and work*, and repeats of a token beside it are not joined to it.
  A `not-` prefix does the same for its one token. `-` is a plain character.
- An unbalanced parenthesis, empty parentheses, and an `OR` with nothing on one side turn invalid.

A query block reads the same grammar; the query builder's *Advanced* tab writes it for a group set to *Any*.

### Filters on another block

A query block also takes filters that hold a query of their own, which another block has to pass:

| Token | Meaning |
|---|---|
| `on-page:(…)` | The page the block is on passes the query: `state:TODO on-page:(tag:#client)` lists the open tasks on pages tagged `#client`. A page is on itself. |
| `parent:(…)` | The block right above it passes the query. |
| `below:(…)` | A block under it, at any depth, passes the query: `tag:#project NOT below:(state:TODO OR state:DOING)` lists the projects with no open task. |
| `links-to:(…)` | The block's text links to a page that passes the query. |
| `linked-from:(…)` | A page that passes the query links to the block, from anywhere on it. |
| `prop:KEY:(…)` | The block's property `KEY` holds a page that passes the query, alone or in a list: `prop:author:(prop:country=France)`. |

Only pages of the space you are in count.
Between the parentheses goes any filter, with `OR`, `NOT` and further such filters, but no free text.
`NOT on-page:(tag:#client)` keeps the blocks on every other page.
The search box takes none of these, since they would run on each key you type: the chip turns invalid and says so.

### This page

In a query block, `this-page` is the page the block is on: `links-to:this-page`, `linked-from:this-page` and `prop:client=this-page`, so one template with such a block serves every client's page.
A page titled *this-page* is named in brackets, `links-to:[[this-page]]`, and `prop:client="this-page"` is that text.
The search box is on no page: the chip turns invalid and says so.

### Values with spaces

A value that contains spaces is wrapped in `"..."`:

- `prop:status="in progress"`
- `path:"Meeting Notes/*"` / `not-path:"Meeting Notes/*"`
- `tag:#"my tag"` / `under:#"my tag"` / `not-tag:#"my tag"`, for a tag named with spaces.

A page in `[[…]]` keeps its spaces as it is: `links-to:[[Ursula K. Le Guin]]`.

Chips, copy-paste and the Add filter forms keep the quotes as needed.
A value with an unclosed `"` is free text until you close it, and an unquoted value ends at the first space (`path:Meeting Notes/*` is the chip `path:Meeting` plus the text `Notes/*`).
There is no way to write a `"` inside a quoted value, so the Add filter forms refuse one.

### Autocomplete

Typing `state:`, `priority:`, `due:`, `scheduled:`, `edited:`, `tag:`, `under:#`, `prop:`, `path:` or a `not-` form opens a list of values next to the cursor, narrowed by what you type.
A bare `#tag` is not completed.
Focus stays in the box, so typing keeps working; this also works in regex mode, outside the regex part of the query.

Suggestions: task states, priorities, date keywords and `edited:` windows from their fixed lists; the tags whose name holds what you type, those that start with it first; the property keys used in the space, then the values used for that key (a select property's options first); for `path:`, your recent globs in this space.

- `↑` / `↓` move the highlight, wrapping at the ends.
- `Enter` or `Tab` applies the highlighted value and adds a space; a click does the same.
- `Esc` closes the list; typing reopens it.

While the list has a word still to complete, that word is not searched for and not marked as wrong; the results stay those of the rest.

With the box empty and the list closed, `↑` / `↓` recall recent searches instead ([Tips](#tips)).
On a phone the search sheet has no suggestions.

### Date predicates

`due:` and `scheduled:` accept:

- **A keyword**: `today`, `yesterday`, `this-week`, `next-week`, `this-month`, `overdue` (before today, done tasks included), `older` (more than 30 days ago) or `none` (no date).
  Weeks start on the day your week-start setting names, as the agenda's do.
  Keywords are read on the day the search runs.
- **A date**: `due:2026-05-17`.
- **A day in words**, with `-` for a space, as the app's date fields read them: `due:tomorrow`, `due:fri`, `due:next-friday`, `due:in-2-weeks`; it is read on the day the search runs.
- **A comparison**: `<`, `<=`, `=`, `>=` or `>` before a date, as in `due:>=2026-01-01`.
- **Two dates**: `due:2026-01-01..2026-01-31`, both days included.

In an **Add filter** form the date opens the app's [date editor](features/journal-and-agenda.md#inline-date-editing), which also reads short words such as `tom`, `3d` or `eow` and puts the day they name into the token; the search box takes only those above, and after a comparison only `YYYY-MM-DD`.

### Last edited

`edited:` accepts:

- **A window counted back from now**: `today` (the last 24 hours), `this-week` (the last 7 days), `this-month` (the last 30 days) or `older` (more than 30 days ago), the same windows as *Edited today* to *Edited long ago* in the Pages and Query views.
  They are not calendar periods: `due:this-week` is the calendar week, `edited:this-week` the last seven days.
- **A number of days**: `7d`, `90d`.
- **A date**, a day in your device's time zone: `edited:2026-12-01`, a comparison as in `edited:>=2026-12-01`, or two days as in `edited:2026-12-01..2026-12-07`.

It reads the block's own last change; the Pages view's filter reads the last change anywhere on the page.
An edit made on another device counts at the time it was made there.
Old history is removed after 90 days, so a block with none left counts by the day it was created.

### Property filter typing

`prop:estimate=3` matches the number 3, `prop:review=2026-05-17` that date, a page `prop:author=[[Ursula K. Le Guin]]`, and anything else as text (`prop:status=draft`); an item of a list property counts too.
Quotes make it text: `prop:edition="3"`.
Capital letters do not count in a text, in any alphabet (`prop:school=école` finds *École*, but `ecole` does not); in the options of a select property they do.
`prop:done=true` and `prop:done=false` match a checkbox, ticked and unticked, as well as those words as text.
On a key declared Date & time, the value is a moment in the device's time zone (`prop:start=2026-11-14T09:30`), and a day alone is that whole day.
`<`, `<=`, `>` and `>=` need a number or a date after them, and `~=` and `^=` text; capital letters do not count for those two.
A range takes two numbers (`prop:rating=3..5`) or two dates (`prop:finished=2026-01-01..2026-06-30`), and one value of a list property has to be in it.
`today` is a date read on the day the query runs, alone (`prop:finished=today`, `prop:review<=today`) or as an end of a range (`prop:review=today..2026-12-31`); `prop:when="today"` is the word, and so is `today` after `~=` or `^=`.
A page name the space does not have matches nothing in the search box, and is an error in a query block.
Task state, priority and dates have their own tokens (`state:`, `priority:`, `due:`, `scheduled:`).
Property keys are case-sensitive: `prop:Foo=x` and `prop:foo=x` differ, and so do the two Unicode forms of a letter such as `ö`.

### Glob matching

`path:` matches the page **title**:

- `*` is any run of characters, `?` exactly one.
- `[abc]` / `[a-z]` is one character from the set.
- `{a,b,c}` is any of the alternatives (no nesting).

A value with no wildcard matches anywhere in the title: `path:"Project Alpha"` matches *Project Alpha*, *Project Alpha 2* and *Old Project Alpha*.
Globs ignore case in every alphabet: `path:café` matches *CAFÉ*.
An accent still counts: `path:cafe` does not.

### Worked examples

| Query | Effect |
|---|---|
| `state:TODO path:2026-* tag:#urgent` | Open tasks on 2026 journal pages, tagged urgent. |
| `tag:#meeting not-path:Archive/*` | Meetings outside the archive. |
| `tag:#project not-tag:#done` | Project blocks not tagged done. |
| `tag:#work OR tag:#home` | Blocks tagged either. |
| `path:{Journal,Notes}/*` | Pages under `Journal/` or `Notes/`. |
| `state:TODO priority:1 due:this-week` | High-priority open tasks due this week. |
| `state:TODO state:DOING due:overdue` | Open tasks that are overdue. |
| `not-state:DONE due:overdue` | Overdue items not done, including ones with no state. |
| `scheduled:none state:TODO` | Open tasks with no schedule yet. |
| `prop:status=blocked not-prop:area=archive` | Blocked items outside the archive area. |
| `prop:assignee=` | Blocks with an `assignee` property. |
| `prop:rating>=4 prop:finished=2026-01-01..2026-06-30` | What you rated 4 or more and finished in the first half of 2026. |
| `tag:#book NOT (prop:rating<3 OR prop:status=dropped)` | Books that are neither rated under 3 nor dropped. |
| `tag:#meeting edited:7d` | Meeting blocks changed in the last seven days. |
| `state:TODO edited:older` | Open tasks untouched for more than 30 days. |

### Behavioural error states

- `path:[unclosed` → `unbalanced bracket`.
- `path:{a,{b,c}}` → `brace nesting not supported`.
- `tag:` (no value) → `tag: value required`.
- `stat:todo` (a key one or two letters off a filter's) → `unknown filter key 'stat:'`.
  Any other word with a colon, such as `Re:` or `localhost:3000`, is text to search for; in a query block it is an error, since that text is written as a query.
- `due:tomorrowish` → `unknown date 'tomorrowish'`.
- `due:>=2026-13-99` → `expected YYYY-MM-DD …`.
- `edited:soon` → `unknown value 'soon': use today, this-week, …`.
- `prop:status` (no `=`) → `prop: expected 'key=value'`.
- `prop:=value` (empty key) → `prop: key cannot be empty`.

An invalid chip is red, and its tooltip gives the reason; it does not narrow the search.

## Toggles

Three toggles sit to the right of the search box, and your choices are remembered:

| Toggle | Icon | Effect |
|---|---|---|
| **Case-sensitive** | `Aa` | Keeps only matches with the same case; accents are still ignored, so `cafe` finds *café* but not *Café*. Searches get a little slower. |
| **Whole word** | `Ab\|` | Keeps only matches not flanked by a letter of any script, a digit or `_`, as find in page does: `caf` does not match inside *café*, while `cafe` matches the whole word *café*. |
| **Regex** | `.*` | The free text is a regular expression ([Regex syntax](#regex-syntax)), which tells accents apart; filters still apply. |

## Replace across pages

The replace toggle beside the search toggles, or `Ctrl+H` (`⌘⌥F` on macOS) in the Search view, opens a replace row under the search box, with the cursor in *Replace with* once there is a text to find.
While it is open, the search text is the literal text to find, with the case and whole-word toggles: operators and quotes in it are plain characters, except that one quoted phrase is found without its quotes.
Filter chips still narrow where to look, and the search stays in the active space.
It tells accents apart, so replacing *cafe* leaves *café* alone.
Regex mode cannot replace.
A text of one or two characters is found as a [short term](#short-terms), so it can match many blocks.

The result list becomes the preview: only the blocks a replace would change, each showing its change, ticked.
A click, `Space` or `Enter` on a row ticks or unticks it, and the checkbox in a page's header does so for every row of that page.
The button reads **Replace in N blocks across M pages** and asks before it writes.
A search with more matching blocks than one run can change is refused with a note to narrow it: a run never does part of the matches.

Each block changes as the in-page [Replace](#replace) would change it: a match in a link, tag or block reference is found, counted and left alone.
A page title or tag name holding the text is counted and left too; rename the page or tag for that.

The run is all-or-nothing: every ticked block changes, or none does.
A block edited or deleted since the search, on this device or through sync, is left alone and counted in the toast.
Where nothing is left to find, the view says what was replaced until you change the search.
The toast's **Undo** takes the whole run back on every page; after the toast is gone, `Ctrl+Z` on a page that was open during the run undoes that page's part, and History lists the run's edits.

## Regex syntax

Regex mode in the Search view uses Rust regular expressions:

- Matching always runs in linear time.
- **No lookaround** (`(?=…)`, `(?<=…)`, …) and **no backreferences** (`\1`).
- Inline flags `(?i)`, `(?m)`, `(?s)` and `(?x)` work, and so do Unicode classes like `\p{Han}`.

Find in page uses JavaScript regular expressions, which add lookaround and backreferences; a pattern without them works in both.

Over-long or over-complex patterns are refused, with the reason beside the box, and a block shows at most a fixed number of highlighted matches.

### Regex mode and structural filters

In regex mode, filters still apply: only the free text is the pattern.
`tag:#urgent ^TODO` with `.*` on runs `^TODO` only over blocks tagged `#urgent`, wherever the filter sits in the query.

Regex mode skips the full-text index and looks only at the most recently created blocks that pass your filters, a fixed number of them, with no *Load more*: a match in an older block is not found.
Add filters to reach it.
`AND`, `OR` and `NOT` are literal text in regex mode.

### Regex matches the text as stored, not as indexed

The regex runs on the block's text as stored, before the cleanup the full-text index does:

- **Tag and page names**: a block that links a tag or page stores its id, not its name, so a regex on the name does not find it. Use `tag:` instead.
- **Markup**: link syntax and formatting markers are there for a regex to match.
- **Unicode forms**: text pasted in decomposed form (common from macOS) may not match a pattern typed in composed form, though full-text search would.
- **Accents**: `cafe` does not match *café*. Write `caf[eé]` for both; to tell them apart is what regex mode is for.

## Boolean operators

Outside regex mode, three operators work (in any case):

- `AND`: both words (the default between words).
- `OR`: either word, as in `cats OR dogs`.
- `NOT`: excludes the next word, as in `meeting NOT cancelled`.

A quoted phrase is matched as written, its short words included: `"sprint plan 2x"`.

### Accents

Outside regex mode a letter matches with or without its accent, in the text and in what you type: *naïve* and *naive*, *Ñandú* and *nandu*.
The accented letters are highlighted like any other match.

- This holds for the letters `A` to `Z`. A letter that is one of its own, such as `ø`, `ł`, `đ` or `ß`, is found only as itself, and so are accented Greek and Cyrillic letters.
- [Find in page](#in-page-find), [replace](#replace-across-pages), regex mode and the `path:` filter tell accents apart.

After the update that brought this, the first start indexes every block again in the background; until it is done, a search may miss blocks.

### Short terms

The full-text index holds three-character runs, so a term of one or two characters (`UI`, `Q3`, `东京`) is not in it.
Search finds such a term by scanning the indexed text for it instead:

- **Alone**, a query of short terms lists the blocks holding all of them, newest first; there is no relevance order.
- **Beside longer words**, each short term narrows the full-text matches to the blocks that also hold it, in the usual relevance order.
- The scan reads the text the editor shows: a link or tag is its name, and markup and the ids behind references are not text.
- Matches are highlighted in that text, in a link's or tag's name too.
- A short term in a query whose words hold `OR`, or after `NOT`, is left out: only a required term can be scanned for.
  An `OR` between filters does not count, so `ui (tag:#a OR tag:#b)` still requires *ui*.
  A bare `or` is read as the operator; quote it (`"or"`) to search for the word.
- The case-sensitive and whole-word toggles apply to short terms too; whole word is what makes `ui` find *UI* and not *build*.
- A query block's text, the Advanced Query's full-text box and the References panel's *Contains* filter take short terms the same way, and so does [replace across pages](#replace-across-pages).

## Tips

- **Recall recent searches** with `↑` / `↓` in the empty, focused box. `↑` walks back, `↓` forward, and going past the newest clears the box.
  While an entry is highlighted, `Delete` or `Backspace` removes it.
- A search is remembered when you press `Enter` or open one of its results.
- History is kept per space, and searching the same query again moves it to the front.
- **Clear history** in the dropdown's footer empties this space's list.
- **Turn history off** from the history dropdown; while it is off, searches are not recorded.

## Mobile

On a touch device one sheet holds both searches, as two segments:

- **This page**: the find bar, with the same matching and highlights. The page scrolls behind it, which puts the keyboard away, and a tap on the page leaves it open; a tap into a text closes it, which leaves the room for writing.
- **All pages**: the palette, with your recent searches, and a *Filters & regex* button that opens the Search view with the query: above the list while the box is empty, below the results of what you typed.

Scrolling the results puts the keyboard away.
After you open a result, *Search* in the bottom bar has the same words again the next time, selected, so typing replaces them; closing the sheet yourself empties it.

On a phone *Search* in the bottom bar opens it on All pages, and *Find in page* in the ⋮ menu of a page or a journal day on This page.
On a tablet with no keyboard the header's search button opens it, on This page while you read a page or the journal and on All pages elsewhere; the button is hidden in the Search view.
Long-press a segment to make it the one the sheet always opens on; long-press it again to go back to the automatic choice.
On desktop the header's *Go to…* button opens the palette.
