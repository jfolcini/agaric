<!-- markdownlint-disable MD060 -->
# Pickers & Slash Menu

Inline pickers let you reference other content or insert structure without leaving the keyboard.
Each is triggered by typing a character (or pair) in the editor.
The trigger characters are **not user-rebindable**; [Keyboard](keyboard.md#whats-not-rebindable) documents the other structural bindings that are fixed.

## The pickers

| Trigger | Picker | What it inserts | When to use |
| --- | --- | --- | --- |
| `[[` | **BlockLinkPicker** | A page-link chip pointing at the page you pick. Typed as `![[` in an empty block, the pick is an embed of the page instead (`{{embed [[ULID]]}}`, see [tags-and-links.md](tags-and-links.md#embeds)). | "Link to my project plan" / cross-reference |
| `@` | **AtTagPicker** | An inline tag-reference chip (e.g. `@urgent`). | Lightweight tagging inline in a sentence |
| `#` | **AtTagPicker** | The same tag chip. Opens only where a space would make the text a tag (at the start of the text or after whitespace), so never on `#42`, `(#`, in code, or on a bare `#` (which still starts a heading). Typing `#urgent` and a space or punctuation makes the tag without picking; `#[[multi word]]` makes the tag `multi-word`, or picks an existing `multi word`; a `#urgent` left as text becomes the tag when the block is saved. See [tags-and-links.md](tags-and-links.md#tags). | Tagging as you type |
| `((` | **BlockRefPicker** | A *block reference* — a one-line chip carrying the target block's title. A link with a nicer label: no children, no live content. For the block's actual content, use `/embed`. | Point at a definition or a decision |
| `{{` | **QueryPicker** | *Insert query…* (opens the visual **QueryBuilder**) and *Insert embed…*. Typing `{{embed` searches blocks and pages and writes the embed token; anything else after `{{` yields to hand-written `{{query …}}` syntax with ghost-text completion. | Discover embedded queries and embeds without the slash menu |
| `/` | **SlashCommand** | Varies — task, date, structure, formatting, property, query, repeat-rule. See full catalog below. | Insert structure or quickly set metadata |
| `::` | **PropertyPicker** | Lists the keys the active space's blocks use, most used first (a block in the Trash counts for none). Inserts `key::` text (plus a trailing space); type the value after it — when the block is saved (blur/focus switch), a line that is exactly `key:: value` is committed to the property system and stripped from the text. See [properties.md](properties.md) → Inline syntax. | Set a custom property in flow |
| `:` | **EmojiPicker** | The matching Unicode emoji, replacing the `:shortcode`. Needs at least two word characters after the colon and whitespace before it, so `3:30`, `http://` and the `::` property trigger stay dormant. Can be turned off in Settings → Editor. | `:tada` → 🎉 |

The popups share the same look (the `SuggestionList` component) and the same keyboard model: `↑ ↓` to move, `Enter` or click to pick, `Esc` to cancel.
The popup positions itself near the trigger character and flips to stay on screen.

## How pickers match

- The query is what you type *after* the trigger character.
- Matching is fuzzy (`match-sorter`) — substring matches and reorderings count.
- Each row shows a short breadcrumb (parent page or namespace) when relevant, so you can disambiguate same-named pages.
- For `[[`, `@` and `#`, results are scoped to the active space.
  Cross-space targets are hidden.
- Pickers respect aliases — if a page has an alias, typing the alias matches.

## Slash menu commands

Typing `/` opens the slash menu.
Commands are fuzzy-matched against their labels as you type; the IDs below are their keywords.
Recently-used commands surface in their own group at the top.

| Category | Commands |
| --- | --- |
| **Tasks** | `todo`, `doing`, `done`, `cancelled`; priorities `priority-high`, `priority-medium`, `priority-low` (P1 / P2 / P3) |
| **Dates** | `date`, `due`, `schedule` — open the date picker for the matching property |
| **References** | `link`, `tag`, `block-ref` — insert a page link, tag, or block reference inline (sub-menu picker); `embed` — transclude a block or page's content inline, read-only until its header's *Edit this embed in place* toggle unlocks it (see [tags-and-links.md](tags-and-links.md) → *Embeds*); `attach` a file; `voice` records a voice note into an audio attachment; `meeting` adds a meeting page with its recording ([editor.md](editor.md#file-attachments)); `emoji` opens the emoji picker |
| **Formatting** | `bold`, `italic`, `code-mark`, `strike`, `highlight` — apply a mark without reaching for the chord |
| **Structure** | `h1`–`h6`, `quote`, `code`, `callout` (sub-menu: tip / note / info / warning / error), `table` (opens a size grid at the caret, starting at 3×3), `numbered-list`, `bullet-list`, `divider`, `turn` (convert this block to another type; picking the bare `/turn` opens the menu on its targets), `duplicate`. A callout replaces the block's own marker (a heading's, a quote's, another callout's), as Turn into does. A heading, quote, code block or callout is not a list, so those commands take off the block's bullet or number, and `numbered-list` or `bullet-list` on one makes it a list paragraph, as *Turn into* does |
| **Properties** | `effort`, `assignee`, `location` — sub-menus offer presets (effort's are fixed; `assignee` and `location` add a *Custom…* entry); bare `/effort` opens the menu on its presets; bare `/assignee` and `/location`, and their *Custom…* entries, open the block's property drawer, whose **AddPropertyPopover** adds any defined property |
| **Templates** | `template` — opens **TemplatePicker** to insert a template page's children under the current block |
| **Queries** | `query` — insert an `{{query …}}` block; opens the visual **QueryBuilder** |
| **Repeat rules** | `repeat` — bare `/repeat` opens the menu on its sub-menu, with `+` (default) daily / weekly / monthly / yearly, `.+` (completion-based) and `++` (skip-past-today) daily / weekly / monthly, *Repeat remove*, and end conditions (`repeat-until`, a limit of 5, 10 or 20 occurrences, or none). Custom intervals (e.g. `+3d`) are set directly in the property drawer or by editing the `repeat` property value. |

The repeat-rule mode semantics (`+` vs `.+` vs `++`) are explained in [journal-and-agenda.md](journal-and-agenda.md) → *Projected entries*.

In page mode the same menu, and the `::` and `{{` pickers, act on the block the cursor is in, less `duplicate`, `template` and `meeting` (see [editor.md](editor.md) → *Page mode*).

## Emoji picker

The emoji picker browses the full emoji dataset.
Open it with the `/emoji` slash command or the formatting toolbar's *Emoji* button (under *More*, see [editor.md](editor.md)).
Picking an emoji inserts its native Unicode character at the caret.
It complements the inline `:` picker above, which completes a typed shortcode.

Code: `src/components/EmojiPicker/`

## How to add a slash command

The command catalog (visibility + category metadata) lives in `src/lib/slash-commands.ts`; the `useBlockSlashCommands` hook (`src/components/block-tree/use-block-slash-commands.ts`) just re-exports those arrays and `searchSlashCommands`, then drives dispatch.
To add a command:

1. Add a `PickerItem` to the right array in `src/lib/slash-commands.ts` — the top-level `SLASH_COMMANDS` array, or a category sub-array (e.g. `HEADING_COMMANDS`, `CALLOUT_COMMANDS`) for sub-menu entries.
   Set its `category` to the matching `slashCommand.categories.*` i18n key.
2. A new sub-menu array goes into `SLASH_COMMAND_FAMILIES` (`src/lib/slash-commands.ts`), which `searchSlashCommands` matches after the top-level `SLASH_COMMANDS`.
3. If the command performs a novel operation (not just a turn-into / property set already handled), add its handler in the matching `useBlockSlashCommands/useSlashCommand*` sub-hook (`useSlashCommandDate`, `useSlashCommandProperty`, `useSlashCommandStructural`, `useSlashCommandMarks`, or `useSlashCommandTemplate`) by extending the `SlashHandlerTables` slice (`exact` or `prefix`) it returns.
   `useBlockSlashCommands` merges the slices and dispatches by `id`.
4. Page mode runs the same handler on the block the cursor is in (`src/editor/page-mode/page-slash-commands.tsx`), once a save has created the block.
   A command that changes only the editor's document, or opens what needs the pick's own key or click (a file dialog), belongs in its `runsAtOnce` set instead, so it runs as it is picked; one that adds blocks through the block store belongs in `NOT_IN_PAGE_MODE`.

## Pitfalls to know

- **The picker popup takes `↑ ↓ Enter Tab Esc Backspace`** while it is visible ([keyboard.md](keyboard.md#picker-popups-when-visible)).
- **`[[Project/Roadmap]]` works for nested pages.**
  Forward slashes are how the namespace hierarchy is encoded in titles; the picker shows the breadcrumb.
