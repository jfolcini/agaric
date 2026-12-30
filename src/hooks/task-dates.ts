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
  fields: readonly RescheduleField[] = [],
): readonly RescheduleField[] {
  if (fields.length > 0) return fields
  return [task.scheduled_date && !task.due_date ? 'scheduled_date' : 'due_date']
}

/** Clears every date `task` has through `write`; `undefined` when it has none. */
export function clearsDates<T>(
  task: { [F in RescheduleField]?: BlockRow[F] | undefined },
  write: (dates: TaskDates) => T,
): (() => T) | undefined {
  const held = RESCHEDULE_FIELDS.filter((field) => task[field])
  if (held.length === 0) return undefined
  return () => write(Object.fromEntries(held.map((field) => [field, null])))
}

/** A task in a list of a day's, with the dates that put it there: a move changes those. */
export interface PlacedTask {
  task: BlockRow
  fields: RescheduleField[]
  /** The day it stands under, `null` for *No date*; none for a task lifted out of its notes. */
  date?: string | null
}

/**
 * The dates that dropping a task on `to` changes (`null`: *No date*, which takes
 * both). A task that no date put where it was moves its due date, or its
 * scheduled one if that is all it has. None when it is there already.
 */
export function fieldsToMove(
  { task, fields, date }: PlacedTask,
  to: string | null,
): RescheduleField[] {
  if (date === to) return []
  const moved = to === null ? RESCHEDULE_FIELDS : movedFields(task, fields)
  return moved.filter((field) => task[field] !== to)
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

/** The ops of the dates written, and the write that was refused after another went in. */
export interface WrittenDates {
  refs: OpRef[]
  refused?: DateWrite
}

/**
 * Write tasks' dates, and into every mounted page that shows them. Throws when
 * none was written.
 */
export async function writeDates(writes: readonly DateWrite[]): Promise<WrittenDates> {
  const refs: OpRef[] = []
  let refused: DateWrite | undefined
  for (const write of writes) {
    const { ids, field, date } = write
    try {
      const set = unwrap(await commands.setPropertyBatch(ids, field, date).finally(holdPageLoads()))
      if (set.updated === 0) throw new Error(`no block ${ids.join()} to date`)
      refs.push(...set.op_refs)
      patchOwningPageStores(ids, { [field]: date })
    } catch (err) {
      if (refs.length === 0) throw err
      logger.warn('task-dates', 'the second date was not written', { ids }, err)
      refused = write
    }
  }
  return { refs, ...(refused && { refused }) }
}

/** `writeDates` for one task. */
export function rescheduleTask(
  task: Pick<BlockRow, 'id'>,
  dates: TaskDates,
): Promise<WrittenDates> {
  return writeDates(
    RESCHEDULE_FIELDS.flatMap((field) => {
      const date = dates[field]
      return date === undefined ? [] : [{ ids: [task.id], field, date }]
    }),
  )
}
