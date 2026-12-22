import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const page = (id: string, next: string | null = null) => ({
  items: [makeBlockRow({ id, page_id: 'PAGE', todo_state: 'TODO' })],
  next_cursor: next,
  has_more: next !== null,
  total_count: null,
})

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
})
