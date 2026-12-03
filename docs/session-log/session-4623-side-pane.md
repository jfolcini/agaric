# Session 4623 — a read-only side pane

The session ran the #6550 spike. The plan was a second, read-only `PageEditor` in a resizable right pane, checked against four exit limits: under about 20 singleton call sites, no new Zustand store, both panes correct through a reload, and a crash in one pane that leaves the other standing.

- **A second `PageEditor` fails limit 1 by about ten times.** `PageEditor` and `BlockTree` have no read-only mode. A tree owns the focused block whenever its store holds the id, so two trees on one page both own it. In a restoring probe, one click mounted an editor in both panes, the blur that followed cleared focus, and typing sent no `edit_block`. Counted by grep over `src/`, about 190 call sites read the singletons such a pane collides with. Most of them pass through three choke points: focus ownership (`useBlockStore`), `storeOwnsBlock`, and the newest-provider slot `getPageStore`.
- **The pane uses the `{{embed}}` read path instead.** `PageReader` builds its own page store and draws it with `EmbeddedBlockTree`. It touches 4 existing call sites: two in `useOpenInBackgroundTab.ts`, the mount in `App.tsx`, and the provider in `main.tsx`. `forEachLivePageStoreGroup` and `mirrorToSiblings`, built for embeds (#4550), are what keep both panes correct through a sync, MCP or undo reload. Pane state is React state behind a context, so it needs no store. Each side has its own error boundary.
- **Shipped as the smallest version.** On desktop, Shift+click on a page link, or *Open in side pane* in the block menu, opens the page. Escape or the close button closes the pane, and its left edge resizes it. A phone layout has no pane and no menu row.
- **Dead-page hole, found by the spike and fixed.** The pane first closed on the name-change bus's `removed` event. That bus publishes nothing past `NAME_CACHE_FANOUT_MAX_IDS`, and `healStalePageReference` never published to it, so a trashed page could stay on screen. The pane now closes on the resolve store's `deleted` status. `healStalePageReference` marks the resolve store too, so a chip whose page a reload found trashed or moved now renders as gone.
- **Left out on purpose:** the pane is not in Back/Forward and not kept across a restart. A Shift+clicked `((ref))` opens its page without revealing the block, because `selectedBlockId` is a one-shot global that only the view's editor consumes. If any of this turns out to matter, a field on the per-space `useTabsStore` slice is the place for it, not a new store.
- **e2e-related.** A `sidepane` area was added. `PageReader.tsx` still selects every `@pages` spec, because its path contains `page`.

Ran:
- `just check-fe`: 27828 tests passed.
- `e2e/side-pane.spec.ts` on the bridge: 13 tests.
- Nearby bridge specs: 95 passed.
- Nearby mock specs: 72 passed.
- `prek run` and its manual stage over the changed files.

Every new test was shown red by a restoring mutation. `just e2e-related` selects the whole lane, because the i18n catalogs, `App.tsx` and `main.tsx` have no area, so CI's run is the check.
