import { describe, expect, it } from 'vitest'

import type { SortKey } from '@/lib/bindings'
import {
  parseSortWord,
  pressHeading,
  readSortKeys,
  sortPlace,
  sortWord,
  withoutKeys,
} from '@/lib/column-sort'

const by = (key: string, desc = false): SortKey => ({ source: { type: 'Property', key }, desc })
const title = (desc = false): SortKey => ({ source: { type: 'Column', name: 'content' }, desc })

describe('pressHeading', () => {
  it('sorts up, then down, then not at all', () => {
    const up = pressHeading([], 'prop:rating', false)
    expect(up).toEqual([by('rating')])
    const down = pressHeading(up, 'prop:rating', false)
    expect(down).toEqual([by('rating', true)])
    expect(pressHeading(down, 'prop:rating', false)).toEqual([])
  })

  it('adds a column under the others, and turns or drops only that one', () => {
    const one = pressHeading([by('rating', true)], 'content', true)
    expect(one).toEqual([by('rating', true), title()])
    const two = pressHeading(one, 'content', true)
    expect(two).toEqual([by('rating', true), title(true)])
    expect(pressHeading(two, 'content', true)).toEqual([by('rating', true)])
    expect(pressHeading(two, 'prop:rating', true)).toEqual([title(true)])
  })

  it('sorts by one column alone again on a plain press', () => {
    expect(pressHeading([by('rating', true), title()], 'content', false)).toEqual([title()])
    expect(pressHeading([title()], 'due_date', false)).toEqual([
      { source: { type: 'Column', name: 'dueDate' }, desc: false },
    ])
  })
})

it('finds a column by its own name, not by a property called the same', () => {
  const sort: SortKey[] = [by('priority'), { source: { type: 'Relevance' } }, title()]
  expect(sortPlace(sort, 'priority')).toBe(-1)
  expect(sortPlace(sort, 'prop:priority')).toBe(0)
  expect(sortPlace(sort, 'content')).toBe(2)
})

it('says each column in a word, and reads it back', () => {
  const sort: SortKey[] = [
    by('rating', true),
    by('content'),
    title(true),
    { source: { type: 'Column', name: 'taskState' }, desc: false },
  ]
  expect(sortWord(sort)).toBe('rating:desc,prop:content,content:desc,todo_state')
  expect(parseSortWord(sortWord(sort))).toEqual(sort)
  expect(parseSortWord('')).toEqual([])
  // No heading stands for these, so no word does.
  expect(sortWord([{ source: { type: 'Relevance' } }])).toBe('')
})

it('reads only what the engine reads', () => {
  const sort = [by('rating', true), title(), { source: { type: 'Relevance' } }]
  expect(readSortKeys(sort)).toEqual(sort)
  for (const bad of [
    undefined,
    'rating',
    [null],
    [{ desc: true }],
    [{ source: { type: 'Property' } }],
    [{ source: { type: 'Column', name: 3 } }],
    [{ source: { type: 'Property', key: 'rating' }, desc: 'yes' }],
  ]) {
    expect(readSortKeys(bad)).toEqual([])
  }
})

describe('withoutKeys', () => {
  it('takes a property named content for the property, not for the text of the block', () => {
    const text: SortKey = { source: { type: 'Column', name: 'content' }, desc: false }
    const property: SortKey = { source: { type: 'Property', key: 'content' }, desc: false }
    const due: SortKey = { source: { type: 'Column', name: 'dueDate' }, desc: true }
    expect(withoutKeys([text, property, due], ['content', 'due_date'])).toEqual([text])
  })
})
