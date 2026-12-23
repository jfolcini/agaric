/**
 * The one write of a task's due and scheduled dates from outside the editor: a
 * task row, its menu, a drop on another day, the property drawer.
 */

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { BlockRow, OpRef } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'

export const RESCHEDULE_FIELDS = ['due_date', 'scheduled_date'] as const
export type RescheduleField = (typeof RESCHEDULE_FIELDS)[number]

/** The dates to write, `YYYY-MM-DD`; `null` clears one, and one left out stays. */
export type TaskDates = Partial<Record<RescheduleField, string | null>>

/** Beside the block's id in a drag: the fields a drop moves, comma-separated. */
export const RESCHEDULE_FIELDS_DRAG_TYPE = 'application/x-block-reschedule-fields'

/**
 * `fields` of a task moved to `date`; without them its scheduled date moves
 * when that is the only one it has, else the due date.
 */
export function movedDates(
  task: { [F in RescheduleField]?: BlockRow[F] | undefined },
  date: string,
  fields: readonly RescheduleField[] = [],
): TaskDates {
  if (fields.length > 0) return Object.fromEntries(fields.map((field) => [field, date]))
  return task.scheduled_date && !task.due_date ? { scheduled_date: date } : { due_date: date }
}

// Date chips read the native date column from the page store, and no
// `block:properties-changed` target writes native columns back into it.
function patchOwningPageStores(blockId: string, dates: TaskDates): void {
  forEachPageStore((_pageId, store) => {
    if (!storeOwnsBlock(store, blockId)) return
    store.setState((s) => ({
      blocks: s.blocks.map((b) => (b.id === blockId ? { ...b, ...dates } : b)),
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

/**
 * Write `dates` on a task, and into every mounted page that shows it. Returns
 * the write's ops, which `recordBlockWrite` makes undoable. Throws on failure.
 */
export async function rescheduleTask(
  task: Pick<BlockRow, 'id'>,
  dates: TaskDates,
): Promise<OpRef[]> {
  const refs: OpRef[] = []
  for (const field of RESCHEDULE_FIELDS) {
    const date = dates[field]
    if (date === undefined) continue
    try {
      const set = unwrap(
        await commands.setPropertyBatch([task.id], field, date).finally(holdPageLoads()),
      )
      if (set.updated === 0) throw new Error(`no block ${task.id} to date`)
      refs.push(...set.op_refs)
      patchOwningPageStores(task.id, { [field]: date })
    } catch (err) {
      // The due date is written: its ops go back, so it can still be undone.
      if (refs.length === 0) throw err
      logger.warn('useBlockReschedule', 'the second date was not written', { id: task.id }, err)
    }
  }
  return refs
}
