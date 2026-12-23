# Session 5097 — A page can have an icon

#7611, part one: set it, and see it in the frame and the lists. One emoji per page in the `icon` property, an internal key like `bookmark`, so nothing new in the schema, the ops or the stores. *Set icon…* takes the place of *Insert emoji* in the page menu.

**Decisions.** Every icon on screen reads one query per space (`usePageIcon`) and picks its page from it, so a list of any length asks for nothing more and one change redraws one page's icons. It is read again on the `invalidated` name change, which an undo, a sync, an import and an MCP write send, and after *Edit as Markdown*, whose save the change feed reports only as properties. A text that is not one emoji (`LiHome` of an Obsidian plugin) stays stored and is exported, and is not drawn. Grouped results show the icon already, since they share `CollapsibleGroupList` with Search.

**Trap.** The tests' `invoke` refuses a command nobody stubbed, and every row that names a page now reads the icons. `src/test-setup.ts` starts each suite with no icons; a suite about them sets those query defaults to `{}`. A suite that sends an `invalidated` change still has to answer `query_by_property`.

**Left as it is.** Where a space had declared `icon` with another type, such as a select, the backend refuses an emoji and the app says the icon could not be saved, until that property is deleted in Settings.

**Tests.** Red on the old key list: the key itself, renaming to `icon` and merging it. Red with the change taken out: the export, the import, a Logseq import, the Markdown buffer, and each of the twelve places. `e2e/page-icon.spec.ts` runs on the bridge, and is red when the write is dropped. Stryker over `page-icons.ts` and `usePageIcons.ts` leaves log texts and fallbacks for a missing space, which no read reaches.
