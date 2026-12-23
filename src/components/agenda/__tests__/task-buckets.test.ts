import { describe, expect, it } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import {
  bucketTasks,
  groupByPage,
  isOverdue,
  taskDate,
  tasksByDay,
  weekTasks,
} from '@/components/agenda/task-buckets'
import type { PlacedTask } from '@/hooks/useBlockReschedule'
import type { BlockRow } from '@/lib/bindings'

const TODAY = '2026-11-25'
const WEEK_END = '2026-11-29'

function ids(rows: { id: string }[]): string[] {
  return rows.map((r) => r.id)
}

const task = (id: string, scheduled: string | null, due: string | null) =>
  makeBlock({ id, todo_state: 'TODO', scheduled_date: scheduled, due_date: due })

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

describe('bucketTasks', () => {
  /** Every bucket that holds something, by id. */
  const filled = (day: string, open: BlockRow[], dayRows: BlockRow[] = []) =>
    Object.fromEntries(
      Object.entries(bucketTasks(dayRows, open, { day, today: TODAY, weekEnd: WEEK_END }))
        .filter(([, rows]) => rows.length > 0)
        .map(([bucket, rows]) => [bucket, ids(rows)]),
    )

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
        task('UNDATED', null, null),
      ]),
    ).toEqual({
      overdue: ['DUE_PASSED', 'DUE_PASSED_PLANNED_TODAY', 'PLAN_PASSED_NO_DUE'],
      today: ['PLAN_PASSED_DUE_LATER', 'PLAN_PASSED_DUE_TODAY', 'PLANNED_TODAY'],
      thisWeek: ['WEEK_FIRST_DAY', 'WEEK_LAST_DAY'],
      later: ['LATER'],
      noDate: ['UNDATED'],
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
        task('PLAN_PASSED_DUE_THAT_WEEK', '2026-11-20', '2026-11-28'),
        task('LATER', null, '2026-12-02'),
        task('UNDATED', null, null),
      ]),
    ).toEqual({
      overdue: ['LATE'],
      today: ['THAT_DAY', 'PLANNED_THAT_DAY_DUE_BETWEEN', 'PLANNED_BETWEEN_DUE_THAT_DAY'],
      thisWeek: ['PLAN_PASSED_DUE_THAT_WEEK'],
      later: ['LATER'],
      noDate: ['UNDATED'],
    })
  })

  it("lists the day's own rows under the day, unless their date puts them elsewhere", () => {
    const late = task('LATE_PLANNED_TODAY', TODAY, '2026-11-20')
    const byProperty = makeBlock({ id: 'PROPERTY', todo_state: null, due_date: null })
    expect(filled(TODAY, [late], [late, byProperty])).toEqual({
      overdue: ['LATE_PLANNED_TODAY'],
      today: ['PROPERTY'],
    })
  })

  it('sorts a tab by date, then priority', () => {
    const open = [
      makeBlock({ id: 'NOV28_P3', due_date: '2026-11-28', priority: '3' }),
      makeBlock({ id: 'NOV27_NONE', due_date: '2026-11-27', priority: null }),
      makeBlock({ id: 'NOV28_P1', due_date: '2026-11-28', priority: '1' }),
      makeBlock({ id: 'NOV27_P2', due_date: '2026-11-27', priority: '2' }),
    ]
    expect(
      ids(bucketTasks([], open, { day: TODAY, today: TODAY, weekEnd: WEEK_END }).thisWeek),
    ).toEqual(['NOV27_P2', 'NOV27_NONE', 'NOV28_P1', 'NOV28_P3'])
  })

  it('on a coming day’s page, sorts a tab by the date that put a task there, not a passed plan', () => {
    expect(
      filled('2026-11-26', [
        task('DUE_DEC_3', '2026-11-20', '2026-12-03'),
        task('DUE_DEC_1', '2026-11-23', '2026-12-01'),
      ]),
    ).toEqual({ later: ['DUE_DEC_1', 'DUE_DEC_3'] })
  })
})

describe('isOverdue', () => {
  it.each([
    ['due yesterday', '2026-11-24', null, true],
    ['due today', TODAY, null, false],
    ['planned for yesterday, due later', '2026-12-01', '2026-11-24', false],
    ['planned for yesterday, no due date', null, '2026-11-24', true],
    ['undated', null, null, false],
  ])('%s', (_name, due, scheduled, overdue) => {
    expect(isOverdue(makeBlock({ due_date: due, scheduled_date: scheduled }), TODAY)).toBe(overdue)
  })
})

describe('tasksByDay', () => {
  it('lists a task on its due and on its scheduled day, once where they are one day', () => {
    const days = tasksByDay([
      makeBlock({ id: 'BOTH', due_date: '2026-11-27', scheduled_date: '2026-11-25' }),
      makeBlock({ id: 'SAME', due_date: '2026-11-25', scheduled_date: '2026-11-25' }),
      makeBlock({ id: 'UNDATED', due_date: null, scheduled_date: null }),
    ])
    expect([...days].map(([day, rows]) => [day, ids(rows)])).toEqual([
      ['2026-11-27', ['BOTH']],
      ['2026-11-25', ['BOTH', 'SAME']],
    ])
  })

  it('sorts a day by priority', () => {
    const due = (id: string, priority: string | null) =>
      makeBlock({ id, due_date: TODAY, scheduled_date: null, priority })
    const days = tasksByDay([due('NONE', null), due('P3', '3'), due('P1', '1')])
    expect(ids(days.get(TODAY) ?? [])).toEqual(['P1', 'P3', 'NONE'])
  })
})

describe('weekTasks', () => {
  // The week across the year's end; its Wednesday is today unless a case says otherwise.
  const DAYS = [
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
    '2027-01-03',
  ]
  /** Each list by name (a day's is its date), as `id` or `id: the dates a move changes`. */
  const placed = (tasks: BlockRow[], today = '2026-12-30') => {
    const { byDay, overdue, noDate } = weekTasks(tasks, { days: DAYS, today })
    const names = (rows: PlacedTask[]) =>
      rows.map(({ task: row, fields }) => [row.id, ...fields].join(' '))
    return Object.fromEntries(
      [...byDay, ['overdue', overdue] as const, ['noDate', noDate] as const]
        .filter(([, rows]) => rows.length > 0)
        .map(([list, rows]) => [list, names(rows)]),
    )
  }

  it('lists a task on both its days, across the year’s end, and none outside the week', () => {
    expect(
      placed([
        task('BOTH', '2026-12-31', '2027-01-01'),
        task('SAME', '2027-01-03', '2027-01-03'),
        task('NEXT_WEEK', null, '2027-01-04'),
        task('UNDATED', null, null),
      ]),
    ).toEqual({
      '2026-12-31': ['BOTH scheduled_date'],
      '2027-01-01': ['BOTH due_date'],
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
      '2026-12-30': ['LATE_PLANNED_TODAY scheduled_date'],
      '2026-12-31': ['LATE_PLANNED_THURSDAY scheduled_date'],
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
      '2026-12-28': ['PLANNED_MONDAY scheduled_date'],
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
