import type { TFunction } from 'i18next'
import { useCallback, useRef, useState } from 'react'
import type { StoreApi } from 'zustand'

import { cyclePriorityOnBlocks } from '@/components/block-tree/use-block-properties'
import type { OpRef } from '@/lib/bindings'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { clearListStyles } from '@/lib/list-style'
import { notifyPagesRemoved } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { setTodoStateBatch } from '@/lib/repeat-utils'
import { buildIndexById, computeSelectionRoots, getDragDescendants } from '@/lib/tree-utils'
import type { PageBlockState } from '@/stores/page-blocks'
import { MAX_REVERT_OPS, useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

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
  handleBatchSetPriority: () => Promise<void>
  handleBatchDelete: () => Promise<void>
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
  // Optimistic FE update — flip the badge instantly while the
  // batch round-trips. On failure the toast below says so;
  // the next page load will re-read the truthful state from the backend.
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
  // Cancelling a repeating task trashes the occurrence made from it, which may be on this page.
  if (state === 'CANCELLED') await pageStore.getState().load()
  // An id the backend silently skipped (missing / already-deleted) counts as
  // a fail too, so the user sees an honest summary.
  const failCount = ids.length - successCount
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
  notify.success(
    t('blockTree.setStateMessage', { successCount, state: state ?? t('task.noneState') }),
  )
  for (const [i, chunk] of chunks.entries()) {
    const made = chunk.filter((id) => madeTasks.has(id))
    if (made.length > 0) chunkRefs[i] = [...(chunkRefs[i] ?? []), ...(await clearLists(made))]
  }
  recordUndo()
  return true
}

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
  // `batchInProgress` (state) is surfaced to the UI (disables buttons in
  // BlockContextMenu). `batchInProgressRef` is the reentrancy guard — using a
  // ref here prevents cascade re-renders caused by rebuilding the useCallback
  // Identity on every flag flip (#).
  const [batchInProgress, setBatchInProgress] = useState(false)
  const batchInProgressRef = useRef(false)

  const handleBatchSetTodo = useCallback(
    async (state: string | null) => {
      if (batchInProgressRef.current) return
      batchInProgressRef.current = true
      setBatchInProgress(true)
      try {
        await setTodoStateOnBlocks(pageStore, rootParentId, selectedBlockIds, state, t)
        clearSelected()
      } finally {
        batchInProgressRef.current = false
        setBatchInProgress(false)
      }
    },
    [selectedBlockIds, clearSelected, rootParentId, t, pageStore],
  )

  // Cycle priority across the whole selection, each block from its own.
  const handleBatchSetPriority = useCallback(async () => {
    if (batchInProgressRef.current) return
    batchInProgressRef.current = true
    setBatchInProgress(true)
    try {
      await cyclePriorityOnBlocks(pageStore, rootParentId, selectedBlockIds)
      clearSelected()
    } finally {
      batchInProgressRef.current = false
      setBatchInProgress(false)
    }
  }, [selectedBlockIds, clearSelected, rootParentId, pageStore])

  const handleBatchDelete = useCallback(async () => {
    if (batchInProgressRef.current) return
    batchInProgressRef.current = true
    setBatchInProgress(true)
    try {
      // A folded heading takes the siblings its fold hides.
      const ids = [
        ...new Set(selectedBlockIds.flatMap((id) => [id, ...(foldedSiblings?.(id) ?? [])])),
      ]
      // Captured HERE, alongside `ids` and before the
      // `removeMany` await below, not read fresh off the store after it. Same
      // value-at-the-moment-the-user-acted discipline the `currentSpaceId`
      // prop above is for: a reload or navigation mid-flight can replace the
      // store's rows before the delete answers, and the page-subset fan-out
      // (below) classifies `ids` through this snapshot. A swapped-in store
      // holds a different id space, so a stale lookup could only drop an id
      // from that subset, never add a wrong one; `affected_page_ids` already
      // reports every page the delete removed, and this snapshot only adds
      // ids the backend SKIPPED (missing, or soft-deleted by a concurrent
      // write), which were not live pages anyway.
      const { blocks, blocksById } = pageStore.getState()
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
        const pageId = rootParentId
        notify.success(t('blockTree.deletedMessageUndo', { count: deleted.length }), {
          duration: 5000,
          action: {
            label: t('action.undo'),
            onClick: () => {
              void useUndoStore
                .getState()
                .undoDeleteOf(pageId, opRefs, () => pageStore.getState().load())
            },
          },
        })
      } else {
        notify.success(t('blockTree.deletedMessageUndo', { count: deleted.length }))
      }
    } finally {
      batchInProgressRef.current = false
      setBatchInProgress(false)
    }
  }, [selectedBlockIds, clearSelected, rootParentId, t, pageStore, currentSpaceId, foldedSiblings])

  return {
    batchDeleteConfirm,
    batchInProgress,
    setBatchDeleteConfirm,
    handleBatchSetTodo,
    handleBatchSetPriority,
    handleBatchDelete,
  }
}
