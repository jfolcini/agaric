/**
 * The page matcher behind the `[[` link picker and the New page dialog: what
 * pages a typed name finds, and whether one of them already carries it.
 *
 * One function, `matchPages`, so the two surfaces cannot disagree about what
 * "already exists" means. The picker keeps its own resolve-cache seeding
 * (`useBlockResolve.searchPages`); this module only reads, plus the lazy
 * `pagesListRef` fill each caller's cache owns.
 */

import { FileText } from 'lucide-react'
import { matchSorter, rankings } from 'match-sorter'

import type { PickerItem } from '@/editor/SuggestionList'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { untitledOr } from '@/lib/block-title'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { displayPageTitle, isDateFormattedPage } from '@/lib/date-utils'
import { foldForSearch } from '@/lib/fold-for-search'
import { logger } from '@/lib/logger'
import { getPageDisplayName } from '@/lib/page-display'
import { searchBlocksLimit } from '@/lib/safe-limit'
import { quoteOperatorWords } from '@/lib/search-query/serialize'
import { requireActiveScope, requireActiveSearchScope } from '@/lib/space-scope'
import { pageOnScreen } from '@/stores/page-on-screen'
import { getRecentPagesForSpace } from '@/stores/recent-pages'
import { useSpaceStore } from '@/stores/space'

// ── Strategy helpers ────────────────────────────────────────────────────
//
// Each function below represents a discrete resolution strategy used by
// `matchPages`. They do not close over React state — the only mutable state
// they touch is the cache passed in explicitly. Keeping them as free
// functions makes the dispatcher at the bottom a linear sequence.

/**
 * One page suggestion as the strategies deal in it: the RAW title, exactly
 * as stored. The strategies stop at this shape and the dispatcher renders it
 * into a `PickerItem`, so the resolve-cache seed can be handed the
 * un-split path instead of `makePagePickerItem`'s leaf-only label. See
 * `populatePageResolveCache`.
 */
export interface PageRow {
  id: string
  title: string
}

export type PagesListRef = React.RefObject<PageRow[]>

/**
 * Ref to the generation counter bumped by the name-change-bus subscriber on
 * EVERY event (any kind, any entity) — see `nameChangeGenerationRef` in
 * `useBlockResolve` and the guards below.
 */
export type GenerationRef = React.RefObject<number>

/**
 * Ref to a per-list monotonic sequence counter — one for `pagesListRef`
 * fills, a separate one for `tagsListRef` fills (`pagesRequestSeqRef` /
 * `tagsRequestSeqRef` in `useBlockResolve`).
 *
 * The generation guard above makes a fill correct with respect to
 * *invalidations*, not with respect to *request ORDER*: two fills started in
 * the same generation (no invalidation between them) both pass it, so
 * whichever RESOLVES last wins, even if it was the earlier-STARTED request
 * racing a fresher one. This ref closes that. It is bumped synchronously at
 * DISPATCH time (before the IPC await), so it always reflects the highest
 * sequence number ISSUED so far, regardless of resolution order. A fill's
 * write is gated on `seqRef.current === (the value it captured at dispatch
 * time)` — i.e. "no newer request for this same list has been issued since
 * I started" — composed with (not replacing) the generation/space checks.
 *
 * Split per-list rather than shared with its sibling: an unrelated tag fill
 * issued between two page fills would otherwise starve out an
 * earlier-but-still-uncontested page fill, which is a needless extra
 * over-rejection this ref has no reason to cause (contrast the generation
 * ref, which is deliberately shared — see its comment in `useBlockResolve`).
 */
export type RequestSeqRef = React.RefObject<number>

/**
 * Splits a `parent/child/leaf` title into `{ label: leaf, breadcrumb: 'parent / child' }`.
 *
 * Bug 1: delegates to the shared `getPageDisplayName` formatter so
 * the picker is the canonical reference implementation for every other
 * "leaf + breadcrumb" surface (tabs, recents chip, inline link chip, group
 * headers). Behaviour is byte-identical to the inlined helper this
 * replaced — non-namespaced titles return `breadcrumb: undefined`, which
 * matches the original `formatNamespacedLabel` contract because
 * `getPageDisplayName`'s non-namespaced branch never assigns the field.
 */
function formatNamespacedLabel(title: string): {
  label: string
  breadcrumb: string | undefined
} {
  const { label, breadcrumb } = getPageDisplayName(title, 'leaf-with-breadcrumb')
  return { label, breadcrumb }
}

/**
 * The single render site for the `'Untitled'` placeholder **on the
 * page-title picker items built from a page row**, i.e. everything produced
 * by `searchPagesViaCache` and `searchPagesViaFts`. Cache seeds
 * (`searchPagesViaCache`'s fallback fetch, below) store the RAW title (`''`
 * for NULL content), matching the backend's `COALESCE(b.content, '')` so
 * `comparePageRows` sorts a NULL-content page exactly where a refetch would.
 * Baking `'Untitled'` into the stored title instead would sort it under `U`
 * locally and under `''` (first) on the backend. The placeholder still needs
 * to be SHOWN, so it is applied here, once, at display time, rather than at
 * every seed site.
 *
 * `untitledOr` / `blockFirstLineOr` live in `@/lib/block-title` now
 * — shared with the resolve-store BLOCK title seed (`searchBlockRefs`
 * below, plus the two other seed call sites in
 * `use-block-link-resolve.ts` / `use-block-navigate-to-link.ts`), which is
 * a different surface with its own truncation rules, not a page title.
 */
function makePagePickerItem(id: string, title: string): PickerItem {
  const { label, breadcrumb } = formatNamespacedLabel(untitledOr(title))
  // A journal title holds no `/`, so only an unsplit title can be one.
  const shown = breadcrumb === undefined ? displayPageTitle(label) : label
  return { id, label: shown, title, icon: FileText, breadcrumb }
}

/** The most title rows a query lists. */
const PAGE_ROWS_SHOWN = 20

/**
 * Short-query strategy: fuzzy-match against the preloaded pages cache.
 * Lazily falls back to `listAllPagesInSpace` when the cache is empty,
 * populating `pagesListRef` as a side effect for subsequent calls.
 *
 * The lazy fallback is scoped to the current space via
 * `spaceId`. Cross-space `[[ULID]]` targets that are already in the
 * document continue to resolve via the shared resolve cache, they just
 * don't appear as new suggestions.
 */
async function searchPagesViaCache(
  q: string,
  pagesListRef: PagesListRef,
  generationRef: GenerationRef,
  requestSeqRef: RequestSeqRef,
): Promise<PageRow[]> {
  let source = pagesListRef.current
  if (source.length === 0) {
    // `listAllPagesInSpace` (the no-pagination IPC that returns every page in
    // the space) is required-active: with no active space
    // there are no page suggestions to offer, so short-circuit to an empty
    // list instead of dispatching (a Global scope is rejected by the
    // backend).
    const spaceId = useSpaceStore.getState().currentSpaceId
    if (spaceId == null) return []
    // Capture the name-change-bus generation BEFORE the IPC. The
    // space check below only catches a space switch mid-flight; it says
    // nothing about an invalidation/rename/removal landing on THIS space
    // while the fetch is in flight, which is a routine background
    // event (`sync:complete` / `blocks:changed`, a restore, a large batch
    // trash). The bus subscriber bumps this counter synchronously on every
    // event, so a mismatch here means a fresher event landed than the one
    // this fetch started under — persisting `source` over it would
    // resurrect exactly the stale entries the bus exists to remove.
    const requestGeneration = generationRef.current
    // Capture this fill's own sequence number BEFORE the IPC, same
    // moment as `requestGeneration`. See `RequestSeqRef`'s comment.
    const requestSeq = requestSeqRef.current + 1
    requestSeqRef.current = requestSeq
    const pages = unwrap(await commands.listAllPagesInSpace(requireActiveScope(spaceId), null))
    // Seed the RAW title (`''` for NULL content), matching the
    // backend's `COALESCE(b.content, '')` `ORDER BY`. The `'Untitled'`
    // placeholder is applied at the render site (`makePagePickerItem`)
    // instead, so it never leaks into the sort key or the search-match text.
    source = pages.map((p) => ({ id: p.id, title: p.content ?? '' }))
    // Only persist the lazy fill while the active space is still
    // the one the fetch was issued for. A space switch mid-flight would
    // otherwise re-seed the just-invalidated cache with the OLD space's
    // pages (the hook-level subscriber clears the ref on switch, but it
    // cannot see this in-flight promise).
    // AND only while no name-change-bus event has landed since. See
    // the comment above `requestGeneration`.
    // AND only while no newer fill for this same list has been
    // ISSUED since. See `RequestSeqRef`'s comment.
    // The three conditions are evaluated SEPARATELY rather
    // than as one `&&`, because they do not all mean the same thing about
    // the rows that just arrived. Space + generation say whether `source` is
    // still SERVABLE at all (right space, no mutation since it was issued);
    // the sequence only says whether it is the FRESHEST fill. See the two
    // rejection branches below.
    const spaceStillActive = (useSpaceStore.getState().currentSpaceId ?? '') === spaceId
    const generationUnchanged = generationRef.current === requestGeneration
    const isLatestFill = requestSeqRef.current === requestSeq
    if (spaceStillActive && generationUnchanged && isLatestFill) {
      pagesListRef.current = source
    } else if (spaceStillActive && generationUnchanged) {
      // LOST THE TIE-BREAK, but still SERVABLE: return the freshest
      // rows in hand, without persisting. "Freshest in hand" is
      // `pagesListRef.current` when the winner has already filled it,
      // and this fill's own `source` otherwise — see the assignment at the
      // end of this branch. Full rationale follows.
      //
      // The space is unchanged and no name-change-bus event
      // has landed, so `source` is a valid snapshot of THIS space at THIS
      // generation: it is merely not the freshest one, and a newer fill has
      // been ISSUED that should own the cache. So: do not PERSIST it (the
      // earlier-issued fill must not overwrite the later-issued one), but DO
      // RETURN something usable.
      //
      // Falling through to `source = pagesListRef.current` below, with the
      // genuinely-unsafe cases, would read ZERO pages on the common
      // cold-cache path: in-order IPC means the earlier-issued fill resolves
      // FIRST, so the winning fill has only been issued, not resolved, and
      // nothing has written the ref yet. The picker would render EMPTY for
      // one round trip while typing fast into a cold cache, discarding data
      // whose only flaw is being one keystroke old.
      //
      // Deliberately NOT extended to the space/generation cases: those are
      // correctness guards, not freshness ones. A space switch must never
      // leak the previous space's pages into the new space's picker, and a
      // rename/removal/invalidation means `source` carries exactly the
      // stale/deleted row the generation guard exists to keep out.
      //
      // Plain `source` is wrong in the OTHER resolution order: when the
      // later-issued winner resolves FIRST and persists, this loser would
      // hand back its own older `source` with the winner's fresher rows
      // sitting in `pagesListRef.current`. Prefer the ref whenever the
      // winner has already filled it; fall back to `source` only when it
      // hasn't (the in-order case above).
      source = pagesListRef.current.length > 0 ? pagesListRef.current : source
    } else {
      // The fetch was rejected for a reason that also makes it unsafe to
      // RETURN. Two of those, both requiring the discarded `source` to be
      // replaced rather than served:
      //   - A name-change-bus event (rename/removal/invalidation) landed on
      //     THIS space while the fetch was in flight, so
      //     `pagesListRef.current` has been cleared, patched or overwritten.
      //     Serve THIS call's result from there instead of the discarded
      //     `source`: the caller (`searchPages`, and via
      //     `populatePageResolveCache`, the shared resolve store) would
      //     otherwise still receive the exact stale/deleted/renamed row the
      //     guard exists to keep out of the cache — just for one call
      //     instead of forever, which is still wrong.
      //   - A SPACE SWITCH landed mid-flight and a fill for the NEW space has
      //     already completed and populated `pagesListRef.current`: this
      //     branch then hands the new space's rows back to a call issued for
      //     the OLD space. Harmless (arguably more correct than serving
      //     nothing), and no cross-space WRITE is reachable through it —
      //     `populatePageResolveCache`'s `batchSet` stays gated on
      //     `requestSpaceId` (captured by the caller before dispatch, not on
      //     this fallback path), so a stale-space call can read the new
      //     space's rows here but can never seed the resolve store under the
      //     old space's key.
      source = pagesListRef.current
    }
  }
  // A blank row's only searchable text is the DISPLAYED "Untitled"
  // placeholder. Matched at FILTER time only: `source`'s rows still carry the
  // raw `''` title, so the sort-key invariant is untouched.
  //
  // Blank rows do NOT go through `matchSorter`. A blank row has no title to
  // fuzzy-rank, and ranking the placeholder text puts it in the SAME tiers a
  // real title can reach — `un` scores STARTS_WITH against "Untitled", and
  // same-tier ties fall back to `localeCompare`, which "Untitled" wins against
  // most real titles starting "Un". So blank rows crowd real matches out of
  // the slice budget. Instead: rank real content, admit blank rows by
  // `matchesBlankRowFolded`'s prefix test (the same predicate the FTS path
  // uses), and place real matches first unconditionally, so a placeholder row
  // can only fill a slot no real match wanted.
  //
  // Only for a non-empty query; an empty one lists by `orderForEmptyQuery`.
  // The blank-row comparison takes no per-row input, so it is hoisted to a
  // single value evaluated once rather than once per blank row: the
  // placeholder is recomputed per call rather than cached at module scope,
  // because `untitledOr` reads the live i18next instance and
  // `changeLanguage` can fire without a remount.
  //
  // ONE pass over `source`, and ONE statement of the blank/non-blank branch
  // (`isBlankPageRow`, inside `partitionPageRows`).
  let filtered: readonly PageRow[]
  if (q) {
    const blankRowsMatch = matchesBlankRowFolded(foldForSearch(q), foldedUntitledPlaceholder())
    const { real, blank } = partitionPageRows(
      source,
      () => true,
      () => blankRowsMatch,
    )
    filtered = [...matchSorter(real, q, { keys: ['title'] }), ...blank]
  } else {
    filtered = orderForEmptyQuery(source)
  }
  // Copy rather than hand back `pagesListRef.current`'s own objects — the
  // dispatcher and the cache seed both read these, and aliasing the ref's
  // entries would let a future consumer mutate the lazily-filled cache.
  return filtered.slice(0, PAGE_ROWS_SHOWN).map((p) => ({ id: p.id, title: p.title }))
}

/**
 * What the picker lists before anything is typed: the pages used last, then named pages by title,
 * then days from the newest, then untitled pages. The page on screen is left out of the first
 * group, since a link to it is the one least wanted.
 */
function orderForEmptyQuery(source: readonly PageRow[]): PageRow[] {
  const onScreen = pageOnScreen()?.pageId
  const byId = new Map(source.map((row) => [row.id, row]))
  const recent = getRecentPagesForSpace().flatMap(({ id }) => {
    const row = byId.get(id)
    return row && id !== onScreen ? [row] : []
  })
  const recentIds = new Set(recent.map((row) => row.id))
  const rest = source.filter((row) => !recentIds.has(row.id))
  const { real, blank } = partitionPageRows(
    rest,
    () => true,
    () => true,
  )
  const days = real.filter((row) => isDateFormattedPage(row.title))
  return [
    ...recent,
    ...real.filter((row) => !isDateFormattedPage(row.title)),
    ...days.toSorted((a, b) => (a.title < b.title ? 1 : -1)),
    ...blank,
  ]
}

/**
 * Decides whether a blank (NULL-content) page row matches a picker query,
 * given both sides already folded so neither is recomputed per row.
 *
 * A blank row has no searchable text of its own — only the "Untitled"
 * placeholder it displays — and matches that by PREFIX, not
 * substring.
 *
 * The prefix rule is the whole point. A substring test against the
 * placeholder makes every blank row match every substring of it ("unt",
 * "tit", "led", "title"), and because blank titles sort first a run
 * of them fills a result budget before any genuine match is considered.
 * `title` is a realistic query.
 *
 * Both filter paths (`searchPagesViaCache` and `searchPagesViaFts`) route
 * blank rows through this one function, so they cannot disagree about which
 * rows a blank page's match text qualifies for;
 * otherwise blank pages appear and then vanish as a query typed
 * progressively crosses the length threshold between them.
 *
 * This is about MATCH text only. Where the displayed label comes from is
 * `untitledOr` / `makePagePickerItem`, a separate question.
 *
 * Known limitation: prefix-only means a multi-word localised placeholder
 * (fr "Sans titre") is unreachable by its second word. Only `en` ships today.
 *
 * The empty-query guard is load-bearing: a RAW query that is non-empty but
 * folds to `''` — one made entirely of combining marks, which `foldForSearch`
 * strips — would otherwise hit `startsWith('')`'s vacuous truth and match
 * every blank row.
 */
function matchesBlankRowFolded(foldedQuery: string, foldedPlaceholder: string): boolean {
  return foldedQuery !== '' && foldedPlaceholder.startsWith(foldedQuery)
}

/**
 * The once-per-call value `matchesBlankRowFolded` needs for every blank row
 * it is asked about. Recomputed on every call
 * (never cached at module scope): `untitledOr` resolves through the live
 * i18next instance, and the active locale can change at runtime via
 * `i18next.changeLanguage` with no remount in between, so a module-scope
 * cache would keep serving a placeholder folded under the OLD locale after
 * such a switch. Once per `searchPages` call is still a large win over once
 * per blank row.
 */
function foldedUntitledPlaceholder(): string {
  return foldForSearch(untitledOr(''))
}

/**
 * The ONE statement of the picker's blank/non-blank page-row branch.
 *
 * Every site that needs the rule (`searchPagesViaCache`,
 * `searchPagesViaFts`, `appendCreatePageOptionIfNeeded`) reads it here, so
 * the sites cannot diverge.
 *
 * TRIMMED-empty, not `=== ''`, matching `untitledOr`: a whitespace-only
 * title displays the placeholder, so it must be MATCHED as the placeholder
 * too. `''` alone would leave `'   '` searchable by neither its own
 * (unfoldable) whitespace nor the "Untitled" the user can see.
 */
function isBlankPageRow(title: string): boolean {
  return title.trim() === ''
}

/**
 * The folded text a page row is MATCHED BY — a blank row by the "Untitled"
 * placeholder it displays, a real row by its own title.
 *
 * Both questions — "does this row match the query" and "is the query
 * already satisfied by this row" — read a row's name through this one
 * function, so they can disagree about the ANSWER (prefix vs. equality,
 * deliberately) but never about the TEXT. Folding the RAW title for one of
 * them would make querying "Untitled" surface the blank page AND offer to
 * create a second one beside it.
 *
 * `foldedPlaceholder` is passed in rather than computed here because the
 * blank branch takes no per-row input and callers are per-keystroke loops:
 * see `foldedUntitledPlaceholder` for why it is recomputed per call and not
 * cached at module scope.
 */
function foldedRowMatchText(title: string, foldedPlaceholder: string): string {
  return isBlankPageRow(title) ? foldedPlaceholder : foldForSearch(title)
}

/**
 * The single pass both filter paths make over a space's cached page list,
 * splitting it into the real-content rows and the blank rows.
 *
 * The two buckets are kept apart because blank rows must NOT go through
 * `matchSorter` and must NOT be able to outrank a real match — see
 * `matchesBlankRowFolded`'s docstring for the crowd-out this prevents. The
 * caller ranks `real` however it likes and concatenates `blank` after it.
 *
 * One pass, two buckets, at most one `.trim()` per row, on a list scanned
 * per keystroke.
 *
 * Both admit-predicates take the whole row, not just its title, because the
 * FTS path also has to drop rows already returned by FTS — from BOTH
 * buckets, which is exactly the kind of half-applied filter a per-bucket
 * `.filter` chain invites.
 */
function partitionPageRows(
  rows: readonly PageRow[],
  admitRealRow: (row: PageRow) => boolean,
  admitBlankRow: (row: PageRow) => boolean,
): { real: PageRow[]; blank: PageRow[] } {
  const real: PageRow[] = []
  const blank: PageRow[] = []
  for (const row of rows) {
    if (isBlankPageRow(row.title)) {
      if (admitBlankRow(row)) blank.push(row)
    } else if (admitRealRow(row)) {
      real.push(row)
    }
  }
  return { real, blank }
}

/** Titles ranked as the short-query path ranks them, with both sides folded like every other filter. */
function rankTitles(
  rows: readonly PageRow[],
  q: string,
  threshold: (typeof rankings)[keyof typeof rankings],
): PageRow[] {
  const folded = foldForSearch(q)
  // Combining marks alone fold to nothing, which every title would start with.
  if (folded === '') return []
  return matchSorter(rows, folded, {
    keys: [{ key: (row) => foldForSearch(row.title), threshold }],
  })
}

/**
 * Long-query strategy: the cached titles that hold the query, best match
 * first, then the pages only the full-text search finds, then blank ones. A
 * cold cache leaves the search's own order.
 *
 * The FTS call is scoped to the current space.
 */
async function searchPagesViaFts(q: string, pagesListRef: PagesListRef): Promise<PageRow[]> {
  // `searchBlocks` is space-scoped and rejects an empty scope, so with no
  // active space there is nothing to search.
  const spaceId = useSpaceStore.getState().currentSpaceId
  if (spaceId == null) return []
  const resp = unwrap(
    await commands.searchBlocks(quoteOperatorWords(q), null, searchBlocksLimit(PAGE_ROWS_SHOWN), {
      parentId: null,
      tagIds: [],
      scope: requireActiveSearchScope(spaceId),
      includePageGlobs: [],
      excludePageGlobs: [],
      caseSensitive: false,
      wholeWord: false,
      isRegex: false,
      blockTypeFilter: null,
      stateFilter: [],
      priorityFilter: [],
      dueFilter: null,
      scheduledFilter: null,
      propertyFilters: [],
      excludedPropertyFilters: [],
      excludedStateFilter: [],
      excludedPriorityFilter: [],
    }),
  )
  const matches = resp.items
    .filter((b) => b.block_type === 'page')
    // Carry the raw `''` rather than the placeholder, same as
    // the cache seed above. `makePagePickerItem` maps `''` to `'Untitled'`,
    // so the rendered label is unchanged; this value is only ever a label
    // input (never a sort or match key), which is what makes the two forms
    // interchangeable here and the render site the sole owner of the string.
    .map((b) => ({ id: b.id, title: b.content ?? '' }))

  // KNOWN LIMITATION, deliberately NOT fixed here. This
  // early return also means a cold cache defeats the placeholder search on
  // this path: a long query ("untitled") finds no blank row until something
  // has warmed `pagesListRef`, because unlike `searchPagesViaCache` this
  // path reads the cache but never fills it. In practice the picker opens
  // with an empty query and warms it first, so placeholder search is
  // reliable on the short-query path and best-effort on this one; an
  // invalidation landing mid-typing reopens the window. Closing it means
  // giving this path a fill of its own, with the fill's space / generation /
  // sequence guards, which is a change to the caching contract.
  if (pagesListRef.current.length === 0) return matches
  // The placeholder is folded once per call: see `foldedUntitledPlaceholder`.
  const blankRowsMatch = matchesBlankRowFolded(foldForSearch(q), foldedUntitledPlaceholder())
  const { real, blank } = partitionPageRows(
    pagesListRef.current,
    () => true,
    () => blankRowsMatch,
  )
  return uniqueRows([...rankTitles(real, q, rankings.ACRONYM), ...matches, ...blank])
}

/** The cached titles that hold the query's letters in order and are not listed yet, best first. */
function looseTitleMatches(
  q: string,
  listed: readonly PickerItem[],
  pages: readonly PageRow[],
): PageRow[] {
  const listedIds = new Set(listed.map((item) => item.id))
  return rankTitles(
    pages.filter((row) => !isBlankPageRow(row.title) && !listedIds.has(row.id)),
    q,
    rankings.MATCHES,
  ).slice(0, Math.max(0, PAGE_ROWS_SHOWN - listed.length))
}

/** The rows once each, at the first place each has, up to what a query lists. */
function uniqueRows(rows: readonly PageRow[]): PageRow[] {
  const byId = new Map<string, PageRow>()
  for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, { id: row.id, title: row.title })
  return [...byId.values()].slice(0, PAGE_ROWS_SHOWN)
}

/**
 * Alias-prefix strategy: looks up the query against the
 * page-aliases table by prefix and folds matches into the result list.
 *
 * Each alias hit becomes its own picker item carrying both `isAlias`
 * (visual differentiation) and `aliasText` (for the `[[text]]` input
 * rule's exact-vs-prefix disambiguation). Same-page dedupe against the
 * title strategy still applies — an alias hit is dropped when the page
 * is already in `matches` via title match.
 *
 * Returns every alias row the lookup found, the deduped ones included.
 *
 * Failure is logged at warn level — alias-service failure must never
 * abort the picker.
 *
 * Active-space scoping: the prefix command is scoped to
 * `useSpaceStore.getState().currentSpaceId` so the picker mirrors the
 * other strategies (`searchPagesViaCache` / `searchPagesViaFts`). With no
 * active space nothing is dispatched — there are no aliases to
 * surface before the store hydrates anyway.
 */
async function mergeAliasPrefixMatches(matches: PickerItem[], q: string): Promise<AliasRow[]> {
  if (q.length === 0) return []
  try {
    const spaceId = useSpaceStore.getState().currentSpaceId
    if (spaceId == null) return []
    const rows = unwrap(
      await commands.listPageAliasesByPrefix(q, PAGINATION_LIMIT, requireActiveScope(spaceId)),
    )
    if (rows.length === 0) return []

    const existingPageIds = new Set(matches.filter((m) => !m.isCreate).map((m) => m.id))
    const aliasItems: PickerItem[] = []
    const aliasRows = rows.map(([id, alias, title]) => ({ id, alias, title: title ?? '' }))
    for (const [pageId, alias, title] of rows) {
      if (existingPageIds.has(pageId)) continue
      existingPageIds.add(pageId)
      aliasItems.push({
        id: pageId,
        // Trimmed + i18n'd, via the same `untitledOr` the render
        // site uses (see its docblock: whitespace-only titles, not just
        // `null`, and the localised placeholder, not the English literal).
        label: `${untitledOr(title)} (alias: ${alias})`,
        title: title ?? '',
        isAlias: true,
        aliasText: alias,
      })
    }
    // Prepend in returned order (shortest-alias first → exact match first).
    matches.unshift(...aliasItems)
    return aliasRows
  } catch (err) {
    logger.warn('page-matcher', 'alias prefix lookup failed', { query: q }, err)
    return []
  }
}

/**
 * Appends (not prepends) a create-new-page option (`isCreate: true`) when the
 * query doesn't exactly match an existing page's title or alias. Consumers render the option
 * label via `t('properties.createNewPageAction')` / `t('pageProperty.createButton')`.
 * Create comes last, as in the tag picker.
 */
function appendCreatePageOptionIfNeeded(
  matches: PickerItem[],
  rows: readonly PageRow[],
  aliasRows: readonly AliasRow[],
  query: string,
  q: string,
  pagesListRef: PagesListRef,
): void {
  if (q.length === 0) return
  // The cold-cache arm is `rows` (this call's RAW page rows), not
  // the rendered `matches`. See the note below the fold guard.
  const allSource: readonly PageRow[] =
    pagesListRef.current.length > 0 ? pagesListRef.current : rows
  // Fold both sides so the "exact match exists" check folds
  // Turkish / German / accented inputs the same way `matchesSearchFolded`
  // does in the filter above.  Without this, a page titled `İstanbul`
  // when queried as `istanbul` would appear as "no exact match" and the
  // create-new-page option (rendered by consumers via
  // `t('properties.createNewPageAction')`) would be appended, even
  // though the page does exist.
  const qFolded = foldForSearch(q)
  // The `q.length === 0` early return above is a check on the
  // RAW query, so it does not cover a non-empty query that FOLDS to empty.
  // `foldForSearch` strips `U+0300..U+036F`, so a combining-mark-only query
  // (`.trim()` does not remove combining marks) survives the length guard and
  // folds to `''`, and a title made only of combining marks folds to `''`
  // too — so without this guard such a query would compare EQUAL to such a
  // row, suppressing Create and leaving the picker with nothing at all
  // (nothing matches such a query either). A query that folds away entirely
  // carries no name to match on, so it can never be an "exact match"; offer
  // Create instead. (A folded-empty query cannot match the `''` title seeded
  // for a NULL-content page: that row's match text is the placeholder.)
  //
  // Read each row's name through `foldedRowMatchText`, the SAME
  // match text the filter above uses, so "does this row match" and "is this
  // query already satisfied by a row" cannot disagree about what a blank
  // row is called. Folding the RAW title here while the filter folded the
  // placeholder would offer "Create new page: Untitled" directly beneath
  // the existing blank page it had just matched.
  //
  // BOTH arms compare the page's FULL TITLE, never the rendered
  // `PickerItem.label`: `makePagePickerItem` runs every title through
  // `formatNamespacedLabel`, which keeps only the LEAF of a namespaced path.
  // Comparing the leaf would answer the same query two ways depending on
  // whether the cache is warm: `Observability` on a cold cache would match
  // the leaf of `Engineering/Platform/Observability` and suppress Create
  // for a page that does not exist, and the full path would match nothing
  // and offer Create for one that does. A page is identified by its full
  // path, so that is what both arms compare.
  //
  // Both arms read their row's name through `foldedRowMatchText`, so a
  // blank row is named by the placeholder on both; a cold FTS row's raw
  // `''` is handled by its blank branch.
  const foldedPlaceholder = foldedUntitledPlaceholder()
  // A page's alias is taken too: the backend refuses a page named like one.
  const exactMatch =
    qFolded !== '' &&
    (allSource.some((p) => foldedRowMatchText(p.title, foldedPlaceholder) === qFolded) ||
      aliasRows.some((row) => foldForSearch(row.alias) === qFolded))
  if (exactMatch) return
  matches.push({
    id: '__create__',
    label: query.replace(/\]+$/, '').trim(),
    isCreate: true,
  })
}

/** A page an alias prefix lookup found, with the alias that matched and the raw title. */
export interface AliasRow extends PageRow {
  alias: string
}

/** The refs one caller's matcher cache lives in; see each type's docblock. */
export interface PageMatchCache {
  pagesListRef: PagesListRef
  generationRef: GenerationRef
  requestSeqRef: RequestSeqRef
}

/** What `matchPages` found for one query. */
export interface PageMatches {
  /** The title-strategy rows with their raw titles: what the picker seeds the resolve cache with. */
  rows: PageRow[]
  /**
   * Every alias prefix hit, including a page `items` already lists by title
   * (where the picker drops the alias hit as a duplicate).
   */
  aliasRows: AliasRow[]
  /** The titles that only hold a longer query's letters in order: `items` lists them after the rest. */
  loose: PageRow[]
  /**
   * Alias hits first, then title hits, then a create item when no title or alias matches exactly,
   * then the loose ones.
   */
  items: PickerItem[]
}

/**
 * Short queries are matched against the cached page list, longer ones by it and
 * by FTS; alias prefix hits are prepended and a create
 * item appended when no page title or alias matches the query exactly.
 */
export async function matchPages(query: string, cache: PageMatchCache): Promise<PageMatches> {
  // Strip trailing ]] so [[text]] resolves to "text", not "text]]"
  const q = query.replace(/\]+$/, '').toLowerCase().trim()
  const rows =
    q.length <= 2
      ? await searchPagesViaCache(q, cache.pagesListRef, cache.generationRef, cache.requestSeqRef)
      : await searchPagesViaFts(q, cache.pagesListRef)
  // The picker items are rendered separately from the rows, so
  // `makePagePickerItem`'s leaf/breadcrumb split stays a DISPLAY concern.
  const items = rows.map((r) => makePagePickerItem(r.id, r.title))
  const aliasRows = await mergeAliasPrefixMatches(items, q)
  // After the aliases, or a page found by its alias would sink to its loose title match, and after
  // the create item, or Enter on `[[Meetings` would link "Meeting Notes Template".
  const loose = q.length <= 2 ? [] : looseTitleMatches(q, items, cache.pagesListRef.current)
  appendCreatePageOptionIfNeeded(items, rows, aliasRows, query, q, cache.pagesListRef)
  items.push(...loose.map((r) => makePagePickerItem(r.id, r.title)))
  return { rows, aliasRows, loose, items }
}
