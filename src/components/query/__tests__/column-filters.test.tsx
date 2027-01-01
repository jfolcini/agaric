/**
 * The filter of a table's heading: what it asks by the kind of the column, the
 * chips it leaves, and what a query block and a tag keep of it. The rows are
 * the mock's own answer to the filter; `e2e/query-table-columns.spec.ts` shows
 * them on the real backend, past one page.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type React from 'react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { answerInvokeFromMock, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { ColumnFilterForm } from '@/components/query/ColumnFilterForm'
import { QueryResult } from '@/components/query/QueryResult'
import type { FilterExpr } from '@/lib/bindings'
import type { ColumnFilter } from '@/lib/column-filter'
import { decodeInlineQueryPayload, encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const SPACE = SEED_IDS.SPACE_PERSONAL

const define = (key: string, valueType: string, options: string[] | null = null) =>
  dispatch('create_property_def', {
    key,
    valueType,
    options: options && JSON.stringify(options),
    spaceId: SPACE,
  })

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  useSpaceStore.setState({ currentSpaceId: SPACE })
  await answerInvokeFromMock(mockedInvoke)
})

const choose = async (user: UserEvent, list: string, option: string) => {
  await user.selectOptions(screen.getByRole('combobox', { name: list }), option)
}

describe('the form', () => {
  const onAdd = vi.fn()
  const show = async (column: string, initial?: ColumnFilter) => {
    const view = render(
      <ColumnFilterForm
        column={column}
        label="Column"
        onAdd={onAdd}
        {...(initial && { initial })}
      />,
    )
    await screen.findByRole('combobox', { name: 'What to ask' })
    return view
  }
  const asks = () => screen.getAllByRole('option').map((option) => option.textContent)

  it.each([
    ['text', ['contains', 'is', 'starts with']],
    ['url', ['contains', 'is', 'starts with']],
    ['number', ['=', '≠', '<', '≤', '>', '≥', 'is between']],
    ['date', ['is on', 'is before', 'is after', 'is between', 'is in']],
    ['datetime', ['is on', 'is before', 'is after', 'is between', 'is in']],
    ['select', ['is any of', 'is none of']],
    ['boolean', ['is checked', 'is not checked']],
    ['ref', ['is', 'is not']],
  ])('offers a %s column what fits it, and whether it has a value', async (type, own) => {
    await define(`a_${type}`, type, type === 'select' ? ['read'] : null)
    const { container } = await show(`a_${type}`)
    expect(await axe(container)).toHaveNoViolations()
    expect(asks()).toEqual([...own, 'has a value', 'is empty'])
  })

  it('takes a text once it is given', async () => {
    const user = userEvent.setup()
    await show('note')
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: 'Value' }), ' river{Enter}')
    expect(onAdd).toHaveBeenCalledWith({ column: 'note', op: 'contains', values: ['river'] })
  })

  it('takes a range from its lower end, by number and not by text', async () => {
    const user = userEvent.setup()
    await define('rating', 'number')
    await show('rating')
    await choose(user, 'What to ask', 'is between')
    await user.type(screen.getByRole('textbox', { name: 'From' }), '10')
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: 'To' }), '9')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(onAdd).toHaveBeenCalledWith({ column: 'rating', op: 'between', values: ['9', '10'] })
  })

  it('opens on the value to type, and on the question where there is none', async () => {
    await define('rating', 'number')
    const { unmount } = await show('rating')
    expect(screen.getByRole('textbox', { name: 'Value' })).toHaveFocus()
    unmount()
    await show('due_date')
    expect(screen.getByRole('combobox', { name: 'What to ask' })).toHaveFocus()
  })

  it('drops from a filter what its property can no longer ask or hold', async () => {
    await define('shelf', 'select', ['read'])
    const { unmount } = await show('shelf', {
      column: 'shelf',
      op: 'any',
      values: ['gone', 'read'],
    })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onAdd).toHaveBeenCalledWith({ column: 'shelf', op: 'any', values: ['read'] })
    unmount()
    await show('note', { column: 'note', op: 'gte', values: ['3'] })
    expect(screen.getByRole('combobox', { name: 'What to ask' })).toHaveDisplayValue('contains')
    expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('')
  })

  it('takes a word for a day', async () => {
    const user = userEvent.setup()
    await show('due_date')
    await choose(user, 'What to ask', 'is in')
    await choose(user, 'Value', 'this week')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(onAdd).toHaveBeenCalledWith({
      column: 'due_date',
      op: 'within',
      values: ['this-week'],
    })
  })

  it('takes any number of options', async () => {
    const user = userEvent.setup()
    await define('shelf', 'select', ['to read', 'reading', 'read'])
    await show('shelf')
    await user.click(screen.getByRole('checkbox', { name: 'reading' }))
    await user.click(screen.getByRole('checkbox', { name: 'read' }))
    await user.click(screen.getByRole('checkbox', { name: 'to read' }))
    await user.click(screen.getByRole('checkbox', { name: 'read' }))
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(onAdd).toHaveBeenCalledWith({
      column: 'shelf',
      op: 'any',
      values: ['reading', 'to read'],
    })
  })
})

describe('a query block', () => {
  let saved = ''
  /** The block's text changes from outside the table, as Ctrl+Z changes it. */
  let write: (expression: string) => void

  function Block({ initial }: { initial: string }): React.ReactElement {
    const [expression, setExpression] = useState(initial)
    write = setExpression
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

  async function createBook(title: string, rating?: number): Promise<void> {
    const id = (await dispatch('create_page_in_space', {
      parentId: null,
      content: title,
      spaceId: SPACE,
    })) as string
    await dispatch('set_property', { blockId: id, key: 'kind', value: { value_text: 'book' } })
    if (rating !== undefined) {
      await dispatch('set_property', {
        blockId: id,
        key: 'rating',
        value: { value_num: rating },
      })
    }
  }

  beforeEach(async () => {
    await define('rating', 'number')
    await createBook('Dune', 5)
    await createBook('Emma', 3)
    await createBook('Middlemarch')
  })

  const addRating = async (user: UserEvent, value: string) => {
    await user.click(await screen.findByRole('button', { name: 'Options for Rating' }))
    await user.click(screen.getByRole('button', { name: 'Filter…' }))
    await choose(user, 'What to ask', '≥')
    await user.type(screen.getByRole('textbox', { name: 'Value' }), value)
    await user.click(screen.getByRole('button', { name: 'Add' }))
  }
  const rows = () => screen.getAllByRole('row').length - 1

  it('keeps the rows a heading asks for, says so in a chip, and takes it back', async () => {
    const user = userEvent.setup()
    const { container } = render(<Block initial="prop:kind=book table:true" />)
    await screen.findByText('Middlemarch')
    expect(rows()).toBe(3)

    await addRating(user, '4')
    expect(saved).toBe('prop:kind=book table:true filters:rating:gte:4')
    await waitFor(() => expect(rows()).toBe(1))
    expect(screen.getByText('Dune')).toBeInTheDocument()
    const chip = screen.getByRole('group', { name: 'Filter: Rating ≥ 4' })
    expect(await axe(container)).toHaveNoViolations()

    await user.click(within(chip).getByRole('button', { name: 'Remove filter Rating ≥ 4' }))
    expect(saved).toBe('prop:kind=book table:true')
    await waitFor(() => expect(rows()).toBe(3))
    // The heading, not the page, has the focus the chip had.
    expect(screen.getByRole('table')).toContainElement(document.activeElement as HTMLElement)
  })

  it('names a priority as the cells do', async () => {
    const user = userEvent.setup()
    render(<Block initial="prop:kind=book table:true columns:priority" />)
    await user.click(await screen.findByRole('button', { name: 'Options for Priority' }))
    await user.click(screen.getByRole('button', { name: 'Filter…' }))
    await user.click(await screen.findByRole('checkbox', { name: 'P1' }))
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(saved).toBe('prop:kind=book table:true columns:priority filters:priority:any:1')
    expect(
      await screen.findByRole('group', { name: 'Filter: Priority is any of P1' }),
    ).toBeInTheDocument()
  })

  it('changes the filter of a chip in the form that made it', async () => {
    const user = userEvent.setup()
    render(<Block initial="prop:kind=book table:true filters:rating:gte:4" />)
    await user.click(await screen.findByRole('button', { name: 'Rating ≥ 4' }))
    expect(await screen.findByRole('combobox', { name: 'What to ask' })).toHaveValue('gte')
    const value = screen.getByRole('textbox', { name: 'Value' })
    expect(value).toHaveValue('4')
    expect(keyReachesWindow(value, { key: 'End', ctrlKey: true })).toBe(false)
    expect(keyReachesWindow(value, CTRL_Q)).toBe(true)
    await user.clear(value)
    await user.type(value, '3')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(saved).toBe('prop:kind=book table:true filters:rating:gte:3')
    await waitFor(() => expect(rows()).toBe(2))
    expect(screen.getByRole('button', { name: 'Rating ≥ 3' })).toHaveFocus()

    act(() => write('prop:kind=book table:true filters:rating:gte:4'))
    await waitFor(() => expect(rows()).toBe(1))
    expect(screen.getByRole('button', { name: 'Rating ≥ 4' })).toHaveFocus()
  })

  it('opens on its rows again after its filter was asked', async () => {
    const user = userEvent.setup()
    await createBook('Dune', 5)
    render(<Block initial="property:kind=book table:true" />)
    const options = await screen.findByRole('button', { name: 'Options for Rating' })
    await user.click(options)
    await user.click(screen.getByRole('button', { name: 'Filter…' }))
    await user.type(screen.getByRole('textbox', { name: 'Value' }), '5{Enter}')
    await user.click(options)
    expect(await screen.findByRole('button', { name: 'Hide' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Filter…' }))
    await user.keyboard('{Escape}')
    await user.click(options)
    expect(await screen.findByRole('button', { name: 'Hide' })).toBeInTheDocument()
  })

  it('keeps its chips and its headings when no row matches', async () => {
    const user = userEvent.setup()
    render(<Block initial="prop:kind=book table:true filters:rating:gte:9" />)
    const remove = await screen.findByRole('button', { name: 'Remove filter Rating ≥ 9' })
    expect(await screen.findByText('No results')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Options for Rating' })).toBeInTheDocument()
    await user.click(remove)
    expect(await screen.findByText('Middlemarch')).toBeInTheDocument()
    expect(saved).toBe('prop:kind=book table:true')
  })

  it('leaves the focus on the heading whose filter no row matches', async () => {
    const user = userEvent.setup()
    render(<Block initial="prop:kind=book table:true" />)
    await screen.findByText('Middlemarch')
    await addRating(user, '9')
    expect(await screen.findByText('No results')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Options for Rating' })).toHaveFocus()
  })

  it('asks again for "today" when the day turns, and for its next page by the same day', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
      now: new Date(2026, 11, 24, 23, 59),
      shouldAdvanceTime: true,
    })
    try {
      render(<Block initial="prop:kind=book table:true filters:due_date:within:today" />)
      await screen.findByText('No results')
      const asked = () =>
        JSON.stringify(
          mockedInvoke.mock.calls.findLast(([cmd]) => cmd === 'run_advanced_query')?.[1],
        )
      expect(asked()).toContain('2026-12-24')
      await act(() => vi.advanceTimersByTimeAsync(2 * 60_000))
      await waitFor(() => expect(asked()).toContain('2026-12-25'))
      expect(asked()).not.toContain('2026-12-24')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps its chips in reach when the query fails, and shows none where they do nothing', async () => {
    const user = userEvent.setup()
    const answer = (stubs: Parameters<typeof mockInvokeCommands>[0]) =>
      mockedInvoke.mockImplementation(
        mockInvokeCommands(stubs, { fallback: async (cmd, args) => await dispatch(cmd, args) }),
      )
    answer({ run_advanced_query: () => Promise.reject(new Error('refused')) })
    const { unmount } = render(<Block initial="prop:kind=book table:true filters:rating:gte:9" />)
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Remove filter Rating ≥ 9' }))
    expect(saved).toBe('prop:kind=book table:true')
    unmount()

    // Older text the engine cannot run, which nothing filters.
    answer({
      filtered_blocks_query: () => ({
        items: [makeBlock({ id: 'B2', content: 'Ship it' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })
    render(<Block initial="property:priority!=1 table:true filters:rating:gte:9" />)
    await screen.findByRole('columnheader', { name: /^Content/ })
    expect(screen.queryByRole('button', { name: /^Remove filter/ })).not.toBeInTheDocument()
  })

  it('keeps the heading of a column asked to be empty', async () => {
    render(<Block initial="prop:kind=book table:true filters:rating:empty" />)
    expect(await screen.findByText('Middlemarch')).toBeInTheDocument()
    expect(rows()).toBe(1)
    expect(screen.getByRole('columnheader', { name: /Rating/ })).toBeInTheDocument()
  })

  it('keeps the filters of a structured query in its payload, beside its own', async () => {
    const user = userEvent.setup()
    const filter: FilterExpr = {
      type: 'Leaf',
      primitive: {
        type: 'HasProperty',
        key: 'kind',
        predicate: { type: 'Eq', value: { type: 'Text', value: 'book' } },
      },
    }
    render(<Block initial={encodeInlineQueryPayload({ filter, table: true })} />)
    await addRating(user, '4')
    expect(decodeInlineQueryPayload(saved)).toEqual({
      filter,
      table: true,
      filters: [{ column: 'rating', op: 'gte', values: ['4'] }],
    })
    await waitFor(() => expect(rows()).toBe(1))
  })
})
