import { addDays, parseISO } from 'date-fns'
import { describe, expect, it } from 'vitest'

import { makeBlock, makeProjectedEntry } from '@/__tests__/fixtures'
import {
  bucketTasks,
  countsOf,
  dailyTasks,
  groupByPage,
  listsOn,
  placedInPanel,
  projectedByDay,
  taskDate,
  taskOnDay,
  tasksByDay,
  weekTasks,
} from '@/components/agenda/task-buckets'
import type { PlacedTask } from '@/hooks/task-dates'
import type { ActiveProjectedAgendaEntry, BlockRow } from '@/lib/bindings'
import { formatDate } from '@/lib/date-utils'

const TODAY = '2026-11-25'
const WEEK_END = '2026-11-29'

function ids(rows: { id: string }[]): string[] {
  return rows.map((r) => r.id)
}

/** Pages by id: two days' and one that is none. */
const TITLES = new Map([
  ['YESTERDAY', '2026-11-24'],
  ['TODAY', TODAY],
  ['FRIDAY', '2026-11-27'],
  ['NOTES', 'Notes of 2026-11-27'],
])
const DAYS = { today: TODAY, titles: TITLES }

const task = (id: string, scheduled: string | null, due: string | null) =>
  makeBlock({ id, todo_state: 'TODO', scheduled_date: scheduled, due_date: due })

/** A task without a date, on a page of `TITLES`. */
const undatedOn = (pageId: string) =>
  makeBlock({ id: `ON_${pageId}`, page_id: pageId, todo_state: 'TODO' })

describe('taskDate', () => {
  it('is the earlier of the due and scheduled dates', () => {
    expect(taskDate(makeBlock({ due_date: '2026-12-02', scheduled_date: '2026-11-26' }))).toBe(
      '2026-11-26',
    )
    expect(taskDate(makeBlock({ due_date: '2026-11-20', scheduled_date: '2026-11-26' }))).toBe(
      '2026-11-20',
    )
  })

  it('is whichever date there is, or null with none', () => {
    expect(taskDate(makeBlock({ due_date: null, scheduled_date: '2026-11-26' }))).toBe('2026-11-26')
    expect(taskDate(makeBlock({ due_date: '2026-11-26', scheduled_date: null }))).toBe('2026-11-26')
    expect(taskDate(makeBlock({ due_date: null, scheduled_date: null }))).toBeNull()
  })
})

describe('taskOnDay', () => {
  const DUE = 'due_date'
  const PLAN = 'scheduled_date'
  const PAST = '2026-11-20'
  const FRIDAY = '2026-11-27'
  const LATER = '2026-12-04'
  it.each([
    // [where it stands, scheduled, due, its day, the dates that a drag moves]
    ['late by its due date', null, PAST, PAST, [DUE]],
    ['late by its plan, without a due date', PAST, null, PAST, [PLAN]],
    ['late by its due date, both gone by', PAST, '2026-11-21', '2026-11-21', [DUE, PLAN]],
    ['late, planned for today', TODAY, PAST, PAST, [DUE]],
    ['late, planned for a day to come', FRIDAY, PAST, PAST, [DUE]],
    ['today, due', null, TODAY, TODAY, [DUE]],
    ['today, due and planned', TODAY, TODAY, TODAY, [DUE, PLAN]],
    ['today, planned and due later', TODAY, FRIDAY, TODAY, [PLAN]],
    ['today, by a plan gone by', PAST, FRIDAY, TODAY, [PLAN]],
    ['today, due and by a plan gone by', PAST, TODAY, TODAY, [DUE, PLAN]],
    ['the day it is planned for, before it is due', FRIDAY, LATER, FRIDAY, [PLAN]],
    ['the day it is due, before it is planned', LATER, FRIDAY, FRIDAY, [DUE]],
    ['no date', null, null, null, []],
    ['its plan, where the due date is no date', FRIDAY, '', FRIDAY, [PLAN]],
    ['no date, where neither is one', '', '', null, []],
  ])('%s', (_where, scheduled, due, date, fields) => {
    const row = task('T', scheduled, due)
    expect(taskOnDay(row, DAYS)).toEqual({ task: row, date, fields })
  })

  it.each([
    ['TODAY', TODAY],
    ['FRIDAY', FRIDAY],
    ['YESTERDAY', null],
    ['NOTES', null],
    ['UNKNOWN', null],
  ])('without a date, on the page %s, is under %s', (pageId, date) => {
    const row = undatedOn(pageId)
    expect(taskOnDay(row, DAYS)).toEqual({ task: row, date, fields: [] })
    expect(taskOnDay({ ...row, todo_state: 'DOING' }, DAYS).date).toBe(date)
    for (const todo_state of ['DONE', 'CANCELLED', null]) {
      expect(taskOnDay({ ...row, todo_state }, DAYS).date).toBeNull()
    }
  })

  it('goes by its own date before the day of its page', () => {
    expect(taskOnDay({ ...undatedOn('FRIDAY'), due_date: LATER }, DAYS).date).toBe(LATER)
  })

  it.each(['DONE', 'CANCELLED'])('a %s task is never late, nor today’s by its plan', (state) => {
    const closed = (scheduled: string | null, due: string | null) => {
      const { date, fields } = taskOnDay({ ...task('T', scheduled, due), todo_state: state }, DAYS)
      return [date, ...fields]
    }
    expect(closed(PAST, '2026-11-21')).toEqual(['2026-11-21', DUE])
    expect(closed(PAST, FRIDAY)).toEqual([FRIDAY, DUE])
    expect(closed(PAST, TODAY)).toEqual([TODAY, DUE])
    expect(closed(FRIDAY, LATER)).toEqual([FRIDAY, PLAN])
  })
})

describe('listsOn', () => {
  it('leaves a task out of the day of its other date', () => {
    const both = task('T', '2026-11-26', '2026-11-27')
    expect(listsOn(both, '2026-11-26', DAYS)).toBe(true)
    expect(listsOn(both, '2026-11-27', DAYS)).toBe(false)
    const planPassed = task('T', '2026-11-20', '2026-11-27')
    expect(listsOn(planPassed, '2026-11-20', DAYS)).toBe(false)
    expect(listsOn(task('T', '2026-11-20', '2026-11-21'), '2026-11-21', DAYS)).toBe(true)
  })

  it('keeps a line that is no task on both its days, and what a property or a tag lists', () => {
    const line = makeBlock({ due_date: '2026-11-27', scheduled_date: '2026-11-26' })
    expect(listsOn(line, '2026-11-27', DAYS)).toBe(true)
    expect(listsOn(task('T', null, '2026-11-27'), '2026-11-26', DAYS)).toBe(true)
  })
})

describe('bucketTasks', () => {
  /** Every bucket that holds something, by id. */
  const filled = (day: string, open: BlockRow[], dayRows: BlockRow[] = []) =>
    Object.fromEntries(
      Object.entries(bucketTasks(dayRows, open, { day, today: TODAY, weekEnd: WEEK_END }, TITLES))
        .filter(([, rows]) => rows.length > 0)
        .map(([bucket, rows]) => [bucket, ids(rows)]),
    )

  it('a late task planned for the day is overdue before the open tasks are read', () => {
    const late = task('LATE', TODAY, '2026-11-24')
    expect(filled(TODAY, [], [late])).toEqual({ overdue: ['LATE'] })
    expect(filled(TODAY, [late], [late])).toEqual({ overdue: ['LATE'] })
  })

  it('on today’s page, overdue is what is late and the rest go by their first date', () => {
    expect(
      filled(TODAY, [
        task('DUE_PASSED', null, '2026-11-24'),
        task('DUE_PASSED_PLANNED_TODAY', TODAY, '2026-11-24'),
        task('PLAN_PASSED_NO_DUE', '2026-11-24', null),
        task('PLAN_PASSED_DUE_LATER', '2026-11-23', '2026-12-01'),
        task('PLAN_PASSED_DUE_TODAY', '2026-11-23', TODAY),
        task('PLANNED_TODAY', TODAY, '2026-11-26'),
        task('WEEK_FIRST_DAY', null, '2026-11-26'),
        task('WEEK_LAST_DAY', null, WEEK_END),
        task('LATER', '2026-11-30', null),
        undatedOn('NOTES'),
        undatedOn('YESTERDAY'),
        undatedOn('TODAY'),
        undatedOn('FRIDAY'),
      ]),
    ).toEqual({
      overdue: ['DUE_PASSED', 'DUE_PASSED_PLANNED_TODAY', 'PLAN_PASSED_NO_DUE'],
      today: ['PLAN_PASSED_DUE_LATER', 'PLAN_PASSED_DUE_TODAY', 'PLANNED_TODAY', 'ON_TODAY'],
      thisWeek: ['WEEK_FIRST_DAY', 'ON_FRIDAY', 'WEEK_LAST_DAY'],
      later: ['LATER'],
      noDate: ['ON_NOTES', 'ON_YESTERDAY'],
    })
  })

  it('on a coming day’s page, overdue is still what is late today, and the days between are left out', () => {
    expect(
      filled('2026-11-27', [
        task('LATE', null, '2026-11-24'),
        task('DUE_TODAY', null, TODAY),
        task('BETWEEN', '2026-11-25', '2026-11-26'),
        task('THAT_DAY', '2026-11-27', null),
        task('PLANNED_THAT_DAY_DUE_BETWEEN', '2026-11-27', '2026-11-26'),
        task('PLANNED_BETWEEN_DUE_THAT_DAY', '2026-11-26', '2026-11-27'),
        task('PLAN_PASSED_DUE_THAT_DAY', '2026-11-20', '2026-11-27'),
        task('PLANNED_THAT_DAY_DUE_AFTER', '2026-11-27', '2026-11-28'),
        task('THAT_WEEK', null, '2026-11-28'),
        task('LATER', null, '2026-12-02'),
        undatedOn('NOTES'),
        undatedOn('TODAY'),
        undatedOn('FRIDAY'),
      ]),
    ).toEqual({
      overdue: ['LATE'],
      today: ['THAT_DAY', 'PLANNED_THAT_DAY_DUE_AFTER', 'ON_FRIDAY'],
      thisWeek: ['THAT_WEEK'],
      later: ['LATER'],
      noDate: ['ON_NOTES'],
    })
  })

  it("lists the day's own rows under the day, unless their date puts them elsewhere", () => {
    const late = task('LATE_PLANNED_TODAY', TODAY, '2026-11-20')
    const byProperty = makeBlock({ id: 'PROPERTY', todo_state: null, due_date: null })
    expect(filled(TODAY, [late], [late, byProperty])).toEqual({
      overdue: ['LATE_PLANNED_TODAY'],
      today: ['PROPERTY'],
    })
    // Planned for today, which is before the day it is due.
    const due = task('PLANNED_TODAY_DUE_FRIDAY', TODAY, '2026-11-27')
    expect(filled('2026-11-27', [due], [due, byProperty])).toEqual({ today: ['PROPERTY'] })
    // Between today and the day, and there by a property.
    const between = task('BETWEEN', null, '2026-11-26')
    expect(filled('2026-11-27', [between], [between])).toEqual({ today: ['BETWEEN'] })
  })

  it('sorts a tab by date, then priority', () => {
    const open = [
      makeBlock({ id: 'NOV28_P3', due_date: '2026-11-28', priority: '3' }),
      makeBlock({ id: 'NOV27_NONE', due_date: '2026-11-27', priority: null }),
      makeBlock({ id: 'NOV28_P1', due_date: '2026-11-28', priority: '1' }),
      makeBlock({ id: 'NOV27_P2', due_date: '2026-11-27', priority: '2' }),
    ]
    expect(
      ids(bucketTasks([], open, { day: TODAY, today: TODAY, weekEnd: WEEK_END }, TITLES).thisWeek),
    ).toEqual(['NOV27_P2', 'NOV27_NONE', 'NOV28_P1', 'NOV28_P3'])
  })
})

describe('tasksByDay', () => {
  it('lists each task once, and those without a day nowhere', () => {
    const days = tasksByDay(
      [
        task('BOTH', '2026-11-25', '2026-11-27'),
        task('SAME', '2026-11-25', '2026-11-25'),
        undatedOn('FRIDAY'),
        undatedOn('NOTES'),
      ],
      DAYS,
    )
    expect([...days].map(([day, rows]) => [day, ids(rows.map((row) => row.task))])).toEqual([
      ['2026-11-25', ['BOTH', 'SAME']],
      ['2026-11-27', ['ON_FRIDAY']],
    ])
  })

  it('sorts a day by priority', () => {
    const due = (id: string, priority: string | null) =>
      makeBlock({ id, due_date: TODAY, scheduled_date: null, priority })
    const days = tasksByDay([due('NONE', null), due('P3', '3'), due('P1', '1')], DAYS)
    expect(days.get(TODAY)?.map((row) => row.task.id)).toEqual(['P1', 'P3', 'NONE'])
  })
})

describe('countsOf', () => {
  it('counts an open task on its one day, and leaves what is no open task', () => {
    const [DUE, PLAN] = ['column:due_date', 'column:scheduled_date']
    const openTasks = [
      task('BOTH', '2026-11-26', '2026-11-27'),
      task('SAME', '2026-11-26', '2026-11-26'),
      task('DUE', null, '2026-11-27'),
      undatedOn('FRIDAY'),
    ]
    const byDay = tasksByDay(openTasks, DAYS)
    const of = (day: string, agendaCounts?: Record<string, number>) =>
      countsOf(day, { agendaCounts, openTasks, byDay })

    expect(of('2026-11-26', { [DUE]: 1, [PLAN]: 1, 'property:trip': 2 })).toEqual({
      others: { 'property:trip': 2 },
      all: { [DUE]: 1, [PLAN]: 1, 'property:trip': 2 },
    })
    // The third entry with a due date, and the planned one, are lines that are no task.
    expect(of('2026-11-27', { [DUE]: 3, [PLAN]: 1 })).toEqual({
      others: { [DUE]: 1, [PLAN]: 1 },
      all: { [DUE]: 2, [PLAN]: 1, page: 1 },
    })
    // The agenda's counts are not in yet.
    expect(of('2026-11-26')).toEqual({ others: {}, all: { [DUE]: 1, [PLAN]: 1 } })
    expect(of('2026-11-30')).toEqual({ others: {}, all: {} })
  })
})

describe('projectedByDay', () => {
  const entry = (
    block: BlockRow,
    projected_date: string,
    source: 'due_date' | 'scheduled_date' = 'due_date',
  ) => makeProjectedEntry({ projected_date, source, block })
  const idsByDay = (entries: ActiveProjectedAgendaEntry[], open: BlockRow[]) =>
    Object.fromEntries(
      [...projectedByDay(entries, open, DAYS)].map(([day, rows]) => [
        day,
        ids(rows.map((row) => row.block)),
      ]),
    )

  it('has the open tasks of a day by priority', () => {
    const low = makeBlock({ id: 'P3', due_date: TODAY, priority: '3' })
    const high = makeBlock({ id: 'P1', due_date: TODAY, priority: '1' })
    const day = '2026-12-02'
    const entries = [entry(low, day), entry(high, day), entry(task('DONE', null, TODAY), day)]
    expect(idsByDay(entries, [low, high])).toEqual({ [day]: ['P1', 'P3'] })
  })

  it('has an occurrence with two dates under the first of them only', () => {
    const plannedFirst = task('PLANNED', '2026-11-26', '2026-11-28')
    const dueFirst = task('DUE', '2026-11-28', '2026-11-26')
    const both = task('SAME', '2026-11-27', '2026-11-27')
    const entries = [plannedFirst, dueFirst, both].flatMap((row) =>
      (['scheduled_date', 'due_date'] as const).map((source) =>
        entry(row, formatDate(addDays(parseISO(row[source] ?? ''), 7)), source),
      ),
    )
    expect(idsByDay(entries, [plannedFirst, dueFirst, both])).toEqual({
      '2026-12-03': ['PLANNED', 'DUE'],
      '2026-12-04': ['SAME'],
    })
  })

  it('leaves out the day the task itself is under, and no other of its dates', () => {
    // Its plan has passed, so the task is under today.
    const passed = task('PASSED', '2026-11-20', '2026-12-01')
    expect(idsByDay([entry(passed, TODAY, 'scheduled_date')], [passed])).toEqual({})
    // Weekly: planned again for the very day this one is due.
    const weekly = task('WEEKLY', '2026-11-26', '2026-12-03')
    expect(idsByDay([entry(weekly, '2026-12-03', 'scheduled_date')], [weekly])).toEqual({
      '2026-12-03': ['WEEKLY'],
    })
  })
})

describe('dailyTasks', () => {
  it('knows a daily task by its next day, over a new year and a change of the clocks', () => {
    const entry = (id: string, projected_date: string) =>
      makeProjectedEntry({ projected_date, block: { id } })
    const open = [task('A', null, TODAY), task('B', null, TODAY)]
    const daily = (...entries: ActiveProjectedAgendaEntry[]) => [
      ...dailyTasks(projectedByDay(entries, open, DAYS)),
    ]
    expect(daily(entry('A', '2026-12-31'), entry('A', '2027-01-01'))).toEqual(['A'])
    expect(daily(entry('A', '2027-03-28'), entry('A', '2027-03-29'))).toEqual(['A'])
    expect(daily(entry('A', '2026-12-01'), entry('A', '2026-12-08'))).toEqual([])
    expect(daily(entry('A', '2026-12-01'), entry('B', '2026-12-02'))).toEqual([])
  })
})

describe('weekTasks', () => {
  // The week across the year's end; its Wednesday is today unless a case says otherwise.
  const MONDAY = '2026-12-28'
  /** Each list by name (a day's is its date), as `id` or `id: the dates a move changes`. */
  const placed = (tasks: BlockRow[], today = '2026-12-30') => {
    const { byDay, overdue, noDate } = weekTasks(tasks, {
      weekStart: MONDAY,
      today,
      titles: new Map([['SATURDAY', '2027-01-02']]),
    })
    const names = (rows: PlacedTask[]) =>
      rows.map(({ task: row, fields }) => [row.id, ...fields].join(' '))
    return Object.fromEntries(
      [
        // A view reads the days it shows.
        ...[...byDay].filter(([day]) => day >= MONDAY && day <= '2027-01-03'),
        ['overdue', overdue] as const,
        ['noDate', noDate] as const,
      ]
        .filter(([, rows]) => rows.length > 0)
        .map(([list, rows]) => [list, names(rows)]),
    )
  }

  it('lists a task on the first of its days, across the year’s end', () => {
    expect(
      placed([
        task('BOTH', '2026-12-31', '2027-01-01'),
        task('SAME', '2027-01-03', '2027-01-03'),
        undatedOn('SATURDAY'),
        task('UNDATED', null, null),
      ]),
    ).toEqual({
      '2026-12-31': ['BOTH scheduled_date'],
      '2027-01-02': ['ON_SATURDAY'],
      '2027-01-03': ['SAME due_date scheduled_date'],
      noDate: ['UNDATED'],
    })
  })

  it('late before this week is overdue; late within it stands on its day', () => {
    expect(
      placed([
        task('LATE', '2026-12-20', '2026-12-27'),
        task('PLAN_PASSED_NO_DUE', '2026-12-22', null),
        task('LATE_MONDAY', null, '2026-12-28'),
        task('LATE_PLANNED_THURSDAY', '2026-12-31', '2026-12-27'),
        task('LATE_PLANNED_TODAY', '2026-12-30', '2026-12-27'),
      ]),
    ).toEqual({
      '2026-12-28': ['LATE_MONDAY due_date'],
      overdue: [
        'PLAN_PASSED_NO_DUE scheduled_date',
        'LATE due_date scheduled_date',
        'LATE_PLANNED_THURSDAY due_date',
        'LATE_PLANNED_TODAY due_date',
      ],
    })
  })

  it('a passed plan that is not late yet stands under today, and moves from there', () => {
    expect(placed([task('PLANNED_LAST_WEEK', '2026-12-22', '2027-02-01')])).toEqual({
      '2026-12-30': ['PLANNED_LAST_WEEK scheduled_date'],
    })
    expect(placed([task('PLANNED_MONDAY', '2026-12-28', '2027-02-01')])).toEqual({
      '2026-12-30': ['PLANNED_MONDAY scheduled_date'],
    })
  })

  it('in a past week, overdue is only what was dated before that week', () => {
    expect(
      placed([task('BEFORE', null, '2026-12-27'), task('AFTER', null, '2027-01-05')], '2027-01-20'),
    ).toEqual({ overdue: ['BEFORE due_date'] })
  })

  it('in a coming week, overdue is what is late today, not what is due before that week', () => {
    expect(
      placed(
        [
          task('LATE', null, '2026-12-14'),
          task('DUE_TODAY', null, '2026-12-15'),
          task('PLANNED_BEFORE', '2026-12-10', '2027-02-01'),
        ],
        '2026-12-15',
      ),
    ).toEqual({ overdue: ['LATE due_date'] })
  })

  it('sorts a day and the undated by priority, the overdue by date first', () => {
    const row = (id: string, due: string | null, priority: string | null) =>
      makeBlock({ id, due_date: due, scheduled_date: null, priority })
    expect(
      placed([
        row('DAY_NONE', '2026-12-31', null),
        row('DAY_P1', '2026-12-31', '1'),
        row('OLD_P3', '2026-12-01', '3'),
        row('OLDER', '2026-11-01', null),
        row('OLD_P1', '2026-12-01', '1'),
        row('UNDATED_P2', null, '2'),
        row('UNDATED_P1', null, '1'),
      ]),
    ).toEqual({
      '2026-12-31': ['DAY_P1 due_date', 'DAY_NONE due_date'],
      overdue: ['OLDER due_date', 'OLD_P1 due_date', 'OLD_P3 due_date'],
      noDate: ['UNDATED_P1', 'UNDATED_P2'],
    })
  })
})

describe('placedInPanel', () => {
  const PAST = '2026-11-20'
  const FRIDAY = '2026-11-27'
  const NEXT_WEEK = '2026-12-04'
  const DUE = 'due_date'
  const PLAN = 'scheduled_date'
  it.each([
    // [where it stands, page, scheduled, due, the dates that put it there]
    ['overdue, both gone by', TODAY, PAST, '2026-11-21', [DUE, PLAN]],
    ['overdue, planned for a day to come', TODAY, FRIDAY, PAST, [DUE]],
    ['overdue, planned for today', TODAY, TODAY, PAST, [DUE]],
    ['overdue on a coming day’s page', FRIDAY, PAST, '2026-11-21', [DUE, PLAN]],
    ['today, due', TODAY, null, TODAY, [DUE]],
    ['today, due and planned', TODAY, TODAY, TODAY, [DUE, PLAN]],
    ['today, by a plan gone by', TODAY, PAST, FRIDAY, [PLAN]],
    ['today, due and by a plan gone by', TODAY, PAST, TODAY, [DUE, PLAN]],
    ['this week, by the nearer date', TODAY, FRIDAY, NEXT_WEEK, [PLAN]],
    ['later', TODAY, null, NEXT_WEEK, [DUE]],
    ['no date', TODAY, null, null, []],
    ['a coming day, planned and due later', FRIDAY, FRIDAY, NEXT_WEEK, [PLAN]],
  ])('%s', (_where, day, scheduled, due, fields) => {
    const row = task('T', scheduled, due)
    const placed = placedInPanel(row, day, { day, today: TODAY, weekEnd: WEEK_END }, DAYS)
    expect(placed).toMatchObject({ task: row, fields })
  })

  it('a day gone by gives its own tasks', () => {
    const row = task('T', FRIDAY, PAST)
    expect(placedInPanel(row, PAST, null, DAYS)).toEqual({ task: row, date: PAST, fields: [DUE] })
  })

  it('is nothing on a coming day’s page for a task dated between today and that day', () => {
    const dates = { day: FRIDAY, today: TODAY, weekEnd: WEEK_END }
    expect(placedInPanel(task('T', null, '2026-11-26'), FRIDAY, dates, DAYS)).toBeUndefined()
  })

  it('is nothing for a line that is no task, or a task another property lists', () => {
    const line = makeBlock({ todo_state: null, due_date: PAST })
    expect(placedInPanel(line, PAST, null, DAYS)).toBeUndefined()
    expect(placedInPanel(task('T', null, FRIDAY), PAST, null, DAYS)).toBeUndefined()
    expect(placedInPanel(task('T', null, null), PAST, null, DAYS)).toBeUndefined()
  })
})

describe('groupByPage', () => {
  it('runs the pages by their earliest row and keeps the rows’ order inside each', () => {
    const rows = [
      makeBlock({ id: 'B1', page_id: 'P_B' }),
      makeBlock({ id: 'A1', page_id: 'P_A' }),
      makeBlock({ id: 'B2', page_id: 'P_B' }),
      makeBlock({ id: 'A2', page_id: 'P_A' }),
    ]
    expect(groupByPage(rows).map((g) => [g.pageId, ids(g.rows)])).toEqual([
      ['P_B', ['B1', 'B2']],
      ['P_A', ['A1', 'A2']],
    ])
  })
})
