/**
 * InPageFind — browser-style find-in-page toolbar.
 *
 * Renders nothing when the store's `open` flag is false. When open,
 * mounts a thin toolbar that runs the matcher against the registered
 * host container and drives the highlight registry via the highlighter
 * module. A container holding block trees is searched over its blocks'
 * text, not its DOM (`block-text.ts`).
 *
 * Three render variants:
 *  - `variant="pane"` — floats in the scroller, under the view's title row,
 *    and stays at its top once that has scrolled away. It takes no room, so
 *    the text stays where it is. This is the desktop Ctrl+F path.
 *  - `variant="overlay"` (default) — free-floating overlay anchored at
 *    the top-right of the viewport, below the header. This is the Ctrl+F
 *    path on a phone.
 *  - `variant="embedded"` — same toolbar, no fixed positioning. The
 *    parent container (the unified mobile search sheet's "In this page"
 *    segment) provides positioning and sizing. Mutually exclusive with the
 *    other two: when the search sheet is open in `'in-page'` mode App
 *    mounts neither, so the matcher / highlighter effects only run once.
 *
 * Inputs (every variant):
 *  - Toolbar input is autofocused on mount; whatever was selected in
 *    the page becomes the initial query (browser convention). When no
 *    selection exists the store restores the previous query (Q3).
 *  - Search's `SearchToggleRow` toggles case sensitivity, whole-word
 *    and regex.
 *  - `↑`/`↓` arrows and `Enter`/`Shift+Enter` cycle matches.
 *  - A new query starts at the first match from where you were (`place.ts`).
 *  - `Esc` closes the toolbar and selects the current match in its editor;
 *    without a match, the caret goes back to where it was on open.
 *  - The replace toggle or `Ctrl+H` shows the replace row
 *    (`InPageReplaceRow`, `use-in-page-replace.ts`).
 *
 * Accessibility (per the plan's a11y section):
 *  - `role="toolbar"` on the outer container with
 *    `aria-label={t('findInPage.toolbarLabel')}`.
 *  - Each toggle has `aria-pressed={isActive}`.
 *  - Match counter has `role="status"` + `aria-live="polite"` so SRs
 *    announce "3 of 12 matches" updates without stealing focus.
 */

import type { TFunction } from 'i18next'
import { ChevronDown, ChevronUp, Replace, X } from 'lucide-react'
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'

import { InPageReplaceRow, UNDER_THE_ROW } from '@/components/query/InPageReplaceRow'
import { type ReplaceCursor, useInPageReplace } from '@/components/query/use-in-page-replace'
import { SearchToggleRow } from '@/components/search/SearchToggleRow'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { useBlockFindVersion } from '@/hooks/useBlockFindVersion'
import { rememberFocus, type RememberedFocus } from '@/hooks/useReturnFocus'
import { leaveFieldOnDrag } from '@/hooks/useTyping'
import {
  type BlockFindMatch,
  blockFindText,
  blockSources,
  findInBlocks,
  paintableMatches,
} from '@/lib/in-page-find/block-text'
import {
  clear as clearHighlights,
  giveRoomBack,
  paint,
  scrollIntoViewMatch,
} from '@/lib/in-page-find/highlighter'
import {
  type CompiledQuery,
  collectTextNodes,
  compileQuery,
  type FindMatch,
  type FindRegexError,
  type FindResult,
  runWalker,
  type WalkerHandle,
} from '@/lib/in-page-find/matcher'
import {
  blockMatchSpan,
  domIndexFrom,
  type FindStart,
  findStart,
  keepScroll,
  selectDomMatch,
  startAtMatch,
} from '@/lib/in-page-find/place'
import { indexAfter } from '@/lib/in-page-find/replace'
import { getShortcutKeys, matchesShortcutBinding, toAriaKeyshortcuts } from '@/lib/keyboard-config'
import type { FlatBlock } from '@/lib/tree-utils'
import { cn } from '@/lib/utils'
import { treeStoresIn } from '@/stores/block-command-bus'
import { useBlockStore } from '@/stores/blocks'
import { useResolveStore } from '@/stores/resolve'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

/**
 * Localised inline text for a regex failure. Switches exhaustively over the
 * {@link FindRegexError} union so a newly-added error kind is a compile error
 * here rather than silently falling through to the "invalid" branch.
 */
function regexErrorText(t: TFunction, error: FindRegexError): string {
  switch (error.kind) {
    case 'tooLong': {
      return t('findInPage.regexTooLong')
    }
    case 'tooSlow': {
      return t('findInPage.regexTooSlow')
    }
    case 'invalid': {
      return t('findInPage.regexInvalid', { message: error.message })
    }
  }
}

const resolveTitle = (id: string): string => useResolveStore.getState().resolveTitle(id)

/** Edit the block of `match` with the match selected; false when the page no longer has it. */
function editBlockMatch(container: Element, match: BlockFindMatch): boolean {
  for (const store of treeStoresIn(container)) {
    const content = store.getState().blocksById.get(match.blockId)?.content
    if (content == null) continue
    const span = blockMatchSpan(content, match, resolveTitle)
    useBlockStore.getState().setFocused(match.blockId, span)
    return true
  }
  return false
}

export type InPageFindVariant = 'pane' | 'overlay' | 'embedded'

interface InPageFindProps {
  /**
   * Render style. `'pane'` floats at the top of the view's scroller (desktop Ctrl+F).
   * `'overlay'` (default) is the free-floating toolbar of a phone's Ctrl+F.
   * `'embedded'` drops the fixed positioning so a parent container (the
   * mobile search sheet's "In this page" body) can mount the same toolbar
   * inline.
   */
  variant?: InPageFindVariant
  /**
   * Embedded-variant only: override what happens when the user
   * presses Escape (the embedded toolbar has no close button). The other variants call
   * `useInPageFindStore.close()` directly — but doing the same in
   * the embedded path leaves the parent Sheet rendering a now-empty
   * toolbar (because the find store flips `open=false` while the
   * sheet body still wants to mount the toolbar). The parent
   * SearchSheet passes a closure that closes the SHEET instead.
   */
  onCloseRequest?: () => void
}

export function InPageFind({
  variant = 'overlay',
  onCloseRequest,
}: InPageFindProps = {}): React.ReactElement | null {
  const { t } = useTranslation()
  const {
    open,
    asked,
    query,
    toggles,
    totalMatches,
    currentIndex,
    regexError,
    skippedLongNodes,
    container,
    replaceOpen,
    replacement,
  } = useInPageFindStore(
    useShallow((s) => ({
      open: s.open,
      asked: s.asked,
      query: s.query,
      toggles: s.toggles,
      totalMatches: s.totalMatches,
      currentIndex: s.currentIndex,
      regexError: s.regexError,
      skippedLongNodes: s.skippedLongNodes,
      container: s.container,
      replaceOpen: s.replaceOpen,
      replacement: s.replacement,
    })),
  )
  const setQuery = useInPageFindStore((s) => s.setQuery)
  const setToggles = useInPageFindStore((s) => s.setToggles)
  const setResult = useInPageFindStore((s) => s.setResult)
  const close = useInPageFindStore((s) => s.close)
  const setRevealBlockId = useInPageFindStore((s) => s.setRevealBlockId)
  const setReplaceOpen = useInPageFindStore((s) => s.setReplaceOpen)
  const setReplacement = useInPageFindStore((s) => s.setReplacement)

  const toolbarRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  // Where the next run puts the current match after a replace, and a
  // run of the DOM walk, which no store change starts, after a page-mode replace.
  const replaceCursorRef = useRef<ReplaceCursor | null>(null)
  const [replaceRun, setReplaceRun] = useState(0)
  // The matches list is shared between the walker driver effect (writes)
  // and the navigation/scroll effect (reads). We keep it in a ref so the
  // navigation effect doesn't re-subscribe on every chunked progress
  // update during a long walk.
  const matchesRef = useRef<FindMatch[]>([])
  // Active walker handle — abort when the user types again before the
  // previous walk completes.
  const walkerRef = useRef<WalkerHandle | null>(null)
  // What had the focus when the toolbar opened, for a close without a match.
  const returnFocusRef = useRef<RememberedFocus>(null)
  // Where a new query starts to look: the place find was opened from, then the
  // last match stepped to.
  const startRef = useRef<FindStart | null>(null)
  // Matches over the page store's block text; `null` while the
  // container holds no BlockTree and find walks its DOM instead.
  const blockMatchesRef = useRef<BlockFindMatch[] | null>(null)
  const compiledRef = useRef<Extract<CompiledQuery, { kind: 'literal' | 'regex' }> | null>(null)
  // The match still to scroll to, and whether its placeholder row was already
  // scrolled in to make it hydrate.
  const pendingScrollRef = useRef<{ index: number; rowScrolled: boolean } | null>(null)
  // Query + toggles of the last block run: a new one starts at the starting
  // place, a re-run for changed blocks keeps the position.
  const blockRunKeyRef = useRef<string | null>(null)
  const textCacheRef = useRef(new Map<string, { content: string | null; text: string }>())

  const bringIntoView = useCallback(
    // The search sheet's toolbar floats over no page.
    (match: FindMatch) =>
      scrollIntoViewMatch(match, variant === 'embedded' ? null : toolbarRef.current, container),
    [container, variant],
  )
  useEffect(() => {
    if (!open || !container) return undefined
    return () => giveRoomBack(container)
  }, [open, container])

  // Paint the matches whose rows are hydrated and bring the current one in:
  // ask its tree to mount the row, scroll the placeholder in so it hydrates,
  // then scroll to the match. Runs again on every DOM change while open.
  const syncBlockHighlights = useCallback(() => {
    const matches = blockMatchesRef.current
    const compiled = compiledRef.current
    if (!container || matches === null || compiled === null) return
    const index = useInPageFindStore.getState().currentIndex
    const { painted, current } = paintableMatches(container, matches, compiled, index)
    paint(painted, current)
    const pending = pendingScrollRef.current
    const target = matches[index]
    if (pending === null || pending.index !== index || target === undefined) return
    const currentMatch = painted[current]
    if (currentMatch !== undefined) {
      bringIntoView(currentMatch)
      pendingScrollRef.current = null
      return
    }
    const row = container.querySelector(`li[data-block-id="${target.blockId}"]`)
    if (row === null) {
      setRevealBlockId(target.blockId)
      return
    }
    // Mounted: the tree is done; holding the request would re-expand a block
    // the user collapses while the bar is open.
    setRevealBlockId(null)
    if (!pending.rowScrolled) {
      pending.rowScrolled = true
      row.scrollIntoView({ block: 'center' })
    }
  }, [container, setRevealBlockId, bringIntoView])

  const hasBlockMatches = useCallback(() => blockMatchesRef.current !== null, [])
  const forgetTexts = useCallback(() => textCacheRef.current.clear(), [])
  const blocksVersion = useBlockFindVersion({
    open,
    container,
    hasBlockMatches,
    repaint: syncBlockHighlights,
    onTitlesChanged: forgetTexts,
  })

  // ── Auto-focus the input when asked for + capture where that was from.
  // `useLayoutEffect` so the focus shift happens before paint, matching the
  // browser's native Ctrl+F snap.
  useLayoutEffect(() => {
    if (!open) {
      returnFocusRef.current?.letGo()
      returnFocusRef.current = null
      startRef.current = null
      return
    }
    const element = document.activeElement
    // Asked again from the toolbar itself, both stand.
    if (!toolbarRef.current?.contains(element)) {
      const { container: page } = useInPageFindStore.getState()
      returnFocusRef.current?.letGo()
      returnFocusRef.current = rememberFocus()
      returnFocusRef.current.hold()
      startRef.current = page && findStart(page, treeStoresIn(page).length > 0)
    }
    // The bar floats over the page, and a browser scrolls to where it would stand without that.
    inputRef.current?.focus({ preventScroll: true })
    inputRef.current?.select()
  }, [open, asked])

  const showFound = useCallback(
    (found: boolean) => {
      if (container && startRef.current) keepScroll(container, startRef.current, found)
    },
    [container],
  )

  const step = useCallback((direction: 'next' | 'previous') => {
    useInPageFindStore.getState()[direction]()
    const { currentIndex: index } = useInPageFindStore.getState()
    const match = (blockMatchesRef.current ?? matchesRef.current)[index]
    if (match !== undefined) startRef.current = startAtMatch(match)
  }, [])
  const nextMatch = useCallback(() => step('next'), [step])
  const prevMatch = useCallback(() => step('previous'), [step])

  // ── Matcher driver. Re-runs every time the query, toggles, or container
  // change. Aborts the in-flight walker first so a fast-typing user never
  // observes counters from a stale run.
  useEffect(() => {
    blockMatchesRef.current = null
    if (!open) {
      clearHighlights()
      matchesRef.current = []
      blockRunKeyRef.current = null
      return
    }
    if (!container) {
      clearHighlights()
      matchesRef.current = []
      setResult({ totalMatches: 0, currentIndex: -1, regexError: null, skippedLongNodes: 0 })
      return
    }
    walkerRef.current?.cancel()
    const compiled = compileQuery(query, toggles)
    if (compiled.kind === 'empty') {
      clearHighlights()
      matchesRef.current = []
      showFound(false)
      setResult({ totalMatches: 0, currentIndex: -1, regexError: null, skippedLongNodes: 0 })
      return
    }
    if (compiled.kind === 'error') {
      clearHighlights()
      matchesRef.current = []
      setResult({
        totalMatches: 0,
        currentIndex: -1,
        regexError: compiled.error,
        skippedLongNodes: 0,
      })
      return
    }
    const sources = blockSources(treeStoresIn(container), (block: FlatBlock) => {
      const cached = textCacheRef.current.get(block.id)
      if (cached?.content === block.content) return cached.text
      const text = blockFindText(block.content, resolveTitle)
      textCacheRef.current.set(block.id, { content: block.content, text })
      return text
    })
    if (sources !== null) {
      const result = findInBlocks(sources, compiled)
      const runKey = JSON.stringify([query, toggles])
      const fresh = blockRunKeyRef.current !== runKey
      blockRunKeyRef.current = runKey
      const count = result.matches.length
      const previous = useInPageFindStore.getState().currentIndex
      const cursor = replaceCursorRef.current
      replaceCursorRef.current = null
      const order = new Map(sources.map((source, i) => [source.id, i]))
      const from =
        cursor?.kind === 'block'
          ? cursor
          : fresh
            ? (startRef.current?.block ?? { blockId: '', offset: 0 })
            : null
      const index =
        from !== null
          ? indexAfter(result.matches, order, from.blockId, from.offset)
          : count === 0
            ? -1
            : Math.min(Math.max(previous, 0), count - 1)
      if (fresh) showFound(count > 0)
      matchesRef.current = []
      blockMatchesRef.current = result.matches
      compiledRef.current = compiled
      if (fresh || cursor !== null) pendingScrollRef.current = { index, rowScrolled: false }
      setResult({
        totalMatches: count,
        currentIndex: index,
        regexError: result.timedOut ? { kind: 'tooSlow' } : null,
        skippedLongNodes: result.skippedLongNodes,
      })
      syncBlockHighlights()
      return
    }
    blockRunKeyRef.current = null
    const cursor = replaceCursorRef.current
    replaceCursorRef.current = null
    const startAt = cursor?.kind === 'dom' ? cursor.index : null
    const textNodes = collectTextNodes(container)
    // Index this walk last published via `setResult`. A fresh walk starts at
    // the first match from the starting place (after a replace, the next one),
    // -1 until the walk has come that far — but if the store's index has moved
    // away from what we last published, the user pressed Enter/F3 mid-walk
    // (chunked pages), and starting over on every chunk would throw their
    // position away. Preserve it instead, clamped to the still-growing
    // match list (matches append in document order, so indices are stable).
    let publishedIndex = -1
    let published = false
    const indexFor = (matches: FindMatch[], complete: boolean): number => {
      if (matches.length === 0) return -1
      const storeIndex = useInPageFindStore.getState().currentIndex
      const stepped = published && storeIndex !== publishedIndex
      const desired = stepped
        ? storeIndex
        : publishedIndex >= 0
          ? publishedIndex
          : (startAt ?? domIndexFrom(matches, startRef.current?.point ?? null))
      // Nothing from the starting place on: the first of the page.
      const next = Math.min(complete ? Math.max(desired, 0) : desired, matches.length - 1)
      published = true
      publishedIndex = next
      return next
    }
    const handle = runWalker(textNodes, compiled, {
      onProgress: (partial: FindResult) => {
        matchesRef.current = partial.matches
        const index = indexFor(partial.matches, false)
        if (index >= 0) showFound(true)
        // Mid-walk: surface the partial count but don't paint yet — the
        // final paint happens in onComplete so we don't pay N highlights
        // for each chunk on long pages.
        setResult({
          totalMatches: partial.matches.length,
          currentIndex: index,
          regexError: null,
          skippedLongNodes: partial.skippedLongNodes,
        })
      },
      onComplete: (final: FindResult) => {
        matchesRef.current = final.matches
        const startIndex = indexFor(final.matches, true)
        showFound(startIndex >= 0)
        setResult({
          totalMatches: final.matches.length,
          currentIndex: startIndex,
          // ReDoS guard tripped: the regex scan aborted on its time budget.
          // Surface it through the existing error channel so the toolbar
          // shows "pattern too slow" instead of a misleadingly low count.
          regexError: final.timedOut ? { kind: 'tooSlow' } : null,
          skippedLongNodes: final.skippedLongNodes,
        })
        paint(final.matches, startIndex)
        if (startIndex >= 0) {
          const first = final.matches[startIndex]
          if (first) bringIntoView(first)
        }
      },
    })
    walkerRef.current = handle
    return () => {
      handle.cancel()
    }
  }, [
    open,
    query,
    toggles,
    container,
    setResult,
    blocksVersion,
    replaceRun,
    syncBlockHighlights,
    showFound,
    bringIntoView,
  ])

  const blockMatches = useCallback(() => blockMatchesRef.current, [])
  const domMatches = useCallback(() => matchesRef.current, [])
  const onReplaced = useCallback((cursor: ReplaceCursor) => {
    replaceCursorRef.current = cursor
    // A block replace runs find again through its store; a page-mode one does not.
    if (cursor.kind === 'dom') setReplaceRun((n) => n + 1)
  }, [])
  const replace = useInPageReplace({
    replaceOpen,
    container,
    query,
    toggles,
    replacement,
    currentIndex,
    totalMatches,
    blocksVersion,
    blockMatches,
    domMatches,
    next: nextMatch,
    onReplaced,
  })

  // ── The replace row takes focus when it opens with a query to replace.
  useEffect(() => {
    if (open && replaceOpen && useInPageFindStore.getState().query.length > 0) {
      replaceInputRef.current?.focus()
    }
  }, [open, replaceOpen])

  // ── Repaint and scroll when the current index changes (arrow navigation).
  useEffect(() => {
    if (!open) return
    if (blockMatchesRef.current !== null) {
      pendingScrollRef.current = { index: currentIndex, rowScrolled: false }
      syncBlockHighlights()
      return
    }
    const matches = matchesRef.current
    paint(matches, currentIndex)
    if (currentIndex >= 0) {
      const m = matches[currentIndex]
      if (m) bringIntoView(m)
    }
  }, [open, currentIndex, syncBlockHighlights, bringIntoView])

  // ── Clear highlights on unmount.
  useEffect(
    () => () => {
      clearHighlights()
    },
    [],
  )

  // ── A finger scrolling the page drops the on-screen keyboard, which leaves it a few lines.
  useEffect(() => {
    if (!open) return
    function onTouchMove(e: TouchEvent) {
      const bar = toolbarRef.current
      if (bar?.contains(document.activeElement) && !bar.contains(e.target as Node))
        leaveFieldOnDrag()
    }
    document.addEventListener('touchmove', onTouchMove, { passive: true })
    return () => document.removeEventListener('touchmove', onTouchMove)
  }, [open])

  // ── findInPageNext / findInPagePrev (F3 / Shift+F3 by default) — global
  // next/prev while the toolbar is open. Bound at window so the user
  // doesn't have to focus the input first. Routed through
  // `matchesShortcutBinding` so Settings rebinds are honoured;
  // the more-specific Shift chord is checked first.
  useEffect(() => {
    if (!open) return
    function onKey(e: KeyboardEvent) {
      if (matchesShortcutBinding(e, 'findInPagePrev')) {
        e.preventDefault()
        prevMatch()
        return
      }
      if (matchesShortcutBinding(e, 'findInPageNext')) {
        e.preventDefault()
        nextMatch()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, nextMatch, prevMatch])

  const handleClose = useCallback(() => {
    // Embedded variant: route the dismissal to the parent (the
    // mobile search sheet closes itself). The parent's lifecycle
    // bridge will then close the find store as part of its cleanup
    // — calling `close()` here would race that and leave the sheet
    // body stuck rendering a now-blank toolbar.
    if (onCloseRequest) {
      onCloseRequest()
      return
    }
    const blockMatch = blockMatchesRef.current?.[currentIndex]
    const domMatch = matchesRef.current[currentIndex]
    const back = returnFocusRef.current
    close()
    if (container && blockMatch && editBlockMatch(container, blockMatch)) return
    if (container && domMatch && selectDomMatch(container, domMatch)) return
    if (back?.giveBack()) return
    document.getElementById('main-content')?.focus({ preventScroll: true })
  }, [close, container, currentIndex, onCloseRequest])

  const handleInputKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        if (e.shiftKey) prevMatch()
        else nextMatch()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        handleClose()
      }
    },
    [handleClose, nextMatch, prevMatch],
  )

  // Match-counter rendering. `0 of 0` for empty / no-match. `—` while a
  // regex is invalid (so the user understands the count is paused).
  const counterText = (() => {
    if (regexError) return '—'
    if (totalMatches === 0) return t('findInPage.counterEmpty')
    return t('findInPage.counter', { current: currentIndex + 1, total: totalMatches })
  })()

  // Embedded, the search sheet unmounts it, once its exit has ended.
  if (!open && variant !== 'embedded') return null

  const replaceKeys = getShortcutKeys('replaceInPage')
  const prevKeys = getShortcutKeys('findInPagePrev')
  const nextKeys = getShortcutKeys('findInPageNext')

  const bar = (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={t('findInPage.toolbarLabel')}
      data-testid="in-page-find-toolbar"
      data-find-skip
      className={cn(
        variant === 'overlay' &&
          // Single-row free-floating overlay anchored top-right: a
          // rounded card holding the input + toggles + counter + arrows.
          // `fixed` so it floats above whichever view is rendered
          // without each view having to participate. It hangs below the
          // App header, whose Today and Search it covered.
          'fixed top-(--phone-header-h) right-2 md:right-4 z-50 flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-popover px-2 py-1.5 shadow-(--shadow-floating)',
        variant === 'pane' &&
          'pointer-events-auto absolute -top-[calc(var(--pane-gutter)-0.25rem)] right-0 group-has-[+[data-view-toolbar]>*]/find:top-[calc(2rem-var(--pane-gutter))] flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-popover px-2 py-1 shadow-(--shadow-floating)',
        variant === 'embedded' &&
          // Two intentional rows inside the search sheet — row 1 is
          // the input across the full width; row 2 is the controls.
          // At 390 px (iPhone 13) the 8-control single row simply
          // doesn't fit; this layout keeps each touch target ≥ 44 px
          // (the coarse-pointer override on Button) without
          // requiring wrap-into-chaos. No card of its own: the sheet is
          // the frame.
          'flex flex-col gap-2',
      )}
    >
      <Input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={handleInputKeyDown}
        placeholder={t('findInPage.inputPlaceholder')}
        aria-label={t('findInPage.inputLabel')}
        aria-invalid={regexError != null ? true : undefined}
        aria-describedby={regexError ? 'in-page-find-error' : undefined}
        data-testid="in-page-find-input"
        // A row of its own in the sheet.
        size={variant === 'embedded' ? 'default' : 'sm'}
        className={variant === 'embedded' ? undefined : 'w-48'}
      />
      {/* Controls split into two logical groups: toggles (case /
          whole-word / regex, then replace) and navigation (counter +
          prev/next/close). Floating, both groups
          inline into a single flat row (outer `flex items-center`); on embedded the outer
          is `flex flex-col` so the groups stack — overlapping the
          input at row 1 — into a stable 3-row layout whose rows each fit
          a phone's width at the 44 px touch size, without flex-wrap chaos. */}
      <div className="flex items-center gap-1.5" data-testid="in-page-find-toggles">
        {/* Search's mode toggles, then Replace, which opens a row instead. */}
        <SearchToggleRow toggles={toggles} onChange={setToggles} size="icon-xs" />
        <Separator orientation="vertical" className="data-[orientation=vertical]:h-4" />
        <IconButton
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-pressed={replaceOpen}
          aria-expanded={replaceOpen}
          // The binding stays in the name: the replace row's own button is also named Replace.
          ariaLabel={
            replaceKeys
              ? `${t('findInPage.toggleReplace')} (${replaceKeys})`
              : t('findInPage.toggleReplace')
          }
          tooltip={t('findInPage.toggleReplace')}
          shortcut={replaceKeys}
          data-testid="in-page-find-toggle-replace"
          onClick={() => {
            setReplaceOpen(!replaceOpen)
            if (replaceOpen) inputRef.current?.focus()
          }}
        >
          <Replace aria-hidden="true" />
        </IconButton>
      </div>

      <div
        className={cn(
          'flex items-center gap-1.5',
          // On embedded, push the close button to the right by
          // stretching this row to full width; elsewhere the row
          // sits inline with the toggle group above.
          variant === 'embedded' && 'w-full',
        )}
        data-testid="in-page-find-nav"
      >
        <output
          aria-live="polite"
          data-testid="in-page-find-counter"
          className={cn(
            'min-w-[4.5rem] text-center text-xs',
            totalMatches === 0 || regexError ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          {counterText}
        </output>
        {variant === 'embedded' && <span className="flex-1" />}
        <IconButton
          type="button"
          variant="ghost"
          size="icon-xs"
          ariaLabel={t('findInPage.previousMatch')}
          tooltip={t('findInPage.previousMatch')}
          shortcut={prevKeys}
          aria-keyshortcuts={toAriaKeyshortcuts(prevKeys)}
          disabled={totalMatches === 0}
          data-testid="in-page-find-previous"
          onClick={() => prevMatch()}
        >
          <ChevronUp aria-hidden="true" />
        </IconButton>
        <IconButton
          type="button"
          variant="ghost"
          size="icon-xs"
          ariaLabel={t('findInPage.nextMatch')}
          tooltip={t('findInPage.nextMatch')}
          shortcut={nextKeys}
          aria-keyshortcuts={toAriaKeyshortcuts(nextKeys)}
          disabled={totalMatches === 0}
          data-testid="in-page-find-next"
          onClick={() => nextMatch()}
        >
          <ChevronDown aria-hidden="true" />
        </IconButton>
        {/* Embedded, the sheet's own close button is the one close. */}
        {variant !== 'embedded' && (
          <IconButton
            type="button"
            variant="ghost"
            size="icon-xs"
            ariaLabel={t('findInPage.close')}
            tooltip={t('findInPage.close')}
            shortcut="Esc"
            data-testid="in-page-find-close"
            onClick={handleClose}
          >
            <X aria-hidden="true" />
          </IconButton>
        )}
      </div>

      {replaceOpen && (
        <InPageReplaceRow
          inputRef={replaceInputRef}
          value={replacement}
          onChange={setReplacement}
          onReplace={() => void replace.replaceCurrent()}
          // The button is disabled once no match is left, which would drop focus to the page.
          onReplaceAll={() =>
            void replace.replaceAll().then(() => replaceInputRef.current?.focus())
          }
          onEscape={handleClose}
          canReplace={totalMatches > 0 && regexError === null}
          available={replace.available}
          busy={replace.busy}
          outcome={replace.outcome}
          unreplaceable={replace.unreplaceable}
          embedded={variant === 'embedded'}
        />
      )}

      {regexError && (
        <span
          id="in-page-find-error"
          role="alert"
          data-testid="in-page-find-error"
          className={cn(UNDER_THE_ROW, 'text-xs text-destructive')}
        >
          {regexErrorText(t, regexError)}
        </span>
      )}
      {skippedLongNodes > 0 && !regexError && (
        <output
          aria-live="polite"
          data-testid="in-page-find-skipped"
          className={cn(UNDER_THE_ROW, 'text-xs text-muted-foreground')}
        >
          {t('findInPage.skippedLongPassages', { count: skippedLongNodes })}
        </output>
      )}
    </div>
  )
  if (variant !== 'pane') return bar
  // In the room the view keeps for the formatting toolbar (`ViewToolbarSlot`), or right under
  // the toolbar while there is one.
  return (
    <div className="group/find pointer-events-none sticky top-(--recents-foot) z-30 h-0 print:hidden">
      {bar}
    </div>
  )
}
