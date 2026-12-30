<!-- markdownlint-disable MD060 -->
# Spaces

A **space** is a separate set of pages, such as *Personal* and *Work*, the two a new install starts with.
Every page belongs to exactly one space, and switching the active space changes everything you see (see [Scoping rules](#scoping-rules)).

## What you can do

- **Switch space** from the space switcher at the top of the sidebar.
  A space returns to the view it was last on; one never opened lands on its journal for today.
  On a phone the drawer closes on it.
- **Switch by index**: `Alt+1` through `Alt+9` (`⌥1`–`⌥9` on macOS) jump to the first nine spaces alphabetically, so adding or renaming a space can change which key a space has.
  The switcher's rows show the key where there is a keyboard (on a touch device, once a hardware keyboard has been used).
- **Cycle the active space**: on a collapsed sidebar, click the coloured circle with the space's initial (below the logo) to switch to the next space; its tooltip names the space you are in.
- **Manage spaces** in Settings › Spaces, also reached from *Manage spaces…* at the end of the switcher's list.
  There you create a space (a name and an accent colour, which starts as the first one no other space has), rename it inline (Enter or leaving the field saves, Escape keeps the old name), or change its colour (emerald, blue, violet, amber, rose, slate, orange).
  A space's name and colour reach your other devices, *Personal* and *Work* included.
- **Choose the space Agaric opens in**: *Space at startup* in Settings › General, either *Last used* (the default) or one space.
  It is per device, like the active space.
  If that space is deleted, the setting returns to *Last used*.
  If the space you are in is deleted on another device, Agaric switches to your *Space at startup* space (or the first space alphabetically) and says so.
- **Set the space's journal template**: Settings › General › *Journal template* (or *Set as journal template* in the page menu ⋮).
  Each space has its own; see [Journal](journal-and-agenda.md) and [Templates](templates.md), which lists the variables a template can use.
- **Delete a space**, after a confirmation, only when it has no live pages and is not the last space.
  Its saved views are deleted with it and cannot be restored.
  Neither can the items in its Trash, which is only shown for a live space: the confirmation says how many there are of each.
  *Personal* and *Work* are deleted like any other space and stay deleted.
  One exception: after the deleted space has been purged (90 days), a device that has never synced still brings its own empty *Personal* and *Work*; delete it again.
  A space comes back when another device put a page in it before it heard of the delete ([Sync](sync.md)).
  To empty a space first, use *Move to space* on its pages (or batch-move them from the Pages view).
- **Move a page between spaces**: page menu (⋮) › *Move to space* › pick the space, which has its colour before its name.
  The message that says so has *Undo*.
  If the destination defines some of the page's properties differently, a dialog lists the values the move would remove and asks first; the page's history brings them back ([Properties](properties.md)).
  A move that would remove more values than one revert can restore is refused; move fewer pages at a time.
  A page whose title or alias the destination already uses does not move.
  A page nested under another page moves alone and becomes a top-level page of the destination; undoing the move puts it back under its parent.
  You stay in the current space; an old tab or recent entry for the moved page says *This page was moved to another space* and is removed.

## What the user sees

- **Sidebar**: the space switcher under the Agaric logo shows the active space's name and colour.
- **Accent colour**: a thin stripe across the top of the window, a dot beside each space in the switcher, and the circle on a collapsed sidebar.
- **Window title**: `<Page or View> · <SpaceName> · Agaric`.

## Scoping rules

Everything you browse is limited to the active space: the journal (each space keeps its own date and daily / weekly / monthly mode), Pages, Tags, Search, Agenda, Graph, Trash, History, Templates, backlinks and their filters, bookmarks, saved views, open tabs, recent pages and Back/Forward.
Settings are shared, except Properties (which opens on the active space) and the journal template.
Links into another space are not followed (see below).

## Cross-space links

A `[[link]]` whose target lives in a different space **does not navigate**: it renders as a broken-link chip (struck through).
A link to a deleted or unknown target renders the same way.
A tap or click on the chip, or Enter on it, opens a popover saying the link is broken or in another space, with *Remove link* inside.
Removing it says so in a toast with *Undo* (`Ctrl+Z` works too).
A labelled link (`[[target|label]]`) leaves its label behind as plain text; an unlabelled one leaves nothing, so a block that held only the link is left empty.
Agaric refuses to save a new link to a page in another space.
A block cut and pasted on a page of another space moves there with everything under it; a link it holds to a page of the old space becomes a broken-link chip.
A link that ended up across spaces because its page moved shows again in the target's backlinks once the two share a space, whichever of them moved.

## Per-space integrations

- **Journal & journal template**: fully per-space.
- **Page titles and tag names**: each unique within its space, in any case ([Pages](pages.md)); see [Sync](sync.md#how-sync-runs) for names created on two devices at once.
- **Property definitions**: each space declares its own; see [properties.md](properties.md#where-to-manage-definitions).
- **MCP / agents**: each agent may use every space or a list of them, and names one in each tool call; see [agent-access.md](agent-access.md#space-scoping).
