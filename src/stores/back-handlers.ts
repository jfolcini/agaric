/**
 * Built-in Android back-chain steps: overlay-close and in-app
 * navigation. Registered by `useAndroidBackButton` at
 * `BACK_PRIORITY_OVERLAY` / `BACK_PRIORITY_NAVIGATION`; the middle band
 * (`BACK_PRIORITY_ZOOM`) is registered dynamically by `useBlockZoom`
 * while a BlockTree is zoomed, by `BlockTree` and `BatchActionToolbar`
 * while blocks or rows are selected, by `GraphView` while a node is, and by
 * `SettingsView` while a phone shows a Settings section.
 */

import { isSuggestionPopupVisible } from '@/editor/use-block-keyboard'
import { leaveUnsavedField } from '@/lib/unsaved-field'
import { useNavigationStore } from '@/stores/navigation'
import { canNavigateBack, navigateBack, recordNextAsReplace } from '@/stores/navigation-history'
import { exitViewForTab, useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

/**
 * Open overlays that swallow a back press. Interactive roles only:
 * `data-state="open"` alone also matches collapsibles and tooltips. A dialog or
 * menu counts unless it says it is closing, because the hand-rolled ones (the
 * property popup, the block menu) are mounted only while open and carry no
 * `data-state`. A listbox must say it is open: the graph and
 * the search results are listboxes and no overlay.
 */
const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"]:not([data-state="closed"])',
  '[role="alertdialog"]:not([data-state="closed"])',
  '[role="menu"]:not([data-state="closed"])',
  '[role="listbox"][data-state="open"]',
].join(', ')

/**
 * Whether a dialog, menu or list is open over the view. One inside a popover
 * goes with it, so it is not while the popover's closing animation plays.
 */
export function isOverlayOpen(): boolean {
  return [...document.querySelectorAll(OPEN_OVERLAY_SELECTOR)].some(
    (overlay) => overlay.closest('[role="dialog"][data-state="closed"]') === null,
  )
}

/**
 * Whether a dialog or a sheet covers the page, so that a shortcut of the app would change what is
 * under it. The command palette's own does not count: its shortcuts switch it, and it leaves the
 * page.
 */
export function isPageCovered(): boolean {
  const covers = document.querySelectorAll('[data-slot$="-overlay"][data-state="open"]').length
  return covers > (useCommandPaletteStore.getState().open ? 1 : 0)
}

/**
 * Step 1 — overlay close: with an overlay open, dispatch a synthetic Escape
 * `keydown` on the focused element and consume the press, reusing the desktop
 * dismiss paths: Radix closes its topmost layer, React `onKeyDown` handlers
 * run, and `useAppKeyboardShortcuts` closes non-Radix overlays. Dispatched on
 * `activeElement`, not `document.body`, because React delegates events at
 * root and portal containers, which an event on body never reaches; inner
 * handlers such as the palette's action menu would miss it and Back would do
 * nothing.
 *
 * A field with an unsaved change is left first, which saves it: its Escape
 * would drop the text, and Back has no such meaning.
 */
export function overlayBackHandler(): boolean {
  if (typeof document === 'undefined') return false
  leaveUnsavedField()
  if (!isOverlayOpen() && !isSuggestionPopupVisible()) return false
  const target = document.activeElement ?? document.body
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  )
  return true
}

/**
 * Step 3 — in-app navigation. Walks the header's Back history first, so the
 * gesture and the ← button agree. With no history (a fresh launch) it
 * collapses toward the start destination: in the page editor, pop the tab's
 * stack (`goBack`), or with an empty stack go to `exitViewForTab`, the rule
 * `goBack` uses; from any other view go to `journal`; on `journal`,
 * decline so the app exits. A fallback step replaces its history entry rather
 * than pushing one, and the exit view is never the editor, so the chain ends.
 */
export function navigationBackHandler(): boolean {
  if (canNavigateBack()) {
    navigateBack()
    return true
  }
  const nav = useNavigationStore.getState()
  if (nav.currentView === 'journal') return false
  recordNextAsReplace()
  if (nav.currentView === 'page-editor') {
    const tabsState = useTabsStore.getState()
    const activeTab = tabsState.tabs[tabsState.activeTabIndex]
    const pageStack = activeTab?.pageStack ?? []
    if (pageStack.length > 0) {
      tabsState.goBack()
      return true
    }
    nav.setView(exitViewForTab(activeTab))
    return true
  }
  nav.setView('journal')
  return true
}
