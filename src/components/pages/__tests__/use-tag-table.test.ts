import { expect, it } from 'vitest'

import { readTagTable, shownKeys, withColumns } from '@/components/pages/use-tag-table'

const KEYS = ['author', 'rating', 'finished']
const PLAIN = readTagTable(null)

it('puts the columns in the order chosen, without the hidden', () => {
  expect(shownKeys(KEYS, PLAIN)).toEqual(KEYS)
  const table = withColumns(PLAIN, KEYS, ['finished', 'author'])
  expect(table).toEqual({ ...PLAIN, order: ['finished', 'author'], hidden: ['rating'] })
  expect(shownKeys(KEYS, table)).toEqual(['finished', 'author'])
  expect(withColumns(table, KEYS, null)).toEqual(PLAIN)
})

it('shows a key the tag offers since then after them, and none it offers no more', () => {
  const table = withColumns(PLAIN, KEYS, ['finished', 'author'])
  expect(shownKeys(['author', 'rating', 'isbn'], table)).toEqual(['author', 'isbn'])
})

it('reads the parts it knows, and shows a table it cannot read as if none was set', () => {
  expect(readTagTable('{"order":["b",1,"a"],"hidden":"c","sort":3,"filters":{}}')).toEqual({
    ...PLAIN,
    order: ['b', 'a'],
  })
  expect(readTagTable('not json')).toEqual(PLAIN)
  expect(readTagTable('null')).toEqual(PLAIN)
})
