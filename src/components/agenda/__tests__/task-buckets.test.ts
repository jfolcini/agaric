import { describe, expect, it } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import {
  bucketTasks,
  groupByPage,
  isOverdue,
  taskDate,
  tasksByDay,
} from '@/components/agenda/task-buckets'
import type { BlockRow } from '@/lib/bindings'

const TODAY = '2026-11-25'
const WEEK_END = '2026-11-29'

function ids(rows: { id: string }[]): string[] {
  return rows.map((r) => r.id)
}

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
  const task = (id: string, scheduled: string | null, due: string | null) =>
    makeBlock({ id, todo_state: 'TODO', scheduled_date: scheduled, due_date: due })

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
