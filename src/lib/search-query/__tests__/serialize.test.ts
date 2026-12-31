/**
 * Equivalent mutant, accepted: `rest.length === 0` forced true in
 * `quoteValueIfNeeded`: a value that tokenizes to several words never has a
 * first word equal to the whole glued text.
 */

import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { parse } from '@/lib/search-query/classify'
import {
  addFilter,
  plainWords,
  quoteOperatorWords,
  quoteValueIfNeeded,
  removeFilterAt,
  serialize,
  tokenSource,
} from '@/lib/search-query/serialize'
import type { FilterToken } from '@/lib/search-query/types'

describe('serialize round-trip', () => {
  const canonicalInputs = [
    'tag:#urgent',
    'tag:#urgent tag:#followup',
    'path:Journal/* tag:#urgent',
    'not-path:Archive/** path:Journal/*',
    'tag:#urgent hello world',
    'path:{Journal,Archive}/* tag:#meeting',
    'tag:#日本語',
    // New token kinds round-trip cleanly.
    'state:TODO',
    'not-state:DONE',
    'priority:1 priority:2',
    'not-priority:none',
    'due:today',
    'due:this-week',
    'due:>=2026-01-01',
    'scheduled:none',
    'scheduled:2026-05-17',
    'edited:today',
    'edited:7d',
    'edited:>=2026-01-01 hello world',
    'prop:status=done',
    'not-prop:archived=true',
    'prop:tag=',
    'state:TODO priority:1 due:today prop:status=blocked hello world',
    // Prop values with whitespace round-trip via "..." quoting.
    'prop:status="in progress"',
    'not-prop:owner="Jane Doe"',
    'tag:#urgent prop:status="in progress" leftover',
    // Path globs with whitespace round-trip via "..." quoting.
    'path:"Meeting Notes/*"',
    'not-path:"Old Archive/**"',
    'path:"Meeting Notes/*" tag:#urgent leftover',
    // A value that is itself `"`-wrapped after one strip
    // (`""a""` → value `"a"`) must be re-quoted on serialise, or the next
    // parse strips the literal quotes again and the value mutates.
    'path:""a""',
    'prop:k=""a""',
    // Multi-word tag names round-trip via "..." quoting.
    'tag:#"my tag"',
    'tag:#"my tag" tag:#urgent leftover',
    // "Search everything under #tag".
    'under:#idea',
    'under:#"my tag" under:#urgent leftover',
    'not-tag:#done',
    'tag:#work not-tag:#"my tag" not-tag:#done leftover',
  ]

  it('#3288 — tag: strips one surrounding quote pair, before or after the #', () => {
    for (const s of ['tag:#"my tag"', 'tag:"#my tag"', 'tag:"work"']) {
      const chip = parse(s).filters[0]
      expect(chip?.kind).toBe('tag')
      expect(chip?.kind === 'tag' && chip.value).toBe(s.includes('work') ? 'work' : 'my tag')
    }
    expect(tokenSource({ kind: 'tag', value: 'my tag', span: [0, 0] })).toBe('tag:#"my tag"')
  })

  it('not-tag: serialises with its own prefix, quoting a spaced name', () => {
    expect(tokenSource({ kind: 'notTag', value: 'my tag', span: [0, 0] })).toBe('not-tag:#"my tag"')
    expect(serialize(parse('not-tag:done'))).toBe('not-tag:#done')
  })

  it('#5679 — under: serialises with its own prefix', () => {
    expect(tokenSource({ kind: 'under', value: 'my tag', span: [0, 0] })).toBe('under:#"my tag"')
    expect(serialize(parse('under:#idea'))).toBe('under:#idea')
  })

  for (const s of canonicalInputs) {
    it(`canonical: serialize(parse('${s}')) === ('${s}')`, () => {
      const round = serialize(parse(s))
      // Reconstructed AST should be equivalent — chips and freetext
      // are order-preserving by their classification rules.
      expect(parse(round)).toEqual(parse(s))
    })
  }

  // Filters, freeText and the OR tree must match (key-by-key); spans may move.
  function roundTrips(s: string): boolean {
    const once = parse(s)
    const twice = parse(serialize(once))
    if (once.freeText !== twice.freeText) return false
    if (JSON.stringify(once.expr) !== JSON.stringify(twice.expr)) return false
    if (once.filters.length !== twice.filters.length) return false
    for (let i = 0; i < once.filters.length; i++) {
      const a = once.filters[i]
      const b = twice.filters[i]
      if (!a || !b) return false
      if (a.kind !== b.kind) return false
      if (tokenSource(a) !== tokenSource(b)) return false
    }
    return true
  }

  it('idempotency: parse(serialize(parse(s))) === parse(s)', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom(
            'tag:#urgent',
            'path:Journal/*',
            '#followup',
            'hello world',
            // An under: chip turns every tag: and bare-#tag chip beside it invalid.
            'under:#idea tag:#urgent #followup',
            'tag:#urgent not-tag:#"my tag" under:#idea',
            'edited:7d edited:<2026-01-01',
          ),
          fc.string({ minLength: 0, maxLength: 30 }),
        ),
        roundTrips,
      ),
      { numRuns: 200 },
    )
  })

  // Queries in the OR grammar: filters, words, `OR`, `NOT` and
  // parentheses (glued or apart, balanced or not), so random strings that
  // almost never hold ` OR ` are not the only cover.
  const orPiece = fc.oneof(
    fc.constantFrom(
      'tag:#a',
      'tag:#"my tag"',
      'under:#b',
      'not-tag:#c',
      'state:TODO',
      'not-state:DONE',
      'priority:1',
      'due:today',
      'due:overdue',
      'edited:older',
      'edited:7d',
      'edited:2026-01-01',
      'edited:soon',
      'path:Journal/*',
      'prop:k="v w"',
      'prop:k>=4',
      'prop:k="4"',
      'prop:k=1..5',
      'prop:k=5..1',
      'prop:k~=""',
      'prop:k^="a b"',
      'not-prop:k=[[A page]]',
      'due:2026-01-01..2026-01-31',
      'created:>=2026-01-01',
      'edited:2026-01-01..2026-01-31',
      'block-type:page',
      'links-to:[[A page]]',
      'linked-from:[[A page',
      'bogus:x',
      'cats',
      '"a phrase"',
      'NOT',
      'or',
      'OR',
      'OR',
      '(',
      ')',
      '()',
    ),
    fc
      .tuple(
        fc.constantFrom('(', '((', ''),
        fc.constantFrom('tag:#a', 'cats', 'tag:#"x y"', 'OR'),
        fc.constantFrom(')', '))', ''),
      )
      .map((p) => p.join('')),
  )
  const orQuery = fc
    .array(orPiece, { minLength: 1, maxLength: 9 })
    .map((pieces) => [...pieces, 'OR'].join(' '))

  it('idempotency over the OR grammar', async () => {
    await fc.assert(fc.property(orQuery, roundTrips), { numRuns: 2000 })
  })

  it.each([
    'state:TODO tag:#a OR tag:#b',
    'state:TODO (tag:#a OR tag:#b)',
    'meeting (tag:#a OR tag:#b)',
    '(cats OR dogs) tag:#a',
    '(tag:#x OR tag:#"my tag")',
    'cats OR dogs tag:#a',
    '(tag:#a OR tag:#b',
    'tag:#a OR tag:#b)',
    '() tag:#a OR tag:#b',
  ])('round-trips the OR query %j', (s) => {
    expect(roundTrips(s)).toBe(true)
  })

  it('writes an OR tree in its canonical form', () => {
    expect(serialize(parse('state:TODO ( tag:#a or tag:#b ) ((due:today))'))).toBe(
      'state:TODO (tag:#a OR tag:#b) due:today',
    )
    // A top-level OR beside free text, and free text holding OR beside filters.
    expect(serialize(parse('meeting (tag:#a OR tag:#b)'))).toBe('(tag:#a OR tag:#b) meeting')
    expect(serialize(parse('(cats OR dogs) tag:#a'))).toBe('tag:#a (cats OR dogs)')
    expect(serialize(parse('(cats OR dogs)'))).toBe('cats OR dogs')
    // An AND tree beside free text needs no parentheses of its own.
    expect(serialize(parse('meeting state:TODO (tag:#a OR tag:#b)'))).toBe(
      'state:TODO (tag:#a OR tag:#b) meeting',
    )
    // An OR inside a phrase that a `)` closes is no OR, so the free text is not grouped.
    expect(serialize(parse('tag:#a ("a) OR b")'))).toBe('tag:#a ("a) OR b")')
    // A value ending in `)` is quoted, or it would close a group.
    expect(tokenSource({ kind: 'tag', value: 'a)', span: [0, 0] })).toBe('tag:#"a)"')
  })

  it('removeFilterAt and addFilter keep the OR tree in step', () => {
    const ast = parse('state:TODO (tag:#a OR tag:#b)')
    expect(serialize(removeFilterAt(ast, 0))).toBe('tag:#a OR tag:#b')
    const dropped = removeFilterAt(ast, 1)
    expect(dropped.expr).toBeUndefined()
    expect(serialize(dropped)).toBe('state:TODO tag:#b')
    expect(
      serialize(
        addFilter(parse('tag:#a OR tag:#b'), { kind: 'state', value: 'DONE', span: [0, 0] }),
      ),
    ).toBe('(tag:#a OR tag:#b) state:DONE')
  })

  // The chips and the text stay one query: an edit through either reads back as the same tree.
  it('removeFilterAt leaves the tree the text it serialises parses to', () => {
    const three = removeFilterAt(parse('tag:#a OR tag:#b OR tag:#c'), 1)
    expect(serialize(three)).toBe('tag:#a OR tag:#c')
    expect(three.expr).toEqual(parse('tag:#a OR tag:#c').expr)

    const nested = removeFilterAt(parse('state:TODO (tag:#a OR tag:#b) tag:#c'), 0)
    expect(serialize(nested)).toBe('(tag:#a OR tag:#b) tag:#c')
    expect(nested.expr).toEqual(parse('(tag:#a OR tag:#b) tag:#c').expr)
  })

  it('addFilter leaves the tree the text it serialises parses to', () => {
    const done: FilterToken = { kind: 'notState', value: 'DONE', span: [0, 0] }
    for (const [query, added] of [
      ['state:TODO (tag:#a OR tag:#b)', 'state:TODO (tag:#a OR tag:#b) not-state:DONE'],
      ['tag:#a OR tag:#b', '(tag:#a OR tag:#b) not-state:DONE'],
    ] as const) {
      const next = addFilter(parse(query), done)
      expect(serialize(next)).toBe(added)
      expect(next.expr).toEqual(parse(added).expr)
    }
  })

  // Counterexamples the property found. A word whose `"` never closed used
  // to become a chip, and serialise moved free text holding a `"` after it,
  // closing the quote over everything in between.
  it.each([
    '" A:"#', // seed 2008733170
    '"a" X:" q"z', // no ordering of chips and free text survives
    '" #a"b',
    'rock" prop:title="Hello',
    // A value that is only safe bare, or only safe quoted.
    'path:a" "',
    'path:"""',
    'path:"a"b"',
    'prop:k=" "',
    'prop:"=""',
    '#" "',
    // The tokeniser splits on the whitespace the free-text cleanup collapses.
    'a\u00A0#a', // no-break space (macOS Option+Space)
    'a\u3000#a', // ideographic space
  ])('round-trips %j', (s) => {
    expect(roundTrips(s)).toBe(true)
  })

  it('removeFilterAt drops the requested token', () => {
    const ast = parse('tag:#a tag:#b tag:#c')
    const next = removeFilterAt(ast, 1)
    expect(next.filters).toHaveLength(2)
    expect(serialize(next)).toBe('tag:#a tag:#c')
  })

  it('addFilter appends to the end', () => {
    const ast = parse('tag:#a hello')
    const next = addFilter(ast, { kind: 'pathInclude', value: 'X/*', span: [0, 0] })
    expect(serialize(next)).toBe('tag:#a path:X/* hello')
  })

  it('#152 — tokenSource quotes a prop value that contains whitespace', () => {
    expect(tokenSource({ kind: 'prop', key: 'status', value: 'in progress', span: [0, 0] })).toBe(
      'prop:status="in progress"',
    )
    expect(tokenSource({ kind: 'notProp', key: 'owner', value: 'Jane Doe', span: [0, 0] })).toBe(
      'not-prop:owner="Jane Doe"',
    )
  })

  it('#152 — tokenSource leaves whitespace-free prop values bare', () => {
    expect(tokenSource({ kind: 'prop', key: 'status', value: 'done', span: [0, 0] })).toBe(
      'prop:status=done',
    )
  })

  it('#718 — tokenSource quotes a path glob that contains whitespace', () => {
    expect(tokenSource({ kind: 'pathInclude', value: 'Meeting Notes/*', span: [0, 0] })).toBe(
      'path:"Meeting Notes/*"',
    )
    expect(tokenSource({ kind: 'pathExclude', value: 'Old Archive/**', span: [0, 0] })).toBe(
      'not-path:"Old Archive/**"',
    )
  })

  it('#718 — tokenSource leaves whitespace-free path globs bare', () => {
    expect(tokenSource({ kind: 'pathInclude', value: 'Journal/*', span: [0, 0] })).toBe(
      'path:Journal/*',
    )
    expect(tokenSource({ kind: 'pathExclude', value: 'Archive/**', span: [0, 0] })).toBe(
      'not-path:Archive/**',
    )
  })

  it('#718 review — tokenSource re-quotes a value that is itself `"`-wrapped', () => {
    // Without re-quoting, serialise emits `path:"a"` and the next parse
    // strips the literal quotes as if they were syntax — the value would
    // silently mutate `"a"` → `a` on every serialise→parse cycle.
    expect(tokenSource({ kind: 'pathInclude', value: '"a"', span: [0, 0] })).toBe('path:""a""')
    expect(tokenSource({ kind: 'prop', key: 'k', value: '"a"', span: [0, 0] })).toBe('prop:k=""a""')
    const round = parse('path:""a""')
    expect(round.filters[0]).toMatchObject({ kind: 'pathInclude', value: '"a"' })
    const twice = parse(serialize(round))
    expect(twice.filters[0]).toMatchObject({ kind: 'pathInclude', value: '"a"' })
  })

  it('quoteValueIfNeeded: a value whose `"` would stay unclosed bare is quoted', () => {
    expect(quoteValueIfNeeded('"')).toBe('"""')
    expect(quoteValueIfNeeded('"ab')).toBe('""ab"')
    expect(quoteValueIfNeeded('ab"')).toBe('"ab""')
    expect(quoteValueIfNeeded('a"b')).toBe('"a"b"')
  })

  it('quoteValueIfNeeded: a value whose `"` closes at its end is left bare', () => {
    expect(quoteValueIfNeeded('a"b"')).toBe('a"b"')
    // Quoting this one would close at its first `" `.
    expect(quoteValueIfNeeded('a" "')).toBe('a" "')
  })

  it('quoteValueIfNeeded: a value with trailing whitespace is quoted', () => {
    expect(quoteValueIfNeeded('a ')).toBe('"a "')
  })

  it('quoteValueIfNeeded: a prefix holding a `"` decides whether the value closes it', () => {
    expect(quoteValueIfNeeded('', 'prop:"=')).toBe('""')
    expect(quoteValueIfNeeded('b"', 'prop:"=')).toBe('b"')
  })

  it('quoteValueIfNeeded: a plain whitespace-free value is left bare', () => {
    expect(quoteValueIfNeeded('ab')).toBe('ab')
  })

  it('quoteValueIfNeeded: a value quote-surrounded on both ends is re-quoted even without whitespace', () => {
    expect(quoteValueIfNeeded('"ab"')).toBe('""ab""')
  })

  // -------------------------------------------------------------------
  // Mutation-survivor coverage (GH #3761)
  // -------------------------------------------------------------------

  it('quoteValueIfNeeded: a value of exactly length 2 (two `"` chars) is quote-surrounded, not just longer ones (serialize.ts:40)', () => {
    // The `length >= 2` guard must include its own boundary — a value
    // of exactly two characters where both are `"` (the string `""`)
    // is quote-surrounded and must be re-quoted. A `length > 2` guard
    // would exclude this exact length and leave it bare.
    expect(quoteValueIfNeeded('""')).toBe('""""')
  })

  it('quoteValueIfNeeded: a lone `"` is left bare when the prefix closes it', () => {
    expect(quoteValueIfNeeded('"', 'prop:k="')).toBe('"')
  })

  it('quoteValueIfNeeded: a value ending in a doubled `"` stays bare behind a quote-free prefix', () => {
    expect(quoteValueIfNeeded('a""')).toBe('a""')
  })

  it('quoteValueIfNeeded: a value that only starts with `"` is not quote-surrounded', () => {
    expect(quoteValueIfNeeded('"a', '')).toBe('"a')
  })

  it('quoteValueIfNeeded: a value that only ends with `"` is not quote-surrounded', () => {
    expect(quoteValueIfNeeded('a"', '"')).toBe('"a""')
  })

  it('quoteValueIfNeeded: an empty value behind an empty prefix is quoted', () => {
    expect(quoteValueIfNeeded('', '')).toBe('""')
  })

  it('#718 — a pathInclude token with spaces survives serialize → parse', () => {
    // The FilterHelperPopover path: SearchPanel builds the token from the
    // raw submitted glob; the serialised query must re-parse to the SAME
    // chip instead of fragmenting into `path:Meeting` + free text.
    const ast = addFilter(parse(''), {
      kind: 'pathInclude',
      value: 'Meeting Notes/*',
      span: [0, 0],
    })
    expect(serialize(ast)).toBe('path:"Meeting Notes/*"')
    const round = parse(serialize(ast))
    expect(round.filters).toHaveLength(1)
    expect(round.filters[0]).toMatchObject({ kind: 'pathInclude', value: 'Meeting Notes/*' })
    expect(round.freeText).toBe('')
  })

  it('tokenSource echoes an invalid token back verbatim (serialize.ts:80)', () => {
    // `invalid` is the only kind whose source text is not rebuilt from
    // structured fields — it must be replayed byte-for-byte. If the case
    // stops returning, the switch falls out and yields `undefined`, so
    // serialize() would splice the literal string `undefined` into the
    // query and the user's unrecognised chip would be destroyed.
    expect(
      tokenSource({
        kind: 'invalid',
        source: 'stat:foo',
        error: "unknown filter key 'stat:'",
        span: [0, 8],
      }),
    ).toBe('stat:foo')

    const ast = parse('stat:foo tag:#a')
    expect(ast.filters[0]).toMatchObject({ kind: 'invalid', source: 'stat:foo' })
    expect(serialize(ast)).toBe('stat:foo tag:#a')
  })
})

describe('quoteOperatorWords', () => {
  it.each([
    ['not today', '"not" today'],
    ['salt AND pepper Or', 'salt "AND" pepper "Or"'],
    ['notes on oranges, android', 'notes on oranges, android'],
    ['"salt and pepper" not', '"salt and pepper" "not"'],
    ['a 5" pipe and tape', 'a 5" pipe "and" tape'],
    // Not closed yet, or never: the search reads the words after it.
    ['say "not today', 'say "not" today'],
    ['"cats and dogs', 'cats "and" dogs'],
  ])('%j looks for %j', (typed, query) => {
    expect(quoteOperatorWords(typed)).toBe(query)
  })
})

describe('plainWords', () => {
  it.each([
    ['salt pepper', 'salt pepper'],
    ['salt AND "black or white"', 'salt black or white'],
    ['and salt', 'salt'],
    ['a 5" pipe', 'a 5" pipe'],
    ['salt or pepper', null],
    ['salt NOT pepper', null],
    ['"salt', 'salt'],
  ])('%j has the words %j', (query, words) => {
    expect(plainWords(query)).toBe(words)
  })
})
