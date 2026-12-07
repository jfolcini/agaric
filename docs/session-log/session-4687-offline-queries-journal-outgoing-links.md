# Session 4687 — an offline event no longer blanks the Pages view; a journal day lists its outgoing links

In the 1.0.3 AppImage, the Pages view showed "No pages yet", and a day linked with `/date` showed no incoming link. The vault and the backend were fine: the same build on a copy of the user's database, in a browser that stayed online, listed 276 pages and the incoming link. The cause is TanStack Query's default `networkMode: 'online'`. One window `offline` event, which WebKitGTK fires from the OS network monitor (GIO `GNetworkMonitor`), parks every query, and a parked query is neither loading nor failed, so each view shows its empty state. The `[[` picker and the journal's blocks call IPC directly, not through TanStack, so they kept working. Every read is a local IPC, so `queryClient` now sets `networkMode: 'always'`. Why the user's machine reported offline is not confirmed: the GIO builds checked afterwards both report the network available.

The missing outgoing link on the day holding the `/date` chip was a gap, not a regression. A date page always opens in the journal's day view, never in `PageEditor`, and only `PageEditor` mounted `OutgoingLinks`; `tags-and-links.md` said so. `DaySection` now mounts it in daily mode beside `LinkedReferences`, gated on `entry.pageId`.

The tests missed both. The specs run in Chromium, which never fires `offline`, and no spec opened the journal's day view after linking from it. New: `query-client.test.ts` runs a read with `onlineManager` offline; `pages-view.spec.ts` dispatches `offline` before opening the Pages view; and `outgoing-links.spec.ts` links another day with `/date` from the daily view, checks Outgoing links on the source day and the incoming link on the target day. The last two are on the bridge (`REAL_BACKEND_SPECS`). Each went red with its fix removed: the vitest read and the Pages spec without `networkMode`, the journal spec before the `DaySection` change, and `DaySection.test.tsx` with a wrong page id.

The sidebar's Sync arrows spun at Tailwind's turn a second, which reads as a whir on a glyph that repeats every half turn. A spinning `.lucide-refresh-cw` now takes 2 s, and its hover half-turn and the Settings cog's new one take `2.5 × --duration-moderate`. The cog's six teeth repeat every 60°, so it reuses `icon-half-turn` and never turns back. Each sidebar row's icon now makes one move of its own on hover or keyboard focus, chosen by the user over several rounds of previews. The rules sit under `[data-sidebar='menu-button']`, so the same icons in a toolbar or a list stay still:
- New page: the plus turns a quarter.
- Journal: a page is ripped off. A paper-filled top sheet with a perforated top edge tears from the left, pivoting on its top right corner as the rings dip and spring back, then drops away and fades.
- Agenda: the tick draws again.
- Pages: the lines write left to right.
- Search: the lens looks around.
- Tags: the tag swings on its hole.
- Graph: the top node fills, a dot runs down the stem and along the bar, and the right node fills as it arrives. The dot, like the journal's sheet, is a part hidden at rest that `withHiddenPart` (`nav-items.ts`) adds to the lucide icon.

A redrawn stroke starts hidden past its own length (so no round-cap dot shows before it starts) and keeps its end with `forwards`. Delays are token multiples, so the Animations setting reaches them. The sidebar's Trash already lifts its lid, because lucide's `Trash2` carries the `lucide-trash` class, and stays as it was. The real icons were checked frame by frame by pausing their animations at fixed times.

`micro-animations.spec.ts` checks:
- each gesture starts on hover;
- the journal's Add block plus does not turn;
- the redrawn agenda tick ends drawn, a graph node empties again, and the dot and the torn sheet end hidden.

Each check went red with its rule, its `forwards`, its base `fill-opacity`, the dot's `opacity` or the plus's scoping removed. The built CSS shows the slower spin on the Sync icon only, and no spin under the Off setting or reduced motion.

Suites run: vitest over `src/components/journal`, `JournalPage`, `src/components/backlinks` and `query-client`; `npm run typecheck`; oxlint and oxfmt on the changed files; `outgoing-links.spec.ts` and `pages-view.spec.ts` on the bridge; on the mock, the `journal-*`, `references-*`, linked-references, `font-size-scaling`, `micro-animations` and `icon-button-sizes` specs. `src/index.css` has no area tag, so `just e2e-related` leaves every lane to CI.
