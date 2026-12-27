/**
 * A day operand reads each stored value by its form on the References
 * panel's property leaf, `filtered_blocks_query` and `query_by_property`, as
 * the backend's `LocalDay::test` does: a datetime against the device's local
 * day, a date as written. The instants are noon in the host's zone: no one
 * UTC instant is on the same local day in every zone.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { localPartsToDatetime } from '@/lib/datetime-value'
import { clearMock, id, setSpace } from '@/lib/tauri-mock/__tests__/mock-store-helpers'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, makeBlock, properties, propertyDefs } from '@/lib/tauri-mock/seed'

const NOON_14 = localPartsToDatetime('2026-11-14', '12:00')
const NOON_20 = localPartsToDatetime('2026-11-20', '12:00')
const SPACE = id('SPACE')
const PAGE = id('PAGE')
const TARGET = id('TARGET')
const INSTANT = id('INSTANT') // when NOON_14
const DAY = id('DAY') // when 2026-11-14, as a date key holds it
const LISTED = id('LISTED') // when [NOON_14]
const LATER = id('LATER') // when NOON_20
const NONE = id('NONE') // no when

function hold(blockId: string, fields: Record<string, unknown>): void {
  const empty = { value_text: null, value_num: null, value_date: null, value_ref: null }
  properties.set(
    blockId,
    new Map([['when', { key: 'when', ...empty, value_bool: null, ...fields }]]),
  )
}

beforeEach(() => {
  clearMock()
  for (const page of [PAGE, TARGET]) {
    blocks.set(page, makeBlock(page, 'page', page === PAGE ? 'Notes' : 'Target', null, 1))
    setSpace(page, SPACE)
  }
  for (const [i, blockId] of [INSTANT, DAY, LISTED, LATER, NONE].entries()) {
    blocks.set(blockId, makeBlock(blockId, 'content', `on [[${TARGET}]]`, PAGE, i + 1))
  }
  hold(INSTANT, { value_date: NOON_14 })
  hold(DAY, { value_date: '2026-11-14' })
  hold(LISTED, { value_list: [NOON_14] })
  hold(LATER, { value_date: NOON_20 })
})

const sorted = (ids: string[]) => ids.toSorted()

describe('the References panel’s date leaf on a day', () => {
  function matching(op: string, type = 'PropertyDate'): string[] {
    const res = dispatch('list_backlinks_grouped', {
      blockId: TARGET,
      filters: [{ type, key: 'when', op, value: '2026-11-14' }],
      limit: 50,
      scope: { kind: 'active', space_id: SPACE },
    }) as { groups: Array<{ blocks: Array<Record<string, unknown>> }> }
    return sorted(res.groups.flatMap((g) => g.blocks.map((b) => b['id'] as string)))
  }

  it('reads each row by its form, and Neq needs the key and no item on the day', () => {
    expect(matching('Eq')).toEqual(sorted([INSTANT, DAY, LISTED]))
    expect(matching('Neq')).toEqual([LATER])
    expect(matching('Lt')).toEqual([])
    expect(matching('Lte')).toEqual(sorted([INSTANT, DAY, LISTED]))
    expect(matching('Gt')).toEqual([LATER])
    expect(matching('Gte')).toEqual(sorted([INSTANT, DAY, LISTED, LATER]))
  })

  it('a text leaf reads the day as a text', () => {
    hold(LATER, { value_text: '2026-11-14' })
    expect(matching('Eq', 'PropertyText')).toEqual([LATER])
  })
})

describe('query_by_property on a day', () => {
  function matching(fields: Record<string, unknown>): string[] {
    const res = dispatch('query_by_property', {
      request: { key: 'when', valueText: null, valueDate: null, ...fields },
      scope: { kind: 'active', space_id: SPACE },
    }) as { items: Array<Record<string, unknown>> }
    return sorted(res.items.map((b) => b['id'] as string))
  }
  const on = (operator: string) => matching({ valueDate: '2026-11-14', operator })

  it('reads each scalar by its form; a list holds no value_date, which `neq` takes', () => {
    expect(on('eq')).toEqual(sorted([INSTANT, DAY]))
    expect(on('neq')).toEqual(sorted([LISTED, LATER]))
    expect(on('lt')).toEqual([])
    expect(on('lte')).toEqual(sorted([INSTANT, DAY]))
    expect(on('gt')).toEqual([LATER])
    expect(on('gte')).toEqual(sorted([INSTANT, DAY, LATER]))
    expect(matching({ valueDateRange: ['2026-11-14', '2026-11-15'] })).toEqual(
      sorted([INSTANT, DAY]),
    )
  })
})

describe('filtered_blocks_query on a day', () => {
  it('reads each scalar and each list item by its form', () => {
    const { items } = dispatch('filtered_blocks_query', {
      propertyFilters: [{ key: 'when', valueDate: '2026-11-14' }],
      scope: { kind: 'active', space_id: SPACE },
    }) as { items: Array<Record<string, unknown>> }
    expect(sorted(items.map((b) => b['id'] as string))).toEqual(sorted([INSTANT, DAY, LISTED]))
  })
})

describe('run_advanced_query on a key the space declares a datetime', () => {
  const TEXT_DAY = id('TEXTDAY') // when "2026-11-14", a text the key held before
  const text = (value: string) => ({ type: 'Text', value })
  const date = (value: string) => ({ type: 'Date', value })

  beforeEach(() => {
    propertyDefs.set(SPACE, new Map([['when', { key: 'when', value_type: 'datetime' }]]))
    blocks.set(TEXT_DAY, makeBlock(TEXT_DAY, 'content', 'on the 14th', PAGE, 9))
    hold(TEXT_DAY, { value_text: '2026-11-14' })
  })

  function matching(predicate: Record<string, unknown>): string[] {
    const primitive = { type: 'HasProperty', key: 'when', predicate }
    const { rows } = dispatch('run_advanced_query', {
      request: { spaceId: SPACE, filter: { type: 'Leaf', primitive } },
    }) as { rows: Array<Record<string, unknown>> }
    return sorted(rows.map((b) => b['id'] as string))
  }

  it.each([
    ['a text', text],
    ['a date', date],
  ])('reads a day written as %s as that day, and never as a text', (_, day) => {
    expect(matching({ type: 'Eq', value: day('2026-11-14') })).toEqual(
      sorted([INSTANT, DAY, LISTED]),
    )
    expect(matching({ type: 'Gt', value: day('2026-11-14') })).toEqual([LATER])
    expect(matching({ type: 'Between', from: day('2026-11-15'), to: date('2026-11-20') })).toEqual([
      LATER,
    ])
  })

  it('reads a day and a time as the instant they name', () => {
    expect(matching({ type: 'Eq', value: text('2026-11-20 12:00') })).toEqual([LATER])
    expect(matching({ type: 'Gte', value: text('2026-11-20T12:01') })).toEqual([])
  })

  it('leaves what names no day or time as the text it is', () => {
    expect(matching({ type: 'StartsWith', value: text('2026-11') })).toEqual(
      sorted([TEXT_DAY, LISTED]),
    )
    expect(matching({ type: 'Contains', value: text('2026-11-14') })).toContain(TEXT_DAY)
    // `!` sorts before the `T` of a stored instant.
    expect(
      matching({ type: 'Between', from: text('2026-11-14'), to: text('2026-11-14!') }),
    ).toEqual([TEXT_DAY])
  })
})
