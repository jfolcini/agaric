# Pages

Browse every page in the active space.
Its filter chips are detailed in [../PAGES.md](../PAGES.md).
The first row is search, then sort, saved views and a **New page** button.
In a narrow window, and beside the sidebar in half a screen, sort and **New page** are icons, and a **⋮** menu holds the saved views, *Templates* and *Advanced query*. Beside the sidebar the number of pages is on the title's line; a narrow window has no room for it.
Search takes focus when you open the view with a mouse or trackpad, never on a touch screen, so a phone's keyboard does not cover the list.
Search finds a title that holds every word typed, in any order.
It looks through every page, loading the rest of the list while it finds few or none.
In the search box `Enter` opens the first page found, or the New page dialog with the name typed when no page matches, and `↑` / `↓` choose another page while the typing goes on.
If a part of the list fails to load, an error card offers *Retry*.
While the search text names no page, a **Create page "…"** row after the results, or in their place when there are none, opens the New page dialog with that title.
Where the text is a journal day that has a page (`2026-11-20`), which the list leaves out, that row opens the day instead, and so does `Enter`.
A saved view keeps the list's sort and filters; like an Advanced Query saved view, it is a page of its space that syncs between devices and stays out of every page list, the `[[` picker, the graph and search, and a deleted one waits in the Trash.
Once an opened view's sort or filters are changed, *Save changes to …* at the top of the *Saved views* menu keeps the changes in it; the message that says so has an *Undo*.

- **Folders**: a `/` in a title puts the page in a folder, e.g. `Projects/Website/Backlog`.
  The `//` of an address is no folder: a page titled `https://example.com` is one row, and one file in an export and in the Markdown mirror.
  A page in a folder is the same row as any other, indented; a folder shows how many pages it holds.
  The arrow folds a folder, and this device remembers which ones are folded in each space.
  An open page inside a folder has its path above the title: a folder there opens the page with that title, or *Pages* with only what that folder holds when there is no such page.
  A middle click or `Ctrl`+click on a folder that is a page opens it in a tab behind.
  The folder then stands in place of your own filter chips; they are back when you close its chip or leave *Pages*.
  A `+` on a folder creates a page in it through the New page dialog.
  The folder's menu, by right-click or a hold, does the same, and *Rename* there renames every page in the folder, with Undo; when one of the new titles is taken, none is renamed. A page whose title was changed elsewhere in that moment keeps it, and the message counts it.
- **A page's menu**: right-click a row for *Open in new tab*, *Bookmark*, *Copy link*, *Rename*, *Move to space…* and *Delete*, or on a touch phone hold it, where the page's title stands above the rows and *Select* comes first.
- **Sort**: Alphabetical, Last opened, Created, Last edited, Most linked, Most content.
  Every sort orders all the pages in the space, not just the loaded ones.
  Alphabetical ignores accents and case (`Émile` sorts with E); Last edited counts an edit to any block on the page; Last opened is this device's own history, never synced.
  Sorted by *Created*, each row says how long ago its page was made instead of last edited.
- **Filter chips** narrow the list.
  A space starts with *Exclude journal pages*, which hides the `YYYY-MM-DD` pages until you remove it.
  On a phone they are in a sheet behind the **Filters** button beside the search box, which shows how many you added; *Exclude journal pages* is a switch there and does not count, and the filters you added also stand on one line under the box.
- **Multi-select** pages with their checkboxes, `Ctrl`/`Shift`+click on the row, or on a touch phone with *Select* in the menu a hold opens.
  With the arrow keys on a page, `Space` selects it. `Shift`+click selects from the page picked last to the one clicked, and a second one shortens or turns that range.
  While pages are selected, a tap on a touch screen picks a page instead of opening it.
  *Select all* takes every page the list has, those further down that are not loaded yet too, but not the pages in a closed folder. `Escape`, the bar's ✕, or Back on Android, ends the selection.
  The bar that appears at the foot of the view moves no row; it trashes them (asking first, with Undo), adds a tag (search for one, or *Create* it, and it is on every page at once), sets or clears a property, bookmarks them, or moves them to another space.
- **Rename** a page from its menu, or by editing its title in the page editor: Enter saves it and goes on in the text, and leaving the title or the page saves it too; `Esc` takes back what was typed.
  *Rename* in the menu opens with the page's own name selected, without its folder, so typing replaces it.
  A title that could not be saved, as when another page has it, stays in the field, marked, so you can change a word of it, in the menu's *Rename* too; `Esc` gives the old one back.
  When it failed for another reason than the title, the message offers *Retry*.
  A right-click on the title offers *Insert emoji…*, *Paste* and, on selected text, *Cut* and *Copy*.
  What you paste or drop into a title becomes one line of plain text.
  Titles are unique in a space, ignoring case and spaces at the ends, and a title cannot be another page's alias.
  Renaming onto a taken name is refused, and creating one (`[[name]]` included) opens the page that has it.
  Two devices can still each make the same title while apart; after they sync, one of them renames its newer page `Title (2)` ([Sync](sync.md#how-sync-runs)).
  When other pages stand under the old title (`Health/Sleep` under `Health`), a question shows what each would be called: *Rename 2 pages* renames them all, at every depth, and *Only this page* or Escape leaves them.
  A page whose new title is taken keeps its name, and the question says so.
  One `Ctrl+Z` on the renamed page puts all the titles back; past 200 pages, a second one does the rest.
- **Bookmarks**: bookmarked pages appear in a separate flat list above the others.
  A bookmark is stored on its page, so your bookmarks, and their order in the sidebar's Bookmarks list, sync to your other devices.
  Removing one there, by its icon or its right-click menu, offers Undo.
  Bookmarks reorder by dragging a row of the sidebar's list, or from the keyboard with Space, the arrow keys and Space again.

To create a new page: the *New Page* button in the sidebar or in the Pages header, `Ctrl+N`, the palette's *Create new page*, or the palette's *Create page "…"*, offered below what its search matches unless a page has that very name or alias.
Each opens the **New page** dialog; the last fills in the search text.
A title typed and not used is there the next time the dialog opens; *Cancel* clears it.
As you type a title it lists up to five pages with a similar name (the same matching as the `[[` link picker, aliases included); a click on one opens it, and `↓` goes from the title to them.
When a page already has that title or alias, the dialog says so and offers *Open it* in place of *Create*.
In a space with [templates](templates.md), *Start from* under the title makes the page with a template's blocks in it; it starts at *Empty page* every time.
Enter creates the page, which opens in the active tab; a blank title makes the first free `Untitled N`, and one that ends in a `/` the first free one in that folder.
Here and in a rename, spaces around a `/` and empty parts of the path are dropped.
You can write on straight away: what you type while the page is being made becomes its first line.
A folder's `+`, here or in *Pages inside* at the foot of a page, and *Create page under …* in the menu of a page that holds others, open the dialog with the folder filled in and show the parent path.
