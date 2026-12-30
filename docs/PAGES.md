<!-- markdownlint-disable MD060 -->
# Pages view

The Pages view lists every page in the active space, sortable and paginated.
Beside the search box, which matches page titles, a row of **filter chips** narrows the list: stack a few ("pages with no links, edited long ago") instead of scrolling.

Sorting, saved views, multi-select and creating pages are in [Views › Pages](features/pages.md).
For search across the content of pages, see [Search](SEARCH.md).

## Overview

You add a chip from the **Add filter** menu, on a phone in the **Filters** sheet, and each chip narrows the list.
Every page shown satisfies every chip.

The menu has a row per filter, with an example of what it takes at its end.
*No links in or out*, *Empty page*, *No incoming links* and *Exclude journal pages* add their chip at once; the others turn into a small form with an arrow back to the menu.
*Tag*, *Has property* and *Priority* test the page itself (its own tags, properties and priority), not the blocks on it.

Your chips are kept per space on this device.

## Filters

Each filter adds one chip.

### Filters only Pages has

| Chip label | What it matches | Example |
|---|---|---|
| **No links in or out** | A page with **no incoming and no outgoing links**: nothing points to it and it points to nothing. | Find disconnected pages to keep, merge or archive. |
| **Empty page** | A named page with **no content blocks** under its title. | Find the placeholders you created and never filled in. |
| **No incoming links** | A page **nothing links to**; its own outgoing links don't count. The looser sibling of *No links in or out*. | Find pages not yet woven into your link graph. |
| **Exclude journal pages** | Hides every page titled exactly `YYYY-MM-DD` (so `2026-10-08 notes` stays). **On by default** in a space with no saved chips; remove it like any chip and the removal is remembered. *Reveal in Pages view* on a journal page removes it. | Keep the daily pages from burying the pages you curate. |

The ⓘ beside one of the first three chips explains it.

- **"Incoming" counts links to the page or any block on it.** A page is not "No incoming links" if a block inside it is referenced from elsewhere, even when nothing links to the title.
  This matches the count of incoming links on each row and the *Most linked* sort.
  Links from within the page itself do not count.
- *No links in or out* implies *No incoming links*, so adding both is the same as the first alone.

### Last-edited buckets

The buckets count back from now, not from the start of the week or month, using each page's most recent edit (an edit to any block on it):

| Chip label | What it matches |
|---|---|
| **Edited today** | Edited in the last 24 hours. |
| **Edited this week** | Edited in the last 7 days. |
| **Edited this month** | Edited in the last 30 days. |
| **Edited long ago** | Not edited in the last 30 days. |

### Shared filters

| Chip label | What it matches | Example |
|---|---|---|
| **Tag** | Pages carrying the tag, or a tag nested under it (`projects` also matches `projects/web`). Pick the tag from the space's tag list. Several Tag chips AND together. | Picking `urgent` returns every page tagged urgent; the chip reads `tag: urgent`. |
| **Page path** | Pages whose title matches a pattern, with the same syntax as Search's `path:` ([Glob matching](SEARCH.md#glob-matching)). A word with no wildcard matches anywhere in the title. Tick **Exclude** for pages that do *not* match. | `Projects/*` matches every title starting with `Projects/`; with **Exclude**, everything outside it. |
| **Has property** | Pages by a property, picked from the space's list: **exists** / **doesn't exist** test the key alone; **is** / **is not** compare a value of the property's type: a number for a number property, a date for a date property, a page you pick for a page property. **is not** also keeps pages that do not have the property. A yes/no property offers only **exists** / **doesn't exist**. | `status` + **is** + `draft` matches pages whose `status` is draft. |
| **Priority** | Pages with the priority `1`, `2` or `3`. | **Priority** `1` returns the top-priority pages. |

## Worked example

**Stale, unconnected pages:** add *No links in or out*, then *Last edited* › *Edited long ago*.
Remove either chip to widen the list.

## Combining filters

- **Chips AND together.** There is no OR between chips; to widen the list, remove a chip.
- **Chips, sort and the search box combine.** You can apply *No links in or out*, sort by *Most linked*, and type in the search box at once.
- **Many chips** make the view slower; past a handful, Add filter says so, but you can keep adding.
- **Remove a chip** with its `×`, or all of them with **Clear all**.

## Notes and limitations

- **The search box matches page titles only.** It does not read `tag:` or other filter syntax; use chips for that.
- **A Tag chip whose tag was deleted matches nothing**; remove it with its `×`.
  A Page path the view cannot read (an unclosed `[` or a nested `{`) is refused with a message.
