# Session 5142 — A page's icon on the links to it

#7611, part three: the icon before the name in a page link, static and in the editor, in the `[[` list, the zoom bar, the Agenda's and the day panels' page names and page headings, query lists, tables, boards and groups by page, and the graph's tooltip.

**Decisions.** A link gets the emoji as a `data-icon` attribute that `index.css` draws, so no copy, search or saved text can hold it. The editor's link is outside React and watches the space's one query through a `QueryObserver` (`watchPageIcon`), dropped when the link goes. The zoom bar's trail is blocks, not the page, so the icon takes the place of the house on the button that leads back to the page. `PageLink` draws the icon itself when it writes the page's name, so every row and heading made with it has one. The graph's nodes keep their look and name; only the tooltip has the icon.

A query result that is itself a page has the icon where its page glyph was, or before its title in a table or on a card.

**Trap.** An `inline-block` icon can end a line with its name on the next, at about a quarter of the widths tried. The icon is inline text with a no-break space after it, which is also why the link's underline runs under it.

**Tests.** `page-icon-surfaces.test.tsx` covers each place, and each is red with its line taken out. `e2e/page-icon.spec.ts` checks in the real app that the copied text, *Find in page*, the saved Markdown and the width of a link being edited do not change, that a zoomed page's way back has the icon, and that no width parts the icon from the name.
