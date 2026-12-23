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

/**
 * Which of a task's dates move: `fields`, or without them its scheduled date
 * when that is the only one it has, else the due date.
 */
export function movedFields(
  task: { [F in RescheduleField]?: BlockRow[F] | undefined },
  fields: readonly RescheduleField[],
): readonly RescheduleField[] {
  if (fields.length > 0) return fields
  return [task.scheduled_date && !task.due_date ? 'scheduled_date' : 'due_date']
}

/** A task in a list of a day's, with the dates that put it there: a move changes those. */
export interface PlacedTask {
  task: BlockRow
  fields: RescheduleField[]
}

/**
 * The dates that dropping a task on `to` changes (`null`: *No date*, which takes
 * both). A task that no date put where it was moves its due date, or its
 * scheduled one if that is all it has. None when it is there already.
 */
export function fieldsToMove({ task, fields }: PlacedTask, to: string | null): RescheduleField[] {
  const moved = to === null ? RESCHEDULE_FIELDS : movedFields(task, fields)
  return moved.filter((field) => task[field] !== to)
}

/** `movedFields` of a task, moved to `date`; `null` takes them away. */
export function movedDates(
  task: { [F in RescheduleField]?: BlockRow[F] | undefined },
  date: string | null,
  fields: readonly RescheduleField[] = [],
): TaskDates {
  return Object.fromEntries(movedFields(task, fields).map((field) => [field, date]))
}

// Date chips read the native date column from the page store, and no
// `block:properties-changed` target writes native columns back into it.
function patchOwningPageStores(blockIds: string[], dates: TaskDates): void {
  forEachPageStore((_pageId, store) => {
    if (!blockIds.some((id) => storeOwnsBlock(store, id))) return
    store.setState((s) => ({
      blocks: s.blocks.map((b) => (blockIds.includes(b.id) ? { ...b, ...dates } : b)),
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

/** One of the dates, written on several tasks of a page. */
export interface DateWrite {
  ids: string[]
  field: RescheduleField
  date: string | null
}

/**
 * Write tasks' dates, and into every mounted page that shows them. Returns the
 * writes' ops, which `recordBlockWrite` makes undoable. Throws when none was written.
 */
export async function writeDates(writes: readonly DateWrite[]): Promise<OpRef[]> {
  const refs: OpRef[] = []
  for (const { ids, field, date } of writes) {
    try {
      const set = unwrap(await commands.setPropertyBatch(ids, field, date).finally(holdPageLoads()))
      if (set.updated === 0) throw new Error(`no block ${ids.join()} to date`)
      refs.push(...set.op_refs)
      patchOwningPageStores(ids, { [field]: date })
    } catch (err) {
      // The due date is written: its ops go back, so it can still be undone.
      if (refs.length === 0) throw err
      logger.warn('useBlockReschedule', 'the second date was not written', { ids }, err)
    }
  }
  return refs
}

/** `writeDates` for one task. */
export function rescheduleTask(task: Pick<BlockRow, 'id'>, dates: TaskDates): Promise<OpRef[]> {
  return writeDates(
    RESCHEDULE_FIELDS.flatMap((field) => {
      const date = dates[field]
      return date === undefined ? [] : [{ ids: [task.id], field, date }]
    }),
  )
}
