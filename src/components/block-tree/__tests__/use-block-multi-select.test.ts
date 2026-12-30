import { invoke } from '@tauri-apps/api/core'
import { act, renderHook } from '@testing-library/react'
import type { TFunction } from 'i18next'
import { createElement, type ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

import { makeBlock, makeBlockRow, makePageHeading } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deferred,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { useBlockMultiSelect } from '@/components/block-tree/use-block-multi-select'
import { useBlockResolve } from '@/components/block-tree/use-block-resolve'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import type { OpRef } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { loadLocale } from '@/lib/i18n/set-locale'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { lastInteractedTree, markTreeInteracted } from '@/lib/last-interacted-tree'
import type { NameChange } from '@/lib/name-change-bus'
import { NAME_CACHE_FANOUT_MAX_IDS, subscribeToNameChanges } from '@/lib/name-change-bus'
import { createPageBlockStore, PageBlockContext, type PageBlockState } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { MAX_REVERT_OPS, useUndoStore } from '@/stores/undo'

const mockedInvoke = vi.mocked(invoke)

let pageStore: StoreApi<PageBlockState>
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(PageBlockContext.Provider, { value: pageStore }, children)

const originalOnNewAction = useUndoStore.getState().onNewAction
// The undo/redo restore tests stub `undo` (the real one drives the
// ref-addressed op-log through several IPCs; what is under test is the
// name-cache fan-out `performPageUndo` runs AFTER it settles). Restored here
// alongside `onNewAction` so a stub can never leak into a later file.
const originalUndo = useUndoStore.getState().undo
const originalUndoRefs = useUndoStore.getState().undoRefs
afterEach(() => {
  useUndoStore.setState({
    ...useUndoStore.getState(),
    onNewAction: originalOnNewAction,
    undo: originalUndo,
    undoRefs: originalUndoRefs,
    pages: new Map(),
  })
})

function makeDefaultParams(overrides?: Partial<Parameters<typeof useBlockMultiSelect>[0]>) {
  return {
    selectedBlockIds: ['BLOCK_1', 'BLOCK_2'] as string[],
    clearSelected: vi.fn(),
    rootParentId: 'PAGE_1' as string | null,
    pageStore,
    // The ORIGIN space every name-cache eviction is scoped to.
    currentSpaceId: 'SPACE_TEST' as string | null,
    t: vi.fn((key: string) => key) as unknown as TFunction,
    ...overrides,
  }
}

/** The ref the batch's default stub answers with. */
const BATCH_REF = { device_id: 'dev1', seq: 1 }

/** The ids one batch IPC was handed. */
function batchIds(args: Record<string, unknown>): string[] {
  return (args['blockIds'] as string[]) ?? []
}

/**
 * The two batch commands this hook fires, defaulting to "all input ids
 * handled"; a test overrides the one it is about. Per-test overrides return
 * specific counts to exercise the affected-count branch in the toast logic,
 * and anything else the hook reaches for fails by name.
 *
 * `delete_blocks_by_ids` replies with a `BatchDeleteResponse`, not a
 * bare count. The default fixtures are content blocks, so the page cohort is
 * empty.
 */
function stubMultiSelectInvoke(overrides: TypedInvokeHandlers = {}): void {
  stubInvoke(mockedInvoke, {
    set_todo_state_batch: (args) => ({ updated: batchIds(args).length, op_refs: [BATCH_REF] }),
    get_batch_properties: () => ({}),
    delete_blocks_by_ids: (args) => ({
      deleted_count: batchIds(args).length,
      affected_page_ids: [],
      deleted_at: 1,
      op_refs: [],
    }),
    ...overrides,
  })
}

/** What an undo from a message reads again. */
const REREAD: TypedInvokeHandlers = {
  batch_resolve: () => [],
  list_all_tags_in_space: () => [],
  list_all_pages_in_space: () => [],
  list_spaces: () => [],
}

beforeEach(() => {
  vi.clearAllMocks()
  stubMultiSelectInvoke()
  useSpaceStore.setState(useSpaceStore.getInitialState(), true)
  useResolveStore.setState(useResolveStore.getInitialState(), true)
  pageStore = createPageBlockStore('PAGE_1')
  pageStore.setState({
    blocks: [
      makeBlock({ id: 'BLOCK_1' }),
      makeBlock({ id: 'BLOCK_2' }),
      makeBlock({ id: 'BLOCK_3' }),
    ],
  })
})

describe('useBlockMultiSelect initial state', () => {
  it('returns batchDeleteConfirm as false', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    expect(result.current.batchDeleteConfirm).toBe(false)
  })

  it('returns batchInProgress as false', () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    expect(result.current.batchInProgress).toBe(false)
  })
})

describe('useBlockMultiSelect handleBatchSetTodo', () => {
  it('makes its tree the one the journal’s undo is for', async () => {
    markTreeInteracted({})
    const { result } = renderHook(() => useBlockMultiSelect(makeDefaultParams()), { wrapper })
    await act(() => result.current.handleBatchSetTodo('TODO'))
    expect(lastInteractedTree()).toBe(pageStore)
  })

  // Was N IPCs (one `set_todo_state` per block);
  // is now ONE `set_todo_state_batch` IPC carrying the whole id list.
  it('fires a single set_todo_state_batch IPC for the whole selection', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(mockedInvoke).toHaveBeenCalledTimes(2)
    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state_batch', {
      blockIds: ['BLOCK_1', 'BLOCK_2'],
      state: 'TODO',
    })
  })

  // Two changes need one selection (#7603).
  it('keeps the selection', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(params.clearSelected).not.toHaveBeenCalled()
  })

  it('shows success toast on success', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(vi.mocked(toast.success)).toHaveBeenCalled()
  })

  it('says nothing for one block, which changes in plain sight', async () => {
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(() => result.current.handleBatchSetTodo('TODO'))

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state_batch', {
      blockIds: ['BLOCK_1'],
      state: 'TODO',
    })
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
  })

  it('shows error toast when the batch IPC fails', async () => {
    stubMultiSelectInvoke({
      set_todo_state_batch: () => {
        throw new Error('fail')
      },
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalled()
  })

  it('shows error toast when the backend silently skipped some ids', async () => {
    // Backend returns affected_count < ids.length when some ids are
    // missing or already-deleted. The hook surfaces that as a partial
    // failure so the user sees an honest summary.
    stubMultiSelectInvoke({ set_todo_state_batch: () => ({ updated: 1, op_refs: [] }) }) // 1 of 2
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalled()
  })

  it('guards against concurrent batch operations', async () => {
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(result.current.batchInProgress).toBe(false)
    expect(mockedInvoke).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['CANCELLED', ['BLOCK_1', 'BLOCK_2']],
    ['DONE', ['BLOCK_1', 'BLOCK_2', 'BLOCK_3']],
  ])('%s reloads the page only for an occurrence it trashed', async (state, left) => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
    // The page as the backend has it once BLOCK_3, the next occurrence, is in the Trash.
    stubMultiSelectInvoke({
      load_page_subtree: () => ({
        blocks: ['BLOCK_1', 'BLOCK_2'].map((id) => makeBlockRow({ id, parent_id: 'PAGE_1' })),
        truncated: false,
        total: 2,
      }),
    })
    const { result } = renderHook(() => useBlockMultiSelect(makeDefaultParams()), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo(state)
    })

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(left)
    expect(result.current.batchInProgress).toBe(false)
  })

  it('sets null state to clear todo', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo(null)
    })

    expect(mockedInvoke).toHaveBeenCalledWith('set_todo_state_batch', {
      blockIds: ['BLOCK_1', 'BLOCK_2'],
      state: null,
    })
  })

  it('names a cleared state in the UI language, not in English', async () => {
    await loadLocale('es')
    const es = i18n.getFixedT('es')
    const params = { ...makeDefaultParams(), t: es }
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo(null)
    })

    const message = vi.mocked(toast.success).mock.calls[0]?.[0]
    expect(message).toContain(es('task.noneState'))
    expect(message).not.toMatch(/\bnone\b/)
  })
})

describe('useBlockMultiSelect handleBatchSetPriority', () => {
  it('gives every block the one priority in one batch call, and keeps the selection', async () => {
    stubMultiSelectInvoke({
      set_property_batch: (args) => ({ updated: batchIds(args).length, op_refs: [BATCH_REF] }),
    })
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_1' }),
        makeBlock({ id: 'BLOCK_2', priority: '1' }),
        makeBlock({ id: 'BLOCK_3' }),
      ],
    })
    const onNewAction = vi.fn()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetPriority('2')
    })

    const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'set_property_batch')
    expect(calls.map(([, args]) => args)).toEqual([
      { blockIds: ['BLOCK_1', 'BLOCK_2'], key: 'priority', value: '2' },
    ])
    expect(pageStore.getState().blocks.map((b) => b.priority)).toEqual(['2', '2', null])
    expect(onNewAction.mock.calls).toEqual([['PAGE_1', [BATCH_REF]]])
    expect(params.clearSelected).not.toHaveBeenCalled()
    expect(result.current.batchInProgress).toBe(false)
  })
})

describe('useBlockMultiSelect dates and tags', () => {
  /** Rows of the page, which a batch reads from the store. */
  const manyRows = (n: number) =>
    Array.from({ length: n }, (_, i) => makeBlock({ id: `B${i}`, page_id: 'PAGE_1' }))

  /** The ids of each batch write the hook sent, by command. */
  const sent = (cmd: string) =>
    mockedInvoke.mock.calls.filter(([c]) => c === cmd).map(([, args]) => args)

  beforeEach(() => {
    stubMultiSelectInvoke({
      set_property_batch: (args) => ({ updated: batchIds(args).length, op_refs: [BATCH_REF] }),
      add_tags_by_ids: (args) => ({ tagged: batchIds(args).length, op_refs: [BATCH_REF] }),
      // What the reload of a written page asks for.
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
      batch_resolve: () => [],
      list_spaces: () => [],
      list_all_tags_in_space: () => [],
      list_all_pages_in_space: () => [],
    })
  })

  it('writes a due date on the selected blocks, half a batch at a time', async () => {
    const rows = manyRows(MAX_BATCH_BLOCK_IDS / 2 + 1)
    pageStore.setState({ blocks: rows, blocksById: new Map(rows.map((b) => [b.id, b])) })
    const params = makeDefaultParams({ selectedBlockIds: rows.map((b) => b.id) })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetDate('2026-05-06')
    })

    const ids = rows.map((b) => b.id)
    expect(sent('set_property_batch')).toEqual([
      { blockIds: ids.slice(0, -1), key: 'due_date', value: '2026-05-06' },
      { blockIds: ids.slice(-1), key: 'due_date', value: '2026-05-06' },
    ])
    expect(params.clearSelected).not.toHaveBeenCalled()
  })

  it('clears both dates with null', async () => {
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1', due_date: '2026-05-06', scheduled_date: '2026-05-05' })],
    })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetDate(null)
    })

    expect(sent('set_property_batch')).toEqual(
      expect.arrayContaining([
        { blockIds: ['BLOCK_1'], key: 'due_date', value: null },
        { blockIds: ['BLOCK_1'], key: 'scheduled_date', value: null },
      ]),
    )
  })

  it('tags the selected blocks still on the page and keeps the selection', async () => {
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1', 'GONE', 'BLOCK_2'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchAddTag({
        tag_id: 'TAG_1',
        name: 'work',
        usage_count: 0,
        updated_at: '2026-01-01T00:00:00Z',
      })
    })

    expect(sent('add_tags_by_ids')).toEqual([{ blockIds: ['BLOCK_1', 'BLOCK_2'], tagId: 'TAG_1' }])
    expect(params.clearSelected).not.toHaveBeenCalled()
  })
})

describe('useBlockMultiSelect after the selection changed', () => {
  it('writes each change on the blocks selected now', async () => {
    stubMultiSelectInvoke({
      set_property_batch: (args) => ({ updated: batchIds(args).length, op_refs: [BATCH_REF] }),
      add_tags_by_ids: (args) => ({ tagged: batchIds(args).length, op_refs: [BATCH_REF] }),
    })
    const params = makeDefaultParams()
    const { result, rerender } = renderHook((p) => useBlockMultiSelect(p), {
      initialProps: params,
      wrapper,
    })
    rerender({ ...params, selectedBlockIds: ['BLOCK_3'] })

    const tag = { tag_id: 'TAG_1', name: 'work', usage_count: 0, updated_at: '2026-01-01' }
    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
      await result.current.handleBatchSetPriority('1')
      await result.current.handleBatchSetDate('2026-05-06')
      await result.current.handleBatchAddTag(tag)
    })

    const writes = mockedInvoke.mock.calls.filter(([, args]) => args && 'blockIds' in args)
    expect(writes.map(([cmd, args]) => [cmd, batchIds(args as Record<string, unknown>)])).toEqual([
      ['set_todo_state_batch', ['BLOCK_3']],
      ['get_batch_properties', ['BLOCK_3']],
      ['set_property_batch', ['BLOCK_3']],
      ['set_property_batch', ['BLOCK_3']],
      ['add_tags_by_ids', ['BLOCK_3']],
    ])
  })

  it('deletes the blocks selected now', async () => {
    const params = makeDefaultParams()
    const { result, rerender } = renderHook((p) => useBlockMultiSelect(p), {
      initialProps: params,
      wrapper,
    })
    rerender({ ...params, selectedBlockIds: ['BLOCK_3'] })

    await act(() => result.current.handleBatchDelete())

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['BLOCK_1', 'BLOCK_2'])
  })
})

describe('useBlockMultiSelect click elsewhere', () => {
  /** A view with a row, a task's checkbox and room beside them, and a menu outside of it. */
  function view(): Record<'row' | 'task' | 'empty' | 'menu', HTMLElement> {
    document.body.innerHTML = `<div id="main-content"><ul><li data-block-id="BLOCK_1"><i id="row"></i></li></ul>
      <ul><li><button id="task"></button></li></ul><i id="empty"></i></div><i id="menu"></i>`
    const get = (id: string) => document.getElementById(id) as HTMLElement
    return { row: get('row'), task: get('task'), empty: get('empty'), menu: get('menu') }
  }
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('ends the selection, and one on a row, a task’s checkbox or in a menu does not', () => {
    const at = view()
    const params = makeDefaultParams()
    renderHook(() => useBlockMultiSelect(params), { wrapper, container: at.menu })

    at.row.click()
    at.task.click()
    at.menu.click()
    expect(params.clearSelected).not.toHaveBeenCalled()
    at.empty.click()
    expect(params.clearSelected).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a selection here, or after the tree is gone', () => {
    const at = view()
    const params = makeDefaultParams({ selectedBlockIds: [] })
    const { rerender, unmount } = renderHook((p) => useBlockMultiSelect(p), {
      initialProps: params,
      wrapper,
      container: at.menu,
    })
    at.empty.click()
    expect(params.clearSelected).not.toHaveBeenCalled()
    rerender({ ...params, selectedBlockIds: ['BLOCK_1'] })
    at.empty.click()
    expect(params.clearSelected).toHaveBeenCalledTimes(1)
    unmount()
    at.empty.click()
    expect(params.clearSelected).toHaveBeenCalledTimes(1)
  })
})

describe('useBlockMultiSelect countInsideSelection', () => {
  it('counts each block that goes with the selected ones once, a fold’s section too', () => {
    const blocks = [
      makeBlock({ id: 'A', depth: 0 }),
      makeBlock({ id: 'A1', parent_id: 'A', depth: 1 }),
      makeBlock({ id: 'A2', parent_id: 'A1', depth: 2 }),
      makeBlock({ id: 'H', depth: 0 }),
      makeBlock({ id: 'S', depth: 0 }),
      makeBlock({ id: 'S1', parent_id: 'S', depth: 1 }),
      makeBlock({ id: 'Z', depth: 0 }),
    ]
    const params = makeDefaultParams({
      selectedBlockIds: ['A', 'A1', 'H'],
      foldedSiblings: (id) => (id === 'H' ? ['S'] : []),
    })
    pageStore.setState({ blocks })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    expect(result.current.countInsideSelection()).toBe(3)
  })
})

describe('useBlockMultiSelect handleBatchDelete', () => {
  // One `delete_blocks_by_ids` IPC per chunk of selection roots; the
  // backend cascades every root's subtree in one tx.
  it('fires a single delete_blocks_by_ids IPC for the whole selection', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', {
      blockIds: ['BLOCK_1', 'BLOCK_2'],
    })
  })

  it('takes the siblings a selected folded heading hides along (#7040 decision 30)', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_1' }),
        makeBlock({ id: 'HIDDEN_1' }),
        makeBlock({ id: 'HIDDEN_2' }),
        makeBlock({ id: 'BLOCK_2' }),
      ],
    })
    const params = {
      ...makeDefaultParams(),
      foldedSiblings: (id: string) => (id === 'BLOCK_1' ? ['HIDDEN_1', 'HIDDEN_2'] : []),
    }
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', {
      blockIds: ['BLOCK_1', 'HIDDEN_1', 'HIDDEN_2', 'BLOCK_2'],
    })
  })

  it('clears selection after delete', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(params.clearSelected).toHaveBeenCalled()
  })

  // Only the selection roots are sent: the backend cascades each root's
  // subtree, and a selected descendant would cost an id of the batch cap and
  // an op of its own.
  it('sends only the ancestor when its descendant is selected too (backend cascades)', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'PARENT' }),
        makeBlock({ id: 'CHILD', parent_id: 'PARENT', depth: 1 }),
      ],
    })
    const params = makeDefaultParams({
      selectedBlockIds: ['PARENT', 'CHILD'],
    })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', {
      blockIds: ['PARENT'],
    })
  })

  it('sends only the ancestor when a transitive descendant is selected too', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A' }),
        makeBlock({ id: 'B', parent_id: 'A', depth: 1 }),
        makeBlock({ id: 'C', parent_id: 'B', depth: 2 }),
      ],
    })
    const params = makeDefaultParams({
      selectedBlockIds: ['A', 'C'],
    })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', { blockIds: ['A'] })
  })

  it('deletes independent siblings when neither is an ancestor of the other', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A' }),
        makeBlock({ id: 'B', parent_id: 'A' }),
        makeBlock({ id: 'C' }),
        makeBlock({ id: 'D', parent_id: 'C' }),
      ],
    })
    const params = makeDefaultParams({
      selectedBlockIds: ['A', 'C'],
    })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', { blockIds: ['A', 'C'] })
  })

  it('deletes a block whose parent_id points to an id not in the store (orphan chain)', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'X', parent_id: 'MISSING' })],
    })
    const params = makeDefaultParams({
      selectedBlockIds: ['X'],
    })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', { blockIds: ['X'] })
  })

  it('shows error toast on failure', async () => {
    stubMultiSelectInvoke({
      delete_blocks_by_ids: () => {
        throw new Error('fail')
      },
    })
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.deleteFailedMessage')
  })

  it('shows success toast advertising the undo path on success', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    // The toast carries the Undo, as a single block's delete does.
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      'blockTree.deletedMessageUndo',
      expect.objectContaining({
        action: expect.objectContaining({ label: i18n.t('action.undo') }),
      }),
    )
  })

  // The Undo takes back exactly the deletes this batch appended, by
  // the refs the delete returned.
  it("the toast's Undo takes back the batch's deletes by their refs", async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'P1', depth: 0 }),
        makeBlock({ id: 'P1_C', parent_id: 'P1', depth: 1 }),
        makeBlock({ id: 'P2', depth: 0 }),
      ],
    })
    const refs = [
      { device_id: 'dev1', seq: 7 },
      { device_id: 'dev1', seq: 8 },
    ]
    stubMultiSelectInvoke({
      delete_blocks_by_ids: () => ({
        deleted_count: 3,
        affected_page_ids: [],
        deleted_at: 1,
        op_refs: refs,
      }),
      undo_ops: ({ ops }) =>
        (ops as OpRef[]).map((ref) => ({
          reversed_op: ref,
          reversed_op_type: 'delete_block',
          block_id: 'P1',
          property_key: null,
          new_op_ref: { device_id: 'dev1', seq: ref.seq + 10 },
          new_op_type: 'restore_block',
          is_redo: false,
        })),
      get_block: () => makeBlock({ id: 'PAGE_1' }),
    })
    const params = makeDefaultParams({ selectedBlockIds: ['P1', 'P1_C', 'P2'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })
    const opts = vi.mocked(toast.success).mock.calls[0]?.[1] as unknown as {
      action: { onClick: () => void }
    }
    opts.action.onClick()

    await vi.waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith('undo_ops', { ops: refs.toReversed() }),
    )
  })

  // The backend recursive CTE soft-deletes every selected root AND its
  // whole subtree, but the selection only ever carries the explicitly-clicked
  // parent ids (never their collapsed/hidden children). The FE reconcile must
  // therefore splice out the parents' non-selected descendants too, or they
  // pop into view as ghost rows backed by tombstoned blocks. These tests pin
  // the store shape (`blocks` + the derived `blocksById` map) after delete.
  it('removes non-selected descendants of two deleted parents from the store (no ghost rows)', async () => {
    // Two parents, each with a child + a grandchild; only the PARENTS are
    // selected. `depth` mirrors the flat DFS order the store holds so
    // getDragDescendants can walk each subtree.
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'P1', depth: 0 }),
        makeBlock({ id: 'P1_C', parent_id: 'P1', depth: 1 }),
        makeBlock({ id: 'P1_GC', parent_id: 'P1_C', depth: 2 }),
        makeBlock({ id: 'P2', depth: 0 }),
        makeBlock({ id: 'P2_C', parent_id: 'P2', depth: 1 }),
        makeBlock({ id: 'KEEP', depth: 0 }),
      ],
    })
    const params = makeDefaultParams({ selectedBlockIds: ['P1', 'P2'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    // Only the selected roots are sent — the backend cascades their descendants.
    expect(mockedInvoke).toHaveBeenCalledWith('delete_blocks_by_ids', {
      blockIds: ['P1', 'P2'],
    })
    // The store keeps ONLY the untouched sibling — every deleted subtree is gone.
    const remaining = pageStore.getState().blocks.map((b) => b.id)
    expect(remaining).toEqual(['KEEP'])
    // blocksById invariant: same keys as `blocks`, no stranded descendant rows.
    const map = pageStore.getState().blocksById
    expect([...map.keys()].toSorted()).toEqual(['KEEP'])
    expect(map.size).toBe(pageStore.getState().blocks.length)
  })

  it('removes descendants whether the deleted parent was collapsed or expanded', async () => {
    // Collapse state lives outside the page store (useBlockCollapse); the store
    // holds the same flat array either way, so the reconcile is identical. This
    // asserts a deeply-nested subtree under a single selected root is fully
    // spliced out (the collapsed-parent ghost-row case from the issue).
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'ROOT', depth: 0 }),
        makeBlock({ id: 'L1', parent_id: 'ROOT', depth: 1 }),
        makeBlock({ id: 'L2', parent_id: 'L1', depth: 2 }),
        makeBlock({ id: 'L3', parent_id: 'L2', depth: 3 }),
        makeBlock({ id: 'OTHER', depth: 0 }),
      ],
    })
    const params = makeDefaultParams({ selectedBlockIds: ['ROOT'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['OTHER'])
    expect([...pageStore.getState().blocksById.keys()]).toEqual(['OTHER'])
  })

  it('preserves the store shape when the selection itself spans an ancestor and its descendant', async () => {
    // Selecting BOTH a parent and one of its descendants must still leave the
    // whole subtree removed exactly once (the removal set is a union — no
    // double-splice, no leftover sibling of the selected descendant).
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'A', depth: 0 }),
        makeBlock({ id: 'A_C1', parent_id: 'A', depth: 1 }),
        makeBlock({ id: 'A_C2', parent_id: 'A', depth: 1 }),
        makeBlock({ id: 'SURVIVOR', depth: 0 }),
      ],
    })
    const params = makeDefaultParams({ selectedBlockIds: ['A', 'A_C1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['SURVIVOR'])
    expect(pageStore.getState().blocksById.size).toBe(1)
  })

  it('does not mutate the store when the batch delete IPC fails (no partial splice)', async () => {
    stubMultiSelectInvoke({
      delete_blocks_by_ids: () => {
        throw new Error('fail')
      },
    })
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'P', depth: 0 }),
        makeBlock({ id: 'P_C', parent_id: 'P', depth: 1 }),
      ],
    })
    const params = makeDefaultParams({ selectedBlockIds: ['P'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    // On failure the store is untouched — descendants are only spliced on the
    // success path, so nothing is stranded either way.
    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual(['P', 'P_C'])
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.deleteFailedMessage')
  })

  it('resets batchDeleteConfirm after delete', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    act(() => {
      result.current.setBatchDeleteConfirm(true)
    })
    expect(result.current.batchDeleteConfirm).toBe(true)

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(result.current.batchDeleteConfirm).toBe(false)
  })

  // A chip to a deleted root, to a child it took along, or to a page
  // the cascade swept renders deleted; a chip to a surviving row stays live.
  it('marks the deleted subtrees and the cascaded pages deleted in the resolve cache', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
    for (const id of ['BLOCK_1', 'CHILD_1', 'BLOCK_3', 'NESTED_PAGE']) {
      useResolveStore.getState().set(id, id, false)
    }
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'BLOCK_1', depth: 0 }),
        makeBlock({ id: 'CHILD_1', parent_id: 'BLOCK_1', depth: 1 }),
        makeBlock({ id: 'BLOCK_3', depth: 0 }),
      ],
    })
    stubMultiSelectInvoke({
      delete_blocks_by_ids: () => ({
        deleted_count: 2,
        affected_page_ids: ['NESTED_PAGE'],
        deleted_at: 1,
        op_refs: [],
      }),
    })
    const { result } = renderHook(
      () => useBlockMultiSelect(makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })),
      { wrapper },
    )

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    const { resolveStatus } = useResolveStore.getState()
    expect(resolveStatus('BLOCK_1')).toBe('deleted')
    expect(resolveStatus('CHILD_1')).toBe('deleted')
    expect(resolveStatus('NESTED_PAGE')).toBe('deleted')
    expect(resolveStatus('BLOCK_3')).toBe('active')
  })
})

// The backend refuses an id list past `MAX_BATCH_BLOCK_IDS` (`ensure_batch_within_cap`),
// so a Select All on a page past it must reach the backend in chunks.
describe('useBlockMultiSelect past the backend id cap', () => {
  const OVER_CAP = MAX_BATCH_BLOCK_IDS + 1
  const onNewActionSpy = vi.fn()

  beforeEach(() => {
    onNewActionSpy.mockClear()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })
  })

  /** `count` top-level blocks `P_i`, each with one child `C_i`; resolves every id. */
  function seedParents(count: number): string[] {
    const blocks = Array.from({ length: count }, (_, i) => [
      makeBlock({ id: `P_${i}`, depth: 0 }),
      makeBlock({ id: `C_${i}`, parent_id: `P_${i}`, depth: 1 }),
    ]).flat()
    pageStore.setState({ blocks })
    return blocks.map((b) => b.id)
  }

  /** One ref per id of the `n`th call, so each chunk's refs are told apart. */
  function refsFor(ids: string[], n: number): OpRef[] {
    return ids.map((_, i) => ({ device_id: 'dev1', seq: n * 10_000 + i }))
  }

  /**
   * The batch command's ids, refused past the cap as the backend refuses them,
   * and refused outright on the call numbered `refuseCall`.
   */
  function capped(args: Record<string, unknown>, sent: string[][], refuseCall?: number): string[] {
    const ids = batchIds(args)
    sent.push(ids)
    if (ids.length > MAX_BATCH_BLOCK_IDS) throw new Error('block_ids exceeds the batch cap')
    if (sent.length === refuseCall) throw new Error('refused')
    return ids
  }

  it('deletes only the selection roots, in chunks within the cap, and undoes by every ref', async () => {
    const ids = seedParents(OVER_CAP)
    const sent: string[][] = []
    stubMultiSelectInvoke({
      ...REREAD,
      delete_blocks_by_ids: (args) => {
        const chunk = capped(args, sent)
        return {
          deleted_count: chunk.length * 2,
          affected_page_ids: [],
          deleted_at: 1,
          op_refs: refsFor(chunk, sent.length),
        }
      },
    })
    const undoRefs = vi.fn().mockResolvedValue(undefined)
    useUndoStore.setState({ undoRefs })
    const params = makeDefaultParams({ selectedBlockIds: ids })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    const roots = ids.filter((id) => id.startsWith('P_'))
    expect(sent.map((chunk) => chunk.length)).toEqual([MAX_BATCH_BLOCK_IDS, 1])
    expect(sent.flat()).toEqual(roots)
    expect(pageStore.getState().blocks).toEqual([])
    expect(params.t).toHaveBeenCalledWith('blockTree.deletedMessageUndo', { count: ids.length })
    // One undo entry per chunk, so each Ctrl+Z stays within one `undo_ops` call.
    expect(onNewActionSpy.mock.calls).toEqual([
      ['PAGE_1', refsFor(sent[0] ?? [], 1)],
      ['PAGE_1', refsFor(sent[1] ?? [], 2)],
    ])

    const opts = vi.mocked(toast.success).mock.calls[0]?.[1] as unknown as {
      action: { onClick: () => void }
    }
    opts.action.onClick()
    expect(undoRefs).toHaveBeenCalledExactlyOnceWith([
      ...refsFor(sent[0] ?? [], 1),
      ...refsFor(sent[1] ?? [], 2),
    ])
  })

  it('a refused later chunk keeps its rows, leaves the landed chunk undoable and counts what failed', async () => {
    const ids = seedParents(OVER_CAP)
    const sent: string[][] = []
    stubMultiSelectInvoke({
      delete_blocks_by_ids: (args) => {
        const chunk = capped(args, sent, 2)
        return {
          deleted_count: chunk.length * 2,
          affected_page_ids: [],
          deleted_at: 1,
          op_refs: refsFor(chunk, sent.length),
        }
      },
    })
    const params = makeDefaultParams({ selectedBlockIds: ids })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    // The backend's truth: the first chunk's subtrees are gone, the refused root and its child stay.
    const last = OVER_CAP - 1
    expect(pageStore.getState().blocks.map((b) => b.id)).toEqual([`P_${last}`, `C_${last}`])
    expect(params.t).toHaveBeenCalledWith('blockTree.deleteFailedMessage', {
      failCount: 2,
      totalCount: ids.length,
    })
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('blockTree.deleteFailedMessage')
    expect(onNewActionSpy).toHaveBeenCalledExactlyOnceWith('PAGE_1', refsFor(sent[0] ?? [], 1))
    expect(params.clearSelected).toHaveBeenCalledTimes(1)
  })

  it('sets a task state in chunks within the cap, counting every chunk and recording each', async () => {
    const ids = Array.from({ length: OVER_CAP }, (_, i) => `T_${i}`)
    pageStore.setState({ blocks: ids.map((id) => makeBlock({ id })) })
    const sent: string[][] = []
    const propertyReads: number[] = []
    stubMultiSelectInvoke({
      set_todo_state_batch: (args) => {
        const chunk = capped(args, sent)
        return { updated: chunk.length, op_refs: refsFor(chunk, sent.length) }
      },
      // The list-style read that follows the write has the same cap.
      get_batch_properties: (args) => {
        propertyReads.push(batchIds(args).length)
        if (batchIds(args).length > MAX_BATCH_BLOCK_IDS) throw new Error('over the cap')
        return {}
      },
    })
    const params = makeDefaultParams({ selectedBlockIds: ids })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(sent.map((chunk) => chunk.length)).toEqual([MAX_BATCH_BLOCK_IDS, 1])
    expect(sent.flat()).toEqual(ids)
    expect(propertyReads).toEqual([MAX_BATCH_BLOCK_IDS, 1])
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    expect(params.t).toHaveBeenCalledWith('blockTree.setStateMessage', {
      count: OVER_CAP,
      state: 'TODO',
    })
    expect(onNewActionSpy.mock.calls).toEqual([
      ['PAGE_1', refsFor(sent[0] ?? [], 1)],
      ['PAGE_1', refsFor(sent[1] ?? [], 2)],
    ])
  })

  it('records a chunk whose writes append more refs than one undo takes back in several entries', async () => {
    const ids = Array.from({ length: OVER_CAP }, (_, i) => `T_${i}`)
    pageStore.setState({ blocks: ids.map((id) => makeBlock({ id, todo_state: 'TODO' })) })
    const sent: string[][] = []
    stubMultiSelectInvoke({
      // Each block's state write appends a timestamp op beside it, as the backend's does.
      set_todo_state_batch: (args) => {
        const chunk = capped(args, sent)
        const n = sent.length
        return { updated: chunk.length, op_refs: [...refsFor(chunk, n), ...refsFor(chunk, n + 2)] }
      },
    })
    const params = makeDefaultParams({ selectedBlockIds: ids })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('DONE')
    })

    expect(onNewActionSpy.mock.calls.map(([, refs]) => (refs as OpRef[]).length)).toEqual([
      MAX_REVERT_OPS,
      MAX_REVERT_OPS,
      2,
    ])
    expect(onNewActionSpy.mock.calls.flatMap(([, refs]) => refs as OpRef[])).toEqual([
      ...refsFor(sent[0] ?? [], 1),
      ...refsFor(sent[0] ?? [], 3),
      ...refsFor(sent[1] ?? [], 2),
      ...refsFor(sent[1] ?? [], 4),
    ])
  })

  it('a refused later task-state chunk counts its blocks failed and records the landed chunk', async () => {
    const ids = Array.from({ length: OVER_CAP }, (_, i) => `T_${i}`)
    pageStore.setState({ blocks: ids.map((id) => makeBlock({ id })) })
    const sent: string[][] = []
    stubMultiSelectInvoke({
      set_todo_state_batch: (args) => {
        const chunk = capped(args, sent, 2)
        return { updated: chunk.length, op_refs: refsFor(chunk, sent.length) }
      },
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    const params = makeDefaultParams({ selectedBlockIds: ids })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(params.t).toHaveBeenCalledWith('blockTree.updateFailedMessage', {
      failCount: 1,
      totalCount: OVER_CAP,
    })
    expect(onNewActionSpy).toHaveBeenCalledExactlyOnceWith('PAGE_1', refsFor(sent[0] ?? [], 1))
  })
})

describe('useBlockMultiSelect a failed task state', () => {
  it.each([
    {
      batch: 'is refused',
      answer: () => {
        throw new Error('refused')
      },
    },
    { batch: 'skips a block', answer: () => ({ updated: 1, op_refs: [BATCH_REF] }) },
  ])('shows the stored states again when the batch $batch', async ({ answer }) => {
    stubMultiSelectInvoke({
      set_todo_state_batch: answer,
      load_page_subtree: () => ({
        blocks: [
          makeBlockRow({ id: 'BLOCK_1', parent_id: 'PAGE_1' }),
          makeBlockRow({ id: 'BLOCK_2', parent_id: 'PAGE_1', todo_state: 'DOING' }),
        ],
        truncated: false,
        total: 2,
      }),
    })
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    const { result } = renderHook(() => useBlockMultiSelect(makeDefaultParams()), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(pageStore.getState().blocks.map((b) => [b.id, b.todo_state])).toEqual([
      ['BLOCK_1', null],
      ['BLOCK_2', 'DOING'],
    ])
    expect(vi.mocked(toast.error)).toHaveBeenCalledOnce()
  })
})

describe('useBlockMultiSelect undo notifications', () => {
  const onNewActionSpy = vi.fn()

  beforeEach(() => {
    onNewActionSpy.mockClear()
    useUndoStore.setState({ ...useUndoStore.getState(), onNewAction: onNewActionSpy })
  })

  it('calls onNewAction after successful batch set todo', async () => {
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(onNewActionSpy).toHaveBeenCalledWith('PAGE_1', [BATCH_REF])
  })

  it('calls onNewAction with the refs of the blocks a partial batch did set (#6156)', async () => {
    // One of the two blocks was skipped, so the batch is reported failed; the one it set is
    // still a write, and its undo takes back that one.
    stubMultiSelectInvoke({
      set_todo_state_batch: () => ({ updated: 1, op_refs: [BATCH_REF] }),
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(vi.mocked(toast.error)).toHaveBeenCalled()
    expect(onNewActionSpy).toHaveBeenCalledExactlyOnceWith('PAGE_1', [BATCH_REF])
  })

  it('does not call onNewAction when rootParentId is null', async () => {
    const params = makeDefaultParams({ rootParentId: null })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })

    expect(onNewActionSpy).not.toHaveBeenCalled()
  })

  // C4: batch delete appends DeleteBlock ops to the page op-log,
  // so the toast advertises Ctrl+Z. The new action carries their refs and
  // resets the redo stack, so the advertised undo lands on a clean slate.
  it('calls onNewAction with the refs after successful batch delete', async () => {
    stubMultiSelectInvoke({
      delete_blocks_by_ids: (args) => ({
        deleted_count: batchIds(args).length,
        affected_page_ids: [],
        deleted_at: 1,
        op_refs: [BATCH_REF],
      }),
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(onNewActionSpy).toHaveBeenCalledExactlyOnceWith('PAGE_1', [BATCH_REF])
  })

  it('does not call onNewAction after a batch delete when rootParentId is null', async () => {
    // BlockTree passes the store's own root, which the delete files its undo under.
    pageStore.setState({ rootParentId: null })
    const params = makeDefaultParams({ rootParentId: null })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(onNewActionSpy).not.toHaveBeenCalled()
  })

  it('does not call onNewAction after a failed batch delete', async () => {
    stubMultiSelectInvoke({
      delete_blocks_by_ids: () => {
        throw new Error('fail')
      },
    })
    const params = makeDefaultParams()
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(onNewActionSpy).not.toHaveBeenCalled()
  })
})

describe('useBlockMultiSelect one batch at a time', () => {
  // The selection stays, so the next change can come before this one is written.
  it('writes a second change after the first has answered, also one that failed', async () => {
    const first = deferred<CommandReturns['set_todo_state_batch']>()
    stubMultiSelectInvoke({
      set_todo_state_batch: (args) =>
        args['state'] === 'TODO' ? first.promise : { updated: 1, op_refs: [] },
      load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
    })
    const states = () =>
      mockedInvoke.mock.calls
        .filter(([cmd]) => cmd === 'set_todo_state_batch')
        .map(([, args]) => (args as { state: string }).state)

    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    let both: Promise<unknown> = Promise.resolve()
    await act(async () => {
      both = Promise.all([
        result.current.handleBatchSetTodo('TODO'),
        result.current.handleBatchSetTodo('DOING'),
      ])
    })
    expect(states()).toEqual(['TODO'])
    expect(result.current.batchInProgress).toBe(true)

    await act(async () => {
      first.reject(new Error('locked'))
      await both
    })
    expect(states()).toEqual(['TODO', 'DOING'])
    expect(result.current.batchInProgress).toBe(false)
  })

  // The block menu's bulk Delete is not off while a change is being written, as the bar's is.
  it('deletes after the change before it has answered', async () => {
    const first = deferred<CommandReturns['set_todo_state_batch']>()
    stubMultiSelectInvoke({ set_todo_state_batch: () => first.promise })
    const sentCommands = () => mockedInvoke.mock.calls.map(([cmd]) => cmd)

    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    let both: Promise<unknown> = Promise.resolve()
    await act(async () => {
      both = Promise.all([
        result.current.handleBatchSetTodo('TODO'),
        result.current.handleBatchDelete(),
      ])
    })
    expect(sentCommands()).not.toContain('delete_blocks_by_ids')

    await act(async () => {
      first.resolve({ updated: 1, op_refs: [BATCH_REF] })
      await both
    })
    expect(sentCommands()).toContain('delete_blocks_by_ids')
  })

  it('rejects a concurrent handleBatchDelete call while another is in flight', async () => {
    const first = deferred<CommandReturns['delete_blocks_by_ids']>()
    stubMultiSelectInvoke({ delete_blocks_by_ids: () => first.promise })

    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const notStarted = Promise.resolve()
    let firstDone: Promise<void> = notStarted
    act(() => {
      firstDone = result.current.handleBatchDelete()
    })
    expect(firstDone).not.toBe(notStarted)

    await act(async () => {
      await result.current.handleBatchDelete()
    })

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(result.current.batchInProgress).toBe(true)

    await act(async () => {
      first.resolve({ deleted_count: 1, affected_page_ids: [], deleted_at: 1, op_refs: [] })
      await firstDone
    })
    expect(result.current.batchInProgress).toBe(false)

    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })
    await act(async () => {
      await result.current.handleBatchDelete()
    })
    expect(mockedInvoke).toHaveBeenCalledTimes(2)
  })

  it('is in progress for a second change as for the first', async () => {
    const answer = deferred<undefined>()
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    await act(() => result.current.handleBatchSetTodo('TODO'))
    expect(result.current.batchInProgress).toBe(false)

    stubMultiSelectInvoke({
      set_todo_state_batch: async (args) => {
        await answer.promise
        return { updated: batchIds(args).length, op_refs: [BATCH_REF] }
      },
    })
    let second: Promise<void> | undefined
    act(() => {
      second = result.current.handleBatchSetTodo('DONE')
    })
    expect(result.current.batchInProgress).toBe(true)

    answer.resolve(undefined)
    await act(() => second as Promise<void>)
    expect(result.current.batchInProgress).toBe(false)
  })

  it('allows a fresh call after the previous one finishes', async () => {
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    await act(async () => {
      await result.current.handleBatchSetTodo('TODO')
    })
    await act(async () => {
      await result.current.handleBatchSetTodo('DONE')
    })

    // Both calls should have issued an invoke.
    expect(mockedInvoke).toHaveBeenCalledTimes(3)
  })
})

describe('useBlockMultiSelect callback stability (#)', () => {
  it('keeps handleBatchSetTodo identity stable across rerenders with unchanged deps', () => {
    const params = makeDefaultParams()
    const { result, rerender } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    const firstRef = result.current.handleBatchSetTodo
    rerender()
    expect(result.current.handleBatchSetTodo).toBe(firstRef)
  })

  it('keeps handleBatchDelete identity stable across rerenders with unchanged deps', () => {
    const params = makeDefaultParams()
    const { result, rerender } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    const firstRef = result.current.handleBatchDelete
    rerender()
    expect(result.current.handleBatchDelete).toBe(firstRef)
  })
})

// Until now this hook published NOTHING to the name-change bus: not
// the selected roots, not the descendants the backend cascade swept. The `[[`
// picker's per-space page cache is filled once from `list_all_pages_in_space`
// and has no other delete signal, so a page trashed from the block tree went
// on being offered for the rest of the session — #4450's plain symptom on a
// surface #4450 never covered, over the SAME `delete_blocks_by_ids` command
// the Pages-view batch toolbar has published for since #4007.
//
// Read these alongside `PageBrowserBatchToolbar.test.tsx`'s
// `batch trash — cascaded nested pages` describe, whose shape they
// follow. The one deliberate divergence is the page-subset filter: the
// toolbar's selection is pages by construction, this one is mostly CONTENT
// rows, and publishing those would both waste O(listeners x pages) per id and
// let a routine 30-block content delete blow `NAME_CACHE_FANOUT_MAX_IDS` and
// wipe a warm cache. `content-only selection publishes nothing` is that arm.
describe('useBlockMultiSelect handleBatchDelete — name-cache fan-out (#4524)', () => {
  /** Subscribe to the real bus for the duration of one test. */
  function recordChanges(): { changes: NameChange[]; unsubscribe: () => void } {
    const changes: NameChange[] = []
    const unsubscribe = subscribeToNameChanges((change) => changes.push(change))
    return { changes, unsubscribe }
  }

  /** One `list_all_pages_in_space` row, in the shape the IPC returns. */
  function pageRow(id: string, content: string): CommandReturns['list_all_pages_in_space'][number] {
    return makePageHeading({ id, content })
  }

  /** Make `delete_blocks_by_ids` reply with an explicit page cohort. */
  function replyWithCohort(cohort: string[]): void {
    stubMultiSelectInvoke({
      delete_blocks_by_ids: (args) => ({
        deleted_count: batchIds(args).length,
        affected_page_ids: cohort,
        deleted_at: 1,
        op_refs: [],
      }),
    })
  }

  beforeEach(() => {
    useSpaceStore.setState({
      currentSpaceId: 'SPACE_TEST',
      availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
      isReady: true,
    })
  })

  // THE over-eviction guard, and the reason it has to be an event count.
  //
  // A cache-level assertion cannot carry this weight: the harness's
  // `list_all_pages_in_space` mock is static, so a wholesale
  // `invalidateNameCaches()` self-heals on the next synchronous refetch and an
  // "unrelated sibling still present" arm can never fail on its own. Counting
  // the bus events is what distinguishes a NARROW eviction from a correct-
  // looking wipe.
  //
  // The exact-equality assertion falsifies five distinct wrong versions:
  //   * publishing nothing (today's code) → 0 events. The bug.
  //   * evicting only the selected roots → 1 event, `P_NESTED` missing.
  //   * `invalidateNameCaches()` whenever anything was deleted →
  //     `[{kind:'invalidated'}]` — a warm cache thrown away on every delete.
  //   * an ARRAY fan-out instead of a `Set` → 3 events, because
  //     `affected_page_ids` echoes the selected root back.
  //   * the selected roots scoped to anything but the origin space →
  //     `spaceId` mismatch.
  //
  // The CASCADED id is published space-lessly (`spaceId: null`) while
  // the selected root keeps `SPACE_TEST`.
  it('evicts the selected page roots AND the nested pages the cascade swept, and nothing else', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 }),
        makeBlock({ id: 'C_KEEP', depth: 0 }),
      ],
    })
    // The user selected P_ROOT only; the backend cascade also tombstoned its
    // nested page child P_NESTED — a row this store never held — and reports
    // both back.
    replyWithCohort(['P_ROOT', 'P_NESTED'])
    const params = makeDefaultParams({ selectedBlockIds: ['P_ROOT'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      await act(async () => {
        await result.current.handleBatchDelete()
      })
      expect(changes).toEqual([
        { kind: 'removed', entity: 'page', id: 'P_ROOT', spaceId: 'SPACE_TEST' },
        { kind: 'removed', entity: 'page', id: 'P_NESTED', spaceId: null },
      ] satisfies NameChange[])
    } finally {
      unsubscribe()
    }
  })

  // The event must carry the space the user ACTED in, which is the
  // prop closed over when React handed the click its callback, NOT a fresh
  // `useSpaceStore.getState()` read taken after the IPC settles. Those two
  // diverge exactly when the user switches spaces mid-delete, and this drives
  // them apart deliberately: the live store says SPACE_LIVE, the prop says
  // SPACE_ORIGIN, and only the prop is right. A fresh read would tag the
  // removal as belonging to a space those pages were never in — the "worse
  // than no scoping" mislabelling the bus docblock warns about, and worse
  // than publishing nothing, because the origin cache is then never touched.
  it('scopes the event to the ORIGIN space prop, not the live space store', async () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_LIVE' })
    pageStore.setState({
      blocks: [makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 })],
    })
    replyWithCohort(['P_ROOT'])
    const params = makeDefaultParams({
      selectedBlockIds: ['P_ROOT'],
      currentSpaceId: 'SPACE_ORIGIN',
    })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      await act(async () => {
        await result.current.handleBatchDelete()
      })
      expect(changes).toEqual([
        { kind: 'removed', entity: 'page', id: 'P_ROOT', spaceId: 'SPACE_ORIGIN' },
      ] satisfies NameChange[])
    } finally {
      unsubscribe()
    }
  })

  // The block tree's divergence from `handleTrash`, and the reason this hook
  // cannot simply union its raw `ids`. A block-tree selection is normally pure
  // CONTENT rows, which the picker never offers: an event per content id is
  // O(listeners x pages) of synchronous work that cannot match anything, and
  // past the cap it would collapse into a full `invalidateNameCaches()` —
  // wiping a warm cache to announce that no page was removed.
  //
  // NON-VACUOUS: `deleted_count` is 2, so the delete unambiguously happened
  // and the store splice below proves the hook ran to completion. Zero events
  // is a decision, not a no-op.
  it('publishes nothing when the selection and the cascade contain no pages', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'BLOCK_1' }), makeBlock({ id: 'BLOCK_2' })],
    })
    replyWithCohort([])
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1', 'BLOCK_2'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      await act(async () => {
        await result.current.handleBatchDelete()
      })
      expect(changes).toEqual([])
      // The delete really ran — the rows are gone from the store.
      expect(pageStore.getState().blocks).toEqual([])
    } finally {
      unsubscribe()
    }
  })

  // Same shape as the toolbar's union test. An id the backend SKIPPED
  // (missing, or soft-deleted by a concurrent write between selection and
  // call) is absent from `affected_page_ids` by construction — but the store
  // says it is a page and the user asked for it gone, so it must still be
  // evicted.
  it('still evicts a selected page id the backend left out of the cohort', async () => {
    pageStore.setState({
      blocks: [
        makeBlock({ id: 'P_LIVE', block_type: 'page', depth: 0 }),
        makeBlock({ id: 'P_GONE', block_type: 'page', depth: 0 }),
      ],
    })
    replyWithCohort(['P_LIVE'])
    const params = makeDefaultParams({ selectedBlockIds: ['P_LIVE', 'P_GONE'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      await act(async () => {
        await result.current.handleBatchDelete()
      })
      expect(changes.map((c) => (c.kind === 'removed' ? c.id : c.kind))).toEqual([
        'P_LIVE',
        'P_GONE',
      ])
    } finally {
      unsubscribe()
    }
  })

  // #4524 review note 2 — `blocksById` must be captured alongside `ids`,
  // BEFORE the `deleteBlocksByIds` await, not read fresh off the store once
  // it resolves. A navigation or reload mid-flight can swap the store's
  // contents for an unrelated page's before the response lands; a post-await
  // read would then classify the selected id against the WRONG page's rows
  // and silently drop it from the eviction, undetected because
  // `blocksById.get` on a swapped-in store simply returns `undefined` rather
  // than throwing.
  it('classifies the page subset from the store as it was when the user acted, not after a mid-flight reload', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 })],
    })
    // #4534 review note 4 — `done` below may not be declared as `T | null`.
    // It is assigned only inside a callback, and TypeScript's control-flow
    // analysis does not see an assignment made in a nested function: at the
    // use site it would still hold the initializer's `null`, so `await done`
    // would type-check as `await null`. Runtime behaviour is right either way,
    // which is precisely the problem — the line is not checked against the
    // shape it actually carries, so a refactor that stopped returning the
    // promise would sail through `tsc`. A non-nullable declaration with a
    // same-shaped placeholder keeps the narrowed type equal to the declared
    // one. The parked `delete_blocks_by_ids` promise is settled by hand below.
    const inFlight = deferred<CommandReturns['delete_blocks_by_ids']>()
    stubMultiSelectInvoke({ delete_blocks_by_ids: () => inFlight.promise })
    const params = makeDefaultParams({ selectedBlockIds: ['P_ROOT'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      // `notStarted` is the placeholder half of the note-4 fix above: it keeps
      // `done`'s declared type non-nullable, and the identity assertion right
      // after the `act` is what stops that placeholder from turning a
      // never-assigned `done` into a vacuously-awaited resolved promise.
      const notStarted = Promise.resolve()
      let done: Promise<void> = notStarted
      act(() => {
        done = result.current.handleBatchDelete()
      })
      expect(done).not.toBe(notStarted)

      // The IPC is in flight. Simulate the page editor navigating away and
      // loading an unrelated page before the response arrives — the store's
      // `blocks` (and derived `blocksById`) are wholesale replaced.
      act(() => {
        pageStore.setState({ blocks: [makeBlock({ id: 'OTHER_CONTENT' })] })
      })

      await act(async () => {
        inFlight.resolve({ deleted_count: 1, affected_page_ids: [], deleted_at: 1, op_refs: [] })
        await done
      })

      expect(changes).toEqual([
        { kind: 'removed', entity: 'page', id: 'P_ROOT', spaceId: 'SPACE_TEST' },
      ] satisfies NameChange[])
    } finally {
      unsubscribe()
    }
  })

  // The `NAME_CACHE_FANOUT_MAX_IDS` budget is measured against what will
  // ACTUALLY be emitted — the de-duplicated union — not against the selection.
  //
  // NON-TAUTOLOGY: 20 selected roots is comfortably under the cap of 25, so a
  // budget checked on `ids.length` takes the per-id branch and fires 30
  // synchronous events, the exact frame-budget overrun the cap was measured to
  // prevent.
  it('measures the fan-out budget against the union, not the selection', async () => {
    const roots = Array.from({ length: 20 }, (_, i) => `ROOT_${i}`)
    const nested = Array.from({ length: 10 }, (_, i) => `NESTED_${i}`)
    expect(roots.length).toBeLessThanOrEqual(NAME_CACHE_FANOUT_MAX_IDS)
    expect(roots.length + nested.length).toBeGreaterThan(NAME_CACHE_FANOUT_MAX_IDS)

    pageStore.setState({
      blocks: roots.map((id) => makeBlock({ id, block_type: 'page', depth: 0 })),
    })
    replyWithCohort([...roots, ...nested])
    const params = makeDefaultParams({ selectedBlockIds: roots })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      await act(async () => {
        await result.current.handleBatchDelete()
      })
      expect(changes).toEqual([])
    } finally {
      unsubscribe()
    }
  })

  // With no active space there is nothing to scope a per-id event to.
  it('publishes nothing for a removed page when there is no active space', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 })],
    })
    replyWithCohort(['P_ROOT'])
    const params = makeDefaultParams({ selectedBlockIds: ['P_ROOT'], currentSpaceId: null })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      await act(async () => {
        await result.current.handleBatchDelete()
      })
      expect(changes).toEqual([])
    } finally {
      unsubscribe()
    }
  })

  it('publishes nothing when there is no active space and no page was removed', async () => {
    pageStore.setState({ blocks: [makeBlock({ id: 'BLOCK_1' })] })
    replyWithCohort([])
    const params = makeDefaultParams({ selectedBlockIds: ['BLOCK_1'], currentSpaceId: null })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      await act(async () => {
        await result.current.handleBatchDelete()
      })
      expect(changes).toEqual([])
    } finally {
      unsubscribe()
    }
  })

  it('publishes nothing when the delete IPC fails', async () => {
    pageStore.setState({
      blocks: [makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 })],
    })
    stubMultiSelectInvoke({
      delete_blocks_by_ids: () => {
        throw new Error('fail')
      },
    })
    const params = makeDefaultParams({ selectedBlockIds: ['P_ROOT'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })

    const { changes, unsubscribe } = recordChanges()
    try {
      await act(async () => {
        await result.current.handleBatchDelete()
      })
      expect(changes).toEqual([])
    } finally {
      unsubscribe()
    }
  })

  // End-to-end against the picker cache itself, mirroring the toolbar's
  // sibling test.
  //
  // `P_STAYS` present alongside `P_ROOT`/`P_NESTED` absent rules out the one
  // alternative explanation that would make the ABSENT arms vacuous — "the
  // cache was never populated" — which is why the `before` assertion checks
  // all three ids are offered first.
  //
  // It does NOT prove the fix is narrow: a full-cache wipe self-heals here,
  // because the list refetches synchronously from the static
  // `list_all_pages_in_space` mock and brings everything back. Narrowness is
  // pinned by the event-count tests above. Keep both.
  it('a deleted page stops being offered by the [[ cache, with no space switch', async () => {
    stubMultiSelectInvoke({
      list_all_pages_in_space: () => [
        pageRow('P_ROOT', 'Root Page'),
        pageRow('P_NESTED', 'Nested Page'),
        pageRow('P_STAYS', 'Stays Page'),
      ],
      // The user selected P_ROOT; the cascade also took its page child.
      delete_blocks_by_ids: () => ({
        deleted_count: 2,
        affected_page_ids: ['P_ROOT', 'P_NESTED'],
        deleted_at: 1,
        op_refs: [],
      }),
    })

    const { result: resolveResult } = renderHook(() => useBlockResolve())
    const before = await resolveResult.current.searchPages('')
    const idsBefore = before.filter((i) => !i.isCreate).map((i) => i.id)
    // The cache is PROVEN warm before the delete — otherwise the absence
    // assertions below would hold against an empty cache for free.
    expect(idsBefore).toEqual(expect.arrayContaining(['P_ROOT', 'P_NESTED', 'P_STAYS']))

    pageStore.setState({
      blocks: [makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 })],
    })
    const params = makeDefaultParams({ selectedBlockIds: ['P_ROOT'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    await act(async () => {
      await result.current.handleBatchDelete()
    })

    // Still viewing SPACE_TEST throughout — no space switch.
    const after = await resolveResult.current.searchPages('')
    const idsAfter = after.filter((i) => !i.isCreate).map((i) => i.id)
    expect(idsAfter).not.toContain('P_ROOT')
    // The cascaded half: the user never named this id, and it is not in this
    // page store either — only `affected_page_ids` can reach it.
    expect(idsAfter).not.toContain('P_NESTED')
    expect(idsAfter).toContain('P_STAYS')
  })

  // The cascaded child in ANOTHER SPACE, the block-tree arm of the
  // defect the two delete arms the issue names share.
  it("a cascaded child in another space is evicted from THAT space's [[ cache", async () => {
    // The user is looking at SPACE_OTHER; these are its pages.
    useSpaceStore.setState({
      currentSpaceId: 'SPACE_OTHER',
      availableSpaces: [
        { id: 'SPACE_TEST', name: 'Test', accent_color: null },
        { id: 'SPACE_OTHER', name: 'Other', accent_color: null },
      ],
      isReady: true,
    })
    stubMultiSelectInvoke({
      list_all_pages_in_space: () => [
        pageRow('P_MOVED', 'Moved Page'),
        pageRow('P_STAYS_OTHER', 'Stays Page'),
      ],
      delete_blocks_by_ids: () => ({
        deleted_count: 2,
        affected_page_ids: ['P_ROOT', 'P_MOVED'],
        deleted_at: 1,
        op_refs: [],
      }),
    })

    const { result: resolveResult } = renderHook(() => useBlockResolve())
    const before = await resolveResult.current.searchPages('')
    expect(before.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(
      expect.arrayContaining(['P_MOVED', 'P_STAYS_OTHER']),
    )

    // The delete itself belongs to SPACE_TEST, where the selected root lives.
    pageStore.setState({
      blocks: [makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 })],
    })
    const params = makeDefaultParams({
      selectedBlockIds: ['P_ROOT'],
      currentSpaceId: 'SPACE_TEST',
    })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    await act(async () => {
      await result.current.handleBatchDelete()
    })

    const after = await resolveResult.current.searchPages('')
    const idsAfter = after.filter((i) => !i.isCreate).map((i) => i.id)
    expect(idsAfter).not.toContain('P_MOVED')
    expect(idsAfter).toContain('P_STAYS_OTHER')
  })

  // ── The restore half of the pair ────────────────────────────────
  //
  // The eviction above is only half a feature: `handleBatchDelete` marks the
  // batch undoable two lines later (`onNewAction`) and the toast it raises
  // advertises Ctrl+Z as the escape hatch. Ctrl+Z reverses the delete in the
  // DB and puts the rows back in the tree — and until #4534 nothing on that
  // path told the picker caches, so the page came back everywhere EXCEPT
  // `[[`, for the rest of the session. Stale-ABSENT is the worse polarity of
  // the two: the user can see a page they cannot link to.
  //
  // `performPageUndo` is the shared helper every undo route funnels through
  // (the Ctrl+Z handler and the delete's message), so driving it directly covers
  // both; the fix itself lives one level deeper in `refreshAfterUndoRedo`, which the redo branch
  // calls too. The undo IPC is stubbed at the store because what is under
  // test is the fan-out AFTER the reversal settles, not the ref-addressed
  // op-log machinery that produces it.
  //
  // THE TRAP, and why these two tests come as a pair — see the sibling test
  // below. `searchPages` routes a query of 3+ characters to
  // `searchPagesViaFts`, which asks the BACKEND and therefore returns the
  // restored page whether or not any cache was invalidated. Only the
  // ≤2-character path (`searchPagesViaCache` — the picker's initial open, the
  // `[[` that has just been typed) reads the stale list, and only while that
  // list is NON-EMPTY: the lazy refill is gated on `source.length === 0`, so a
  // warm list with one row filtered out is still "filled" and never refetches.
  // `P_STAYS` is what keeps it non-empty here. Delete every page in the
  // fixture instead and the assertion passes over the live bug.
  it('offers an undone page again on the ≤2-char cache path', async () => {
    stubMultiSelectInvoke({
      batch_resolve: () => [],
      list_all_pages_in_space: () => [
        pageRow('P_ROOT', 'Root Page'),
        pageRow('P_STAYS', 'Stays Page'),
      ],
      delete_blocks_by_ids: () => ({
        deleted_count: 1,
        affected_page_ids: ['P_ROOT'],
        deleted_at: 1,
        op_refs: [],
      }),
      // `refreshAfterUndoRedo`'s best-effort title refresh. A CONTENTLESS row
      // keeps the bus stream to the invalidation alone: with no content there
      // is no `renamePage` fan-out, so a passing assertion cannot be crediting
      // a 'renamed' event for the restore (it could not carry it anyway —
      // `applyPageNameChange` bails on an id absent from the list).
      get_block: (args) => makeBlockRow({ id: args['blockId'] as string, block_type: 'page' }),
    })
    useUndoStore.setState({
      ...useUndoStore.getState(),
      undo: vi.fn().mockResolvedValue({ reversed_op_type: 'delete_block' }),
    })

    const { result: resolveResult } = renderHook(() => useBlockResolve())
    const before = await resolveResult.current.searchPages('')
    expect(before.filter((i) => !i.isCreate).map((i) => i.id)).toEqual(
      expect.arrayContaining(['P_ROOT', 'P_STAYS']),
    )

    pageStore.setState({
      blocks: [makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 })],
    })
    const params = makeDefaultParams({ selectedBlockIds: ['P_ROOT'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    await act(async () => {
      await result.current.handleBatchDelete()
    })

    // The eviction really happened — otherwise the restore below would have
    // nothing to prove.
    const afterDelete = await resolveResult.current.searchPages('')
    const idsAfterDelete = afterDelete.filter((i) => !i.isCreate).map((i) => i.id)
    expect(idsAfterDelete).not.toContain('P_ROOT')
    // And the cache is still WARM, which is the condition that makes the bug
    // reachable: a list emptied by the eviction would refill on the next read
    // and hide the missing invalidation.
    expect(idsAfterDelete).toContain('P_STAYS')

    await act(async () => {
      await performPageUndo('PAGE_1')
    })

    const afterUndo = await resolveResult.current.searchPages('')
    expect(afterUndo.filter((i) => !i.isCreate).map((i) => i.id)).toContain('P_ROOT')
  })

  // The trap, made explicit rather than described. This is the SAME scenario
  // one keystroke later — the user typed `[[Root` instead of stopping at
  // `[[` — and it passes with the fix and without it, because
  // `searchPagesViaFts` answers from the backend and never consults the stale
  // list for the rows it already found. Kept as an executable warning: it is
  // the test the obvious reading of this bug produces, and it is green over
  // the live defect. If it ever goes red the FTS route has changed and the
  // ≤2-char test above is no longer the only cache-path guard.
  it('would have found the undone page anyway once the query is long enough (FTS, not the cache)', async () => {
    stubMultiSelectInvoke({
      batch_resolve: () => [],
      list_all_pages_in_space: () => [
        pageRow('P_ROOT', 'Root Page'),
        pageRow('P_STAYS', 'Stays Page'),
      ],
      delete_blocks_by_ids: () => ({
        deleted_count: 1,
        affected_page_ids: ['P_ROOT'],
        deleted_at: 1,
        op_refs: [],
      }),
      get_block: (args) => makeBlockRow({ id: args['blockId'] as string, block_type: 'page' }),
      // The backend still knows the page: the undo restored the row, which is
      // exactly why this path cannot see the cache bug.
      search_blocks: () => ({
        items: [makeBlockRow({ id: 'P_ROOT', block_type: 'page', content: 'Root Page' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      list_page_aliases_by_prefix: () => [],
    })
    useUndoStore.setState({
      ...useUndoStore.getState(),
      undo: vi.fn().mockResolvedValue({ reversed_op_type: 'delete_block' }),
    })

    const { result: resolveResult } = renderHook(() => useBlockResolve())
    await resolveResult.current.searchPages('')

    pageStore.setState({
      blocks: [makeBlock({ id: 'P_ROOT', block_type: 'page', depth: 0 })],
    })
    const params = makeDefaultParams({ selectedBlockIds: ['P_ROOT'] })
    const { result } = renderHook(() => useBlockMultiSelect(params), { wrapper })
    await act(async () => {
      await result.current.handleBatchDelete()
    })
    await act(async () => {
      await performPageUndo('PAGE_1')
    })

    const afterUndo = await resolveResult.current.searchPages('Root')
    expect(afterUndo.filter((i) => !i.isCreate).map((i) => i.id)).toContain('P_ROOT')
  })
})
