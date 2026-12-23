# Session 5105 — one page row

PR 5 of #7603. In the Pages list a page in a folder was another kind of row: no checkbox, no bookmark, no counts, a grey file icon and a bin that a finger could not see. Now every page is the same row (`PageRow`), indented by its depth and named by the last part of its path, and a folder that is no page is a row of its own (`FolderRow`). Each is one row of the virtual list, so all are 44 px tall and a long folder no longer mounts whole. The recursive `PageTreeItem` stays for the *Pages tree* under a page, without what only the list used.

What a page offers is in its menu: *Open in new tab*, *Bookmark*, *Copy link*, *Rename*, *Move to space…*, *Delete*, and *Create page under …* where it holds pages. The menu is `NewTabTarget`'s, which #7703 gave rows of its own. On a phone a hold used to tick the row; it now opens that menu, with *Select* first, as the issue decides for blocks in PR 7. Rename and the page's title write through one function, `savePageTitle`. Its answer goes to `renameNested` (#7721), so a rename from the list asks about the pages under it too.

A folder's number counts every page under it in the space, so it does not grow while the list loads; that reads the page index once, and only when a listed page is in a folder. The folded folders are a preference of the space on the device. A search shows every match, folded or not, and changes nothing that is folded.

The `#tags` and `#todos` badges are gone, and with them the four flags `list_pages_with_metadata` worked out for each row: nothing else read them.

A bookmarked page in a folder has two rows, so a shift-click range goes by the row pressed, not by the page. The path above the title of an opened page is left for a later PR: `PageHeader.tsx` belongs to #7610 now.

Mutation testing ran over `PageRow`, `FolderRow`, `usePageRowMenu`, `usePageBrowserGrouping` and `usePageBrowserFolders`. It found four gaps, now tested: a fold after a switch of space belongs to the new space, a plain click with a mouse while rows are ticked opens the page, *Move to space…* appears once a second space is there, and what each toast says. It also showed two `stopPropagation` calls nothing needed; they are gone. What survives is class names, log texts, guards the types already make, the boundary minutes of `formatRelativeShort` (unchanged here), and the touch prefetch and the folder reads, which the `PageBrowser` suites cover and the scoped run did not load.

The reviewer found that range, and that Escape in *Rename* and *Move to space…* lost the focus; both dialogs now give it back with `useReturnFocus`. The menu now opens from anywhere on the row, the star and the checkbox included.

Reds, each with `just falsify` or the line taken out:

- without `getRowKey` in `PageBrowser.tsx`, `PageBrowser.bookmarks.test.tsx` "takes a shift-range from and to the row pressed": `expected ['a'] to deeply equal ['a', 'b']`;
- without `void renameNested(done)` in `usePageRowMenu.tsx`, its unit test and `rename-nested.spec.ts` "asks from the menu of a row in Pages too": no question comes;
- without the focus given back, `pages-keyboard-controls.spec.ts` "Escape from Rename and Move to space…": `Received: inactive`;
- with the old header count, the four counts in the `PageBrowser` suites.

Run: the whole vitest suite, clippy, the nextest of what the Rust change reaches, and the Playwright specs of the Pages view on the mock and on the bridge.
