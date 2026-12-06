<!-- markdownlint-disable MD060 -->
# Properties

Every block in Agaric can carry typed properties.
Some properties are built in (and drive features like the agenda); the rest are user-defined.

## Value types

| Type | What you get |
| --- | --- |
| **Text** | Free text. |
| **Number** | Plain integer or decimal; numeric sort. |
| **Date** | ISO-8601 date. Inline date editor accepts natural language (`today`, `+3d`, `Apr 15`, `next monday`). |
| **Date & time** | A moment: a day and a time to the minute, shown and edited in your device's time zone (see *Date and time* below). |
| **Boolean** | Toggle. |
| **Select** | Pick one of a fixed list of options; the option list lives on the property definition (edit via the property drawer). |
| **Ref** | Reference to another page, picked from the page picker (it lists pages, not tags); resolved by ULID so renames don't break it. |
| **URL** | Declares that a key holds a link. Stored and edited as text — that is all the engine enforces. Opening is decided by the value, not the declaration: any property value that parses as `http`, `https` or `mailto` gets an open-link control on its inline chip, whatever its declared type. |

Properties are defined once (key + type + optional configuration like select options, and a description of what the property is for); thereafter you can set the property on any block via the **Property Drawer**, the slash menu, or by typing `key::` inline in the editor.

## Date and time

A **Date & time** property (`datetime`) holds a moment, such as a meeting's start.
It is stored as that moment in UTC (`2026-11-14T08:30Z`) and always shown and edited in your device's time zone, so a device set to another zone shows the same moment at its own local time.
Built-in dates (`due_date`, `scheduled_date`, `meeting_date`, …) stay dates: the Agenda, reminders and the Tasks fields are unchanged, and a date-and-time property never shows in the Agenda.

- **Editing.**
  The property drawer, the page's Properties table and a list's add control take a date and a time; the inline chip takes `2026-11-14 09:30`.
  A time is to the minute.
- **Typing it.**
  `start:: 2026-11-14T09:30` (or with a space instead of `T`) under a key declared Date & time is read in your device's time zone; a time with an offset (`+01:00`) or `Z` is read as written.
  A day alone, `2026-11-14`, is not a date and time: the line stays text.
- **Files.**
  Export, the mirror and *Edit as Markdown* write the moment in local time with its offset, `start:: 2026-11-14T09:30+01:00`, also in front matter, so the file names the exact moment wherever it is read.
  An imported value is a date and time only under a key the space declares Date & time: a value with no zone is read in the importing device's zone, one with an offset or `Z` is converted, and seconds are dropped (an import warns when they were not `:00`).
  Under an undeclared key it stays text, as before.
  Obsidian's documentation shows its *Date & time* property without a zone (`2020-08-21T10:30:00`) and says nothing of offsets, so whether Obsidian reads an exported value with an offset as a date and time is not documented.
- **Searching.**
  A day alone means that whole day in your device's time zone: `prop:start=2026-11-14` matches any time that day.
  This holds everywhere a property filter takes a day: Search, query blocks (the older `{{query property:…}}` form too), the query builder, the Pages view's filters and the References panel's property filter.
  Where a filter compares, `>` is after that day and `<` before it, and a date and time compares moments: `{{query property:start>2026-11-14T09:30}}`.
  Search's `prop:` takes `=` only, so it matches a day or an exact minute.
  Where a key is a date in one space and a date and time in another, a day matches each value as its own kind.

## Properties that hold several values

A definition can **hold several values**: tick *Holds several values* when you create it in Settings › Properties or from the page's Properties table.
Its type is the type of each item, so a select that holds several values is a multi-select and a ref that holds several values is a list of pages; Settings shows it as e.g. *select · several values*.
Every type but boolean can hold several values, and a built-in key never does.
A key that holds several values takes only a list, and a key of one value takes no list.
A key with no definition takes any value, a list of text or numbers too, as an imported YAML list writes one; a key the app keeps for itself takes no list, but for a tag's `tag_properties` ([tags-and-links.md](tags-and-links.md#tags)).

- **Editing.**
  The property drawer and the page's Properties table show each item as a chip with a remove button, and an add control of the item type: a text box (Enter adds), a number, a date, the select's options not yet in the list, or the page picker.
  Removing the last item removes the property.
  The inline chip shows the items, separated by commas, a ref's by their pages' titles.
- **Typing it.**
  `authors:: Ann, Bob` typed in a block, or written in *Edit as Markdown*, sets a key that holds several values to the items `Ann` and `Bob`.
  An item that holds a comma is written in double quotes, `"Doe, Jane"`, and a page link's comma, `[[Smith, John]]`, does not split.
  An item the key's type cannot take keeps the whole line as text.
  Under a key of one value the line is one value, as before.
- **Copies.**
  Duplicate, a template and a key renamed from its chip carry the list, under a key with no definition too.
- **Files.**
  A page's list is a YAML list in its front matter, `authors: ["Smith, John", "Doe, Jane"]`, in an export, the mirror's file and *Edit as Markdown*, and a YAML list in an imported file's front matter is a list item for item, under any key but `tags`, `aliases` and `attachments`; under a key of one value its items are joined by commas, as before.
  A block's list is its `key::` line.
  A line under a key with no definition stays text, since nothing on it says it is a list; Duplicate and a template still copy a list such a key holds as the list.
  A bibliography import's `authors` is a list of text, one item per author.
  Values imported before lists, joined into one text, stay as they are: import the files again, or turn the key into a list with *Change type…*.
- **Two devices.**
  When two devices change the same list before they sync, the later list wins whole, as for any property: an item one device added can be lost.

## Built-in properties

These back specific features.
Their definitions are fixed: the same in every vault, they can't be edited or deleted, and Settings shows them with a lock and a line saying what each is for.

| Key | Type | Used by |
| --- | --- | --- |
| `todo_state` | Select (TODO / DOING / DONE / CANCELLED — that order is the cycle) | Editor task cycle; Agenda filter |
| `priority` | Select (1 / 2 / 3) | Editor priority cycle; Agenda filter; visual chip |
| `due_date` | Date | Agenda Due panel; date-property colour |
| `scheduled_date` | Date | Agenda Due panel; date-property colour |
| `completed_at` | Date | Done panel; Agenda filter |
| `created_at` | Date | Agenda filter; History timestamps |
| `meeting_date` | Date | A meeting page's date, so *meetings in October* is a date range in Advanced Query |

The repeat properties below, the list style (`listStyle`: bullet / ordered) and the space keys (`space`, `is_space`) are built in too.

A block that holds a priority level or task state from before these options were fixed keeps it, and an out-of-range priority shows a neutral badge and sorts after the three levels.
Writing such a value again is refused.

A space that defined `meeting_date` itself before it was built in sees the built-in Date instead; a value it holds that is not a date shows among the values that don't fit.

A new vault also starts with a few ordinary definitions you can edit or delete: `status`, `url`, `effort`, `assignee` and `location`.
The `due` definition, which duplicated `due_date`, is gone from every vault; a value a block holds under `due` stays, as an undeclared property.

## Repeat properties (recurring tasks)

Five properties drive recurrence on a task:

| Key | Meaning |
| --- | --- |
| `repeat` | The rule. Examples: `+1w`, `.+1w`, `++1w`, `+3d`, `daily`, `weekly`, `monthly`, `yearly`. The leading prefix is the mode (see below). |
| `repeat-until` | A cut-off date — projection stops once `current > until`. |
| `repeat-count` | Total number of occurrences. |
| `repeat-seq` | How many have already fired (incremented when DONE rolls the task forward). |
| `repeat-origin` | The original anchor date — preserved so `.+` mode can re-anchor on completion. |

For the `+` / `.+` / `++` mode semantics, see [journal-and-agenda.md](journal-and-agenda.md) → *Projected entries*.

Marking a repeating task DONE rolls it forward: a new occurrence is generated, `repeat-seq` increments, and the previous occurrence stays as a completed entry in History / the Done panel.

Removing `repeat` (`/repeat remove`, its delete button, or its line in *Edit as Markdown*) removes the `repeat-until`, `repeat-count` and `repeat-seq` the task holds with it, in one undo, so a rule set later starts over.
`repeat-seq` and `repeat-origin` have no delete button of their own; only recurrence writes them.

**Recipe — weekly until end of year:** `due_date = 2026-05-22`, `repeat = +1w`, `repeat-until = 2026-12-31`.

## The Property Drawer

Opens via `Ctrl+Shift+P` or the toolbar's Properties button.
A slide-out sheet (mobile = bottom sheet) on the focused block.

- **Built-in date fields** at the top — `due_date`, `scheduled_date`, plus `completed_at` and `created_at` (read-only).
- **Custom property rows** below — one row per property.
  The editor switches by type: text input, number input, date picker, checkbox, dropdown (with edit-options affordance), page picker.
- **Add a property** with the "+" button → **AddPropertyPopover** (search existing definitions, or create new with type picker).
- **Blur-to-save** — closing the drawer or moving focus commits the change.

## Inline display

Set properties appear as chips on the block:

- Up to a small handful of chips render inline; the rest collapse into a *"+N"* badge.
- Click a chip's key to rename the key, and its value to open the inline editor for that property.
- Priority, due and scheduled dates have their own chips: the priority label, and a date chip per kind, a flag for the due date (red once past, amber today) and a calendar with a clock for the scheduled date (neutral: colour is for urgency).
  A property chip is outlined, `key: value`, with no fill, so it never reads as a tag.
- A ref chip shows its target's current title (a rename shows at once); clicking the title opens the target.
  A boolean chip says *Yes* or *No*; clicking it opens the Property Drawer, where the value is a checkbox.

## Inline syntax (`::`)

Type `::` inside a block to open the **PropertyPicker**.
Pick an existing property key (this inserts the text `key::` plus a trailing space), then type its value.
When the block is saved — on blur, or when focus moves to another block — any line that is *exactly* `key:: value` is committed to the property system and the line is stripped from the block's text.

The parsing rules match the Logseq/Markdown importer, so inline entry and file import agree on what a property line is:

- The whole line (after trimming) must be `key:: value`, a space or a tab after the `::`.
  A `::`-plus-space appearing mid-sentence, or `::` without a following space (`std::vector`), never matches.
- Keys are 1–64 characters of letters, digits, `-`, `_` — the same alphabet the backend enforces.
  A key names the built-in key or definition it matches ignoring case and treating `-` and `_` alike, and is stored in that spelling: `Priority::` sets the priority, `due-date::` the due date.
  There are no aliases: `due::` is its own key, not `due_date`.
  A key that matches two definitions this way is kept as typed.
- The value is stored per the key's **definition type**: text and select keys store the text (select values must be one of the defined options); number keys parse the value as a number; date keys require the `YYYY-MM-DD` shape; date-and-time keys take a day and a time, read in the device's time zone unless they carry an offset; boolean keys accept exactly `true` or `false`; `repeat` must be a rule the recurrence engine reads.
  A value that doesn't fit the key's type leaves the line as literal text.
  A ref-typed key takes a block id, a `[[Title]]` or a plain title of a page in the block's space (by title, ignoring case, then by alias; the oldest page where several match).
  A key with no definition is written as text — no definition is created for it, so it won't appear in Settings → Properties until you declare it.
- If the key already has a value on the block, the inline write **updates** it (same upsert as the drawer).
- A line is stripped **only after its property write succeeds.**
  If the write is rejected (invalid select option, unparseable number, backend error), the line stays as literal text — nothing you typed is lost — and a single "Kept as text: …" toast names each such line (for a bad `repeat` rule, the toast says what is wrong with it).
- **Empty values are not committed.**
  `key::` (with the trailing space but no value) followed by blur writes nothing and the text stays literal (the backend rejects empty property values).
- Reserved, exporter-managed keys are never parsed inline, in any spelling; those lines stay literal.
  The list is `space`, `is_space`, `template`, `created_at`, `completed_at`, `repeat-seq` and `repeat-origin`.
  The repeat rule itself (`repeat`, `repeat-until`, `repeat-count`) is an ordinary property line here, as on every markdown surface.
- Lines inside fenced code blocks are never treated as property lines.

Multiple property lines in one block (soft line breaks via Shift+Enter) are supported — each is committed and stripped independently.
Pasted multi-paragraph content is split into separate blocks before saving and is not property-parsed; the importer handles property lines in imported files.

## Property change events

When a property value changes, downstream surfaces (DuePanel, DonePanel, LinkedReferences, Agenda) auto-refresh — you don't need to navigate away and back.

## Where to manage definitions

Definitions belong to a space: each space declares its own keys, and a key's type in one space says nothing about it in another.
They sync with the space to your other devices; when two devices change the same key before they sync, the later change wins.
A value a block already holds under a key whose type changes on another device is read again under the new type once it arrives.
A new space starts with the built-ins plus editable `status` (select: active, paused, done, archived), `url`, `effort`, `assignee` and `location`; it does not copy another space's definitions.

**Settings → Properties** lists the property definitions of the space picked in its *Definitions in* selector (the active space by default), each with its type and how many of that space's blocks use it (blocks in the Trash left out).
From there you can create a definition.
Tapping a definition you created opens its sheet (a dialog on a wide screen, a bottom sheet on a phone): its name, its description and, for a select, its options, saved together, then *Change type…*, *Merge into another property…*, *Copy to another space…* and *Delete property*.
A delete is refused while a block of that space uses the key.
A block in the Trash still counts against a delete, so a definition showing 0 uses can still be refused, and the refusal says so.
Copying keeps a definition the target already has under that key and says so.
Each create, options edit, description, delete and copy offers Undo on its toast.
A built-in definition shows a lock and opens no sheet.

**Description**, in a definition's sheet, is your note on what the property is for, in your own words; the list shows it under the property's name, and every built-in has one written by the app.
Clearing the box removes it.
A rename, a type change and a copy to another space keep it, a merge keeps the target's, and an export writes it to the space's `.agaric/space.json`, which a folder import restores.
When two devices change it before they sync, the later change wins.

**Options**, in a select's sheet, lists its options one per row: add, remove and reorder them, then *Save*.
Each saved option can also be renamed in place, which also renames that value on every block of the space, the Trash included, at once and without Save.
The page's own Properties table offers the same rename from its options editor, and the open page shows the new name straight away.
A rename is refused onto a name the select already lists, or that any block of the space holds (one left over after its option was removed).
Undo on its toast renames back, on every block holding the new name then, while a block changed to another value since keeps it; it follows a later rename of the key, and is refused when the definition was deleted, is no longer a select, or lists the old name again.
Undoing an earlier change to a block's value lands it on the option's new name.
History lists the rename as *Property option renamed*, `key: old → new`.

**Rename**, a new *Name* in the sheet, moves a definition to a new key, with every value the space's blocks hold under the old one, the Trash included.
The new key must be free in that space: not a built-in, not a key the app keeps for itself (`template`, `accent_color`, … — those are never renamed either), not declared, and not held by any block.
**Merge into…** folds one definition into another of the same type: each value moves to the target key, a block that already holds the target keeps its own value and loses the merged one, and a select target gains the merged key's options it lacks; the merged definition goes away.
The dialog first shows how many values move and how many are removed, blocks in the Trash counted too; if those counts change before you confirm, it shows the new ones and asks again.
Both offer Undo on their toast, which puts the old key, its values and the target's options back (undoing a merge restores each moved value as it was before the merge, so an edit made to it since is lost), and undoing an earlier change to a block's value lands it under the key it lives under now, whether this device or another renamed or merged it since.
A saved query or filter that names the old key in its text is not rewritten.

**Change type…** converts every value the space's blocks hold under a key, the Trash included, to another type, and keeps each value the new type cannot hold as it is, as a value that doesn't fit.
A value becomes a number when its text is one (spaces around it ignored, `1e3` allowed), a boolean when it is exactly `true` or `false`, a date when it is exactly `YYYY-MM-DD` and a real day, a date and time when it is a day and a time (`2026-11-14T09:30`, read in the device's time zone unless it carries an offset), and a ref when it is a block id (whether or not that block exists; one that does not is not shown).
Numbers and booleans never become each other, and any value becomes text or a URL as it reads (a ref as its block id, a date and time as local time with its offset).
A date and time becomes a date as its day in the device's time zone; the preview shows the time it drops.
A date never becomes a date and time by itself: it doesn't fit, and **Convert…** on a Date & time key offers *Set all N to* a time, starting at 00:00, which gives each such day that local time in one change with Undo (a day where that time doesn't exist, skipped by a daylight-saving change, is left as it is and named).
Changing to select asks for the options; a value outside them doesn't fit.
The dialog shows how many values are converted and how many don't fit, and its two tabs list the blocks holding each; if the values change before you confirm, it shows the new counts and asks again.
A value that doesn't fit is never read as the new type: the agenda, a query's sum and other readers of that type skip it.
Undo on the toast puts back the old type, and each value the change converted to another form, even on a block changed since.
Any other value stays as it is, and doesn't fit when the old type cannot hold it.
Undoing an earlier change to a block's value converts it to the key's type now, and keeps it as a value that doesn't fit when that type cannot hold it.
*Holds several values* turns a key into a list or back, alone or with its type.
Turning values into lists asks where to split each text: at commas, at semicolons, or not at all (each value becomes a one-item list).
Turning lists into text or a URL asks how to join each list's items, with commas, with semicolons, or not at all; under any other type, or without a join, a one-item list becomes its item and a longer one doesn't fit.
When the item type changes, a list converts when every item does.
The preview counts nothing until you choose.
A built-in or app-internal key's type cannot change.
History lists the change as *Properties rewritten*, `key: old → new`.
A value another device writes under the old type before it receives the change, and the new type cannot hold, is kept as a value that doesn't fit.

**Values that don't fit.**
A key whose values don't all fit it shows a "N don't fit" badge beside its use count in Settings › Properties, counting the live blocks.
A value doesn't fit when the key's type cannot hold it (text under a date, a day alone under a date and time, a number under a text key) or, for a select, when its text is not one of the options; a ref fits a text or a select.
A key that holds several values takes a value only as a list whose every item fits, and a key of one value takes no list.
The badge opens a list of each value with its page and block, why it doesn't fit, and whether the block is in the Trash, whose values are counted apart.
**Remove** takes them all off their blocks, the Trash included, in one change; if the values change before you confirm, the dialog shows the new counts and asks again.
On a select you defined, **Add to options** adds their texts to its options, sorted after the ones it has.
**Convert…** lists each distinct value once, with how many blocks hold it and how many of those are in the Trash, and takes a replacement for each: a date picker for a date, a date and a time for a date and time, a number for a number, Yes or No for a boolean, one of the options for a select with options, and text for the rest, starting from the value itself.
A value left empty stays as it is; the others are replaced on every block holding them, the Trash included, in one change.
A replacement the key cannot hold is refused with the reason, and if a value's blocks change before you confirm, the dialog shows the new counts and asks again, keeping what you typed.
A ref key's values cannot be converted.
**Move to…** picks another of the space's properties you defined, other than a ref, and moves the values there on the same blocks, the Trash included, in one change: each is read as that property's type reads it (a number or a boolean becomes its text under a text property), and before you confirm the dialog counts how many move, how many stay because their block already has that property, and how many stay because they don't fit it either; if the values change before you confirm, it counts again and asks again.
All four offer Undo on their toast; History lists a removal or a conversion as *Properties rewritten* with the key, and a move with both keys.
A built-in key's values can be removed, converted or moved but its options are fixed.

**A value that doesn't fit is marked where it shows.**
Its chip on a block, in blocks and in page mode, takes the warning tone, and its chip, its row in the page's Properties table and its field in the Property Drawer carry a warning mark that opens Settings › Properties on the key's values that don't fit.
The value shows as it is stored even where the editor takes another type: text under a number key as text, text under a boolean key beside the checkbox, text under a ref key on the page picker, and a select's value outside its options as the selected item, which cannot be picked again.
Leaving such a value without changing it writes nothing; an edit saves as usual.
Chips are marked once the space's definitions have loaded.

A rename and a merge reach your other devices with the space.
A value another device writes under the old key before it receives the rename may stay under the old key, undeclared, or be lost to the rename, depending on the order the devices' changes merge; if it stays, declare that key again with the same type and merge it to fold it in.
When two devices rename the same key to different names before they sync, the blocks end up holding both keys and both definitions exist; merging one into the other loses nothing.
The same view is also reachable via the `agaric://settings/properties` deep link.

## Pitfalls to know

- **A new definition can't contradict values you already have.**
  A definition applies to every block of its space, and it can't be removed again while any value under that key exists there.
  Declaring `year` as `number` while some blocks hold `year = "circa 1920"` would therefore reject every later text edit of `year` anywhere, leave those values not fitting it, and leave you unable to withdraw the definition.
  So creating a definition is **refused** when values already stored under the key would not fit the type you picked; the message names the key, how many values are in the way, and what shape they are stored in.
  Declaring a type that every existing value already satisfies (all your `year` values are numbers) is allowed and does exactly what you'd expect.
  A bibliography import behaves differently on purpose: it leaves such a key undeclared and reports the skip in its warnings rather than refusing the whole import.
- **Moving a page to another space drops each value the target space defines differently.**
  A value stays when its key is built in, when both spaces define the key with the same type and options, or when neither defines it.
  Every other value, declared in only one of the two spaces or with another type or other options, is removed by the move.
  The move covers the page and its blocks, trashed ones included; a nested page keeps its own space.
  Before it drops anything, *Move to space* lists each property it would remove with its count, and each one expands to the pages and blocks holding the values.
  One undo moves the page back and restores them.
  A move that would remove more values than one undo can restore, counting the moves too, is refused; move fewer pages at a time.
- **Select options are part of the definition, not the value.**
  Removing an option leaves the values that hold it alone; they keep their text.
  Only *Rename* changes the values with the option.
- **Repeat with no `due_date` or `scheduled_date` doesn't project.**
  A repeat rule needs at least one anchor date to know where to start.
- **`repeat-seq` is mutated automatically** when a task is DONE.
  Hand-editing it can confuse the projection.
- **Natural-language date input** is local to the inline date editor; the underlying storage is always ISO-8601.
