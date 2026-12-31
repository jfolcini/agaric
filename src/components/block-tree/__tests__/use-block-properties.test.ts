/**
 * Tests for useBlockProperties hook — task cycling and priority cycling.
 *
 * Validates:
 * - getTodoState reads from block store
 * HandleToggleTodo cycles none → TODO → DOING → DONE → CANCELLED → none
 * - handleToggleTodo calls set_todo_state IPC command
 * - handleToggleTodo does optimistic update + revert on failure
 * - handleTogglePriority cycles none → 1 → 2 → 3 → none
 * - handleTogglePriority calls set_priority IPC command
 * - handleTogglePriority does optimistic update + revert on failure
 */

import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow, makePropertyRow, withOps } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deferred,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { answerRepeatCancel } from '@/__tests__/helpers/repeat-cancel'
import {
  cyclePriorityOnBlocks,
  setBlockPriority,
  useBlockProperties,
} from '@/components/block-tree/use-block-properties'
import { announce } from '@/lib/announcer'
import type { OpRef } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { MAX_REVERT_OPS, useUndoStore } from '@/stores/undo'

vi.mock('@/lib/announcer', () => ({ announce: vi.fn() }))

const mockedInvoke = vi.mocked(invoke)

let pageStore: StoreApi<PageBlockState>
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(PageBlockContext.Provider, { value: pageStore }, children)

const originalOnNewAction = useUndoStore.getState().onNewAction

/** The row `set_todo_state` echoes back: the block as it now stands. */
function todoRow(args: Record<string, unknown>): CommandReturns['set_todo_state'] {
  return withOps(
    makeBlockRow({
      id: args['blockId'] as string,
      todo_state: args['state'] as string | null,
    }),
  )
}

const PRIORITY_REF: OpRef = { device_id: 'dev1', seq: 5 }

/** The row `set_priority` echoes back. */
function priorityRow(args: Record<string, unknown>): CommandReturns['set_priority'] {
  return {
    ...makeBlockRow({
      id: args['blockId'] as string,
      priority: args['level'] as string | null,
    }),
    op_refs: [PRIORITY_REF],
  }
}

/**
 * The three commands this hook can fire, each answering what its binding
 * declares; a test overrides the one it is about. `get_property` is the
 * `blocked_by` probe that runs when a task cycles to DONE, and answers "no
 * such property" unless a test says otherwise.
 */
function stubPropertiesInvoke(overrides: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    set_todo_state: todoRow,
    set_priority: priorityRow,
    get_property: () => null,
    get_batch_properties: () => ({}),
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  stubPropertiesInvoke()
  pageStore = createPageBlockStore('PAGE_1')
})

afterEach(() => {
  useUndoStore.setState({
    ...useUndoStore.getState(),
    onNewAction: originalOnNewAction,
    pages: new Map(),
  })
})

describe('useBlockProperties cancelling a repeating task', () => {
  it.each([
    ['skip_occurrence', 'CANCELLED', 1],
    [null, 'DONE', 0],
  ] as const)('answered %s leaves it %s', async (answer, state, writes) => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'DONE' })],
      rootParentId: 'PAGE_1',
      load: vi.fn(async () => {}),
    })
    stubPropertiesInvoke({
      get_property: ({ key }) =>
        key === 'repeat' ? makePropertyRow({ key: 'repeat', value_text: 'weekly' }) : null,
      get_block: () => makeBlockRow({ id: 'BLOCK_1', todo_state: 'DONE' }),
    })
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    const cancelled = result.current.handleToggleTodo('BLOCK_1')
    await answerRepeatCancel(answer)
    await cancelled

    expect(pageStore.getState().blocksById.get('BLOCK_1')?.todo_state).toBe(state)
    expect(pageStore.getState().load).toHaveBeenCalledTimes(writes)
    expect(onNewAction).toHaveBeenCalledTimes(writes)
    expect(announce).toHaveBeenCalledTimes(writes)
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('useBlockProperties getTodoState', () => {
  it('returns todo_state from block store', () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    expect(result.current.getTodoState('BLOCK_1')).toBe('TODO')
  })

  it('returns null when block has no todo_state', () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    expect(result.current.getTodoState('BLOCK_1')).toBeNull()
  })

  it('returns null for nonexistent block', () => {
    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    expect(result.current.getTodoState('NONEXISTENT')).toBeNull()
  })
})

describe('useBlockProperties handleToggleTodo', () => {
  it('cycles from none to TODO', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: 'TODO',
      skipOccurrence: false,
    })

    // Block store should be updated
    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.todo_state).toBe('TODO')
  })

  it('cycles from TODO to DOING', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: 'DOING',
      skipOccurrence: false,
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.todo_state).toBe('DOING')
  })

  it('cycles from DOING to DONE ()', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'DOING' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: 'DONE',
      skipOccurrence: false,
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.todo_state).toBe('DONE')
  })

  it('cycles from DONE to CANCELLED ()', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'DONE' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: 'CANCELLED',
      skipOccurrence: false,
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.todo_state).toBe('CANCELLED')
  })

  it('cycles from CANCELLED to none', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'CANCELLED' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: null,
      skipOccurrence: false,
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.todo_state).toBeNull()
  })

  it('reverts optimistic update on IPC failure', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })
    stubPropertiesInvoke({
      set_todo_state: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    // Should revert to original TODO state
    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.todo_state).toBe('TODO')
  })

  it('completes a full cycle: null → TODO → DOING → DONE → CANCELLED → null ()', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    const expected: Array<string | null> = ['TODO', 'DOING', 'DONE', 'CANCELLED', null]
    for (const state of expected) {
      await act(async () => {
        await result.current.handleToggleTodo('BLOCK_1')
      })
      const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
      expect(block?.todo_state).toStrictEqual(state)
    }
  })
})

describe('useBlockProperties handleSetTodo', () => {
  it.each([
    ['DONE', null],
    [null, 'TODO'],
    ['DOING', 'TODO'],
  ] as const)('sets %s to %s, whatever the cycle would step to', async (from, to) => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: from })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleSetTodo('BLOCK_1', to)
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'BLOCK_1',
      state: to,
      skipOccurrence: false,
    })
    expect(pageStore.getState().blocksById.get('BLOCK_1')?.todo_state).toBe(to)
  })

  it('puts the state back when the write is refused', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })
    stubPropertiesInvoke({
      set_todo_state: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleSetTodo('BLOCK_1', null)
    })

    expect(pageStore.getState().blocksById.get('BLOCK_1')?.todo_state).toBe('TODO')
  })
})

describe('useBlockProperties handleTogglePriority', () => {
  it('cycles from none to 1', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
      blockId: 'BLOCK_1',
      level: '1',
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.priority).toBe('1')
  })

  it('cycles from 1 to 2', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '1' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
      blockId: 'BLOCK_1',
      level: '2',
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.priority).toBe('2')
  })

  it('cycles from 2 to 3', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '2' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
      blockId: 'BLOCK_1',
      level: '3',
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.priority).toBe('3')
  })

  it('cycles from 3 to none', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '3' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
      blockId: 'BLOCK_1',
      level: null,
    })

    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.priority).toBeNull()
  })

  it('handles unknown priority value by cycling to none', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: 'X' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    // indexOf('X') returns -1, (-1 + 1) % 4 = 0 → null
    expect(mockedInvoke).toHaveBeenCalledWith('set_priority', {
      blockId: 'BLOCK_1',
      level: null,
    })
  })

  it('reverts optimistic update on IPC failure', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '1' })] })
    stubPropertiesInvoke({
      set_priority: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    // Should revert to original 1 priority
    const block = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')
    expect(block?.priority).toBe('1')
  })

  it('does not affect other blocks in the store', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_1', priority: '1' }),
        makeBlock({ id: 'BLOCK_2', todo_state: 'TODO', priority: '2' }),
      ],
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    // BLOCK_2 should be unchanged
    const block2 = pageStore.getState().blocks.find((b) => b.id === 'BLOCK_2')
    expect(block2?.priority).toBe('2')
    expect(block2?.todo_state).toBe('TODO')
  })
})

// ---------------------------------------------------------------------------
// Toast error and announcer tests
// ---------------------------------------------------------------------------

const mockedToastError = vi.mocked(toast.error)
const mockedAnnounce = vi.mocked(announce)

describe('useBlockProperties handleToggleTodo toast and announcer', () => {
  it('shows toast error on IPC failure', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })
    stubPropertiesInvoke({
      set_todo_state: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(mockedToastError).toHaveBeenCalledWith('Failed to set task state')
  })

  it('announces new state via announcer on successful toggle', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    // none → TODO, display label is "To do"
    expect(mockedAnnounce).toHaveBeenCalledWith('Task state: To do')
  })

  // The state display label used to be a hardcoded English literal
  // (`STATE_LABELS`). The English catalog value is byte-equal to that old
  // literal, so overriding the catalog and asserting the override appears
  // in the announcement is what proves this reads `t()` rather than a
  // hardcoded map — fails if the call site reverts to a bare object literal.
  it('#4555: resolves the state label through the i18n catalog, not a hardcoded literal', async () => {
    const KEY = 'block.taskState.todo'
    i18n.addResource('en', 'translation', KEY, '__OVERRIDDEN_TODO_LABEL__')
    try {
      pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })
      const { result } = renderHook(() => useBlockProperties(), { wrapper })
      await act(async () => {
        await result.current.handleToggleTodo('BLOCK_1')
      })
      // none → TODO
      expect(mockedAnnounce).toHaveBeenCalledWith('Task state: __OVERRIDDEN_TODO_LABEL__')
    } finally {
      i18n.addResource('en', 'translation', KEY, 'To do')
    }
  })

  it('announces "none" when cycling back to no state', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'CANCELLED' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    // CANCELLED → none
    expect(mockedAnnounce).toHaveBeenCalledWith('Task state: none')
  })

  it('does not announce on IPC failure', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })
    stubPropertiesInvoke({
      set_todo_state: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(mockedAnnounce).not.toHaveBeenCalled()
  })
})

describe('useBlockProperties handleTogglePriority toast and announcer', () => {
  it('shows toast error on IPC failure', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '1' })] })
    stubPropertiesInvoke({
      set_priority: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    expect(mockedToastError).toHaveBeenCalledWith('Failed to set priority')
  })

  it.each([
    [null, 'Priority set to P1'],
    ['1', 'Priority set to P2'],
    ['3', 'Priority removed'],
  ])('from %s it says "%s"', async (priority, said) => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority })] })
    const { result } = renderHook(() => useBlockProperties(), { wrapper })
    await act(() => result.current.handleTogglePriority('BLOCK_1'))
    expect(mockedAnnounce.mock.calls).toEqual([[said]])
  })

  it('does not call toast error on successful toggle', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '1' })] })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    expect(mockedToastError).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Undo store notification tests
// ---------------------------------------------------------------------------

describe('useBlockProperties undo notifications', () => {
  const onNewActionSpy = vi.fn((_pageId: string, _opRefs?: OpRef[]) => {})

  beforeEach(() => {
    onNewActionSpy.mockClear()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })
  })

  it('handleToggleTodo calls onNewAction with the state’s refs after successful IPC (#6156)', async () => {
    const ref: OpRef = { device_id: 'dev1', seq: 9 }
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })],
      rootParentId: 'PAGE_1',
    })
    stubPropertiesInvoke({ set_todo_state: (args) => ({ ...todoRow(args), op_refs: [ref] }) })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(onNewActionSpy).toHaveBeenCalledWith('PAGE_1', [ref])
  })

  it('handleTogglePriority calls onNewAction with the refs after successful IPC', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', priority: '1' })],
      rootParentId: 'PAGE_1',
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    expect(onNewActionSpy).toHaveBeenCalledWith('PAGE_1', [PRIORITY_REF])
  })

  it('handleToggleTodo does not call onNewAction on IPC failure', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })],
      rootParentId: 'PAGE_1',
    })
    stubPropertiesInvoke({
      set_todo_state: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(onNewActionSpy).not.toHaveBeenCalled()
  })

  it('handleTogglePriority does not call onNewAction on IPC failure', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', priority: '1' })],
      rootParentId: 'PAGE_1',
    })
    stubPropertiesInvoke({
      set_priority: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleTogglePriority('BLOCK_1')
    })

    expect(onNewActionSpy).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Dependency warning when cycling to DONE on a blocked task
// ---------------------------------------------------------------------------

const mockedToastWarning = vi.mocked(toast.warning)

describe('useBlockProperties handleToggleTodo dependency warning', () => {
  /**
   * Route both `set_todo_state` and `get_property` IPC calls. The
   * gutter-cycle path fires the dependency check fire-and-forget after
   * the state-change IPC resolves — tests must let microtasks flush
   * before asserting on the warning toast.
   *
   * The dependency probe used to fetch the full
   * property vocabulary and `find` the `blocked_by` row in JS. After
   * Tier 2.4c it issues a single-key PK lookup against `get_property`,
   * so this helper simulates that one row directly.
   */
  function mockInvokeWithProperties(props: Array<Partial<{ key: string; value_ref: string }>>) {
    stubPropertiesInvoke({
      get_property: (args) => {
        const match = props.find((p) => (p.key ?? '') === args['key'])
        if (!match) return null
        return {
          key: match.key ?? '',
          value_text: null,
          value_num: null,
          value_date: null,
          value_ref: match.value_ref ?? null,
          value_bool: null,
        }
      },
    })
  }

  it('fires toast.warning when cycling DOING → DONE on a block with unresolved blocked_by', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'DOING' })] })
    mockInvokeWithProperties([{ key: 'blocked_by', value_ref: 'BLOCK_DEP' }])

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
      // Flush the fire-and-forget getProperties() promise chain.
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedToastWarning).toHaveBeenCalledWith(
      'This task has dependencies that may not be complete',
      // Dependency warning fires per checkbox toggle — dedup by id so
      // rapid cycling doesn't stack toasts.
      expect.objectContaining({ id: 'dependency-warning' }),
    )
  })

  it('does not fire toast.warning when cycling to DONE on a block without blocked_by', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'DOING' })] })
    mockInvokeWithProperties([])

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedToastWarning).not.toHaveBeenCalled()
  })

  it('does not fire toast.warning when cycling to a non-DONE state on a blocked task', async () => {
    // Cycling none → TODO; even though blocked_by is set, the warning
    // is only contractually fired on DONE.
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })
    mockInvokeWithProperties([{ key: 'blocked_by', value_ref: 'BLOCK_DEP' }])

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedToastWarning).not.toHaveBeenCalled()
  })

  it('does not fire toast.warning when cycling DONE → CANCELLED on a blocked task', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'DONE' })] })
    mockInvokeWithProperties([{ key: 'blocked_by', value_ref: 'BLOCK_DEP' }])

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedToastWarning).not.toHaveBeenCalled()
  })

  it('does not fire toast.warning when blocked_by has no value_ref (unresolved-only check)', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'DOING' })] })
    mockInvokeWithProperties([{ key: 'blocked_by' }])

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedToastWarning).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Rapid toggle race: serialization + guarded revert
// ---------------------------------------------------------------------------

describe('useBlockProperties #2922 rapid toggle race', () => {
  it('serializes rapid double toggle: the second IPC does not start until the first settles, and reads the settled state', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })

    // The FIRST write parks; the ordering IS the subject, so the handler counts.
    const first = deferred<CommandReturns['set_todo_state']>()
    let writes = 0
    stubPropertiesInvoke({
      set_todo_state: (args) => {
        writes += 1
        return writes === 1 ? first.promise : todoRow(args)
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    let secondToggle!: Promise<void>
    await act(async () => {
      // Space,Space — neither press is awaited individually, mirroring two
      // rapid keydowns landing before the first IPC resolves.
      void result.current.handleToggleTodo('BLOCK_1') // TODO -> DOING (IPC pending)
      secondToggle = result.current.handleToggleTodo('BLOCK_1') // queued behind it
      await Promise.resolve()
      await Promise.resolve()
    })

    // Without serialization the second toggle would compute its own
    // optimistic DONE state and call `set_todo_state` immediately, giving two
    // calls here. With serialization it stays queued: only the first call
    // has fired.
    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(mockedInvoke).toHaveBeenNthCalledWith(1, 'set_todo_state', {
      blockId: 'BLOCK_1',
      state: 'DOING',
      skipOccurrence: false,
    })
    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')?.todo_state).toBe('DOING')

    await act(async () => {
      first.resolve(withOps(makeBlockRow({ id: 'BLOCK_1', todo_state: 'DOING' })))
      await secondToggle
    })

    // The second toggle computed `nextState` from the SETTLED predecessor
    // (DOING), cycling to DONE — not from the pre-toggle snapshot (TODO)
    // captured when it was enqueued.
    expect(mockedInvoke).toHaveBeenNthCalledWith(2, 'set_todo_state', {
      blockId: 'BLOCK_1',
      state: 'DONE',
      skipOccurrence: false,
    })
    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')?.todo_state).toBe('DONE')
  })

  it('does not revert on IPC failure once a newer state has superseded this call’s write', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })

    const first = deferred<CommandReturns['set_todo_state']>()
    stubPropertiesInvoke({ set_todo_state: () => first.promise })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    let toggle!: Promise<void>
    act(() => {
      toggle = result.current.handleToggleTodo('BLOCK_1') // TODO -> DOING, IPC in flight
    })

    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')?.todo_state).toBe('DOING')

    // Simulate a newer write superseding this call while its IPC is still in
    // flight (e.g. a second toggle's IPC landing via a different path, a
    // sync echo, or an undo) — the live state moves past what this call
    // optimistically wrote.
    act(() => {
      pageStore.setState((s) => ({
        blocks: s.blocks.map((b) => (b.id === 'BLOCK_1' ? { ...b, todo_state: 'DONE' } : b)),
      }))
    })

    await act(async () => {
      first.reject(new Error('IPC failed'))
      await toggle
    })

    // The failed call's revert must NOT clobber the newer DONE state with
    // the pre-toggle snapshot (TODO) it captured before the IPC started.
    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')?.todo_state).toBe('DONE')
    expect(mockedToastError).toHaveBeenCalledWith('Failed to set task state')
  })

  it('still reverts a normal, unsuperseded single toggle on its own IPC failure', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' })] })
    stubPropertiesInvoke({
      set_todo_state: () => {
        throw new Error('IPC failed')
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')?.todo_state).toBe('TODO')
    expect(mockedToastError).toHaveBeenCalledWith('Failed to set task state')
  })

  it('serializes rapid double priority toggle the same way as todo toggling', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '1' })] })

    // The FIRST write parks; the ordering IS the subject, so the handler counts.
    const first = deferred<CommandReturns['set_priority']>()
    let writes = 0
    stubPropertiesInvoke({
      set_priority: (args) => {
        writes += 1
        return writes === 1 ? first.promise : priorityRow(args)
      },
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    let secondToggle!: Promise<void>
    await act(async () => {
      void result.current.handleTogglePriority('BLOCK_1') // 1 -> 2 (IPC pending)
      secondToggle = result.current.handleTogglePriority('BLOCK_1') // queued behind it
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(mockedInvoke).toHaveBeenNthCalledWith(1, 'set_priority', {
      blockId: 'BLOCK_1',
      level: '2',
    })

    await act(async () => {
      first.resolve(withOps(makeBlockRow({ id: 'BLOCK_1', priority: '2' })))
      await secondToggle
    })

    expect(mockedInvoke).toHaveBeenNthCalledWith(2, 'set_priority', {
      blockId: 'BLOCK_1',
      level: '3',
    })
    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')?.priority).toBe('3')
  })

  it('does not revert a failed priority IPC once a newer priority has superseded it', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '1' })] })

    const first = deferred<CommandReturns['set_priority']>()
    stubPropertiesInvoke({ set_priority: () => first.promise })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    let toggle!: Promise<void>
    act(() => {
      toggle = result.current.handleTogglePriority('BLOCK_1') // 1 -> 2, IPC in flight
    })

    act(() => {
      pageStore.setState((s) => ({
        blocks: s.blocks.map((b) => (b.id === 'BLOCK_1' ? { ...b, priority: '3' } : b)),
      }))
    })

    await act(async () => {
      first.reject(new Error('IPC failed'))
      await toggle
    })

    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')?.priority).toBe('3')
    expect(mockedToastError).toHaveBeenCalledWith('Failed to set priority')
  })

  it('serializes toggles on different blocks independently (no cross-block blocking)', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_1', todo_state: 'TODO' }),
        makeBlock({ id: 'BLOCK_2', todo_state: 'TODO' }),
      ],
    })

    const block1 = deferred<CommandReturns['set_todo_state']>()
    stubPropertiesInvoke({
      // BLOCK_1's write stays in flight; BLOCK_2's settles immediately —
      // that contrast is the whole point of the test. BLOCK_2's arm used to
      // be served by the silent `undefined` fallback, i.e. the
      // "independent queue" half of the assertion rested on an unstubbed
      // command reading as success.
      set_todo_state: (args) => (args['blockId'] === 'BLOCK_1' ? block1.promise : todoRow(args)),
    })

    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    let block2Toggle!: Promise<void>
    await act(async () => {
      void result.current.handleToggleTodo('BLOCK_1') // pending IPC, blocks BLOCK_1's queue only
      block2Toggle = result.current.handleToggleTodo('BLOCK_2')
      await Promise.resolve()
      await Promise.resolve()
    })

    // BLOCK_2's toggle is independent of BLOCK_1's in-flight IPC.
    await act(async () => {
      await block2Toggle
    })
    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_2')?.todo_state).toBe('DOING')

    await act(async () => {
      block1.resolve(withOps(makeBlockRow({ id: 'BLOCK_1', todo_state: 'DOING' })))
    })
    expect(pageStore.getState().blocks.find((b) => b.id === 'BLOCK_1')?.todo_state).toBe('DOING')
  })
})

describe('useBlockProperties handleToggleTodo — next occurrence of a repeating task (#5285)', () => {
  const REPEAT = makePropertyRow({ key: 'repeat', value_text: '+1w' })

  /** The page as the backend holds it after the DONE: the block and its next occurrence. */
  function stubCompletedRepeat(
    repeat: CommandReturns['get_property'],
    overrides: TypedInvokeHandlers = {},
  ): void {
    stubPropertiesInvoke({
      get_property: (args) => (args['key'] === 'repeat' ? repeat : null),
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'BLOCK_1', parent_id: 'PAGE_1', todo_state: 'DONE' }),
          makeBlockRow({ id: 'BLOCK_NEXT', parent_id: 'PAGE_1', todo_state: 'TODO', position: 2 }),
        ],
        truncated: false,
        total: 2,
      }),
      ...overrides,
    })
  }

  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', parent_id: 'PAGE_1', todo_state: 'DOING' })],
    })
  })

  afterEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
  })

  it.each([
    ['shows the next occurrence of a repeating task', REPEAT, ['BLOCK_1', 'BLOCK_NEXT']],
    ['does not reload for a task without repeat', null, ['BLOCK_1']],
  ])('DONE %s', async (_name, repeat, ids) => {
    stubCompletedRepeat(repeat)
    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(ids)
  })

  it('does not reload when set_todo_state fails', async () => {
    stubCompletedRepeat(REPEAT, {
      set_todo_state: () => {
        throw new Error('IPC failed')
      },
    })
    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    await act(async () => {
      await result.current.handleToggleTodo('BLOCK_1')
    })

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['BLOCK_1'])
  })
})

describe('useBlockProperties handleToggleTodo — a repeat reload against another toggle (#6972)', () => {
  const REPEAT = makePropertyRow({ key: 'repeat', value_text: '+1w' })

  /**
   * The backend's task states, which `set_todo_state` writes once it commits
   * and `load_page_subtree` reads at the moment it is called. BLOCK_2's write
   * commits only when the test resolves `block2`; the first page read answers
   * only when it resolves `firstRead`, if `holdFirstRead`.
   */
  function stubBackend(holdFirstRead: boolean) {
    const states = new Map<string, string | null>([
      ['BLOCK_1', 'DOING'],
      ['BLOCK_2', 'TODO'],
    ])
    const block2 = deferred<void>()
    const firstRead = deferred<void>()
    let reads = 0
    const snapshot = () => ({
      blocks: [...states].map(([id, todo_state], i) =>
        makeBlockRow({ id, parent_id: 'PAGE_1', todo_state, position: i + 1 }),
      ),
      truncated: false,
      total: states.size,
    })
    stubPropertiesInvoke({
      get_property: (args) =>
        args['key'] === 'repeat' && args['blockId'] === 'BLOCK_1' ? REPEAT : null,
      set_todo_state: async (args) => {
        if (args['blockId'] === 'BLOCK_2') await block2.promise
        states.set(args['blockId'] as string, args['state'] as string | null)
        return todoRow(args)
      },
      load_page_subtree: async () => {
        reads++
        const read = snapshot()
        if (reads === 1 && holdFirstRead) await firstRead.promise
        return read
      },
    })
    return { block2, firstRead, reads: () => reads }
  }

  const stateOf = (id: string) => pageStore.getState().blocksById.get(id)?.todo_state

  beforeEach(() => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_1', parent_id: 'PAGE_1', todo_state: 'DOING' }),
        makeBlock({ id: 'BLOCK_2', parent_id: 'PAGE_1', todo_state: 'TODO', position: 2 }),
      ],
    })
  })

  afterEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
  })

  it('the reload waits for a toggle still on its way when it starts', async () => {
    const backend = stubBackend(false)
    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    let toggles: Promise<unknown> = Promise.resolve()
    await act(async () => {
      const second = result.current.handleToggleTodo('BLOCK_2')
      toggles = Promise.all([result.current.handleToggleTodo('BLOCK_1'), second])
      await vi.waitFor(() =>
        expect(mockedInvoke).toHaveBeenCalledWith('get_property', {
          blockId: 'BLOCK_1',
          key: 'repeat',
        }),
      )
    })
    // Not yet read: a snapshot now would carry BLOCK_2's old state.
    expect(backend.reads()).toBe(0)
    expect(stateOf('BLOCK_2')).toBe('DOING')

    await act(async () => {
      backend.block2.resolve()
      await toggles
    })

    expect(backend.reads()).toBe(1)
    expect(stateOf('BLOCK_1')).toBe('DONE')
    expect(stateOf('BLOCK_2')).toBe('DOING')
  })

  it('a reload whose snapshot was on its way when a toggle began reads again', async () => {
    const backend = stubBackend(true)
    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    let first: Promise<void> = Promise.resolve()
    await act(async () => {
      first = result.current.handleToggleTodo('BLOCK_1')
      await vi.waitFor(() => expect(backend.reads()).toBe(1))
    })
    let second: Promise<void> = Promise.resolve()
    act(() => {
      second = result.current.handleToggleTodo('BLOCK_2')
    })
    expect(stateOf('BLOCK_2')).toBe('DOING')

    // The first snapshot, read before BLOCK_2's write, lands now.
    await act(async () => {
      backend.firstRead.resolve()
      await Promise.resolve()
    })
    expect(stateOf('BLOCK_2')).toBe('DOING')

    await act(async () => {
      backend.block2.resolve()
      await Promise.all([first, second])
    })

    expect(backend.reads()).toBe(2)
    expect(stateOf('BLOCK_1')).toBe('DONE')
    expect(stateOf('BLOCK_2')).toBe('DOING')
  })
})

describe('useBlockProperties handleTogglePriority — against a reload', () => {
  afterEach(() => {
    useSpaceStore.setState({ currentSpaceId: null })
  })

  it('a reload that starts while the priority is on its way does not put the old one back', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', parent_id: 'PAGE_1', priority: '1' })],
    })
    // The priority the backend holds, which a page read answers with.
    let stored: string | null = '1'
    const write = deferred<void>()
    stubPropertiesInvoke({
      set_priority: async (args) => {
        await write.promise
        stored = args['level'] as string | null
        return priorityRow(args)
      },
      load_page_subtree: () => ({
        blocks: [makeBlockRow({ id: 'BLOCK_1', parent_id: 'PAGE_1', priority: stored })],
        truncated: false,
        total: 1,
      }),
    })
    const { result } = renderHook(() => useBlockProperties(), { wrapper })

    let settled: Promise<unknown> = Promise.resolve()
    await act(async () => {
      const toggle = result.current.handleTogglePriority('BLOCK_1')
      settled = Promise.all([toggle, pageStore.getState().load()])
      await Promise.resolve()
    })
    await act(async () => {
      write.resolve()
      await settled
    })

    expect(pageStore.getState().blocksById.get('BLOCK_1')?.priority).toBe('2')
  })
})

describe('cyclePriorityOnBlocks', () => {
  const setPropertyBatchArgs = () =>
    mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'set_property_batch').map(([, a]) => a)

  // One undo reverts at most `MAX_REVERT_OPS` refs, so what is past it is a second entry.
  it('sends a target value past the backend cap in chunks, each its own undo entry', async () => {
    const ids = Array.from({ length: MAX_BATCH_BLOCK_IDS + 1 }, (_, i) => `B${i}`)
    pageStore.setState({ blocks: ids.map((id) => makeBlock({ id })) })
    stubPropertiesInvoke({
      set_property_batch: (args) => ({
        updated: (args['blockIds'] as string[]).length,
        op_refs: (args['blockIds'] as string[]).map((_, seq) => ({ device_id: 'dev1', seq })),
      }),
    })
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })

    await expect(cyclePriorityOnBlocks(pageStore, 'PAGE_1', ids)).resolves.toBe(true)

    expect(setPropertyBatchArgs()).toEqual([
      { blockIds: ids.slice(0, MAX_BATCH_BLOCK_IDS), key: 'priority', value: '1' },
      { blockIds: ids.slice(MAX_BATCH_BLOCK_IDS), key: 'priority', value: '1' },
    ])
    expect(onNewAction.mock.calls.map(([page, refs]) => [page, refs.length])).toEqual([
      ['PAGE_1', MAX_REVERT_OPS],
      ['PAGE_1', 1],
    ])
  })

  it('writes on blocks of no page without an undo entry', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'A' })] })
    stubPropertiesInvoke({
      set_property_batch: () => ({ updated: 1, op_refs: [{ device_id: 'dev1', seq: 1 }] }),
    })
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })

    await expect(cyclePriorityOnBlocks(pageStore, null, ['A'])).resolves.toBe(true)

    expect(pageStore.getState().blocks[0]?.priority).toBe('1')
    expect(onNewAction).not.toHaveBeenCalled()
  })

  it('puts back only the blocks a refused write left unwritten, with one toast', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A' }),
        makeBlock({ id: 'B', priority: '1' }),
        makeBlock({ id: 'C', priority: '3' }),
      ],
    })
    stubPropertiesInvoke({
      set_property_batch: (args) => {
        if (args['value'] === '2') throw new Error('locked')
        return {
          updated: (args['blockIds'] as string[]).length,
          op_refs: [{ device_id: 'dev1', seq: 7 }],
        }
      },
    })
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })

    await expect(cyclePriorityOnBlocks(pageStore, 'PAGE_1', ['A', 'B', 'C'])).resolves.toBe(false)

    // A's write ('1') landed before B's ('2') was refused; C's (none) was never sent.
    expect(setPropertyBatchArgs()).toEqual([
      { blockIds: ['A'], key: 'priority', value: '1' },
      { blockIds: ['B'], key: 'priority', value: '2' },
    ])
    expect(pageStore.getState().blocks.map((b) => b.priority)).toEqual(['1', '1', '3'])
    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(i18n.t('blockTree.setPriorityFailed'))
    expect(onNewAction.mock.calls).toEqual([['PAGE_1', [{ device_id: 'dev1', seq: 7 }]]])
  })
})

describe('setBlockPriority', () => {
  const priority = () => pageStore.getState().blocks[0]?.priority
  beforeEach(() => pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1', priority: '3' })] }))

  it('sets the priority as one undo step of the page', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    await setBlockPriority(pageStore, 'PAGE_1', 'BLOCK_1', '1')
    expect(priority()).toBe('1')
    expect(onNewAction.mock.calls).toEqual([['PAGE_1', [PRIORITY_REF]]])
  })

  it('leaves no undo step where there is no page', async () => {
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    await setBlockPriority(pageStore, null, 'BLOCK_1', '1')
    expect(priority()).toBe('1')
    expect(onNewAction).not.toHaveBeenCalled()
  })

  it('puts the old one back when the write is refused, and says so', async () => {
    stubPropertiesInvoke({ set_priority: () => Promise.reject(new Error('refused')) })
    await setBlockPriority(pageStore, 'PAGE_1', 'BLOCK_1', '1')
    expect(priority()).toBe('3')
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(i18n.t('blockTree.setPriorityFailed'))
  })
})
