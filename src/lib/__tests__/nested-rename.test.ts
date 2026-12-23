import { describe, expect, it } from 'vitest'

import { planNestedRenames } from '@/lib/nested-rename'
import { foldAsciiUppercase } from '@/lib/sqlite-collation'

function plan(names: string[], from: string, to: string, fold?: (name: string) => string) {
  const listed = names.map((name) => ({ id: name, name }))
  const { renames, taken } = planNestedRenames(listed, from, to, fold)
  const shown = (list: typeof renames) => list.map((r) => `${r.from} → ${r.to}`)
  return { renames: shown(renames), taken: shown(taken) }
}

describe('planNestedRenames', () => {
  it('renames what stands under the old title, at every depth', () => {
    expect(
      plan(
        ['Health/Meal plan', 'Health/Sleep/Naps', 'Healthy', 'Health', 'My Health/Old', 'Work'],
        'Health',
        'Wellness',
      ),
    ).toEqual({
      renames: ['Health/Meal plan → Wellness/Meal plan', 'Health/Sleep/Naps → Wellness/Sleep/Naps'],
      taken: [],
    })
  })

  it('takes another spelling of capitals for tags, and not for pages', () => {
    const names = ['health/Meal', 'Health/Sleep']
    expect(plan(names, 'Health', 'Wellness').renames).toEqual(['Health/Sleep → Wellness/Sleep'])
    expect(plan(names, 'Health', 'Wellness', foldAsciiUppercase).renames).toEqual([
      'health/Meal → Wellness/Meal',
      'Health/Sleep → Wellness/Sleep',
    ])
  })

  it('leaves the renamed page itself out when it moves under its old title', () => {
    expect(plan(['Health/A', 'Health/Old'], 'Health', 'Health/Old')).toEqual({
      renames: ['Health/A → Health/Old/A'],
      taken: [],
    })
  })

  it('leaves out a title another page has, in any spelling of capitals', () => {
    expect(plan(['Health/Meal', 'Health/Sleep', 'wellness/SLEEP'], 'Health', 'Wellness')).toEqual({
      renames: ['Health/Meal → Wellness/Meal'],
      taken: ['Health/Sleep → Wellness/Sleep'],
    })
  })

  it('does not count a title as taken when the page that has it moves on', () => {
    expect(plan(['Health/Old', 'Health/Old/Old'], 'Health/Old', 'Health')).toEqual({
      renames: ['Health/Old/Old → Health/Old'],
      taken: [],
    })
    expect(plan(['A/B', 'A/B/B', 'A/B/B/B'], 'A', 'A/B')).toEqual({
      renames: ['A/B/B → A/B/B/B', 'A/B/B/B → A/B/B/B/B'],
      taken: [],
    })
  })

  it('counts it as taken when the page that has it is itself left out', () => {
    // `a/b/C` keeps its title, so `A/C` cannot have it.
    expect(plan(['A/C', 'A/b/C', 'A/b/b/C', 'a/B/B/c'], 'A', 'A/b')).toEqual({
      renames: ['A/b/b/C → A/b/b/b/C'],
      taken: ['A/C → A/b/C', 'A/b/C → A/b/b/C'],
    })
  })

  it('gives a title two pages would get to the first', () => {
    const { renames, taken } = planNestedRenames(
      [
        { id: '1', name: 'Health/Sleep' },
        { id: '2', name: 'Health/sleep' },
      ],
      'Health',
      'Wellness',
    )
    expect([renames.map((r) => r.id), taken.map((r) => r.id)]).toEqual([['1'], ['2']])
  })
})
