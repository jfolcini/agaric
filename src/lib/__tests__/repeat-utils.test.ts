import { invoke } from '@tauri-apps/api/core'
import { toast } from 'sonner'
import { describe, expect, it, vi } from 'vitest'

import { makeBlockRow, makePropertyRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { formatRepeatLabel, reloadIfRepeating, setTodoState } from '@/lib/repeat-utils'

// Use the real i18n instance (initialized in test-setup.ts) so the test
// exercises actual translated strings from the `en` resource bundle.
const t = i18n.t.bind(i18n)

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

  it('returns "every 1 month" for 1m (singular)', () => {
    expect(formatRepeatLabel('1m', t)).toBe('every 1 month')
  })

  it('returns "every 1 day" for 1d (singular)', () => {
    expect(formatRepeatLabel('1d', t)).toBe('every 1 day')
  })

  it('returns "every 1 week" for 1w (singular)', () => {
    expect(formatRepeatLabel('1w', t)).toBe('every 1 week')
  })

  it('returns "every 2 years" for +2y', () => {
    expect(formatRepeatLabel('+2y', t)).toBe('every 2 years')
  })

  it('returns "every 1 year" for 1y (singular)', () => {
    expect(formatRepeatLabel('1y', t)).toBe('every 1 year')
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
  it.each([
    [
      'reloads the page when the block repeats',
      makePropertyRow({ key: 'repeat', value_text: '+1w' }),
      1,
    ],
    ['leaves the page alone when the block does not repeat', null, 0],
  ])('%s', async (_name, repeat, loads) => {
    stubInvoke(vi.mocked(invoke), {
      get_property: (args) =>
        args['blockId'] === 'BLOCK_1' && args['key'] === 'repeat' ? repeat : null,
    })
    const load = vi.fn(() => Promise.resolve())

    await reloadIfRepeating('BLOCK_1', { getState: () => ({ load }) })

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

    await reloadIfRepeating('BLOCK_1', { getState: () => ({ load }) })

    expect(load).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      'repeat-utils',
      'repeat lookup after DONE failed',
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
