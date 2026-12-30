import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow, makePropertyRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { i18n } from '@/lib/i18n'
import { loadLocale } from '@/lib/i18n/set-locale'
import { logger } from '@/lib/logger'
import { useRepeatCancelQuestion } from '@/lib/repeat-cancel'
import {
  formatRepeatLabel,
  readRepeatRule,
  reloadIfRepeating,
  setTodoState,
  setTodoStateBatch,
  TaskStateKept,
} from '@/lib/repeat-utils'

// Use the real i18n instance (initialized in test-setup.ts) so the test
// exercises actual translated strings from the `en` resource bundle.
const t = i18n.t.bind(i18n)

describe('readRepeatRule', () => {
  it.each([
    ['every 2 weeks', '+2w'],
    ['Every  3 Days', '+3d'],
    ['every 1 month', 'monthly'],
    ['every year', 'yearly'],
    [' Weekly ', 'weekly'],
    ['.+2W', '.+2w'],
    ['every 2 weeks (from completion)', '.+2w'],
    ['daily (catch-up)', '++daily'],
    ['every other week', 'every other week'],
    ['every 2 dogs', 'every 2 dogs'],
    ['', ''],
  ])('reads %j as %j', (typed, rule) => {
    expect(readRepeatRule(typed, t)).toBe(rule)
  })

  it('reads what the chip says in the app’s language', async () => {
    await loadLocale('de')
    const de = i18n.getFixedT('de')
    for (const rule of ['weekly', '.+3d', '++2m', '4y']) {
      expect(readRepeatRule(formatRepeatLabel(rule, de), de)).toBe(rule)
    }
  })
})

describe('formatRepeatLabel', () => {
  it('returns "daily" for standard daily', () => {
    expect(formatRepeatLabel('daily', t)).toBe('daily')
  })

  it('returns "weekly (from completion)" for .+weekly', () => {
    expect(formatRepeatLabel('.+weekly', t)).toBe('weekly (from completion)')
  })

  it('returns "monthly (catch-up)" for ++monthly', () => {
    expect(formatRepeatLabel('++monthly', t)).toBe('monthly (catch-up)')
  })

  it('returns "every 3 days" for +3d', () => {
    expect(formatRepeatLabel('+3d', t)).toBe('every 3 days')
  })

  it('returns "every 2 weeks" for 2w', () => {
    expect(formatRepeatLabel('2w', t)).toBe('every 2 weeks')
  })

  it('returns raw value for unknown format', () => {
    expect(formatRepeatLabel('custom-value', t)).toBe('custom-value')
  })

  it('returns "yearly" for standard yearly', () => {
    expect(formatRepeatLabel('yearly', t)).toBe('yearly')
  })

  it('returns empty string for empty input', () => {
    expect(formatRepeatLabel('', t)).toBe('')
  })

  it('returns "daily (from completion)" for .+daily', () => {
    expect(formatRepeatLabel('.+daily', t)).toBe('daily (from completion)')
  })

  it('returns "daily (catch-up)" for ++daily', () => {
    expect(formatRepeatLabel('++daily', t)).toBe('daily (catch-up)')
  })

  it.each([
    ['1d', 'daily'],
    ['+1w', 'weekly'],
    ['.+1m', 'monthly (from completion)'],
    ['++1y', 'yearly (catch-up)'],
  ])('names a count of one as the rule in words is named (%s)', (rule, label) => {
    expect(formatRepeatLabel(rule, t)).toBe(label)
  })

  it('returns "every 2 years" for +2y', () => {
    expect(formatRepeatLabel('+2y', t)).toBe('every 2 years')
  })

  // Verify the function reads from the i18n bundle rather than
  // hardcoded English literals — swapping a key changes the output.
  it('uses translated strings from the i18n bundle', () => {
    const original = i18n.getResource('en', 'translation', 'repeat.daily') as string
    try {
      i18n.addResource('en', 'translation', 'repeat.daily', 'TODOS_OS_DIAS')
      expect(formatRepeatLabel('daily', t)).toBe('TODOS_OS_DIAS')
    } finally {
      i18n.addResource('en', 'translation', 'repeat.daily', original)
    }
  })
})

describe('reloadIfRepeating (#5285)', () => {
  const REPEAT = makePropertyRow({ key: 'repeat', value_text: '+1w' })

  it.each([
    ['reloads the page when a repeating block is completed', REPEAT, 'DONE', 1],
    ['reloads the page when a repeating block is cancelled', REPEAT, 'CANCELLED', 1],
    ['leaves the page alone when a repeating block is reopened', REPEAT, 'TODO', 0],
    ['leaves the page alone when a repeating block stops being a task', REPEAT, null, 0],
    ['leaves the page alone when the block does not repeat', null, 'DONE', 0],
  ])('%s', async (_name, repeat, state, loads) => {
    stubInvoke(vi.mocked(invoke), {
      get_property: (args) =>
        args['blockId'] === 'BLOCK_1' && args['key'] === 'repeat' ? repeat : null,
    })
    const load = vi.fn(() => Promise.resolve())

    await reloadIfRepeating('BLOCK_1', state, { getState: () => ({ load }) })

    expect(load).toHaveBeenCalledTimes(loads)
  })

  it('logs a failed lookup and leaves the page alone', async () => {
    stubInvoke(vi.mocked(invoke), {
      get_property: () => {
        throw new Error('pool busy')
      },
    })
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const load = vi.fn(() => Promise.resolve())

    await reloadIfRepeating('BLOCK_1', 'DONE', { getState: () => ({ load }) })

    expect(load).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'repeat-utils',
      'repeat lookup after a state write failed',
      { blockId: 'BLOCK_1' },
      expect.any(Error),
    )
    warn.mockRestore()
  })
})

describe('setTodoState', () => {
  it.each([
    ['warns when a completed repeat had no date to shift', true, 1],
    ['stays quiet otherwise', false, 0],
  ])('%s', async (_name, needsDate, warnings) => {
    const row = makeBlockRow({ id: 'BLOCK_1', todo_state: 'DONE' })
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: () => ({
        ...row,
        ...(needsDate && { repeat_needs_date: true }),
        op_refs: [],
      }),
      get_property: () => null,
    })

    const set = await setTodoState('BLOCK_1', 'DONE')

    expect(set.todo_state).toBe('DONE')
    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(warnings)
    if (warnings > 0) {
      expect(vi.mocked(toast.warning)).toHaveBeenCalledWith(
        'No next occurrence: the repeat needs a due or scheduled date.',
      )
    }
  })

  it.each([
    ['DONE', 'BLOCK_DEP', 1],
    ['DONE', null, 0],
    ['TODO', 'BLOCK_DEP', 0],
    ['CANCELLED', 'BLOCK_DEP', 0],
    [null, 'BLOCK_DEP', 0],
  ])('set to %s while waiting for %s: %i dependency warning', async (state, dep, warnings) => {
    const read = vi.fn((key: string) =>
      key === 'blocked_by' && dep ? makePropertyRow({ key, value_ref: dep }) : null,
    )
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: () => ({ ...makeBlockRow({ id: 'BLOCK_1' }), op_refs: [] }),
      get_property: ({ key }) => read(key as string),
    })

    await setTodoState('BLOCK_1', state)

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    if (state === 'DONE') await waitFor(() => expect(read).toHaveReturned())
    await act(async () => {})
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
    expect(vi.mocked(toast.warning)).toHaveBeenCalledTimes(warnings)
    if (warnings > 0) {
      expect(vi.mocked(toast.warning)).toHaveBeenCalledWith(
        t('dependency.dependencyWarning'),
        expect.objectContaining({ id: 'dependency-warning' }),
      )
    }
  })

  it('completes a task whose dependency cannot be read, and logs it', async () => {
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: () => ({
        ...makeBlockRow({ id: 'BLOCK_1', todo_state: 'DONE' }),
        op_refs: [],
      }),
      get_property: () => {
        throw new Error('pool busy')
      },
    })
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    expect((await setTodoState('BLOCK_1', 'DONE')).todo_state).toBe('DONE')

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'repeat-utils',
        'dependency check failed',
        { blockId: 'BLOCK_1' },
        expect.any(Error),
      ),
    )
    warn.mockRestore()
  })

  it('rejects a refused write without a toast', async () => {
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: () => {
        throw new Error('block not found')
      },
    })

    await expect(setTodoState('BLOCK_1', 'DONE')).rejects.toThrow()
    expect(vi.mocked(toast.warning)).not.toHaveBeenCalled()
  })
})

describe('setTodoState cancelling a task', () => {
  const written: unknown[] = []
  beforeEach(() => {
    written.length = 0
    stubInvoke(vi.mocked(invoke), {
      get_property: ({ blockId, key }) =>
        blockId !== 'PLAIN' && key === 'repeat'
          ? makePropertyRow({ key: 'repeat', value_text: 'weekly' })
          : null,
      get_block: ({ blockId }) =>
        makeBlockRow({
          id: blockId as string,
          todo_state: blockId === 'CANCELLED_ONE' ? 'CANCELLED' : 'TODO',
        }),
      set_todo_state: ({ blockId, state, skipOccurrence }) => {
        written.push([blockId, state, skipOccurrence])
        return { ...makeBlockRow({ id: blockId as string }), op_refs: [] }
      },
    })
  })

  it.each([
    ['end_series', false],
    ['skip_occurrence', true],
  ] as const)('asks about a repeating task and writes the answer %s', async (answer, skips) => {
    const { result } = renderHook(() => useRepeatCancelQuestion())
    const set = setTodoState('REPEATS', 'CANCELLED')
    await waitFor(() => expect(result.current).not.toBeNull())
    expect(written).toEqual([])

    act(() => result.current?.answer(answer))
    await set

    expect(written).toEqual([['REPEATS', 'CANCELLED', skips]])
    expect(result.current).toBeNull()
  })

  it('writes nothing when the question is dismissed', async () => {
    const { result } = renderHook(() => useRepeatCancelQuestion())
    const set = setTodoState('REPEATS', 'CANCELLED')
    const kept = expect(set).rejects.toBeInstanceOf(TaskStateKept)
    await waitFor(() => expect(result.current).not.toBeNull())

    act(() => result.current?.answer(null))
    await kept

    expect(written).toEqual([])
  })

  it('dismisses an open question when another task asks', async () => {
    const { result } = renderHook(() => useRepeatCancelQuestion())
    const first = expect(setTodoState('REPEATS', 'CANCELLED')).rejects.toBeInstanceOf(TaskStateKept)
    await waitFor(() => expect(result.current).not.toBeNull())
    const second = setTodoState('REPEATS', 'CANCELLED')
    await first

    act(() => result.current?.answer('skip_occurrence'))
    await second

    expect(written).toEqual([['REPEATS', 'CANCELLED', true]])
  })

  it.each([
    ['a task that does not repeat', 'PLAIN', 'CANCELLED', {}],
    ['a repeating task completed', 'REPEATS', 'DONE', {}],
    ['a task already cancelled', 'CANCELLED_ONE', 'CANCELLED', {}],
    ['typed Markdown', 'REPEATS', 'CANCELLED', { ask: false }],
  ])('asks nothing for %s', async (_name, blockId, state, options) => {
    const { result } = renderHook(() => useRepeatCancelQuestion())

    await setTodoState(blockId, state, options)

    expect(result.current).toBeNull()
    expect(written).toEqual([[blockId, state, false]])
  })
})

describe('setTodoStateBatch', () => {
  it.each([
    [undefined, null],
    [
      1,
      '1 repeating task was completed without a next occurrence. One is only made for a task completed on its own.',
    ],
    [
      2,
      '2 repeating tasks were completed without a next occurrence. One is only made for a task completed on its own.',
    ],
  ])('with %s repeats skipped warns %s', async (skipped, warning) => {
    stubInvoke(vi.mocked(invoke), {
      set_todo_state_batch: () => ({
        updated: 3,
        ...(skipped !== undefined && { repeats_skipped: skipped }),
        op_refs: [],
      }),
    })

    const set = await setTodoStateBatch(['A', 'B', 'C'], 'DONE')

    expect(set.updated).toBe(3)
    expect(vi.mocked(toast.warning).mock.calls).toEqual(warning === null ? [] : [[warning]])
  })
})
