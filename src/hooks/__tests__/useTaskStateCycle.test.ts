import { invoke } from '@tauri-apps/api/core'
import { renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow, makePropertyRow, withOps } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { answerRepeatCancel } from '@/__tests__/helpers/repeat-cancel'
import { useTaskStateCycle } from '@/hooks/useTaskStateCycle'
import { announce } from '@/lib/announcer'

vi.mock('@tauri-apps/api/core', async () => {
  const { ignoreUnsetOptions, strictInvokeFallback } = await import('@/__tests__/helpers/invoke')
  return {
    invoke: ignoreUnsetOptions(vi.fn(strictInvokeFallback)),
  }
})
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

const mockedInvoke = vi.mocked(invoke)

/** A one-block backend: `set_todo_state` writes the state `get` reads back. */
function stubBackend(fail = false): { get: () => string | null } {
  let state: string | null = 'TODO'
  stubInvoke(mockedInvoke, {
    get_property: () => makePropertyRow({ key: 'repeat', value_text: 'weekly' }),
    get_block: () => makeBlockRow({ id: 'B1', todo_state: state }),
    set_todo_state: (args) => {
      if (fail) throw new Error('refused')
      state = (args['state'] as string | null) ?? null
      return withOps(makeBlockRow({ id: 'B1', todo_state: state }))
    },
  })
  return { get: () => state }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useTaskStateCycle', () => {
  it('moves a task to the next state in the block cycle', async () => {
    const backend = stubBackend()
    const { result } = renderHook(() => useTaskStateCycle())

    await result.current('B1', 'TODO')
    expect(backend.get()).toBe('DOING')
    await result.current('B1', 'DOING')
    expect(backend.get()).toBe('DONE')
  })

  it('reports a refused write instead of rejecting', async () => {
    const backend = stubBackend(true)
    const { result } = renderHook(() => useTaskStateCycle())

    await expect(result.current('B1', 'TODO')).resolves.toBeUndefined()
    expect(backend.get()).toBe('TODO')
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('cancels a repeating task once the question is answered', async () => {
    const backend = stubBackend()
    const { result } = renderHook(() => useTaskStateCycle())

    const cycled = result.current('B1', 'DONE')
    await answerRepeatCancel('skip_occurrence')
    await cycled

    expect(backend.get()).toBe('CANCELLED')
    expect(announce).toHaveBeenCalledExactlyOnceWith('Task state: Cancelled')
  })

  it('says nothing when the question is dismissed, and leaves the task', async () => {
    const backend = stubBackend()
    const { result } = renderHook(() => useTaskStateCycle())

    const cycled = result.current('B1', 'DONE')
    await answerRepeatCancel(null)
    await cycled

    expect(backend.get()).toBe('TODO')
    expect(announce).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })
})
