/** Tests for DayDone. How it stands in a week's column: `WeeklyView.test.tsx`. */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { DayDone } from '@/components/journal/DayDone'
import type { QueryByPropertyRequest } from '@/lib/bindings'
import { logger } from '@/lib/logger'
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

  it('is not there when the tasks cannot be read, which is logged', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
    vi.mocked(invoke).mockRejectedValue(new Error('locked'))
    const { container } = render(<DayDone dateStr="2025-01-14" pageId={null} />)
    await waitFor(() => expect(error).toHaveBeenCalled())
    await act(async () => {})
    expect(container).toBeEmptyDOMElement()
    error.mockRestore()
  })
})
