/**
 * useUndoShortcuts — global keyboard shortcuts for undo/redo.
 *
 * Registers Ctrl+Z (undo) and Ctrl+Y / Ctrl+Shift+Z (redo) on the document,
 * acting while the focus is NOT inside a contentEditable, input, or textarea
 * element.
 *
 * Inside a focused block the two stacks are chained, not separate:
 * the editor's own history takes the press while it can undo (redo); once it
 * cannot, `useBlockPageHistory` flushes the block and runs `performPageUndo` /
 * `performPageRedo` for the tree's page (in the journal, the block's day),
 * then puts the caret back. This listener never acts while a block is focused.
 *
 * Outside a block the shortcuts act on `historyPageId()`: they take back, or
 * redo, the newest change made since the view on screen came up, whichever page
 * it was written on.
 */

import { useEffect } from 'react'

import { invalidateDerivedCaches } from '@/hooks/derived-caches'
import { isNotFound, unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { t as translate } from '@/lib/i18n'
import { blockFindText } from '@/lib/in-page-find/block-text'
import { isEditableTarget, matchesShortcutBinding } from '@/lib/keyboard-config'
import { lastInteractedTree } from '@/lib/last-interacted-tree'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { scrollParentY } from '@/lib/scroll-parent'
import { clampText } from '@/lib/text-utils'
import { useBlockStore } from '@/stores/blocks'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { periodStart } from '@/stores/navigation-history'
import { forEachLivePageStoreGroup, getPageStore } from '@/stores/page-blocks'
import { refreshTitles, renamePage } from '@/stores/page-rename'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import {
  type HistoryStep,
  latestUndoEntry,
  newestInView,
  NOTHING_LEFT,
  useUndoStore,
} from '@/stores/undo'
import { allUndoHolds } from '@/stores/undo-holds'

/**
 * Reload block store and refresh page title in nav store after undo/redo.
 *
 * `spaceId` is threaded in, not read here: by the time this runs the
 * undo/redo IPC has already awaited, and `load()` and `getBlock` await again
 * below, so a read taken here would be a fresh emit-time read of a value the
 * user may have changed in between. Callers capture it in the tick the
 * user's undo/redo gesture is handled. See `@/stores/page-rename`.
 *
 * Undoing a delete puts its pages back, so the `[[` picker's name
 * caches, which the delete evicted, are dropped here.
 *
 * Why a blanket invalidation and not a targeted re-add: the undo store is
 * ref-addressed and names only the block an op was on, not WHICH pages (if any)
 * came back: a delete cascades to nested pages nobody named. An EMPTY cache means "not fetched for this space yet", so re-adding the one id
 * we could name would latch a partial list as the whole space. Drop both
 * caches and let the next picker read re-fetch. Unconditional on purpose —
 * `invalidated` needs no space to compare against (see the name-change-bus
 * docblock), and every caller has already checked that an op was really
 * reversed (`if (!result) return`), so a no-op Ctrl+Z costs nothing here.
 *
 * It runs BEFORE the title-refresh `try` below, not inside it: the cache drop
 * is a correctness obligation of the undo, while the `getBlock` title refresh
 * is documented best-effort and logs its own failures. Ordering it after
 * would silently make the obligation conditional on that best-effort IPC.
 *
 * An undo emits no `block:properties-changed`, and the page store's
 * reload excludes the page root, so the header's property table and template
 * flags learn of a reverted page property only through the property counter.
 *
 * The name caches, the property counter and every other derived cache
 * are dropped together by `invalidateDerivedCaches`, as after a sync.
 */
export async function refreshAfterUndoRedo(pageId: string, spaceId: string | null): Promise<void> {
  // Every mounted page, not `pageId`'s alone: what came back may have been moved
  // to or from another one (*Move to page…*), and an undo names no pages.
  const loads: Promise<void>[] = []
  forEachLivePageStoreGroup((_, stores) => {
    for (const store of stores) loads.push(store.getState().load())
  })
  await Promise.all(loads)
  invalidateDerivedCaches()
  const { markDeleted, refreshDeleted } = useResolveStore.getState()
  // A page deleted with others under it: the chips to all of them are live again.
  void refreshDeleted(spaceId)
  try {
    const pageBlock = unwrap(await commands.getBlock(pageId))
    if (pageBlock.content) {
      // One fan-out to every store that holds a title copy (tabs +
      // recents + resolve); see `@/stores/page-rename`.
      renamePage(pageId, pageBlock.content, spaceId)
    }
  } catch (err) {
    // The page's own delete was redone.
    if (isNotFound(err)) return markDeleted(spaceId, [pageId])
    logger.warn('useUndoShortcuts', 'Failed to refresh page title after undo/redo', { pageId }, err)
  }
}

/**
 * Convert a backend op_type string (snake_case, e.g. `create_block`) into the
 * camelCase form used in i18n keys (e.g. `createBlock`). Required because the
 * i18n key schema allows only `namespace.name` alphanumerics.
 */
function snakeToCamel(s: string): string {
  return s.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase())
}

let dismissMessage = (): void => {}

/**
 * The one message of page undo and redo: each press replaces the last one's, and
 * it goes once `stands` no longer holds.
 */
function showMessage(
  message: string,
  label: string,
  onClick: () => void,
  stands: () => boolean,
): void {
  dismissMessage()
  // A toast of its own: one updated in place keeps its spot behind newer toasts and
  // what is left of its time, and goes with the old one if that is on its way out.
  const stopWatching = useUndoStore.subscribe(() => {
    if (!stands()) dismissMessage()
  })
  const id = notify(message, {
    duration: 5000,
    action: { label, onClick },
    onAutoClose: stopWatching,
    onDismiss: stopWatching,
  })
  dismissMessage = () => {
    stopWatching()
    notify.dismiss(id)
  }
}

/** Every change of this visit is undone: say so, and offer the page's older ones. */
function notifyNothingLeft(pageId: string): void {
  const openHistory = () => {
    const navigation = useNavigationStore.getState()
    const title = useResolveStore.getState().resolveTitle(pageId)
    navigation.setPendingHistoryPage({ id: pageId, title })
    navigation.setView('history')
  }
  showMessage(
    translate('undo.nothingLeft'),
    translate('undo.openHistory'),
    openHistory,
    () => !useUndoStore.getState().pages.get(pageId)?.undoStack.length,
  )
}

type Direction = 'undo' | 'redo'

/** The step whose IPC is out, however it was asked for. */
let stepRunning: Promise<void> | null = null

let presses = 0
/** The newest press that found nothing left and said so; one before it that finishes later says nothing. */
let nothingLeftPress = 0

/** What the message's button would take: the newest step to redo after an undo, and the reverse. */
function buttonTarget(pageId: string, direction: Direction): unknown {
  if (direction === 'redo') return latestUndoEntry(pageId)
  return useUndoStore.getState().pages.get(pageId)?.redoStack[0]
}

const blocksOf = (pageId: string) => getPageStore(pageId)?.getState().blocksById

/** `what` names the step, and `text`, the block's, tells which block it was. */
function stepMessage(step: HistoryStep, direction: Direction, text: string): string {
  if (step.name === undefined && step.changeCount > 1) {
    return translate(`${direction}.changes`, { count: step.changeCount })
  }
  const what = translate(`${direction}.op.${step.name ?? snakeToCamel(step.changeType)}`, {
    defaultValue: translate(direction === 'undo' ? 'undo.undoneMessage' : 'undo.redoneMessage'),
  })
  // A step on several blocks is named by none of them.
  return text === '' || step.blockIds.length > 1 ? what : translate('undo.named', { what, text })
}

/** The title of `pageId`, shortened to fit a message; none while it is not known. */
function pageTitle(pageId: string): string {
  const { isResolved, resolveTitle } = useResolveStore.getState()
  return isResolved(pageId) ? clampText(resolveTitle(pageId), 40) : ''
}

/** The text of the step's block where it is on none of the page's stores: a task ticked in a list. */
async function textElsewhere([id]: string[]): Promise<string> {
  if (id === undefined) return ''
  try {
    return shownText(unwrap(await commands.getBlock(id)).content ?? '')
  } catch (err) {
    logger.warn('useUndoShortcuts', 'no text to name the undone change by', { id }, err)
    return ''
  }
}

/** The first line a block shows, as it reads on screen, shortened to fit a message, or to `max`. */
export function shownText(content: string, max = 40): string {
  const { resolveTitle } = useResolveStore.getState()
  const lines = content.split('\n').map((line) => blockFindText(line, resolveTitle).trim())
  return clampText(lines.find((line) => line !== '') ?? '', max)
}

/** Scroll to what a step changed when none of it is on the screen. */
function revealChange(blockIds: readonly string[]): void {
  const reveal = () => {
    const rows = blockIds.flatMap(
      (id) =>
        document.querySelector<HTMLElement>(
          `li[data-block-id="${id}"], [data-page-block-id="${id}"]`,
        ) ?? [],
    )
    const seen = rows.some((row) => {
      const view = scrollParentY(row)?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight }
      const { top, bottom } = row.getBoundingClientRect()
      return bottom > view.top && top < view.bottom
    })
    if (!seen) rows[0]?.scrollIntoView({ block: 'center' })
  }
  // Past the frame in which an editor put back on its block scrolls to its caret.
  requestAnimationFrame(() => requestAnimationFrame(reveal))
}

/**
 * Run one page undo or redo, reload what it changed, and say what it did with a
 * button for the way back. The message goes once that button would do something
 * else: the page was left, or changed again.
 */
async function runStep(pageId: string, direction: Direction): Promise<boolean> {
  // Every route into here (the shortcuts, the page menu, a toast's Undo)
  // reaches this line synchronously from the user's gesture, so this is the last
  // point before the first `await` and the space the user decided to undo IN.
  // See `@/stores/page-rename`.
  const spaceId = useSpaceStore.getState().currentSpaceId
  const press = ++presses
  const before = blocksOf(pageId)
  const titleBefore = pageTitle(pageId)
  const stepped = useUndoStore.getState()[direction](pageId)
  const settle = () => {
    if (stepRunning === running) stepRunning = null
  }
  const running = stepped.then(settle, settle)
  stepRunning = running
  const step = await stepped
  if (step === NOTHING_LEFT) {
    nothingLeftPress = press
    notifyNothingLeft(pageId)
  }
  if (step === NOTHING_LEFT || !step) return false
  const target = buttonTarget(pageId, direction)
  await refreshAfterUndoRedo(pageId, spaceId)
  // What is no block of this page can be a page or tag renamed with it.
  const elsewhere = step.blockIds.filter(
    (id) => id !== pageId && !before?.has(id) && !blocksOf(pageId)?.has(id),
  )
  if (elsewhere.length > 0) await refreshTitles(elsewhere, spaceId)
  // The step may have taken the block off the page, or emptied it.
  const textIn = (blocks: typeof before) =>
    shownText(blocks?.get(step.block_id ?? '')?.content ?? '')
  // A page put back or deleted again may not be the one on screen.
  const title =
    step.block_id === pageId && step.changeType === 'delete_block'
      ? pageTitle(pageId) || titleBefore
      : ''
  const text =
    title || textIn(blocksOf(pageId)) || textIn(before) || (await textElsewhere(elsewhere))
  revealChange(step.blockIds)
  const stands = () => buttonTarget(pageId, direction) === target
  if (target === undefined || press < nothingLeftPress || !stands()) return true

  const message = stepMessage(step, direction, text)
  const goBack = () => {
    // The press itself can save what was typed in a block, a newer change than this step.
    if (!stands()) notify(translate('undo.stale'))
    else if (direction === 'undo') void performPageRedo(pageId)
    else void performPageUndo(pageId)
  }
  if (direction === 'undo' && step.changeType === 'delete_block' && step.block_id === pageId) {
    // The delete closed the page: the way back to it is of more use than deleting it again.
    const open = () => {
      const { navigateToPage } = useTabsStore.getState()
      navigateToPage(pageId, useResolveStore.getState().resolveTitle(pageId))
    }
    showMessage(message, translate('trash.openRestored'), open, stands)
    return true
  }
  const label = translate(direction === 'undo' ? 'action.redo' : 'action.undo')
  showMessage(message, label, goBack, stands)
  return true
}

/**
 * Undo the last step of this visit to `pageId` and say so (`runStep`). Every
 * route shares it: Ctrl+Z, the page menu, and the toasts that offer *Undo*.
 *
 * Uses the standalone `t` (not the React `useTranslation` hook) so it is
 * safe to call from a toast action callback outside the component tree.
 * Returns a promise that resolves once the undo + reload settle, to whether an
 * op was reversed (rejections are surfaced as an error toast and swallowed).
 */
export async function performPageUndo(pageId: string): Promise<boolean> {
  try {
    return await runStep(pageId, 'undo')
  } catch {
    notify.error(translate('undo.undoFailedMessage'))
    return false
  }
}

/**
 * A focused block's chained page undo / redo is in flight. It clears
 * focus for the reload, so without this the listener below would run a second
 * page undo for a press (or key repeat) landing meanwhile.
 */
let blockPageHistoryRunning = false

/** The last press made while one runs, a held key's repeats aside. */
let waitingPress: { direction: Direction; viewStart: number } | null = null

function waitForBlockPageHistory(direction: Direction): void {
  waitingPress = { direction, viewStart: useUndoStore.getState().viewStart }
}

/**
 * Runs a block's chained page undo / redo; `run` answers null with the editor on no block. Of the
 * presses made while one runs, the last runs after it, unless its view was left.
 */
export function runBlockPageHistory(
  direction: Direction,
  run: (direction: Direction) => Promise<void> | null,
): boolean {
  if (blockPageHistoryRunning) {
    waitForBlockPageHistory(direction)
    return true
  }
  const running = run(direction)
  if (running === null) return false
  blockPageHistoryRunning = true
  void running.finally(() => {
    blockPageHistoryRunning = false
    const next = waitingPress
    waitingPress = null
    if (next === null || next.viewStart !== useUndoStore.getState().viewStart) return
    if (!runBlockPageHistory(next.direction, run)) void stepInView(next.direction)
  })
  return true
}

/** The redo twin of `performPageUndo`, shared by Ctrl+Y / Ctrl+Shift+Z here and in a block, and the page menu. */
export async function performPageRedo(pageId: string): Promise<boolean> {
  try {
    return await runStep(pageId, 'redo')
  } catch {
    notify.error(translate('undo.redoFailedMessage'))
    return false
  }
}

/** Nothing here can be undone or redone, and no page to open the history of. */
function notifyNothingInView(): void {
  notify(translate('undo.nothingInView'), { duration: 2500 })
}

/** The page of the journal day last worked in, while its tree is mounted. */
function lastInteractedPageId(): string | null {
  const tree = lastInteractedTree()
  let pageId: string | null = null
  forEachLivePageStoreGroup((id, stores) => {
    if (stores.some((store) => store === tree)) pageId = id
  })
  return pageId
}

/**
 * The page undo and redo act on outside a block: the one changed, or undone,
 * last since this view came up, whichever page that is. With none, the page
 * open in the page editor, or the journal day last worked in; `null` in any
 * other view, in a journal no day of which was worked in yet, and after a change
 * that has no undo.
 */
function historyPageId(direction: Direction): string | null {
  const newest = newestInView(direction)
  if (newest !== null) return newest
  // What the page below could still redo was undone before the change that left nothing to redo.
  if (newestInView('undo') !== null) return null
  // What the page below has is older than a change that has no undo.
  if (useUndoStore.getState().passedOver) return null
  const { currentView } = useNavigationStore.getState()
  if (currentView === 'journal') return lastInteractedPageId()
  if (currentView !== 'page-editor') return null
  return selectPageStack(useTabsStore.getState()).at(-1)?.pageId ?? null
}

/** Whether the view shows pages to write on, where a press that takes nothing says so. */
function showsPages(): boolean {
  const { currentView } = useNavigationStore.getState()
  return currentView === 'journal' || currentView === 'page-editor'
}

/**
 * What `historyPageId` has to wait for: the step pressed before is on its page's stack until it is
 * done, and a write that shows is on none until it is recorded.
 */
const pendingSteps = () => [...(stepRunning ? [stepRunning] : []), ...allUndoHolds()]

/**
 * Undo or redo one step of `historyPageId()`, for a press outside a block, once nothing is
 * pending. The journal and the page editor say so with no page to act on.
 */
async function stepInView(direction: Direction): Promise<void> {
  const { viewStart } = useUndoStore.getState()
  while (pendingSteps().length > 0) await Promise.all(pendingSteps())
  // As a press still queued for a page that is left: it belongs to the view before.
  if (useUndoStore.getState().viewStart !== viewStart) return
  const pageId = historyPageId(direction)
  if (pageId === null) {
    if (showsPages() && newestInView('undo') === null) notifyNothingInView()
    return
  }
  await (direction === 'undo' ? performPageUndo(pageId) : performPageRedo(pageId))
}

/** The view on screen, the page or the journal's day or period it shows included. */
function shownView(): string {
  const { currentView } = useNavigationStore.getState()
  const space = useSpaceStore.getState().currentSpaceId
  if (currentView === 'journal') {
    const { mode, currentDate } = useJournalStore.getState()
    return `${space} ${mode} ${periodStart(mode, currentDate)}`
  }
  if (currentView !== 'page-editor') return `${space} ${currentView}`
  return `${space} page ${selectPageStack(useTabsStore.getState()).at(-1)?.pageId}`
}

/** Tell the undo store of each view that comes up; returns the way to stop. */
function followViews(): () => void {
  let shown = shownView()
  useUndoStore.getState().beginView()
  const follow = () => {
    const now = shownView()
    if (now === shown) return
    shown = now
    useUndoStore.getState().beginView()
  }
  const stops = [useNavigationStore, useTabsStore, useJournalStore, useSpaceStore].map((store) =>
    store.subscribe(follow),
  )
  return () => {
    for (const stop of stops) stop()
  }
}

/** An open question or dialog, in either of a dialog's forms. */
const COVERING_PAGE =
  ':is([data-question], [data-dialog], [data-slot="dialog-content"])[data-state="open"]'

export function useUndoShortcuts(): void {
  useEffect(followViews, [])

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (isEditableTarget(e.target)) return

      // `undoLastPageOp` (Ctrl/Cmd+Z by default) and `redoLastUndoneOp` (Ctrl+Y /
      // Ctrl+Shift+Z) — routed through `matchesShortcutBinding` so
      // Settings rebinds are honoured. The undo binding carries no Shift
      // requirement, so Ctrl+Shift+Z does not match it.
      const undo = matchesShortcutBinding(e, 'undoLastPageOp')
      if (!undo && !matchesShortcutBinding(e, 'redoLastUndoneOp')) return

      // An open question can be about the change an undo would take back, and a
      // dialog hides the page it would change (a side panel does not). The
      // browser's own undo is stopped too: it would take back the page title.
      if (document.querySelector(COVERING_PAGE)) {
        e.preventDefault()
        return
      }

      const direction = undo ? 'undo' : 'redo'
      if (blockPageHistoryRunning) {
        e.preventDefault()
        // A key held down asks for no second step.
        if (!e.repeat) waitForBlockPageHistory(direction)
        return
      }

      // Skip while the roving block editor is mounted. A `data-editor-portal`
      // overlay (context menu, date picker) can hold DOM focus on a plain
      // button while the editor's blur is suppressed (useEditorBlur Step 4a),
      // leaving it mounted with UNFLUSHED edits — the tag guard above doesn't
      // catch that target. Running page-level undo/redo then diverges the
      // editor doc from the reloaded store: the next blur flushes the stale
      // content back, silently re-applying the undone edit and wiping the redo
      // stack. While a block is focused the block's own key handler owns
      // Ctrl+Z and chains to page undo after a flush.
      if (useBlockStore.getState().focusedBlockId != null) return

      if (historyPageId(direction) === null && !showsPages() && pendingSteps().length === 0) return
      e.preventDefault()
      void stepInView(direction)
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [])
}
