/**
 * Tests for useCheckboxSyntax hook.
 *
 * Validates:
 *  - When setTodoState rejects, the .catch arm logs via `logger.error` AND
 *    surfaces a toast (no silent catch).
 *  - When setTodoState rejects, the optimistic `todo_state` mutation is
 *    reverted to the prior value.
 */

import { invoke } from '@tauri-apps/api/core'
import { renderHook, waitFor } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { act } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow, makePropertyRow, withOps } from '@/__tests__/fixtures'
import { mockInvokeCommands, stubInvoke } from '@/__tests__/helpers/invoke'
import { answerRepeatCancel } from '@/__tests__/helpers/repeat-cancel'
import { useCheckboxSyntax } from '@/hooks/useCheckboxSyntax'
import { commands } from '@/lib/bindings'
import type { AppError, PropertyRow } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { createPageBlockStore, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

// The hook calls the generated bindings directly, so the seam this
// suite stubs is `commands.*` rather than the retired hand-written wrapper.
// Spreading `actual.commands` keeps every other command real, and stubbing at
// the envelope level means the production `unwrap` runs for real.
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      setTodoState: vi.fn(),
      // Checkbox-syntax DONE path reads `blocked_by` via the single-key
      // `get_property` command.
      getProperty: vi.fn(),
      getBatchProperties: vi.fn(() => Promise.resolve({ status: 'ok', data: {} })),
    },
  }
})

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    warning: vi.fn(),
  },
}))

const onNewAction = vi.hoisted(() => vi.fn())
vi.mock('@/stores/undo', () => ({
  useUndoStore: {
    getState: () => ({ onNewAction }),
  },
}))

const mockedSetTodoState = vi.mocked(commands.setTodoState)
const mockedGetProperty = vi.mocked(commands.getProperty)
const mockedLoggerError = vi.mocked(logger.error)
const mockedToastError = vi.mocked(toast.error)

describe('useCheckboxSyntax', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('logs via logger.error AND surfaces a toast when setTodoState rejects', async () => {
    const failure = new Error('ipc failed')
    mockedSetTodoState.mockRejectedValue(failure)

    const pageStore = createPageBlockStore('R1')

    const { result } = renderHook(() =>
      useCheckboxSyntax({
        focusedBlockId: 'B1',
        pageStore,
        t: ((k: string) => k) as unknown as TFunction,
      }),
    )

    await act(async () => {
      result.current('DONE')
      // Flush the rejection through the microtask queue.
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedLoggerError).toHaveBeenCalledWith(
      'useCheckboxSyntax',
      'setTodoState failed',
      { blockId: 'B1', state: 'DONE' },
      failure,
    )
    expect(mockedToastError).toHaveBeenCalledWith('blockTree.setTaskStateFailed')
  })

  it('shows the task while an earlier write of the block is out, and takes it back if refused', async () => {
    const pageStore = createPageBlockStore('R1')
    pageStore.setState({ blocks: [makeBlock({ id: 'B1' })] })
    const shown = () => pageStore.getState().blocksById.get('B1')?.todo_state
    let answer = (): void => undefined
    const earlier = pageStore.getState().optimisticWrite('B1', () => ({
      send: () => new Promise<void>((resolve) => (answer = resolve)),
      failed: () => undefined,
      commit: () => undefined,
    }))
    mockedSetTodoState.mockRejectedValue(new Error('ipc failed'))
    const { result } = renderHook(() =>
      useCheckboxSyntax({
        focusedBlockId: 'B1',
        pageStore,
        t: ((k: string) => k) as unknown as TFunction,
      }),
    )

    act(() => result.current('TODO'))
    expect(mockedSetTodoState).not.toHaveBeenCalled()
    expect(shown()).toBe('TODO')

    await act(async () => {
      answer()
      await earlier
    })
    await waitFor(() => expect(shown()).toBeNull())
    expect(mockedSetTodoState).toHaveBeenCalledOnce()
  })

  it('an undo before the checkbox is sent gives back what a list marker left, not what it took', async () => {
    const pageStore = createPageBlockStore('R1')
    pageStore.setState({ blocks: [makeBlock({ id: 'B1', todo_state: 'TODO' })] })
    const shown = () => pageStore.getState().blocksById.get('B1')?.todo_state
    let answer = (): void => undefined
    const { optimisticWrite } = pageStore.getState()
    const noted = { failed: () => undefined, commit: () => undefined }
    void optimisticWrite('B1', () => ({
      ...noted,
      send: () => new Promise<void>((resolve) => (answer = resolve)),
    }))
    void optimisticWrite('B1', () => ({
      ...noted,
      patch: { todo_state: null },
      send: () => Promise.resolve(),
    }))
    mockedSetTodoState.mockResolvedValue({
      status: 'ok',
      data: withOps(makeBlockRow({ id: 'B1' })),
    } as never)
    stubInvoke(vi.mocked(invoke), {})
    const { result } = renderHook(() =>
      useCheckboxSyntax({
        focusedBlockId: 'B1',
        pageStore,
        t: ((k: string) => k) as unknown as TFunction,
      }),
    )
    act(() => {
      result.current('DONE')
      result.current(null)
    })
    answer()
    await waitFor(() =>
      expect(mockedSetTodoState.mock.calls.map(([, state]) => state)).toEqual(['DONE', null]),
    )
    expect(shown()).toBeNull()
  })

  it('treats a { status: "error" } envelope as a failure, not a silent success (#2927)', async () => {
    // The retired hand-written wrapper owned the `unwrap`; the call site now
    // does. `commands.*` RESOLVES a `{ status: 'error' }` envelope instead of
    // rejecting, so a call site that dropped `unwrap` would run the SUCCESS
    // branch on a backend failure. No rejection-based test can see that — a
    // rejected mock takes the `.catch` arm whether or not `unwrap` is there.
    const appError: AppError = { kind: 'validation', message: 'bad state' }
    mockedSetTodoState.mockResolvedValue({ status: 'error', error: appError })

    const pageStore = createPageBlockStore('R1')

    const { result } = renderHook(() =>
      useCheckboxSyntax({
        focusedBlockId: 'B1',
        pageStore,
        t: ((k: string) => k) as unknown as TFunction,
      }),
    )

    await act(async () => {
      result.current('DONE')
      await Promise.resolve()
    })

    // Also pins the positional argument order of the migrated call.
    expect(mockedSetTodoState).toHaveBeenCalledWith('B1', 'DONE', false)
    await waitFor(() => {
      expect(mockedLoggerError).toHaveBeenCalledWith(
        'useCheckboxSyntax',
        'setTodoState failed',
        { blockId: 'B1', state: 'DONE' },
        appError,
      )
    })
    expect(mockedToastError).toHaveBeenCalledWith('blockTree.setTaskStateFailed')
  })

  it.each([null, 'DOING'])(
    'null, the undo of a typed checkbox, puts back the state the block had: %j',
    async (state) => {
      mockedSetTodoState.mockResolvedValue({
        status: 'ok',
        data: withOps(makeBlockRow({ id: 'B1' })),
      } as never)
      stubInvoke(vi.mocked(invoke), {})
      const pageStore = createPageBlockStore('R1')
      pageStore.setState({ blocks: [makeBlock({ id: 'B1', todo_state: state })] })
      const { result } = renderHook(() =>
        useCheckboxSyntax({
          focusedBlockId: 'B1',
          pageStore,
          t: ((k: string) => k) as unknown as TFunction,
        }),
      )
      const shown = () => pageStore.getState().blocksById.get('B1')?.todo_state

      await act(async () => result.current('DONE'))
      expect(shown()).toBe('DONE')
      await act(async () => result.current(null))

      await waitFor(() => expect(shown()).toBe(state))
      expect(mockedSetTodoState).toHaveBeenLastCalledWith('B1', state, false)
    },
  )

  it('reverts the optimistic todo_state mutation when setTodoState rejects', async () => {
    mockedSetTodoState.mockRejectedValue(new Error('ipc failed'))

    const pageStore = createPageBlockStore('R1')
    pageStore.setState({ blocks: [makeBlock({ id: 'B1', todo_state: 'TODO' })] })

    const { result } = renderHook(() =>
      useCheckboxSyntax({
        focusedBlockId: 'B1',
        pageStore,
        t: ((k: string) => k) as unknown as TFunction,
      }),
    )

    await act(async () => {
      result.current('DONE')
    })

    await waitFor(() => {
      const block = pageStore.getState().blocks.find((b) => b.id === 'B1')
      expect(block?.todo_state).toBe('TODO')
    })
  })

  it('puts the state back without an error when the user keeps a repeating task', async () => {
    mockedGetProperty.mockResolvedValue({
      status: 'ok',
      data: makePropertyRow({ key: 'repeat', value_text: 'weekly' }),
    })
    stubInvoke(vi.mocked(invoke), {
      get_block: () => makeBlockRow({ id: 'B1', todo_state: 'TODO' }),
    })
    const pageStore = createPageBlockStore('R1')
    pageStore.setState({ blocks: [makeBlock({ id: 'B1', todo_state: 'TODO' })] })
    const { result } = renderHook(() =>
      useCheckboxSyntax({
        focusedBlockId: 'B1',
        pageStore,
        t: ((k: string) => k) as unknown as TFunction,
      }),
    )

    act(() => result.current('CANCELLED'))
    await answerRepeatCancel(null)

    await waitFor(() => expect(pageStore.getState().blocksById.get('B1')?.todo_state).toBe('TODO'))
    expect(mockedSetTodoState).not.toHaveBeenCalled()
    expect(mockedLoggerError).not.toHaveBeenCalled()
    expect(mockedToastError).not.toHaveBeenCalled()
  })
})

describe('useCheckboxSyntax — [x] on a repeating task (#5285)', () => {
  const REPEAT = makePropertyRow({ key: 'repeat', value_text: '+1w' })

  beforeEach(() => {
    vi.clearAllMocks()
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    // The page as the backend holds it after the DONE: the block and its next occurrence.
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        load_page_subtree: () => ({
          blocks: [
            makeBlockRow({ id: 'BLOCK_1', parent_id: 'PAGE_1', todo_state: 'DONE' }),
            makeBlockRow({
              id: 'BLOCK_NEXT',
              parent_id: 'PAGE_1',
              todo_state: 'TODO',
              position: 2,
            }),
          ],
          truncated: false,
          total: 2,
        }),
      }),
    )
    mockedSetTodoState.mockResolvedValue({
      status: 'ok',
      data: withOps(makeBlockRow({ id: 'BLOCK_1', parent_id: 'PAGE_1', todo_state: 'DONE' })),
    })
  })

  afterEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
  })

  /** Types `[x]` on BLOCK_1 and lets every IPC the completion fires settle. */
  async function completeTask(repeat: PropertyRow | null): Promise<StoreApi<PageBlockState>> {
    mockedGetProperty.mockImplementation(async (_blockId, key) => ({
      status: 'ok',
      data: key === 'repeat' ? repeat : null,
    }))
    const pageStore = createPageBlockStore('PAGE_1')
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', parent_id: 'PAGE_1', todo_state: 'TODO' })],
    })
    const { result } = renderHook(() =>
      useCheckboxSyntax({
        focusedBlockId: 'BLOCK_1',
        pageStore,
        t: ((k: string) => k) as unknown as TFunction,
      }),
    )
    await act(async () => {
      result.current('DONE')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    return pageStore
  }

  it.each([
    ['shows the next occurrence of a repeating task', REPEAT, ['BLOCK_1', 'BLOCK_NEXT']],
    ['does not reload for a task without repeat', null, ['BLOCK_1']],
  ])('[x] %s', async (_name, repeat, ids) => {
    const pageStore = await completeTask(repeat)

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(ids)
  })

  it('leaves a task’s list style, and its own write alone, to Undo', async () => {
    const op = { device_id: 'dev', seq: 7 }
    const row = makeBlockRow({ id: 'BLOCK_1', parent_id: 'PAGE_1', todo_state: 'DONE' })
    mockedSetTodoState.mockResolvedValue({ status: 'ok', data: { ...row, op_refs: [op] } })
    await completeTask(null)
    expect(onNewAction).toHaveBeenCalledExactlyOnceWith('PAGE_1', [op])
  })

  it('does not reload when set_todo_state fails', async () => {
    mockedSetTodoState.mockRejectedValue(new Error('ipc failed'))

    const pageStore = await completeTask(REPEAT)

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['BLOCK_1'])
  })
})
