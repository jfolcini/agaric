<!-- markdownlint-disable MD060 -->
# Pickers & Slash Menu

Inline pickers let you reference other content or insert structure without leaving the keyboard.
Each is triggered by typing a character (or pair) in the editor.
The trigger characters are **not user-rebindable**; [Keyboard](keyboard.md#whats-not-rebindable) documents the other keys that are fixed.

## The pickers

| Trigger | Picker | What it inserts | When to use |
| --- | --- | --- | --- |
| `[[` | Page links | A page-link chip pointing at the page you pick. Typed as `![[` in an empty block, the pick is an embed of the page instead ([tags-and-links.md](tags-and-links.md#embeds)). | "Link to my project plan" / cross-reference |
| `@` | Tags | An inline tag chip (e.g. `@urgent`). | Lightweight tagging inline in a sentence |
| `#` | Tags | The same tag chip. Opens only where `#` starts a tag (at the start of the text or after a space); typed tags need no pick ([tags-and-links.md](tags-and-links.md#tags)). | Tagging as you type |
| `((` | Block references | A *block reference*: a one-line chip carrying the target block's title. A link with a nicer label: no children, no live content. For the block's actual content, use `/embed`. | Point at a definition or a decision |
| `{{` | Queries & embeds | *Insert query…* (opens the visual query builder) and *Insert embed…*. Typing `{{embed` searches blocks and pages and writes the embed; anything else after `{{` is hand-written `{{query …}}` syntax, with ghost-text completion. | Embedded queries and embeds without the slash menu |
| `/` | Slash commands | Tasks, dates, structure, formatting, properties, queries, repeat rules: see the catalog below. | Insert structure or quickly set metadata |
| `::` | Properties | The property keys used in the space, most used first; as you type also the defined ones no block holds yet, and *Create* for a name no key has; inserts `key::` for you to type the value, or to pick it from a list where the property has fixed choices, again after each comma where it holds several. Opens only at the start of a line, where a property is read, so `::` in a sentence and a name typed before its colons (`Status::`) stay as typed ([properties.md](properties.md#inline-syntax-)). | Set a property in flow |
| `:` | Emoji | The matching emoji, replacing the `:shortcode`. Needs a letter and one more character after the colon, or `+1` / `-1`, and a space or the start of the block before it, so `3:30`, `:30`, `http://` and `::` stay plain text. Typing the closing colon of a whole name (`:joy:`, `:x:`), GitHub's names among them (`:tada:`), converts it without the popup. Can be turned off in Settings → Editor. | `:tada` → 🎉 |

The popups share the same look and keys: `↑ ↓` to move, `Enter` or `Tab` (or a click) to pick, `Esc` to close; `Space` types into the query, so `[[multi word page` works.
The first row is chosen until you move; a mouse left lying over the list chooses nothing until it moves.
`Enter` or `Tab` pressed while the results still load picks the first one when they arrive, in the place it was pressed: you can keep typing after it. Leaving the block before then, or editing what you searched for, keeps the text as you typed it.
The popup sits near the trigger and flips to stay on screen; scrolling its line out of view closes it.

## How pickers match

- The query is what you type *after* the trigger.
- Matching is forgiving: case and accents are ignored, and the tag and page lists match characters in order even when they are not adjacent; an emoji is found by the start of a word of its names and keywords; `((` searches block text the way Search does. The slash menu is stricter, because `Enter` runs what it highlights ([below](#slash-menu-commands)).
- Each row shows a short breadcrumb (parent page or namespace) when relevant, so you can tell same-named pages apart; `[[Project/Roadmap]]` works for nested pages.
- Before you type, `[[` lists the pages you used last (without the one you are on), then the named pages, then journal days from the newest.
- Before you type, `#` and `@` list the tags used most. They show 50 at a time: typing finds the others.
- As you type, `[[` puts the pages whose name starts with the text first, then those with a word that does, then those that hold it anywhere. From three letters on, those that only hold its letters in order come last, below *Create*, so `Enter` makes the page you named.
- A journal day reads as its date (*Wed, Nov 4, 2026*) in `[[` and `((`.
- In `[[`, a day in words (`tomorrow`, `fri`, `in 3 days`) offers that journal day first, *Create* below it. A day without its year (`nov 20`) is the next to come; the last one that went by is offered with it when it has a page, the nearer of the two first. Picking a day that has no page yet makes its page.
- Page, tag, block and property results come from the active space only.
- In `[[`, typing the start of a page's alias finds the page. A page's whole alias offers no *Create page*: the name is taken.

## Slash menu commands

Typing `/` opens the slash menu.
What you type must start a word of the command's name, of what it does, or of another everyday word for it, so `/task` finds TODO, `/image` ATTACH and `/page` LINK. `/today` and `/tomorrow` find DATE, whose date editor then opens on that day: `Enter` twice links it.
Type a longer name as the menu shows it, `/heading 2`, or without its spaces, `/heading2`; a space after which no command's name goes on closes the menu, so `/date night` stays text.
The best match is highlighted: the name counts before the other words.
When nothing starts that way, the letters are looked for in order in the name's first word (`/hl` finds HIGHLIGHT); a word for something the menu cannot do finds nothing.
Before you type, the commands you used recently come first, in a *Recent* group.
REPEAT, EFFORT and TURN INTO open the menu on their own rows; typing the name lists those rows at once, the first one highlighted, so `/repeat` then `Enter` repeats the task daily, and what you type after it narrows them (`/turn quote`, or `Ctrl+Shift+L` and `quo`).
A value of EFFORT, ASSIGNEE or LOCATION is found behind its name alone, `/location home`: `/home` stays a path.
Closing the date or emoji picker puts the caret back where it was.

| Category | Commands |
| --- | --- |
| **Tasks** | TODO, DOING, DONE, CANCELLED; PRIORITY 1 / 2 / 3 |
| **Dates** | DATE inserts a link to a day's page; DUE and SCHEDULED set the block's due or scheduled date; each opens the [date editor](journal-and-agenda.md#inline-date-editing) |
| **References** | LINK, TAG, BLOCK-REF insert a page link, tag or block reference through its picker; EMBED shows a block's or page's content inline, read-only until its header's *Edit this embed in place* toggle unlocks it ([tags-and-links.md](tags-and-links.md#embeds)); ATTACH a file; VOICE (where the device can record) records a voice note; MEETING adds a meeting page with its recording ([editor.md](editor.md#file-attachments)); EMOJI opens the emoji picker |
| **Formatting** | BOLD, ITALIC, INLINE CODE, STRIKE, HIGHLIGHT |
| **Structure** | Heading 1–6, QUOTE, CODE (block), CALLOUT (tip / note / info / warning / error), TABLE (a size grid at the caret, or three by three at once on touch), BULLET LIST, NUMBERED LIST, DIVIDER, FOOTNOTE, TURN INTO, DUPLICATE, MOVE (to another page, [editor.md](editor.md#block-operations)). The heading, quote, code, callout and list commands change the block's type as *Turn into* does. |
| **Properties** | EFFORT, ASSIGNEE, LOCATION, each with presets; ASSIGNEE and LOCATION also offer *Custom…*, which opens the block's property drawer on that field, as picking the plain command does |
| **Templates** | TEMPLATE inserts a template page's blocks right after the current block |
| **Queries** | QUERY inserts a `{{query …}}` block through the visual query builder |
| **Help** | HELP opens the [*Quick reference*](keyboard.md), or the *Writing guide* on a touch device with no keyboard |
| **Repeat** | REPEAT daily / weekly / monthly / yearly, the same from completion (`.+`) or catching up (`++`), REPEAT REMOVE, and an end: REPEAT UNTIL a date, REPEAT LIMIT 5 / 10 / 20, REPEAT LIMIT REMOVE. Other intervals (`+3d`) go in the `repeat` property. The modes are explained in [properties.md](properties.md#repeat-properties-recurring-tasks). |

In page mode the same menu, and the `::` and `{{` pickers, act on the block the cursor is in, less DUPLICATE, TEMPLATE and MEETING.
There the footer's *Type / for commands* opens a sheet listing every command ([editor.md](editor.md#page-mode)).

## Emoji picker

The emoji picker browses the full emoji set.
Open it with `/emoji` or the formatting toolbar's *Emoji* button (under *More*, see [editor.md](editor.md)).
By touch it opens on the emoji; the on-screen keyboard comes with a tap in its search.
Picking an emoji inserts it at the caret; `Enter` in its search takes the first one found, which is marked.
It complements the inline `:` picker above, which completes a typed shortcode.
