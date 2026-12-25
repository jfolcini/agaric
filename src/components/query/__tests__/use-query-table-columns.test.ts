/** An inline query table's columns: the filled ones, or the ones its query names. */

import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { useQueryTableColumns } from '@/components/query/use-query-table-columns'
import type { BlockRow } from '@/lib/bindings'
import {
  queryMatches,
  readQueryColumns,
  readQueryFilters,
  writeQueryColumns,
} from '@/lib/query-result-columns'

const TABLE = 'type:tag expr:book table:true'

interface Props {
  expression?: string
  results?: BlockRow[]
  /** Block id → its custom properties. */
  props?: Record<string, Record<string, string>>
}

function renderColumns(initial: Props) {
  const onWrite = vi.fn()
  const view = renderHook(
    ({ expression = TABLE, results = [], props = {} }: Props) =>
      useQueryTableColumns({
        chosen: readQueryColumns(expression),
        filters: readQueryFilters(expression),
        matches: queryMatches(expression),
        results,
        customProps: new Map(
          Object.entries(props).map(([id, values]) => [id, new Map(Object.entries(values))]),
        ),
        onChange: (keys) => onWrite(writeQueryColumns(expression, keys)),
      }),
    { initialProps: initial },
  )
  return {
    ...view,
    onWrite,
    headings: () => view.result.current.columns.map((col) => col.label),
    pickable: () => view.result.current.picker.pickable.map((col) => col.label),
  }
}

const plain = makeBlock({ id: 'B1', content: 'Dune' })
const task = makeBlock({ id: 'B2', content: 'Lend it', todo_state: 'TODO', due_date: '2099-01-01' })

describe('useQueryTableColumns', () => {
  it('leaves out the task fields no loaded row holds, and still offers them', () => {
    const { headings, pickable } = renderColumns({ results: [plain] })
    expect(headings()).toEqual(['Content'])
    expect(pickable()).toEqual(['State', 'Priority', 'Due date', 'Scheduled'])
  })

  it('brings a task field back, in its place, when a row that holds it loads', () => {
    const { rerender, headings } = renderColumns({
      results: [plain],
      props: { B1: { author: 'Herbert' } },
    })
    expect(headings()).toEqual(['Content', 'Author'])
    rerender({ results: [plain, task], props: { B1: { author: 'Herbert' } } })
    expect(headings()).toEqual(['Content', 'State', 'Due date', 'Author'])
    const planned = makeBlock({ id: 'B3', priority: '1', scheduled_date: '2099-01-02' })
    rerender({ results: [plain, task, planned], props: { B1: { author: 'Herbert' } } })
    expect(headings()).toEqual(['Content', 'State', 'Priority', 'Due date', 'Scheduled', 'Author'])
  })

  it('names each property once, by key, as the property dialog writes it', () => {
    const { result, headings } = renderColumns({
      results: [plain, task],
      props: { B1: { 'year-read': '2026', author: 'Herbert' }, B2: { author: 'Le Guin' } },
    })
    expect(headings()).toEqual(['Content', 'State', 'Due date', 'Author', 'Year Read'])
    expect(result.current.columns.at(-1)).toEqual({
      key: 'prop:year-read',
      label: 'Year Read',
      propKey: 'year-read',
    })
  })

  it('takes nothing from the values of a row that is not in the table', () => {
    const { headings } = renderColumns({ results: [plain], props: { B9: { author: 'Herbert' } } })
    expect(headings()).toEqual(['Content'])
  })

  it('keeps a column whose last value was removed, until the query changes', () => {
    const { rerender, headings, pickable } = renderColumns({
      results: [plain, task],
      props: { B1: { author: 'Herbert' } },
    })
    const emptied = [plain, { ...task, todo_state: null, due_date: null }]
    rerender({ results: emptied })
    expect(headings()).toEqual(['Content', 'State', 'Due date', 'Author'])
    expect(pickable()).toEqual(['State', 'Priority', 'Due date', 'Scheduled', 'Author'])

    // Also when more columns come than have gone.
    const props = { B1: { genre: 'a', isbn: 'b', pages: 'c', rating: 'd' } }
    rerender({ results: emptied, props })
    expect(headings()).toEqual([
      'Content',
      'State',
      'Due date',
      'Author',
      'Genre',
      'Isbn',
      'Pages',
      'Rating',
    ])

    // A sort asks for the same rows in another order.
    rerender({ expression: `${TABLE} sort:author`, results: emptied })
    expect(headings()).toHaveLength(8)

    rerender({ expression: `${TABLE} type:tag`, results: emptied })
    expect(headings()).toEqual(['Content'])
    expect(pickable()).toEqual(['State', 'Priority', 'Due date', 'Scheduled'])
  })

  it('shows the columns a query names in its order, whether a row holds them or not', () => {
    const { result, headings, pickable } = renderColumns({
      expression: `${TABLE} columns:rating,priority`,
      results: [task],
      props: { B2: { author: 'Le Guin' } },
    })
    expect(headings()).toEqual(['Content', 'Rating', 'Priority'])
    expect(pickable()).toEqual(['State', 'Priority', 'Due date', 'Scheduled', 'Author', 'Rating'])
    expect(result.current.picker.columns.map((col) => col.label)).toEqual(['Rating', 'Priority'])
    expect(result.current.picker.named).toBe(true)
  })

  it('writes a choice into the query, and says a derived table names none', () => {
    const { result, rerender, headings, onWrite } = renderColumns({ results: [task] })
    expect(result.current.picker.named).toBe(false)
    result.current.picker.onChange(['due_date'])
    expect(onWrite).toHaveBeenLastCalledWith(`${TABLE} columns:due_date`)

    // The written query comes back, and the next choice starts from it.
    rerender({ expression: 'type:tag expr:film table:true columns:due_date', results: [task] })
    expect(headings()).toEqual(['Content', 'Due date'])
    result.current.picker.onChange(null)
    expect(onWrite).toHaveBeenLastCalledWith('type:tag expr:film table:true')
  })
})
