/**
 * useBlockReschedule — typed wrappers around setDueDate / setScheduledDate.
 *
 * Centralizes the per-block reschedule IPC calls so consumers don't
 * call the generated bindings directly. Each callback wraps the IPC
 * with structured logger.warn on failure (no silent .catch()) and
 * re-throws so callers retain their existing error handling.
 *
 * Pairs with usePropertySave and useBatchAttachments. `reschedule()`
 * owns the "decide due vs scheduled, then setX" decision for
 * `BlockListItem` and `RescheduleDropZone`.
 */

import { useCallback } from 'react'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'

type RescheduleField = 'due_date' | 'scheduled_date'

export interface UseBlockRescheduleReturn {
  /** Set or clear (date=null) the due_date property for a block. Throws on failure (callers should handle). */
  setDueDate: (blockId: string, date: string | null) => Promise<void>
  /** Set or clear (date=null) the scheduled_date property for a block. Throws on failure. */
  setScheduledDate: (blockId: string, date: string | null) => Promise<void>
  /**
   * Move a block to `date`. `from` is the day it stood under: the dates that
   * equal it move, both when both do, or the block would stay on that day.
   * Without one, or with no date on it, the scheduled date moves when it is
   * the only one, else the due date; also when `getBlock` fails.
   *
   * Each written field is patched into every mounted page store that owns the
   * block. Throws if a setter fails, leaving that field in those stores alone.
   */
  reschedule: (blockId: string, date: string, from?: string) => Promise<void>
}

// Date chips read the native date column from the page store, and no
// `block:properties-changed` target writes native columns back into it.
function patchOwningPageStores(blockId: string, field: RescheduleField, date: string): void {
  forEachPageStore((_pageId, store) => {
    if (!storeOwnsBlock(store, blockId)) return
    store.setState((s) => ({
      blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, [field]: date } : b)),
    }))
  })
}

/** Holds the loads of every mounted page until the returned call. */
function holdPageLoads(): () => void {
  const releases: (() => void)[] = []
  forEachPageStore((_pageId, store) => {
    releases.push(store.getState().holdLoads())
  })
  return () => {
    for (const release of releases) release()
  }
}

export function useBlockReschedule(): UseBlockRescheduleReturn {
  const setDue = useCallback(async (blockId: string, date: string | null) => {
    try {
      unwrap(await commands.setDueDate(blockId, date).finally(holdPageLoads()))
    } catch (err) {
      logger.warn('useBlockReschedule', 'setDueDate failed', { blockId, date }, err)
      throw err
    }
  }, [])

  const setScheduled = useCallback(async (blockId: string, date: string | null) => {
    try {
      unwrap(await commands.setScheduledDate(blockId, date).finally(holdPageLoads()))
    } catch (err) {
      logger.warn('useBlockReschedule', 'setScheduledDate failed', { blockId, date }, err)
      throw err
    }
  }, [])

  const reschedule = useCallback(
    async (blockId: string, date: string, from?: string): Promise<void> => {
      let fields: RescheduleField[] = ['due_date']
      try {
        const block = unwrap(await commands.getBlock(blockId))
        const onFrom = (['due_date', 'scheduled_date'] as const).filter(
          (field) => from !== undefined && block[field] === from,
        )
        if (onFrom.length > 0) fields = onFrom
        else if (block.scheduled_date && !block.due_date) fields = ['scheduled_date']
      } catch (err) {
        logger.warn(
          'useBlockReschedule',
          'reschedule getBlock lookup failed; falling back to setDueDate',
          { blockId },
          err,
        )
      }
      for (const field of fields) {
        await (field === 'due_date' ? setDue : setScheduled)(blockId, date)
        patchOwningPageStores(blockId, field, date)
      }
    },
    [setDue, setScheduled],
  )

  return { setDueDate: setDue, setScheduledDate: setScheduled, reschedule }
}
