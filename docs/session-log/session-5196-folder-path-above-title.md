# Session 5196 — The folder path above a page's title

#7603, the last line of PR 5, and two notes on the pull request before it (#7780).

- The path of a page inside a folder stands above its title, in Focus mode too. A folder opens the page with that title, else *Pages* at the folder (`src/stores/open-page-folder.ts`).
- `Ctrl+H` alone moves the cursor to *Replace with*; the button beside the search only opens and closes the row. WebKit on macOS leaves the cursor in the search when a button is clicked, so the button needed two clicks to close it.
- In a tag's ⋮, `ArrowUp` after a click beside the rows goes to the last one.
- On a phone the parts of a long path overlapped, so a tap could open the folder beside the one pressed. The parts give way now, in the zoom trail too (`ui/breadcrumb.tsx`).

Decisions and traps:

- *Pages* shows a folder through its *Page path* filter, not the search text: the text matches `My Work/…` for `Work/` and stops loading once it has found a few pages.
- That filter takes the place of the others, but the journal one, and of the search text. Added to them, two folders opened in turn would leave an empty list.
- A folder is a page only by the exact title, as in the *Pages* tree. If the page list cannot be read, the folder shows.
- `descendantGlob` moved from `PagesTreeSection.tsx` to `page-tree.ts`. It keeps the spaces inside a title now, since the filter's chip shows the pattern.

A flake met on the way, on `main` too (13 runs in 24): *a page-level Ctrl+Z after leaving page mode* in `e2e/page-mode.spec.ts` clicked *Blocks*, which scrolls away with the title since #7610, so the page went to the top and the block it looks at was not drawn. It switches by the shortcut now.

The review found the overlap, a stale comment, and that `breadcrumb-navigation.spec.ts` belongs on `REAL_BACKEND_SPECS`: it reads `pages_cache`.

Ran, each red first: `open-page-folder`, `pageBrowserFilters`, `PagesTreeSection`, `PageHeader`, `SearchPanel.replace` and `TagList` tests; `e2e/breadcrumb-navigation.spec.ts` (red on `main`'s header, and at phone width without the fix).
