/**
 * + Tests for `astToFilterProjection`.
 *
 * Guards the AST → IPC contract every search surface depends on:
 * given a parsed query, what does the wire-side `SearchFilter` look
 * like? The projection is order-preserving for ordered fields and
 * dedups tags / states / priorities the same way the SQL composition
 * does.
 */

import { describe, expect, it } from 'vitest'

import { parse } from '@/lib/search-query/classify'
import { astToFilterProjection } from '@/lib/search-query/to-search-filter'

function project(s: string) {
  return astToFilterProjection(parse(s))
}

describe('astToFilterProjection —  (tag / path)', () => {
  it('projects an empty AST to empty arrays', () => {
    const p = project('')
    expect(p.tagNames).toEqual([])
    expect(p.includePageGlobs).toEqual([])
    expect(p.excludePageGlobs).toEqual([])
  })

  it('dedups tag names', () => {
    const p = project('tag:#a tag:#a tag:#b')
    expect(p.tagNames).toEqual(['a', 'b'])
  })

  it('NFC-normalises tag names', () => {
    // Decomposed `e` + U+0301 (combining acute) vs. composed U+00E9.
    // The backend stores/indexes in NFC, so the projection must emit
    // the composed form regardless of how the user typed it.
    const composed = 'caf\u{00E9}' // café (NFC)
    const decomposed = 'cafe\u{0301}' // café (NFD)
    // Pre-condition: the two encodings really are byte-different.
    expect(decomposed).not.toBe(composed)

    const fromDecomposed = project(`tag:#${decomposed}`)
    const fromComposed = project(`tag:#${composed}`)
    expect(fromDecomposed.tagNames).toEqual([composed])
    expect(fromComposed.tagNames).toEqual([composed])

    // The bare `#tag` alias path funnels through the same case.
    const fromAlias = project(`#${decomposed}`)
    expect(fromAlias.tagNames).toEqual([composed])
  })

  it('dedups composed/decomposed tag names after NFC', () => {
    const composed = 'caf\u{00E9}'
    const decomposed = 'cafe\u{0301}'
    const p = project(`tag:#${composed} tag:#${decomposed}`)
    expect(p.tagNames).toEqual([composed])
  })

  it('splits comma-separated path globs', () => {
    const p = project('path:Journal/*,Notes/*')
    expect(p.includePageGlobs).toEqual(['Journal/*', 'Notes/*'])
  })

  it('does NOT split commas inside a {…} brace group (top-level split only)', () => {
    // Pins the brace-depth guard in the projection's comma splitter: the
    // comma inside `{Journal,Archive}` belongs to the brace alternative and
    // must stay put, while the top-level comma before `Notes/*` splits. A
    // broken depth guard would emit `{Journal` + `Archive}/*` + `Notes/*`.
    const p = project('path:{Journal,Archive}/*,Notes/*')
    expect(p.includePageGlobs).toEqual(['{Journal,Archive}/*', 'Notes/*'])
  })

  it('keeps braced commas intact for not-path: excludes too', () => {
    const p = project('not-path:{Journal,Archive}/*,Notes/*')
    expect(p.excludePageGlobs).toEqual(['{Journal,Archive}/*', 'Notes/*'])
  })

  it('trims whitespace around comma-separated path globs', () => {
    // to-search-filter.ts:157 — `splitCommas`'s `.map((s) => s.trim())`.
    // A quoted value is required to carry the space after the comma
    // through tokenize (an unquoted path: value splits at the first
    // space) — the projection must still trim it off each entry.
    const p = project('path:"Journal/*, Notes/*"')
    expect(p.includePageGlobs).toEqual(['Journal/*', 'Notes/*'])
  })

  it('drops empty entries from a trailing comma in comma-separated path globs', () => {
    // to-search-filter.ts:156/158 — `splitTopLevelCommas` .. `.filter((s) => s.length > 0)`.
    const p = project('path:"Journal/*,"')
    expect(p.includePageGlobs).toEqual(['Journal/*'])
  })
})

describe('astToFilterProjection —  (metadata)', () => {
  it('projects state tokens into stateFilter', () => {
    const p = project('state:TODO state:DOING')
    expect(p.stateFilter).toEqual(['TODO', 'DOING'])
  })

  it('dedups state values', () => {
    const p = project('state:TODO state:TODO')
    expect(p.stateFilter).toEqual(['TODO'])
  })

  it('projects not-state tokens into excludedStateFilter', () => {
    const p = project('not-state:DONE state:TODO')
    // `state:TODO` still populates stateFilter; `not-state:DONE` is a
    // separate field the backend uses to emit the NULL-inclusive
    // `(todo_state IS NULL OR todo_state NOT IN (...))` inversion.
    expect(p.stateFilter).toEqual(['TODO'])
    expect(p.excludedStateFilter).toEqual(['DONE'])
  })

  it('dedups excluded state values', () => {
    const p = project('not-state:DONE not-state:DONE not-state:CANCELLED')
    expect(p.excludedStateFilter).toEqual(['DONE', 'CANCELLED'])
  })

  it('projects not-priority into excludedPriorityFilter', () => {
    const p = project('not-priority:1 priority:2')
    expect(p.priorityFilter).toEqual(['2'])
    expect(p.excludedPriorityFilter).toEqual(['1'])
  })

  it('projects priority tokens into priorityFilter', () => {
    const p = project('priority:1 priority:none')
    expect(p.priorityFilter).toEqual(['1', 'none'])
  })

  it('projects due: named bucket', () => {
    const p = project('due:today')
    expect(p.dueFilter).toEqual({ kind: 'named', name: 'today' })
  })

  it('projects due: comparison form', () => {
    const p = project('due:>=2026-01-01')
    expect(p.dueFilter).toEqual({ kind: 'op', op: '>=', date: '2026-01-01' })
  })

  it('leaves what no flat field holds to the tree', () => {
    expect(project('due:2026-01-01..2026-01-31 linked-from:[[Roadmap]]')).toEqual(project(''))
  })

  it('projects scheduled: separately from due:', () => {
    const p = project('due:today scheduled:>=2026-01-01')
    expect(p.dueFilter).toEqual({ kind: 'named', name: 'today' })
    expect(p.scheduledFilter).toEqual({
      kind: 'op',
      op: '>=',
      date: '2026-01-01',
    })
  })

  it('last due: token wins when two are present', () => {
    const p = project('due:today due:this-week')
    expect(p.dueFilter).toEqual({ kind: 'named', name: 'this-week' })
  })

  it('projects edited: into lastEdited, and nothing when it is absent or invalid', () => {
    expect(project('edited:older due:today').lastEdited).toEqual({ type: 'OlderThan', days: 30 })
    expect(project('due:today').lastEdited).toBeNull()
    expect(project('edited:soon').lastEdited).toBeNull()
  })

  it('projects prop: tokens into propertyFilters (AND fan-out)', () => {
    const p = project('prop:status=done prop:assignee=me')
    expect(p.propertyFilters).toEqual([
      { key: 'status', value: 'done' },
      { key: 'assignee', value: 'me' },
    ])
  })

  it('projects not-prop: tokens into excludedPropertyFilters', () => {
    const p = project('not-prop:archived=true')
    expect(p.excludedPropertyFilters).toEqual([{ key: 'archived', value: 'true' }])
  })

  it('prop:key= projects as empty value (key-presence-only)', () => {
    const p = project('prop:status=')
    expect(p.propertyFilters).toEqual([{ key: 'status', value: '' }])
  })

  it('drops invalid tokens from every projection field', () => {
    const p = project('due:tomorrowish state:TODO prop:status')
    // Only `state:TODO` survives — the other two are invalid.
    expect(p.stateFilter).toEqual(['TODO'])
    expect(p.dueFilter).toBeNull()
    expect(p.propertyFilters).toEqual([])
  })

  it('dedups priority values', () => {
    // to-search-filter.ts:102 — `if (!priorityFilter.includes(f.value)) priorityFilter.push(f.value)`.
    // The only existing priority test uses distinct values; this pins the
    // dedup guard itself.
    const p = project('priority:1 priority:1 priority:2')
    expect(p.priorityFilter).toEqual(['1', '2'])
  })

  it('dedups excluded priority values', () => {
    // to-search-filter.ts:107 — the symmetric `excludedPriorityFilter` dedup guard.
    const p = project('not-priority:1 not-priority:1 not-priority:2')
    expect(p.excludedPriorityFilter).toEqual(['1', '2'])
  })

  it('compound query — every metadata field populated', () => {
    const p = project(
      'state:TODO state:DOING priority:1 not-state:DONE not-priority:3 due:this-week scheduled:>=2026-05-01 prop:status=blocked not-prop:archived=true hello',
    )
    expect(p.stateFilter).toEqual(['TODO', 'DOING'])
    expect(p.priorityFilter).toEqual(['1'])
    expect(p.excludedStateFilter).toEqual(['DONE'])
    expect(p.excludedPriorityFilter).toEqual(['3'])
    expect(p.dueFilter).toEqual({ kind: 'named', name: 'this-week' })
    expect(p.scheduledFilter).toEqual({
      kind: 'op',
      op: '>=',
      date: '2026-05-01',
    })
    expect(p.propertyFilters).toEqual([{ key: 'status', value: 'blocked' }])
    expect(p.excludedPropertyFilters).toEqual([{ key: 'archived', value: 'true' }])
  })
})

describe('astToFilterProjection — under: (#5679)', () => {
  it('projects under:#tag as a tag name that also matches inline and inherited tags', () => {
    const p = project('under:#idea')
    expect(p.tagNames).toEqual(['idea'])
    expect(p.tagsMatchInlineAndInherited).toBe(true)
  })

  it('leaves tag:#tag without inherited tags', () => {
    const p = project('tag:#idea')
    expect(p.tagNames).toEqual(['idea'])
    expect(p.tagsMatchInlineAndInherited).toBe(false)
  })

  it('drops a tag: chip that sits beside an under: one, as it renders invalid', () => {
    const p = project('under:#idea tag:#work')
    expect(p.tagNames).toEqual(['idea'])
    expect(p.tagsMatchInlineAndInherited).toBe(true)
  })
})

describe('astToFilterProjection — not-tag:', () => {
  it('projects not-tag: names apart from tag: names, deduped and NFC-normalised', () => {
    const p = project('tag:#work not-tag:#done not-tag:#done not-tag:#café')
    expect(p.tagNames).toEqual(['work'])
    expect(p.excludedTagNames).toEqual(['done', 'café'])
    expect(p.tagsMatchInlineAndInherited).toBe(false)
  })

  it('projects no exclusion for a query without one', () => {
    expect(project('tag:#work').excludedTagNames).toEqual([])
  })
})
