/**
 * The day every list has a task under (`taskOnDay`), and the lists it makes: the
 * time buckets of a journal day's task panel, the days of a week and of a month.
 * A task is in one place of each.
 */

import { addDays, parseISO } from 'date-fns'

import { type PlacedTask, RESCHEDULE_FIELDS } from '@/hooks/task-dates'
import { isUnderItsDay } from '@/lib/agenda-projection'
import type { ActiveProjectedAgendaEntry, BlockRow } from '@/lib/bindings'
import { formatDate, isDateFormattedPage } from '@/lib/date-utils'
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

/** What decides a task's day besides the task: the real today, and page names by id. */
export interface TaskDays {
  today: string
  titles: ReadonlyMap<string, string>
}

/** A task with the one day every list has it under; `null` for *No date*. */
export interface TaskOnDay extends PlacedTask {
  date: string | null
}

/**
 * The one rule for the day a task stands under, in the Agenda, a day's *Tasks*,
 * Week and Month, and for the dates a drag from there moves. An open task is
 * late by its due date, or its scheduled one without; else it is under the first
 * of its dates from today on, and under today when its plan has passed. Without a
 * date it is of the day whose page it is written on, from today on.
 */
export function taskOnDay(task: BlockRow, { today, titles }: TaskDays): TaskOnDay {
  const open = !isClosedTaskState(task.todo_state)
  const dates = RESCHEDULE_FIELDS.flatMap((field) => task[field] || [])
  const [deadline] = dates
  if (deadline === undefined) {
    const page = titles.get(task.page_id ?? '') ?? ''
    const isOfPage = open && task.todo_state !== null && isDateFormattedPage(page) && page >= today
    return { task, date: isOfPage ? page : null, fields: [] }
  }
  const passed = (date: string) => open && date < today
  const [next = deadline] = dates.filter((date) => date >= today).toSorted()
  const date = passed(deadline) ? deadline : dates.some(passed) ? today : next
  return {
    task,
    date,
    fields: RESCHEDULE_FIELDS.filter((field) => {
      const own = task[field]
      // A passed date goes with it, or the task would still be late, or today's.
      return own && (own === date || passed(own))
    }),
  }
}

interface BucketDates {
  /** The page's own date, today or later: the `today` bucket is that day's. */
  day: string
  /** The real today, which decides what is overdue on every page. */
  today: string
  /** The last day of the week `day` is in. */
  weekEnd: string
}

/** The bucket of a task under `date`; `null` for one between today and `day`, which is on its own day's page. */
function bucketOf(date: string | null, { day, today, weekEnd }: BucketDates): TaskBucket | null {
  if (date === null) return 'noDate'
  if (date < today) return 'overdue'
  if (date < day) return null
  if (date === day) return 'today'
  return date <= weekEnd ? 'thisWeek' : 'later'
}

/**
 * Whether one of `day`'s agenda rows lists there: not a task that is there by its
 * due or scheduled date and stands under another day.
 */
export function listsOn(row: BlockRow, day: string, days: TaskDays): boolean {
  return (
    row.todo_state === null ||
    RESCHEDULE_FIELDS.every((field) => row[field] !== day) ||
    taskOnDay(row, days).date === day
  )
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
  titles: TaskDays['titles'],
): Record<TaskBucket, BlockRow[]> {
  const buckets: Record<TaskBucket, BlockRow[]> = {
    overdue: [],
    today: [],
    thisWeek: [],
    later: [],
    noDate: [],
  }
  const days = { today: dates.today, titles }
  const placed = new Map<string, string>()
  const place = (task: BlockRow): void => {
    const { date } = taskOnDay(task, days)
    const bucket = bucketOf(date, dates)
    if (bucket === null) return
    buckets[bucket].push(task)
    placed.set(task.id, date ?? '')
  }
  openTasks.forEach(place)
  for (const row of dayRows) {
    if (placed.has(row.id)) continue
    // The open tasks take longer to read than the day's rows.
    if (row.todo_state !== null) place(row)
    if (!placed.has(row.id) && listsOn(row, dates.day, days)) buckets.today.push(row)
  }
  const order = byDateThenPriority((row) => placed.get(row.id) ?? dates.day)
  for (const bucket of TASK_BUCKETS) buckets[bucket].sort(order)
  return buckets
}

/**
 * A row of the panel of `day` as dragging takes it; `undefined` for one that is no
 * task, or that another date lists. A past day (`dates` null) lists only its own.
 */
export function placedInPanel(
  task: BlockRow,
  day: string,
  dates: BucketDates | null,
  days: TaskDays,
): TaskOnDay | undefined {
  if (task.todo_state === null) return undefined
  const placed = taskOnDay(task, days)
  const isHere = dates ? bucketOf(placed.date, dates) !== null : placed.date === day
  return isHere ? placed : undefined
}

const byPlace = (a: TaskOnDay, b: TaskOnDay): number =>
  (a.date ?? '').localeCompare(b.date ?? '') ||
  priorityRank(a.task.priority) - priorityRank(b.task.priority)

/** The tasks of each day that has any, by priority. */
export function tasksByDay(tasks: BlockRow[], days: TaskDays): Map<string, TaskOnDay[]> {
  const byDay = new Map<string, TaskOnDay[]>()
  for (const task of tasks) {
    const placed = taskOnDay(task, days)
    if (placed.date === null) continue
    const rows = byDay.get(placed.date)
    if (rows) rows.push(placed)
    else byDay.set(placed.date, [placed])
  }
  for (const rows of byDay.values()) rows.sort(byPlace)
  return byDay
}

/**
 * The agenda counts a task once a day, by its due date, then its scheduled one, before any
 * property or tag. One without a date is there by its page, and its dot has no date's colour.
 */
function sourceOn(task: BlockRow, day: string): string {
  if (task.due_date === day) return 'column:due_date'
  return task.scheduled_date ? 'column:scheduled_date' : 'page'
}

/** `counts`, the agenda's of a day by source, with `change` more of each of `sources`. */
function recount(
  counts: Record<string, number>,
  sources: string[],
  change: 1 | -1,
): Record<string, number> {
  const next = { ...counts }
  for (const source of sources) next[source] = (next[source] ?? 0) + change
  return Object.fromEntries(Object.entries(next).filter(([, count]) => count > 0))
}

/**
 * What a calendar counts on `day`, by source, an open task once and under its one
 * day (`byDay`). `others` has no open task: a dated line that is no task stays.
 */
export function countsOf(
  day: string,
  {
    agendaCounts = {},
    openTasks,
    byDay,
  }: {
    agendaCounts: Record<string, number> | undefined
    openTasks: BlockRow[]
    byDay: Map<string, PlacedTask[]>
  },
): { others: Record<string, number>; all: Record<string, number> } {
  const dated = openTasks.filter((task) => RESCHEDULE_FIELDS.some((field) => task[field] === day))
  const others = recount(
    agendaCounts,
    dated.map((task) => sourceOn(task, day)),
    -1,
  )
  const placed = byDay.get(day) ?? []
  return {
    others,
    all: recount(
      others,
      placed.map(({ task }) => sourceOn(task, day)),
      1,
    ),
  }
}

/**
 * The occurrences to come of each day that has any, by priority: of the open
 * tasks, and not on the day the task itself is under.
 */
export function projectedByDay(
  entries: ActiveProjectedAgendaEntry[],
  openTasks: BlockRow[],
  days: TaskDays,
): Map<string, ActiveProjectedAgendaEntry[]> {
  const ownDay = new Map(openTasks.map((task) => [task.id, taskOnDay(task, days).date]))
  const byDay = new Map<string, ActiveProjectedAgendaEntry[]>()
  for (const entry of entries) {
    const { block, projected_date: day } = entry
    if (!ownDay.has(block.id) || ownDay.get(block.id) === day || !isUnderItsDay(entry)) continue
    const listed = byDay.get(day)
    if (listed) listed.push(entry)
    else byDay.set(day, [entry])
  }
  for (const listed of byDay.values()) {
    listed.sort((a, b) => priorityRank(a.block.priority) - priorityRank(b.block.priority))
  }
  return byDay
}

/** The tasks of `byDay` that come back the very next day. */
export function dailyTasks(byDay: Map<string, ActiveProjectedAgendaEntry[]>): Set<string> {
  const daily = new Set<string>()
  for (const [day, entries] of byDay) {
    const next = byDay.get(formatDate(addDays(parseISO(day), 1))) ?? []
    for (const { block } of entries) {
      if (next.some((entry) => entry.block.id === block.id)) daily.add(block.id)
    }
  }
  return daily
}

interface WeekTasks {
  /** By priority. */
  byDay: Map<string, TaskOnDay[]>
  /** Late today, and since before the week: a task late within it is on its day. */
  overdue: TaskOnDay[]
  noDate: TaskOnDay[]
}

/** The open tasks of the week from `weekStart`, by day, and those no day of it holds. */
export function weekTasks(
  tasks: BlockRow[],
  { weekStart, ...days }: TaskDays & { weekStart: string },
): WeekTasks {
  const placed = tasks.map((task) => taskOnDay(task, days)).toSorted(byPlace)
  return {
    byDay: tasksByDay(tasks, days),
    overdue: placed.filter(({ date }) => date !== null && date < days.today && date < weekStart),
    noDate: placed.filter(({ date }) => date === null),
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
