# Views

Agaric has a fixed set of views, plus a **Page Editor** view that's reached by navigation.
The sidebar lists the daily ones — Journal, Agenda (the journal's agenda mode), Pages, Search, Tags — then the user's bookmarks, and at its foot Graph and Trash (with the trash count) above the Sync and Settings rows of its footer.
The row of the view on screen is marked, and on an open page its bookmark, or *Pages* where it has none.
On desktop, drag the sidebar's edge to resize it, down to the width the views' names need, or collapse it to an icon rail with its collapse button or `Ctrl+B` (outside the editor, where `Ctrl+B` is bold); the next start keeps both.
**Focus mode** hides it, with everything else around the notes ([Focus mode](moving-around.md#focus-mode)).
On a phone, upright or in landscape, the sidebar is a drawer that shows the same.
A touch phone has a bar at the bottom for the daily ones: *Journal*, *Agenda*, the red *Quick capture* button, *Pages* (lit on an open page too) and *Search*, which opens the search sheet on *All pages*; its drawer keeps the rest.
Tapping the lit one scrolls the view to its top, and on *Journal* also goes to today, as a second click on *Journal* in the sidebar does; on an open page a second tap on *Pages* opens the list.
The bar hides while you type, gives its place to the actions of a selection, and on a phone on its side slides away as you scroll down.
On a touch tablet *Quick capture* is a row beside *New page* in the sidebar.
Templates and Advanced Query are not in the sidebar: they open from buttons in the Pages header (in its ⋮ menu in a narrow window), and Templates also from the template picker's *Manage templates…*.
History opens from the *Edit history* button in the Trash, or for one page from its menu.
Every view is space-scoped — switching the active space refreshes what each shows.
See [spaces.md](spaces.md) for the partition model.

The **Journal** view (default landing) and the **Agenda** mode inside it have their own file: [journal-and-agenda.md](journal-and-agenda.md).

Each of the others has its own file: [Search](search.md), [Pages](pages.md), [Tags](tags.md), [Query](query.md), [Trash](trash.md), [History](history.md), [Templates](templates.md), [Graph](graph.md) and [Settings](settings.md), which includes diagnostics and the bug report.
The page itself is in [page-editor.md](page-editor.md); tabs, Focus mode, the side pane, the recent pages strip, and Back and Forward are in [moving-around.md](moving-around.md).

Views read in a centred column, wider for lists than for pages, the journal and Settings; the journal's Month view and the Graph use the full width.
On a phone the top bar names the view.
There an open page has its bookmark and ⋮ in that bar, and its name once its title has scrolled away; a tap on the name goes back to the top.
An arrow back stands in place of the menu button when you came to the page from somewhere, and leads there.
On a phone on its side the bar hides while you type in a block.

## First run

On first launch a welcome dialog says what the app is for. *Start writing* goes to today's page; under it, *Look around an example page*, *Bring in my notes* and *Connect my other device*. Settings › About › *Show the welcome again* opens it again.
It comes back at each start until you have closed it; on Android a shortcut behind the app's icon puts it away for that start only, or, when it started the app, waits until you have closed it.
The example page, *Start here*, has one line for each thing it teaches: a block, a task, a task due today, a nested line, `/`, a link to the page *Ideas*, the tag `#example`, undo and deleting. Asked for again, the same page opens; lines missing at its end are added back, the rest is left as it is.
Closing it gives the caret back to the block that had it.
On a phone, or a tablet with no keyboard, a sheet tells the two block gestures (swipe a line, hold a line) once, after you leave the first line you write and nothing else is open. *Show the welcome again* brings it back too, after the next line.

## Explanations and button names

Across the app an explanation, a help legend or the reason a control is disabled opens from an ⓘ beside it on a tap, click or Enter, never only on hover.
So do what blocks an agenda task, from its link icon, and a footnote no block defines, from its number ([editor.md](editor.md#markdown-surface)).
A History entry's time swaps to the exact date and time on a tap or Enter.
A broken `[[link]]` chip, in a block being edited or not, explains itself on a tap, with *Remove* inside ([spaces.md](spaces.md#cross-space-links)).
A row's control that a mouse finds by hovering the row (the palette's Recent pages bookmark, a tag's or an attachment's actions) shows at rest on touch.

An icon-only button names itself on a touch press-and-hold, and names its shortcut only where there is a keyboard.
A finger's press on it acts on its release, never after a hold that showed the name.
A cut or shortened line shows its full text on hover, and no other native hover title remains.
