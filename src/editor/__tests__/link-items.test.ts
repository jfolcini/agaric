/** What the `[[` popup lists for a query, a page's headings after a `#` included. */

import { describe, expect, it, vi } from 'vitest'

import { linkItems } from '@/editor/extensions/block-link-picker'
import type { PickerItem } from '@/editor/SuggestionList'

const page = (id: string, title: string): PickerItem => ({ id, label: title, title })
const PLANS = page('P1', 'Garden plans')
const GARDEN = page('P2', 'Garden')
const CREATE: PickerItem = { id: '__create__', label: 'x', isCreate: true }

const list = (query: string, pages: PickerItem[], headings: string[]) => {
  const searchHeadings = vi.fn(async (_page: string | undefined, _text: string) =>
    headings.map((label): PickerItem => ({ id: `H-${label}`, label, isBlock: true })),
  )
  const items = vi.fn(async (_query: string) => pages)
  return linkItems({ items, searchHeadings }, query).then((rows) => ({
    ids: rows.map((row) => row.id),
    rows,
    items,
    searchHeadings,
  }))
}

describe('linkItems', () => {
  it('lists pages, and no headings, before a `#`', async () => {
    const { ids, searchHeadings } = await list('Garden', [PLANS, GARDEN], ['Tools'])
    expect(ids).toEqual(['P1', 'P2'])
    expect(searchHeadings).not.toHaveBeenCalled()
  })

  it('lists the headings of the page of that very name, then the page', async () => {
    const got = await list('garden#', [PLANS, GARDEN], ['Tools', 'Beds'])
    expect(got.items).toHaveBeenCalledWith('garden')
    expect(got.searchHeadings).toHaveBeenCalledWith('P2', '')
    expect(got.ids).toEqual(['H-Tools', 'H-Beds', 'P2'])
    expect(got.rows[0]?.breadcrumb).toBe('Garden')
  })

  it('takes the first page found when none has the name yet', async () => {
    const got = await list('Garde#to', [PLANS, GARDEN, CREATE], ['Tools'])
    expect(got.searchHeadings).toHaveBeenCalledWith('P1', 'to')
    expect(got.ids).toEqual(['H-Tools'])
  })

  it('takes no page listed below Create, which only holds the letters', async () => {
    const got = await list('Gdn#to', [CREATE, PLANS], ['Tools'])
    expect(got.searchHeadings).not.toHaveBeenCalled()
    expect(got.ids).toEqual(['__create__', 'P1'])
  })

  it('offers the page alone when no heading holds the text', async () => {
    expect((await list('Garden#zzz', [GARDEN], [])).ids).toEqual(['P2'])
  })

  it('offers to make the page when none is found', async () => {
    const got = await list('Shed#', [CREATE], ['Tools'])
    expect(got.ids).toEqual(['__create__'])
    expect(got.searchHeadings).not.toHaveBeenCalled()
  })

  it('lists the headings of the page being edited for a `#` with no name before it', async () => {
    const got = await list('#to', [GARDEN], ['Tools'])
    expect(got.searchHeadings).toHaveBeenCalledWith(undefined, 'to')
    expect(got.ids).toEqual(['H-Tools'])
  })

  it('looks for pages when the page being edited has no such heading', async () => {
    const got = await list('#to', [CREATE], [])
    expect(got.items).toHaveBeenCalledWith('#to')
    expect(got.ids).toEqual(['__create__'])
  })

  it('keeps a page whose title holds the `#` first', async () => {
    const got = await list('C# notes', [page('P3', 'C# notes'), page('P4', 'C')], [])
    expect(got.ids).toEqual(['P3', 'P4'])
  })
})
