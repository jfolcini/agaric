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
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
  takesPageLink,
} from '@/components/palette/insert-page-link'
import { MatchingViews, useMatchingViews } from '@/components/palette/MatchingViews'
import { ModeChipRow, PaletteFooterHint } from '@/components/palette/ModeChipRow'
import { type PaletteAction, PaletteActionMenu } from '@/components/palette/PaletteActionMenu'
import { mergeAndRankGroups } from '@/components/palette/ranking'
import { SearchModeGroups } from '@/components/palette/SearchModeGroups'
import { TagRow, TagsModeBody } from '@/components/palette/TagsModeBody'
import { type PageNames, usePageNames } from '@/components/palette/usePageNames'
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
import { useGenerationGuard } from '@/hooks/useGenerationGuard'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { delegatedMiddleClickProps, useOpenInBackgroundTab } from '@/hooks/useOpenInBackgroundTab'
import { usePagePrefetchIntent } from '@/hooks/usePagePrefetchIntent'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useStarredPages } from '@/hooks/useStarredPages'
import { leaveFieldOnDrag } from '@/hooks/useTyping'
import { isCancellation, unwrap } from '@/lib/app-error'
import { commands, type SearchBlockRow, type TagCacheRow } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { displayPageTitle, isDateFormattedPage } from '@/lib/date-utils'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { searchBlocksPartitioned } from '@/lib/ipc-helpers'
import { getShortcutKeys, matchesShortcutBinding } from '@/lib/keyboard-config'
import { chordKey } from '@/lib/keyboard-config/match'
import { logger } from '@/lib/logger'
import { tagOfPageTitle } from '@/lib/name-tokens'
import { notify } from '@/lib/notify'
import { openNewPageDialog } from '@/lib/overlay-events'
import { quoteOperatorWords } from '@/lib/search-query/serialize'
import { requireActiveScope } from '@/lib/space-scope'
import { typedDay } from '@/lib/typed-day'
import { cn } from '@/lib/utils'
import { wordsBegin } from '@/lib/word-starts'
import { keepCaret } from '@/stores/close-palette'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { pageOnScreen } from '@/stores/page-on-screen'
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

/** What a search found, with the text it was for, so rows are never taken for another text's. */
interface Answer {
  /** `''` before the first answer. */
  readonly query: string
  readonly linkMode: boolean
  readonly pages: readonly Pick<SearchBlockRow, 'id' | 'content'>[]
  readonly blocks: readonly SearchBlockRow[]
  readonly aliases: PageNames['aliases']
}

const NO_ANSWER: Answer = { query: '', linkMode: false, pages: [], blocks: [], aliases: [] }

export function CommandPalette({ open }: { open: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const closeStore = useCommandPaletteStore((s) => s.close)

  const parts = useDialogOrSheet('dialog')
  const { Root, Content, Title, Description } = parts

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
        // The input, not the close button. `PaletteBody` focuses it on mount, but over another
        // dialog that is too early: that one's focus trap is not paused yet and takes it back.
        onOpenAutoFocus={(e: Event) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement).querySelector('input')?.focus()
        }}
        data-testid="command-palette"
        aria-label={t('palette.dialogLabel')}
      >
        <Title className="sr-only">{t('palette.dialogTitle')}</Title>
        <Description className="sr-only">{t('palette.dialogDescription')}</Description>
        <PaletteBody onClose={closeStore} />
      </Content>
    </Root>
  )
}

const MOVE_KEYS: ReadonlySet<string> = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])

/** Whether cmdk moves its choice on this key; Ctrl+J, K, N and P are its other arrows. */
function movesChoice(e: React.KeyboardEvent): boolean {
  return (
    MOVE_KEYS.has(e.key) || (e.ctrlKey && ['j', 'k', 'n', 'p'].includes(chordKey(e.nativeEvent)))
  )
}

/** How far Page Up and Page Down go, as in the app's other lists. */
const PAGE_ROWS = 10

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
}: {
  onClose: () => void
  /** In place of `onClose`, once a page or a block of it was opened. */
  onResultOpened?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  // The sheet's own contents (recent terms, the escalation button, no key
  // hints), by the rule that makes the palette a sheet (`useDialogOrSheet`).
  const phoneLayout = usePhoneLayout()
  const keyboardHints = useKeyboardHints()
  // As it was on opening: a first key on a touch device turns the hints on, and the row they
  // would bring stands above the field being typed in.
  const [namesPrefixes] = useState(keyboardHints)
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
    pagesFirst,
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
      pagesFirst: s.pagesFirst,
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
  const [answer, setAnswer] = useState(NO_ANSWER)
  const { pages, blocks, aliases } = answer
  const findPageNames = usePageNames()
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

  const [loading, setLoading] = useState(false)

  // `[[page]]` autocomplete sub-mode — only active inside `'search'` mode.
  const linkMode = mode === 'search' && isPageLinkMode(query)
  const linkTarget = reopenHeldCaret !== null || takesPageLink(previousFocusedElement)
  /** Enter puts a link where the caret was, rather than opening the page. */
  const insertsLink = linkMode && linkTarget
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
    if (!spaceIsReady) return
    if (effectiveQuery.length === 0) {
      // Also invalidate any in-flight search and drop the loading shimmer.
      // Without the bump, the previous keystroke's `searchBlocksPartitioned`
      // response still passes `isCurrent` below and repopulates pages/blocks
      // UNDER the recents/welcome empty state (groups render regardless of
      // query length).
      searchGen.next()
      setAnswer(NO_ANSWER)
      setLoading(false)
      return
    }
    const nothing = { ...NO_ANSWER, query: effectiveQuery, linkMode }
    // `spaceIsReady` can be true with no space, and `searchBlocksPartitioned` rejects that scope.
    const gen = searchGen.next()
    if (currentSpaceId == null) {
      setAnswer(nothing)
      setLoading(false)
      return
    }
    setLoading(true)

    const spaceId = currentSpaceId

    Promise.all([
      searchBlocksPartitioned({
        query: quoteOperatorWords(effectiveQuery),
        pageLimit: PAGE_QUERY_LIMIT,
        blockLimit: linkMode ? LINK_MODE_BLOCK_LIMIT : BLOCK_QUERY_LIMIT,
        spaceId,
      }),
      findPageNames(effectiveQuery),
    ])
      .then(([found, named]) => {
        if (!searchGen.isCurrent(gen)) return
        setAnswer({
          query: effectiveQuery,
          linkMode,
          pages: [
            ...found.pages.items,
            ...named.pages.map(({ id, title }) => ({ id, content: title })),
          ],
          blocks: found.blocks.items,
          aliases: named.aliases,
        })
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
        setAnswer(nothing)
        setLoading(false)
      })
  }, [
    effectiveQuery,
    linkMode,
    mode,
    spaceIsReady,
    currentSpaceId,
    searchGen,
    findPageNames,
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

  // Whether the rows are those of the typed text; the answer for it may still be on its way.
  const upToDate = answer.query === liveQuery && answer.linkMode === linkMode

  // Until the typed text is answered, link mode keeps only the older rows it is in.
  const older = linkMode && !upToDate
  const rankedPages = useMemo(
    () =>
      older ? pages.filter((page) => matchesSearchFolded(page.content ?? '', linkQuery)) : pages,
    [pages, older, linkQuery],
  )
  const rankedAliases = useMemo(
    () => (older ? aliases.filter((row) => matchesSearchFolded(row.alias, linkQuery)) : aliases),
    [aliases, older, linkQuery],
  )

  const recentPageRefs = useRecentPagesStore((s) => selectRecentPagesForSpace(s, currentSpaceId))
  // The recents go without the page on screen: Enter would open what is already there.
  const onScreen = pageOnScreen()?.pageId

  // Merge → group → blended FTS+fuzzy ranking → cap.
  const groups = useMemo(
    () =>
      mergeAndRankGroups(
        rankedPages,
        blocks,
        liveQuery,
        blockPageTitles,
        rankedAliases,
        new Set(recentPageRefs.map((page) => page.pageId).filter((id) => id !== onScreen)),
      ),
    [rankedPages, blocks, liveQuery, blockPageTitles, rankedAliases, recentPageRefs, onScreen],
  )

  // Recent pages — empty-state list when no query, sourced from the reactive
  // zustand store (shared with SearchPanel / QuickAccessBar), so the list stays
  // live on every pin/remove/add.
  const addRecentPage = useRecentPagesStore((s) => s.addRecentPage)
  const removeRecentPage = useRecentPagesStore((s) => s.removeRecentPage)
  // The one bookmark list, shared with the page header, the Pages browser and
  // the sidebar's Bookmarks section.
  const { starredIds: bookmarkedIds, toggle: toggleBookmark } = useStarredPages()
  const recents: RecentPage[] = recentPageRefs
    .map(toRecentPage)
    .filter((page) => page.id !== onScreen)

  // Recent search TERMS (distinct from recent pages). Surfaced in the mobile
  // empty state so a tap re-runs a prior query. Mobile only: desktop search
  // already has the find-in-files history surface.
  const [recentSearches, setRecentSearches] = useState<string[]>([])
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- reads the recent-terms list from localStorage when the palette becomes a phone's sheet; `rememberSearch` also writes it; see #4407
    if (phoneLayout) setRecentSearches(getRecentSearches())
  }, [phoneLayout])

  // Record a run term so it shows up next time. Called on escalation (the user
  // committed to this query), when a block it found is opened, and when tapping
  // a recent term re-runs it.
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
    // A page's name is among the recent pages; the words of a text are nowhere else.
    if (blockId !== undefined) rememberSearch(query)
    if (where !== 'behind') keepCaret()
    // Mobile shows no tabs, so there a page opens in place.
    if (where === 'behind' && openInBackgroundTab !== undefined) {
      openInBackgroundTab(pageId, pageTitle, blockId)
    } else if (where === 'new-tab') openInNewTab(pageId, pageTitle, blockId)
    else navigateToPage(pageId, pageTitle, blockId)
    onResultOpened()
  }

  function openDay(day: string): void {
    keepCaret()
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
  // Tab on the lit row opens this menu, and so does a right click or a hold on
  // any row. It closes on Escape, a click outside, or after selecting an action.
  interface ActionMenuState {
    rowType: ActionMenuRowType
    rowId: string
    /** Bookmarked at open-time; picks the recent-row action's label. */
    bookmarked: boolean
    row: HTMLElement
  }
  const [actionMenu, setActionMenu] = useState<ActionMenuState | null>(null)

  /** The page or block a cmdk row's `data-value` names, such as "recent:PAGE_A"; `null` for another row. */
  function parseRowValue(value = ''): { type: ActionMenuRowType; id: string } | null {
    const [type, id = ''] = value.split(':', 2)
    return type === 'recent' || type === 'page' || type === 'block' ? { type, id } : null
  }
  function rowAt(target: EventTarget): HTMLElement | null {
    return (target as Element).closest<HTMLElement>('[cmdk-item]')
  }

  // The row Enter runs, `value` of its CommandItem.
  const [choice, setChoice] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  // Whether the arrow keys or an opened menu chose that row since the text last changed.
  const chosenRef = useRef(false)
  // Whether Enter waits for the answer to the typed text.
  const enterWaitsRef = useRef(false)
  const [tagsAnsweredFor, setTagsAnsweredFor] = useState<string | null>(null)
  const answerPending =
    mode === 'search'
      ? liveQuery.length > 0 && !upToDate
      : mode === 'tags' && tagsAnsweredFor !== trimmedQuery

  useEffect(() => {
    chosenRef.current = false
    enterWaitsRef.current = false
  }, [query, mode])

  // cmdk scrolls to the row that was lit before this one.
  useEffect(() => {
    if (chosenRef.current) rowOf(choice)?.scrollIntoView({ block: 'nearest' })
  }, [choice])

  function listRows(): HTMLElement[] {
    return [...(listRef.current?.querySelectorAll<HTMLElement>('[cmdk-item]') ?? [])]
  }
  function rowOf(value: string): HTMLElement | undefined {
    return listRows().find((row) => row.dataset['value'] === value)
  }

  // cmdk's `onValueChange` fires whenever the active row changes (arrow keys OR
  // mouse hover). `page:`/`recent:` values carry a page id
  // directly; every other row type (`block:`, `more:`, `cmd:`, `tag:`, `help:`,
  // `__escalate__`) is left alone: it is not a direct page navigation, or
  // would need an extra id→page lookup.
  function handlePaletteValueChange(value: string): void {
    setChoice(value)
    const parsed = parseRowValue(value)
    if (parsed && parsed.type !== 'block') {
      paletteRowPrefetchIntent.schedule(parsed.id)
    } else {
      paletteRowPrefetchIntent.cancel()
    }
  }

  /** Opens the menu of `row`, and lights it. Returns whether it has one: a command, a tag and the like do not. */
  function openActionMenu(row: HTMLElement | null): boolean {
    const parsed = parseRowValue(row?.dataset['value'])
    if (row === null || parsed === null) return false
    enterWaitsRef.current = false
    chosenRef.current = true
    setChoice(row.dataset['value'] ?? '')
    setActionMenu({
      rowType: parsed.type,
      rowId: parsed.id,
      bookmarked: parsed.type === 'recent' && bookmarkedIds.has(parsed.id),
      row,
    })
    return true
  }

  // Extracted out of `handleListKeyDown` to keep the dispatcher under oxlint's
  // eslint/complexity budget. Returns true if the Tab was consumed (caller
  // should `return` early).
  function tryOpenActionMenuOnTab(e: React.KeyboardEvent<HTMLDivElement>): boolean {
    if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || actionMenu != null) return false
    if (!openActionMenu(rowOf(choice) ?? null)) return false
    e.preventDefault()
    return true
  }

  // A middle click opens the row's page behind, as Ctrl+click does.
  const middleClick = delegatedMiddleClickProps((e) => {
    const row = parseRowValue(rowAt(e.target)?.dataset['value'])
    return row === null ? undefined : () => runRowAction(row.type, row.id, 'open-new-tab', 'behind')
  })

  /** The keys the field and cmdk answer otherwise than the list should; true once one is dealt with. */
  function tryFieldKey(e: React.KeyboardEvent<HTMLDivElement>): boolean {
    // The text's own, once there is some: cmdk would take them for the list.
    if ((e.key === 'Home' || e.key === 'End') && query !== '') {
      e.stopPropagation()
      return true
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault()
      const rows = listRows()
      const at = rows.findIndex((row) => row.dataset['value'] === choice)
      const to = at + (e.key === 'PageUp' ? -PAGE_ROWS : PAGE_ROWS)
      enterWaitsRef.current = false
      chosenRef.current = true
      setChoice(rows.at(Math.min(Math.max(to, 0), rows.length - 1))?.dataset['value'] ?? '')
      return true
    }
    // The key of the list's last row takes the words along, as the row does.
    if (plainSearch && liveQuery !== '' && matchesShortcutBinding(e.nativeEvent, 'focusSearch')) {
      e.preventDefault()
      e.stopPropagation()
      escalate(liveQuery)
      return true
    }
    return false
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
      // Held on an action of the row menu, which gives the focus back to the input.
      if (e.repeat) {
        e.preventDefault()
        return
      }
      newTabRef.current = e.metaKey || e.ctrlKey
      // The rows on screen are another text's; `takeAnswer` runs the row this one gets. Not so
      // the tags, which are only those that hold the text: the lit one is what is asked for.
      // oxlint-disable-next-line typescript/no-deprecated -- WebKit marks the Enter that confirms an input method's word by keyCode 229 alone
      const composing = e.nativeEvent.isComposing || e.keyCode === 229
      const litTag = mode === 'tags' && rowOf(choice) !== undefined
      if (answerPending && !chosenRef.current && !litTag && !composing) {
        e.preventDefault()
        enterWaitsRef.current = true
      }
      return
    }
    if (tryFieldKey(e)) return
    if (movesChoice(e)) {
      enterWaitsRef.current = false
      chosenRef.current = true
    }
    if (e.key === 'Backspace') {
      // Backspace on an empty input leads back to search mode
      // (mirrors VSCode's Cmd+P ↔ Cmd+Shift+P toggle).
      if (mode !== 'search' && query.length === 0) {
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
            !insertsLink && !opensNewTab,
            // A touch phone shows no tabs.
          ).filter(({ id }) => id !== 'open-new-tab' || openInBackgroundTab !== undefined),
    [actionMenu, t, insertsLink, opensNewTab, openInBackgroundTab],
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
      // shape (per `docs/ux/keyboard-model.md`).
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

  // An answer can take the menu's row away.
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- whether the row is still in the document shows only after the commit, and before the paint, which would put the menu in the window's corner
    if (actionMenu !== null && !actionMenu.row.isConnected) closeActionMenu()
  })
  // Any write to the store closes the menu. The palette's closing is one: through its exit, the menu
  // would keep the focus from the view that comes. A key that shows its search or commands is another.
  useEffect(() => {
    if (actionMenu === null) return undefined
    return useCommandPaletteStore.subscribe(closeActionMenu)
  }, [actionMenu])

  function runRowAction(
    rowType: ActionMenuRowType,
    rowId: string,
    actionId: string,
    where: OpenIn,
  ): void {
    const run = {
      recent: handleRecentRowAction,
      page: handlePageRowAction,
      block: handleBlockRowAction,
    }[rowType]
    run(actionId, rowId, where)
  }

  function handleActionMenuAction(actionId: string): void {
    if (actionMenu == null) return
    const { rowType, rowId } = actionMenu
    closeActionMenu()
    runRowAction(rowType, rowId, actionId, actionId === 'open-new-tab' ? 'behind' : 'here')
  }

  // What an empty search shows stays up until the first answer, and an answer until the next one,
  // so the panel keeps its height while the typing goes on.
  const plainSearch = mode === 'search' && !linkMode
  const showsAnswer = plainSearch && answer.query !== '' && trimmedQuery.length > 0
  const showsStart = plainSearch && !showsAnswer
  const showRecents = showsStart && recents.length > 0
  // Recent search terms, mobile-only.
  const showRecentSearches = phoneLayout && showsStart && recentSearches.length > 0
  const showNoLinkMatch = linkMode && upToDate && groups.length === 0 && linkQuery.length > 0
  // A cold open with nothing recent lists the Navigate commands on a desktop. The placeholder and
  // the mode row's hint say what to type, so no third hint sits above them.
  const showNavigateCommands = !phoneLayout && showsStart && !showRecents
  const showNoResults = showsAnswer && groups.length === 0
  // The mobile all-pages sheet ALWAYS surfaces the escalation CTA, independent
  // of query text / results: the full search view is where filters, regex, and
  // history live, and a cold-open user most needs to discover them. Mobile-only
  // — desktop keeps the query-gated inline cmdk footer, a `<CommandItem>`
  // inside `<CommandList>` so the arrow keys and Enter reach it.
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
  const liveQueryLower = trimmedQuery.toLowerCase()
  const isTyped = (title: string | null | undefined) => title?.toLowerCase() === liveQueryLower
  const typed = typedDay(trimmedQuery)
  const tagPage = groups.find((group) => isTyped(tagOfPageTitle(group.pageTitle)))
  // A tag with no page of its own has no row among the results.
  const tag = linkMode || tagPage !== undefined ? undefined : tags.find((it) => isTyped(it.name))
  const named =
    groups.find((group) => isTyped(group.pageTitle)) ?? groups.find((group) => isTyped(group.alias))
  const exact = named ?? tagPage ?? groups.find((group) => group.pageTitle === typed)
  const day = linkMode || groups.some((group) => group.pageTitle === typed) ? null : typed
  const commandsTyped = useMatchingCommands(trimmedQuery, onClose, escalate, t)
  const viewsTyped = useMatchingViews(trimmedQuery)
  // Opened to find a page, the palette puts those the text begins a word of before the commands.
  const others = groups.filter((group) => group !== exact)
  const pagesAbove =
    pagesFirst && !linkMode
      ? others.filter(({ pageTitle, alias = '' }) =>
          [pageTitle, alias].some((name) => wordsBegin(trimmedQuery, name)),
        )
      : []
  // cmdk keeps its choice when rows come in above it, and is left with none when several rows go at
  // once, so the first row takes it, unless the user chose one that is still there.
  const takeAnswer = useEffectEvent(() => {
    if (answerPending) return
    const chosen = chosenRef.current ? rowOf(choice) : undefined
    const row = chosen ?? listRows()[0]
    // A chosen row is lit already, and `choice` can be the one before it here.
    if (chosen === undefined && row !== undefined) setChoice(row.dataset['value'] ?? '')
    if (!enterWaitsRef.current) return
    enterWaitsRef.current = false
    const ctrlKey = newTabRef.current
    // Not from inside the effect, where the `flushSync` of a link insert does nothing.
    queueMicrotask(() => {
      // What the palette shows stays for its exit, and Escape takes the Enter back.
      if (!useCommandPaletteStore.getState().open) return
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey }))
    })
  })
  // Reopened while it still leaves, the palette is the same one with other recent pages.
  const firstRecent = recents[0]?.id
  // `tags` can bring in a better match after the answer.
  useEffect(() => takeAnswer(), [answer, tagsAnsweredFor, tags, firstRecent, mode])

  const renderGroups = (shown: typeof groups) => (
    <SearchModeGroups
      groups={shown}
      query={liveQuery}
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
  const matchingRowsStand =
    tag !== undefined || day !== null || commandsTyped.length > 0 || viewsTyped.length > 0
  const matchingRows = showsAnswer && (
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
      {renderGroups(pagesAbove)}
      <MatchingCommands commands={commandsTyped} t={t} />
      <MatchingViews views={viewsTyped} onClose={onClose} />
    </>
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
      // Only the field and the row menu's buttons take the focus from a press, so typing goes on.
      onMouseDown={(e) => {
        if (!(e.target as Element).closest('input, [role="menu"]')) e.preventDefault()
      }}
    >
      {/* In search it names the prefixes to type, for a keyboard; in another mode it is the way back. */}
      {(namesPrefixes || mode !== 'search') && (
        <ModeChipRow mode={mode} setMode={setMode} links={linkTarget} t={t} />
      )}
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
      {insertsLink && (
        // A live region, so screen readers announce entering link mode.
        <Alert tone="info" size="sm" className="mx-3 mt-2" data-testid="palette-link-mode-badge">
          {t('palette.linkModeBadge')}
        </Alert>
      )}
      {showNoResults && !matchingRowsStand && (
        // Above the list, not in it: a listbox may hold only options, and
        // not a <CommandEmpty>, which hides once the rows below it show.
        <output
          className="block px-3 py-3 text-sm text-muted-foreground wrap-anywhere"
          data-testid="palette-no-results"
        >
          {t('palette.noResults', { query: answer.query })}
        </output>
      )}
      <CommandList
        ref={listRef}
        // What the dialog or the sheet has left.
        className="max-h-none"
        onTouchMove={leaveFieldOnDrag}
        onPointerMove={() => {
          chosenRef.current = false
        }}
        onClickCapture={handleListClickCapture}
        {...middleClick}
        // A hold on touch sends one too.
        onContextMenu={(e) => {
          if (openActionMenu(rowAt(e.target))) e.preventDefault()
        }}
        onKeyDown={handleListKeyDown}
      >
        {mode === 'commands' ? (
          <CommandsModeBody onEscalate={escalate} onClose={onClose} t={t} />
        ) : mode === 'tags' ? (
          <TagsModeBody allTags={tags} onEscalate={escalate} onAnswer={setTagsAnsweredFor} t={t} />
        ) : mode === 'help' ? (
          <HelpModeBody onClose={onClose} t={t} />
        ) : (
          <>
            {showRecentSearches && (
              <RecentSearchesGroup
                recentSearches={recentSearches}
                onRun={handleRecentSearchClick}
                onClear={handleClearRecentSearches}
                t={t}
              />
            )}
            {showRecents && (
              <RecentPagesGroup
                recents={recents}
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
            {showNoLinkMatch && (
              <div
                className="px-3 py-3 text-sm text-muted-foreground wrap-anywhere"
                data-testid="palette-no-link-match"
              >
                {t('palette.noPageMatch', { query: linkQuery })}
              </div>
            )}
            {renderGroups(others.filter((group) => !pagesAbove.includes(group)))}
            {showsAnswer && named === undefined && (
              // Obsidian's quick switcher offers the query as a new page; the
              // New page dialog every new-page entry point opens takes it from here.
              // Below what matches, so Enter does not take it by itself.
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
                  <FilePlus2 aria-hidden className="size-4 shrink-0" />
                  <span className="min-w-0 truncate">
                    {t('pageBrowser.createPageNamed', { name: trimmedQuery })}
                  </span>
                </CommandItem>
              </CommandGroup>
            )}
            {showsAnswer && !phoneLayout && (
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
      {query !== '' && upToDate && mobileEscalation}
      {/* The footer surfaces the open / new-tab / close keyboard chips: not on a phone's search
          sheet, and only where there is a keyboard to press them (`useKeyboardHints`). */}
      {mode === 'search' && !insertsLink && !phoneLayout && keyboardHints && (
        <PaletteFooterHint newTab={opensNewTab} t={t} />
      )}
      {actionMenu != null && (
        <PaletteActionMenu
          row={actionMenu.row}
          actions={actionMenuActions}
          onAction={handleActionMenuAction}
          onClose={closeActionMenu}
        />
      )}
    </Command>
  )
}
