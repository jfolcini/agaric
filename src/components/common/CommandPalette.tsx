/**
 * CommandPalette — Cmd/Ctrl+K command surface.
 *
 * `'search'` mode (page-groups of matches, fuzzy rescoring, [[page]]
 * autocomplete, escalation footer, recent-pages empty state) plus a
 * `'commands'` mode reachable via the `>` input prefix (matching
 * VSCode's Cmd+P convention).
 *
 * Each keystroke fires a single `searchBlocksPartitioned` round-trip
 * rather than two parallel `searchBlocks` calls.
 *
 * Built atop the cmdk wrapper at `@/components/ui/command`:
 *
 *  - `<Command shouldFilter={false}>` — the visible item list IS the
 *    answer (debounced FTS + fuzzy rescore already filtered upstream).
 *  - cmdk owns Arrow / Enter keyboard nav + `aria-activedescendant`.
 *  - `<CommandItem value={...}>` carries the unique selection id;
 *    `onSelect` fires on Enter or click. A Ctrl/Cmd+Enter or click
 *    opens the page in a background tab, detected via the same listener
 *    (cmdk fires the click event through, preserving `metaKey`/`ctrlKey`).
 *
 * Mobile UX uses the same body via `<SearchSheet>`, which mounts
 * `<PaletteBody>` (exported below) inside its all-pages segment. The
 * outer Dialog/Sheet wrapper in `CommandPalette` is the desktop Cmd+K
 * surface only; the search-sheet sibling provides its own chrome.
 *
 * The command registry, prefix routing, ranking, `[[page]]`
 * insertion, action-menu action-set, and the per-mode render bodies
 * live in `components/palette/`. The search-mode empty-state
 * groups and the mobile escalation CTA live in the sibling
 * `components/common/command-palette/` directory. `CommandPalette` /
 * `PaletteBody` remain the stable public entry points (App.tsx and
 * SearchSheet.tsx import them from here); `mergeAndRankGroups` lives in
 * `components/palette/ranking`.
 */

import { Calendar, FilePlus2 } from 'lucide-react'
import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'

import { MobileEscalationButton } from '@/components/common/command-palette/MobileEscalationButton'
import { RecentPagesGroup } from '@/components/common/command-palette/RecentPagesGroup'
import { RecentSearchesGroup } from '@/components/common/command-palette/RecentSearchesGroup'
import {
  type ActionMenuRowType,
  buildActionMenuActions,
} from '@/components/palette/action-menu-actions'
import {
  CommandsModeBody,
  MatchingCommands,
  useMatchingCommands,
} from '@/components/palette/CommandsModeBody'
import {
  BLOCK_QUERY_LIMIT,
  LINK_MODE_BLOCK_LIMIT,
  PAGE_QUERY_LIMIT,
  PALETTE_DEBOUNCE_MS,
} from '@/components/palette/constants'
import { HelpModeBody } from '@/components/palette/HelpModeBody'
import {
  isCommandsModeInput,
  isPageLinkMode,
  pageLinkQuery,
  routePrefixToMode,
} from '@/components/palette/input-modes'
import {
  insertPageLinkAtHeldCaret,
  insertPageLinkInto,
} from '@/components/palette/insert-page-link'
import { ModeChipRow, PaletteFooterHint } from '@/components/palette/ModeChipRow'
import { type PaletteAction, PaletteActionMenu } from '@/components/palette/PaletteActionMenu'
import { mergeAndRankGroups } from '@/components/palette/ranking'
import { SearchModeGroups } from '@/components/palette/SearchModeGroups'
import { TagRow, TagsModeBody } from '@/components/palette/TagsModeBody'
import { Alert } from '@/components/ui/alert'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { Kbd } from '@/components/ui/kbd'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { useFailedOnce } from '@/hooks/useFailedOnce'
import { useFocusOnClose } from '@/hooks/useFocusOnClose'
import { useGenerationGuard } from '@/hooks/useGenerationGuard'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { useOpenInBackgroundTab } from '@/hooks/useOpenInBackgroundTab'
import { usePagePrefetchIntent } from '@/hooks/usePagePrefetchIntent'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useStarredPages } from '@/hooks/useStarredPages'
import { isCancellation, unwrap } from '@/lib/app-error'
import { commands, type SearchBlockRow, type TagCacheRow } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { displayPageTitle, isDateFormattedPage } from '@/lib/date-utils'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { searchBlocksPartitioned } from '@/lib/ipc-helpers'
import { getShortcutKeys } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { tagOfPageTitle } from '@/lib/name-tokens'
import { notify } from '@/lib/notify'
import { openNewPageDialog } from '@/lib/overlay-events'
import { requireActiveScope } from '@/lib/space-scope'
import { typedDay } from '@/lib/typed-day'
import { cn } from '@/lib/utils'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { removeExcludeJournalPagesFilter } from '@/stores/pageBrowserFilters'
import {
  type RecentPage,
  selectRecentPagesForSpace,
  toRecentPage,
  useRecentPagesStore,
} from '@/stores/recent-pages'
import { addRecentSearch, clearRecentSearches, getRecentSearches } from '@/stores/recent-searches'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { type PaletteMode, useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

/** Where a picked page opens: in the active tab, in a tab behind it, or in a new tab brought to the front. */
type OpenIn = 'here' | 'behind' | 'new-tab'

export function CommandPalette({ open }: { open: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const closeStore = useCommandPaletteStore((s) => s.close)
  const opener = useCommandPaletteStore((s) => s.previousFocusedElement)
  const reopenHeldCaret = useCommandPaletteStore((s) => s.reopenHeldCaret)

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Title, Description } = parts

  // Radix attaches its Escape handler at `document` with `capture: true`,
  // so it fires BEFORE the action menu's React bubble-phase keydown
  // handler. When the action menu is open we intercept Escape via
  // Radix's `onEscapeKeyDown` prop and let the menu handle Escape
  // itself. The ref is the bridge — PaletteBody sets it whenever its
  // `actionMenu` state changes.
  const actionMenuOpenRef = useRef(false)

  // Opening the palette closed the block being edited, so that opens again.
  useFocusOnClose(open, () => {
    const editor = reopenHeldCaret?.()
    if (editor) editor.commands.focus()
    else opener?.focus()
  })

  return (
    <Root open={open} onOpenChange={(o: boolean) => (o ? null : closeStore())}>
      <Content
        className={cn(
          'flex flex-col p-0',
          // The shared close button is placed for a `p-6` dialog; centre it
          // in the mode-chip row instead of across the row's bottom border.
          '[&>[data-slot=dialog-close]]:top-2.5 [&>[data-slot=dialog-close]]:right-3',
          '[&>[data-slot=sheet-close]]:top-2.5 [&>[data-slot=sheet-close]]:right-3',
          // Wider than the default `sm:max-w-lg` so 8 page-groups fit
          // comfortably without horizontal scrolling. The desktop dialog
          // keeps its narrower 80dvh cap; mobile uses the shared sheet cap.
          !parts.isMobile && 'sm:max-w-2xl max-h-[80dvh]',
          // The input stays where it opened while results narrow: the dialog
          // hangs from a fixed top instead of re-centring on its height, and
          // the sheet keeps its full height instead of shrinking to its rows.
          parts.isMobile ? 'h-dvh' : 'top-[12dvh] translate-y-0',
        )}
        // Stop the dialog from auto-focusing its close button on open;
        // we want focus on the input.
        onOpenAutoFocus={(e: Event) => e.preventDefault()}
        // preventDefault when the action menu owns Escape; the menu's
        // own keydown handler will close itself, leaving the palette
        // open.
        onEscapeKeyDown={(e: KeyboardEvent) => {
          if (actionMenuOpenRef.current) e.preventDefault()
        }}
        data-testid="command-palette"
        aria-label={t('palette.dialogLabel')}
      >
        <Title className="sr-only">{t('palette.dialogTitle')}</Title>
        <Description className="sr-only">{t('palette.dialogDescription')}</Description>
        <PaletteBody onClose={closeStore} actionMenuOpenRef={actionMenuOpenRef} />
      </Content>
    </Root>
  )
}

const MODE_PLACEHOLDER_KEYS: Partial<Record<PaletteMode, string>> = {
  commands: 'palette.commandsPlaceholder',
  tags: 'palette.tagsPlaceholder',
  help: 'palette.helpPlaceholder',
}

/**
 * PaletteBody — inner cmdk surface (input + results + escalation
 * footer + action menu). Split out of `CommandPalette` so two
 * surfaces can mount it: the desktop Cmd+K dialog above, and the
 * mobile search sheet's all-pages segment (`SearchSheet.tsx`).
 *
 * `onClose` is the only meaningful contract knob: the dialog wrapper
 * passes `closeStore`; the sheet passes a closure that also tears
 * down the sheet itself (so `escalate()`'s `setPendingViewQuery →
 * onClose → setView('search')` flow disposes the sheet cleanly
 * before the find-in-files view appears).
 */
// oxlint-disable-next-line eslint/complexity -- the orchestrator of the row types, the debounced IPC pipeline and the action-menu state, which share one set of closures; its pure helpers are already extracted
export function PaletteBody({
  onClose,
  onResultOpened = onClose,
  actionMenuOpenRef,
}: {
  onClose: () => void
  /** In place of `onClose`, once a page or a block of it was opened. */
  onResultOpened?: () => void
  actionMenuOpenRef: React.RefObject<boolean>
}): React.ReactElement {
  const { t } = useTranslation()
  // The sheet's own contents (recent terms, the escalation button, no key
  // hints), by the rule that makes the palette a sheet (`useDialogOrSheet`).
  const phoneLayout = usePhoneLayout()
  const keyboardHints = useKeyboardHints()
  const inputRef = useRef<HTMLInputElement>(null)
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const spaceIsReady = useSpaceStore((s) => s.isReady)
  const navigateToPage = useTabsStore((s) => s.navigateToPage)
  const openInNewTab = useTabsStore((s) => s.openInNewTab)
  const openInBackgroundTab = useOpenInBackgroundTab()
  // Warm the highlighted result's page subtree as arrow-key
  // traversal / mouse hover moves cmdk's active row. Debounced (shared dwell
  // constant) so fast traversal can't fan out one IPC per row; the
  // concurrency cap in `prefetch-page-subtree.ts` backstops the same case.
  const paletteRowPrefetchIntent = usePagePrefetchIntent()

  // One `useShallow` selector rather than 8 individual ones: individual
  // selectors each subscribe the component to ANY store change and re-run
  // their equality check every commit, whereas the shallow-compared object
  // lets zustand bail out at the top of the selector when none of the
  // watched fields changed.
  //
  // `previousSelectionRange` is snapshotted at palette open time and
  // restored before the Selection/Range fallback insert on non-TipTap
  // contenteditable targets, so `[[page]]` insertion lands at the user's
  // original caret. (The TipTap branch doesn't need it — ProseMirror
  // restores its own selection on `.focus()`.)
  const {
    query,
    setQuery: setQueryStore,
    mode,
    setMode,
    enterModeWithQuery,
    setPendingViewQuery,
    previousFocusedElement,
    previousSelectionRange,
    newTab: opensNewTab,
    reopenHeldCaret,
  } = useCommandPaletteStore(
    useShallow((s) => ({
      query: s.query,
      setQuery: s.setQuery,
      mode: s.mode,
      setMode: s.setMode,
      enterModeWithQuery: s.enterModeWithQuery,
      setPendingViewQuery: s.setPendingViewQuery,
      previousFocusedElement: s.previousFocusedElement,
      previousSelectionRange: s.previousSelectionRange,
      newTab: s.newTab,
      reopenHeldCaret: s.reopenHeldCaret,
    })),
  )

  // ── Mode router (one-way, prefix-as-entry-shortcut) ─────────────
  // Typing `>` at the start of an empty/whitespace query enters commands mode
  // AND strips the prefix from the input (the chip in `ModeChipRow` is the
  // visible mode indicator). Once in commands mode, the user exits via Escape
  // (close) or the chip (toggle) — not by backspacing the input.
  //
  // `enterModeWithQuery` (rather than setMode + setQuery) clears the
  // search slot's `queryByMode` entry as part of the transition. Without
  // that, a chip-toggle back to search would restore the original `>set`
  // text and re-fire this router → loop.
  //
  // `#` enters tags mode (block_type=tag search) and `?` enters help mode
  // (keyboard-shortcut catalog), with the same prefix-strip semantics as
  // `>`. Picker-trigger chars
  // (`/`, `@`, `[[`, `((`, `::`) remain owned by the editor and
  // never enter palette modes — they're scoped to the editor, not
  // the palette input.
  useEffect(() => {
    if (mode !== 'search') return
    const route = routePrefixToMode(query)
    if (route != null) enterModeWithQuery(route.next, route.q)
  }, [query, mode, enterModeWithQuery])

  // Not a layout effect: a sheet that closes as this one opens holds the focus
  // until its own effects are cleaned up, and would take it back.
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Debounced query mirror — the IPC fires off this. Initialised from the store so a seeded query (e.g. the
  // mobile search sheet switching from in-page → all-pages with a
  // populated query) drives the IPC immediately on mount instead of
  // waiting for a keystroke. Trimmed for parity with
  // `handleInputChange` below; `isCommandsModeInput` would skip the
  // IPC altogether.
  const [debouncedQuery, setDebouncedQuery] = useState(() => {
    const initial = useCommandPaletteStore.getState().query.trim()
    if (initial.length === 0 || isCommandsModeInput(initial)) return ''
    return initial
  })
  const debounced = useDebouncedCallback((value: string) => {
    setDebouncedQuery(value)
  }, PALETTE_DEBOUNCE_MS)
  // `[[` is a page picker, so it searches at the picker delay.
  const debouncedLink = useDebouncedCallback(setDebouncedQuery)

  // Distinguish user-initiated query changes (which should
  // respect the debounce above) from external writes to the
  // store (e.g. the mobile search sheet's bridge seeding the palette
  // on segment switch). The ref is updated synchronously inside
  // `handleInputChange`, so the sync effect below sees `query ===
  // lastUserQueryRef.current` and short-circuits for the typing
  // path. External writes leave the ref stale → the effect fires
  // `setDebouncedQuery` immediately so the IPC fires for the seed.
  const lastUserQueryRef = useRef(query)

  function handleInputChange(value: string) {
    lastUserQueryRef.current = value
    setQueryStore(value)
    debounced.cancel()
    debouncedLink.cancel()
    const trimmed = value.trim()
    if (trimmed.length === 0 || isCommandsModeInput(trimmed)) {
      setDebouncedQuery('')
      return
    }
    if (isPageLinkMode(trimmed)) debouncedLink.schedule(trimmed)
    else debounced.schedule(trimmed)
  }

  // Sync `debouncedQuery` whenever `query` changes from
  // outside the input handler. The equality check vs
  // `lastUserQueryRef.current` skips the user-typing path (which
  // routes through `handleInputChange` and manages its own
  // debounced schedule).
  useEffect(() => {
    if (query === lastUserQueryRef.current) return
    lastUserQueryRef.current = query
    debounced.cancel()
    debouncedLink.cancel()
    const trimmed = query.trim()
    setDebouncedQuery(trimmed.length === 0 || isCommandsModeInput(trimmed) ? '' : trimmed)
    // Both debounces have a stable identity (useMemo([]) in useDebouncedCallback),
    // so listing them cannot cause spurious re-runs; `query` remains the trigger.
  }, [query, debounced, debouncedLink])

  // Race-discard via the shared `useGenerationGuard` hook. Re-bumped on
  // every keystroke; an in-flight response from an earlier keystroke is
  // dropped if its id doesn't match.
  const searchGen = useGenerationGuard()
  const tagsGen = useGenerationGuard()
  // Surface real IPC failures (non-cancellation) once per session via a
  // toast. Logger still captures every failure.
  const surfaceFailureOnce = useFailedOnce()
  const [pages, setPages] = useState<SearchBlockRow[]>([])
  const [blocks, setBlocks] = useState<SearchBlockRow[]>([])
  // The space's tags, for the one whose whole name is typed: the search finds pages and blocks only.
  const [tags, setTags] = useState<readonly TagCacheRow[]>([])
  useEffect(() => {
    if (!spaceIsReady || currentSpaceId == null) return
    const gen = tagsGen.next()
    commands
      .listAllTagsInSpace(requireActiveScope(currentSpaceId))
      .then(unwrap)
      .then((rows) => {
        if (tagsGen.isCurrent(gen)) setTags(rows)
      })
      .catch((err: unknown) => {
        logger.warn('CommandPalette', 'loading the tags failed', undefined, err)
      })
  }, [spaceIsReady, currentSpaceId, tagsGen])

  // `loading` gates the escalation footer + the no-results empty copy so
  // neither mounts between debounce-settle and IPC-resolve. Otherwise the
  // escalation footer can register with cmdk before the search results do, and
  // cmdk's `selectFirstItem` snaps highlight onto the footer (stealing Enter
  // from the page header).
  const [loading, setLoading] = useState(false)

  // `[[page]]` autocomplete sub-mode — only active inside `'search'` mode.
  const linkMode = mode === 'search' && isPageLinkMode(query)
  const linkQuery = useMemo(() => (linkMode ? pageLinkQuery(query).trim() : ''), [linkMode, query])
  // Text still debounced from the other sub-mode is no query for this one.
  const effectiveQuery =
    isPageLinkMode(debouncedQuery) !== linkMode
      ? ''
      : linkMode
        ? pageLinkQuery(debouncedQuery).trim()
        : debouncedQuery
  // Declared above the IPC effect: it feeds both the live local-ranking query
  // below AND the recents-visibility gate near the bottom of this component.
  const trimmedQuery = query.trim()

  // ── IPC ──────────────────────────────────────────────────────────
  // One `searchBlocksPartitioned` round-trip returns both partitions
  // ({ pages, blocks }) from a single FTS scan.
  //
  // The partitioned IPC runs two parallel scans server-side (page-only +
  // unrestricted), each with its own `limit + 1` probe. The pages partition is
  // guaranteed to surface matching pages regardless of how many content rows
  // out-rank them, so `[[page]]` autocomplete needs no dedicated page-only
  // search. linkMode simply asks for zero blocks and reads the pages partition.
  useEffect(() => {
    if (mode !== 'search') {
      // Leaving search mode (typing the `>`/`#`/`?` prefix) mid-flight is the
      // same race as clearing the input: no new IPC fires, so without a bump
      // the in-flight response still passes `isCurrent` and silently updates
      // pages/blocks while the commands/tags/help body is shown, then flashes
      // as stale groups when the user toggles back to search. Palette close
      // needs no equivalent: the palette leaves with what it shows, and
      // `PaletteBody` unmounts then.
      searchGen.next()
      // oxlint-disable-next-line react/set-state-in-effect -- drops the search spinner when the palette leaves search mode, cancelling the in-flight `searchBlocksPartitioned` round-trip alongside `searchGen.next()`; see #4407
      setLoading(false)
      return
    }
    // A null space means "don't search" (searchBlocksPartitioned
    // rejects an empty scope). `spaceIsReady` can be true while `currentSpaceId`
    // is still null, so guard on the id too.
    if (!spaceIsReady || currentSpaceId == null) return
    if (effectiveQuery.length === 0) {
      // Also invalidate any in-flight search and drop the loading shimmer.
      // Without the bump, the previous keystroke's `searchBlocksPartitioned`
      // response still passes `isCurrent` below and repopulates pages/blocks
      // UNDER the recents/welcome empty state (groups render regardless of
      // query length).
      searchGen.next()
      setPages([])
      setBlocks([])
      setLoading(false)
      return
    }
    const gen = searchGen.next()
    setLoading(true)

    const spaceId = currentSpaceId

    const fetchPromise = searchBlocksPartitioned({
      query: effectiveQuery,
      pageLimit: PAGE_QUERY_LIMIT,
      blockLimit: linkMode ? LINK_MODE_BLOCK_LIMIT : BLOCK_QUERY_LIMIT,
      spaceId,
    }).then((resp) => ({
      pages: { items: resp.pages.items },
      blocks: { items: resp.blocks.items },
    }))

    fetchPromise
      .then(({ pages: p, blocks: b }) => {
        if (!searchGen.isCurrent(gen)) return
        setPages(p.items)
        setBlocks(b.items)
        setLoading(false)
      })
      .catch((err) => {
        if (!searchGen.isCurrent(gen)) return
        // Swallow backend cancellations silently: they fire on every
        // superseded keystroke when a fast typist races the read pool, so a
        // toast on each would be spam for the expected case.
        if (isCancellation(err)) return
        logger.warn(
          'CommandPalette',
          'search query failed',
          { query: effectiveQuery, linkMode },
          err,
        )
        // Once-per-session toast for real failures.
        surfaceFailureOnce('palette:search', () => notify.error(t('search.failed')))
        setPages([])
        setBlocks([])
        setLoading(false)
      })
  }, [
    effectiveQuery,
    linkMode,
    mode,
    spaceIsReady,
    currentSpaceId,
    searchGen,
    surfaceFailureOnce,
    t,
  ])

  // Rank against the LIVE query, not the debounced `effectiveQuery`. The IPC
  // fetch above stays keyed on `effectiveQuery`, but rendering must not wait on
  // it: already-loaded `pages`/`blocks` re-rank against `liveQuery`
  // synchronously on every keystroke, so the panel never freezes on stale
  // ordering while a fresh FTS response streams in; when it lands, the same
  // live query re-ranks the new rows. In `linkMode`, `linkQuery` is already
  // derived from the live `query`, so it doubles as the live query there too.
  const liveQuery = linkMode ? linkQuery : trimmedQuery

  // A block row names only its page, so the resolve cache, preloaded with every page title in the
  // space, titles a group no page row seeded.
  const blockPageTitles = useResolveStore(
    useShallow((s) =>
      Object.fromEntries(
        blocks.flatMap((b): [string, string][] =>
          b.page_id != null && s.isResolved(b.page_id)
            ? [[b.page_id, s.resolveTitle(b.page_id)]]
            : [],
        ),
      ),
    ),
  )

  // Enter inserts the first link row, so until the typed text is answered only
  // the older rows it is in stay up.
  const linkAnswered = !loading && effectiveQuery === linkQuery
  const rankedPages = useMemo(
    () =>
      linkMode && !linkAnswered
        ? pages.filter((page) => matchesSearchFolded(page.content ?? '', linkQuery))
        : pages,
    [pages, linkMode, linkAnswered, linkQuery],
  )

  // Merge → group → blended FTS+fuzzy ranking → cap.
  const groups = useMemo(
    () => mergeAndRankGroups(rankedPages, blocks, liveQuery, blockPageTitles),
    [rankedPages, blocks, liveQuery, blockPageTitles],
  )

  // Recent pages — empty-state list when no query, sourced from the reactive
  // zustand store (shared with SearchPanel / QuickAccessBar), so the list stays
  // live on every pin/remove/add.
  const addRecentPage = useRecentPagesStore((s) => s.addRecentPage)
  const removeRecentPage = useRecentPagesStore((s) => s.removeRecentPage)
  // The one bookmark list, shared with the page header, the Pages browser and
  // the sidebar's Bookmarks section.
  const { starredIds: bookmarkedIds, toggle: toggleBookmark } = useStarredPages()
  const recentPageRefs = useRecentPagesStore((s) => selectRecentPagesForSpace(s, currentSpaceId))
  const recents: RecentPage[] = recentPageRefs.map(toRecentPage)

  // Recent search TERMS (distinct from recent pages). Surfaced in the mobile
  // empty state so a tap re-runs a prior query. Mobile only: desktop search
  // already has the find-in-files history surface.
  const [recentSearches, setRecentSearches] = useState<string[]>([])
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- reads the recent-terms list from localStorage when the palette becomes a phone's sheet; `rememberSearch` also writes it; see #4407
    if (phoneLayout) setRecentSearches(getRecentSearches())
  }, [phoneLayout])

  // Record a run term so it shows up next time. Called on escalation (the user
  // committed to this query) and when tapping a recent term re-runs it.
  function rememberSearch(term: string): void {
    const trimmed = term.trim()
    if (trimmed.length === 0) return
    addRecentSearch(trimmed)
    if (phoneLayout) setRecentSearches(getRecentSearches())
  }

  function handleRecentSearchClick(term: string): void {
    rememberSearch(term)
    handleInputChange(term)
    inputRef.current?.focus()
  }

  function handleClearRecentSearches(): void {
    clearRecentSearches()
    setRecentSearches([])
  }

  function openPage(pageId: string, pageTitle: string, where: OpenIn, blockId?: string): void {
    addRecentPage(pageId, pageTitle)
    // Mobile shows no tabs, so there a page opens in place.
    if (where === 'behind' && openInBackgroundTab !== undefined) {
      openInBackgroundTab(pageId, pageTitle, blockId)
    } else if (where === 'new-tab') openInNewTab(pageId, pageTitle, blockId)
    else navigateToPage(pageId, pageTitle, blockId)
    onResultOpened()
  }

  function openDay(day: string): void {
    useJournalStore.getState().navigateToDate(new Date(`${day}T00:00:00`), 'daily')
    useNavigationStore.getState().setView('journal')
    onClose()
  }

  function handleNavigateToPage(pageId: string, pageTitle: string, where: OpenIn): void {
    if (linkMode) {
      // Closed first: an open palette takes the focus back from the editor.
      flushSync(onClose)
      const page = { id: pageId, title: pageTitle }
      const ok =
        insertPageLinkAtHeldCaret(reopenHeldCaret, page) ||
        insertPageLinkInto(previousFocusedElement, page, previousSelectionRange)
      if (ok) return
      // Never away from a block being edited: a link into it was asked for.
      if (reopenHeldCaret !== null) {
        notify.error(t('palette.linkNotInserted', { title: pageTitle }))
        return
      }
      // Cold-open `[[page]]` (no editor focus when Cmd+K fired): fall through
      // to plain page navigation so the selection still does something, as
      // `useCommandPaletteStore` documents.
      logger.info(
        'CommandPalette',
        'no previously-focused target for [[page]] insert; navigating to page',
      )
    }
    openPage(pageId, pageTitle, where)
  }

  function escalate(q: string): void {
    // Escalating is the clearest "I committed to this query" signal; record it
    // so it surfaces in the recent-searches list.
    rememberSearch(q)
    setPendingViewQuery(q)
    onClose()
    useNavigationStore.getState().setView('search')
  }

  function handleRecentClick(page: RecentPage) {
    openPage(page.id, page.title, consumeOpenIn())
  }

  // Cmd/Ctrl-click new-tab on a CommandItem. cmdk's `onSelect` doesn't
  // expose modifier keys, so the wrapper has to capture them. Rather than
  // a `mousedown` flag (which leaks when the user drags off-row before
  // release), we use:
  //
  //  - `onClickCapture` on the list: fires in the capture phase before
  //    cmdk's item-level `onClick → onSelect`, so the flag is set
  //    against the FINAL click target's modifiers (not the mousedown
  //    target's). Drag-away cases auto-resolve.
  //  - `onKeyDown` on the list: cmdk routes Enter via the cmdk-root
  //    `keyDown`; this listener fires first and snapshots the flag
  //    before cmdk dispatches `onSelect`.
  //  - `consumeOpenIn()` always resets, so a missed `onSelect` (e.g.
  //    the user pressed Enter on a non-cmdk-item) can't poison the
  //    next click.
  const newTabRef = useRef(false)
  function handleListClickCapture(e: React.MouseEvent<HTMLDivElement>) {
    newTabRef.current = e.metaKey || e.ctrlKey
  }

  // ── Per-row action menu ──────────────────────────────────
  // Tab on the focused row opens this menu; mouse users can also
  // open it via the `…` button rendered at row-right (which also
  // hosts the bookmark button for recents). The menu closes on Escape,
  // click-outside, or after selecting an action.
  interface ActionMenuState {
    rowType: ActionMenuRowType
    rowId: string
    /** Bookmarked at open-time; picks the recent-row action's label. */
    bookmarked: boolean
    /** Row bounding rect at open-time — the menu positions itself below this. */
    rect: DOMRect
  }
  const [actionMenu, setActionMenu] = useState<ActionMenuState | null>(null)

  // Mirror open state into the outer ref so the dialog's
  // onEscapeKeyDown can preventDefault when the menu owns Escape.
  useEffect(() => {
    actionMenuOpenRef.current = actionMenu != null
  }, [actionMenu, actionMenuOpenRef])

  // Parse a cmdk row's `data-value` like "recent:PAGE_A" or
  // "page:PAGE_B" into its type + id.
  function parseRowValue(value: string): { type: string; id: string } | null {
    const idx = value.indexOf(':')
    if (idx < 0) return null
    return { type: value.slice(0, idx), id: value.slice(idx + 1) }
  }

  // The row Enter runs, `value` of its CommandItem.
  const [choice, setChoice] = useState('')

  // cmdk's `onValueChange` fires whenever the active row changes (arrow keys OR
  // mouse hover). `page:`/`recent:` values carry a page id
  // directly; every other row type (`block:`, `more:`, `cmd:`, `tag:`, `help:`,
  // `__escalate__`) is left alone: it is not a direct page navigation, or
  // would need an extra id→page lookup.
  function handlePaletteValueChange(value: string): void {
    setChoice(value)
    const parsed = parseRowValue(value)
    if (parsed && (parsed.type === 'page' || parsed.type === 'recent')) {
      paletteRowPrefetchIntent.schedule(parsed.id)
    } else {
      paletteRowPrefetchIntent.cancel()
    }
  }

  // Extracted out of `handleListKeyDown` to keep the dispatcher under oxlint's
  // eslint/complexity budget. Returns true if the Tab was consumed (caller
  // should `return` early).
  function tryOpenActionMenuOnTab(e: React.KeyboardEvent<HTMLDivElement>): boolean {
    if (e.key !== 'Tab' || e.shiftKey || actionMenu != null) return false
    const active = document.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]')
    if (active == null) return false
    const parsed = parseRowValue(active.getAttribute('data-value') ?? '')
    if (parsed == null) return false
    if (parsed.type !== 'recent' && parsed.type !== 'page' && parsed.type !== 'block') {
      // No action menu for `more:`, `__escalate__`, `cmd:`, `tag:`, `help:`
      // rows — their behaviour is already a single action (Enter).
      return false
    }
    e.preventDefault()
    setActionMenu({
      rowType: parsed.type,
      rowId: parsed.id,
      bookmarked: parsed.type === 'recent' && bookmarkedIds.has(parsed.id),
      rect: active.getBoundingClientRect(),
    })
    return true
  }

  // Extracted alongside `tryOpenActionMenuOnTab` so the dispatcher
  // reads as a flat list of "try X branch" calls.
  function tryNumericPrefixJump(e: React.KeyboardEvent<HTMLDivElement>): void {
    // A page or tag name can start with a digit; no command does.
    if (mode !== 'commands' || query.length > 0) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key < '1' || e.key > '9') return
    const dialog = (e.currentTarget as HTMLElement).closest<HTMLElement>(
      '[data-testid="command-palette"]',
    )
    if (dialog == null) return
    const items = dialog.querySelectorAll<HTMLElement>('[cmdk-item]')
    const target = items[Number(e.key) - 1]
    if (target == null) return
    e.preventDefault()
    target.click()
  }

  function handleListKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Enter') {
      newTabRef.current = e.metaKey || e.ctrlKey
      return
    }
    if (e.key === 'Backspace') {
      // Backspace on an empty input in commands mode returns to search mode
      // (mirrors VSCode's Cmd+P ↔ Cmd+Shift+P toggle).
      if (mode === 'commands' && query.length === 0) {
        e.preventDefault()
        setMode('search')
      }
      return
    }
    if (tryOpenActionMenuOnTab(e)) return
    tryNumericPrefixJump(e)
  }
  function consumeOpenIn(): OpenIn {
    const behind = newTabRef.current
    newTabRef.current = false
    if (behind) return 'behind'
    return opensNewTab ? 'new-tab' : 'here'
  }

  // `buildActionMenuActions` (top-level helper) owns the row-type →
  // action-set mapping. Memoising on `actionMenu` + `t` keeps the
  // rendered menu stable across unrelated re-renders.
  const actionMenuActions = useMemo<readonly PaletteAction[]>(
    () =>
      actionMenu == null
        ? []
        : buildActionMenuActions(
            actionMenu.rowType,
            actionMenu.bookmarked,
            t,
            !linkMode && !opensNewTab,
          ),
    [actionMenu, t, linkMode, opensNewTab],
  )

  // Clipboard write with a uniform success/failure toast pair so every
  // "Copy …" action looks the same.
  function copyToClipboard(value: string, successKey: string): void {
    writeText(value)
      .then(() => notify.success(t(successKey)))
      .catch((err: unknown) => {
        logger.warn('CommandPalette', 'clipboard write failed', { value }, err)
        notify.error(t('palette.copyFailed'))
      })
  }

  // One "reveal in pages view" seed-and-flip call for all three row-type
  // handlers.
  function revealInPagesView(title: string): void {
    if (isDateFormattedPage(title)) removeExcludeJournalPagesFilter(currentSpaceId)
    useNavigationStore.getState().setPendingPageBrowserFilter(title)
    useNavigationStore.getState().setView('pages')
    onClose()
  }

  // Per-row-type action handlers — keep each small so the dispatcher
  // (`handleActionMenuAction`) stays under oxlint's eslint/complexity budget.
  function handleRecentRowAction(actionId: string, rowId: string, where: OpenIn): void {
    if (actionId === 'bookmark' || actionId === 'remove-bookmark') {
      toggleBookmark(rowId)
      return
    }
    if (actionId === 'remove-from-recents') {
      removeRecentPage(rowId)
      return
    }
    const page = recents.find((p) => p.id === rowId)
    if (page == null) return
    if (actionId === 'copy-page-link') {
      // Copy a pasteable `[[ULID]]` page link, not a bare ULID.
      copyToClipboard(`[[${page.id}]]`, 'palette.copyPageLinkSuccess')
      return
    }
    if (actionId === 'reveal-in-pages') {
      revealInPagesView(page.title)
      return
    }
    openPage(page.id, page.title, where)
  }

  function handlePageRowAction(actionId: string, rowId: string, where: OpenIn): void {
    const group = groups.find((g) => g.pageId === rowId)
    if (group == null) return
    if (actionId === 'copy-page-link') {
      // Copy a pasteable `[[ULID]]` page link, not a bare ULID.
      copyToClipboard(`[[${group.pageId}]]`, 'palette.copyPageLinkSuccess')
      return
    }
    if (actionId === 'reveal-in-pages') {
      revealInPagesView(group.pageTitle)
      return
    }
    // The row's own Enter and click insert the link in `[[` mode; the menu opens.
    openPage(group.pageId, group.pageTitle, where)
  }

  function handleBlockRowAction(actionId: string, rowId: string, where: OpenIn): void {
    for (const g of groups) {
      const block = g.matches.find((b) => b.id === rowId)
      if (block == null) continue
      // Roam-style block reference syntax — Agaric's `((BLOCK_ID))`
      // picker-trigger inserts inline references using exactly this
      // shape (per `docs/UX.md` § Keyboard model).
      if (actionId === 'copy-block-link') {
        copyToClipboard(`((${block.id}))`, 'palette.copyLinkSuccess')
        return
      }
      if (actionId === 'reveal-in-pages') {
        revealInPagesView(g.pageTitle)
        return
      }
      openPage(g.pageId, g.pageTitle, where, block.id)
      return
    }
  }

  // The menu's buttons held focus; the input hears the palette's keys (Tab, arrows, Enter).
  function closeActionMenu(): void {
    setActionMenu(null)
    inputRef.current?.focus()
  }

  function handleActionMenuAction(actionId: string): void {
    if (actionMenu == null) return
    const { rowType, rowId } = actionMenu
    const where = actionId === 'open-new-tab' ? 'behind' : 'here'
    closeActionMenu()
    if (rowType === 'recent') {
      handleRecentRowAction(actionId, rowId, where)
      return
    }
    if (rowType === 'page') {
      handlePageRowAction(actionId, rowId, where)
      return
    }
    handleBlockRowAction(actionId, rowId, where)
  }

  // Local substring filter over the in-memory recents, applied whenever the
  // recents/recent-searches groups are shown mid-typing (see
  // `showRecents`/`showRecentSearches` below). `.includes('')` is `true` for any
  // string, so it is a no-op on the cold-open (empty query) path.
  const liveQueryLower = trimmedQuery.toLowerCase()
  const filteredRecents = recents.filter((p) => p.title.toLowerCase().includes(liveQueryLower))
  const filteredRecentSearches = recentSearches.filter((term) =>
    term.toLowerCase().includes(liveQueryLower),
  )

  // Empty / no-result detection for the search-mode placeholder. Recents stay
  // up (filtered by `liveQueryLower` above) through the
  // `loading && groups.length === 0` window — debounce-fired, IPC in-flight, no
  // local rows re-ranked into `groups` yet — so the panel has a non-blank first
  // frame sourced entirely from memory. The moment real `groups` land,
  // `groups.length > 0` flips this off. `!linkMode` keeps this scoped to plain
  // search — link-autocomplete has its own `showNoLinkMatch` empty state.
  const showRecents =
    mode === 'search' &&
    !linkMode &&
    (query.length === 0 || (loading && groups.length === 0)) &&
    filteredRecents.length > 0
  // Recent search terms, mobile-only. Same relaxed gate as `showRecents` above.
  const showRecentSearches =
    phoneLayout &&
    mode === 'search' &&
    !linkMode &&
    (query.length === 0 || (loading && groups.length === 0)) &&
    filteredRecentSearches.length > 0
  const showNoLinkMatch = linkMode && linkAnswered && groups.length === 0 && linkQuery.length > 0
  // A cold open with nothing recent lists the Navigate commands on a desktop. The placeholder and
  // the mode row's hint say what to type, so no third hint sits above them.
  const showNavigateCommands =
    !phoneLayout &&
    mode === 'search' &&
    query.length === 0 &&
    !showRecents &&
    !showRecentSearches &&
    !linkMode
  const showNoResults =
    mode === 'search' &&
    !linkMode &&
    !loading &&
    trimmedQuery.length > 0 &&
    groups.length === 0 &&
    debouncedQuery.length > 0
  // Escalation footer — search mode only, query non-empty, not link mode. It is
  // a `<CommandItem>` INSIDE `<CommandList>` so the cmdk keyboard model (Arrow +
  // Enter) can reach it. Gated on `!loading && (groups.length > 0 ||
  // showNoResults)` so it never mounts ahead of the search results during the
  // debounce → IPC window; otherwise cmdk's `selectFirstItem` picks it as the
  // initial selection (it registers before the IPC resolves), stealing Enter
  // from the page-header.
  const showEscalationFooter =
    mode === 'search' &&
    !linkMode &&
    !loading &&
    trimmedQuery.length > 0 &&
    (groups.length > 0 || showNoResults)
  // The mobile all-pages sheet ALWAYS surfaces the escalation CTA, independent
  // of query text / results: the full search view is where filters, regex, and
  // history live, and a cold-open user most needs to discover them. Mobile-only
  // — desktop keeps the query-gated inline cmdk footer (`showEscalationFooter`).
  // Above the recents while the field is empty, to be found; below the results of typed words,
  // which need the room. Those are waited for: rows that arrive would move it between the
  // press and the release of a tap.
  const showMobileEscalation = mode === 'search' && !linkMode && phoneLayout
  const mobileEscalation = showMobileEscalation && (
    <MobileEscalationButton onEscalate={() => escalate(trimmedQuery)} t={t} />
  )

  // The day and the commands wait for the first answer: before it, Enter would take one where a
  // page of the very name typed may be about to come. Such a page, or such a tag, stands above
  // them, so Enter opens it.
  const isTyped = (title: string | null) => title?.toLowerCase() === liveQueryLower
  const typed = typedDay(trimmedQuery)
  const tagPage = groups.find((group) => isTyped(tagOfPageTitle(group.pageTitle)))
  const exact =
    groups.find((group) => isTyped(group.pageTitle)) ??
    tagPage ??
    groups.find((group) => group.pageTitle === typed)
  // A tag with no page of its own has no row among the results.
  const tag = linkMode || tagPage !== undefined ? undefined : tags.find((it) => isTyped(it.name))
  const day = linkMode || groups.some((group) => group.pageTitle === typed) ? null : typed
  const answered = debouncedQuery !== '' && !(loading && groups.length === 0)
  const commandsTyped = useMatchingCommands(trimmedQuery, onClose, escalate, t)
  // cmdk keeps its choice when rows come in above it, so the better match has to take it.
  const best =
    exact !== undefined
      ? `page:${exact.pageId}`
      : tag !== undefined
        ? `tag:${tag.tag_id}`
        : day !== null
          ? `day:${day}`
          : null
  const [chosenBest, setChosenBest] = useState(best)
  if (best !== chosenBest) {
    setChosenBest(best)
    if (best !== null) setChoice(best)
  }
  const matchingRows = !linkMode && answered && (
    <>
      {tag !== undefined && (
        <CommandGroup>
          <TagRow id={tag.tag_id} name={tag.name} onEscalate={escalate} t={t} />
        </CommandGroup>
      )}
      {day !== null && (
        <CommandGroup>
          <CommandItem
            value={`day:${day}`}
            onSelect={() => openDay(day)}
            data-testid="palette-day"
            className="gap-2"
          >
            <Calendar className="size-4 text-muted-foreground" aria-hidden="true" />
            {displayPageTitle(day)}
          </CommandItem>
        </CommandGroup>
      )}
      <MatchingCommands commands={commandsTyped} t={t} />
    </>
  )
  const renderGroups = (shown: typeof groups) => (
    <SearchModeGroups
      groups={shown}
      linkMode={linkMode}
      onNavigatePage={(pageId, pageTitle) =>
        handleNavigateToPage(pageId, pageTitle, consumeOpenIn())
      }
      onNavigateBlock={(blockId, pageId, pageTitle) =>
        openPage(pageId, pageTitle, consumeOpenIn(), blockId)
      }
      onEscalateToMore={() => escalate(query.trim())}
      t={t}
    />
  )

  return (
    // shouldFilter={false} — debounced FTS + Rust-side ranking already
    // produced the visible list; cmdk's fuzzy rescore would double-
    // filter and re-order in ways that fight the page-group cap.
    <Command
      shouldFilter={false}
      loop
      value={choice}
      className="search-palette flex flex-col"
      onValueChange={handlePaletteValueChange}
    >
      {/* In search it names the prefixes to type, for a keyboard; in another mode it is the way back. */}
      {(keyboardHints || mode !== 'search') && <ModeChipRow mode={mode} setMode={setMode} t={t} />}
      <div className="relative">
        <CommandInput
          ref={inputRef}
          value={query}
          onValueChange={handleInputChange}
          placeholder={t(MODE_PLACEHOLDER_KEYS[mode] ?? 'palette.placeholder')}
          aria-label={t('palette.inputLabel')}
          data-testid="command-palette-input"
          onKeyDown={handleListKeyDown}
        />
        {/* visible loading affordance during the
            debounce → IPC window. The shimmer is purely decorative
            (`aria-hidden`); SR users get the assistive announcement
            via the sibling `palette-loading-status` `<div>`. Honours
            `motion-reduce` so the animation collapses to a static
            tint when the user has reduced-motion enabled. */}
        {loading && (
          <span
            aria-hidden="true"
            data-testid="palette-loading-shimmer"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-px overflow-hidden"
          >
            <span className="motion-safe:animate-pulse block h-full w-full bg-accent/70" />
          </span>
        )}
      </div>
      {query === '' && mobileEscalation}
      {/* SR-only loading status — announced politely during refetch.
          Outside the input wrapper so screen readers don't read the
          input twice. */}
      <output className="sr-only" aria-live="polite" data-testid="palette-loading-status">
        {loading ? t('palette.searching') : ''}
      </output>
      {linkMode && (
        // A live region, so screen readers announce entering link mode.
        <Alert tone="info" size="sm" className="mx-3 mt-2" data-testid="palette-link-mode-badge">
          {t('palette.linkModeBadge')}
        </Alert>
      )}
      {showNoResults && tag === undefined && day === null && commandsTyped.length === 0 && (
        // Above the list, not in it: a listbox may hold only options, and
        // not a <CommandEmpty>, which hides once the rows below it show.
        <output
          className="block px-3 py-3 text-sm text-muted-foreground"
          data-testid="palette-no-results"
        >
          {t('palette.noResults', { query: trimmedQuery })}
        </output>
      )}
      <CommandList
        className="max-h-[60dvh]"
        onClickCapture={handleListClickCapture}
        onKeyDown={handleListKeyDown}
      >
        {mode === 'commands' ? (
          <CommandsModeBody onEscalate={escalate} onClose={onClose} t={t} />
        ) : mode === 'tags' ? (
          <TagsModeBody onEscalate={escalate} t={t} />
        ) : mode === 'help' ? (
          <HelpModeBody onClose={onClose} t={t} />
        ) : (
          <>
            {showRecentSearches && (
              <RecentSearchesGroup
                recentSearches={filteredRecentSearches}
                onRun={handleRecentSearchClick}
                onClear={handleClearRecentSearches}
                t={t}
              />
            )}
            {showRecents && (
              <RecentPagesGroup
                recents={filteredRecents}
                onSelect={handleRecentClick}
                bookmarkedIds={bookmarkedIds}
                onToggleBookmark={toggleBookmark}
                t={t}
              />
            )}
            {showNavigateCommands && (
              <CommandsModeBody navigateOnly onEscalate={escalate} onClose={onClose} t={t} />
            )}
            {exact !== undefined && renderGroups([exact])}
            {matchingRows}
            {showNoResults && (
              // Obsidian's quick switcher offers the query as a new page; the
              // New page dialog every new-page entry point opens takes it from here.
              <CommandGroup>
                <CommandItem
                  value="__create_page__"
                  onSelect={() => {
                    onClose()
                    openNewPageDialog(trimmedQuery, { newTab: opensNewTab })
                  }}
                  data-testid="palette-create-page"
                  className="gap-2"
                >
                  <FilePlus2 aria-hidden className="size-4" />
                  {t('pageBrowser.createPageNamed', { name: trimmedQuery })}
                </CommandItem>
              </CommandGroup>
            )}
            {showNoLinkMatch && (
              <div
                className="px-3 py-3 text-sm text-muted-foreground"
                data-testid="palette-no-link-match"
              >
                {t('palette.noPageMatch', { query: linkQuery })}
              </div>
            )}
            {renderGroups(groups.filter((group) => group !== exact))}
            {showEscalationFooter && !phoneLayout && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    value="__escalate__"
                    onSelect={() => escalate(trimmedQuery)}
                    data-testid="palette-escalation-footer"
                    className="text-muted-foreground"
                  >
                    {t('palette.escalateLabel')}
                    {keyboardHints && (
                      <Kbd
                        keys={getShortcutKeys('focusSearch')}
                        className="ml-auto"
                        aria-hidden="true"
                      />
                    )}
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </>
        )}
      </CommandList>
      {query !== '' && query === debouncedQuery && !loading && mobileEscalation}
      {/* The footer surfaces the open / new-tab / close keyboard chips: not on a phone's search
          sheet, and only where there is a keyboard to press them (`useKeyboardHints`). */}
      {mode === 'search' && !linkMode && !phoneLayout && keyboardHints && (
        <PaletteFooterHint newTab={opensNewTab} t={t} />
      )}
      {actionMenu != null && (
        <PaletteActionMenu
          anchor={actionMenu.rect}
          actions={actionMenuActions}
          onAction={handleActionMenuAction}
          onClose={closeActionMenu}
        />
      )}
    </Command>
  )
}
