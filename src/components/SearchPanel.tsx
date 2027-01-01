/**
 * SearchPanel — full-text search across all blocks (p3-t5, p3-t6).
 *
 * Features:
 *  - Debounced search (300ms) on input change
 *  - Immediate search on form submit (Enter / button click), a history pick,
 *    or a filter-chip add / remove / clear
 *  - Cursor-based pagination (`t('search.loadMoreButton')`) via `useSearchResults`
 *
 * Opened via the `focusSearch` shortcut (Ctrl+Shift+F by default, handled in
 * `useAppKeyboardShortcuts.ts`).
 *
 * `./SearchPanel/useAliasResolution.ts` owns the `[[alias]]`
 * resolution effect.
 *
 * JSX presentation lifted into siblings:
 *  - `./SearchPanel/SearchHeader.tsx` owns the input form + activity indicators.
 *  - `./search/FilterChipRow.tsx` + `./search/FilterHelperPopover.tsx` own the
 *    filter chip bar and the Add filter popover.
 *  - `./SearchPanel/SearchStatusRegion.tsx` owns the aria-live status announcer.
 *  - The result listbox lives in `./search/SearchResultGroups.tsx`.
 */

import { Check, FilterX, Plus, RefreshCw, Search } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { NewTabTarget } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { ResultCard } from '@/components/common/ResultCard'
import { FiltersSheet } from '@/components/filters/FiltersSheet'
import { SearchHelpDialog } from '@/components/help/SearchHelpDialog'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { FilterChipRow } from '@/components/search/FilterChipRow'
import { FilterHelperPopover } from '@/components/search/FilterHelperPopover'
import { SearchHistoryDropdown } from '@/components/search/SearchHistoryDropdown'
import { SearchReplaceBar, SearchReplaceToggle } from '@/components/search/SearchReplaceBar'
import { SearchResultGroups } from '@/components/search/SearchResultGroups'
import {
  SEARCH_TOGGLES,
  SearchToggleRow,
  type SearchToggleState,
} from '@/components/search/SearchToggleRow'
import {
  SearchAutocomplete,
  type SearchAutocompleteHandle,
  type SearchAutocompleteState,
} from '@/components/SearchPanel/SearchAutocomplete'
import { SearchHeader } from '@/components/SearchPanel/SearchHeader'
import { SearchStatusRegion } from '@/components/SearchPanel/SearchStatusRegion'
import { useAliasResolution } from '@/components/SearchPanel/useAliasResolution'
import { useParsedQuery } from '@/components/SearchPanel/useParsedQuery'
import { useSearchHistoryControls } from '@/components/SearchPanel/useSearchHistoryControls'
import { useSearchReplace, useSearchReplaceMode } from '@/components/SearchPanel/useSearchReplace'
import { useSearchResults } from '@/components/SearchPanel/useSearchResults'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { listCardVariants, listHeaderVariants, listRowVariants } from '@/components/ui/list-item'
import { Separator } from '@/components/ui/separator'
import { ToggleRow } from '@/components/ui/toggle-row'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRegisterPrimaryFocus } from '@/hooks/usePrimaryFocus'
import { retainText, useRetainedText } from '@/hooks/useRetainedText'
import { displayPageTitle } from '@/lib/date-utils'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { useLocalStoragePreference } from '@/lib/local-storage-preference'
import { openNewPageDialog } from '@/lib/overlay-events'
import { recordPathHistory } from '@/lib/path-history'
import type { FilterToken } from '@/lib/search-query'
import { addFilter, parse, removeFilterAt, serialize } from '@/lib/search-query'
import { withoutWordAt, wordAt } from '@/lib/search-query/autocomplete'
import { plainWords } from '@/lib/search-query/serialize'
import { useNavigationStore } from '@/stores/navigation'
import { steppedBackTo } from '@/stores/navigation-history'
import { useSpaceStore } from '@/stores/space'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

/** localStorage key for the toggle state (component-local but
 * persisted across reloads so power users don't re-click on every
 * session). Per plan: persists in localStorage. */
const SEARCH_TOGGLE_STORAGE_KEY = 'agaric:searchToggles:v1'

const DEFAULT_SEARCH_TOGGLES: SearchToggleState = {
  caseSensitive: false,
  wholeWord: false,
  isRegex: false,
}

/**
 * The default `useLocalStoragePreference` parse is `JSON.parse(raw)
 * as SearchToggleState`: a bare type assertion, not a check. A corrupted or
 * hand-edited stored value (e.g. a non-boolean `isRegex`) would otherwise
 * flow straight to `SearchToggleRow` and, worse, `isRegex` feeds a `RegExp`
 * construction elsewhere in the search pipeline — a wrong-typed value there
 * is worth rejecting outright rather than trusting.
 *
 * The parameter is `unknown`, not `SearchToggleState` — this runs on the raw
 * parsed JSON, which TS has no reason to believe is shaped correctly yet.
 * Typing the parameter as the very type being validated would make every
 * `typeof value.x === 'boolean'` check tautological from the type checker's
 * point of view (it already believes `value.x` is a `boolean`), which is
 * the "unreachable condition" anti-pattern this guard exists to avoid.
 */
function isSearchToggleState(value: unknown): value is SearchToggleState {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v['caseSensitive'] === 'boolean' &&
    typeof v['wholeWord'] === 'boolean' &&
    typeof v['isRegex'] === 'boolean'
  )
}

/**
 * Whether the history dropdown is on screen: input focused + (empty input OR
 * an active recall) AND (there are entries to recall OR recording is off).
 * Extracted as a pure helper so the boolean chain doesn't add decision points
 * to the `SearchPanel` body's cyclomatic complexity.
 */
function computeHistoryDropdownVisible(args: {
  inputFocused: boolean
  queryLength: number
  historyActiveIndex: number
  historyEntryCount: number
  historyEnabled: boolean
}): boolean {
  const { inputFocused, queryLength, historyActiveIndex, historyEntryCount, historyEnabled } = args
  return (
    inputFocused &&
    (queryLength === 0 || historyActiveIndex >= 0) &&
    (historyEntryCount > 0 || !historyEnabled)
  )
}

/**
 * Build the `aria-controls` / `aria-activedescendant` pair for the input's
 * combobox attrs. Autocomplete wins over history (the two are mutually
 * exclusive on screen). Extracted as a pure helper so the component's
 * `inputComboboxAttrs` memo stays under the cyclomatic-complexity ceiling.
 */
function comboboxControlAttrs(args: {
  expanded: boolean
  autocompleteAriaIds: SearchAutocompleteState['ariaIds']
  historyListboxVisible: boolean
  historyListboxId: string
  historyActiveIndex: number
}): Record<string, string> {
  const {
    expanded,
    autocompleteAriaIds,
    historyListboxVisible,
    historyListboxId,
    historyActiveIndex,
  } = args
  if (expanded && autocompleteAriaIds != null) {
    return {
      'aria-controls': autocompleteAriaIds.listboxId,
      ...(autocompleteAriaIds.activeDescendantId != null
        ? { 'aria-activedescendant': autocompleteAriaIds.activeDescendantId }
        : {}),
    }
  }
  if (historyListboxVisible) {
    return {
      'aria-controls': historyListboxId,
      ...(historyActiveIndex >= 0
        ? { 'aria-activedescendant': `${historyListboxId}-opt-${historyActiveIndex}` }
        : {}),
    }
  }
  return {}
}

/**
 * Regex mode is the one search path whose result set is bounded
 * by an INVISIBLE scan window: `regex_mode_query` post-filters only the newest
 * `REGEX_PRE_FILTER_CAP` structurally-filtered rows and then reports
 * `has_more: false` with no cursor, so `LoadMoreButton` is hidden and the
 * announced count reads as the complete answer. Until a truncation flag exists
 * on the wire (explicitly deferred in `toggle_filter.rs`), the only honest
 * signal is a standing notice that the scan is scoped. Rendered in the same
 * slot as the 5000-item cap notice, and suppressed while the pattern itself is
 * invalid since the header already carries that inline error.
 *
 * Extracted as its own component so the guard chain does not add decision
 * points to `SearchPanel`'s cyclomatic complexity.
 */
function RegexScopeNotice({
  regexMode,
  queryLength,
  regexError,
}: {
  regexMode: boolean
  queryLength: number
  regexError: string | null
}): React.ReactElement | null {
  const { t } = useTranslation()
  if (!regexMode || queryLength === 0 || regexError) return null
  return (
    <Alert tone="info" data-testid="search-regex-scope-notice">
      {t('search.regexScopeNotice')}
    </Alert>
  )
}

/**
 * What no match leaves to do: take the filters away, or make the page looked for. Regex mode scans
 * only the newest `REGEX_PRE_FILTER_CAP` rows, so there the text may well occur in older blocks and
 * the state says that instead of naming the text as absent.
 */
function NoResults({
  query,
  regexMode,
  replaced,
  onClearFilters,
}: {
  query: string
  regexMode: boolean
  /** What a replace has just written, which is why nothing is left to find. */
  replaced: string | null
  onClearFilters: (() => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const setView = useNavigationStore((s) => s.setView)
  if (replaced !== null) return <EmptyState icon={Check} message={replaced} />
  const named = query !== '' && !regexMode
  // The Trash looks for each word.
  const words = named ? plainWords(query) : null
  return (
    <EmptyState
      icon={Search}
      message={named ? t('palette.noResults', { query }) : t('search.noResultsHeadline')}
      {...(regexMode ? { description: t('search.noResultsRegexScope') } : {})}
      action={
        <>
          {onClearFilters ? (
            <Button
              variant="outline"
              size="sm"
              onClick={onClearFilters}
              data-testid="search-no-results-clear-filters"
            >
              <FilterX />
              {t('search.clearFilters')}
            </Button>
          ) : (
            named && (
              <Button
                variant="outline"
                size="sm"
                className="max-w-full"
                onClick={() => openNewPageDialog(query)}
                data-testid="search-no-results-create-page"
              >
                <Plus />
                <span className="truncate">
                  {t('pageBrowser.createPageNamed', { name: query })}
                </span>
              </Button>
            )
          )}
          {words !== null && (
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                retainText('trash', words)
                setView('trash')
              }}
              data-testid="search-no-results-trash"
            >
              {t('search.lookInTrash')}
            </Button>
          )}
        </>
      }
    />
  )
}

function hasModifier(e: React.KeyboardEvent): boolean {
  return e.shiftKey || e.ctrlKey || e.altKey || e.metaKey
}

/** Ctrl+H inside the panel toggles its replace row, before the app-wide handler opens the in-page bar. */
function onReplaceShortcut(e: React.KeyboardEvent, toggle: () => void): void {
  if (!matchesShortcutBinding(e.nativeEvent, 'replaceInPage')) return
  e.preventDefault()
  e.stopPropagation()
  toggle()
}

export function SearchPanel(): React.ReactElement {
  const { t } = useTranslation()

  // Scope search to the current space. Render a skeleton
  // until the SpaceStore has hydrated so the first `searchBlocks` call never
  // leaks cross-space results.
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const spaceIsReady = useSpaceStore((s) => s.isReady)
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const onPhone = isTouch && phoneLayout

  const [query, setQuery] = useRetainedText('search')
  // A retained query searches again on mount, so Back from a result shows them.
  const [debouncedQuery, setDebouncedQuery] = useState(() => query.trim())
  const [searched, setSearched] = useState(() => query.trim() !== '')
  // Toggle state, persisted via localStorage so re-opening the app
  // preserves the user's preference.
  const [toggles, setToggles] = useLocalStoragePreference<SearchToggleState>(
    SEARCH_TOGGLE_STORAGE_KEY,
    DEFAULT_SEARCH_TOGGLES,
    { validate: isSearchToggleState },
  )
  // History dropdown visibility (shown when the input is focused
  // AND empty).
  const [inputFocused, setInputFocused] = useState(false)
  // Search help dialog open state (the `?` toolbar button).
  const [helpOpen, setHelpOpen] = useState(false)
  // the caret-anchored autocomplete machine lives in
  // <SearchAutocomplete>; SearchPanel keeps only the open/aria summary it
  // reports (for the input's combobox attrs) and the shared pending-caret ref.
  const [autocomplete, setAutocomplete] = useState<SearchAutocompleteState>({
    open: false,
    ariaIds: null,
    at: null,
  })
  const autocompleteRef = useRef<SearchAutocompleteHandle>(null)
  const pendingCaretRef = useRef<number | null>(null)
  // Used by every "external" `setQuery` call (history recall, palette handoff,
  // filter-chip adds, autocomplete pick). Stores the target caret in
  // `pendingCaretRef` so <SearchAutocomplete>'s `[query]` effect can sync
  // `input.selectionStart` after React commits the new value (the input is
  // controlled, so otherwise the caret stays at its previous position and the
  // autocomplete detector fires against a stale offset).
  const setQueryAndCaret = useCallback(
    (value: string, caret?: number): void => {
      pendingCaretRef.current = caret ?? value.length
      setQuery(value)
    },
    [setQuery],
  )
  // `cleared` is true iff the user emptied the input AFTER a search
  // had been performed (surfaces a `t('search.statusCleared')` announcement).
  const [cleared, setCleared] = useState(false)
  const [typing, setTyping] = useState(false)

  // The query string is the canonical filter state. The AST is
  // derived state recomputed on every keystroke. The debounced query is also
  // parsed so the IPC sees the filters that match the rendered chips.
  const ast = useMemo(() => parse(query), [query])
  // A word the suggestion list has still to complete is neither judged nor searched for.
  const shownAst = useMemo(
    () => (autocomplete.at === null ? ast : parse(withoutWordAt(query, autocomplete.at))),
    [ast, query, autocomplete.at],
  )
  // The caret's place is of the live text, so until the debounce ends this can leave out another
  // word than the half-typed one; the next answer puts it right.
  const searchedQuery = withoutWordAt(debouncedQuery, autocomplete.at).trim()
  const debouncedAst = useParsedQuery(searchedQuery)
  const answers = searched && searchedQuery !== ''

  const debounced = useDebouncedCallback((value: string) => {
    setTyping(false)
    setDebouncedQuery(value)
    setSearched(true)
  }, 300)

  // The results pipeline (AST→IPC projection, pagination,
  // breadcrumbs, grouping + collapse, roving keyboard nav, navigation) lives
  // in `useSearchResults`.
  // While the replace row is open, the search fetches the candidates
  // for the typed text and the list shows only the blocks a replace would change.
  const replaceMode = useSearchReplaceMode(debouncedAst, toggles)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const hasText = ast.freeText !== ''
  const toggleReplace = (): void => replaceMode.toggle(() => searchInputRef.current?.focus())
  const handleReplaceShortcut = (): void => {
    const replaceInput = replaceInputRef.current
    // Opened before there was a text to find: the cursor has yet to go to the replacement.
    if (replaceInput && hasText && document.activeElement === searchInputRef.current) {
      replaceInput.focus()
      return
    }
    toggleReplace()
  }
  const {
    results,
    candidates,
    searchLoading,
    hasMore,
    loadMore,
    reload,
    error,
    capped,
    setItems,
    regexError,
    groups,
    visibleRows,
    focusedIndex,
    handleListKeyDown,
    focusResult,
    expandedGroups,
    handleToggleGroup,
    handleResultClick,
    loadingResultId,
    recentPages,
    handleRecentClick,
  } = useSearchResults({
    debouncedAst: replaceMode.searchAst,
    debouncedQuery: searchedQuery,
    currentSpaceId,
    spaceIsReady,
    toggles: replaceMode.searchToggles,
    ...replaceMode.rowOptions,
  })
  // Not all matches are listed, so a count of the rows is not the whole.
  const unlisted = hasMore || capped
  const replace = useSearchReplace({
    mode: replaceMode,
    search: JSON.stringify([currentSpaceId, searchedQuery, toggles]),
    toggles,
    candidates,
    searchLoading,
    hasMore,
    capped,
    loadMore,
    reload,
  })

  // Alias resolution runs against the free-text
  // portion so a query like `[[Alpha]] tag:#x` resolves the alias correctly.
  const { aliasMatch, aliasQuery } = useAliasResolution(
    debouncedAst.freeText,
    results,
    currentSpaceId,
  )

  // The search-history surface (per-space store wiring, recall
  // cycling, recall/clear/remove/toggle handlers, listbox id) lives in
  // `useSearchHistoryControls`.
  const {
    historyEntries,
    historyEnabled,
    pushHistory,
    cycling,
    historyListboxId,
    handlePickHistory,
    handleClearHistory,
    handleRemoveHistory,
    handleToggleHistoryEnabled,
  } = useSearchHistoryControls({
    currentSpaceId,
    query,
    setQueryAndCaret,
    setDebouncedQuery,
    setSearched,
    setTyping,
    debounced,
  })

  // Consume the palette's transient `pendingViewQuery` handoff slot
  // exactly once on mount, then seed both `query` + `debouncedQuery` to fire
  // the IPC. Read via `getState()` so no subscription is created and the
  // effect's empty-dep array stays honest.
  useEffect(() => {
    const pending = useCommandPaletteStore.getState().pendingViewQuery
    if (pending != null) {
      // The commands-mode "Search everywhere" entry writes `''` to land on a
      // clean input, which also drops a query retained from the last visit.
      setQueryAndCaret(pending)
      // oxlint-disable-next-line react/set-state-in-effect -- seeds the query from the palette's one-shot store handoff, which this mount effect consumes and clears; a render-time read could not clear the slot
      setDebouncedQuery(pending)
      setSearched(pending.length > 0)
      useCommandPaletteStore.getState().setPendingViewQuery(null)
    }
  }, [setQueryAndCaret])

  function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const value = e.target.value
    // A caret stored for a query that did not change was never consumed: the typed one stands.
    pendingCaretRef.current = null
    setQuery(value)
    // Caret tracking lives in <SearchAutocomplete>; feed it the
    // authoritative caret eagerly so the anchor stays in lockstep.
    autocompleteRef.current?.syncCaret(e.target.selectionStart ?? value.length)

    debounced.cancel()

    if (!value.trim()) {
      // Keep `cleared` set so the aria-live region announces
      // `t('search.statusCleared')`.
      setCleared((prev) => prev || searched)
      setDebouncedQuery('')
      setItems([])
      setSearched(false)
      setTyping(false)
      // Alias state clears automatically: `useAliasResolution` re-runs when
      // `debouncedQuery` becomes '' and resets the match.
      return
    }

    setCleared(false)
    setTyping(true)
    debounced.schedule(value)
  }

  // The field takes the focus on arrival, before paint. From its ref, not a mount
  // effect: a new view mounts it first into the header outlet that is going away.
  const searchInputRef = useRef<HTMLInputElement>(null)
  const arrivingRef = useRef(true)
  const attachSearchInput = useCallback((input: HTMLInputElement | null) => {
    searchInputRef.current = input
    if (!input?.isConnected || !arrivingRef.current) return
    arrivingRef.current = false
    // No ring for a focus the user did not make (`usePrimaryFocus`).
    input.focus({ focusVisible: false })
    // Selected, the last search is typed over; Back goes on with it.
    if (!steppedBackTo('search')) input.select()
  }, [])
  useRegisterPrimaryFocus(searchInputRef)

  // The shortcut that opens this view goes back to the field from anywhere in it.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!matchesShortcutBinding(e, 'focusSearch')) return
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Combobox a11y for the input. History and autocomplete are
  // mutually exclusive (history wants an empty query, autocomplete wants caret
  // content), so they share the input's combobox attrs.
  const expanded = autocomplete.open && autocomplete.ariaIds != null
  // ONE source of truth for whether the history dropdown is on
  // screen. The dropdown is shown while the input is focused + empty AND there
  // Is either history to recall OR recording is OFF (keeps the Enable
  // toggle + "history is off" footer reachable even with zero entries).
  //
  // CR-A11Y — ALSO keep it open while a recall is active
  // (`cycling.activeIndex >= 0`). ArrowUp/Down fills the input with the
  // recalled entry, so `query.length` is no longer 0; without this clause the
  // dropdown — and with it the listbox's `aria-activedescendant` and the
  // input's roving combobox attrs — would unmount the instant a row became
  // active, making the roving selection (and the keyboard per-row delete it
  // gates) impossible to announce to AT. Keeping it open through recall is
  // also what lets the user SEE which row Delete/Backspace will remove.
  const historyDropdownVisible = computeHistoryDropdownVisible({
    inputFocused,
    queryLength: query.length,
    historyActiveIndex: cycling.activeIndex,
    historyEntryCount: historyEntries.length,
    historyEnabled,
  })
  // The `role="listbox"` element (and its `historyListboxId`)
  // only renders when there are entries, so the combobox's `aria-expanded` /
  // `aria-controls` must track the LISTBOX, not the dropdown shell.
  const historyListboxVisible = historyDropdownVisible && historyEntries.length > 0
  const inputComboboxAttrs = useMemo(
    () => ({
      role: 'combobox' as const,
      'aria-autocomplete': 'list' as const,
      'aria-haspopup': 'listbox' as const,
      'aria-expanded': expanded || historyListboxVisible,
      ...comboboxControlAttrs({
        expanded,
        autocompleteAriaIds: autocomplete.ariaIds,
        historyListboxVisible,
        historyListboxId,
        historyActiveIndex: cycling.activeIndex,
      }),
    }),
    [expanded, autocomplete.ariaIds, historyListboxVisible, historyListboxId, cycling.activeIndex],
  )

  // Stable so the child's state-report effect doesn't re-fire on identity.
  const handleAutocompleteStateChange = useCallback((state: SearchAutocompleteState) => {
    setAutocomplete(state)
  }, [])

  // Apply a chosen completion. The child computed nextValue +
  // nextCaret from its own caret/anchor; SearchPanel owns query + debounce.
  const handleAutocompleteApply = useCallback(
    (nextValue: string, nextCaret: number) => {
      setQueryAndCaret(nextValue, nextCaret)
      debounced.cancel()
      setCleared(false)
      setTyping(true)
      debounced.schedule(nextValue)
    },
    [debounced, setQueryAndCaret],
  )

  function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault()
    debounced.cancel()
    autocompleteRef.current?.dismiss()
    setTyping(false)
    const trimmed = query.trim()
    if (trimmed) {
      // The same query mints the same key, which refetches nothing: Enter
      // searches again, for a block the index had not caught up with.
      if (trimmed === debouncedQuery) reload()
      else setDebouncedQuery(trimmed)
      setSearched(true)
      // Push on submit, not on every keystroke. Per-space
      // partitioning is owned by the store.
      pushHistory(currentSpaceId, trimmed)
      // Record each path glob (include + exclude) in the
      // per-space MRU so the next caret-anchored `path:` autocomplete surfaces
      // them.
      for (const filter of ast.filters) {
        if (filter.kind === 'pathInclude' || filter.kind === 'pathExclude') {
          recordPathHistory(currentSpaceId, filter.value)
        }
      }
    }
  }

  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // `?` on an empty input opens the search help dialog. Reading the
      // live value avoids taking `query` as a dependency.
      if (e.key === '?' && e.currentTarget.value.length === 0) {
        e.preventDefault()
        setHelpOpen(true)
        return
      }
      // Autocomplete keys win over history recall when the popover is open.
      // <SearchAutocomplete> owns that state; it returns true if it consumed
      // the key.
      if (autocompleteRef.current?.handleKeyDown(e)) return
      // Escape cancels an in-progress history recall and restores the
      // empty input (commit semantics differ between the two suggestion
      // sources, so the keys do too).
      if (e.key === 'Escape' && cycling.activeIndex >= 0) {
        e.preventDefault()
        cycling.reset()
        setQueryAndCaret('')
        return
      }
      // CR-A11Y — keyboard-reachable per-row history delete. While a
      // history row is active (roved to via Up/Down, surfaced through the
      // listbox's `aria-activedescendant`), Delete/Backspace removes THAT
      // row. Focus stays on the input the whole time (combobox-with-listbox
      // pattern), so the per-row delete button — which is `aria-hidden` and
      // mouse-only by design (a focusable control inside `role="option"`
      // trips axe's nested-interactive rule) — is now reachable for AT
      // users instead of only the bulk "Clear history" action.
      //
      // Gate on the dropdown being on-screen with entries: the active recall
      // value has just been written into the input (so the row text equals
      // the live `query`), but the recall replaces the input value, so the
      // input is no longer empty — re-using `historyDropdownVisible` (which
      // requires `query.length === 0`) would be wrong here. Resolve the row
      // text directly from `historyEntries[cycling.activeIndex]`.
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        cycling.activeIndex >= 0 &&
        historyEntries.length > 0
      ) {
        const entry = historyEntries[cycling.activeIndex]
        if (entry != null) {
          e.preventDefault()
          // Reset the recall machine and clear the input first: the removed
          // entry's text currently fills the input, and the indices shift
          // once it's gone. Returning to typing mode + empty input re-shows
          // the (now shorter) MRU list so the user can keep deleting.
          cycling.reset()
          setQueryAndCaret('')
          handleRemoveHistory(entry)
          return
        }
      }
      if (cycling.handleKeyDown(e)) return
      // An arrow among an IME's candidates is the IME's.
      if (e.nativeEvent.isComposing) return
      if (e.key === 'ArrowDown' && !hasModifier(e) && focusResult(0)) e.preventDefault()
    },
    [cycling, setQueryAndCaret, historyEntries, handleRemoveHistory, focusResult],
  )

  function handleResultsKeyDown(e: React.KeyboardEvent): boolean {
    if (e.key === 'ArrowUp' && !hasModifier(e) && focusedIndex === 0) {
      searchInputRef.current?.focus()
      return true
    }
    return handleListKeyDown(e)
  }

  // Chip / helper handlers. Each edits the filter tokens of
  // the AST and re-serialises the canonical query string; they read the `ast`
  // memo (already `parse(query)`, recomputed on every `query` change and
  // current inside the same render's event handlers).
  function patchQuery(next: (currentAst: typeof ast) => typeof ast) {
    const nextValue = serialize(next(ast))
    setQueryAndCaret(nextValue)
    // A chip edit is a discrete pick, not a keystroke: search it now, as a
    // history pick does, instead of waiting for the typing debounce.
    debounced.cancel()
    setTyping(false)
    setCleared((prev) => (nextValue === '' ? prev || searched : false))
    setDebouncedQuery(nextValue)
    setSearched(nextValue !== '')
  }
  function handleRemoveFilter(index: number) {
    const word = wordAt(query, autocomplete.at)
    const shownAt = shownAst.filters[index]?.span[0] ?? 0
    const start = word !== null && shownAt >= word[0] ? shownAt + word[1] - word[0] : shownAt
    patchQuery((a) =>
      removeFilterAt(
        a,
        a.filters.findIndex(({ span }) => span[0] === start),
      ),
    )
  }
  function handleClearAllFilters() {
    // Keeps the LIVE free text (not the debounced/last-committed AST) so
    // just-typed-but-not-yet-debounced words aren't dropped.
    patchQuery((a) => ({ filters: [], freeText: a.freeText }))
  }
  function handleAddTag(name: string) {
    const token: FilterToken = { kind: 'tag', value: name, span: [0, 0] }
    patchQuery((a) => addFilter(a, token))
  }
  function handleAddPathInclude(glob: string) {
    const token: FilterToken = { kind: 'pathInclude', value: glob, span: [0, 0] }
    patchQuery((a) => addFilter(a, token))
  }
  function handleAddPathExclude(glob: string) {
    const token: FilterToken = { kind: 'pathExclude', value: glob, span: [0, 0] }
    patchQuery((a) => addFilter(a, token))
  }
  // The structural builder forms hand back a fully built
  // token (state / priority / due / scheduled / prop and not- variants);
  // route it through the same append-and-reserialise path.
  function handleAddFilter(token: FilterToken) {
    patchQuery((a) => addFilter(a, token))
  }

  // Render a skeleton while the SpaceStore hydrates so we
  // never fire a `searchBlocks` call with an unresolved `spaceId`.
  if (!spaceIsReady) {
    return (
      <div className="search-panel mx-auto w-full max-w-list space-y-4" aria-busy="true">
        <LoadingSkeleton count={3} height="h-10" className="search-panel-loading" />
      </div>
    )
  }

  const chipProps = {
    filters: shownAst.filters,
    expr: shownAst.expr,
    onRemove: handleRemoveFilter,
    onClearAll: handleClearAllFilters,
  }
  const addFilterButton = (
    <FilterHelperPopover
      onAddTag={handleAddTag}
      onAddPathInclude={handleAddPathInclude}
      onAddPathExclude={handleAddPathExclude}
      onAddFilter={handleAddFilter}
    />
  )

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- not a control: the panel catches the replace shortcut from whatever inside it has focus
    <div
      className="search-panel mx-auto w-full max-w-list space-y-4"
      onKeyDown={(e) => onReplaceShortcut(e, handleReplaceShortcut)}
      // Keeps the input focused: its blur has the half-typed filter judged, whose chip moves what
      // is pressed from under the pointer before the click.
      onMouseDown={(e) => {
        const pressed = (e.target as Element).closest('button, a, [role="option"]')
        if (autocomplete.at !== null && pressed) e.preventDefault()
      }}
    >
      {/* Input form lifted into `SearchHeader`. */}
      {/* append toggle row + history dropdown + regex error slot. */}
      <SearchHeader
        inputRef={attachSearchInput}
        query={query}
        onInputChange={handleInputChange}
        onSubmit={handleSubmit}
        searchLoading={searchLoading}
        typing={typing}
        onInputKeyDown={handleInputKeyDown}
        onInputFocus={() => setInputFocused(true)}
        // Synchronous blur. The history dropdown's rows
        // preventDefault on mousedown, which keeps the input focused through
        // the click; no defer needed. So do the controls below the dropdown
        // (filter chips, Add filter, Recent rows), which its closing would
        // shift.
        onInputBlur={() => setInputFocused(false)}
        invalid={!!regexError}
        inlineError={regexError}
        comboboxAttrs={inputComboboxAttrs}
        onHelpClick={() => setHelpOpen(true)}
        regexMode={toggles.isRegex}
        onPhone={onPhone}
        {...(onPhone ? {} : { addFilter: addFilterButton })}
        toggleRow={
          <>
            {onPhone ? (
              <FiltersSheet
                count={
                  shownAst.filters.length + SEARCH_TOGGLES.filter(({ key }) => toggles[key]).length
                }
              >
                {SEARCH_TOGGLES.map(({ key, labelKey }) => (
                  <ToggleRow
                    key={key}
                    id={`search-${key}`}
                    label={t(labelKey)}
                    checked={toggles[key]}
                    onCheckedChange={(on) => setToggles({ ...toggles, [key]: on })}
                  />
                ))}
                <FilterChipRow
                  {...chipProps}
                  // The switches are in the button's count.
                  onClearAll={() => {
                    handleClearAllFilters()
                    setToggles(DEFAULT_SEARCH_TOGGLES)
                  }}
                  addFilter={addFilterButton}
                />
              </FiltersSheet>
            ) : (
              <>
                <SearchToggleRow toggles={toggles} onChange={setToggles} />
                <Separator orientation="vertical" className="data-[orientation=vertical]:h-6" />
              </>
            )}
            <SearchReplaceToggle open={replaceMode.open} onToggle={toggleReplace} />
          </>
        }
        historyDropdown={
          <SearchHistoryDropdown
            entries={historyEntries}
            // The dropdown shell shares the `historyDropdownVisible`
            // base with the input's aria attrs; the combobox's `aria-expanded`
            // / `aria-controls` additionally require entries
            // (`historyListboxVisible`) so they only reference a listbox that
            // actually renders.
            // The shell also shows when recording is OFF (even with no
            // entries) so the Enable toggle + "history is off" notice remain
            // reachable from the dropdown footer.
            visible={historyDropdownVisible}
            onPick={handlePickHistory}
            onClear={handleClearHistory}
            onRemoveEntry={handleRemoveHistory}
            historyEnabled={historyEnabled}
            onToggleEnabled={handleToggleHistoryEnabled}
            listboxId={historyListboxId}
            activeIndex={cycling.activeIndex}
          />
        }
      />
      {/*  / caret-anchored value autocomplete. Owns its own
          caret state so caret moves don't re-render this panel; the popover
          portals to body via Radix (placement is positional). */}
      <SearchAutocomplete
        ref={autocompleteRef}
        inputRef={searchInputRef}
        query={query}
        spaceId={currentSpaceId}
        focused={inputFocused}
        pendingCaretRef={pendingCaretRef}
        onApply={handleAutocompleteApply}
        onStateChange={handleAutocompleteStateChange}
      />

      <SearchReplaceBar
        inputRef={replaceInputRef}
        mode={replaceMode}
        replace={replace}
        hasText={hasText}
      />

      {/* chip row projected from the parsed AST. */}
      <FilterChipRow {...chipProps} line={onPhone} />

      {query === '' && recentPages.length > 0 && (
        // One list card with its own header row, its rows the results' shape.
        <div className={listCardVariants()}>
          {/* label the list via its heading so screen readers announce
              it as a named "Recent" group distinct from the results listbox. */}
          <h3 id="search-recent-heading" className={listHeaderVariants()}>
            {t('search.recentTitle')}
          </h3>
          <ul aria-labelledby="search-recent-heading" className="m-0 list-none p-0">
            {recentPages.map((page) => (
              <li key={page.id} className="list-row">
                <NewTabTarget pageId={page.id} title={page.title}>
                  <button
                    type="button"
                    className={listRowVariants({
                      density: 'compact',
                      className: 'w-full cursor-pointer text-left text-sm',
                    })}
                    onClick={() => handleRecentClick(page)}
                    // Keeps the input focused: its blur closes the history
                    // dropdown above, which moves this row from under the
                    // pointer before the click.
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    <PageIcon pageId={page.id} />
                    {displayPageTitle(page.title)}
                  </button>
                </NewTabTarget>
              </li>
            ))}
          </ul>
        </div>
      )}

      {searchLoading && results.length === 0 && (
        <LoadingSkeleton count={2} height="h-12" className="search-loading" />
      )}

      {/* Status region lifted into `SearchStatusRegion`. */}
      <SearchStatusRegion
        searched={answers}
        searchLoading={searchLoading}
        error={error}
        // Let the status region suppress the generic "Search failed"
        // announcement when the failure is an invalid regex (the header alert
        // already announces the specific message).
        regexError={regexError}
        cleared={cleared}
        resultCount={results.length}
        hasMore={unlisted}
      />

      {answers && !searchLoading && results.length === 0 && !error && !aliasMatch && (
        <NoResults
          query={debouncedAst.freeText}
          regexMode={toggles.isRegex}
          replaced={replace.replaced}
          onClearFilters={shownAst.filters.length > 0 ? handleClearAllFilters : undefined}
        />
      )}

      {/* a generic (non-regex) failure previously left the panel blank.
          Regex errors already render inline in the header (`regexError`);
          everything else gets a visible error state. */}
      {answers && !searchLoading && error && !regexError && (
        <Alert
          tone="error"
          data-testid="search-error-state"
          title={t('search.errorTitle')}
          // #2059 — mirror the zero-results "Clear filters" recovery: re-fire
          // the current query from page 1 instead of leaving the user stuck.
          action={
            <Button variant="alert" size="sm" onClick={reload} data-testid="search-error-retry">
              <RefreshCw />
              {t('search.errorRetryButton')}
            </Button>
          }
        >
          {t('search.errorBody')}
        </Alert>
      )}

      {/* the 5000-item ceiling was hit silently; tell the user. */}
      {capped && (
        <Alert tone="warning" data-testid="search-capped-notice">
          {t('search.cappedNotice')}
        </Alert>
      )}

      <RegexScopeNotice
        regexMode={toggles.isRegex}
        queryLength={query.trim().length}
        regexError={regexError}
      />

      {aliasMatch && (
        // Expose the alias-match card as a labelled region so it is
        // announced distinctly from the results listbox (it sits outside the
        // roving-listbox model by design).
        <section data-testid="alias-match" aria-label={t('search.aliasMatchRegion')}>
          <ResultCard
            block={aliasMatch}
            onClick={() => void handleResultClick(aliasMatch)}
            disabled={loadingResultId === aliasMatch.id}
            showSpinner={loadingResultId === aliasMatch.id}
            contentClassName="line-clamp-2"
          >
            <p className="text-xs text-muted-foreground mt-1" data-testid="alias-match-label">
              {t('search.aliasMatch', { alias: aliasQuery })}
            </p>
          </ResultCard>
        </section>
      )}

      {/* Page-grouped result tree. The summary count sits
          above the first group (rendered inside `SearchResultGroups`).
          Per-group listboxes preserve the existing `useListKeyboardNavigation`
          roving model. */}
      <SearchResultGroups
        groups={groups}
        hasMore={unlisted}
        flatRows={visibleRows}
        focusedIndex={focusedIndex}
        expandedGroups={expandedGroups}
        onToggleGroup={handleToggleGroup}
        onResultClick={(block) => void handleResultClick(block)}
        loadingResultId={loadingResultId}
        onKeyDown={handleResultsKeyDown}
        replacePreview={replaceMode.preview}
      />

      <LoadMoreButton
        hasMore={hasMore}
        loading={searchLoading}
        onLoadMore={loadMore}
        className="search-load-more"
      />

      <SearchHelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  )
}
