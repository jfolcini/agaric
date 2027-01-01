/**
 * Mutation reducers for the per-page block store. They close over the store's
 * `set`/`get` and the per-store helpers in `ReducerDeps`; `load` and the
 * initial state stay in `page-blocks.ts`, which owns the load generation.
 */

import type { StoreApi } from 'zustand'

import { isInvalidOperation, retryOnPoolBusy, unwrap } from '@/lib/app-error'
import type {
  BlockRow,
  MoveResponse,
  OpRef,
  PageSourceReport,
  PasteInput,
  PasteSplice,
  WithOps,
} from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { newBlockId } from '@/lib/block-id'
import {
  computeDedentedBlocks,
  computeIndentedBlocks,
  findPrevSiblingAt,
  indentTooDeep,
  planSplit,
} from '@/lib/block-tree-ops'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { editBlock } from '@/lib/edit-block'
import { formatErrorForDisplay } from '@/lib/error-display'
import { announceLineWritten } from '@/lib/gesture-coachmark'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { i18n } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { clearListStyle, contentShowsListMarker } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notifyPageAdded, notifyTagAdded } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { invalidatePageIcons } from '@/lib/page-icons'
import { pasteAgainBelow, rememberPaste } from '@/lib/paste-again'
import { requireActiveScope } from '@/lib/space-scope'
import { buildIndexById, type FlatBlock, getDragDescendants } from '@/lib/tree-utils'
import { copyMyTextAction, markSaved, markUnsaved, unsavedEdit } from '@/lib/unsaved-edits'
import {
  buildBlocksById,
  cloneBlocksByIdWith,
  cloneBlocksByIdWithout,
  withFields,
} from '@/stores/page-blocks-map'
import {
  applyProvisionalMove,
  mergedTree,
  reconcileBatchMove,
  reconcileProvisionalMoveSuccess,
  rollbackProvisionalMove,
} from '@/stores/page-blocks-move'
import { createOptimisticWrite } from '@/stores/page-blocks-optimistic'
import type {
  DeleteBlockOptions,
  PageBlockState,
  RemoveManyResult,
} from '@/stores/page-blocks-types'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo, openAction } from '@/stores/undo-holds'

/**
 * Record a successful local write: push the undo entry (by the command's
 * `opRefs`) and bump the graph-structure signal, since any block write,
 * an edit included, can add or remove a `[[link]]` edge.
 *
 * `undoable: false` keeps the graph bump but skips undo entirely, entry and
 * redo invalidation both: housekeeping the user did not ask for (the
 * leaked-empty-block cleanup) must not take their next Ctrl+Z or Ctrl+Y.
 * `merge: false` starts an entry of its own (a paste; see
 * `onNewAction`).
 */
export function notifyUndoNewAction(
  rootParentId: string | null,
  opRefs: OpRef[],
  coalesceKey?: string,
  {
    undoable = true,
    merge = true,
    name,
  }: { undoable?: boolean; merge?: boolean; name?: string | undefined } = {},
): void {
  if (rootParentId && undoable) {
    const { onNewAction } = useUndoStore.getState()
    if (!merge || name !== undefined)
      onNewAction(rootParentId, opRefs, coalesceKey, { merge, name })
    else if (coalesceKey !== undefined) onNewAction(rootParentId, opRefs, coalesceKey)
    else onNewAction(rootParentId, opRefs)
  }
  // Now, not at the change feed: expires subtrees prefetched before this write.
  recordGraphStructureChange()
}

const undoStackOf = (pageId: string | null) =>
  useUndoStore.getState().pages.get(pageId ?? '')?.undoStack ?? []

/**
 * The ops with which Ctrl+Z would take back the making of `blockId` and what was done to it since,
 * oldest first; `undefined` where it would not reach its making.
 */
async function undoableMaking(
  pageId: string | null,
  blockId: string,
): Promise<OpRef[] | undefined> {
  const refs = undoStackOf(pageId).flatMap((entry) => entry.refs ?? [])
  if (refs.length === 0) return undefined
  try {
    const { items } = unwrap(await commands.getBlockHistory(blockId, null, null, PAGINATION_LIMIT))
    const own = items.filter((op) =>
      refs.some(({ device_id, seq }) => op.device_id === device_id && op.seq === seq),
    )
    // A redo makes the block with a restore.
    if (!own.some((op) => op.op_type === 'create_block' || op.op_type === 'restore_block'))
      return undefined
    return own.toReversed().map(({ device_id, seq }) => ({ device_id, seq }))
  } catch (err) {
    logger.warn('page-blocks', 'Reading what made the block failed', { blockId }, err)
    return undefined
  }
}

/**
 * A paste's or a capture's `[[Title]]` or `#tag` naming nothing yet creates that page or tag,
 * listed ahead of the pasted content. Seed the resolve cache so
 * its chip shows the name at once, and tell the pickers in `spaceId`, so the
 * next `[[` offers the page instead of "Create new page".
 */
export function announceCreatedNames(rows: readonly BlockRow[], spaceId: string | null): void {
  for (const row of rows) {
    if (row.block_type !== 'page' && row.block_type !== 'tag') continue
    const name = row.content ?? ''
    useResolveStore.getState().set(row.id, name, false)
    if (spaceId == null) continue
    if (row.block_type === 'page') notifyPageAdded(row.id, name, spaceId)
    else notifyTagAdded(row.id, name, spaceId)
  }
}

/**
 * The block's 0-based slot among its same-parent siblings, in flat-tree order.
 * Movers send slots and the backend assigns the dense rank, so the
 * frontend does no `position` arithmetic.
 */
export function siblingSlot(blocks: FlatBlock[], block: FlatBlock): number {
  const parentId = block.parent_id ?? null
  const siblings = blocks.filter(
    (b) => (b.parent_id ?? null) === parentId && b.depth === block.depth,
  )
  return siblings.findIndex((b) => b.id === block.id)
}

/**
 * A content block created as a sibling of `block`, as the store holds it until
 * the backend answers: `position: null` heals to the backend's rank.
 */
function siblingOf(block: FlatBlock, id: string, content: string): FlatBlock {
  return {
    id,
    block_type: 'content',
    content,
    parent_id: block.parent_id,
    position: null,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: block.page_id,
    depth: block.depth,
  }
}

type PageBlockSet = StoreApi<PageBlockState>['setState']

/** What an answered save of a block's text leaves for the next one. */
interface SavedText {
  /** The text the next save starts from: this save's if it was stored, else what this one started from. */
  text: string | null
  /** The text a next save that is reverted goes back to; none for a block the store does not hold. */
  shown: string | null | undefined
  /** The text last saved, as far as the store knows: not `shown` where a save failed and its text stayed. */
  lastSaved: string | null | undefined
}

/**
 * What a failed split or merge that took the block's text from `previous` to
 * `text` leaves. Typing behind it was typed on `text`: replayed from the text
 * before, it would write the split or merge as well.
 */
const changedFrom = (before: SavedText, previous: string | null, text: string): SavedText =>
  before.text === previous ? { ...before, text } : before

/** What `move_block` answers. */
type MoveAnswer = WithOps<MoveResponse>

/**
 * Per-store dependencies. `set` is the raw initializer `set`, which keeps
 * `blocksById` itself and bypasses the `augmentBlocksUpdate` wrap on
 * `store.setState`.
 */
interface ReducerDeps {
  set: PageBlockSet
  get: () => PageBlockState
  splitInProgress: Set<string>
  heldBlocks: Map<string, Promise<void>>
  hold: (ids: readonly string[]) => () => void
  holdLoads: PageBlockState['holdLoads']
}

const PASTE_NOTICE_DELAY_MS = 300

/** A paste that takes longer says that it is at work, until the function this returns is called. */
function sayPasting(): () => void {
  let shown: string | number | undefined
  const slow = setTimeout(() => {
    shown = notify.loading(i18n.t('block.pasting'))
  }, PASTE_NOTICE_DELAY_MS)
  return () => {
    clearTimeout(slow)
    if (shown !== undefined) notify.dismiss(shown)
  }
}

export function createReducers({
  set,
  get,
  splitInProgress,
  heldBlocks,
  hold,
  holdLoads,
}: ReducerDeps): Pick<
  PageBlockState,
  | 'optimisticWrite'
  | 'createBelow'
  | 'createAbove'
  | 'edit'
  | 'sendText'
  | 'whenEditsSettle'
  | 'editInFlight'
  | 'remove'
  | 'removeMany'
  | 'splitBlock'
  | 'splitOff'
  | 'mergeInto'
  | 'reorder'
  | 'moveToParent'
  | 'moveBlocks'
  | 'indent'
  | 'dedent'
  | 'moveUp'
  | 'moveDown'
  | 'pasteBlocks'
  | 'duplicateBlock'
  | 'applyPageSource'
  | 'appendBlock'
> {
  const optimisticWrite = createOptimisticWrite({
    set,
    get,
    holdLoads,
    inTurn: (blockId) => inTurn([heldBlocks.get(blockId)]),
  })

  /** The newest unanswered save of each block's text; the older ones settle before it. */
  const savesInFlight = new Map<string, Promise<SavedText>>()

  /**
   * Queue a save of `blockId`'s text behind the unanswered ones. The editor's
   * baseline moves only once a save has answered, so which text this one is
   * rebased from is known only then: sent sooner, it would overwrite a peer's
   * edit or write the earlier save's change twice.
   */
  function queueSave(blockId: string, baseText: string | undefined) {
    const shown = get().blocksById.get(blockId)?.content
    const unsaved = unsavedEdit(blockId)
    const start: SavedText = unsaved
      ? { text: unsaved.base, shown, lastSaved: unsaved.shownBefore }
      : { text: baseText ?? null, shown, lastSaved: shown }
    const earlier = savesInFlight.get(blockId)
    let answer: (saved: SavedText) => void = () => undefined
    const mine = new Promise<SavedText>((resolve) => {
      answer = resolve
    })
    savesInFlight.set(blockId, mine)
    return {
      /** Await it only when there is one: a save with none ahead goes out in the caller's tick. */
      earlier,
      /** What this save starts from, given what `earlier` left. */
      startFrom: (left?: SavedText) => {
        if (left === undefined) return { base: start.text, before: start }
        if (baseText === undefined) return { base: null, before: left }
        // An editor that shows what the backend wrote was typed in from there.
        const text = baseText === left.lastSaved ? baseText : left.text
        return { base: text, before: { ...left, text } }
      },
      /** Whether no save has been queued behind this one that is still unanswered. */
      isNewest: () => (savesInFlight.get(blockId) ?? mine) === mine,
      settle: (saved: SavedText) => {
        if (savesInFlight.get(blockId) === mine) savesInFlight.delete(blockId)
        answer(saved)
      },
    }
  }

  const savesSettled = async (blockId: string): Promise<void> => {
    for (let save = savesInFlight.get(blockId); save; save = savesInFlight.get(blockId)) await save
  }

  /**
   * Awaited before the blocks are deleted: a save still queued would find its
   * block gone. `undefined` when none is.
   */
  function savesOf(ids: readonly string[]): Promise<unknown> | undefined {
    const unanswered = ids.filter((id) => savesInFlight.has(id))
    return unanswered.length > 0 ? Promise.all(unanswered.map(savesSettled)) : undefined
  }

  /** Changes to the tree that are shown but wait for something before their command goes out. */
  const unsent = new Set<Promise<unknown>>()

  /**
   * What a change to the tree awaits before its command: `waits`, and the
   * changes shown before it that have not gone out. Its slot counts those as
   * done, so sent first it would land in another place. `null` when there is
   * nothing to wait for; else it resolves to what `waits` did, in their order.
   */
  function inTurn<T extends readonly unknown[]>(
    waits: readonly [...T],
  ): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> | null {
    if (unsent.size === 0 && waits.every((wait) => wait === undefined)) return null
    const earlier = [...unsent]
    const turn = Promise.all(waits).then(async (results) => {
      await Promise.all(earlier)
      return results
    })
    unsent.add(turn)
    // Here, not above: it then runs right before the caller sends its command,
    // with no tick between for a new change to go out first.
    void turn.then(() => unsent.delete(turn))
    return turn
  }

  /**
   * Take the text the backend wrote for `blockId` when it is not the text
   * sent (a stale editor's edit is rebased), unless a newer edit already
   * replaced what this call wrote, or a save still waiting will: typed on the
   * text taken here, an edit behind that save would write a peer's twice.
   */
  function adoptWrittenText(
    save: { isNewest: () => boolean },
    blockId: string,
    sent: string,
    written: string | null,
  ): void {
    if (typeof written !== 'string' || written === sent || !save.isNewest()) return
    set((state) => {
      const cur = state.blocksById.get(blockId)
      if (!cur || cur.content !== sent) return {}
      const normalized = { ...cur, content: written }
      const idx = state.blocks.findIndex((b) => b.id === blockId)
      if (idx < 0) return {}
      const blocks = state.blocks.slice()
      blocks[idx] = normalized
      return { blocks, blocksById: cloneBlocksByIdWith(state.blocksById, [normalized]) }
    })
  }

  /**
   * A list block whose text no longer opens with a paragraph leaves the list
   * (`showsListMarker`), once the text is saved; sync, undo and restore go
   * through `load()` and clear nothing. Resolves the clear's refs, for the
   * undo entry of the write that changed the text. A failure must not
   * roll back saved text, so it is logged and resolves none.
   */
  async function leaveListIfTextDid(
    blockId: string,
    previousContent: string | null | undefined,
    content: string,
  ): Promise<OpRef[]> {
    if (previousContent === undefined) return []
    try {
      const leaves =
        contentShowsListMarker(previousContent ?? '') && !contentShowsListMarker(content)
      return leaves ? await clearListStyle(blockId) : []
    } catch (err) {
      logger.warn('page-blocks', 'clearing the list style failed', { blockId }, err)
      return []
    }
  }

  /** Create a block of `content` before `anchorId`, after its subtree, or as its first child. */
  async function createBeside(
    anchorId: string,
    content: string,
    newId: string,
    place: 'before' | 'after' | 'under',
  ): Promise<string | null> {
    const { blocks, rootParentId } = get()
    const idx = blocks.findIndex((b) => b.id === anchorId)
    const anchor = blocks[idx]
    if (!anchor) return null

    const slot = place === 'under' ? 0 : siblingSlot(blocks, anchor) + (place === 'after' ? 1 : 0)

    // The id is minted client-side and the backend uses it verbatim, so the
    // row is spliced in before the IPC and focus never moves to a server id.
    // `position: null` heals to the backend's dense rank on success.
    const parentId = place === 'under' ? anchorId : anchor.parent_id

    const handle = applyProvisionalMove(set, newId, (state) => {
      const cur = state.blocks
      const curIdx = cur.findIndex((b) => b.id === anchorId)
      const curAnchor = cur[curIdx] as FlatBlock
      // Right before the anchor, after it and all its descendants, or right under it.
      const descendants = getDragDescendants(cur, anchorId)
      let insertIdx = place === 'before' ? curIdx : curIdx + 1
      while (
        place === 'after' &&
        insertIdx < cur.length &&
        descendants.has((cur[insertIdx] as FlatBlock).id)
      ) {
        insertIdx++
      }
      const sibling = siblingOf(curAnchor, newId, content)
      const newBlock =
        place === 'under'
          ? { ...sibling, parent_id: anchorId, depth: curAnchor.depth + 1 }
          : sibling
      const newBlocks = [...cur]
      newBlocks.splice(insertIdx, 0, newBlock)
      return { blocks: newBlocks }
    })

    const turn = inTurn([heldBlocks.get(anchorId)])
    // The next block made above the anchor counts this one in its slot, so it waits for it.
    const settle = hold(place === 'before' ? [newId, anchorId] : [newId])
    const recorded = holdUndo(rootParentId)
    try {
      // The slot is the anchor's or counted from it, so the anchor's own create must land first.
      if (turn) await turn
      // No active space: refuse through the rollback below.
      const spaceId = useSpaceStore.getState().currentSpaceId
      if (spaceId == null) throw new Error('No active space; cannot create block')
      // A transient pool_busy blip must not lose the block.
      const result = await retryOnPoolBusy(() =>
        commands
          .createBlock(
            'content',
            content,
            parentId ?? null,
            slot,
            requireActiveScope(spaceId),
            newId,
          )
          .then(unwrap),
      )
      settle()

      // Heal `position` to the backend's rank; a concurrent load() that
      // dropped or moved the provisional row reconciles by reloading.
      await reconcileProvisionalMoveSuccess(set, get, handle, result.position)
      notifyUndoNewAction(rootParentId, result.op_refs)
      return newId
    } catch (err) {
      settle()
      // Exact restore when nothing landed since; otherwise reload, so a write
      // built on the provisional block (an immediate indent) is not clobbered.
      await rollbackProvisionalMove(set, get, handle)
      logger.error('page-blocks', 'Failed to create block', { anchorId }, err)
      notify.error(i18n.t('error.createBlockFailed'))
      return null
    } finally {
      recorded()
    }
  }

  return {
    optimisticWrite,

    createBelow: (afterBlockId: string, content = '', newId = newBlockId(), firstChild) =>
      createBeside(afterBlockId, content, newId, firstChild === true ? 'under' : 'after'),

    createAbove: (beforeBlockId: string, newId: string) =>
      createBeside(beforeBlockId, '', newId, 'before'),

    edit: async (
      blockId: string,
      content: string,
      { merge = true, undoGroup, baseText, revertOnFailure = false } = {},
    ) => {
      const { rootParentId } = get()
      // Queued before the text is in the store, which a waiter may be watching.
      const save = queueSave(blockId, baseText)
      // Read now: by this save's turn, one queued behind it may hold the block.
      const held = heldBlocks.get(blockId)
      const release = holdLoads()
      const recorded = holdUndo(rootParentId)
      // Copy only the edited slot and key: rows memo on block object identity,
      // and a whole-array walk or Map rebuild per keystroke fans out to every
      // mounted row.
      set((state) => withFields(state, blockId, { content }))
      const { base, before } = save.startFrom(save.earlier && (await save.earlier))
      let saved = before
      try {
        if (held) await held
        // Retry pool_busy before rolling back text the user can see.
        const resp = await retryOnPoolBusy(() => editBlock(blockId, content, { base }).then(unwrap))
        saved = { text: content, shown: resp.content, lastSaved: resp.content }
        markSaved(blockId)
        adoptWrittenText(save, blockId, content, resp.content)
        const cleared = await leaveListIfTextDid(blockId, before.lastSaved, content)
        const opRefs = cleared.length > 0 ? [...resp.op_refs, ...cleared] : resp.op_refs
        // One undo entry per block's typing session. A `merge: false`
        // edit gets no key, so the typing after it does not join it either;
        // an `undoGroup` key joins edits of several blocks.
        const coalesceKey = undoGroup ?? (merge ? `edit:${blockId}` : undefined)
        notifyUndoNewAction(rootParentId, opRefs, coalesceKey, { merge })
        announceLineWritten(content)
        return true
      } catch (err) {
        logger.error('page-blocks', 'Failed to edit block', { blockId }, err)
        const live = get().blocksById.get(blockId)?.content
        // Not over newer text, which a later edit wrote, one of the same text included.
        const own = live === content && save.isNewest()
        if (revertOnFailure || before.shown === undefined) {
          if (own) set((state) => withFields(state, blockId, { content: before.shown ?? null }))
          notify.error(i18n.t('error.saveFailed'))
        } else {
          // The typed text stays in the block; a draft of it is start-up
          // recovery's copy until a save lands. A newer change waiting behind
          // this one, a delete included, may fail too and put this text back.
          saved = { ...before, shown: content }
          const drafting = markUnsaved(blockId, content, before.text, before.lastSaved)
          // With a newer save waiting, its answer tells.
          if (own) {
            notify.error(
              i18n.t((await drafting) ? 'error.blockNotSaved' : 'error.blockNotSavedNoDraft'),
              { id: `block-not-saved-${blockId}`, action: copyMyTextAction(content) },
            )
          } else if (live === undefined) notify.error(i18n.t('error.saveFailed'))
        }
        return false
      } finally {
        release()
        recorded()
        save.settle(saved)
      }
    },

    sendText: async (blockId, content, baseText) => {
      const save = queueSave(blockId, baseText)
      const held = heldBlocks.get(blockId)
      const release = holdLoads()
      set((state) => withFields(state, blockId, { content }))
      const { base, before } = save.startFrom(save.earlier && (await save.earlier))
      let saved = before
      try {
        if (held) await held
        const resp = await editBlock(blockId, content, { base }).then(unwrap)
        saved = { text: content, shown: resp.content, lastSaved: resp.content }
        markSaved(blockId)
        adoptWrittenText(save, blockId, content, resp.content)
        return resp
      } finally {
        release()
        save.settle(saved)
      }
    },

    whenEditsSettle: async (blockId: string) => {
      await heldBlocks.get(blockId)
      await savesSettled(blockId)
    },

    editInFlight: (blockId: string) => savesInFlight.has(blockId),

    remove: async (blockId: string, options?: DeleteBlockOptions) => {
      // Before the splice too: the create's reconcile would find the row gone
      // and reload the page.
      const held = heldBlocks.get(blockId)
      if (held) await held
      const { rootParentId } = get()
      // Default: a user-initiated delete.
      const undoable = options?.undoable ?? true

      // Remove the block and its descendants before the IPC, snapshotting for
      // an exact rollback.
      let prevBlocks: FlatBlock[] | null = null
      let prevById: Map<string, FlatBlock> | null = null
      let provBlocks: FlatBlock[] | null = null
      let removedIds: string[] = [blockId]
      const spaceId = useSpaceStore.getState().currentSpaceId
      const release = holdLoads()
      const recorded = holdUndo(rootParentId)
      set((state) => {
        prevBlocks = state.blocks
        prevById = state.blocksById
        const descendants = getDragDescendants(state.blocks, blockId)
        removedIds = [blockId, ...descendants]
        const newBlocks = state.blocks.filter((b) => b.id !== blockId && !descendants.has(b.id))
        provBlocks = newBlocks
        return {
          blocks: newBlocks,
          blocksById: cloneBlocksByIdWithout(state.blocksById, [blockId, ...descendants]),
        }
      })

      try {
        const turn = inTurn([savesOf(removedIds)])
        if (turn) await turn
        // Released before the rollback, which may load.
        const deleted = () => retryOnPoolBusy(() => commands.deleteBlock(blockId).then(unwrap))
        // A line tidied away because it was emptied belongs to the edit that emptied it: that
        // edit alone cannot be undone while the line is gone.
        const emptied = `edit:${blockId}`
        const joinsEmptying = () =>
          !undoable && undoStackOf(rootParentId)[0]?.coalesceKey === emptied
        const madeBy =
          options?.madeBy ??
          (undoable || joinsEmptying() ? undefined : await undoableMaking(rootParentId, blockId))
        const unmade = madeBy
          ? useUndoStore
              .getState()
              .undoRefs(madeBy)
              .then(() => ({ op_refs: [], affected_page_ids: [] }))
              .catch((err: unknown) => {
                logger.warn('page-blocks', 'Block not unmade, deleting it', { blockId }, err)
                return deleted()
              })
          : deleted()
        const resp = await unmade
          .catch((err: unknown) => {
            // An undo that crossed this delete took the block first: nothing is left to delete, or
            // to undo. The one other such refusal is of a space, which no page holds.
            if (isInvalidOperation(err)) return { op_refs: [], affected_page_ids: [] }
            throw err
          })
          .finally(release)
        // Another store of this page (an embed) may have mirrored in a snapshot
        // from before the delete: remove the block again, recomputing
        // descendants from current state.
        set((state) => {
          if (!state.blocksById.has(blockId)) return {}
          const descendants = getDragDescendants(state.blocks, blockId)
          const newBlocks = state.blocks.filter((b) => b.id !== blockId && !descendants.has(b.id))
          return {
            blocks: newBlocks,
            blocksById: cloneBlocksByIdWithout(state.blocksById, [blockId, ...descendants]),
          }
        })
        // Chips pointing into the removed subtree render deleted.
        useResolveStore.getState().markDeleted(spaceId, [...removedIds, ...resp.affected_page_ids])
        // Callers manage focus after remove() resolves.
        const joins = joinsEmptying()
        notifyUndoNewAction(rootParentId, resp.op_refs, joins ? emptied : undefined, {
          undoable: undoable || joins,
        })
        return resp.op_refs
      } catch (err) {
        // Exact restore when nothing landed since; otherwise reload, so a
        // concurrent write to the removed subtree is not clobbered.
        let needsReload = false
        set((state) => {
          if (state.blocks === provBlocks && prevBlocks != null && prevById != null) {
            return { blocks: prevBlocks, blocksById: prevById }
          }
          needsReload = true
          return {}
        })
        if (needsReload) await get().load()
        logger.error('page-blocks', 'Failed to delete block', { blockId }, err)
        notify.error(i18n.t('error.deleteBlockFailed'))
        return []
      } finally {
        recorded()
      }
    },

    removeMany: async (ids: readonly string[], name?: string): Promise<RemoveManyResult> => {
      // As `remove`: a block's create and its last save must land before its delete.
      await Promise.all(ids.flatMap((id) => heldBlocks.get(id) ?? []))
      const { rootParentId, blocks: shown } = get()
      const shownIndex = buildIndexById(shown)
      await savesOf(ids.flatMap((id) => [id, ...getDragDescendants(shown, id, shownIndex)]))
      const spaceId = useSpaceStore.getState().currentSpaceId
      const result: RemoveManyResult = { failed: [], affectedPageIds: [], opRefs: [] }
      const committed: string[] = []
      const release = holdLoads()
      for (let i = 0; i < ids.length; i += MAX_BATCH_BLOCK_IDS) {
        const chunk = ids.slice(i, i + MAX_BATCH_BLOCK_IDS)
        try {
          const resp = await retryOnPoolBusy(() =>
            commands.deleteBlocksByIds([...chunk]).then(unwrap),
          )
          committed.push(...chunk)
          result.affectedPageIds.push(...resp.affected_page_ids)
          result.opRefs.push(...resp.op_refs)
          notifyUndoNewAction(rootParentId, resp.op_refs, undefined, {
            merge: name === undefined,
            name,
          })
        } catch (err) {
          logger.error('page-blocks', 'Failed to delete blocks', { count: chunk.length }, err)
          result.failed = ids.slice(i)
          break
        }
      }
      release()
      if (committed.length === 0) return result
      // Spliced from the state current now, which another write may have changed.
      const removed = new Set(committed)
      set((state) => {
        const indexById = buildIndexById(state.blocks)
        for (const id of committed) {
          for (const descendantId of getDragDescendants(state.blocks, id, indexById)) {
            removed.add(descendantId)
          }
        }
        const blocks = state.blocks.filter((b) => !removed.has(b.id))
        return { blocks, blocksById: cloneBlocksByIdWithout(state.blocksById, removed) }
      })
      // Chips pointing into the removed subtrees render deleted.
      useResolveStore.getState().markDeleted(spaceId, [...removed, ...result.affectedPageIds])
      return result
    },

    // Resolves `true` only when the plan fully committed (a noop included).
    // The blur path's draft discard keeps the crash-recovery draft on `false`,
    // so a failed write must never resolve `true`.
    splitBlock: async (blockId, markdown, { baseText } = {}) => {
      // A re-entrant duplicate persisted nothing; `false` is the safe answer.
      if (splitInProgress.has(blockId)) return false
      splitInProgress.add(blockId)
      // Over the steps' own holds, or an undo runs between two of them.
      const recorded = holdUndo(get().rootParentId)
      try {
        const plan = planSplit(markdown)
        if (plan.kind === 'noop') return true
        if (plan.kind === 'edit-only') {
          return await get().edit(blockId, plan.content, { baseText })
        }
        // Queued before the creates: a save that answers during them moves the base.
        const save = queueSave(blockId, baseText)
        const saveText = async (content: string): Promise<boolean> => {
          const { base, before } = save.startFrom(save.earlier && (await save.earlier))
          save.settle(before)
          return await get().edit(blockId, content, { baseText: base ?? undefined })
        }
        // Create the after-parts before shortening the original: a `[[link]]`
        // to another space is accepted only while a live block of this page
        // holds it. Any failure deletes what was created and saves the whole
        // text in the original, which keeps it if that fails too.
        const createdIds: string[] = []
        const keepWhole = async (): Promise<false> => {
          for (const id of createdIds) await get().remove(id)
          await saveText(markdown)
          return false
        }
        let lastId = blockId
        for (const content of plan.rest) {
          const newId = await get().createBelow(lastId, content)
          // createBelow logged + toasted.
          if (newId === null) return await keepWhole()
          createdIds.push(newId)
          lastId = newId
        }
        if (!(await saveText(plan.first))) return await keepWhole()
        return true
      } finally {
        recorded()
        splitInProgress.delete(blockId)
      }
    },

    splitOff: async (blockId, before, after, newId, { baseText } = {}) => {
      const { rootParentId, blocksById } = get()
      const previousContent = blocksById.get(blockId)?.content
      if (previousContent === undefined) return false
      const save = queueSave(blockId, baseText)
      // The block's own create, when Enter split a block Enter just made.
      const earlier = heldBlocks.get(blockId)
      const handle = applyProvisionalMove(set, newId, (state) => {
        const cur = state.blocks
        const idx = cur.findIndex((b) => b.id === blockId)
        const source = cur[idx] as FlatBlock
        // After the block and all its descendants, which stay with it.
        const descendants = getDragDescendants(cur, blockId)
        let insertIdx = idx + 1
        while (insertIdx < cur.length && descendants.has((cur[insertIdx] as FlatBlock).id)) {
          insertIdx++
        }
        const blocks = cur.slice()
        blocks[idx] = { ...source, content: before }
        blocks.splice(insertIdx, 0, siblingOf(source, newId, after))
        return { blocks }
      })
      const settle = hold([blockId, newId])
      const recorded = holdUndo(rootParentId)
      const turn = inTurn([save.earlier, earlier])
      const start = save.startFrom(turn ? (await turn)[0] : undefined)
      try {
        const resp = await retryOnPoolBusy(() =>
          commands
            .splitBlock({ blockId, before, after, newBlockId: newId, baseText: start.base })
            .then(unwrap),
        )
        // Before the reconcile, whose reload shows text that is still unsaved.
        markSaved(blockId)
        // With the hold: a queued save waits on this one, and a load on that save.
        save.settle({ text: before, shown: resp.block.content, lastSaved: resp.block.content })
        settle()
        await reconcileProvisionalMoveSuccess(set, get, handle, resp.created.position)
        adoptWrittenText(save, blockId, before, resp.block.content)
        adoptWrittenText(
          { isNewest: () => !savesInFlight.has(newId) },
          newId,
          after,
          resp.created.content,
        )
        notifyUndoNewAction(rootParentId, [
          ...resp.op_refs,
          ...(await leaveListIfTextDid(blockId, previousContent, before)),
        ])
        return true
      } catch (err) {
        save.settle(changedFrom(start.before, previousContent, before))
        settle()
        await rollbackProvisionalMove(set, get, handle)
        logger.error('page-blocks', 'Failed to split block', { blockId }, err)
        notify.error(i18n.t('error.createBlockFailed'))
        return false
      } finally {
        recorded()
      }
    },

    mergeInto: async (blockId, intoId, mergedText, { baseText } = {}) => {
      const state = get()
      const previousContent = state.blocksById.get(intoId)?.content
      const merged = mergedTree(state, blockId, intoId, mergedText)
      if (previousContent === undefined || merged === null) return false
      const save = queueSave(intoId, baseText)
      const earlier = [heldBlocks.get(blockId), heldBlocks.get(intoId)]
      const spaceId = useSpaceStore.getState().currentSpaceId
      set({ blocks: merged.blocks, blocksById: buildBlocksById(merged.blocks) })
      const settle = hold([intoId])
      const recorded = holdUndo(state.rootParentId)
      // The merge deletes `blockId`: a save of it still queued would find it gone.
      const turn = inTurn([save.earlier, savesOf([blockId]), ...earlier])
      const start = save.startFrom(turn ? (await turn)[0] : undefined)
      try {
        const resp = await retryOnPoolBusy(() =>
          commands.mergeBlocks({ blockId, intoId, mergedText, baseText: start.base }).then(unwrap),
        )
        save.settle({ text: mergedText, shown: resp.block.content, lastSaved: resp.block.content })
        settle()
        markSaved(intoId)
        adoptWrittenText(save, intoId, mergedText, resp.block.content)
        // Chips pointing at the merged-away block render deleted.
        useResolveStore.getState().markDeleted(spaceId, [blockId])
        notifyUndoNewAction(state.rootParentId, [
          ...resp.op_refs,
          ...(await leaveListIfTextDid(intoId, previousContent, mergedText)),
        ])
        // The backend moved a child this store had not loaded, or a load whose
        // snapshot predated the merge brought the block back.
        const movedIds = resp.moves.map((move) => move.block_id)
        if (movedIds.join() !== merged.childIds.join() || get().blocksById.has(blockId)) {
          await get().load()
        }
        return true
      } catch (err) {
        save.settle(changedFrom(start.before, previousContent, mergedText))
        settle()
        // Exact restore when nothing landed since; otherwise reload, so a
        // concurrent write is not clobbered.
        let needsReload = false
        set((current) => {
          if (current.blocks === merged.blocks) {
            return { blocks: state.blocks, blocksById: state.blocksById }
          }
          needsReload = true
          return {}
        })
        if (needsReload) await get().load()
        logger.error('page-blocks', 'Failed to merge blocks', { blockId, intoId }, err)
        notify.error(i18n.t('blockTree.mergeBlocksFailed'))
        return false
      } finally {
        recorded()
      }
    },

    reorder: (blockId: string, newIndex: number) =>
      optimisticWrite<MoveAnswer, boolean>(blockId, ({ blocks, rootParentId }) => {
        const block = blocks.find((b) => b.id === blockId)
        if (!block) return { skip: false }
        const parentId = block.parent_id

        // `newIndex` is a slot among the block's other siblings, `siblingSlot`
        // counts self; at the block's own slot the two agree, so equality means
        // a no-op.
        const currentSlot = siblingSlot(blocks, block)
        if (newIndex === currentSlot) return { skip: true }

        return {
          // A same-parent reorder splices locally before the IPC, without a
          // load(); the rank heals on resolve.
          splice: (state) => {
            const cur = state.blocks
            const curBlock = cur.find((b) => b.id === blockId) as FlatBlock
            const descendants = getDragDescendants(cur, blockId)
            const movedSet = new Set([blockId, ...descendants])
            const movedItems = cur.filter((b) => movedSet.has(b.id))
            const remaining = cur.filter((b) => !movedSet.has(b.id))
            // One id-to-index map for the repeated anchor lookups.
            const remainingIndex = buildIndexById(remaining)

            // The flat index of the `newIndex`-th sibling, or past the last
            // sibling's subtree.
            const siblingsRemaining = remaining.filter(
              (b) => (b.parent_id ?? null) === (parentId ?? null) && b.depth === curBlock.depth,
            )
            let insertAt: number
            if (newIndex >= siblingsRemaining.length) {
              const lastSib = siblingsRemaining.at(-1)
              if (lastSib) {
                const lastSibDesc = getDragDescendants(remaining, lastSib.id, remainingIndex)
                insertAt = (remainingIndex.get(lastSib.id) ?? -1) + 1
                while (
                  insertAt < remaining.length &&
                  lastSibDesc.has((remaining[insertAt] as FlatBlock).id)
                ) {
                  insertAt++
                }
              } else {
                // No siblings left: right after the parent, or first at root.
                insertAt = parentId == null ? 0 : (remainingIndex.get(parentId) ?? -1) + 1
              }
            } else {
              const anchor = siblingsRemaining[newIndex] as FlatBlock
              insertAt = remainingIndex.get(anchor.id) ?? -1
            }

            const newBlocks = [...remaining]
            newBlocks.splice(insertAt, 0, ...movedItems)
            return { blocks: newBlocks }
          },
          send: () =>
            retryOnPoolBusy(() => commands.moveBlock(blockId, parentId, newIndex).then(unwrap)),
          commit: async (resp, spliced) => {
            // A different parent echoed means the guess was wrong: reload.
            if ((resp.new_parent_id ?? null) !== (parentId ?? null)) await get().load()
            else await reconcileProvisionalMoveSuccess(set, get, spliced, resp.new_position)
            notifyUndoNewAction(rootParentId, resp.op_refs)
            return true
          },
          failed: (err) => {
            logger.error('page-blocks', 'Failed to reorder block', { blockId }, err)
            notify.error(i18n.t('error.reorderBlockFailed'))
            return false
          },
        }
      }),

    moveToParent: (blockId: string, newParentId: string | null, newIndex: number) =>
      optimisticWrite<MoveAnswer, boolean>(blockId, ({ rootParentId, blocks }) => {
        // Splice optimistically only when the block is loaded and the target is
        // root or a loaded block outside the moved subtree; a caller can
        // still ask for its own subtree. Otherwise move, then reload.
        const block = blocks.find((b) => b.id === blockId)
        const descendants = block ? getDragDescendants(blocks, blockId) : null
        const newParentBlock = newParentId == null ? null : blocks.find((b) => b.id === newParentId)
        const canSplice =
          block != null &&
          descendants != null &&
          (newParentId == null ||
            (newParentBlock != null &&
              newParentBlock.id !== blockId &&
              !descendants.has(newParentBlock.id)))

        const send = () =>
          retryOnPoolBusy(() => commands.moveBlock(blockId, newParentId, newIndex).then(unwrap))
        const failed = (err: unknown) => {
          logger.error('page-blocks', 'Failed to move block to new parent', { blockId }, err)
          notify.error(i18n.t('error.moveBlockFailed'))
          return false
        }
        if (!canSplice) {
          return {
            send,
            commit: async (resp: MoveAnswer) => {
              await get().load()
              notifyUndoNewAction(rootParentId, resp.op_refs)
              return true
            },
            failed,
          }
        }

        return {
          splice: (state) => {
            const cur = state.blocks
            const curBlock = cur.find((b) => b.id === blockId) as FlatBlock
            const curDescendants = getDragDescendants(cur, blockId)
            const movedSet = new Set([blockId, ...curDescendants])

            const targetParent =
              newParentId == null
                ? null
                : (cur.find((p) => p.id === newParentId) as FlatBlock | undefined)
            const newDepth = newParentId == null ? 0 : (targetParent?.depth ?? curBlock.depth) + 1
            const delta = newDepth - curBlock.depth

            // The subtree shifts by `delta`; descendants keep their objects
            // when the depth does not change.
            const movedItems: FlatBlock[] = cur
              .filter((b) => movedSet.has(b.id))
              .map((b) => {
                if (b.id === blockId) {
                  return Object.assign({}, b, { depth: newDepth, parent_id: newParentId })
                }
                return delta === 0 ? b : Object.assign({}, b, { depth: b.depth + delta })
              })

            const remaining = cur.filter((b) => !movedSet.has(b.id))
            const remainingIndex = buildIndexById(remaining)

            // Sibling-slot insertion as in `reorder`, among the target's children.
            const siblingsRemaining = remaining.filter(
              (b) => (b.parent_id ?? null) === (newParentId ?? null) && b.depth === newDepth,
            )
            let insertAt: number
            if (newIndex >= siblingsRemaining.length) {
              const lastSib = siblingsRemaining.at(-1)
              if (lastSib) {
                const lastSibDesc = getDragDescendants(remaining, lastSib.id, remainingIndex)
                insertAt = (remainingIndex.get(lastSib.id) ?? -1) + 1
                while (
                  insertAt < remaining.length &&
                  lastSibDesc.has((remaining[insertAt] as FlatBlock).id)
                ) {
                  insertAt++
                }
              } else {
                // No siblings left: right after the parent, or first at root.
                insertAt = newParentId == null ? 0 : (remainingIndex.get(newParentId) ?? -1) + 1
              }
            } else {
              const anchor = siblingsRemaining[newIndex] as FlatBlock
              insertAt = remainingIndex.get(anchor.id) ?? -1
            }

            const newBlocks = [...remaining]
            newBlocks.splice(insertAt, 0, ...movedItems)
            return { blocks: newBlocks }
          },
          send,
          commit: async (resp, spliced) => {
            // A different parent echoed means the guess was wrong: reload.
            if ((resp.new_parent_id ?? null) !== (newParentId ?? null)) await get().load()
            else await reconcileProvisionalMoveSuccess(set, get, spliced, resp.new_position)
            notifyUndoNewAction(rootParentId, resp.op_refs)
            return true
          },
          failed,
        }
      }),

    moveBlocks: async (ids: string[], newParentId: string | null, newIndex: number) => {
      const { rootParentId } = get()
      if (ids.length === 0) return false

      // Move in document order, so the run keeps its order; drop ids that
      // vanished mid-gesture.
      const order = new Map(get().blocks.map((b, i) => [b.id, i] as const))
      const ordered = ids
        .filter((id) => order.has(id))
        .toSorted((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
      if (ordered.length === 0) return false

      try {
        const turn = inTurn([])
        if (turn) await turn
        // One IPC lands the run at consecutive slots in one transaction.
        // Loads are released before the reconcile, which may load.
        const resp = await retryOnPoolBusy(() =>
          commands.moveBlocksBatch(ordered, newParentId, newIndex).then(unwrap),
        ).finally(holdLoads())

        // Reconcile against commit-time state; null asks for a reload.
        let needsReload = false
        set((state) => {
          const next = reconcileBatchMove(state, resp.moves, ordered, newParentId, newIndex)
          if (!next) {
            needsReload = true
            return {}
          }
          return { blocks: next, blocksById: buildBlocksById(next) }
        })
        if (needsReload) await get().load()
        notifyUndoNewAction(rootParentId, resp.op_refs)
        return true
      } catch (err) {
        logger.error('page-blocks', 'Failed to move blocks', { ids, newParentId, newIndex }, err)
        notify.error(i18n.t('error.moveBlockFailed'))
        // No optimistic update and an all-or-nothing batch: nothing to roll
        // back, and restoring a snapshot would clobber concurrent writes.
        return false
      }
    },

    indent: (blockId: string) =>
      optimisticWrite<MoveAnswer, boolean>(blockId, ({ blocks, rootParentId }) => {
        // One id-to-index map for both lookups.
        const blocksIndex = buildIndexById(blocks)
        const idx = blocksIndex.get(blockId) ?? -1
        if (idx <= 0) return { skip: false }
        const block = blocks[idx]
        const prevSibling = findPrevSiblingAt(blocks, idx)
        if (!block || !prevSibling) return { skip: false }

        // Refuse, not just IPC-reject, an indent past `MAX_BLOCK_DEPTH`.
        if (indentTooDeep(blocks, blockId, prevSibling, blocksIndex)) {
          // A toast, so sighted users see why Tab did nothing; deduped across
          // key repeat.
          notify.error(i18n.t('error.maxNestingReached'), { id: 'max-nesting-reached' })
          return { skip: false }
        }

        // Indent appends: the slot is the previous sibling's child count.
        const prevChildCount = blocks.filter((b) => (b.parent_id ?? null) === prevSibling.id).length

        return {
          splice: (state) => {
            const cur = state.blocks
            const curPrev = cur.find((b) => b.id === prevSibling.id) as FlatBlock
            const newBlocks = computeIndentedBlocks(cur, blockId, curPrev)
            return { blocks: newBlocks }
          },
          send: () =>
            retryOnPoolBusy(() =>
              commands.moveBlock(blockId, prevSibling.id, prevChildCount).then(unwrap),
            ),
          commit: async (resp, spliced) => {
            // A different parent echoed means the splice diverged: reload.
            if (resp.new_parent_id !== prevSibling.id) await get().load()
            // `computeIndentedBlocks` gives the block `position: 1`, so indent
            // heals no position.
            else await reconcileProvisionalMoveSuccess(set, get, spliced, null)
            notifyUndoNewAction(rootParentId, resp.op_refs)
            return true
          },
          failed: (err) => {
            logger.error('page-blocks', 'Failed to indent block', { blockId }, err)
            notify.error(i18n.t('error.indentBlockFailed'))
            return false
          },
        }
      }),

    dedent: (blockId: string) =>
      optimisticWrite<MoveAnswer, boolean>(blockId, ({ blocks, blocksById, rootParentId }) => {
        const block = blocksById.get(blockId)
        if (!block?.parent_id) return { skip: false }

        const parent = blocksById.get(block.parent_id)
        if (!parent) return { skip: false }

        const newParentId = parent.parent_id
        // Dedent lands right after the parent among the grandparent's children.
        const newIndex = siblingSlot(blocks, parent) + 1

        return {
          splice: (state) => {
            const next = computeDedentedBlocks(state.blocks, blockId, parent.id, newParentId)
            return { blocks: next }
          },
          send: () =>
            retryOnPoolBusy(() => commands.moveBlock(blockId, newParentId, newIndex).then(unwrap)),
          commit: async (resp, spliced) => {
            // A different parent echoed means the splice diverged: reload.
            if ((resp.new_parent_id ?? null) !== (newParentId ?? null)) await get().load()
            else await reconcileProvisionalMoveSuccess(set, get, spliced, resp.new_position)
            notifyUndoNewAction(rootParentId, resp.op_refs)
            return true
          },
          failed: (err) => {
            logger.error('page-blocks', 'Failed to dedent block', { blockId }, err)
            notify.error(i18n.t('error.dedentBlockFailed'))
            return false
          },
        }
      }),

    moveUp: (blockId: string) =>
      optimisticWrite<MoveAnswer, boolean>(blockId, ({ blocks, blocksById, rootParentId }) => {
        const block = blocksById.get(blockId)
        if (!block) return { skip: false }

        const parentId = block.parent_id

        const siblings = blocks.filter(
          (b) => (b.parent_id ?? null) === (parentId ?? null) && b.depth === block.depth,
        )
        const sibIndex = siblings.findIndex((b) => b.id === blockId)
        if (sibIndex < 0) return { skip: false }

        const failed = (err: unknown) => {
          logger.error('page-blocks', 'Failed to move block up', { blockId }, err)
          notify.error(i18n.t('error.moveBlockUpFailed'))
          return false
        }

        // A first child pops out to just before its parent; a first
        // child at root has nowhere to go.
        if (sibIndex === 0) {
          if (parentId == null) return { skip: false }
          const parent = blocksById.get(parentId)
          if (!parent) return { skip: false }
          // Cross-parent: move, then reload.
          const newParentId = parent.parent_id ?? null
          const newIndex = siblingSlot(blocks, parent)
          return {
            send: () =>
              retryOnPoolBusy(() =>
                commands.moveBlock(blockId, newParentId, newIndex).then(unwrap),
              ),
            commit: async (resp: MoveAnswer) => {
              await get().load()
              notifyUndoNewAction(rootParentId, resp.op_refs)
              return true
            },
            failed,
          }
        }

        const prevSibling = siblings[sibIndex - 1] as FlatBlock
        // Swap with the previous sibling.
        const newIndex = sibIndex - 1

        return {
          splice: (state) => {
            const cur = state.blocks
            const movedDescendants = getDragDescendants(cur, blockId)
            const movedSet = new Set([blockId, ...movedDescendants])
            const movedItems = cur.filter((b) => movedSet.has(b.id))
            const remaining = cur.filter((b) => !movedSet.has(b.id))
            // A block's descendants follow it in the flat array, so its index
            // is already before the whole subtree.
            const insertAt = remaining.findIndex((b) => b.id === prevSibling.id)
            const newBlocks = [...remaining]
            newBlocks.splice(insertAt, 0, ...movedItems)
            return { blocks: newBlocks }
          },
          send: () =>
            retryOnPoolBusy(() => commands.moveBlock(blockId, parentId, newIndex).then(unwrap)),
          commit: async (resp, spliced) => {
            if ((resp.new_parent_id ?? null) !== (parentId ?? null)) await get().load()
            else await reconcileProvisionalMoveSuccess(set, get, spliced, resp.new_position)
            notifyUndoNewAction(rootParentId, resp.op_refs)
            return true
          },
          failed,
        }
      }),

    moveDown: (blockId: string) =>
      optimisticWrite<MoveAnswer, boolean>(blockId, ({ blocks, blocksById, rootParentId }) => {
        const block = blocksById.get(blockId)
        if (!block) return { skip: false }

        const parentId = block.parent_id

        const siblings = blocks.filter(
          (b) => (b.parent_id ?? null) === (parentId ?? null) && b.depth === block.depth,
        )
        const sibIndex = siblings.findIndex((b) => b.id === blockId)
        if (sibIndex < 0) return { skip: false }

        const failed = (err: unknown) => {
          logger.error('page-blocks', 'Failed to move block down', { blockId }, err)
          notify.error(i18n.t('error.moveBlockDownFailed'))
          return false
        }

        // A last child pops out to just after its parent; a last child
        // at root has nowhere to go.
        if (sibIndex >= siblings.length - 1) {
          if (parentId == null) return { skip: false }
          const parent = blocksById.get(parentId)
          if (!parent) return { skip: false }
          // Cross-parent: move, then reload.
          const newParentId = parent.parent_id ?? null
          const newIndex = siblingSlot(blocks, parent) + 1
          return {
            send: () =>
              retryOnPoolBusy(() =>
                commands.moveBlock(blockId, newParentId, newIndex).then(unwrap),
              ),
            commit: async (resp: MoveAnswer) => {
              await get().load()
              notifyUndoNewAction(rootParentId, resp.op_refs)
              return true
            },
            failed,
          }
        }

        const nextSibling = siblings[sibIndex + 1] as FlatBlock
        // Slots exclude the block: once it vacates `sibIndex` the next sibling
        // slides there, so landing after it is `sibIndex + 1`.
        const newIndex = sibIndex + 1

        return {
          splice: (state) => {
            const cur = state.blocks
            // Re-insert after the next sibling's subtree.
            const movedDescendants = getDragDescendants(cur, blockId)
            const movedSet = new Set([blockId, ...movedDescendants])
            const movedItems = cur.filter((b) => movedSet.has(b.id))
            const remaining = cur.filter((b) => !movedSet.has(b.id))
            const remainingIndex = buildIndexById(remaining)
            const nextDescendants = getDragDescendants(remaining, nextSibling.id, remainingIndex)
            let insertAt = (remainingIndex.get(nextSibling.id) ?? -1) + 1
            while (
              insertAt < remaining.length &&
              nextDescendants.has((remaining[insertAt] as FlatBlock).id)
            ) {
              insertAt++
            }
            const newBlocks = [...remaining]
            newBlocks.splice(insertAt, 0, ...movedItems)
            return { blocks: newBlocks }
          },
          send: () =>
            retryOnPoolBusy(() => commands.moveBlock(blockId, parentId, newIndex).then(unwrap)),
          commit: async (resp, spliced) => {
            if ((resp.new_parent_id ?? null) !== (parentId ?? null)) await get().load()
            else await reconcileProvisionalMoveSuccess(set, get, spliced, resp.new_position)
            notifyUndoNewAction(rootParentId, resp.op_refs)
            return true
          },
          failed,
        }
      }),

    pasteBlocks: async (
      anchorBlockId: string,
      input: PasteInput,
      splice?: PasteSplice,
      onPasted?: (content: string | null) => void,
    ) => {
      const { blocks, blocksById, rootParentId } = get()
      if (!blocksById.has(anchorBlockId)) return []
      const caretEnds = splice?.after === '' && splice.before !== '' && splice.remaining == null
      const below = caretEnds ? pasteAgainBelow(input.text, anchorBlockId, blocks) : null
      // The pickers hear of created names in the space the paste was made in.
      const spaceId = useSpaceStore.getState().currentSpaceId
      const done = sayPasting()
      try {
        const resp = await retryOnPoolBusy(() =>
          commands
            .pasteBlocks(below ?? anchorBlockId, input, below === null ? (splice ?? null) : null)
            .then(unwrap),
        )
        const merge = rootParentId !== null && openAction(rootParentId)?.takesPaste === true
        notifyUndoNewAction(rootParentId, resp.op_refs, undefined, { merge })
        announceCreatedNames(resp.blocks, spaceId)
        // A property line the paste kept as text, or a file gone since the copy, named.
        if (resp.warnings.length > 0) {
          notify.warning(i18n.t('blockTree.pasteDiffers'), {
            description: resp.warnings.join('\n'),
          })
        }
        const anchor = splice ? resp.blocks.find((b) => b.id === anchorBlockId) : undefined
        const content = anchor ? (anchor.content ?? '') : (splice?.remaining ?? null)
        // Before the reload, which keeps a focused block's text as the store holds it.
        if (content !== null) set((state) => withFields(state, anchorBlockId, { content }))
        onPasted?.(content)
        await get().load()
        const pasted = resp.blocks.filter((b) => b.block_type === 'content')
        const byId = new Map(pasted.map((b) => [b.id, b]))
        let top = pasted.at(-1)
        while (byId.has(top?.parent_id ?? '')) top = byId.get(top?.parent_id ?? '')
        if (top) rememberPaste(input.text, pasted.at(-1)?.id ?? top.id, top.id)
        return pasted.map((b) => b.id)
      } catch (err) {
        logger.error('page-blocks', 'Failed to paste blocks', { anchorBlockId }, err)
        notify.error(i18n.t('error.pasteBlocksFailed'))
        return []
      } finally {
        done()
      }
    },

    duplicateBlock: async (blockId: string) => {
      const { blocksById, rootParentId } = get()
      if (!blocksById.has(blockId)) return
      try {
        const resp = await retryOnPoolBusy(() => commands.duplicateBlock(blockId).then(unwrap))
        notifyUndoNewAction(rootParentId, resp.op_refs)
        await get().load()
      } catch (err) {
        logger.error('page-blocks', 'Failed to duplicate block', { blockId }, err)
        notify.error(i18n.t('blockTree.duplicateFailed'), {
          description: formatErrorForDisplay(err),
        })
      }
    },

    applyPageSource: async (
      source: string,
      baseSource: string,
      merge: boolean,
      lineIds: Array<string | null>,
    ): Promise<PageSourceReport> => {
      const { rootParentId } = get()
      if (rootParentId == null) throw new Error('applyPageSource needs a page')
      // As in `pasteBlocks`.
      const spaceId = useSpaceStore.getState().currentSpaceId
      const resp = await retryOnPoolBusy(() =>
        commands.applyPageSource(rootParentId, source, baseSource, merge, lineIds).then(unwrap),
      )
      notifyUndoNewAction(rootParentId, resp.op_refs)
      announceCreatedNames(resp.names_created, spaceId)
      // The front matter holds the page's icon.
      invalidatePageIcons()
      await get().load()
      return resp
    },

    appendBlock: (row: BlockRow) => {
      // The caller creates directly under the page, so depth 0.
      const newBlock: FlatBlock = { ...row, depth: 0 }
      // Derive the array and the Map from the same commit-time state.
      set((state) => ({
        blocks: [...state.blocks, newBlock],
        blocksById: cloneBlocksByIdWith(state.blocksById, [newBlock]),
      }))
    },
  }
}
