/** Tests for DayDone. How it stands in a week's column: `WeeklyView.test.tsx`. */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { DayDone } from '@/components/journal/DayDone'
import { pressRow, releaseRows } from '@/hooks/pressed-rows'
import type { QueryByPropertyRequest } from '@/lib/bindings'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

const requests = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === 'query_by_property')
    .map(([, args]) => (args as { request: QueryByPropertyRequest }).request)

describe('DayDone', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSpaceStore.setState({ currentSpaceId: 'SPACE' })
  })

  it('counts every task finished on the day, and lists them when opened', async () => {
    const user = userEvent.setup()
    const page = (id: string, next_cursor: string | null) => ({
      items: [makeBlockRow({ id, content: `Did ${id}`, todo_state: 'DONE' })],
      next_cursor,
      has_more: next_cursor !== null,
      total_count: null,
    })
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: (args) =>
          (args['request'] as QueryByPropertyRequest).cursor === null
            ? page('A', 'NEXT')
            : page('B', null),
        batch_resolve: () => [],
      }),
    )
    const { container } = render(<DayDone dateStr="2025-01-14" pageId={null} />)
    const fold = await screen.findByRole('button', { name: 'Completed 2' })
    expect(requests()).toEqual([
      expect.objectContaining({ key: 'completed_at', valueDate: '2025-01-14', cursor: null }),
      expect.objectContaining({ key: 'completed_at', valueDate: '2025-01-14', cursor: 'NEXT' }),
    ])
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    await user.click(fold)
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('reads a finished task’s new text in place', async () => {
    const user = userEvent.setup()
    let content = 'Did it'
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: () => ({
          items: [makeBlockRow({ id: 'A', content, todo_state: 'DONE' })],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }),
        batch_resolve: () => [],
      }),
    )
    render(<DayDone dateStr="2025-01-15" pageId={null} />)
    await user.click(await screen.findByRole('button', { name: 'Completed 1' }))
    content = 'Did all of it'
    act(() => recordGraphStructureChange())
    expect(await screen.findByText('Did all of it')).toBeInTheDocument()
  })

  it('keeps a task just opened again in its place until the hold ends', async () => {
    const user = userEvent.setup()
    let done = ['A', 'B']
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: () => ({
          items: done.map((id) => makeBlockRow({ id, content: `Did ${id}`, todo_state: 'DONE' })),
          next_cursor: null,
          has_more: false,
          total_count: null,
        }),
        get_block: () => makeBlockRow({ id: 'A', todo_state: 'TODO' }),
        batch_resolve: () => [],
      }),
    )
    render(<DayDone dateStr="2025-01-16" pageId={null} />)
    await user.click(await screen.findByRole('button', { name: 'Completed 2' }))
    const rows = () => screen.getAllByRole('listitem').map((row) => row.textContent)
    const before = requests().length
    await act(async () => {
      done = ['B']
      await pressRow('A', { todo_state: 'TODO' }, async () => true)
      recordBlockPropertyChange()
    })
    await waitFor(() => expect(requests().length).toBeGreaterThan(before))
    await act(async () => {})
    expect(rows()).toEqual([expect.stringContaining('Did A'), expect.stringContaining('Did B')])
    act(() => releaseRows())
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Did B')]))
  })

  it('is not there when the tasks cannot be read', async () => {
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        query_by_property: () => {
          throw new Error('locked')
        },
      }),
    )
    const { container } = render(<DayDone dateStr="2025-01-14" pageId={null} />)
    await waitFor(() =>
      expect(
        queryClient.getQueryCache().find({ queryKey: ['dayDone'], exact: false })?.state.status,
      ).toBe('error'),
    )
    expect(container).toBeEmptyDOMElement()
  })
})
