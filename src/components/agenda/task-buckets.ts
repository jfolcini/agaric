/**
 * The time buckets of a journal day's task panel: every open task under at most
 * one tab, *Overdue* if it is late today, else the tab of its first date from
 * that day on, sorted by date, then priority.
 */

import type { BlockRow } from '@/lib/bindings'
import { priorityRank } from '@/lib/priority-levels'

export const TASK_BUCKETS = ['overdue', 'today', 'thisWeek', 'later', 'noDate'] as const
export type TaskBucket = (typeof TASK_BUCKETS)[number]

/** The earlier of a block's due and scheduled dates; `null` when it has neither. */
export function taskDate(block: BlockRow): string | null {
  const { due_date: due, scheduled_date: scheduled } = block
  if (due != null && scheduled != null) return due < scheduled ? due : scheduled
  return due ?? scheduled ?? null
}

/** By date, then priority; a row dated by a property alone sorts as `fallbackDate`. */
export function byDateThenPriority(fallbackDate: string) {
  return (a: BlockRow, b: BlockRow): number =>
    (taskDate(a) ?? fallbackDate).localeCompare(taskDate(b) ?? fallbackDate) ||
    priorityRank(a.priority) - priorityRank(b.priority)
}

interface BucketDates {
  /** The page's own date, today or later: the `today` bucket is that day's. */
  day: string
  /** The real today, which decides what is overdue on every page. */
  today: string
  /** The last day of the week `day` is in. */
  weekEnd: string
}

/** The bucket a task belongs in; `null` for one dated between today and `day`, which is on its own day's page. */
function bucketOf(task: BlockRow, { day, today, weekEnd }: BucketDates): TaskBucket | null {
  const { due_date: due, scheduled_date: scheduled } = task
  const deadline = due ?? scheduled
  if (deadline == null) return 'noDate'
  if (deadline < today) return 'overdue'
  // Planned for a day that has passed and due later: still to do, so it is today's.
  if (day === today && scheduled != null && scheduled < today) return 'today'
  const [date] = [due, scheduled]
    .filter((d) => d != null)
    .filter((d) => d >= day)
    .toSorted((a, b) => a.localeCompare(b))
  if (date === undefined) return null
  if (date === day) return 'today'
  return date <= weekEnd ? 'thisWeek' : 'later'
}

/**
 * `dayRows` are the day's own agenda rows (any source, open or stateless);
 * `openTasks` every open task. A row in both goes where its dates put it, so a
 * task planned for the day but due before today is overdue.
 */
export function bucketTasks(
  dayRows: BlockRow[],
  openTasks: BlockRow[],
  dates: BucketDates,
): Record<TaskBucket, BlockRow[]> {
  const buckets: Record<TaskBucket, BlockRow[]> = {
    overdue: [],
    today: [],
    thisWeek: [],
    later: [],
    noDate: [],
  }
  const placed = new Set<string>()
  for (const task of openTasks) {
    const bucket = bucketOf(task, dates)
    if (bucket === null) continue
    buckets[bucket].push(task)
    placed.add(task.id)
  }
  for (const row of dayRows) if (!placed.has(row.id)) buckets.today.push(row)
  const order = byDateThenPriority(dates.day)
  for (const bucket of TASK_BUCKETS) buckets[bucket].sort(order)
  return buckets
}

/**
 * `rows` (sorted by date, then priority) under one group per page, each page
 * where its first row was: groups run by their earliest date, then by that
 * row's priority, and keep the rows' order inside.
 */
export function groupByPage(rows: BlockRow[]): { pageId: string | null; rows: BlockRow[] }[] {
  const groups = new Map<string | null, BlockRow[]>()
  for (const row of rows) {
    const group = groups.get(row.page_id)
    if (group) group.push(row)
    else groups.set(row.page_id, [row])
  }
  return [...groups].map(([pageId, grouped]) => ({ pageId, rows: grouped }))
}
