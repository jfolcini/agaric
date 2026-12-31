# Moving around

## Tabs

A tab bar above the active view holds open pages (hidden on a touch phone and when a single tab is open; a narrow mouse window keeps it).
A page opened in the background while no page is open has the bar to itself: the page you open next gets a tab in front of it.
Each tab persists per space — switching spaces restores that space's tabs.
While another view covers the page, its tab lies back among the others with a dot before its name: a click there returns to it.
A click on a tab opens it, and a middle click closes it.
Right-click (long-press on touch) offers *Close tab*, *Close other tabs* and *Close tabs to the right*; each tab closed so can be reopened in its place.
The **+** after the last tab opens the palette, and what you pick there opens in a new tab, as with `Ctrl+T`.
When the tabs are wider than the window, the strip scrolls to the tab you switch to, and keeps it in sight when the window gets narrower.
Close one with the mouse and the next takes its width until the pointer leaves the strip, so its × is where you clicked.
The mouse wheel over the strip scrolls it sideways.
Drag a tab to reorder it; the order is kept with the tabs, and the tab keys (open, close, reopen, switch, move) are in [keyboard.md](keyboard.md).
The caret left of the tabs opens a switcher listing every open tab under a filter field: typing narrows the list to the tabs whose title or full path contains the text, ignoring case; the arrow keys move through the matches, Enter opens one, Escape closes, and each row's × closes its tab.

A middle click on anything that opens a page opens it in a **background tab**, as a browser does, leaving the current view on screen, in a tab beside the one it came from, after those opened from it before: a `[[link]]`, `((ref))` or tag in a block or a canvas card, a Pages row or tree entry, a bookmark, a recent page, a search result, a query's result in a list, a table or a board, a reference, an agenda or task row, a page link in a list, a page's tag under its title, a graph node.
Right-click (long-press on touch) offers *Open in new tab* for the same; on a block's link it is the first row of the block menu.
Where the app has no menu of its own, a right-click opens the system's only in a text field, on selected text and on a picture or a recording, never beside them, where it offered to reload the app.
A `Ctrl+click` (`Cmd+click` on macOS) opens a background tab too, on a `[[link]]`, `((ref))` or tag in a block, in page mode, in a canvas card or in a task row, a page's name where a list shows it, a row of *Incoming links*, an embed's *Open source*, a search result, a query's result, a bookmark, a recent page, a page's tag under its title, a graph node, and a page or a result in the command palette, where `Ctrl+Enter` does the same.
A `((ref))` or a block result opens its page on that block once its tab is brought forward.
Dragged into the editor, a bookmark or a recent page links its page there, and a line in the text, or a ring round a block that is not being edited, shows where (see [tags-and-links.md](tags-and-links.md#block--page-links)).
A touch phone shows no tabs, so there none of these applies.
On desktop, `Alt+Enter` follows the link at the cursor ([keyboard.md](keyboard.md)).

## Sidebar

Drag the sidebar's edge to make it wider or narrower, up to half of the window; dragged in under its narrowest it folds to its icons, and dragged out again it unfolds, all in one drag.
A click on the edge folds and unfolds it too, as `Ctrl+B` does.
The keyboard reaches the edge with `Tab`: `←` / `→` move it, and `Enter` folds and unfolds.

`F6` moves the focus from the sidebar to the page to the side pane and round again, `Shift+F6` the other way, each back to where it was ([keyboard.md](keyboard.md#global-navigation)).

## Focus mode

*Focus mode* in the palette, or `F11` (`⌘⇧R` on macOS), leaves only a page's title, tags and notes, in the middle of the window.
In the journal it works on Day, Week and Stream.
The sidebar, the top bar, the tabs, the recent pages, the formatting toolbar, the buttons beside the title and everything under the notes (tasks, sub-pages, references, page details, a tag's lists) go; the column of a day's tasks goes too, and a wide Week is the list, which holds the notes.
An open side pane stays, find in page floats over the notes, and the place in the text and the caret stay where they were.
The line you write in keeps a third of the window under it, at the end of the page too.

The same keys again, also while you type, *Exit Focus mode* at the top right, or `Escape` once nothing nearer takes it ([keyboard.md](keyboard.md#global-navigation)) leave it, and so does `Ctrl+B`.
Links, Back / Forward and switching tabs keep it on; another view, such as Settings, turns it off, and so does a restart.

On a tablet the toolbar above the keyboard stays, and the system Back leaves Focus mode after it has closed what is open and zoomed out.
A phone layout does not offer it, and narrowing the window to one turns it off.

## Side pane

A `Shift+click` on a page link, block reference or tag, in a block, in page mode or in a canvas card, on a page's name where a list shows it, on a bookmark or on a recent page, opens its page in a **side pane** beside the current view, which stays editable.
The block menu of a page link offers the same as *Open in side pane*, right after *Open in new tab*, so the keyboard reaches it too.
The pane holds one page: opening another replaces it.
A tag shows what it is on; the notes on a tag are on its own page only.
Its text cannot be edited, but a task's checkbox there works, since it changes no text: ticking it completes the task, and the view moves with it.
Its title is a button: a click opens the page in the view and closes the pane, and `Ctrl+click` or a middle click opens it in a tab behind.
Its page links and block references are inert; a tag chip opens its tag in the view, and a web link opens in the browser.
Its close button or Escape inside it closes it; dragging its left edge, or `←` / `→` on that edge, resizes it, except on a touch screen, where it keeps its width.
That width is kept, across a restart too.
It closes when the space is switched, and coming back does not reopen it; it closes when its page is trashed or moved to another space, and it is not kept across a restart.
A phone layout has no side pane, and there the menu row is absent; with a mouse, `Shift+click` on a link opens its page in a tab behind instead.

## Recent pages strip

Below the top bar on desktop, a horizontal strip of the recently-opened pages in the active space.
The page on screen is not in it; in any other view the page you came from is.
A page opened in a background tab counts as opened once you see its tab, here, in the palette's recent pages and in *Last opened* alike.
Click to re-open; Ctrl/Cmd-click or middle-click opens it in a background tab, and Shift-click in the side pane.
The strip slides away as you scroll down and comes back as you scroll up, or at the top, without moving the text.
While the formatting bar stands above the text it stays away until you reach the top, and a list that scrolls in itself, as in Pages, does not move it.
It gives way to the tab bar, which lists the open pages itself: from the second tab on it is gone, and it returns when one tab is left.
A touch phone and Settings do not show it; on a phone the search sheet's all-pages list and the command palette offer the same recent pages, without the one on screen.

## Back and Forward

Browser-style **Back** and **Forward** arrows sit in the header on every view except on a touch phone, where an open page has Back alone.
They step through the journal days, pages and views visited in the current space.
Right-click an arrow, or hold it, for a list of the last ten steps: a click on one goes straight there.
Zooming a page into a block, or back out, is a step too: Back returns to the zoom before it, Forward goes back in, and the zoom stays with the page in its tab, through a tab switch, a closed tab reopened and a restart.
A journal day's zoom is not a step; there the back gesture zooms out first.
`Ctrl+Alt+←` / `Ctrl+Alt+→` and the mouse's back and forward buttons do the same ([keyboard.md](keyboard.md)).
The pages of a tab you closed are stepped over, until you reopen it.
Android's back gesture, the phone's way back, closes an open dialog, menu or popup first, then *Edit as Markdown*, asking about unsaved changes, then walks the same history.
Going back to the Pages, Search or Templates view finds its search text as it was left, with its filter chips and results, until a restart.
You come back to the place you left: the line that was at the top of the view stands there again, on a page with references and in a journal week, month or stream too, until you scroll, click or press a key.
So does the page that was open when the app was last hidden, as when Android closes it behind another.
A row of Agenda, Pages or Search that you opened with the keyboard is the current one again, so the arrow keys go on from it.
On a desktop, a page in block mode that you left while you were writing opens that line again, with the caret where it was. It stays closed if you had left it with `Escape` or a click elsewhere on the page, or had scrolled on past it.
A zoom that ends, by Back, `Escape` or the path, leaves its block where it was on screen, selected.
