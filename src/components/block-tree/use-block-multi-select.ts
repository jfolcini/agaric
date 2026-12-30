import type { TFunction } from 'i18next'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { StoreApi } from 'zustand'

import { setColumnOnBlocks } from '@/components/block-tree/use-block-properties'
import { moveTasks, tagBlocks } from '@/hooks/block-value-write'
import { offerUndo, takeBack } from '@/hooks/undo-message'
import { NO_DATE } from '@/hooks/useDropDay'
import { shownText } from '@/hooks/useUndoShortcuts'
import type { OpRef, TagCacheRow } from '@/lib/bindings'
import { inChunks, MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { markTreeInteracted } from '@/lib/last-interacted-tree'
import { clearListStyles } from '@/lib/list-style'
import { notifyPagesRemoved } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { setTodoStateBatch } from '@/lib/repeat-utils'
import { buildIndexById, computeSelectionRoots, getDragDescendants } from '@/lib/tree-utils'
import type { PageBlockState } from '@/stores/page-blocks'
import { MAX_REVERT_OPS, useUndoStore } from '@/stores/undo'
import { holdUndo, openAction } from '@/stores/undo-holds'

export interface UseBlockMultiSelectParams {
  /**
   * Only ids `pageStore` holds. The selection is global and survives a
   * journal day or space change, and the backend checks neither page nor
   * space, so the caller (`BlockTree`) narrows it before a batch can hit
   * blocks on no screen.
   */
  selectedBlockIds: string[]
  clearSelected: () => void
  rootParentId: string | null
  pageStore: StoreApi<PageBlockState>
  /**
   * The ORIGIN space of everything this hook removes, for the `[[`
   * picker's name-cache eviction in `handleBatchDelete`. A PROP, mirroring
   * `PageBrowserBatchToolbar`'s `currentSpaceId`, rather than a
   * `useSpaceStore.getState()` read taken at emit time: the space an event is
   * labelled with must be the one that was live when the user acted, and a
   * fresh read after the await would label the batch with whatever space the
   * user switched to while the IPC was in flight — the "worse than no
   * scoping" mislabelling `src/lib/name-change-bus.ts` warns about. Closing
   * over the prop and listing it in the delete callback's dep array is what
   * pins it (see the long note in `handleTrash`). `null` (space unhydrated)
   * publishes nothing inside `notifyPagesRemoved`.
   */
  currentSpaceId: string | null
  t: TFunction
  /**
   * The siblings a collapsed heading hides
   * (`useBlockCollapse`): the batch delete takes them with it.
   */
  foldedSiblings?: ((blockId: string) => string[]) | undefined
}

export interface UseBlockMultiSelectReturn {
  batchDeleteConfirm: boolean
  batchInProgress: boolean
  setBatchDeleteConfirm: (v: boolean) => void
  handleBatchSetTodo: (state: string | null) => Promise<void>
  /** Set one priority on every selected block, or none with `null`. */
  handleBatchSetPriority: (priority: string | null) => Promise<void>
  /** Give every selected block the date `day` (`YYYY-MM-DD`), or none with `null`. */
  handleBatchSetDate: (day: string | null) => Promise<void>
  handleBatchAddTag: (tag: TagCacheRow) => Promise<void>
  handleBatchDelete: () => Promise<void>
  /** How many blocks that are not selected *Delete* takes too: those inside the selected ones. */
  countInsideSelection: () => number
  /** Run a batch after the ones before it have answered. */
  inTurn: (batch: () => Promise<unknown>) => Promise<void>
}

/**
 * Set task state `state` on every block of `ids`, as the batch toolbar does in
 * block mode and the block menu's bulk form in page mode, in chunks of the
 * backend's id cap, then say how many it set or failed to. Resolves whether it
 * set every one. A task is a list kind: once every one is set, the
 * blocks it made tasks lose their list style through `clearLists`, page
 * mode's own in page mode; a refused write clears none. Each chunk's refs,
 * both writes', go in undo entries of at most what one `undo_ops`
 * takes, so an undo takes back these and no later write.
 */
export async function setTodoStateOnBlocks(
  pageStore: StoreApi<PageBlockState>,
  rootParentId: string | null,
  ids: string[],
  state: string | null,
  t: TFunction,
  clearLists: (ids: string[]) => Promise<OpRef[]> | OpRef[] = clearListStyles,
): Promise<boolean> {
  const recorded = holdUndo(rootParentId)
  try {
    return await writeTodoStates(pageStore, rootParentId, ids, state, t, clearLists)
  } finally {
    recorded()
  }
}

/** How many blocks each action has set so far, on every day of a journal view: one toast tells of it all. */
const stateChanges = new WeakMap<object, { count: number; toast?: string | number }>()

async function writeTodoStates(
  pageStore: StoreApi<PageBlockState>,
  rootParentId: string | null,
  ids: string[],
  state: string | null,
  t: TFunction,
  clearLists: (ids: string[]) => Promise<OpRef[]> | OpRef[],
): Promise<boolean> {
  const idSet = new Set(ids)
  const { blocksById } = pageStore.getState()
  const madeTasks = new Set(
    state === null ? [] : ids.filter((id) => (blocksById.get(id)?.todo_state ?? null) === null),
  )
  // Optimistic: flip the badge at once, while the batch round-trips.
  const release = pageStore.getState().holdLoads()
  pageStore.setState((s) => ({
    blocks: s.blocks.map((b) => (idSet.has(b.id) ? { ...b, todo_state: state } : b)),
  }))
  // Each chunk's per-block op_log appends and materialised
  // `blocks.todo_state` writes share one IMMEDIATE tx in the backend.
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += MAX_BATCH_BLOCK_IDS) {
    chunks.push(ids.slice(i, i + MAX_BATCH_BLOCK_IDS))
  }
  let successCount = 0
  const chunkRefs: OpRef[][] = []
  try {
    for (const chunk of chunks) {
      const set = await setTodoStateBatch(chunk, state)
      successCount += set.updated
      chunkRefs.push(set.op_refs)
    }
  } catch {
    // Counted below: every id of the refused chunk and of the chunks after it.
  } finally {
    release()
  }
  // An id the backend silently skipped (missing / already-deleted) counts as
  // a fail too, so the user sees an honest summary.
  const failCount = ids.length - successCount
  // Put back the badge of a block the batch did not write. Cancelling a repeating task
  // trashes the occurrence made from it, which may be on this page.
  if (failCount > 0 || state === 'CANCELLED') await pageStore.getState().load()
  // A block's write appends more than one op (its timestamps, its list style).
  const recordUndo = () => {
    if (!rootParentId) return
    for (const refs of chunkRefs)
      for (let i = 0; i < refs.length; i += MAX_REVERT_OPS)
        useUndoStore.getState().onNewAction(rootParentId, refs.slice(i, i + MAX_REVERT_OPS))
  }
  if (failCount > 0) {
    recordUndo()
    notify.error(t('blockTree.updateFailedMessage', { failCount, totalCount: ids.length }))
    return false
  }
  const action = (rootParentId && openAction(rootParentId)) || {}
  const all = stateChanges.get(action) ?? { count: 0 }
  stateChanges.set(action, all)
  all.count += successCount
  // One block changes under the eyes of who changed it.
  if (all.count > 1) {
    all.toast = notify.success(
      t('blockTree.setStateMessage', { count: all.count, state: state ?? t('task.noneState') }),
      all.toast === undefined ? undefined : { id: all.toast },
    )
  }
  for (const [i, chunk] of chunks.entries()) {
    const made = chunk.filter((id) => madeTasks.has(id))
    if (made.length > 0) chunkRefs[i] = [...(chunkRefs[i] ?? []), ...(await clearLists(made))]
  }
  recordUndo()
  return true
}

/** What each action has deleted so far, on every day of a journal view: one toast tells of it all. */
const deletions = new WeakMap<object, { id: string; count: number; on: string[]; refs: OpRef[] }>()

export function useBlockMultiSelect({
  selectedBlockIds,
  clearSelected,
  rootParentId,
  pageStore,
  currentSpaceId,
  t,
  foldedSiblings,
}: UseBlockMultiSelectParams): UseBlockMultiSelectReturn {
  const [batchDeleteConfirm, setBatchDeleteConfirm] = useState(false)

  // A click elsewhere in the view ends the selection: not on a block, which edits or selects
  // it, nor on a control in another list's row. The bar, menus, dialogs and toasts are outside
  // the view. In the bubble phase: dnd-kit stops the click a drag ends in at the document's
  // capture phase.
  const hasSelection = selectedBlockIds.length > 0
  useEffect(() => {
    if (!hasSelection) return
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element
      if (target.closest('#main-content') === null) return
      if (target.closest('li[data-block-id], :is(li, tr) button') === null) clearSelected()
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [hasSelection, clearSelected])

  // How many batches have yet to answer: *Delete* and *Move to page…* are off until none has.
  const [running, setRunning] = useState(0)
  const lastBatch = useRef<Promise<void>>(Promise.resolve())
  const deleting = useRef(false)

  // The selection stays, so a second change can come before the first is written: it goes after it.
  const inTurn = useCallback(
    async (batch: () => Promise<unknown>) => {
      markTreeInteracted(pageStore)
      setRunning((n) => n + 1)
      const run = lastBatch.current.then(batch)
      lastBatch.current = run.then(
        () => undefined,
        () => undefined,
      )
      try {
        await run
      } finally {
        setRunning((n) => n - 1)
      }
    },
    [pageStore],
  )

  const handleBatchSetTodo = useCallback(
    (state: string | null) =>
      inTurn(() => setTodoStateOnBlocks(pageStore, rootParentId, selectedBlockIds, state, t)),
    [inTurn, selectedBlockIds, rootParentId, t, pageStore],
  )

  const handleBatchSetPriority = useCallback(
    (priority: string | null) =>
      inTurn(() =>
        setColumnOnBlocks(pageStore, rootParentId, selectedBlockIds, 'priority', () => priority),
      ),
    [inTurn, selectedBlockIds, rootParentId, pageStore],
  )

  /** The selected rows as the store has them now, in what one batch command and one undo take. */
  const selectedRows = useCallback(() => {
    const { blocksById } = pageStore.getState()
    const rows = selectedBlockIds.flatMap((id) => blocksById.get(id) ?? [])
    // Half the cap: clearing writes both dates of a block.
    return inChunks(rows, MAX_BATCH_BLOCK_IDS / 2)
  }, [selectedBlockIds, pageStore])

  const handleBatchSetDate = useCallback(
    (day: string | null) =>
      inTurn(async () => {
        for (const rows of selectedRows())
          await moveTasks(
            rows.map((task) => ({ task, fields: [] })),
            day ?? NO_DATE,
          )
      }),
    [inTurn, selectedRows],
  )

  const handleBatchAddTag = useCallback(
    (tag: TagCacheRow) =>
      inTurn(async () => {
        for (const rows of selectedRows()) await tagBlocks(rows, tag)
      }),
    [inTurn, selectedRows],
  )

  // A folded heading takes the siblings its fold hides.
  const idsToDelete = useCallback(
    () => [...new Set(selectedBlockIds.flatMap((id) => [id, ...(foldedSiblings?.(id) ?? [])]))],
    [selectedBlockIds, foldedSiblings],
  )

  const countInsideSelection = useCallback(() => {
    const { blocks } = pageStore.getState()
    const ids = idsToDelete()
    const taken = new Set(ids)
    const indexById = buildIndexById(blocks)
    for (const root of computeSelectionRoots(blocks, ids)) {
      for (const id of getDragDescendants(blocks, root, indexById)) taken.add(id)
    }
    return taken.size - selectedBlockIds.length
  }, [idsToDelete, pageStore, selectedBlockIds])

  const handleBatchDelete = useCallback(async () => {
    if (deleting.current) return
    const ids = idsToDelete()
    // The rows as they are at the click: a reload while this waits its turn can replace them.
    const { blocks, blocksById } = pageStore.getState()
    deleting.current = true
    await inTurn(async () => {
      // Only the roots go to the backend, which cascades each root's subtree:
      // a selected descendant would cost an id of the batch cap and an op the
      // toast's Undo would then fail to take back after its ancestor's.
      const roots = computeSelectionRoots(blocks, ids)
      const { failed, affectedPageIds, opRefs } = await pageStore.getState().removeMany(roots)
      // A refused root keeps every selected block under it.
      const kept = new Set(failed)
      const indexById = buildIndexById(blocks)
      for (const root of failed) {
        for (const descendantId of getDragDescendants(blocks, root, indexById))
          kept.add(descendantId)
      }
      const deleted = ids.filter((id) => !kept.has(id))
      if (deleted.length > 0) {
        // Evict every PAGE this delete removed from the `[[` picker's
        // per-space name cache, which is filled once per space from
        // `list_all_pages_in_space` and has no other delete signal; the sibling
        // `PageBrowserBatchToolbar.handleTrash` publishes for the same cache
        // over the same command. The policy (de-duplicate, budget the fan-out
        // against what is actually emitted, skip with no active space) is
        // `notifyPagesRemoved`, shared with that toolbar rather than copied.
        //
        // The cohort is the UNION of two halves, published under DIFFERENT
        // scopes (the cascade is space-less, see notifyPageRemoved):
        //
        //  - `affectedPageIds` — the backend's page membership of the cascade.
        //    The cascade walks `parent_id` with no page-boundary stop, so
        //    deleting a block tombstones nested PAGES the user never selected,
        //    which only the backend can see: the store holds only the loaded
        //    page's rows, not the subtree of a nested page.
        //  - the PAGE subset of the deleted selection — a selected id the
        //    backend SKIPPED is absent from the reported cohort but was in the
        //    user's selection and is not a live page either way.
        //
        // The PAGE SUBSET, not the selection wholesale: unlike the toolbar's,
        // a block-tree selection is mostly CONTENT rows, which the picker
        // never offers. Publishing them would fire O(listeners x pages) of
        // synchronous work per id that cannot match anything, and a routine
        // 30-block content delete would exceed `NAME_CACHE_FANOUT_MAX_IDS` and
        // skip the pages it did remove.
        const selectedPageIds = new Set<string>()
        for (const id of deleted) {
          if (blocksById.get(id)?.block_type === 'page') selectedPageIds.add(id)
        }
        notifyPagesRemoved(selectedPageIds, currentSpaceId, affectedPageIds)
      }
      clearSelected()
      setBatchDeleteConfirm(false)
      if (deleted.length < ids.length) {
        notify.error(
          t('blockTree.deleteFailedMessage', {
            failCount: ids.length - deleted.length,
            totalCount: ids.length,
          }),
        )
      } else if (rootParentId) {
        // One Undo for the whole batch, as a single block's delete offers.
        const action = openAction(rootParentId) ?? {}
        const all = deletions.get(action) ?? {
          id: `deleted-${deleted[0]}`,
          count: 0,
          on: [],
          refs: [],
        }
        deletions.set(action, all)
        all.count += deleted.length
        all.on.push(rootParentId)
        all.refs.push(...opRefs)
        const text =
          all.count === 1 ? shownText(blocksById.get(deleted[0] as string)?.content ?? '') : ''
        const message =
          text === ''
            ? t('blockTree.deletedMessageUndo', { count: all.count })
            : t('undo.deleted', { text })
        const { id, on, refs } = all
        offerUndo(message, refs, () => void takeBack(on, refs), { id, kind: 'success' })
      } else {
        notify.success(t('blockTree.deletedMessageUndo', { count: deleted.length }))
      }
    }).finally(() => {
      deleting.current = false
    })
  }, [inTurn, idsToDelete, clearSelected, rootParentId, t, pageStore, currentSpaceId])

  return {
    batchDeleteConfirm,
    batchInProgress: running > 0,
    setBatchDeleteConfirm,
    handleBatchSetTodo,
    handleBatchSetPriority,
    handleBatchSetDate,
    handleBatchAddTag,
    handleBatchDelete,
    countInsideSelection,
    inTurn,
  }
}
