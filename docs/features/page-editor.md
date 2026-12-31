# Page Editor

The view that opens when you navigate to a single page.
Not a sidebar entry — reached by clicking a page chip, the title in a list, a deep link, or by creating a new page.

- **Editable title** in the page header — rich rendering of inline `[[links]]` survives.
  The title and what is under it scroll away with the text.
  Until you are back at them the top bar has the page's icon and name (the last part of a path; the whole of it on hover), its bookmark and its ⋮, which then also has *Blocks* and *Page*; a click on the name goes back to the top.
  A canvas scrolls inside its own frame, so its title stays unless the window is too low for both.
- **Icon**: one emoji before the title, set with the page menu's *Set icon…* and changed by a click on it or with *Change icon…*; *Remove icon* takes it away.
  It stands before the page's name in lists too: bookmarks, tabs, Pages, Search, the palette, recent pages, the Agenda and the page headings of grouped results.
  A link to the page shows it as well, and so do the `[[` list, the way back to the page from a zoomed block, and the name a graph node shows on hover; a link to another space's page does not.
  It is not part of the name: sorting and search do not see it, a copied link and *Find in page* leave it out, and the note's Markdown stays the same.
  Like a bookmark, it syncs to your other devices.
- **Breadcrumb** of the folders of a namespaced title (`Projects › Website` above `Projects/Website/Backlog`); see [pages.md](pages.md).
- **Aliases** below the title.
- **Tag row**: inline tag editor for page-level tags; a click on a tag's name opens its page.
- **Properties**: a *Properties N* chip ends the tag row when the page has any, and opens the page's properties in a dialog (a bottom sheet on a phone); the menu's *Properties…* opens the same surface with or without any, which is how the first one is added. Under the tags stand, as chips, the [properties those tags list](tags-and-links.md#tags) that the page has a value for.
  A page with a state, a priority, a due date or a scheduled date of its own, as an import can bring, shows them there first.
  A page that is a template ends the row with *Page template* or *Journal template*, which opens Templates.
- **Block tree**: the editor proper.
  See [editor.md](editor.md).
- **Outline**: a slide-out sheet, opened from the page menu or with *Open outline* in the command palette, showing the page's heading hierarchy, each heading with its links, tags and block refs by title and its formatting rendered.
  A click goes to the heading, in blocks and in page mode, and opens a fold it is in; the arrow keys walk the headings.
- **References** below the page's own content, after a rule: a section per property that holds the page, *Incoming links*, *Incoming mentions* and *Outgoing links*, then a muted *words · blocks · created* line; see [tags-and-links.md](tags-and-links.md#references).
- **Page menu** (⋮), its rows in separated groups: Add (Add alias, Add tag, Properties…, Set icon…); View (Open outline, Collapse all headings and Expand all headings where the page has some, Page history, Show in graph, Open in new tab); Template (Use as template, Set as journal template, Canvas; not on a tag's page); Edit (Undo last page action and Redo last page action, for [what changed on this visit](editor.md#pitfalls-to-know), Edit as Markdown — the page as one markdown buffer, in place of its blocks, see [editor.md](editor.md#edit-as-markdown) — and Move to space when there is another space; on a phone also Edit as page / Edit as blocks).
  Then *Export*, a submenu that opens in place on a desktop and drills in on a phone's menu sheet: Copy app link (the page's `agaric://page/<id>` link; see [agent-access.md](agent-access.md#agaric-deep-links)), Copy as Markdown, Save as Markdown file (see [import-export.md](import-export.md#per-page-export)) and Print… (not on Android; see [appearance.md](appearance.md)).
  Move to Trash sits alone at the bottom, above how many words and blocks the page has.
- **Zoom into a block** to focus on a sub-tree: breadcrumb at the top, click parts to zoom out; each zoom is a Back / Forward step ([Back and Forward](moving-around.md#back-and-forward)).
- **Image lightbox / PDF viewer**: opens for inline attachments.
