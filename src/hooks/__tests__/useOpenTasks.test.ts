import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import { DEBOUNCE_MS, recordGraphStructureChange } from '@/lib/graph-structure-events'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { loadTemplatePageIds } from '@/lib/template-utils'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// The template pages are read by the same command; these tests queue the answers of the tasks.
vi.mock('@/lib/template-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/template-utils')>()),
  loadTemplatePageIds: vi.fn(async () => new Set()),
}))

const page = (id: string, next: string | null = null) => ({
  items: [makeBlockRow({ id, page_id: 'PAGE', todo_state: 'TODO' })],
  next_cursor: next,
  has_more: next !== null,
  total_count: null,
})

interface Answer {
  resolve: (value: ReturnType<typeof page>) => void
  reject: (error: Error) => void
}

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  useResolveStore.setState({ cache: new Map(), version: 0 })
})

describe('useOpenTasks', () => {
  it('reads every page of open tasks and the names they show', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: (args) =>
          (args['request'] as { cursor: string | null }).cursor === null
            ? page('T1', 'NEXT')
            : page('T2'),
        batch_resolve: () => [{ id: 'PAGE', title: 'Errands', block_type: 'page', deleted: false }],
      }),
    )
    const { result } = renderHook(() => useOpenTasks(true))

    await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['T1', 'T2']))
    expect(result.current.titles.get('PAGE')).toBe('Errands')
    await waitFor(() => expect(result.current.loading).toBe(false))
  })

  it('lists the tasks to do and the ones being done that have a text', async () => {
    const rows = [
      makeBlockRow({ id: 'TODO', todo_state: 'TODO', content: 'a' }),
      makeBlockRow({ id: 'DOING', todo_state: 'DOING', content: 'b' }),
      makeBlockRow({ id: 'DONE', todo_state: 'DONE', content: 'c' }),
      makeBlockRow({ id: 'EMPTY', todo_state: 'TODO', content: '' }),
    ]
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: (args) => {
          const { key, valueTextIn, contentNonEmpty } = args['request'] as {
            key: string
            valueTextIn: string[]
            contentNonEmpty: boolean
          }
          if (key !== 'todo_state') return { ...page('T1'), items: [] }
          return {
            ...page('T1'),
            items: rows.filter(
              (row) =>
                valueTextIn.includes(row.todo_state ?? '') &&
                (!contentNonEmpty || row.content !== ''),
            ),
          }
        },
        batch_resolve: () => [],
      }),
    )
    const { result } = renderHook(() => useOpenTasks(true))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.tasks.map((task) => task.id)).toEqual(['TODO', 'DOING'])
  })

  it('leaves out the tasks of template pages', async () => {
    vi.mocked(loadTemplatePageIds).mockResolvedValueOnce(new Set(['TEMPLATE']))
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: () => ({
          ...page('T1'),
          items: [
            makeBlockRow({ id: 'T1', page_id: 'TEMPLATE', todo_state: 'TODO' }),
            makeBlockRow({ id: 'T2', page_id: 'PAGE', todo_state: 'TODO' }),
          ],
        }),
        batch_resolve: () => [],
      }),
    )
    const { result } = renderHook(() => useOpenTasks(true))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.tasks.map((task) => task.id)).toEqual(['T2'])
    expect(loadTemplatePageIds).toHaveBeenCalledExactlyOnceWith('SPACE_1')
  })

  it('reads nothing while disabled, and lists nothing once disabled again', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({ query_by_property: () => page('T1'), batch_resolve: () => [] }),
    )
    const { result, rerender } = renderHook(({ on }) => useOpenTasks(on), {
      initialProps: { on: false },
    })
    expect(vi.mocked(invoke)).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({ tasks: [], loading: false })

    rerender({ on: true })
    await waitFor(() => expect(result.current.tasks).toHaveLength(1))
    rerender({ on: false })
    expect(result.current.tasks).toEqual([])
  })

  it("shows none of the last space's tasks while the next space's are read", async () => {
    let answer: (value: ReturnType<typeof page>) => void = () => {}
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: (args) =>
          (args['scope'] as { space_id: string }).space_id === 'SPACE_1'
            ? page('ONE')
            : new Promise((resolve) => {
                answer = resolve
              }),
        batch_resolve: () => [],
      }),
    )
    const { result } = renderHook(() => useOpenTasks(true))
    await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['ONE']))

    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_2' })
    })
    expect(result.current.tasks).toEqual([])

    await act(async () => answer(page('TWO')))
    await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['TWO']))
  })

  it.each([
    ['ends', (first: Answer) => first.resolve(page('OLD', 'NEXT'))],
    ['fails', (first: Answer) => first.reject(new Error('late'))],
  ])(
    'reads again when a property changes, and keeps that answer when the first read %s last',
    async (_, endFirst) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      const answers: Answer[] = []
      vi.mocked(invoke).mockImplementation(
        mockInvokeCommands({
          query_by_property: () =>
            new Promise((resolve, reject) => answers.push({ resolve, reject })),
          batch_resolve: () => [],
        }),
      )
      const { result } = renderHook(() => useOpenTasks(true))
      await waitFor(() => expect(answers).toHaveLength(1))
      act(() => recordBlockPropertyChange())
      await waitFor(() => expect(answers).toHaveLength(2))

      await act(async () => answers[1]?.resolve(page('NEW')))
      await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['NEW']))
      await act(async () => {
        if (answers[0]) endFirst(answers[0])
      })
      expect(result.current.tasks.map((task) => task.id)).toEqual(['NEW'])
      expect(result.current.failed).toBe(false)
      // Nor is the rest of the read that no longer counts asked for.
      expect(answers).toHaveLength(2)
      warn.mockRestore()
    },
  )

  it("reads again when a task's text changes, and shows the last answer meanwhile", async () => {
    const answers: Answer[] = []
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: () =>
          new Promise((resolve, reject) => answers.push({ resolve, reject })),
        batch_resolve: () => [],
      }),
    )
    const { result } = renderHook(() => useOpenTasks(true))
    await act(async () => answers[0]?.resolve(page('OLD')))
    await waitFor(() => expect(result.current.tasks).toHaveLength(1))

    // A saved text reports a change of structure, not of a property.
    act(() => recordGraphStructureChange())
    await waitFor(() => expect(answers).toHaveLength(2), { timeout: DEBOUNCE_MS * 10 })
    expect(result.current.tasks.map((task) => task.id)).toEqual(['OLD'])
    expect(result.current.loading).toBe(false)
    await act(async () => answers[1]?.resolve(page('NEW')))
    await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['NEW']))
  })

  it('waits for nothing while no space is chosen', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    const { result } = renderHook(() => useOpenTasks(true))
    await act(async () => {})
    expect(vi.mocked(invoke)).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({ tasks: [], loading: false, failed: false })
  })

  it('is not loading once disabled in the middle of a read', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({ query_by_property: () => new Promise(() => {}) }),
    )
    const { result, rerender } = renderHook(({ on }) => useOpenTasks(on), {
      initialProps: { on: true },
    })
    await waitFor(() => expect(result.current.loading).toBe(true))
    rerender({ on: false })
    expect(result.current.loading).toBe(false)
  })

  it('says that a read failed, until the next one', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(notify, 'error')
    let fails = true
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: () => (fails ? Promise.reject(new Error('no')) : page('T1')),
        batch_resolve: () => [],
      }),
    )
    const { result, rerender } = renderHook(({ on }) => useOpenTasks(on), {
      initialProps: { on: true },
    })
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current).toMatchObject({ tasks: [], loading: false })
    expect(error).toHaveBeenCalledExactlyOnceWith('Failed to load agenda', {
      id: 'due-panel-load-failed',
    })
    rerender({ on: false })
    expect(result.current.failed).toBe(false)

    fails = false
    rerender({ on: true })
    await waitFor(() => expect(result.current.tasks).toHaveLength(1))
    expect(result.current.failed).toBe(false)

    fails = true
    act(() => recordBlockPropertyChange())
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.tasks).toEqual([])
    warn.mockRestore()
    error.mockRestore()
  })
})
