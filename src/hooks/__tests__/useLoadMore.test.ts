/** *Load more* pressed while an edit has the rows read again, in each list that does. */

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const { run } = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      batchResolve: async () => ({ status: 'ok', data: [] }),
      runAdvancedQuery: async (request: { cursor: string | null }) => ({
        status: 'ok',
        data: await run(request),
      }),
    },
  }
})

import { useTaggedRows } from '@/components/pages/use-tagged-rows'
import { useAdvancedQuery } from '@/hooks/useAdvancedQuery'
import { useQueryExecution } from '@/hooks/useQueryExecution'
import { encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

const PAGES = { kind: 'page' } as const
const TASKS = encodeInlineQueryPayload({
  filter: { type: 'Leaf', primitive: { type: 'BlockType', values: ['page'], exclude: false } },
  table: true,
})

function useViewRows() {
  const { results, handleLoadMore } = useAdvancedQuery({ filters: [] })
  return { rows: results, loadMore: handleLoadMore }
}

function useBlockRows() {
  const { results, handleLoadMore } = useQueryExecution({ expression: TASKS })
  return { rows: results, loadMore: handleLoadMore }
}

function useTagRows() {
  const { rows, loadMore } = useTaggedRows('TAG', PAGES)
  return { rows, loadMore }
}

beforeEach(() => {
  run.mockReset()
  queryClient.clear()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
})

it.each([
  ['an advanced query', useViewRows],
  ['a query block', useBlockRows],
  ["a tag's rows", useTagRows],
])('%s keeps the edit and the press', async (_name, useList) => {
  let state = 'TODO'
  let reading = Promise.resolve()
  run.mockImplementation(async ({ cursor }: { cursor: string | null }) => {
    const read = { id: cursor ?? 'FIRST', content: '', todo_state: state, page_id: null }
    await reading
    return { rows: [read], nextCursor: cursor ? null : 'SECOND', hasMore: !cursor, totalCount: 2 }
  })
  const { result } = renderHook(useList)
  await waitFor(() => expect(result.current.rows).toHaveLength(1))

  state = 'DONE'
  let done = () => {}
  reading = new Promise((resolve) => {
    done = resolve
  })
  act(() => void queryClient.invalidateQueries())
  await waitFor(() => expect(queryClient.isFetching()).toBe(1))
  act(() => {
    result.current.loadMore()
    result.current.loadMore()
  })
  await act(async () => done())

  await waitFor(() => expect(result.current.rows).toHaveLength(2))
  expect(result.current.rows.map((row) => row.todo_state)).toEqual(['DONE', 'DONE'])
  expect(run.mock.calls.filter(([{ cursor }]) => cursor === 'SECOND')).toHaveLength(1)
})
