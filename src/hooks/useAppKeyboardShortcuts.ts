/**
 * useAppKeyboardShortcuts — single hook owning all 5 App-level keyboard
 * shortcut effects.
 *
 * Extracted from App.tsx as part of the 4-extraction
 * collapse plan (others: useAppDialogs, ViewDispatcher, AppShell).
 *
 * Categories (one keydown listener per category, behaviour preserved
 * verbatim from the original effects in App.tsx):
 *
 * - **journal** — `prevDayWeekMonth`, `nextDayWeekMonth`, `goToToday`.
 *   Listens at `document` (everything else listens at `window`); only
 *   fires while `currentView === 'journal'`.
 * - **global** — `focusSearch`, `createNewPage`, the palette chords, Back / Forward,
 *   Focus mode, Settings.
 * Routed through `matchesShortcutBinding` so Settings rebinding
 *   works for every entry.
 * - **space** — `switchSpace1` … `switchSpace9` digit hotkeys.
 *   Out-of-range indices are deliberate silent no-ops.
 * - **mouse** — the mouse's back and forward buttons step Back / Forward.
 * - **close-overlays** — the rebindable `closeOverlays` shortcut
 *   (Escape by default). Dispatches `CLOSE_ALL_OVERLAYS_EVENT` on `window`
 *   so any non-Radix overlay can listen and close itself. In Focus mode, with
 *   nothing open, it leaves that instead.
 * - **tab** — `openInNewTab`, `closeActiveTab`, `reopenClosedTab`, `previousTab`, `nextTab`,
 *   `selectTab1` … `selectTab8`, `selectLastTab`.
 *   Off on a touch phone, where the TabBar is hidden.
 *
 * **Why 5 separate effects rather than one consolidated listener.**
 * The journal handler is registered on `document`, the other four on
 * `window`. Merging would change the propagation/capture semantics for
 * tests (and for any DOM that stops propagation between `document` and
 * `window`). Each category also has its own dependency list (`t` only,
 * `[t, isTouchPhone]`, or `[]`) — keeping them split lets React skip
 * re-registration when only one input changed. Behaviour is therefore
 * identical to the pre-extraction code; this hook only relocates
 * ownership of the listeners.
 */

import { useEffect, useEffectEvent } from 'react'

import { goToToday } from '@/hooks/go-to-today'
import { getPaletteCommand } from '@/hooks/palette-commands'
import { useFocusMode } from '@/hooks/useFocusMode'
import { changeInterfaceZoom, sayInterfaceZoom } from '@/hooks/useInterfaceZoom'
import { retainText } from '@/hooks/useRetainedText'
import { focusPart } from '@/hooks/window-parts'
import { announce } from '@/lib/announcer'
import type { UiCopy } from '@/lib/i18n'
import { getCurrentShortcuts, matchesShortcutBinding } from '@/lib/keyboard-config'
import { chordKey } from '@/lib/keyboard-config/match'
import {
  CLOSE_ALL_OVERLAYS_EVENT,
  isPopupOpen,
  openNewPageDialog,
  TOGGLE_FOCUS_MODE_EVENT,
} from '@/lib/overlay-events'
import { isMac, isMobilePlatform } from '@/lib/platform'
import { quitApp } from '@/lib/platform/window'
import { leaveUnsavedField } from '@/lib/unsaved-field'
import { isOverlayOpen, isPageCovered } from '@/stores/back-handlers'
import { closePalette, leavePage } from '@/stores/close-palette'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { navigateBack, navigateForward } from '@/stores/navigation-history'
import { addRecentCommand, getRecentCommands } from '@/stores/recent-commands'
import { useSpaceStore } from '@/stores/space'
import {
  holdsPage,
  selectActiveTabIndexForSpace,
  selectTabsForSpace,
  useTabsStore,
} from '@/stores/tabs'
import { type PaletteMode, useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

// ---------------------------------------------------------------------------
// Helpers and dispatch tables (moved verbatim from App.tsx so the hook owns
// every piece of keyboard-shortcut behaviour).
// ---------------------------------------------------------------------------

/**
 * Returns true when the event target sits in the text of a TipTap / ProseMirror
 * editor, not on a control drawn in it, such as an embed's button. Used by the
 * context-aware Cmd+K routing — Cmd+K inside the editor is the link command
 * (TipTap's own keymap); Cmd+K outside is the palette.
 */
function isFocusInsideEditor(target: HTMLElement | null): boolean {
  const surface = target?.closest('.ProseMirror, [contenteditable]') ?? null
  return surface !== null && surface.getAttribute('contenteditable') !== 'false'
}

/** Returns true when the event target is an editable input/textarea/contentEditable. */
function isTypingInField(target: HTMLElement | null): boolean {
  if (!target) return false
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return true
  // Check both the IDL property (reflects inherited contenteditable) and
  // the attribute directly so jsdom-based tests that construct a bare
  // `<div contenteditable="true">` without a full document inheritance
  // chain still behave like the real browser. Matches the `?` global
  // listener in `KeyboardShortcuts.tsx`.
  if (target.isContentEditable) return true
  return target.getAttribute?.('contenteditable') === 'true'
}

/** Leave the clipboard as it is at a copy of nothing, which WebKitGTK empties it with. */
function dropEmptyCopy(e: KeyboardEvent): void {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || chordKey(e).toLowerCase() !== 'c')
    return
  if (isTypingInField(e.target as HTMLElement | null)) return
  if (getSelection()?.isCollapsed !== false) e.preventDefault()
}

/**
 * Whether `e` switches the space from a field too: Alt with a digit of the top row, which types
 * nothing there. Not on macOS, where Option types a character, nor with the number pad, with which
 * Windows does. Nor in an open window: switching would close it, and drop what its field holds.
 */
function switchesSpaceWhileTyping(e: KeyboardEvent): boolean {
  return e.altKey && /^Digit\d$/.test(e.code) && !isMac() && !isOverlayOpen()
}

interface JournalShortcut {
  /** Shortcut id routed through `matchesShortcutBinding`. */
  readonly binding: string
  /** Runs the action against the current journal store snapshot. */
  readonly run: (state: ReturnType<typeof useJournalStore.getState>) => void
  /** Answers in the journal alone; the others open it. */
  readonly inJournal?: true
}

/**
 * Journal keyboard shortcuts. Same pattern as `KEY_RULES` in
 * `editor/use-block-keyboard.ts`: first match wins, keeps the dispatch
 * handler well under the cognitive-complexity budget.
 */
const JOURNAL_SHORTCUTS: ReadonlyArray<JournalShortcut> = [
  { binding: 'prevDayWeekMonth', run: (s) => s.step(-1), inJournal: true },
  { binding: 'nextDayWeekMonth', run: (s) => s.step(1), inJournal: true },
  { binding: 'goToToday', run: goToToday },
  { binding: 'journalDay', run: (s) => s.openMode('daily') },
  { binding: 'journalWeek', run: (s) => s.openMode('weekly') },
  { binding: 'journalMonth', run: (s) => s.openMode('monthly') },
  { binding: 'journalStream', run: (s) => s.openMode('stream') },
  { binding: 'journalAgenda', run: (s) => s.openMode('agenda') },
]

interface TabShortcut {
  /** Shortcut id routed through `matchesShortcutBinding`. */
  readonly binding: string
  /** Runs the action against the current tabs store snapshot. */
  readonly run: (state: ReturnType<typeof useTabsStore.getState>) => void
}

/**
 * Tab-management keyboard shortcuts. `previousTab` (Ctrl+Shift+Tab) is listed
 * before `nextTab` (Ctrl+Tab) because the Shift+Tab binding is strictly more
 * specific — without the ordering the nextTab matcher would fire first and
 * Shift+Tab would be misrouted once the user rebound one of them.
 *
 * Every action reads tabs through the per-space selectors
 * (passing the current `currentSpaceId`) so cycling/closing only sees the
 * tabs that belong to the active space.
 */
const TAB_SHORTCUTS: ReadonlyArray<TabShortcut> = [
  {
    binding: 'openInNewTab',
    run: openNewTab,
  },
  {
    binding: 'closeActiveTab',
    run: (state) => {
      const spaceId = useSpaceStore.getState().currentSpaceId
      const tabs = selectTabsForSpace(state, spaceId)
      const idx = selectActiveTabIndexForSpace(state, spaceId)
      const active = tabs[idx]
      // The bar shows no empty tab beside others, so closing it would close nothing in sight.
      if (tabs.length > 1 && active !== undefined && !holdsPage(active)) return
      state.closeTab(idx)
    },
  },
  {
    binding: 'reopenClosedTab',
    run: (state) => state.reopenClosedTab(),
  },
  {
    binding: 'previousTab',
    run: (state) => {
      const spaceId = useSpaceStore.getState().currentSpaceId
      const tabs = selectTabsForSpace(state, spaceId)
      const idx = selectActiveTabIndexForSpace(state, spaceId)
      if (tabs.length <= 1) return
      const prev = idx === 0 ? tabs.length - 1 : idx - 1
      state.switchTab(prev)
    },
  },
  {
    binding: 'nextTab',
    run: (state) => {
      const spaceId = useSpaceStore.getState().currentSpaceId
      const tabs = selectTabsForSpace(state, spaceId)
      const idx = selectActiveTabIndexForSpace(state, spaceId)
      if (tabs.length <= 1) return
      const next = (idx + 1) % tabs.length
      state.switchTab(next)
    },
  },
]

/** The tab `selectTab1` … `selectTab8` or `selectLastTab` names, or `null` for another chord. */
function selectedTabIndex(e: KeyboardEvent, tabCount: number): number | null {
  if (matchesShortcutBinding(e, 'selectLastTab')) return tabCount - 1
  for (let n = 1; n <= 8; n++) {
    if (matchesShortcutBinding(e, `selectTab${n}`)) return n - 1
  }
  return null
}

/** `selectTab1` … `selectTab8` / `selectLastTab` (Ctrl+1 … Ctrl+9): switch to that tab. */
function trySelectTab(e: KeyboardEvent, state: ReturnType<typeof useTabsStore.getState>): boolean {
  const tabs = selectTabsForSpace(state, useSpaceStore.getState().currentSpaceId)
  // The tab bar does not show an empty tab, so the count starts after it.
  const shown = tabs.filter(holdsPage)
  const index = selectedTabIndex(e, shown.length)
  if (index === null) return false
  e.preventDefault()
  leavePage()
  const target = shown[index]
  if (target) state.switchTab(tabs.indexOf(target))
  return true
}

/** The text selected in the page, for a search to start with; `undefined` when there is none. */
function selectedText(): string | undefined {
  const sel = typeof window !== 'undefined' ? window.getSelection?.() : null
  return (sel && !sel.isCollapsed && sel.toString().trim()) || undefined
}

/**
 * Open the in-page find toolbar from a global keyboard
 * shortcut. Captures the user's current text selection (if any) so it
 * seeds the toolbar query (browser/VSCode convention). When there's no
 * selection the store restores the previous query (locked-in Q3).
 *
 * Extracted from the global-shortcuts handler so the main `useEffect`
 * dispatcher stays within oxlint's eslint/complexity budget.
 */
function openInPageFindFromShortcut(t: (key: string) => UiCopy, replace = false): void {
  const find = useInPageFindStore.getState()
  find.open$(selectedText())
  if (replace) find.setReplaceOpen(true)
  announce(t('announce.findInPageOpened'))
}

// ---------------------------------------------------------------------------
// Global-shortcut actions
//
// Each `try*` helper checks its own binding and returns `true` when it
// consumed the event. Keeping the bodies out of the `useEffect` dispatcher
// is what keeps `handleGlobalShortcuts` within oxlint's eslint/complexity
// budget. They are module-level (no closure over component state) and read
// fresh store snapshots via `getState()`, so the dispatcher's only dep is `t`.
// ---------------------------------------------------------------------------

/**
 * `findInPage` (Ctrl+F by default) opens the in-page find toolbar;
 * `replaceInPage` (Ctrl+H) opens it with its replace row. Neither does from a dialog, which hides
 * the page they search. In a view that shows no page they go to its own search field, if it has one.
 */
function tryFindInPage(e: KeyboardEvent, t: (key: string) => UiCopy): boolean {
  const replace = matchesShortcutBinding(e, 'replaceInPage')
  if (!replace && !matchesShortcutBinding(e, 'findInPage')) return false
  e.preventDefault()
  const { activeElement } = document
  if (activeElement?.closest('[role="dialog"], [role="alertdialog"]') != null) return true
  if (useInPageFindStore.getState().container !== null) {
    openInPageFindFromShortcut(t, replace)
    return true
  }
  const field = document.querySelector<HTMLInputElement>('[data-slot="search-input"] input')
  field?.focus()
  field?.select()
  return true
}

/**
 * `focusSearch` (Ctrl+Shift+F by default) opens the global
 * find-in-files view, on the text selected in the page when there is any.
 *
 * The destination announcement is no longer inlined here; it was
 * the only one of the three `setView` routes (palette / sidebar /
 * shortcut) that announced itself. `useViewChangeAnnouncer` now covers
 * all three from a single `currentView` subscriber, so this handler only
 * has to change the view.
 */
function tryFocusSearch(e: KeyboardEvent): boolean {
  if (!matchesShortcutBinding(e, 'focusSearch')) return false
  e.preventDefault()
  const { currentView, setView } = useNavigationStore.getState()
  // One line, as the box is: words of two blocks would run together without their line break.
  const text = selectedText()?.replace(/\s+/g, ' ')
  if (text !== undefined && currentView !== 'search') retainText('search', text)
  leavePage()
  setView('search')
  return true
}

/**
 * `runLastCommand` (Cmd+. by default) re-runs the most
 * recent palette command without mounting the dialog. Falls back to opening
 * the palette in commands mode when no recent command exists yet (cold start)
 * or when the recent id no longer maps to a registered command (registry
 * change after an upgrade). Skipped when typing in a field so the editor's
 * TipTap `collapseExpand` chord on the same keys stays unaffected.
 */
function tryRunLastCommand(e: KeyboardEvent, t: (key: string) => UiCopy): boolean {
  // With blocks ticked the chord folds them (`use-ticked-block-keys.ts`).
  if (e.defaultPrevented || !matchesShortcutBinding(e, 'runLastCommand')) return false
  // Consume (no preventDefault) so the editor chord still fires while typing.
  if (isTypingInField(e.target as HTMLElement | null)) return true
  e.preventDefault()
  const lastId = getRecentCommands()[0]?.id
  const cmd = lastId != null ? getPaletteCommand(lastId) : undefined
  if (cmd != null && lastId != null) {
    addRecentCommand(lastId)
    cmd.run({
      // The palette isn't open — `onClose` is a no-op so run() doesn't try
      // to flip a closed dialog.
      onClose: () => {},
      // Escalation seeds the find-in-files view via the same store path the
      // palette uses; SearchPanel mounts and consumes `pendingViewQuery`.
      onEscalate: (q) => {
        useCommandPaletteStore.getState().setPendingViewQuery(q)
        useNavigationStore.getState().setView('search')
      },
    })
    announce(t('announce.ranLastCommand'))
    return true
  }
  // Fallback: open palette in commands mode so the user can pick a command
  // (which becomes the new "last" for next time).
  useCommandPaletteStore.getState().open$()
  useCommandPaletteStore.getState().setMode('commands')
  return true
}

/**
 * Cmd/Ctrl+K opens the quick-navigation palette, and closes it again. Context-aware: when
 * focus is inside a TipTap / ProseMirror surface it yields to the editor's own
 * Cmd+K link command by NOT calling preventDefault (VSCode does the same for
 * Cmd+P).
 */
function tryPaletteOpen(e: KeyboardEvent): boolean {
  if (!matchesShortcutBinding(e, 'paletteOpen')) return false
  // Yield to the editor's own Cmd+K handler; consume without preventDefault.
  if (isFocusInsideEditor(e.target as HTMLElement | null)) return true
  e.preventDefault()
  const palette = useCommandPaletteStore.getState()
  if (palette.open) closePalette()
  else palette.open$()
  return true
}

/**
 * Open the palette in `mode`, or switch the open palette to it. With `newTab`
 * the page picked or created there opens in a new tab. Its search puts pages before commands.
 */
function openPaletteIn(mode: PaletteMode, { newTab = false } = {}): void {
  const palette = useCommandPaletteStore.getState()
  if (!palette.open) palette.open$()
  useCommandPaletteStore.setState({ newTab, pagesFirst: mode === 'search' })
  useCommandPaletteStore.getState().setMode(mode)
}

/** The palette's page search, whose pick opens in a new tab. */
export function openNewTab(): void {
  openPaletteIn('search', { newTab: true })
}

/**
 * `quickSwitcher` (Ctrl+O) opens the palette's page search, `commandPalette`
 * (Ctrl+P) its commands. Unlike `paletteOpen` they act inside the editor too,
 * and `Ctrl+P` must not reach the WebView's print.
 */
function tryPaletteMode(e: KeyboardEvent): boolean {
  let mode: PaletteMode
  if (matchesShortcutBinding(e, 'quickSwitcher')) mode = 'search'
  else if (matchesShortcutBinding(e, 'commandPalette')) mode = 'commands'
  else return false
  e.preventDefault()
  openPaletteIn(mode)
  return true
}

/** `navigateBack` / `navigateForward` (Ctrl+Alt+←/→) — the header's Back / Forward. */
function tryHistoryNav(e: KeyboardEvent): boolean {
  let step: () => void
  if (matchesShortcutBinding(e, 'navigateBack')) step = navigateBack
  else if (matchesShortcutBinding(e, 'navigateForward')) step = navigateForward
  else return false
  e.preventDefault()
  leavePage()
  step()
  return true
}

/** `MouseEvent.button` of the mouse's back and forward buttons. */
const MOUSE_BACK = 3
const MOUSE_FORWARD = 4

/** `createNewPage` — open the New page dialog (#5637). */
function tryCreateNewPage(e: KeyboardEvent): boolean {
  if (!matchesShortcutBinding(e, 'createNewPage')) return false
  e.preventDefault()
  closePalette()
  openNewPageDialog()
  return true
}

/** Marks or a recording that nothing has saved, which ending the app would lose. */
const UNSAVED_DIALOG_SELECTOR = '[role="dialog"][data-unsaved]'

/**
 * `quitApp` — end the app, over a window and while typing too. Its key gives way to another
 * shortcut the user set it for, which may be older than *Quit* having one.
 */
function tryQuit(e: KeyboardEvent): boolean {
  if (!matchesShortcutBinding(e, 'quitApp')) return false
  const isTaken = getCurrentShortcuts().some(
    ({ id, isCustom }) => isCustom && id !== 'quitApp' && matchesShortcutBinding(e, id),
  )
  if (isTaken) return false
  e.preventDefault()
  if (document.querySelector(UNSAVED_DIALOG_SELECTOR) === null) quitApp()
  return true
}

/**
 * `interfaceZoomIn` / `interfaceZoomOut` / `interfaceZoomReset` (Ctrl+= / Ctrl+-
 * / Ctrl+0) step the interface zoom. They fire while typing too, as a
 * browser's zoom keys do.
 */
function tryInterfaceZoom(e: KeyboardEvent): boolean {
  // The zoom is a desktop's.
  if (isMobilePlatform()) return false
  let direction: 1 | -1 | 0
  if (matchesShortcutBinding(e, 'interfaceZoomIn')) direction = 1
  else if (matchesShortcutBinding(e, 'interfaceZoomOut')) direction = -1
  else if (matchesShortcutBinding(e, 'interfaceZoomReset')) direction = 0
  else return false
  e.preventDefault()
  changeInterfaceZoom(direction)
  sayInterfaceZoom()
  return true
}

/**
 * Keep the zoom keys from a phone's web view, which enlarges the page past the screen on those
 * the page leaves to it. They are its own, whatever `interfaceZoomIn` is bound to.
 */
function dropWebViewZoom(e: KeyboardEvent): void {
  if (!isMobilePlatform()) return
  const zooms = e.ctrlKey ? /^[=+-]$/ : /^Zoom(In|Out)$/
  if (zooms.test(e.key)) e.preventDefault()
}

/** `nextPart` / `previousPart` (F6 / Shift+F6). A canvas takes F6 for its toolbar. */
function tryFocusPart(e: KeyboardEvent): boolean {
  if (e.defaultPrevented) return false
  const back = matchesShortcutBinding(e, 'previousPart')
  if (!back && !matchesShortcutBinding(e, 'nextPart')) return false
  e.preventDefault()
  focusPart(back ? -1 : 1)
  return true
}

/** `toggleFocusMode` (F11) — while typing too, and in a field. */
function tryFocusMode(e: KeyboardEvent): boolean {
  if (!matchesShortcutBinding(e, 'toggleFocusMode')) return false
  e.preventDefault()
  closePalette()
  window.dispatchEvent(new CustomEvent(TOGGLE_FOCUS_MODE_EVENT))
  return true
}

/**
 * Escape in Focus mode: it closes what is open, else it leaves. `true` once it is dealt with; an
 * open popup is left to `CLOSE_ALL_OVERLAYS_EVENT`.
 */
function tryLeaveFocusMode(e: KeyboardEvent, leave: () => void): boolean {
  // Something nearer took the key: a block, a selection, a zoom, a menu.
  if (e.defaultPrevented) return true
  if (isPopupOpen()) return false
  e.preventDefault()
  const find = useInPageFindStore.getState()
  if (find.open) find.close()
  else leave()
  return true
}

/** `openSettings` (Ctrl+,) — while typing too. */
function tryOpenSettings(e: KeyboardEvent): boolean {
  if (!matchesShortcutBinding(e, 'openSettings')) return false
  e.preventDefault()
  leavePage()
  useNavigationStore.getState().setView('settings')
  return true
}

const PALETTE_CHORDS = ['paletteOpen', 'quickSwitcher', 'commandPalette']

/** The shortcuts below whose keys may do something in the WebView. */
const APP_CHORDS = [
  'findInPage',
  'replaceInPage',
  'focusSearch',
  ...PALETTE_CHORDS,
  'navigateBack',
  'navigateForward',
  'toggleFocusMode',
  'createNewPage',
  'openSettings',
  ...TAB_SHORTCUTS.map((shortcut) => shortcut.binding),
]

/** A question, or a dialog holding marks or a recording that leaving the page would lose. */
const HOLDS_PAGE_SELECTOR = `[data-slot="alert-dialog-overlay"][data-state="open"], ${UNSAVED_DIALOG_SELECTOR}`

/** Whether `e` opens the palette, which shows over any window but one that holds the page. */
function opensPaletteOverWindow(e: KeyboardEvent): boolean {
  return (
    PALETTE_CHORDS.some((id) => matchesShortcutBinding(e, id)) &&
    document.querySelector(HOLDS_PAGE_SELECTOR) === null
  )
}

/** Keep an app shortcut from the WebView where the app does nothing with it: `Ctrl+P` prints. */
function dropAppChord(e: KeyboardEvent): void {
  if (APP_CHORDS.some((id) => matchesShortcutBinding(e, id))) e.preventDefault()
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export interface UseAppKeyboardShortcutsParams {
  /** i18next translator. Single-key calls only inside this hook. */
  readonly t: (key: string) => UiCopy
  /** Suppresses the tab-management shortcuts on a touch phone (hidden TabBar). */
  readonly isTouchPhone: boolean
}

export function useAppKeyboardShortcuts({ t, isTouchPhone }: UseAppKeyboardShortcutsParams): void {
  const focusMode = useFocusMode()
  // Reads Focus mode at the press: Escape may follow F11 at once.
  const escapesFocusMode = useEffectEvent(
    (e: KeyboardEvent) => focusMode.on && tryLeaveFocusMode(e, focusMode.leave),
  )
  // ── Journal navigation shortcuts (Alt+Arrow, Alt+T, Alt+D …) ───────
  // Uses keyboard-config matchers so users can rebind these.
  // Dispatches through JOURNAL_SHORTCUTS so the handler stays well under
  // The cognitive-complexity budget.
  useEffect(() => {
    function handleJournalNav(e: KeyboardEvent) {
      // Ignore auto-repeat so holding Alt+Arrow doesn't spam
      // setCurrentDate / SR announcements.
      if (e.repeat || isPageCovered()) return
      if (isTypingInField(e.target as HTMLElement | null)) return

      const shortcut = JOURNAL_SHORTCUTS.find((s) => matchesShortcutBinding(e, s.binding))
      if (!shortcut) return
      const { currentView, setView } = useNavigationStore.getState()
      if (shortcut.inJournal && currentView !== 'journal') return

      e.preventDefault()
      shortcut.run(useJournalStore.getState())
      setView('journal')
    }
    document.addEventListener('keydown', handleJournalNav)
    return () => document.removeEventListener('keydown', handleJournalNav)
  }, [])

  // ── Global shortcuts (findInPage, focusSearch, runLastCommand, paletteOpen,
  //    quickSwitcher, commandPalette, Back / Forward, interface zoom, Focus mode,
  //    openSettings, createNewPage, quitApp) ──
  // All go through matchesShortcutBinding so rebinding in Settings takes
  // Effect. Each shortcut's action lives in a module-level `try*`
  // helper that returns true once it consumes the event, keeping this
  // Dispatcher within oxlint's eslint/complexity budget.
  useEffect(() => {
    function handleGlobalShortcuts(e: KeyboardEvent) {
      dropEmptyCopy(e)
      // Ignore auto-repeat so holding the shortcut doesn't
      // re-fire view changes / new-page creation on every keypress.
      if (e.repeat) return
      if (tryInterfaceZoom(e) || tryQuit(e)) return
      if (isPageCovered() && !opensPaletteOverWindow(e)) {
        dropAppChord(e)
        return
      }
      if (tryFindInPage(e, t)) return
      if (tryFocusSearch(e)) return
      if (tryRunLastCommand(e, t)) return
      if (tryPaletteOpen(e)) return
      if (tryPaletteMode(e)) return
      if (tryHistoryNav(e)) return
      if (tryFocusMode(e)) return
      if (tryFocusPart(e)) return
      if (tryOpenSettings(e)) return
      tryCreateNewPage(e)
    }
    // Captured: a menu or a filter that keeps its keys to itself would let these through.
    window.addEventListener('keydown', dropWebViewZoom, true)
    window.addEventListener('keydown', handleGlobalShortcuts)
    return () => {
      window.removeEventListener('keydown', dropWebViewZoom, true)
      window.removeEventListener('keydown', handleGlobalShortcuts)
    }
  }, [t])

  // ── digit hotkeys for instant space switching (`Alt+1` … `Alt+9`) ──
  // Jump to the Nth entry of `availableSpaces`, which the backend serves
  // alphabetical by name. Out-of-range digits are silent no-ops.
  useEffect(() => {
    function handleSpaceShortcuts(e: KeyboardEvent) {
      // Ignore auto-repeat so holding the chord doesn't
      // re-fire the space-switch on every frame.
      if (e.repeat || isPageCovered()) return
      if (isTypingInField(e.target as HTMLElement | null) && !switchesSpaceWhileTyping(e)) return
      for (let n = 1; n <= 9; n++) {
        if (!matchesShortcutBinding(e, `switchSpace${n}`)) continue
        e.preventDefault()
        // `availableSpaces` is server-truth alphabetical
        // by name. Out-of-range index is a deliberate silent no-op
        // (`Alt+5` with three spaces does nothing, no toast, no error).
        const { availableSpaces, currentSpaceId, setCurrentSpace } = useSpaceStore.getState()
        const target = availableSpaces[n - 1]
        if (target == null) return
        if (target.id === currentSpaceId) return
        leaveUnsavedField()
        setCurrentSpace(target.id)
        return
      }
    }
    window.addEventListener('keydown', handleSpaceShortcuts)
    return () => window.removeEventListener('keydown', handleSpaceShortcuts)
  }, [])

  // ── The mouse's back / forward buttons step Back / Forward ──
  // On mouseup, where preventing the default also keeps the WebView from
  // navigating its own history.
  useEffect(() => {
    function handleMouseHistoryNav(e: MouseEvent) {
      if (e.button !== MOUSE_BACK && e.button !== MOUSE_FORWARD) return
      e.preventDefault()
      if (isPageCovered()) return
      leavePage()
      if (e.button === MOUSE_BACK) navigateBack()
      else navigateForward()
    }
    window.addEventListener('mouseup', handleMouseHistoryNav)
    return () => window.removeEventListener('mouseup', handleMouseHistoryNav)
  }, [])

  // ── Global "close all overlays" shortcut (Escape by default) ────────
  // Dispatch a plain DOM CustomEvent on `window` so any top-level
  // overlay (KeyboardShortcuts sheet, WelcomeModal, future non-Radix
  // popovers) can listen and close itself. The shortcut is rebindable
  // through Settings — we route via `matchesShortcutBinding` rather than
  // hardcoding `e.key === 'Escape'`. Deliberately skipped when focus is
  // inside the block editor or an input/textarea so the key keeps its
  // native semantics there (blur, cancel suggestion, etc.).
  useEffect(() => {
    function handleCloseOverlays(e: KeyboardEvent) {
      // Ignore auto-repeat so holding Escape doesn't dispatch the event on every
      // keypress, and a press that has closed something already (a list in the drawer).
      if (e.repeat || e.defaultPrevented) return
      if (!matchesShortcutBinding(e, 'closeOverlays')) return
      if (isTypingInField(e.target as HTMLElement | null)) return
      if (escapesFocusMode(e)) return
      e.preventDefault()
      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))
    }
    window.addEventListener('keydown', handleCloseOverlays)
    return () => window.removeEventListener('keydown', handleCloseOverlays)
  }, [])

  // ── Tab shortcuts (openInNewTab, closeActiveTab, reopenClosedTab, nextTab,
  //    previousTab, selectTab1 … selectTab8, selectLastTab) ──
  // Routed through matchesShortcutBinding so users can rebind.
  // Dispatches through TAB_SHORTCUTS so the handler stays well under the
  // Cognitive-complexity budget.
  //
  // The TabBar is now shell-wide on desktop, so these shortcuts fire
  // from any view (not just page-editor). We still short-circuit on mobile
  // because the TabBar itself is hidden there and the shortcuts have no
  // meaningful UI affordance.
  useEffect(() => {
    function handleTabShortcuts(e: KeyboardEvent) {
      // Ignore auto-repeat so holding the tab-cycle shortcut
      // doesn't spin through every tab on each frame.
      if (e.repeat || isPageCovered()) return
      if (isTouchPhone) return
      const state = useTabsStore.getState()

      if (trySelectTab(e, state)) return

      const shortcut = TAB_SHORTCUTS.find((s) => matchesShortcutBinding(e, s.binding))
      if (!shortcut) return

      e.preventDefault()
      // The key that opens the palette for a new tab switches an open one to that.
      if (shortcut.binding === 'openInNewTab') leaveUnsavedField()
      else leavePage()
      shortcut.run(state)
    }
    window.addEventListener('keydown', handleTabShortcuts)
    return () => window.removeEventListener('keydown', handleTabShortcuts)
  }, [isTouchPhone, t])
}
