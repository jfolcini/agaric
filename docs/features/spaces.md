<!-- markdownlint-disable MD060 -->
# Spaces

A **space** is a user-defined context that groups pages — typical setups are *Personal* and *Work*, but you can create more.
Every page belongs to exactly one space; switching the active space re-scopes everything you see: lists, search results, agenda, backlinks, tabs, recent pages, the journal, even the OS window title.

## What you can do

- **Switch space** — pick from the dropdown at the top of the sidebar (the `SpaceSwitcher`).
  A space returns to the view it was last on; one never opened lands on its journal for today.
- **Switch by index** — `Alt+1` through `Alt+9` (`⌥1`–`⌥9` on macOS) jump to the first nine spaces alphabetically.
  The shortcut hint appears on each dropdown row where there is a keyboard.
- **Cycle the active space** — on a collapsed sidebar, click the **SpaceAccentBadge** (the coloured circle replacing the logo) to cycle to the next space.
- **Manage spaces** — in **Settings › Spaces**, also reached from *Manage spaces…* (last item in the SpaceSwitcher dropdown).
- **Create a new space** — use the create form in Settings › Spaces.
  Pick a name and an accent colour.
- **Rename a space** — inline edit in Settings › Spaces.
- **Change a space's accent colour** — pick a swatch (emerald, blue, violet, amber, rose, slate) in Settings › Spaces.
  The colour shows up in the sidebar header, beside each space in the SpaceSwitcher's list, the top stripe, the badge in collapsed mode, and the OS window title.
- **Choose the space Agaric opens in** — *Open on launch* in Settings › Spaces: *Last used* (the default) keeps the space you were in, or pick one space.
  It is per device, like the active space.
  Deleting that space sets it back to *Last used*; when the active space disappears, Agaric falls back to it before the first space alphabetically.
- **Set the space's journal template** — Settings › General › *Journal template* picks it from the space's template pages (or *None*), opens it, or creates a *New journal template* and opens it (#7040).
  New daily pages in that space get a copy of the template page's blocks, nesting included, whoever creates the day: the journal, Quick Capture, a date link or picker, or an agent's `journal_for_date`.
  The page kebab's *Set as journal template* does the same from the page.
  - **Journal template variables** — the names the Templates view lists, expanded against the day being created, not the clock: `<% today %>` and `<% page title %>` are the day, `<% weekday %>`, `<% month %>` and `<% isoweek %>` its day name, month name and ISO week, `<% date+N %>` / `<% date-N %>` the day N days later or earlier; `<% time %>` is the clock and `<% datetime %>` both.
    `{{date}}`, `{{time}}` and `{{title}}` take the same names; `{{cursor}}` is removed, and the caret lands on the day's first block.
    A date or time name takes a `:FORMAT` suffix (`<% today:EEEE, MMMM d, yyyy %>`, `<% time:h:mm a %>`) in these date-fns tokens and their Moment spellings, so an Obsidian template's `{{date:dddd, MMMM Do}}` works: `yyyy` / `YYYY`, `yy`, `MMMM`, `MMM`, `MM`, `M`, `dd` / `DD`, `d` / `D`, `do` / `Do` (ordinal, `4th`), `EEEE` / `dddd`, `EEE` / `ddd`, `HH`, `H`, `hh`, `h`, `mm`, `m`, `ss`, `s`, `a`; text in single quotes and any other character stay literal.
    A format with any other token gives the default form.
    Day and month names are English, whatever the app language; the `/template` command's own variables follow the app language.
  - **`<% recording %>`** — the Templates view lists it with the variables, but it is a placeholder, not a variable.
    On a block of its own (in any case, with spaces allowed inside the delimiters) it marks where a meeting made from the template puts its recording block: `/meeting`, *New meeting* and MCP `add_meeting` all read it, and with none the recording block opens the page.
    `/template` and a new journal day leave that block out and keep its children in its place.
- **Delete a space** — only available when the space contains no live pages (and never for the last remaining space); its saved views, which no page list shows, are deleted with it, and a deleted space has no Trash to restore them from.
  Confirmation required.
  To delete a non-empty space: first use *Move to space* on each page (or batch-move from the Pages view), then return to Settings › Spaces and delete.
- **Move a page between spaces** — open the page's **PageHeaderMenu** (kebab) → *Move to space* → pick the destination.
  Property definitions are per space, so when the destination defines one of the page's properties differently (or only one of the two spaces defines it), the move first lists those properties with how many values each would lose and the blocks holding them, and drops them only once you confirm; one undo brings the page and the values back ([Properties](properties.md)).
  A title is unique within its space, in any case, and against its aliases ([Views](views.md)), so a page whose title or alias the destination already holds does not move, and its undo does not move it back onto a name the origin has given to another page since; a restore from the Trash is refused the same way.
  The editor navigates back (the moved page is no longer valid in the origin space); the active space does **not** switch to follow the page.
  Stale references left behind in the origin space — an old tab still holding the page, or its *Recently visited* entry — heal lazily: following one shows a soft *"This page was moved to another space"* notice, drops the stale entry, and lands you back on a valid view instead of raising an error.

## What the user sees

- **Sidebar header**: the active space's name (replaces the static "Agaric" branding).
- **SpaceAccentBadge** (collapsed sidebar): coloured circle with the space's first letter on its accent fill.
- **2 px top stripe** in the space's accent colour across the top of the window.
- **OS window title**: `<Page or View> · <SpaceName> · Agaric`.
- **Hotkey hints** (e.g. `Alt+1` / `⌥1`) on the first nine rows of the SpaceSwitcher dropdown, on a touch device only once a hardware keyboard has been used.

## Scoping rules

When you switch spaces, you re-scope:

| Surface | Scoped to active space |
| --- | --- |
| Sidebar nav (each tab persists per space) | yes |
| Search results | yes |
| Pages browser | yes |
| Tags view | yes |
| Agenda (all panels: filter, sort, group, projection, Due, Done) | yes |
| Backlinks (linked + unlinked) + filter dimensions | yes |
| History view | yes |
| Templates view | yes |
| Property definitions (Settings › Properties defaults to the active space) | yes |
| Journal — date, mode, content | yes (each space has its own daily / weekly / monthly cursor) |
| Recent pages strip | yes |
| Cross-space links | not followed — see below |

## Cross-space links

A `[[link]]` whose target lives in a different space **does not navigate** — it renders as a broken-link chip (struck through).
A link to a deleted or unknown target renders the same way.
A tap or click on the chip, or Enter on it, opens a popover saying the link is broken or in another space, with *Remove link* inside; pressing that removes the reference from the block and says so in a toast, and `Ctrl+Z` restores it (#6895).
A labelled link (`[[target|label]]`) leaves its label behind as plain text; an unlabelled one leaves nothing, so a block that held only the link is left empty.
The removal is an ordinary edit of the block: in the block's editor or in page mode, the editor's undo (`Ctrl+Z`; the block editor's toolbar has Undo too) reverts it; from the read-only view it is page-level undo, which the toast's **Undo** also runs, in the journal and on touch too, while the removal is still the page's latest change.
This is enforced at write time too, so a future cross-space link cannot be added by accident.

## Seeded spaces

Fresh installs come with two spaces: **Personal** and **Work**.
Both are seeded on first boot; rename them or create more in Settings › Spaces.

If you opened Agaric before spaces existed, your existing pages migrated automatically: pages created before a fixed cut-off moved to **Work**, and everything from the cut-off onwards stayed in **Personal**.
The migration is one-shot, idempotent, and time-gated so subsequent boots don't move new pages around.

## Per-space integrations

- **Journal & journal template** — fully per-space.
- **Page titles and tag names** — each unique within its space, in any case ([Views](views.md)).
  Two devices that each make one name while apart keep both after a sync until the device that made the newer page renames it `Name (2)`, or merges its newer tag into the older one ([Sync](sync.md#how-sync-runs)).
- **Property definitions** — each space declares its own; see [properties.md](properties.md#where-to-manage-definitions).
- **MCP / agents** — agents see every space and name one in each tool call; see [agent-access.md](agent-access.md).

## Pitfalls to know

- **The active space dictates `Alt+1`…`Alt+9` mapping.**
  The first space alphabetically is `Alt+1`, etc. Adding or renaming a space can change the hotkey order.
- **Deletion is guarded.**
  Even if the UI shows the *Delete* button enabled in a race, the backend rejects deleting a non-empty space.
  Move the pages out first.
- **`Move to space` is the only safe cross-space move.**
  Direct property edits on `space` can leave broken links — use the kebab menu action.
- **Templates apply at journal-page creation time only.**
  Editing the journal template page later doesn't retroactively fill past daily pages.
