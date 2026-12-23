import { invoke } from '@tauri-apps/api/core'
import { renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow, makePropertyRow, withOps } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { answerRepeatCancel } from '@/__tests__/helpers/repeat-cancel'
import { useSetRowTaskState } from '@/hooks/useSetRowTaskState'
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

describe('useSetRowTaskState', () => {
  it('sets the state it is given', async () => {
    const backend = stubBackend()
    const { result } = renderHook(() => useSetRowTaskState())

    await result.current('B1', 'DONE')

    expect(backend.get()).toBe('DONE')
    expect(announce).toHaveBeenCalledExactlyOnceWith('Task state: Done')
  })

  it('reports a refused write instead of rejecting', async () => {
    const backend = stubBackend(true)
    const { result } = renderHook(() => useSetRowTaskState())

    await expect(result.current('B1', 'DONE')).resolves.toBeUndefined()
    expect(backend.get()).toBe('TODO')
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('cancels a repeating task once the question is answered', async () => {
    const backend = stubBackend()
    const { result } = renderHook(() => useSetRowTaskState())

    const written = result.current('B1', 'CANCELLED')
    await answerRepeatCancel('skip_occurrence')
    await written

    expect(backend.get()).toBe('CANCELLED')
    expect(announce).toHaveBeenCalledExactlyOnceWith('Task state: Cancelled')
  })

  it('says nothing when the question is dismissed, and leaves the task', async () => {
    const backend = stubBackend()
    const { result } = renderHook(() => useSetRowTaskState())

    const written = result.current('B1', 'CANCELLED')
    await answerRepeatCancel(null)
    await written

    expect(backend.get()).toBe('TODO')
    expect(announce).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })
})
