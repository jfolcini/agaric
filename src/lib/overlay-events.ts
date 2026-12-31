/**
 * Global "close all overlays" DOM event.
 *
 * Dispatched on `window` when the user presses the `closeOverlays` shortcut
 * (Escape by default; rebindable via keyboard-config). Any top-level overlay
 * component that is NOT managed by Radix (or any component that wants a
 * second dismiss path in addition to Radix's built-in Escape trap) can
 * listen for this event and close itself.
 *
 * This is a plain `CustomEvent` on `window` — no Zustand store, no React
 * Context — because the feature is a one-shot signal with no state, and we
 * want every subscriber (including detached overlays created via portals
 * outside the React tree) to react without any wiring.
 *
 *.
 */
export const CLOSE_ALL_OVERLAYS_EVENT = 'agaric:closeAllOverlays'

/**
 * A suggestion list, dialog, menu, popover or link preview that takes Escape before the view does. The block
 * menu is there only while open and has no `data-state`; nor has a peek, which counts while the
 * keyboard opened it and it holds the focus (`data-editor-portal`).
 */
const OPEN_POPUP_SELECTOR = [
  '.suggestion-popup',
  '[role="dialog"][data-state="open"]',
  '[role="dialog"][data-editor-portal]:not([data-state])',
  '[role="menu"]:not([data-state="closed"])',
  '[data-radix-popper-content-wrapper]',
  '[role="tooltip"]',
].join(', ')

export function isPopupOpen(): boolean {
  return document.querySelector(OPEN_POPUP_SELECTOR) !== null
}

/**
 * Open overlays that swallow a back press, and keep the focus from an editor that comes late. Interactive roles only:
 * `data-state="open"` alone also matches collapsibles and tooltips. A dialog or
 * menu counts unless it says it is closing, because the hand-rolled ones (the
 * property popup, the block menu) are mounted only while open and carry no
 * `data-state`. A listbox must say it is open: the graph and
 * the search results are listboxes and no overlay.
 */
export const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"]:not([data-state="closed"])',
  '[role="alertdialog"]:not([data-state="closed"])',
  '[role="menu"]:not([data-state="closed"])',
  '[role="listbox"][data-state="open"]',
].join(', ')

/** How many dialogs and sheets are open over the page. */
export function openWindowCount(): number {
  return document.querySelectorAll('[data-slot$="-overlay"][data-state="open"]').length
}

/**
 * Global "show keyboard shortcuts" DOM event.
 *
 * Dispatched on `window` to open the keyboard-shortcuts reference sheet from
 * surfaces that can't reach the dialog state directly. The `?` keydown listener
 * in `useAppDialogs` deliberately ignores `?` while an editor is focused (so a
 * literal `?` is typed during outlining); this event is the editor-agnostic
 * path — the command palette's "Keyboard shortcuts" entry dispatches it so the
 * cheatsheet stays reachable whether or not an editor is focused.
 *
 * Same one-shot-signal rationale as `CLOSE_ALL_OVERLAYS_EVENT`: a plain
 * `CustomEvent` on `window`, no store / context, so the always-mounted
 * dialog-state owner (`useAppDialogs`) can react from anywhere.
 */
export const SHOW_SHORTCUTS_EVENT = 'agaric:showShortcuts'

/**
 * Global "toggle sidebar" DOM event.
 *
 * Dispatched on `window` to flip the sidebar open/closed from surfaces that
 * can't reach `toggleSidebar()` directly — sidebar open/closed state lives in
 * `SidebarProvider`'s local React context (`use-sidebar-state.ts`), not a
 * Zustand store, so it isn't reachable from the palette command registry
 * (`palette-commands.ts`, a plain module outside the React tree). The
 * `toggleSidebar` keyboard shortcut (Cmd/Ctrl+B) is bound at `window` level
 * in `use-sidebar-keyboard.ts`, which is the natural place to also listen for
 * this event (the command palette's "Toggle sidebar" entry).
 *
 * Same one-shot-signal rationale as `CLOSE_ALL_OVERLAYS_EVENT` /
 * `SHOW_SHORTCUTS_EVENT`: a plain `CustomEvent` on `window`, no store /
 * context threading required.
 */
export const TOGGLE_SIDEBAR_EVENT = 'agaric:toggleSidebar'

/**
 * Global "open the New page dialog" DOM event; `detail` is the title to
 * pre-fill, and whether the page opens in a new tab. Every new-page entry point (sidebar button, `createNewPage`
 * chord, palette command and no-match row, the Pages view) dispatches it, and the
 * always-mounted dialog-state owner (`useAppDialogs`) opens the one dialog.
 * Same one-shot-signal rationale as `SHOW_SHORTCUTS_EVENT`.
 */
export const OPEN_NEW_PAGE_DIALOG_EVENT = 'agaric:openNewPageDialog'

export interface NewPageRequest {
  title: string
  newTab: boolean
}

export function openNewPageDialog(title = '', { newTab = false } = {}): void {
  window.dispatchEvent(
    new CustomEvent<NewPageRequest>(OPEN_NEW_PAGE_DIALOG_EVENT, { detail: { title, newTab } }),
  )
}

/**
 * Global "open Quick Capture" DOM event; `detail` is text for the field, from an
 * `agaric://capture?text=…` link. `useAppDialogs` opens the dialog.
 */
export const OPEN_QUICK_CAPTURE_EVENT = 'agaric:openQuickCapture'

export function openQuickCapture(text: string): void {
  window.dispatchEvent(new CustomEvent<string>(OPEN_QUICK_CAPTURE_EVENT, { detail: text }))
}

/**
 * Global "open the New meeting dialog" DOM event, sent by the palette's
 * *New meeting*. The meeting is linked from that day's journal.
 * `useAppDialogs` opens the dialog.
 */
export const OPEN_NEW_MEETING_DIALOG_EVENT = 'agaric:openNewMeetingDialog'

export function openNewMeetingDialog(): void {
  window.dispatchEvent(new CustomEvent(OPEN_NEW_MEETING_DIALOG_EVENT))
}

/**
 * Global "switch the page on screen between blocks and page mode" DOM event:
 * the command palette's entry for `togglePageMode`. The page on screen
 * (`useEditModeShortcut`) listens.
 */
export const TOGGLE_PAGE_MODE_EVENT = 'agaric:togglePageMode'

/** Fold (`true`) or unfold (`false`) every heading of a page. */
export interface FoldHeadingsRequest {
  pageId: string
  fold: boolean
}

/** The page menu's and the palette's *Collapse all headings* and *Expand all headings*: what shows the page's text answers it. */
export const FOLD_HEADINGS_EVENT = 'agaric:foldHeadings'

export function foldHeadings(pageId: string, fold: boolean): void {
  window.dispatchEvent(
    new CustomEvent<FoldHeadingsRequest>(FOLD_HEADINGS_EVENT, { detail: { pageId, fold } }),
  )
}

/** Turns Focus mode on or off: its key and the command palette send it, `FocusModeProvider` answers. */
export const TOGGLE_FOCUS_MODE_EVENT = 'agaric:toggleFocusMode'

/** The command palette's *Sync now*: `App` answers it as it does the sidebar's Sync row. */
export const SYNC_NOW_EVENT = 'agaric:syncNow'

/** What the command palette asks of the page on screen; `PageHeader` answers as its menu does. */
export type PageAction =
  | 'rename'
  | 'add-alias'
  | 'add-tag'
  | 'properties'
  | 'set-icon'
  | 'outline'
  | 'fold-headings'
  | 'unfold-headings'
  | 'history'
  | 'copy-app-link'
  | 'save-markdown'
  | 'print'
  | 'move'
  | 'delete'

export const PAGE_ACTION_EVENT = 'agaric:pageAction'

/** `spaceId` is where to `move` the page. */
export function requestPageAction(action: PageAction, spaceId = ''): void {
  window.dispatchEvent(
    new CustomEvent<{ action: PageAction; spaceId: string }>(PAGE_ACTION_EVENT, {
      detail: { action, spaceId },
    }),
  )
}
