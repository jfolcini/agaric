/**
 * Shared hook for list keyboard navigation.
 *
 * Supports vertical (ArrowUp/ArrowDown) and horizontal (ArrowLeft/ArrowRight)
 * modes, wrapping vs clamping, Vim-style j/k, Home/End,
 * and Enter/Space item selection.
 *
 * Implementation note: the per-key behaviour is expressed as a module-level
 * `KEY_RULES` table (same pattern as `src/editor/use-block-keyboard.ts`) so the
 * hook closure stays small and the per-key logic is straightforward to audit
 * and extend. Option defaults are resolved by the pure `resolveNavOptions`
 * helper, which makes the rules testable in isolation.
 */

import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'

import { isFirstKeyAfterPress } from '@/lib/input-modality'
import { type ChordEvent, chordKey } from '@/lib/keyboard-config/match'

export interface UseListKeyboardNavigationOptions {
  /** Number of items in the list */
  itemCount: number
  /**
   * Optional value that identifies the *logical list*. When it changes the
   * hook resets `focusedIndex` to 0 (e.g. a new search query). When it is
   * supplied, a plain `itemCount` change (collapsing a group, Load-More)
   * no longer resets to 0 — `focusedIndex` is CLAMPED into the new
   * `[0, itemCount - 1]` range so the focus ring stays put.
   *
   * When omitted, the hook keeps its historical behaviour: any `itemCount`
   * change resets `focusedIndex` to 0. Callers that filter a single list in
   * place (e.g. `CodeLanguageSelector`) rely on that and therefore do NOT
   * pass a `resetKey`.
   */
  resetKey?: unknown
  /**
   * The rows' keys, in order and each once: the cursor then stays on its row wherever the
   * list moves it, and goes to the next one that stays when its own leaves. Without them it
   * stays at its place in the list.
   */
  rowKeys?: readonly string[]
  /** Use ArrowLeft/ArrowRight instead of ArrowUp/ArrowDown (default: false) */
  horizontal?: boolean
  /** Wrap around when reaching the ends (default: true) */
  wrap?: boolean
  /** Enable Vim-style j/k navigation (default: false, vertical mode only) */
  vim?: boolean
  /** Enable Home/End keys (default: false) */
  homeEnd?: boolean
  /** Enable PageUp/PageDown keys (default: false) */
  pageUpDown?: boolean
  /** Number of items to jump with PageUp/PageDown (default: 10) */
  pageSize?: number
  /** Called when an item is selected (Enter or Space) */
  onSelect?: (index: number) => void
  /**
   * The list container, for lists whose keys arrive while DOM focus is elsewhere
   * (a `document` listener, or keys bubbling up from controls inside): a handled
   * key moves DOM focus onto it, so the cursor's ring (shown while the container
   * has keyboard focus) appears wherever focus was when the key was pressed.
   * Focus inside an overlay stays put, since taking it would dismiss a popover,
   * and so does focus in a search box, where typing goes on.
   */
  listRef?: RefObject<HTMLElement | null>
}

const KEEPS_FOCUS_SELECTOR =
  '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], input[type="text"]'

export interface UseListKeyboardNavigationReturn {
  /** Currently focused item index */
  focusedIndex: number
  /** Set the focused index directly */
  setFocusedIndex: Dispatch<SetStateAction<number>>
  /** Keyboard event handler — attach to the container element's onKeyDown.
   *  Returns true if the key was handled (caller should preventDefault). */
  handleKeyDown: (e: React.KeyboardEvent | KeyboardEvent) => boolean
}

/**
 * Fully-resolved options with all defaults applied. Produced by
 * {@link resolveNavOptions} so `KEY_RULES` can read primitives directly.
 */
export interface ResolvedNavOptions {
  itemCount: number
  horizontal: boolean
  wrap: boolean
  vim: boolean
  homeEnd: boolean
  pageUpDown: boolean
  pageSize: number
  onSelect: ((index: number) => void) | undefined
}

/**
 * Resolve option defaults. Pure — no React, no closures over state.
 */
export function resolveNavOptions(options: UseListKeyboardNavigationOptions): ResolvedNavOptions {
  return {
    itemCount: options.itemCount,
    horizontal: options.horizontal ?? false,
    wrap: options.wrap ?? true,
    vim: options.vim ?? false,
    homeEnd: options.homeEnd ?? false,
    pageUpDown: options.pageUpDown ?? false,
    pageSize: options.pageSize ?? 10,
    onSelect: options.onSelect,
  }
}

// ---------------------------------------------------------------------------
// Dispatch infrastructure
// ---------------------------------------------------------------------------

type Modifiers = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

/** Whether a key is pressed with a modifier: Ctrl+Enter is another key than Enter. */
export const hasModifier = (e: Modifiers): boolean =>
  e.ctrlKey || e.metaKey || e.altKey || e.shiftKey

const isRowKey = (key: string): boolean =>
  /^(Enter| |ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/.test(key)

/**
 * Keeps a key pressed in a popover, a menu or a field from the row or list it is in, which hears it
 * through the React tree. The app's own keys go on to the window: the chords, as Ctrl+Q, and the
 * function keys.
 */
export function stopRowKeys(e: React.KeyboardEvent): void {
  const isChord = e.ctrlKey || e.metaKey || e.altKey
  const isAppKey = (isChord && !isRowKey(e.key)) || /^F\d+$/.test(e.key)
  if (!isAppKey) e.stopPropagation()
}

interface KeyLike extends ChordEvent {
  defaultPrevented: boolean
  preventDefault: () => void
}

interface KeyRule {
  matches: (e: KeyLike, opts: ResolvedNavOptions) => boolean
  apply: (
    setIndex: Dispatch<SetStateAction<number>>,
    opts: ResolvedNavOptions,
    focusedIndex: number,
  ) => void
  /** If true, call `e.preventDefault()` before applying. Only set for PageUp/PageDown today. */
  preventDefault?: boolean
  /** Enter / Space act on the cursor's row instead of moving the cursor. */
  selects?: boolean
  /** A press while the cursor sits unseen on row 0 shows it there instead of moving it on. */
  reveals?: boolean
}

function isPrevKey(key: string, o: ResolvedNavOptions): boolean {
  if (o.horizontal) return key === 'ArrowLeft'
  if (key === 'ArrowUp') return true
  return o.vim && key === 'k'
}

function isNextKey(key: string, o: ResolvedNavOptions): boolean {
  if (o.horizontal) return key === 'ArrowRight'
  if (key === 'ArrowDown') return true
  return o.vim && key === 'j'
}

function stepPrev(prev: number, o: ResolvedNavOptions): number {
  if (o.wrap) return prev <= 0 ? o.itemCount - 1 : prev - 1
  return Math.max(0, prev - 1)
}

function stepNext(prev: number, o: ResolvedNavOptions): number {
  if (o.wrap) return prev >= o.itemCount - 1 ? 0 : prev + 1
  return Math.min(o.itemCount - 1, prev + 1)
}

/**
 * Ordered rule table. First match wins.
 *
 * Only PageUp / PageDown have `preventDefault: true` — this matches the
 * pre-refactor behaviour where the hook called `e.preventDefault()` for
 * those two keys only. All other handled keys rely on the caller to decide
 * whether to preventDefault (based on `handleKeyDown`'s return value).
 */
const KEY_RULES: readonly KeyRule[] = [
  // Previous: ArrowUp / ArrowLeft (horizontal) / k (vim, non-horizontal)
  {
    matches: (e, o) => isPrevKey(chordKey(e), o),
    apply: (setIndex, o) => setIndex((prev) => stepPrev(prev, o)),
  },
  // Next: ArrowDown / ArrowRight (horizontal) / j (vim, non-horizontal)
  {
    matches: (e, o) => isNextKey(chordKey(e), o),
    apply: (setIndex, o) => setIndex((prev) => stepNext(prev, o)),
    reveals: true,
  },
  // Home → first item
  {
    matches: (e, o) => o.homeEnd && e.key === 'Home',
    apply: (setIndex) => setIndex(0),
  },
  // End → last item
  {
    matches: (e, o) => o.homeEnd && e.key === 'End',
    apply: (setIndex, o) => setIndex(o.itemCount - 1),
  },
  // PageUp → jump back by pageSize (clamped, never wraps)
  {
    matches: (e, o) => o.pageUpDown && e.key === 'PageUp',
    apply: (setIndex, o) => setIndex((prev) => Math.max(0, prev - o.pageSize)),
    preventDefault: true,
  },
  // PageDown → jump forward by pageSize (clamped, never wraps)
  {
    matches: (e, o) => o.pageUpDown && e.key === 'PageDown',
    apply: (setIndex, o) => setIndex((prev) => Math.min(o.itemCount - 1, prev + o.pageSize)),
    preventDefault: true,
  },
  // Enter or Space → select (only when onSelect is provided). A row that acted
  // on the key itself has prevented its default; selecting too would act twice.
  {
    matches: (e, o) =>
      ((e.key === 'Enter' && !hasModifier(e)) || e.key === ' ') &&
      o.onSelect !== undefined &&
      !e.defaultPrevented,
    apply: (_setIndex, o, focusedIndex) => o.onSelect?.(focusedIndex),
    selects: true,
  },
]

/**
 * Paints every list's cursor (`list-cursor`, `src/index.css`) from a key that
 * moves it until the next pointer press: at rest the cursor sits unseen on row
 * 0, where a tint and a bar would read as a selection.
 */
export function showListCursor(): void {
  if (isListCursorShown()) return
  const root = document.documentElement
  root.setAttribute('data-list-cursor', '')
  document.addEventListener('pointerdown', () => root.removeAttribute('data-list-cursor'), {
    capture: true,
    once: true,
  })
}

/** Whether the cursor is painted: until it is, a key must not act on its row. */
export function isListCursorShown(): boolean {
  return document.documentElement.hasAttribute('data-list-cursor')
}

/** Whether nothing marks the cursor's row in `list`: neither its paint nor the ring of `list-cursor`. */
function isCursorUnseen(list: HTMLElement): boolean {
  if (isListCursorShown()) return false
  if (isFirstKeyAfterPress()) return true
  const focused = document.querySelector(':focus-visible')
  return focused !== list && !focused?.parentElement?.querySelector(':scope > .list-cursor')
}

/** The top of a list that scrolls itself, whose first row may not be mounted, and the row in one that does not. */
const toFirstRow = (list: HTMLElement): void => {
  list.scrollTop = 0
  list.querySelector('.list-cursor')?.scrollIntoView({ block: 'nearest' })
}

/**
 * A key that moves the cursor, pressed on a control in a row (its checkbox, its
 * date), moves it from that row: the row takes the focus and the cursor first,
 * so both go on to the next one and it scrolls into view. True when it did.
 */
function cursorToPressedRow(
  e: React.KeyboardEvent | KeyboardEvent,
  setIndex: Dispatch<SetStateAction<number>>,
): boolean {
  if (!(e.target instanceof Element)) return false
  const row = e.target.closest<HTMLElement>('[data-row-index]')
  // Pressed on a row, the cursor may be ahead of the focus: a jump is still scrolling to it.
  if (row === null || row === e.target) return false
  row.focus({ preventScroll: true })
  flushSync(() => setIndex(Number(row.dataset['rowIndex'])))
  return true
}

/** Where the row at `index` of `before` is now, else the next one that stayed, else the one before. */
function followRow(before: readonly string[], now: readonly string[], index: number): number {
  const at = new Map(now.map((key, i) => [key, i]))
  const key =
    before.slice(index).find((k) => at.has(k)) ??
    before.slice(0, index).findLast((k) => at.has(k)) ??
    ''
  return at.get(key) ?? 0
}

export function useListKeyboardNavigation(
  options: UseListKeyboardNavigationOptions,
): UseListKeyboardNavigationReturn {
  const opts = resolveNavOptions(options)
  const { itemCount } = opts
  const { resetKey, rowKeys } = options
  const hasResetKey = resetKey !== undefined
  const [focusedIndex, setFocusedIndex] = useState(0)

  // While it renders: `useRovingRowFocus` takes the focus to whichever row an effect finds the
  // cursor on.
  const [followed, setFollowed] = useState(rowKeys)
  if (
    rowKeys !== undefined &&
    (rowKeys.length !== followed?.length || rowKeys.some((key, i) => key !== followed[i]))
  ) {
    setFollowed(rowKeys)
    // At the start it may be one nobody has moved, and Tab enters the list on its first row.
    if (focusedIndex > 0) setFocusedIndex(followRow(followed ?? [], rowKeys, focusedIndex))
  }

  // Distinguish a *new list* (query change) from a list that merely
  // grew/shrank in place (group collapse, Load-More).
  //
  //  - When a `resetKey` is supplied, a change to it is the query-change
  //    signal: reset `focusedIndex` to 0. A plain `itemCount` change then
  //    only CLAMPS the index into the new range so collapsing a group or
  //    paging in more rows keeps the focus ring where the user left it.
  //  - When no `resetKey` is supplied, preserve the historical contract:
  //    any `itemCount` change resets to 0 (in-place filter lists rely on
  //    this — see `resetKey` doc).

  // Reset to 0 on query (resetKey) change. Skips the initial mount via a ref
  // so we don't fight the `useState(0)` initialiser.
  const firstResetKeyRun = useRef(true)
  useEffect(() => {
    if (!hasResetKey) return
    if (firstResetKeyRun.current) {
      firstResetKeyRun.current = false
      return
    }
    setFocusedIndex(0)
    // `hasResetKey` is a pure derivation of `resetKey` (`resetKey !== undefined`),
    // so it only changes when `resetKey` itself changes — listing it adds the
    // dependency the linter wants without introducing any extra effect runs.
  }, [resetKey, hasResetKey])

  // itemCount change: clamp when keyed (resetKey present), else reset to 0.
  // `hasResetKey` only selects the branch; it must NOT be a reactive dependency
  // here — a bare toggle of whether a resetKey is present (with itemCount
  // unchanged) must not re-run this clamp/reset. The resetKey's own effect above
  // already handles query changes. We read the current value through a ref so
  // the effect stays keyed to `itemCount` alone while always seeing fresh props.
  const hasResetKeyRef = useRef(hasResetKey)
  useLayoutEffect(() => {
    hasResetKeyRef.current = hasResetKey
  })
  const hasRowKeys = rowKeys !== undefined
  useEffect(() => {
    // Its row is in the list already. A clamp still queued when the next rows render would be
    // applied to the index from before them, over the one that followed the row.
    if (hasRowKeys) return
    if (hasResetKeyRef.current) {
      // Clamp into [0, itemCount - 1]; an empty list parks focus at 0.
      setFocusedIndex((prev) => (itemCount === 0 ? 0 : Math.min(prev, itemCount - 1)))
    } else {
      setFocusedIndex(0)
    }
  }, [itemCount, hasRowKeys])

  function handleKeyDown(e: React.KeyboardEvent | KeyboardEvent): boolean {
    if (itemCount === 0) return false
    for (const rule of KEY_RULES) {
      if (!rule.matches(e, opts)) continue
      if (rule.preventDefault) e.preventDefault()
      const list = options.listRef?.current
      const reveals = rule.reveals && focusedIndex === 0 && list && isCursorUnseen(list)
      const fromPressedRow = !rule.selects && cursorToPressedRow(e, setFocusedIndex)
      if (!rule.selects) showListCursor()
      const shows = reveals && !fromPressedRow
      if (!shows) rule.apply(setFocusedIndex, opts, focusedIndex)
      if (!document.activeElement?.closest(KEEPS_FOCUS_SELECTOR)) {
        list?.focus({ preventScroll: true })
      }
      // Once the focus is in the list: some mark the row only then (`useFocusedRowEffect`).
      if (shows) toFirstRow(list)
      return true
    }
    return false
  }

  return { focusedIndex, setFocusedIndex, handleKeyDown }
}

/**
 * Whether a key a list hears at the document belongs to something else. One
 * that was used already does, as the arrows that move a picked-up bookmark. Every
 * key pressed inside an open overlay (a dialog, or a Radix popper such as a
 * select's listbox) is the overlay's: Escape closes it, the arrows move in it.
 * Enter and Space press the focused control: a button, a checkbox. A list acts
 * on them only when they are pressed with nothing in particular focused
 * (<body>, or an element holding the list such as `#main-content`), on the list
 * itself, or on the row holding its Tab stop. A row a click merely focused (a
 * Pages row) is not that row: the cursor is elsewhere, and the key would act on
 * the cursor's row.
 */
export function pressesFocusedControl(e: KeyboardEvent, list: Element | null): boolean {
  if (e.defaultPrevented) return true
  const target = e.target as Element
  const overlay = '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper]'
  if (target instanceof Element && target.closest(overlay) != null) return true
  if (e.key !== 'Enter' && e.key !== ' ') return false
  const onList =
    target === document.body ||
    (list != null &&
      (target.contains(list) ||
        (target.matches('[role="row"][tabindex="0"]') && list.contains(target))))
  return !onList
}

/**
 * Roving tabindex for a `[data-block-list-item]` row: when the keyboard moves the
 * cursor onto this row off the row that held DOM focus (now `tabindex="-1"`),
 * focus follows. The cursor ring then stays on the cursor across sub-lists, and
 * the next key still reaches the list after a virtualiser unmounts the row focus
 * started on. The row also scrolls into view: after a Home/End jump only the
 * virtualiser's inner list has scrolled, so the row can sit below the page fold.
 */
export function useRovingRowFocus<T extends HTMLElement>(
  isCursor: boolean | undefined,
): RefObject<T | null> {
  const rowRef = useRef<T | null>(null)
  useEffect(() => {
    const row = rowRef.current
    const active = document.activeElement
    if (isCursor && row && active?.matches('[data-block-list-item][tabindex="-1"]')) {
      row.focus({ preventScroll: true })
      row.scrollIntoView({ block: 'nearest' })
    }
  }, [isCursor])
  return rowRef
}

const MENU_ROW =
  ':is([data-slot="popover-menu-item"], [role^="menuitem"]):not(:disabled, [aria-disabled="true"])'
const TYPES_TEXT =
  'input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable="true"]'

/**
 * The next of a menu's rows, after `current` and round again, whose words start with the letter
 * pressed. An accent makes no difference: `a` finds *Ändern*.
 */
function rowByLetter(
  e: React.KeyboardEvent,
  rows: readonly HTMLElement[],
  current: number,
): HTMLElement | undefined {
  if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return undefined
  return [...rows.slice(current + 1), ...rows.slice(0, current + 1)].find((row) => {
    const [first = ''] = row.textContent.trim()
    return first.localeCompare(e.key, undefined, { sensitivity: 'base' }) === 0
  })
}

/**
 * The arrow keys, Home, End and the first letters of a menu made of `PopoverMenuItem` or `menuitem`
 * rows: the focus moves among the rows that can be pressed, and wraps. For the `onKeyDown` of the
 * box the rows are in. It leaves a text field its keys, and a key the menu has already answered.
 */
export function moveMenuFocus(e: React.KeyboardEvent<HTMLElement>): void {
  if (e.defaultPrevented || !(e.target instanceof Element)) return
  // A menu opened from this one is outside it in the DOM, and its keys bubble here through React.
  if (!e.currentTarget.contains(e.target) || e.target.closest(TYPES_TEXT)) return
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(MENU_ROW)]
  const { target } = e
  // The row with the focus, else the one before the button that has it; -1 is before the first.
  const at = rows.findLastIndex((row) => row === target || isBefore(row, target))
  const next = {
    ArrowDown: (at + 1) % rows.length,
    ArrowUp: rows[at] === target ? at - 1 : at,
    Home: 0,
    End: -1,
  }[e.key]
  const row = next === undefined ? rowByLetter(e, rows, at) : rows.at(next)
  if (row === undefined) return
  e.preventDefault()
  e.stopPropagation()
  row.focus()
}

const TABLE_ROW = 'tr[data-query-result]'

/**
 * Keeps the keyboard in a list whose focused row leaves it, as a ticked task
 * leaves a list of open ones: the browser drops the focus on `<body>`, and the
 * row now in its place takes it. Rows are the list's `<li tabindex>`, or a query
 * table's `<tr>`, which takes it on its first control. A heading
 * with a button goes too, an `<li>` without one or with the `<section>` it heads,
 * and the row after it, else the last one, takes its focus. With no such row, as on
 * a board, a list with a `tabindex` takes it itself. A note's block in the
 * list keeps its focus out of this: the block tree moves it itself.
 */
export function useKeepListFocus(listRef: RefObject<HTMLElement | null>): void {
  const held = useRef<{ row: Element; index: number; rows: HTMLElement[] } | null>(null)
  useEffect(() => {
    const remember = (e: FocusEvent) => {
      const row = (e.target as Element).closest(`${TABLE_ROW}, li, section`)
      // The list can sit in a block itself, as a query's results do.
      const note = row?.closest('.block-tree') ?? null
      if (!row || !listRef.current?.contains(row) || listRef.current.contains(note)) {
        held.current = null
        return
      }
      const rows = listRows(listRef.current)
      const index = rows.findIndex((r) => r === row || isBefore(row, r))
      held.current = { row, index: index < 0 ? rows.length : index, rows }
    }
    // A click on blank space leaves the row where it is; a removed one is gone by the microtask.
    const forget = () =>
      queueMicrotask(() => {
        if (document.activeElement === document.body && held.current?.row.isConnected) {
          held.current = null
        }
      })
    document.addEventListener('focusin', remember)
    document.addEventListener('focusout', forget)
    return () => {
      document.removeEventListener('focusin', remember)
      document.removeEventListener('focusout', forget)
    }
  }, [listRef])
  useEffect(() => {
    if (!held.current || held.current.row.isConnected) return
    const { index, rows: before } = held.current
    const rows = listRows(listRef.current)
    // Others may have left above it too.
    const row =
      before.slice(index).find((r) => rows.includes(r)) ?? rows[Math.min(index, rows.length - 1)]
    const target = row?.matches(TABLE_ROW) ? row.querySelector('button') : row
    if (target) target.focus({ preventScroll: true })
    else if (listRef.current?.hasAttribute('tabindex')) listRef.current.focus()
  })
}

function isBefore(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
}

function listRows(list: HTMLElement | null): HTMLElement[] {
  return [...(list?.querySelectorAll<HTMLElement>(`li[tabindex], ${TABLE_ROW}`) ?? [])]
}
