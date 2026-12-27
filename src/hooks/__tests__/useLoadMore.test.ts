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

interface Answer {
  failed?: boolean
  last?: boolean
}

/** A query block over the first of many pages; `answer` lets the next read end. */
async function firstPage() {
  const waiting: ((answer: Answer) => void)[] = []
  let held = false
  run.mockImplementation(async ({ cursor }: { cursor?: string }) => {
    const { failed = false, last = false } = held
      ? await new Promise<Answer>((resolve) => waiting.push(resolve))
      : {}
    if (failed) throw new Error('busy')
    const row = { id: cursor ?? 'FIRST', content: '', page_id: null }
    return { rows: [row], nextCursor: last ? null : cursor ? 'THIRD' : 'SECOND', hasMore: !last }
  })
  const { result } = renderHook(useBlockRows)
  await waitFor(() => expect(result.current.rows).toHaveLength(1))
  held = true
  return {
    result,
    answer: async (answer: Answer = {}) => {
      await waitFor(() => expect(waiting).toHaveLength(1))
      await act(async () => waiting.pop()?.(answer))
    },
  }
}

const pagesRead = () => run.mock.calls.map(([{ cursor }]) => cursor ?? 'FIRST')

it('keeps a press made before the read under way shows', async () => {
  const { result, answer } = await firstPage()
  act(() => {
    void queryClient.invalidateQueries()
    result.current.loadMore()
  })
  await answer()
  await answer()
  await waitFor(() => expect(result.current.rows).toHaveLength(2))
  expect(pagesRead()).toEqual(['FIRST', 'FIRST', 'SECOND'])
})

it('keeps a press when another read starts as the one under way ends', async () => {
  const { result, answer } = await firstPage()
  act(() => void queryClient.invalidateQueries())
  await waitFor(() => expect(queryClient.isFetching()).toBe(1))
  act(() => result.current.loadMore())
  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    stop()
    void queryClient.invalidateQueries()
  })
  await answer()
  await answer()
  await answer()
  await waitFor(() => expect(result.current.rows).toHaveLength(2))
  expect(pagesRead()).toEqual(['FIRST', 'FIRST', 'FIRST', 'SECOND'])
})

it('keeps a press when the read under way fails', async () => {
  const { result, answer } = await firstPage()
  act(() => {
    void queryClient.invalidateQueries()
    result.current.loadMore()
  })
  await answer({ failed: true })
  await answer()
  await waitFor(() => expect(result.current.rows).toHaveLength(2))
})

it.each([
  ['the next page fails', { failed: true }, 'SECOND'],
  ['the read under way finds the last page', { last: true }, 'FIRST'],
])('asks no more when %s', async (_name, end, read) => {
  const { result, answer } = await firstPage()
  act(() => {
    if (read === 'FIRST') void queryClient.invalidateQueries()
    result.current.loadMore()
  })
  await answer(end)
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  expect(result.current.rows).toHaveLength(1)
  expect(pagesRead()).toEqual(['FIRST', read])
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
