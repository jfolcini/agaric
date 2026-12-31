<!-- markdownlint-disable MD060 -->
# Properties

Every block in Agaric can carry typed properties.
Some properties are built in (and drive features like the agenda); the rest are user-defined.

## Value types

The name in brackets is the type's name in files, which this page uses too.

| Type | What you get |
| --- | --- |
| **Text** | Free text. |
| **Number** | Plain integer or decimal; numeric sort. |
| **Date** | A day, stored as `YYYY-MM-DD`. Its value is a button that opens the [date editor](journal-and-agenda.md#inline-date-editing): a field for typed words (`fri`, `3d`, `Apr 15`), quick picks and the calendar. |
| **Date and time** (`datetime`) | A moment: a day and a time to the minute, shown and edited in your device's time zone (see *Date and time* below). |
| **Yes/no** (`boolean`) | A checkbox. |
| **Choice** (`select`) | Pick one of a fixed list of options, kept on the property's definition. |
| **Page** (`ref`) | Links to a page, picked from the page picker (it lists pages, not tags); renaming the page keeps the link. |
| **URL** | A link, stored as text. Any value that is an `http`, `https` or `mailto` address, whatever its type, gets an open-link button on its chip. |

Properties are defined once (key, type, optional select options, and a description of what the property is for); then you can set one on any block from the **Block properties** drawer, the slash menu, or by typing `key::` inline in the editor.

## Date and time

A **Date & time** property (`datetime`) holds a moment, such as a meeting's start.
It is stored as that moment in UTC (`2026-11-14T08:30Z`) and always shown and edited in your device's time zone, so a device set to another zone shows the same moment at its own local time.
Built-in dates (`due_date`, `scheduled_date`, `meeting_date`) are always days, and a date-and-time property does not show in the Agenda.

- **Editing.**
  The Block properties drawer, the page's Properties table, a list's add control and the inline chip take a date and a time.
  A time is to the minute. On a computer you type it: `915`, `9:15`, `9.15`, `9:15p` and `21:15` are all read, on Enter or when you leave the field.
  A day picked first for a property just added takes the time it is now, until you set another. An item of a list takes it when you leave the fields without a time; Escape drops the day.
- **Typing it.**
  `start:: 2026-11-14T09:30` (or with a space instead of `T`) under a key declared Date & time is read in your device's time zone; a time with an offset (`+01:00`) or `Z` is read as written.
  A day alone, `2026-11-14`, is not a date and time: the line stays text.
- **Files.**
  Export, the mirror and *Edit as Markdown* write the moment in local time with its offset, `start:: 2026-11-14T09:30+01:00`, also in front matter, so the file names the exact moment wherever it is read.
  An imported value is a date and time only under a key the space declares Date & time: a value with no zone is read in the importing device's zone, one with an offset or `Z` is converted, and seconds are dropped (an import warns when they were not `:00`).
  Under an undeclared key it stays text.
- **Searching.**
  A day alone means that whole day in your device's time zone: `prop:start=2026-11-14` matches any time that day.
  This holds everywhere a property filter takes a day: Search, query blocks, the query builder, the Pages view's filters and the References panel's property filter.
  Where a filter compares, `>` is after that day and `<` before it, and a date and time compares moments: `{{query property:start>2026-11-14T09:30}}`.

## Properties that hold several values

A definition can **hold several values**: tick *Holds several values* when you create it (in Settings › Properties or any *Add property* menu).
Its type is the type of each item, so a select that holds several values is a multi-select and a ref that holds several values is a list of pages; Settings shows it as e.g. *choice · several values*.
Every type but boolean can hold several values, and a built-in key never does.
A key that holds several values takes only a list, and a key of one value takes no list.
A key with no definition takes a single value or a list.
The app's own keys take no list, except a tag's suggested properties ([tags-and-links.md](tags-and-links.md#tags)).

- **Editing.**
  The Block properties drawer and the page's Properties table show each item as a chip with a remove button, and an add control of the item type: a text box or a number (Enter or leaving the field adds what is typed, each part of a text between commas as an item of its own; an item the list already holds is not added twice, Escape drops what is typed, and Backspace in the empty field takes the last item away while another is left), a date, the select's options not yet in the list, or the page picker.
  Removing the last item removes the property.
  The inline chip shows the items, separated by commas, a ref's by their pages' titles.
- **Typing it.**
  `authors:: Ann, Bob` typed in a block, or written in *Edit as Markdown*, sets a key that holds several values to the items `Ann` and `Bob`.
  An item that holds a comma is written in double quotes, `"Doe, Jane"`, and a page link's comma, `[[Smith, John]]`, does not split.
  An item the key's type cannot take keeps the whole line as text.
  Under a key of one value the line is one value, and under a key with no definition it stays text.
- **Copies.**
  Duplicate, a template and a key renamed from its chip carry the list, under a key with no definition too.
- **Files.**
  Files write a page's list as a YAML list in its front matter (`authors: ["Smith, John", "Doe, Jane"]`) and a block's as its `key::` line.
  Importing reads a front-matter YAML list as a list, except under `tags`, `aliases` and `attachments`; under a key of one value the items are joined with commas.
  A bibliography import's `authors` is a list of text, one item per author.
- **Two devices.**
  When two devices change the same list before they sync, the later list wins whole, as for any property: an item one device added can be lost.

## Built-in properties

These back specific features.
Their definitions are fixed: the same in every space, they can't be edited or deleted, and Settings shows them with a lock and a line saying what each is for.

| Key | Type | Used by |
| --- | --- | --- |
| `todo_state` | Select (TODO / DOING / DONE / CANCELLED, which is the cycle order) | Editor task cycle; the [checkbox](editor.md#markdown-surface) in the editor and in every list of tasks; Agenda filter |
| `priority` | Select (1 / 2 / 3) | Editor priority cycle; Agenda filter; priority chip |
| `due_date` | Date | Agenda; *Tasks* panel; date chip |
| `scheduled_date` | Date | Agenda; *Tasks* panel; date chip |
| `completed_at` | Date | The day a task was marked DONE; Completed panel; Agenda filter |
| `created_at` | Date | The day a block became a task; Agenda filter |
| `meeting_date` | Date | A meeting page's date, so *meetings in October* is a date range in Advanced Query |

The repeat properties below, the list style (`listStyle`: bullet / ordered) and the space keys (`space`, `is_space`) are built in too.

A block that holds a priority level or task state outside these options keeps it, and an out-of-range priority shows a neutral badge and sorts after the three levels.
Writing such a value again is refused.

## Repeat properties (recurring tasks)

Five properties drive recurrence on a task:

| Key | Meaning |
| --- | --- |
| `repeat` | The rule: an interval such as `+1w`, `+3d`, `daily`, `weekly`, `monthly` or `yearly`. A leading `+` (the default) shifts from the task's date, `.+` from the day you complete it, and `++` steps from the task's date until it lands after today, so missed occurrences don't pile up. Typed in words, *every 2 weeks* or what the chip says in the app's language, it is saved as the rule it means. |
| `repeat-until` | The last day an occurrence can fall on. |
| `repeat-count` | How many times the task repeats after the first occurrence. |
| `repeat-seq` | With a `repeat-count`, how many repeats have happened so far. Set by the app. |
| `repeat-origin` | Links each occurrence to the first task of its chain. Set by the app. |

Marking a repeating task DONE creates its next occurrence as a new TODO with the shifted dates, right after it, and the completed one stays in the Completed panel and History.
Ticked in a list, its toast says when it is next.
A monthly or yearly repeat that began on the 29th, 30th or 31st falls on the last day of a shorter month and goes back to its own day after it: 31 January, 28 February, 31 March. With `.+`, which counts from the day you finish, it doesn't, nor once the first task of the chain is deleted for good.
The next occurrence carries the task's priority, tags and properties, but not the values the app sets itself, such as `completed_at`.

It also brings a copy of every line under the task, in the same order, with every task in it a TODO again; the completed one keeps its own lines and ticks, and a step left open there stays open.

- A line keeps its text, priority, tags, list style and properties. A picture or file in the text shows in the copy too; a file attached to a line without being in its text stays on the old line.
- A line's own due or scheduled date moves as many days as the task's did: a step due two days before the task stays two days before it. A date in the text or in another property doesn't change.
- A step that repeats is copied once, with its rule, and starts a series of its own. If it was ticked before the task and so made later occurrences among these lines, the newest is copied, on the date the first one had, moved the same way.
- A page nested under the task isn't copied, and a link or `((reference))` to a line keeps pointing at the old one.
- Lines too many for one undo, or holding a value that can't be copied exactly, are left out: the next occurrence is made without them, and the log says why.

One undo takes back the tick, the next occurrence and its lines.
Two devices that complete the same task while offline each make its next occurrence with its lines, and both stay after a sync; delete one. Completing both makes one further occurrence.

A task completed, reopened and completed again makes no second occurrence while the first is still open on that date. With a `.+` rule, completing it again on a later day still makes one, as its date is another.
A repeating task with neither a `due_date` nor a `scheduled_date` is still marked DONE, but makes no next occurrence, and a toast says the repeat needs a date.
Marking several tasks DONE at once makes no next occurrences, and a toast says how many repeating tasks that left without one.

Marking a repeating task CANCELLED asks what becomes of its series:

- **Skip this occurrence** makes the next one with its lines, exactly as DONE does. A task that was DONE and has its next one already gets no second.
- **End the series** makes none. If this task was completed before, the occurrence made from it moves to the Trash with everything under it while it is still open; one undo brings it all back.
- **Keep the task**, or closing the question, leaves the task as it was.

One undo takes the whole answer back.
Where nothing can ask (a cancellation of several tasks at once, typed Markdown such as `todo_state:: CANCELLED`, an import, an agent), cancelling ends the series in the same way.

The Agenda lists the occurrences still to come ([Projected entries](journal-and-agenda.md#projected-future-occurrence-entries)).

Removing `repeat` (`/repeat remove`, its delete button, or its line in *Edit as Markdown*) removes the `repeat-until`, `repeat-count` and `repeat-seq` the task holds with it, in one undo, so a rule set later starts over.
`repeat-seq` and `repeat-origin` have no delete button of their own.

**Recipe: weekly until end of year:** `due_date = 2026-05-22`, `repeat = +1w`, `repeat-until = 2026-12-31`.

## The Property Drawer

The **Block properties** drawer opens with `Ctrl+Shift+P`, the toolbar's *Properties* button, the block menu's *Properties…*, the `+N` pill on a block, or a click on a list chip.
`/assignee`, `/location` and their *Custom…* open it with that field ready and the caret in it, any value it holds selected.
It is a side sheet on the focused block, a bottom sheet on a phone.

- The due and scheduled dates, when set, come first, each with a date field and a clear button.
- Each other property is a row that edits its value in place: a page picker for a ref, a checkbox for a boolean, the date editor for a date, a date and a time for a date and time, the options for a select, item chips for a list, and a field for a number or text, saved on Enter or when you leave it.
  Escape puts back what the field held, and the next one closes the drawer (Android's Back saves what is typed); clearing the field removes the property.
  The × of a row removes the property at once, and the message's *Undo* brings it back; a page's Properties works the same way.
  A number takes a comma or a point (`1,5` is 1.5), and what is not a number is refused with a message and the old value comes back.
  `created_at` and `completed_at` are listed with the others and cannot be removed.
  Values the app keeps for itself, such as a bookmark's place, a page's icon or a list's style, are not listed here or in a page's Properties, and its *Properties N* chip does not count them.
  A property of your own that was already called `icon` is the page's icon now: its value stays and is exported, and *Edit as Markdown* shows it.
- Keys the block's tags suggest show as empty rows ([tags-and-links.md](tags-and-links.md#tags)).
- **Add property** searches the space's properties or creates a new one with a type; `↑` and `↓` choose one, and `Enter` takes the marked one: the property of the name you typed, else the first match, else *Create*, which goes on to the type; on the name of one that is already there it adds nothing.
  The caret then goes to the value of the property you added.
  Nothing is written until you give the value, but for a yes or no, which starts as *No*.
  A ref's page picker takes the same keys, down to *Create*; it lists the journal's days last.
  A name the app keeps for itself, such as `bookmark`, is not offered.
  A page's Properties and a tag's *Properties for tagged blocks* have the same menu.

## Inline display

Set properties appear as chips on the block:

- Up to a small handful of chips render inline; the rest collapse into a *+N* pill, which opens the Block properties drawer.
- A long value is cut with *…*, and its tooltip has all of it; the open-link button stays.
- Click a chip's key to rename the key, and its value to open the inline editor for that property: the options for a select, the page picker for a ref, the date editor for a date, a date and a time for a date and time, and a text field for the rest.
  It opens under the chip, or in a sheet on a phone.
  Enter, a click elsewhere or Android's Back saves what you typed; Escape drops it.
  What cannot be saved stays in the field with the reason under it; a second click elsewhere drops it.
  A key the block already has is refused as a new name, so no value is overwritten.
- Priority, due and scheduled dates have their own chips: the priority label, and a date chip per kind, a flag for the due date (red once past, amber today, neutral once the task is finished or cancelled) and a calendar with a clock for the scheduled date (neutral: colour is for urgency).
- A ref chip shows its target's current title (a rename shows at once); clicking the title opens the target.
  A Ctrl or middle click opens it in a new tab, as on a link.
  A boolean chip shows a box with *Yes* or *No*; clicking the value ticks it.
- A date reads as it does on a due date's chip (*Tomorrow*, *Dec 1*), with the whole date in its tooltip.

A property change shows at once everywhere: the *Tasks* and *Completed* panels, References and the Agenda refresh themselves.

## Inline syntax (`::`)

Type `::` at the start of a line in a block to open the property picker.
Pick a property key, or *Create* for a new one (this inserts the text `key::` plus a trailing space), then type its value.
Once the key and its space are in, a property with fixed choices offers them in a list; it narrows as you type, and closes on a text none of them holds.
When the block is saved (on blur, or when focus moves to another block), any line that is *exactly* `key:: value` becomes a property and the line is removed from the block's text.
Inline lines follow the same rules as imported files:

- The whole line (after trimming) must be `key:: value`, a space or a tab after the `::`.
  A `::`-plus-space appearing mid-sentence, or `::` without a following space (`std::vector`), never matches.
- Keys are 1–64 characters of the letters a to z, digits, `-` and `_`; one with [letters beyond a to z](#names-with-letters-beyond-a-to-z) only where the space has it already.
  A key names the built-in key or definition it matches ignoring case and treating `-` and `_` alike, and is stored in that spelling: `Priority::` sets the priority, `due-date::` the due date.
  There are no aliases: `due::` is its own key, not `due_date`.
  A key that matches two definitions this way is kept as typed.
- The value must fit the key's type: a select value must be one of its options, a number must parse, a date must be `YYYY-MM-DD`, a date and time takes a day and a time (read in the device's time zone unless it carries an offset), a boolean is exactly `true` or `false`, and `repeat` must be a valid rule.
  A ref key takes a block id, a `[[Title]]` or a plain title of a page in the block's space (by title, ignoring case, then by alias; the oldest page where several match).
  A key with no definition is written as text, a date and a ref (as its block id) included; no definition is created for it, so it won't appear in Settings › Properties until you declare it.
  Declare the key in Settings › Properties or any *Add property* menu: a date to have its values read as dates, a ref to have them read as pages (shown by title, opened by a click, matched by a ref filter and exported as `[[Title]]`).
  Until a key is declared a date, a day under it is not in the agenda, and a before or after filter, the References panel's date filter and sort, and a query's `date:` do not match it; a search or a Pages filter for the exact day (`prop:deadline=2026-03-04`) does.
  The "Blocked by" indicator on a task, and the warning on completing one, read `blocked_by` as a ref, so they show only where `blocked_by` is declared a ref.
- If the key already has a value on the block, the line replaces it.
- The line is removed as you leave the block, and the rest of the text is saved at once.
  If its property is refused (a value that doesn't fit the type, a bad option or rule), the line comes back as literal text, and a single "Kept as text: …" toast names each such line (for a date, with how to write it; for a bad `repeat` rule, the toast says what is wrong with it).
- A key with no value stays text.
- The keys the app manages are never parsed inline, in any spelling; those lines stay literal.
  The list is `space`, `is_space`, `template`, `attachments`, `created_at`, `completed_at`, `repeat-seq` and `repeat-origin`.
  The repeat rule itself (`repeat`, `repeat-until`, `repeat-count`) is an ordinary property line here, as on every markdown surface.
- Lines inside fenced code blocks are never treated as property lines.

Several property lines in one block (soft line breaks via Shift+Enter) each become a property.
Pasted multi-paragraph content is split into separate blocks before saving and is not read for property lines; imported files are.

## Names with letters beyond a to z

A new property's name keeps to the letters a to z, digits, `-` and `_`: the app, an import and an AI agent refuse any other (`Größe`, `状态`).
A later release will let you make one, once your devices can all handle it; from version 1.2.0 on, a property that comes from such a device works like any other.
Its value can be set, changed and cleared, with history, undo and redo; the next occurrence of a repeating task and a duplicated block keep it; filters, queries and boards find it; Edit as Markdown, the Markdown mirror, a paste and an import read its line.

- A space has such a name once it declares it or a block of it, one in the Trash included, holds a value under it.
  There the name may also go on other blocks, and a name a block holds may be declared.
  Once the last value of a name with no definition is cleared, the space has it no longer, and only undo brings it back.
  In a space that has not, a line `Größe:: 5` is text, whatever file or page it came from.
- A letter such as `ö` can be stored as one sign or as an `o` and a mark.
  A name typed, read from a file or given by an agent in either form is the name the space has.
  Should a space have received both forms, they are two properties.
  A query or filter you type by hand compares the name exactly, as it does for case.
- Case, and `-` for `_`, count in such a name: `größe` is not `Größe`.
- A line of a block's text that only looks like such a property gets a `\` in front in Edit as Markdown and in the mirror, if the space has the name.
- Version 1.1.2 and older show such a property but cannot change it, and keep no record of its changes in the history.

## Where to manage definitions

Definitions belong to a space: each space declares its own keys, and a key's type in one space says nothing about it in another.
They sync with the space to your other devices; when two devices change the same key before they sync, the later change wins.
A value a block already holds under a key whose type changes on another device is read again under the new type once it arrives.
A new space starts with the built-ins plus editable `status` (select: active, paused, done, archived), `url`, `effort` (select: 15m to 1d), `assignee` and `location`; it does not copy another space's definitions.

**Settings › Properties** lists the property definitions of the space picked in its *Properties in* selector (the active space by default), each with its type and how many of that space's blocks use it (blocks in the Trash left out).
Yours come first; *Built-in properties* unfolds the others, and is open while one of them has values that don't fit.
A search box filters the list, and you can create a definition from there.
The `agaric://settings/properties` deep link opens it too.
Tapping a definition you created opens its sheet (a dialog on a wide screen, a bottom sheet on a phone): its name, its description and, for a select, its options, saved together, then *Change type…*, *Merge into another property…*, *Copy to another space…* and *Delete property*.
A built-in definition shows a lock and opens no sheet.
Its name is in the app's language wherever the property shows; a query and an import still take its key.
*Delete property* on one that blocks have says how many have it and offers the merge instead; a delete is refused while a block of that space uses the key, one in the Trash included, so a definition showing 0 uses can still be refused, and the refusal says so.
Copying keeps a definition the target already has under that key and says so.
Each create, options edit, description, delete and copy offers Undo on its toast.

**Description**, in a definition's sheet, is your note on what the property is for; the list shows it under the property's name, and every built-in has one written by the app.
Clearing the box removes it.
A rename, a type change and a copy to another space keep it, a merge keeps the target's, and an export writes it to the space's `.agaric/space.json`, which a folder import restores.

The actions below change every block of the space that holds the key, the Trash included, and offer Undo on their toast.
Merge, *Change type…* and the actions on values that don't fit show their counts before you confirm, and ask again if the counts change meanwhile.

**Options**, in a select's sheet, lists its options one per row: add, remove and reorder them, then *Save*.
Renaming a saved option in place also renames that value on every block at once, without Save; the page's Properties table offers the same rename from its options editor.
A rename is refused onto a name the select already lists, or that any block of the space holds.
History lists it as *Property option renamed*, `key: old → new`.

**Rename**, a new *Name* in the sheet, moves a definition and every value under it to a new key, and every tag that lists the key ([Properties for tagged blocks](tags-and-links.md)) lists the new one.
The new key must be free in that space: not a built-in, not a key the app keeps for itself (`template`, `accent_color`, …; those are never renamed either), not declared, and not held by any block.
Spaces in a name you type, for a new property or a renamed one, become hyphens (`Reading time` is `Reading-time`), and a name with any other sign a key cannot hold is refused under the field, as is a new one with [letters beyond a to z](#names-with-letters-beyond-a-to-z).
A name that differs from a property's only in case, spaces, `-` or `_` is that property (`Due Date` is `due_date`), not a second one.
**Merge into…** folds one definition into another of the same type: each value moves to the target key, a block that already holds the target keeps its own value and loses the merged one, and a select target gains the merged key's options it lacks; the merged definition goes away, and a tag that lists it lists the target.
Undoing a merge restores each moved value as it was before the merge, so an edit made to it since is lost.
A saved query or filter that names the old key in its text is not rewritten.
A value another device writes under the old key before it receives a rename or merge can stay under the old key, or be lost; if it stays, declare that key again with the same type and merge it in.

**Change type…** converts every value under a key to another type, and keeps each value the new type cannot hold as it is, as a value that doesn't fit.
A value becomes a number when its text is one (spaces around it ignored, `1e3` allowed), a boolean when it is exactly `true` or `false`, a date when it is exactly `YYYY-MM-DD` and a real day, a date and time when it is a day and a time (`2026-11-14T09:30`, read in the device's time zone unless it carries an offset), and a ref when it is a block id.
Numbers and booleans never become each other, and any value becomes text or a URL as it reads (a ref as its block id, a date and time as local time with its offset).
A date and time becomes a date as its day in the device's time zone; the preview shows the time it drops.
A date never becomes a date and time by itself: it doesn't fit, and **Convert…** on a Date & time key offers *Set all N to* a time, which gives each such day that local time (a day where that time doesn't exist, skipped by a daylight-saving change, is left as it is and named).
Changing to select asks for the options; a value outside them doesn't fit.
The dialog's two tabs list the blocks whose values convert and those that don't fit.
A value that doesn't fit is never read as the new type: the agenda, a query's sum and other readers of that type skip it.
*Holds several values* turns a key into a list or back, alone or with its type.
Turning values into lists asks where to split each text: at commas, at semicolons, or not at all (each value becomes a one-item list).
Turning lists into text or a URL asks how to join each list's items, with commas, with semicolons, or not at all; under any other type, or without a join, a one-item list becomes its item and a longer one doesn't fit.
When the item type changes, a list converts when every item does.
A built-in or app-internal key's type cannot change.
History lists the change as *Properties rewritten*, `key: old → new`.

**Values that don't fit.**
A key whose values don't all fit it shows a "N don't fit" badge beside its use count in Settings › Properties, counting the live blocks.
A value doesn't fit when the key's type cannot hold it (text under a date, a day alone under a date and time, a number under a text key) or, for a select, when its text is not one of the options; a ref under a text or a select key is its block id as text, held to a select's options like any other text.
A key that holds several values takes a value only as a list whose every item fits, and a key of one value takes no list.
The badge opens a list of each value with its page and block, why it doesn't fit, and whether the block is in the Trash.
From there:

- **Remove** takes them all off their blocks.
- **Add to options**, on a select you defined, adds their texts to its options, after the ones it has.
- **Convert…** lists each distinct value once, with how many blocks hold it, and takes a replacement for each in the key's own editor (a date, a number, Yes or No, an option, or text); a value left empty stays as it is.
  A replacement the key cannot hold is refused with the reason.
  A ref key's values cannot be converted.
- **Move to…** moves the values to another property you defined (not a ref) on the same blocks, each read as that property's type reads it; a value stays where its block already has that property or where it doesn't fit there either.

History lists a removal or a conversion as *Properties rewritten* with the key, and a move with both keys.
A built-in key's values can be removed, converted or moved but its options are fixed.

**A value that doesn't fit is marked where it shows.**
Its chip takes the warning tone, and its chip, its row in the page's Properties table and its field in the Block properties drawer carry a warning mark that opens Settings › Properties on the key's values that don't fit.
The value shows as it is stored even where the editor takes another type: text under a number key as text, text under a boolean key beside the checkbox, text under a ref key on the page picker, and a select's value outside its options as the selected item, which cannot be picked again.
Leaving such a value without changing it writes nothing; an edit saves as usual.

## Pitfalls to know

- **A new definition can't contradict values you already have.**
  Creating a definition is refused when values already stored under the key would not fit the type you picked (declaring `year` a number while some blocks hold `year:: circa 1920`); the message names the key, how many values are in the way, and their shape.
  Otherwise those values would not fit, every later text edit of `year` would be refused, and the definition could not be removed while they exist.
  A date is the exception when every value under the key is a day (`2026-03-04`), and a ref when every value is the id of a block of the space: each becomes a date or a ref.
  A bibliography import instead leaves such a key undeclared and says so in its warnings.
- **Moving a page to another space** drops each value the target space defines differently, after a preview; the page's history restores them, and [spaces.md](spaces.md) gives the limits.
  A value stays when its key is built in, when both spaces define the key the same way, or when neither defines it.
  The move covers the page's blocks, trashed ones included; a nested page keeps its own space.
- **Select options are part of the definition, not the value.**
  Removing an option leaves the values that hold it alone; only renaming an option changes them.
- **A repeat needs a due or scheduled date.**
  Without one, nothing is projected, and marking the task DONE, or skipping it, makes no next occurrence.
