/**
 * Undo store — per-page undo/redo of one visit.
 *
 * A visit begins when the page's first store mounts (`beginVisit`) and ends
 * when the page leaves the main area (`clearPage`) or its last store unmounts
 * (`endVisit`). Undo takes back nothing older than the visit's start. What was changed since the
 * view on screen came up (`beginView`) stays past the end of its page's visit, until another view
 * does.
 *
 * Undo is ref-addressed: mutating commands return the `OpRef`s they
 * appended, the call site passes them to `onNewAction`, and Ctrl+Z reverts
 * those exact refs through `undoOp` / `undoOps`, so ops landing between
 * capture and undo (sync, a debounced flush, another pane) cannot shift the
 * target. Entries without refs, and an empty stack, fall back to the positional
 * `undoPageGroup`, which passes over ops already undone and takes the newest
 * group still standing since the visit's start.
 *
 * Actions within `UNDO_GROUP_WINDOW_MS` coalesce into one entry that one
 * Ctrl+Z reverts atomically; a ref-less action in the burst degrades the entry
 * to the positional fallback, which the backend groups by the same window.
 * A new action clears the redo stack.
 */

import { create } from 'zustand'

import { isNonReversible, isNotFound, isValidation, unwrap, validationCode } from '@/lib/app-error'
import { orLowered } from '@/lib/backend-cap'
import type { OpRef, UndoResult } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { UNDO_GROUP_WINDOW_MS } from '@/lib/constants'
import { takenNameReason } from '@/lib/error-display'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { holdUndo, openAction, undoHolds } from '@/stores/undo-holds'

export type { OpRef, UndoResult }

/** Cap on the undone groups redo keeps; the oldest group falls off whole. */
export const MAX_REDO_STACK = 100

/**
 * Entries past the cap fall off the bottom; undo then continues positionally,
 * so the cap bounds memory, not reach.
 */
export const MAX_UNDO_STACK = 100

/**
 * Cap on the refs one coalesced entry may accumulate, but for the writes of
 * one action (`holdUndoWhile`). Same-key
 * coalescing is time-unbounded, and the whole entry reverts in one `undoOps`
 * call, which the backend rejects above `MAX_REVERT_OPS`
 * (`src-tauri/src/commands/history.rs`), wedging Ctrl+Z on that page. Past
 * the cap `onNewAction` pushes a fresh entry, so each Ctrl+Z reverts one chunk.
 */
export const MAX_COALESCED_UNDO_REFS = 200

/**
 * The refs one `undo_ops` call takes back (`MAX_REVERT_OPS` in
 * `src-tauri/src/commands/history.rs`); a longer list is refused.
 */
export const MAX_REVERT_OPS = orLowered(5000)

/** Revert `refs` newest first, the backend's order: one `undoOp`, or one atomic `undoOps`. */
async function revertNewestFirst(refs: readonly OpRef[]): Promise<UndoResult[]> {
  const newestFirst = refs.toReversed()
  return newestFirst.length === 1
    ? [unwrap(await commands.undoOp(newestFirst[0] as OpRef))]
    : unwrap(await commands.undoOps(newestFirst))
}

const refKey = (ref: OpRef) => `${ref.device_id}:${ref.seq}`

function markUndone(refs: readonly OpRef[]): void {
  useUndoStore.setState(({ undone }) => ({ undone: new Set([...undone, ...refs.map(refKey)]) }))
}

/** Whether all of `refs` are undone, so a message that offers to undo them has nothing left to do. */
export function isUndone(refs: readonly OpRef[]): boolean {
  const { undone } = useUndoStore.getState()
  return refs.length > 0 && refs.every((ref) => undone.has(refKey(ref)))
}

/** Whether two ISO-8601 timestamps are within `UNDO_GROUP_WINDOW_MS` of each other. */
export function isWithinUndoGroup(ts1: string, ts2: string): boolean {
  const d1 = new Date(ts1).getTime()
  const d2 = new Date(ts2).getTime()
  if (Number.isNaN(d1) || Number.isNaN(d2)) return false
  return Math.abs(d1 - d2) <= UNDO_GROUP_WINDOW_MS
}

/** One undoable action group on a page's undo stack. */
export interface UndoStackEntry {
  /**
   * Refs in append order (oldest first); `undo()` submits them newest first.
   * `null` marks a positional-fallback entry.
   */
  refs: OpRef[] | null
  /** Epoch ms of the last action coalesced in; the capture window slides from here. */
  at: number
  /**
   * Consecutive actions with the same defined key coalesce regardless of
   * elapsed time, until something changes on another page, so a block's debounced
   * typing commits and its blur commit undo as one (`edit:<blockId>`). `undefined`
   * never matches.
   */
  coalesceKey?: string | undefined
  /** Pushed by a redo, whose op for a created block is a `restore_block`. */
  redone?: true
  /** Written from outside its page: a list, a table, a dialog. */
  offPage?: boolean | undefined
  /** What its message calls it (`undo.op.*`), where its ops alone do not say: a card's move. */
  name?: string | undefined
  /** Pushed by a `merge: false` action: what was written before it is no part of it. */
  apart?: boolean | undefined
}

interface PageUndoState {
  /** Undo targets, newest first. `redo()` pushes each redone group back on. */
  undoStack: UndoStackEntry[]
  /**
   * Each entry is an undo's `new_op_ref` (the reverse op), which
   * `redo_page_op` reverses; it refuses the original forward op.
   */
  redoStack: OpRef[]
  /** Ops per batch undo, so redo replays the whole group. */
  redoGroupSizes: number[]
  /**
   * Epoch ms the visit began, the oldest op the positional undo may take.
   * `undefined` for a page that is not open: nothing is undone by age then.
   */
  visitStart?: number
  /**
   * Its last store is gone while the view it was shown in is still up: a journal day scrolled
   * away. The visit goes on, and ends with the view (`beginView`).
   */
  scrolledAway?: true
}

/** What one undo or redo did: its newest (a redo: oldest) result, and the whole step. */
export interface HistoryStep extends UndoResult {
  /**
   * The op type of the change made by hand: a redo's result names the undo's instead. For a
   * task's state, dates and priority, `set_state`, `set_date` and `set_priority`.
   */
  changeType: string
  /** The blocks the step changed, which can be on, or be, other pages. */
  blockIds: string[]
  /** Changes in the step. Several of one kind on one block, as typing saves them, are one. */
  changeCount: number
  /** The whole step's name, where its entry has one. */
  name?: string | undefined
}

/** What a write of a property is called where that says more: a tick writes its time too. */
const PROPERTY_CHANGES: Readonly<Record<string, string>> = {
  todo_state: 'set_state',
  completed_at: 'set_state',
  created_at: 'set_state',
  due_date: 'set_date',
  scheduled_date: 'set_date',
  priority: 'set_priority',
}

function historyStep(results: UndoResult[], changeType: string, name?: string): HistoryStep {
  const [first] = results as [UndoResult]
  const propertyChange = (r: UndoResult) => PROPERTY_CHANGES[r.property_key ?? '']
  // A reopened task's completion time goes with its state, and is a delete.
  const changes = new Set(
    results.map((r) => `${propertyChange(r) ? 'set_property' : r.reversed_op_type}:${r.block_id}`),
  )
  const blockIds = [...new Set(results.flatMap((r) => r.block_id ?? []))]
  return {
    ...first,
    changeType: propertyChange(first) ?? changeType,
    blockIds,
    changeCount: changes.size,
    name,
  }
}

/** The change behind a redone op: a redo brings a created block back with a `restore_block`. */
function redoneChange(opType: string): string {
  return opType === 'restore_block' ? 'create_block' : opType
}

/** An `undo` that found nothing standing since the visit's start. */
export const NOTHING_LEFT = 'nothing-left'

interface UndoStore {
  /** Per-page undo state, keyed by page ID. */
  pages: Map<string, PageUndoState>

  /** The ops undone since the app started, by `refKey`. A redo of one is an op of its own. */
  undone: ReadonlySet<string>

  /** Epoch ms the view on screen came up; `Infinity` until `beginView` is first called. */
  viewStart: number
  /** The change made last in the view is no step of undo (`passOver`). */
  passedOver: boolean

  /** Another view comes up: what was done before is not its to undo, but on a page still open. */
  beginView: () => void

  /**
   * A change was made that no undo takes back: from now on none takes what was done before it
   * either, also on the page still open. See `withoutStep`.
   */
  passOver: () => void

  /**
   * Undo the top entry: by ref (`undoOp`, or one atomic `undoOps` for a
   * coalesced entry), else positionally. Returns the step undone,
   * `NOTHING_LEFT`, or null for an undo that failed (told here) or was dropped.
   */
  undo: (pageId: string) => Promise<HistoryStep | typeof NOTHING_LEFT | null>

  /**
   * Redo the last undone group; its new refs return to the undo stack as one
   * entry. Returns the step redone or null.
   */
  redo: (pageId: string) => Promise<HistoryStep | null>

  /** Whether redo is available for a page. */
  canRedo: (pageId: string) => boolean

  /**
   * Record a user mutation on a page: push or coalesce an undo entry and clear
   * redo. `opRefs` are the refs the IPC reported; omit them for a command that
   * reports none (positional-fallback entry). An empty array is an idempotent
   * no-op and is ignored. `coalesceKey` groups same-key actions, and
   * `holdUndoWhile` the writes of one action, regardless of time; `merge: false`
   * never joins the top entry, so a paste's toast Undo does not take the typing
   * flushed just before it. `opens` joins only an entry that another `opens` of
   * its `holdUndoWhile` action started, as a command's on several blocks do. `offPage` marks a
   * write from outside the page, and `name` is what the messages of its undo and redo call it
   * (`undo.op.*`, `redo.op.*`).
   */
  onNewAction: (
    pageId: string,
    opRefs?: OpRef[],
    coalesceKey?: string,
    opts?: { merge?: boolean; opens?: boolean; offPage?: boolean; name?: string | undefined },
  ) => void

  /**
   * Take back an action the user abandoned (a canvas card left blank) out of history:
   * revert every entry keyed `coalesceKey`, wherever it is on the stack, and the `refs` no entry
   * holds (the stack was reset under it, as the view going does), in one call. No toast and no
   * redo, so neither Ctrl+Z nor Ctrl+Y brings the action back.
   * Resolves whether the revert went through.
   */
  discard: (pageId: string, coalesceKey: string, refs: readonly OpRef[]) => Promise<boolean>

  /**
   * The page appears: its visit, and with it an empty history, starts now, unless one is running.
   * What was written on it in the view still up stays its history.
   */
  beginVisit: (pageId: string) => void

  /**
   * The page leaves the main area. Its history ends; while it is still open
   * elsewhere (a side pane, an embed) a new visit starts now. One changed in the
   * view still up only scrolled away, and keeps its history.
   */
  clearPage: (pageId: string) => void

  /** The page's last store is gone: drop its history, unless it was changed in the view still up. */
  endVisit: (pageId: string) => void

  /**
   * Reset a page's undo state after a write outside its editor appended local
   * ops to it: an MCP write, a mirror ingest, a post-sync
   * placement or repair. Those ops are newer than the page's undo entries, so
   * this resets the stacks and the next Ctrl+Z takes the newest op of the visit,
   * whose start stays. A sync session's own ops are a peer's, which undo never
   * takes, so a sync keeps the stacks.
   * No-op for a page with no undo state.
   */
  reanchorAfterRemoteOps: (pageId: string) => void

  /**
   * Reverse `refs` by name, wherever they are on their pages' stacks: a message's Undo pressed
   * once something newer is above them. Newest first, in calls of at most `MAX_REVERT_OPS`; what
   * is undone already is done. When a call is refused, what the earlier ones took back stays so.
   */
  undoRefs: (refs: readonly OpRef[]) => Promise<void>
}

/** A history with nothing in it, of the visit that began at `visitStart`. */
function emptyPageState(visitStart?: number): PageUndoState {
  const empty = { undoStack: [], redoStack: [], redoGroupSizes: [] }
  return visitStart === undefined ? empty : { ...empty, visitStart }
}

/** Existing page state or a default; the default is not stored, so persist through `set()`. */
function getOrCreatePage(pages: Map<string, PageUndoState>, pageId: string): PageUndoState {
  const existing = pages.get(pageId)
  if (existing) return existing
  return emptyPageState()
}

/** Copy of `pages` with `pageId`'s entry replaced by `updater(current)`; `undefined` deletes it. */
function setPageState(
  pages: Map<string, PageUndoState>,
  pageId: string,
  updater: (current: PageUndoState | undefined) => PageUndoState | undefined,
): Map<string, PageUndoState> {
  const newPages = new Map(pages)
  const next = updater(newPages.get(pageId))
  if (next === undefined) {
    newPages.delete(pageId)
  } else {
    newPages.set(pageId, next)
  }
  return newPages
}

/**
 * Fold a batch undo response into redo bookkeeping. Pushes each reverse op's
 * `new_op_ref` (never `reversed_op`: `redo_page_op` rejects forward ops),
 * so the oldest op's reverse ends up on top, the order redo replays, and drops
 * the oldest group once there are more than `MAX_REDO_STACK`.
 */
function applyUndoResults(current: PageUndoState, results: UndoResult[]): PageUndoState {
  const redoStack = [
    ...results.map((result) => result.new_op_ref).toReversed(),
    ...current.redoStack,
  ]
  for (const { new_op_ref } of results) undoneAt.set(new_op_ref, Date.now())
  const sizes = [...current.redoGroupSizes, results.length]
  const redoGroupSizes = sizes.slice(-MAX_REDO_STACK)
  const kept = redoGroupSizes.reduce((sum, n) => sum + n, 0)
  return { ...current, redoStack: redoStack.slice(0, kept), redoGroupSizes }
}

/**
 * Remove `entry` by identity. If a concurrent reset replaced the stack while
 * the IPC was in flight, the entry is gone and the reset's state wins.
 */
function withoutEntry(undoStack: UndoStackEntry[], entry: UndoStackEntry): UndoStackEntry[] {
  const idx = undoStack.indexOf(entry)
  if (idx < 0) return undoStack
  return [...undoStack.slice(0, idx), ...undoStack.slice(idx + 1)]
}

/** Whether all of `entry` was written after `refs`. */
function isNewer(entry: UndoStackEntry, refs: readonly OpRef[] | undefined): boolean {
  const last = refs?.at(-1)
  const first = entry.refs?.[0]
  return first !== undefined && first.device_id === last?.device_id && first.seq > last.seq
}

/**
 * The entries above and below the place of a write of `refs`: a newer change can have answered
 * before it, and stays above it unless the write is part of it (`joins`).
 */
function splitAtPlace(
  undoStack: UndoStackEntry[],
  refs: readonly OpRef[] | undefined,
  joins: (entry: UndoStackEntry) => boolean,
): [newer: UndoStackEntry[], older: UndoStackEntry[]] {
  const place = undoStack.findIndex((entry) => joins(entry) || !isNewer(entry, refs))
  return place === -1 ? [undoStack, []] : [undoStack.slice(0, place), undoStack.slice(place)]
}

/** The stack without the entries' `undone` refs; itself where it holds none. */
function withoutRefs(undoStack: UndoStackEntry[], undone: readonly OpRef[]): UndoStackEntry[] {
  const keys = new Set(undone.map(refKey))
  const isUndoneRef = (ref: OpRef) => keys.has(refKey(ref))
  if (!undoStack.some((entry) => entry.refs?.some(isUndoneRef))) return undoStack
  return undoStack.flatMap((entry) => {
    if (!entry.refs?.some(isUndoneRef)) return [entry]
    const refs = entry.refs.filter((ref) => !isUndoneRef(ref))
    return refs.length > 0 ? [{ ...entry, refs }] : []
  })
}

/**
 * Whether a revert or replay failure repeats identically on retry, so the
 * caller drops the entry instead of wedging Ctrl+Z on it: `validation`
 * (oversized batch, duplicate or already-reversed ref, not an undo op,
 * replicated op), `not_found` (op compacted away), `non_reversible`.
 *
 * A taken page or tag name (`DuplicatePageTitle`) keeps its entry: its
 * toast names the holder, and the same Ctrl+Z works once that is renamed. A
 * taken alias (`DuplicatePageAlias`) is dropped: its toast is generic, so a
 * kept entry would fail blind. Some `non_reversible` moves are only temporarily impossible (prior parent in
 * trash, now a descendant, in another space), but the error carries no
 * sub-kind to tell them apart, and keeping them all restores the wedge. A
 * transient error (`pool_busy`, `database`, a dropped IPC) keeps its entry.
 */
function isPermanentRevertFailure(err: unknown): boolean {
  return (
    (isValidation(err) && err.code !== 'DuplicatePageTitle') ||
    isNotFound(err) ||
    isNonReversible(err)
  )
}

/**
 * The entry each page's in-flight `undo()` is reverting. `undo()` removes it
 * by identity, so `onNewAction` must not coalesce into it: the merged
 * replacement would keep the already-reversed refs, and every later Ctrl+Z
 * would fail on them. The store's queue orders undos against redos,
 * not against new edits, so an edit can still land mid-flight.
 */
const undoInProgressEntry = new Map<string, UndoStackEntry>()

/** By the ref a redo reverses: the other pages its step wrote to (`holdUndoWhile`). */
const redoOtherPages = new WeakMap<OpRef, readonly string[]>()

/** By the ref a redo reverses: what its step's message calls it. */
const redoName = new WeakMap<OpRef, string>()

/** By the ref a redo reverses: when its change was undone, in epoch ms. */
const undoneAt = new WeakMap<OpRef, number>()

/**
 * When the page's newest change was made (undone), in epoch ms; `-Infinity` with none. A page
 * that is not open counts only what was written from outside it: leaving a block with the page
 * saves its text a moment later, and that is no change of the view that came up meanwhile.
 */
function stepTime(page: PageUndoState, direction: 'undo' | 'redo'): number {
  const [top] = page.undoStack
  const [undone] = page.redoStack
  if (direction === 'redo') return (undone && undoneAt.get(undone)) ?? -Infinity
  const counts = page.visitStart !== undefined || top?.offPage || top?.redone
  return top && counts ? top.at : -Infinity
}

/** Whether a change on another page, or one that is no step of undo, is newer than `top`. */
function changedAfter(
  { pages, passedOver, viewStart }: UndoStore,
  pageId: string,
  top: UndoStackEntry,
): boolean {
  if (passedOver && top.at < viewStart) return true
  return [...pages].some(([id, page]) => id !== pageId && stepTime(page, 'undo') > top.at)
}

/**
 * The page of the newest change made, or undone, since the view on screen came up, whichever
 * page that is; `null` with none. A change made after an undo leaves nothing to redo.
 */
export function newestInView(direction: 'undo' | 'redo'): string | null {
  const { pages, viewStart } = useUndoStore.getState()
  let newest: string | null = null
  let time = viewStart
  for (const [pageId, page] of pages) {
    const at = stepTime(page, direction)
    if (at < time) continue
    newest = pageId
    time = at
  }
  const changedSince = (page: PageUndoState) =>
    !page.undoStack[0]?.redone && stepTime(page, 'undo') > time
  return direction === 'redo' && [...pages.values()].some(changedSince) ? null : newest
}

export const useUndoStore = create<UndoStore>((set, get) => {
  /**
   * Each page's pending undo and redo presses: `tail` is the last one queued,
   * `clears` counts the visits that ended since the queue formed. Absent once
   * the last press settles.
   */
  const historyQueues = new Map<string, { tail: Promise<unknown> | null; clears: number }>()

  /**
   * Run a page's undo or redo once the one pressed before it, and the page's
   * `undoHolds`, settle.
   * - Undo and redo share one queue, in press order: each run reads the stacks
   *   the previous one left, so N presses take N steps.
   * - A press still queued when its page is left is dropped: it belongs to a
   *   visit that is over.
   * - A run that finds nothing, or that the backend refuses, settles like any
   *   other (the runs catch their IPC errors), so the next press runs.
   */
  function enqueuePageHistory<T>(pageId: string, run: () => Promise<T | null>): Promise<T | null> {
    const queue = historyQueues.get(pageId) ?? { tail: null, clears: 0 }
    const clearsAtPress = queue.clears
    const runUnlessLeft = () => {
      if (queue.clears !== clearsAtPress) {
        logger.info('UndoStore', 'page left with an undo or redo queued, dropping it', { pageId })
        return Promise.resolve(null)
      }
      return run()
    }
    const inFlight = [...(queue.tail ? [queue.tail] : []), ...undoHolds(pageId)]
    // With nothing in flight, run at once, as `optimisticWrite` (`page-blocks-optimistic.ts`) does.
    const next = inFlight.length > 0 ? Promise.allSettled(inFlight).then(runUnlessLeft) : run()
    queue.tail = next
    historyQueues.set(pageId, queue)
    const forget = () => {
      if (queue.tail === next) historyQueues.delete(pageId)
    }
    void next.then(forget, forget)
    return next
  }

  /** A page is left: drop the presses still queued for it. */
  function dropQueued(pageId: string): void {
    const queue = historyQueues.get(pageId)
    if (queue) queue.clears += 1
  }

  /**
   * Update a page's history once an IPC answered, if the page is still in the
   * visit that sent it: the results of an earlier one are not this one's to redo.
   */
  function updateVisit(
    pageId: string,
    visitStart: number | undefined,
    updater: (current: PageUndoState) => PageUndoState,
  ): void {
    set((state) => ({
      pages: setPageState(state.pages, pageId, (current) =>
        current && current.visitStart === visitStart ? updater(current) : current,
      ),
    }))
  }

  /**
   * Redo one op, popping it optimistically. `retained` (ref back on
   * `redoStack`) and `dropped` (discarded) differ because the caller shrinks
   * the group's residual size only for a drop.
   */
  type RedoAttempt =
    | { status: 'ok'; result: UndoResult }
    /** Nothing left on `redoStack` — the loop should stop, nothing to account. */
    | { status: 'empty' }
    /** Transient failure: the ref is back on `redoStack`, retryable. */
    | { status: 'retained' }
    /** Non-retryable failure: the ref was discarded to avoid wedging redo. */
    | { status: 'dropped' }

  async function performSingleRedo(
    pageId: string,
    visitStart: number | undefined,
  ): Promise<RedoAttempt> {
    const opRef = (() => {
      const state = get()
      const pageState = getOrCreatePage(state.pages, pageId)

      if (pageState.redoStack.length === 0) return null

      const [first, ...remainingStack] = pageState.redoStack

      // Derive from the updater's live `current`, as the rollback path does.
      set((s) => ({
        pages: setPageState(s.pages, pageId, (current) => {
          const base = current ?? pageState
          return { ...base, redoStack: remainingStack }
        }),
      }))

      return first as OpRef
    })()

    if (opRef === null) return { status: 'empty' }

    try {
      const result = unwrap(await commands.redoPageOp(opRef.device_id, opRef.seq))
      return { status: 'ok', result }
    } catch (err) {
      logger.error('UndoStore', 'redo operation failed', { pageId }, err)
      // A redo can revive a taken name too; that refusal says why.
      const reason = takenNameReason(err)
      if (reason !== null) notify.warning(reason)
      // A permanent rejection drops the ref, or every later Ctrl+Shift+Z
      // reissues the same doomed IPC. A taken name is kept: the same
      // redo succeeds once the name is free.
      if (isPermanentRevertFailure(err)) return { status: 'dropped' }
      updateVisit(pageId, visitStart, (current) => ({
        ...current,
        redoStack: [opRef, ...current.redoStack],
      }))
      return { status: 'retained' }
    }
  }

  /**
   * Revert a captured-ref entry: one `undoOp`, or one atomic `undoOps` for a
   * coalesced set. On failure redo is untouched (the backend
   * reverted nothing); a transient failure leaves the entry for a retry, a
   * permanent one drops it (`isPermanentRevertFailure`).
   */
  async function undoByRefs(
    pageId: string,
    entry: UndoStackEntry,
    visitStart: number | undefined,
  ): Promise<HistoryStep | null> {
    const refs = entry.refs as OpRef[]
    // Other pages can hold the same action. Reverting it would take what is newer there with it.
    const holders = () =>
      [...get().pages].filter(
        ([id, page]) => id !== pageId && withoutRefs(page.undoStack, refs) !== page.undoStack,
      )
    // What is being saved there is newer too.
    const saving = holders().flatMap(([id]) => undoHolds(id))
    if (saving.length > 0) {
      await Promise.all(saving)
      // A newer change here, or the view left: this is no longer the step to take back.
      if (get().pages.get(pageId)?.undoStack[0] !== entry) return null
    }
    const others = holders()
    if (others.some(([, page]) => withoutRefs(page.undoStack.slice(0, 1), refs).length > 0)) {
      notify.warning(t('undo.otherPageFirst'))
      return null
    }
    let results: UndoResult[]
    try {
      results = await revertNewestFirst(refs)
    } catch (err) {
      logger.error('UndoStore', 'undo_op failed', { pageId, refCount: refs.length }, err)
      // An undo reviving a taken name says which name.
      notify.warning(takenNameReason(err) ?? t('undo.batchUnavailable'))
      // A permanent failure would wedge Ctrl+Z on this entry; drop it.
      if (isPermanentRevertFailure(err)) {
        updateVisit(pageId, visitStart, (current) => ({
          ...current,
          undoStack: withoutEntry(current.undoStack, entry),
        }))
      }
      return null
    }

    // Pop the entry by identity and fold the response into redo state.
    updateVisit(pageId, visitStart, (current) =>
      applyUndoResults({ ...current, undoStack: withoutEntry(current.undoStack, entry) }, results),
    )
    const otherPages = others.map(([id]) => id)
    if (others.length > 0) for (const r of results) redoOtherPages.set(r.new_op_ref, otherPages)
    for (const [id, page] of others)
      updateVisit(id, page.visitStart, (p) => ({
        ...p,
        undoStack: withoutRefs(p.undoStack, refs),
      }))
    markUndone(refs)

    const { name } = entry
    if (name !== undefined) for (const r of results) redoName.set(r.new_op_ref, name)
    const changeType = (results[0] as UndoResult).reversed_op_type
    return historyStep(results, entry.redone ? redoneChange(changeType) : changeType, name)
  }

  /**
   * Positional fallback, down to the visit's start. `entry` is the ref-less
   * entry being reverted, or null for an empty stack.
   */
  async function undoPositional(
    pageId: string,
    entry: UndoStackEntry | null,
    visitStart: number | undefined,
  ): Promise<HistoryStep | typeof NOTHING_LEFT | null> {
    if (visitStart === undefined) return NOTHING_LEFT
    // One IPC reverts the whole same-device, within-window group atomically and
    // returns one result per op, newest first.
    let results: UndoResult[]
    try {
      results = unwrap(await commands.undoPageGroup(pageId, visitStart, UNDO_GROUP_WINDOW_MS))
    } catch (err) {
      logger.error('UndoStore', 'undo_page_group failed', { pageId }, err)
      notify.warning(takenNameReason(err) ?? t('undo.batchUnavailable'))
      return null
    }

    updateVisit(pageId, visitStart, (current) => {
      const undoStack = entry ? withoutEntry(current.undoStack, entry) : current.undoStack
      const popped = { ...current, undoStack }
      return results.length > 0 ? applyUndoResults(popped, results) : popped
    })
    markUndone(results.map((result) => result.reversed_op))

    const newest = results[0]
    return newest ? historyStep(results, newest.reversed_op_type) : NOTHING_LEFT
  }

  /** Drop `refs`, reversed out of turn, from the stacks; what waited there to be redone is stale. */
  function dropRefs(refs: readonly OpRef[]): void {
    set((state) => ({
      pages: new Map(
        [...state.pages].map(([id, page]) => {
          const undoStack = withoutRefs(page.undoStack, refs)
          if (undoStack === page.undoStack) return [id, page]
          return [id, { ...page, undoStack, redoStack: [], redoGroupSizes: [] }]
        }),
      ),
    }))
  }

  /** Whether the page holds a change made, or undone, in the view on screen. */
  function changedInView(pageId: string): boolean {
    const { pages, viewStart } = get()
    const page = pages.get(pageId)
    if (page === undefined) return false
    return Math.max(stepTime(page, 'undo'), stepTime(page, 'redo')) >= viewStart
  }

  return {
    pages: new Map(),
    undone: new Set(),

    undo: (pageId: string) =>
      enqueuePageHistory(pageId, async () => {
        try {
          const { undoStack, visitStart } = getOrCreatePage(get().pages, pageId)
          const top = undoStack[0] ?? null

          // Mark the entry so a concurrent `onNewAction` will not coalesce into it.
          if (top) undoInProgressEntry.set(pageId, top)

          if (top && top.refs !== null && top.refs.length > 0) {
            return await undoByRefs(pageId, top, visitStart)
          }
          return await undoPositional(pageId, top, visitStart)
        } finally {
          undoInProgressEntry.delete(pageId)
        }
      }),

    redo: (pageId: string) =>
      enqueuePageHistory(pageId, async () => {
        const next = get().pages.get(pageId)?.redoStack[0]
        const wroteTo = (next && redoOtherPages.get(next)) ?? []
        // What is being saved on another of its pages ends this redo once it is recorded.
        const saving = wroteTo.flatMap((id) => undoHolds(id))
        if (saving.length > 0) await Promise.all(saving)
        const pageState = getOrCreatePage(get().pages, pageId)
        if (pageState.redoStack.length === 0) return null
        const { visitStart } = pageState
        const otherPages = redoOtherPages.get(pageState.redoStack[0] as OpRef) ?? []
        const name = redoName.get(pageState.redoStack[0] as OpRef)

        const groupSize =
          pageState.redoGroupSizes.length > 0 ? (pageState.redoGroupSizes.at(-1) as number) : 1

        // Oldest first. Each redo appends a new op whose ref is the next undo
        // target; the group's refs re-enter the undo stack as one entry.
        const results: UndoResult[] = []

        // Refs dropped as permanent left `redoStack` unreplayed, so they come
        // off the group's residual size too.
        let droppedCount = 0

        for (let i = 0; i < groupSize; i++) {
          const attempt = await performSingleRedo(pageId, visitStart)
          if (attempt.status !== 'ok') {
            if (attempt.status === 'dropped') droppedCount++
            break
          }
          results.push(attempt.result)
        }
        const oldest = results[0]

        const residual = groupSize - results.length - droppedCount
        updateVisit(pageId, visitStart, (current) => {
          // A partial redo keeps a residual entry for the ops still
          // pending, preserving `sum(redoGroupSizes) <= redoStack.length`.
          let redoGroupSizes = current.redoGroupSizes
          if (redoGroupSizes.length > 0) {
            const trimmed = redoGroupSizes.slice(0, -1)
            redoGroupSizes = residual > 0 ? [...trimmed, residual] : trimmed
          }
          // A redo that replayed nothing pushes no entry: `{ refs: [] }`
          // is neither ref-addressable nor a positional target.
          return { ...current, redoGroupSizes }
        })
        const refs = results.map((result) => result.new_op_ref)
        const entry: UndoStackEntry = { refs, at: Date.now(), redone: true, name }
        for (const id of oldest ? [pageId, ...otherPages] : []) {
          const visit = id === pageId ? visitStart : get().pages.get(id)?.visitStart
          updateVisit(id, visit, (page) => ({ ...page, undoStack: [entry, ...page.undoStack] }))
        }

        return oldest ? historyStep(results, redoneChange(oldest.new_op_type), name) : null
      }),

    canRedo: (pageId: string) => {
      const { pages } = get()
      const pageState = pages.get(pageId)
      return pageState != null && pageState.redoStack.length > 0
    },

    discard: (pageId, coalesceKey, refs) =>
      enqueuePageHistory(pageId, async () => {
        // An edit past `MAX_COALESCED_UNDO_REFS` leaves more than one entry of the key.
        const entries =
          get()
            .pages.get(pageId)
            ?.undoStack.filter((e) => e.coalesceKey === coalesceKey && e.refs !== null) ?? []
        // Only the newest can be the top, which `onNewAction` would coalesce into.
        const newest = entries[0]
        if (newest) undoInProgressEntry.set(pageId, newest)
        try {
          const held = entries.toReversed().flatMap((e) => e.refs ?? [])
          const lost = refs.filter(
            (r) => !held.some((h) => h.device_id === r.device_id && h.seq === r.seq),
          )
          const results = await revertNewestFirst([...lost, ...held])
          set((state) => ({
            pages: setPageState(state.pages, pageId, (current) =>
              current
                ? {
                    ...current,
                    undoStack: entries.reduce(withoutEntry, current.undoStack),
                  }
                : current,
            ),
          }))
          return results[0] ?? null
        } catch (err) {
          logger.warn('UndoStore', 'discard failed', { pageId, coalesceKey }, err)
          return null
        } finally {
          if (newest) undoInProgressEntry.delete(pageId)
        }
      }).then((result) => result !== null),

    onNewAction: (
      writtenPageId,
      opRefs,
      coalesceKey,
      { merge = true, opens, offPage, name } = {},
    ) => {
      // `op_refs: []` is an idempotent no-op: nothing to undo, redo stays valid.
      if (opRefs !== undefined && opRefs.length === 0) return

      const now = Date.now()
      // What follows a change at once joins it, unless one of them was made outside the page.
      const inTime = (top: UndoStackEntry) =>
        !opens && !offPage && !top.offPage && now >= top.at && now - top.at <= UNDO_GROUP_WINDOW_MS
      const isSameKey = (top: UndoStackEntry) =>
        coalesceKey !== undefined && top.coalesceKey === coalesceKey
      const apart = !merge || undefined
      const action = merge ? openAction(writtenPageId) : undefined
      const [pageId, ...otherPages] = (action?.pageIds ?? [writtenPageId]) as [string, ...string[]]
      const joined = action?.entry
      const joinable = opens && !action?.opened ? undefined : joined
      set((state) => {
        let written: UndoStackEntry[] = []
        let pages = setPageState(state.pages, pageId, (current) => {
          const base = current ?? emptyPageState()
          const [newer, older] = splitAtPlace(
            base.undoStack,
            opRefs,
            (entry) =>
              entry === joinable || isSameKey(entry) || (merge && !entry.apart && inTime(entry)),
          )
          const top = older[0]
          const at = Math.min(now, ...newer.map((entry) => entry.at))
          // Never coalesce into the entry an in-flight `undo()` is reverting
          // (see `undoInProgressEntry`); push a fresh entry above it instead.
          const topIsInFlightUndo = undoInProgressEntry.get(pageId) === top
          const growable =
            top !== undefined && !topIsInFlightUndo && !changedAfter(state, pageId, top)
          const sameKeyGroup = growable && isSameKey(top)
          const withinWindow = growable && inTime(top)
          const sameAction = !topIsInFlightUndo && joinable === top
          // Only a ref-carrying merge grows; a ref-less one degrades to positional.
          const withinCoalesceCap =
            top === undefined ||
            top.refs === null ||
            opRefs === undefined ||
            top.refs.length + opRefs.length <=
              (sameAction ? MAX_REVERT_OPS : MAX_COALESCED_UNDO_REFS)
          let entry: UndoStackEntry
          if (
            merge &&
            top !== undefined &&
            (sameKeyGroup || sameAction || withinWindow) &&
            withinCoalesceCap
          ) {
            // The merged entry stays ref-addressed only if both sides carry
            // refs; otherwise the positional fallback reverts the burst, which
            // the backend groups over the same window.
            entry =
              top.refs !== null && opRefs !== undefined
                ? { refs: [...top.refs, ...opRefs], at, coalesceKey }
                : { refs: null, at, coalesceKey }
            entry.offPage = offPage || top.offPage
            entry.apart = top.apart
            // A new card's text is part of the new card; another change is not.
            if (sameKeyGroup) entry.name = top.name
            older.shift()
          } else {
            entry = { refs: opRefs ?? null, at, coalesceKey, offPage, name, apart }
          }
          written = [entry]
          const undoStack = [...newer, entry, ...older].slice(0, MAX_UNDO_STACK)
          if (action) Object.assign(action, { entry }, opens && { opened: true })
          return { ...base, undoStack, redoStack: [], redoGroupSizes: [] }
        })
        for (const id of otherPages) {
          pages = setPageState(pages, id, (current = emptyPageState()) => ({
            ...current,
            undoStack: [...written, ...current.undoStack.filter((e) => e !== joined)],
            redoStack: [],
            redoGroupSizes: [],
          }))
        }
        // A redo elsewhere of a step that wrote here too would take this write with it.
        for (const [id, page] of pages) {
          if (page.redoStack.some((ref) => redoOtherPages.get(ref)?.includes(writtenPageId)))
            pages = setPageState(pages, id, () => ({ ...page, redoStack: [], redoGroupSizes: [] }))
        }
        return { pages }
      })
    },

    viewStart: Infinity,
    passedOver: false,

    passOver: () => {
      set({ viewStart: Date.now(), passedOver: true })
    },

    beginView: () => {
      set(({ pages }) => ({
        viewStart: Date.now(),
        passedOver: false,
        pages: new Map([...pages].filter(([, page]) => !page.scrolledAway)),
      }))
    },

    beginVisit: (pageId: string) => {
      const current = get().pages.get(pageId)
      if (current?.visitStart !== undefined && !current.scrolledAway) return
      const kept = changedInView(pageId) && current ? current : emptyPageState()
      const { scrolledAway: _, ...visit } = { visitStart: Date.now(), ...kept }
      set((state) => ({ pages: setPageState(state.pages, pageId, () => visit) }))
    },

    clearPage: (pageId: string) => {
      if (changedInView(pageId)) return
      dropQueued(pageId)
      const visitStart = Date.now()
      set((state) => ({
        pages: setPageState(state.pages, pageId, (current) =>
          current?.visitStart === undefined ? undefined : emptyPageState(visitStart),
        ),
      }))
    },

    endVisit: (pageId: string) => {
      const kept = changedInView(pageId)
      if (!kept) dropQueued(pageId)
      set((state) => ({
        pages: setPageState(state.pages, pageId, (current) =>
          current && kept ? { ...current, scrolledAway: true } : undefined,
        ),
      }))
    },

    reanchorAfterRemoteOps: (pageId: string) => {
      set((state) => ({
        // A page with no history has no stale anchor; do not create one.
        pages: setPageState(
          state.pages,
          pageId,
          (current) => current && emptyPageState(current.visitStart),
        ),
      }))
    },

    undoRefs: async (refs) => {
      const newestFirst = refs.filter((ref) => !get().undone.has(refKey(ref))).toReversed()
      for (let i = 0; i < newestFirst.length; i += MAX_REVERT_OPS) {
        const chunk = newestFirst.slice(i, i + MAX_REVERT_OPS)
        try {
          await revertNewestFirst(chunk.toReversed())
        } catch (err) {
          // Undone where this store does not see it, in History: done, for one op. The backend
          // refuses a longer list whole, and does not say how much of it is undone.
          if (validationCode(err) !== 'AlreadyReversed' || chunk.length > 1) throw err
        }
        markUndone(chunk)
        dropRefs(chunk)
      }
    },
  }
})

/**
 * Make `write`, a change that is no step of undo: Ctrl+Z must not take what was done before it
 * instead, and waits for it when pressed earlier.
 */
export async function withoutStep<T>(write: Promise<T>): Promise<T> {
  const over = holdUndo(null)
  try {
    const written = await write
    useUndoStore.getState().passOver()
    return written
  } finally {
    over()
  }
}

/**
 * The page's latest undo entry, compared by identity; `undefined` while an
 * undo is reverting it or a write that shows is about to push another
 * (`undoHolds`): a toast's Undo on it would queue behind either and take a different step.
 */
export function latestUndoEntry(pageId: string): UndoStackEntry | undefined {
  const top = useUndoStore.getState().pages.get(pageId)?.undoStack[0]
  return undoInProgressEntry.get(pageId) === top || undoHolds(pageId).length > 0 ? undefined : top
}
