/**
 * The time buckets of a journal day's task panel: every open task under at most
 * one tab, *Overdue* if it is late today, else the tab of its first date from
 * that day on, sorted by the date that put it there, then priority.
 */

import { addDays, parseISO } from 'date-fns'

import { type PlacedTask, RESCHEDULE_FIELDS, type RescheduleField } from '@/hooks/task-dates'
import type { ActiveProjectedAgendaEntry, BlockRow } from '@/lib/bindings'
import { formatDate } from '@/lib/date-utils'
import { priorityRank } from '@/lib/priority-levels'
import { isClosedTaskState } from '@/lib/task-states'

export const TASK_BUCKETS = ['overdue', 'today', 'thisWeek', 'later', 'noDate'] as const
export type TaskBucket = (typeof TASK_BUCKETS)[number]

/** The earlier of a block's due and scheduled dates; `null` when it has neither. */
export function taskDate(block: BlockRow): string | null {
  const { due_date: due, scheduled_date: scheduled } = block
  if (due != null && scheduled != null) return due < scheduled ? due : scheduled
  return due ?? scheduled ?? null
}

/** By `dateOf` a row, then priority. */
export function byDateThenPriority(dateOf: (row: BlockRow) => string) {
  return (a: BlockRow, b: BlockRow): number =>
    dateOf(a).localeCompare(dateOf(b)) || priorityRank(a.priority) - priorityRank(b.priority)
}

/** Whether a task's due date, or the scheduled date of one without a due date, has passed. */
export function isOverdue(task: BlockRow, today: string): boolean {
  const deadline = task.due_date ?? task.scheduled_date
  return deadline != null && deadline < today
}

interface BucketDates {
  /** The page's own date, today or later: the `today` bucket is that day's. */
  day: string
  /** The real today, which decides what is overdue on every page. */
  today: string
  /** The last day of the week `day` is in. */
  weekEnd: string
}

/**
 * The bucket a task belongs in and the date that puts it there; `null` for one
 * dated between today and `day`, which is on its own day's page.
 */
function placeOf(
  task: BlockRow,
  { day, today, weekEnd }: BucketDates,
): { bucket: TaskBucket; date: string } | null {
  const { due_date: due, scheduled_date: scheduled } = task
  const deadline = due ?? scheduled
  if (deadline == null) return { bucket: 'noDate', date: '' }
  if (isOverdue(task, today)) return { bucket: 'overdue', date: deadline }
  // Planned for a day that has passed and due later: still to do, so it is today's.
  if (day === today && scheduled != null && scheduled < today) {
    return { bucket: 'today', date: scheduled }
  }
  const [date] = [due, scheduled]
    .filter((d) => d != null)
    .filter((d) => d >= day)
    .toSorted((a, b) => a.localeCompare(b))
  if (date === undefined) return null
  if (date === day) return { bucket: 'today', date }
  return { bucket: date <= weekEnd ? 'thisWeek' : 'later', date }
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
  const placed = new Map<string, string>()
  for (const task of openTasks) {
    const place = placeOf(task, dates)
    if (place === null) continue
    buckets[place.bucket].push(task)
    placed.set(task.id, place.date)
  }
  for (const row of dayRows) if (!placed.has(row.id)) buckets.today.push(row)
  const order = byDateThenPriority((row) => placed.get(row.id) ?? dates.day)
  for (const bucket of TASK_BUCKETS) buckets[bucket].sort(order)
  return buckets
}

/** Its dates that are gone by: a task lifted out of *Overdue* moves them all, or it would still be late. */
const passedFields = (task: BlockRow, today: string): RescheduleField[] =>
  RESCHEDULE_FIELDS.filter((field) => task[field] && task[field] < today)

/**
 * A row of the day's panel as dragging takes it; `undefined` for one that is no
 * task, or that another date lists. A past day (`dates` null) lists only its own.
 */
export function placedInPanel(
  task: BlockRow,
  day: string,
  dates: BucketDates | null,
): PlacedTask | undefined {
  if (task.todo_state === null) return undefined
  const place = dates && placeOf(task, dates)
  // Today's page also holds a plan gone by, so that moves with a due date of today.
  const passed =
    dates && (place?.bucket === 'overdue' || day === dates.today)
      ? passedFields(task, dates.today)
      : []
  const date = place && place.bucket !== 'today' ? place.date : day
  const fields = RESCHEDULE_FIELDS.filter((field) => task[field] === date || passed.includes(field))
  return fields.length > 0 || place?.bucket === 'noDate' ? { task, fields } : undefined
}

/** A row of the Agenda, which files a task under its due date, or its scheduled one without. */
export function placedInAgenda(task: BlockRow, today: string): PlacedTask | undefined {
  if (task.todo_state === null) return undefined
  const date = task.due_date || task.scheduled_date
  const late = !isClosedTaskState(task.todo_state) && isOverdue(task, today)
  return {
    task,
    fields: late
      ? passedFields(task, today)
      : RESCHEDULE_FIELDS.filter((field) => date && task[field] === date),
  }
}

/**
 * The tasks of each day that has any, by priority. A task due on one day and
 * scheduled on another is on both.
 */
export function tasksByDay(tasks: BlockRow[]): Map<string, BlockRow[]> {
  const days = new Map<string, BlockRow[]>()
  for (const task of tasks) {
    for (const day of new Set([task.due_date, task.scheduled_date])) {
      if (day == null) continue
      const rows = days.get(day)
      if (rows) rows.push(task)
      else days.set(day, [task])
    }
  }
  for (const [day, rows] of days) rows.sort(byDateThenPriority(() => day))
  return days
}

/**
 * The occurrences to come of each day that has any, by priority: of the open
 * tasks, once a day each, and not on a day the task itself is on.
 */
export function projectedByDay(
  entries: ActiveProjectedAgendaEntry[],
  openTasks: BlockRow[],
): Map<string, ActiveProjectedAgendaEntry[]> {
  const open = new Set(openTasks.map((task) => task.id))
  const days = new Map<string, ActiveProjectedAgendaEntry[]>()
  for (const entry of entries) {
    const { block, projected_date: day } = entry
    if (!open.has(block.id) || block.due_date === day || block.scheduled_date === day) continue
    const listed = days.get(day) ?? []
    if (listed.some((other) => other.block.id === block.id)) continue
    days.set(day, [...listed, entry])
  }
  for (const listed of days.values()) {
    listed.sort((a, b) => priorityRank(a.block.priority) - priorityRank(b.block.priority))
  }
  return days
}

/** The tasks of `byDay` that come back the very next day. */
export function dailyTasks(byDay: Map<string, ActiveProjectedAgendaEntry[]>): Set<string> {
  const daily = new Set<string>()
  for (const [day, entries] of byDay) {
    const next = byDay.get(formatDate(addDays(parseISO(day), 1))) ?? []
    for (const { block, source } of entries) {
      // Due one day and scheduled the day before, a weekly task is on both.
      if (next.some((e) => e.block.id === block.id && e.source === source)) daily.add(block.id)
    }
  }
  return daily
}

/** A task on a calendar's `day`. */
export const placedOn = (task: BlockRow, day: string): PlacedTask => ({
  task,
  fields: RESCHEDULE_FIELDS.filter((field) => task[field] === day),
})

interface WeekTasks {
  /** By priority. A task due on one day and scheduled on another is on both. */
  byDay: Map<string, PlacedTask[]>
  /** Late today, and since before the week: a task late within it is on its day. */
  overdue: PlacedTask[]
  noDate: PlacedTask[]
}

/** The open tasks of the week of `days` (ISO, in order), and those no day of it holds. */
export function weekTasks(
  tasks: BlockRow[],
  { days, today }: { days: string[]; today: string },
): WeekTasks {
  const weekStart = days[0] ?? today
  const place = (isHere: (date: string, task: BlockRow) => boolean) =>
    tasks.flatMap((task): PlacedTask[] => {
      const fields = RESCHEDULE_FIELDS.filter((field) => {
        const date = task[field]
        return date != null && isHere(date, task)
      })
      return fields.length > 0 ? [{ task, fields }] : []
    })
  const sorted = (rows: PlacedTask[], dateOf: (task: BlockRow) => string) => {
    const order = byDateThenPriority(dateOf)
    return rows.toSorted((a, b) => order(a.task, b.task))
  }
  // Planned for a day before the week and not late yet: today's, or no day would have it.
  const isPassedPlan = (date: string, task: BlockRow) => date < weekStart && !isOverdue(task, today)
  const deadlineOf = (task: BlockRow) => task.due_date ?? task.scheduled_date ?? ''
  return {
    byDay: new Map(
      days.map((day) => [
        day,
        sorted(
          place((date, task) => date === day || (day === today && isPassedPlan(date, task))),
          () => day,
        ),
      ]),
    ),
    overdue: sorted(
      place((date, task) => date < today && isOverdue(task, today) && deadlineOf(task) < weekStart),
      deadlineOf,
    ),
    noDate: sorted(
      tasks.filter((task) => taskDate(task) === null).map((task) => ({ task, fields: [] })),
      () => '',
    ),
  }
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
