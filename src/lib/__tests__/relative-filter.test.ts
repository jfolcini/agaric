import { describe, expect, it } from 'vitest'

import type { FilterExpr, FilterPrimitive } from '@/lib/bindings'
import { withRelativeRead } from '@/lib/relative-filter'

const TODAY = new Date(2026, 11, 30, 12)
const leaf = (primitive: FilterPrimitive): FilterExpr => ({ type: 'Leaf', primitive })
const due = (date: string): FilterExpr =>
  leaf({ type: 'DueDate', predicate: { type: 'On', date } } as FilterPrimitive)

describe('withRelativeRead', () => {
  it('reads a word for a day at any depth, and leaves a day alone', () => {
    const read = withRelativeRead(
      {
        type: 'And',
        children: [
          { type: 'Not', child: due('today') },
          leaf({
            type: 'HasParentMatching',
            matcher: { type: 'Or', children: [due('today')] },
          } as FilterPrimitive),
          due('2026-01-02'),
        ],
      },
      TODAY,
    )
    const text = JSON.stringify(read)
    expect(text.match(/2026-12-30/g)?.length).toBeGreaterThanOrEqual(2)
    expect(text).not.toContain('today')
    expect((read as Extract<FilterExpr, { type: 'And' }>).children[2]).toEqual(due('2026-01-02'))
  })

  it('reads this-page as the page the query is on, and as itself away from one', () => {
    const links = (target: string) => leaf({ type: 'LinksTo', target } as FilterPrimitive)
    expect(withRelativeRead(links('this-page'), TODAY, 'P1')).toEqual(links('P1'))
    expect(withRelativeRead(links('P2'), TODAY, 'P1')).toEqual(links('P2'))
    expect(withRelativeRead(links('this-page'), TODAY)).toEqual(links('this-page'))
  })
})
