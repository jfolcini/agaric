/**
 * The headings of a query block's table write its sort and its columns into the
 * block, and the query asks the engine for the sort. What order comes back is the engine's, which
 * the mock does not have: `e2e/query-table-columns.spec.ts` shows it.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { answerInvokeFromMock, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { QueryResult } from '@/components/query/QueryResult'
import type { PropertyRow, SortKey } from '@/lib/bindings'
import { decodeInlineQueryPayload, encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  useSpaceStore.setState({ currentSpaceId: SEED_IDS.SPACE_PERSONAL })
  await answerInvokeFromMock(mockedInvoke)
})

let saved = ''

/** A block that holds `initial`, whose write changes it. */
function Block({ initial }: { initial: string }): React.ReactElement {
  const [expression, setExpression] = useState(initial)
  return (
    <QueryResult
      expression={expression}
      blockId="B1"
      onSave={async (next) => {
        saved = next
        setExpression(next)
        return true
      }}
    />
  )
}

/** The sort the engine was last asked for. */
function askedSort(): SortKey[] | undefined {
  const call = mockedInvoke.mock.calls.findLast(([cmd]) => cmd === 'run_advanced_query')
  return (call?.[1] as { request: { sort?: SortKey[] } } | undefined)?.request.sort
}

it('sorts a text query by the columns pressed, and turns off again', async () => {
  const user = userEvent.setup()
  const { container } = render(<Block initial="tag:#work table:true" />)
  const state = await screen.findByRole('button', { name: 'Sort by State' })
  expect(askedSort()).toBeUndefined()

  await user.click(state)
  expect(saved).toBe('tag:#work table:true sort:todo_state')
  await waitFor(() =>
    expect(askedSort()).toEqual([{ source: { type: 'Column', name: 'taskState' }, desc: false }]),
  )
  // The table stood throughout, so the heading is the same one and keeps the focus.
  expect(state).toBeInTheDocument()
  expect(state).toHaveFocus()
  expect(state.closest('th')).toHaveAttribute('aria-sort', 'ascending')

  await user.keyboard('{Enter}')
  expect(saved).toBe('tag:#work table:true sort:todo_state:desc')
  await user.keyboard('{Shift>}')
  await user.click(screen.getByRole('button', { name: 'Sort by Content' }))
  await user.keyboard('{/Shift}')
  expect(saved).toBe('tag:#work table:true sort:todo_state:desc,content')
  expect(screen.getByRole('button', { name: 'Sort by State, 1 of 2' })).toHaveTextContent('State1')
  expect(screen.getByRole('button', { name: 'Sort by Content, 2 of 2' })).toBeInTheDocument()
  await waitFor(() => expect(askedSort()).toHaveLength(2))
  expect(await axe(container)).toHaveNoViolations()

  await user.click(screen.getByRole('button', { name: 'Sort by State, 1 of 2' }))
  await user.click(screen.getByRole('button', { name: 'Sort by State' }))
  await user.click(screen.getByRole('button', { name: 'Sort by State' }))
  expect(saved).toBe('tag:#work table:true')
  // The sort is the table's, not one of the conditions in the block's header.
  expect(screen.queryByText(/^sort:/)).not.toBeInTheDocument()
})

it('keeps the sort of a structured query in its payload, beside its columns', async () => {
  const user = userEvent.setup()
  const filter = {
    type: 'Leaf' as const,
    primitive: { type: 'TagOrRef' as const, tag: SEED_IDS.TAG_WORK },
  }
  render(<Block initial={encodeInlineQueryPayload({ filter, table: true, columns: ['effort'] })} />)
  await user.click(await screen.findByRole('button', { name: 'Sort by Effort' }))

  const sort = [{ source: { type: 'Property', key: 'effort' }, desc: false }]
  expect(decodeInlineQueryPayload(saved)).toEqual({
    filter,
    table: true,
    columns: ['effort'],
    sort,
  })
  await waitFor(() => expect(askedSort()).toEqual(sort))
})

it('writes a moved and a hidden column into the block', async () => {
  const user = userEvent.setup()
  render(<Block initial="tag:#work table:true columns:todo_state,priority,due_date" />)
  await user.click(await screen.findByRole('button', { name: 'Options for Priority' }))
  await user.click(screen.getByRole('button', { name: 'Move left' }))
  expect(saved).toBe('tag:#work table:true columns:priority,todo_state,due_date')
  await user.click(screen.getByRole('button', { name: 'Options for State' }))
  await user.click(screen.getByRole('button', { name: 'Hide' }))
  expect(saved).toBe('tag:#work table:true columns:priority,due_date')
})

it('takes a hidden column out of the sort with it', async () => {
  const user = userEvent.setup()
  render(<Block initial="tag:#work table:true columns:todo_state,priority sort:priority,content" />)
  await user.click(await screen.findByRole('button', { name: 'Options for Priority' }))
  await user.click(screen.getByRole('button', { name: 'Hide' }))
  expect(saved).toBe('tag:#work table:true columns:todo_state sort:content')
})

it('does not sort an older query the engine cannot run', async () => {
  // The mock's `filtered_blocks_query` has no `!=` on a task field.
  mockedInvoke.mockImplementation(
    mockInvokeCommands(
      {
        filtered_blocks_query: () => ({
          items: [makeBlock({ id: 'B2', content: 'Ship it' })],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }),
      },
      { fallback: async (cmd, args) => await dispatch(cmd, args) },
    ),
  )
  render(<Block initial="property:priority!=1 table:true" />)
  const heading = await screen.findByRole('columnheader', { name: /^Content/ })
  expect(heading).not.toHaveAttribute('aria-sort')
  expect(screen.queryByRole('button', { name: /^Sort by/ })).not.toBeInTheDocument()
})

/** A page that is a book by `author`. */
async function add(title: string, author: string): Promise<string> {
  const id = (await dispatch('create_page_in_space', {
    parentId: null,
    content: title,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })) as string
  for (const [key, value_text] of [
    ['kind', 'book'],
    ['author', author],
  ] as const) {
    await dispatch('set_property', { blockId: id, key, value: { value_text } })
  }
  return id
}

it('keeps a row, and what is typed in it, that the cell edited before took out of the results', async () => {
  const user = userEvent.setup()
  const dune = await add('Dune', 'Frank')
  await add('Emma', 'Jane')
  render(<Block initial="prop:kind=book table:true" />)
  const duneRow = (await screen.findByText('Dune')).closest('tr') as HTMLElement
  await user.click(await within(duneRow).findByRole('button', { name: 'Edit Kind: book' }))
  await user.clear(screen.getByRole('textbox'))
  await user.type(screen.getByRole('textbox'), 'film')
  await user.click(within(duneRow).getByRole('button', { name: 'Edit Author: Frank' }))
  await user.type(screen.getByRole('textbox'), ' H')
  // The write of the first cell is read back while the second is open.
  await waitFor(() => expect(within(duneRow).getByText('film')).toBeInTheDocument())
  await user.type(screen.getByRole('textbox'), 'erbert{Enter}')
  await waitFor(() => expect(screen.queryByText('Dune')).not.toBeInTheDocument())
  const stored = (await dispatch('get_properties', { blockId: dune })) as PropertyRow[]
  expect(stored.find(({ key }) => key === 'author')?.value_text).toBe('Frank Herbert')
  expect(screen.getByRole('button', { name: 'Edit Author: Jane' })).toBeInTheDocument()
})

it('shows a row that came while a cell was edited with its properties', async () => {
  const user = userEvent.setup()
  await add('Persuasion', 'Austen')
  await add('Emma', 'Jane')
  render(<Block initial="prop:kind=book table:true" />)
  const first = (await screen.findByText('Persuasion')).closest('tr') as HTMLElement
  await user.click(await within(first).findByRole('button', { name: 'Edit Author: Austen' }))
  await add('Ubik', 'Dick')
  await user.type(screen.getByRole('textbox'), 'X')
  // Read before the press, so a table that let go of its rows during it would show the row.
  await act(() => queryClient.refetchQueries({ queryKey: ['queryExecution'] }))
  const next = screen.getByRole('button', { name: 'Edit Author: Jane' })
  await user.pointer({ keys: '[MouseLeft>]', target: next })
  expect(screen.queryByText('Ubik')).not.toBeInTheDocument()
  await user.pointer({ keys: '[/MouseLeft]', target: next })
  await within(first).findByRole('button', { name: 'Edit Author: AustenX' })
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  expect(screen.queryByText('Ubik')).not.toBeInTheDocument()

  await user.keyboard('{Escape}')
  expect(screen.getByText('Ubik')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Edit Author: Dick' })).toBeInTheDocument()
})

it('lets go of its rows once a press outside its cells is over', async () => {
  const user = userEvent.setup()
  await add('Emma', 'Jane')
  render(<Block initial="prop:kind=book table:true" />)
  await user.click(await screen.findByRole('button', { name: 'Edit Author: Jane' }))
  await add('Ubik', 'Dick')
  await act(() => queryClient.refetchQueries({ queryKey: ['queryExecution'] }))
  await user.pointer({ keys: '[MouseLeft>]', target: document.body })
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(screen.queryByText('Ubik')).not.toBeInTheDocument()
  await user.pointer({ keys: '[/MouseLeft]', target: document.body })
  expect(await screen.findByText('Ubik')).toBeInTheDocument()
})

it('lets go of its rows on a right press, whose release a context menu can take', async () => {
  const user = userEvent.setup()
  await add('Emma', 'Jane')
  render(<Block initial="prop:kind=book table:true" />)
  await user.click(await screen.findByRole('button', { name: 'Edit Author: Jane' }))
  await add('Ubik', 'Dick')
  await act(() => queryClient.refetchQueries({ queryKey: ['queryExecution'] }))
  await user.pointer({ keys: '[MouseRight>]', target: document.body })
  expect(await screen.findByText('Ubik')).toBeInTheDocument()
})
