# Session 4626 — a side pane

The session ran the #6550 spike. The plan was a second, read-only `PageEditor` in a resizable right pane, checked against four exit limits: under about 20 singleton call sites, no new Zustand store, both panes correct through a reload, and a crash in one pane that leaves the other standing.

- **A second `PageEditor` fails limit 1 several times over.** `PageEditor` and `BlockTree` have no read-only mode. A tree owns the focused block whenever its store holds the id, so two trees on one page both own it. In a restoring probe, one click mounted an editor in both panes, the blur that followed cleared focus, and typing sent no `edit_block`. Grep over `src/` (no tests, no mock, no comment lines, one site per line) counts the sites that read what such a pane collides with:
  - 63 `useBlockStore` accesses;
  - 28 document and window listeners under the page;
  - 21 `storeOwnsBlock` / `addOwnedBlockListener` callers;
  - 18 `active-editor.ts` sites;
  - 16 DOM lookups that take the first match, among them 5 `#main-content`;
  - 11 `getPageStore` / `forEachPageStore` callers;
  - 11 `selectedBlockId` reads;
  - 11 `currentView` reads.

  Those total about 180. Not every site would need an edit, but the three choke points alone (focus ownership, `storeOwnsBlock`, the newest-provider slot `getPageStore`) come to 95.
- **The pane uses the `{{embed}}` read path instead.** `PageReader` builds its own page store and draws it with `EmbeddedBlockTree`. Opening the pane takes two functions in `useOpenInBackgroundTab.ts`, the mount in `App.tsx` and the provider in `main.tsx`. The block-menu row adds its row in `BlockContextMenu.tsx`, its id in `block-context-menu/types.ts` and `source-toolbar-actions.ts`, and an opener type in `PageBlockMenu.tsx`. `forEachLivePageStoreGroup` and `mirrorToSiblings`, built for embeds (#4550), keep both panes correct through a sync, MCP or undo reload. Pane state is React state behind a context, so there is no new store. Each side has its own error boundary.
- **Shipped as the smallest version.** On desktop, Shift+click on a page link, or *Open in side pane* in the block menu, opens the page. Escape or the close button closes the pane, and its left edge resizes it. Like an embed, the pane renders without an editor, but its task checkboxes still work. A phone layout has no pane and no menu row.
- **Closing on removal.** The pane first closed on the name-change bus's `removed` event. That bus publishes nothing past `NAME_CACHE_FANOUT_MAX_IDS`, so a batch trash left a dead page on screen. The pane now closes when the resolve store reports its page `deleted`. `healStalePageReference` marks the resolve store too, so a chip whose page a reload found trashed or moved renders as gone.
- **Space switch.** The pane first stayed hidden, keyed by space, and came back on return. A page trashed while the user was away was by then out of the flushed resolve cache, so it came back as an empty pane titled with the raw id. A space switch now closes the pane.
- **Left out on purpose:**
  - The pane is not in Back/Forward and not kept across a restart.
  - Opening it does not move focus into it; the landmark and the announcement cover screen readers.
  - A Shift+clicked `((ref))` opens its page without revealing the block, because `selectedBlockId` is a one-shot global that only the view's editor consumes.

  If any of this matters later, the place for it is a field on the per-space `useTabsStore` slice, not a new store.
- **e2e-related.** A `sidepane` area was added. `PageReader.tsx` still selects every `@pages` spec, because its path contains `page`.

Ran:
- `just check-fe`
- `e2e/side-pane.spec.ts` on the bridge
- the neighbouring bridge and mock specs
- `prek run` with its manual stage over the changed files

Every new test was shown red by a restoring mutation. `just e2e-related` selects the whole lane, because the i18n catalogs, `App.tsx` and `main.tsx` have no area, so CI's run is the check.
