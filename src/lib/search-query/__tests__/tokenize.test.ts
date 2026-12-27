import { describe, expect, it } from 'vitest'

import { tokenize } from '@/lib/search-query/tokenize'

describe('tokenize', () => {
  it('returns no tokens for empty input', () => {
    expect(tokenize('')).toEqual([])
    expect(tokenize('   ')).toEqual([])
  })

  it('splits whitespace-delimited words', () => {
    const tokens = tokenize('foo bar baz')
    expect(tokens).toHaveLength(3)
    expect(tokens[0]).toMatchObject({ kind: 'word', text: 'foo', span: [0, 3] })
    expect(tokens[1]).toMatchObject({ kind: 'word', text: 'bar', span: [4, 7] })
    expect(tokens[2]).toMatchObject({ kind: 'word', text: 'baz', span: [8, 11] })
  })

  it('preserves quoted phrases with internal whitespace', () => {
    const tokens = tokenize('"hello world" foo')
    expect(tokens[0]).toMatchObject({
      kind: 'quoted',
      text: '"hello world"',
      span: [0, 13],
    })
    expect(tokens[1]).toMatchObject({ kind: 'word', text: 'foo' })
  })

  it("closes a quote before a group's `)`s only when asked to, as a query holding OR asks", () => {
    const input = '(tag:#a OR (tag:#b OR tag:#"my tag"))'
    const words = (tokens: ReturnType<typeof tokenize>) => tokens.map(({ text }) => text)

    expect(words(tokenize(input, true))).toEqual([
      '(tag:#a',
      'OR',
      '(tag:#b',
      'OR',
      'tag:#"my tag"))',
    ])
    expect(tokenize(input, true).at(-1)).toEqual({
      kind: 'word',
      text: 'tag:#"my tag"))',
      span: [22, 37],
    })
    // Without OR a `)` is text, so the quote glued to it closes nothing.
    expect(words(tokenize(input))).toEqual(['(tag:#a', 'OR', '(tag:#b', 'OR', 'tag:#"my', 'tag"))'])
  })

  it('falls back to word when quote is unmatched', () => {
    const tokens = tokenize('"unmatched start')
    const [t0, t1] = tokens
    expect(t0).toBeDefined()
    expect(t1).toBeDefined()
    if (!t0 || !t1) throw new Error('expected two tokens')
    expect(t0.kind).toBe('word')
    expect(t0.text).toBe('"unmatched')
    expect(t1.text).toBe('start')
  })

  it('treats internal quotes as part of the word', () => {
    const tokens = tokenize('say"hello')
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatchObject({ kind: 'word', text: 'say"hello' })
  })

  it('keeps colon-prefixed tokens as one word', () => {
    const tokens = tokenize('tag:#urgent path:Journal/*')
    expect(tokens).toHaveLength(2)
    const [t0, t1] = tokens
    if (!t0 || !t1) throw new Error('expected two tokens')
    expect(t0.text).toBe('tag:#urgent')
    expect(t1.text).toBe('path:Journal/*')
  })

  it('requires the closing quote at a token boundary', () => {
    // `"a"b` — the inner `"` is glued to `b`, so it is not a clean
    // phrase close; the whole run degrades to a single word rather than
    // a fragmented phrase + word.
    const tokens = tokenize('"a"b')
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatchObject({ kind: 'word', text: '"a"b' })
  })

  it('a deliberately quoted phrase swallows a filter-shaped token (contract)', () => {
    // This is *correct* quote behaviour, documented as a regression
    // guard: once the user quotes a span, structured tokens inside it
    // are literal phrase text, not filters.
    const tokens = tokenize('hello "world tag:#x more"')
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).toMatchObject({ kind: 'word', text: 'hello' })
    expect(tokens[1]).toMatchObject({ kind: 'quoted', text: '"world tag:#x more"' })
  })

  it('preserves Unicode characters', () => {
    const tokens = tokenize('tag:#日本語 #emoji-📌')
    const [t0, t1] = tokens
    if (!t0 || !t1) throw new Error('expected two tokens')
    expect(t0.text).toBe('tag:#日本語')
    expect(t1.text).toBe('#emoji-📌')
  })

  it('extends a mid-word quoted phrase across whitespace (#152)', () => {
    // `prop:key="value with spaces"` must reach the classifier as a
    // single `word` token — the embedded `"` opens a phrase that
    // extends until the matching `"` at the next token boundary.
    const tokens = tokenize('prop:key="value with spaces"')
    expect(tokens).toHaveLength(1)
    const [t0] = tokens
    if (!t0) throw new Error('expected one token')
    expect(t0.kind).toBe('word')
    expect(t0.text).toBe('prop:key="value with spaces"')
    expect(t0.span).toEqual([0, 28])
  })

  it('keeps a quoted path glob with spaces as a single word (#718)', () => {
    // Same mid-word phrase rule as #152, glued to the `path:` prefix —
    // `path:"Meeting Notes/*"` must reach the classifier as one token.
    const tokens = tokenize('path:"Meeting Notes/*" tag:#x')
    expect(tokens).toHaveLength(2)
    const [t0, t1] = tokens
    if (!t0 || !t1) throw new Error('expected two tokens')
    expect(t0.kind).toBe('word')
    expect(t0.text).toBe('path:"Meeting Notes/*"')
    expect(t1.text).toBe('tag:#x')
  })

  it('mid-word quote without a matching close still ends the word at whitespace (#152)', () => {
    // No closing `"` at a boundary — the `"` degrades to a literal,
    // and the word ends at the next whitespace.
    const tokens = tokenize('prop:key="unterminated value')
    expect(tokens).toHaveLength(2)
    const [t0, t1] = tokens
    if (!t0 || !t1) throw new Error('expected two tokens')
    expect(t0.text).toBe('prop:key="unterminated')
    expect(t1.text).toBe('value')
  })

  it.each([
    ['prop:author=[[Plan B]] next', ['prop:author=[[Plan B]]', 'next']],
    ['links-to:[[Plan B]] next', ['links-to:[[Plan B]]', 'next']],
    // Only a closed `[[` right after `:` or `=` holds its spaces.
    ['is:a [[Plan B]]', ['is:a', '[[Plan', 'B]]']],
    ['a=[b c]]', ['a=[b', 'c]]']],
    ['a=b[c d]]', ['a=b[c', 'd]]']],
    ['prop:author=[[Plan B', ['prop:author=[[Plan', 'B']],
  ])('keeps a page reference given as a value in one word: %s', (input, words) => {
    expect(tokenize(input).map(({ text }) => text)).toEqual(words)
  })

  it('flags a word whose mid-word quote never closed, and only that word', () => {
    const [open, plain] = tokenize('prop:key="unterminated value')
    expect(open).toMatchObject({ unclosedQuote: true })
    expect(plain).not.toHaveProperty('unclosedQuote')
    const [closed] = tokenize('prop:key="ab cd"')
    expect(closed).not.toHaveProperty('unclosedQuote')
  })

  it('gives a word with an unclosed mid-word quote its exact text, span and flag', () => {
    expect(tokenize('a"b')).toEqual([
      { kind: 'word', text: 'a"b', span: [0, 3], unclosedQuote: true },
    ])
  })

  it('does not flag a word that merely starts with a stray quote as unclosed', () => {
    expect(tokenize('"abc')).toEqual([{ kind: 'word', text: '"abc', span: [0, 4] }])
  })

  it('mid-word phrase boundary contract matches outer quoted phrase (#152)', () => {
    // The mid-word close uses the same boundary rule as the outer
    // quoted-phrase open: a `"` followed by non-whitespace is not a
    // valid close. So `prop:k="a"b` does NOT close at the inner `"`.
    const tokens = tokenize('prop:k="a"b')
    expect(tokens).toHaveLength(1)
    const [t0] = tokens
    if (!t0) throw new Error('expected one token')
    expect(t0.text).toBe('prop:k="a"b')
  })

  // -------------------------------------------------------------------
  // Mutation-survivor coverage (GH #3142)
  // -------------------------------------------------------------------

  it('treats tab, newline, and carriage-return as token-separating whitespace, leading and internal', () => {
    // tokenize.ts:50 (outer skip) and :80 (inner word-scan terminator) —
    // each of the four whitespace chars is checked individually at both
    // sites; the existing empty-input test only exercises plain spaces.
    expect(tokenize('\t\n\r')).toEqual([])
    expect(tokenize(' \t\n\r ')).toEqual([])
    const tokens = tokenize('foo\tbar\nbaz\rqux')
    expect(tokens.map((t) => t.text)).toEqual(['foo', 'bar', 'baz', 'qux'])
    expect(tokens.every((t) => t.kind === 'word')).toBe(true)
  })

  it('resumes scanning exactly at the boundary after a closed mid-word phrase, not past it', () => {
    // tokenize.ts:84 — `i = close + 1` must land exactly on the whitespace
    // that follows the closing quote, so the word loop's whitespace check
    // (line 80) sees it and stops there. An off-by-one that skips past
    // that whitespace (e.g. `close + 2`) would wrongly glue the next word
    // onto this one instead of starting a fresh token for it.
    const tokens = tokenize('prop:key="ab cd" ef')
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).toMatchObject({ kind: 'word', text: 'prop:key="ab cd"', span: [0, 16] })
    expect(tokens[1]).toMatchObject({ kind: 'word', text: 'ef', span: [17, 19] })
  })

  it('finds the closing quote strictly after the opening one (#152 helper)', () => {
    // tokenize.ts:101 — `input.indexOf('"', open + 1)`. Searching from
    // `open` itself (or blanking the needle) would report the opening
    // quote (or the very next character) as its own close.
    const tokens = tokenize('"ab" cd')
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).toMatchObject({ kind: 'quoted', text: '"ab"', span: [0, 4] })
    expect(tokens[1]).toMatchObject({ kind: 'word', text: 'cd', span: [5, 7] })
  })

  it('accepts a closing quote followed by any whitespace type as a valid boundary', () => {
    // tokenize.ts:107/108/109 — `after === '\t' / '\n' / '\r'` inside
    // `findCloseAtBoundary`; only ' ' was exercised elsewhere.
    for (const ws of ['\t', '\n', '\r', ' ']) {
      const tokens = tokenize(`"phrase"${ws}rest`)
      expect(tokens).toHaveLength(2)
      expect(tokens[0]).toMatchObject({ kind: 'quoted', text: '"phrase"' })
      expect(tokens[1]).toMatchObject({ kind: 'word', text: 'rest' })
    }
  })

  // -------------------------------------------------------------------
  // Mutation-survivor coverage (GH #3764)
  // -------------------------------------------------------------------

  it('finds the closing quote by searching for `"`, not an empty needle (tokenize.ts:101)', () => {
    // A blanked search needle resolves `indexOf` to the very next
    // position regardless of its content, closing the phrase one
    // character too early whenever that next character happens to sit
    // right before whitespace.
    const tokens = tokenize('"a b"')
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatchObject({ kind: 'quoted', text: '"a b"', span: [0, 5] })
  })

  it('searches for the closing quote strictly after the opening one, not at/before it (tokenize.ts:101)', () => {
    // Searching from `open - 1` (instead of `open + 1`) clamps back onto
    // the opening quote itself, which is then misread as its own close
    // whenever the very next character is whitespace.
    const tokens = tokenize('" "')
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatchObject({ kind: 'quoted', text: '" "', span: [0, 3] })
  })

  it('resumes scanning exactly at close + 1, not close - 1, after a mid-word phrase (tokenize.ts:84)', () => {
    // If `i` rewound to `close - 1` it would re-enter the phrase one
    // character early; when that character is a trailing space just
    // inside the closing quote, the word loop breaks there instead of
    // after the quote, fragmenting the token into three pieces.
    const tokens = tokenize('prop:key="ab " end')
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).toMatchObject({ kind: 'word', text: 'prop:key="ab "', span: [0, 14] })
    expect(tokens[1]).toMatchObject({ kind: 'word', text: 'end', span: [15, 18] })
  })

  it('only opens a mid-word phrase on an actual `"` strictly after the word start (tokenize.ts:81)', () => {
    // If the guard were forced to always fire (or the `"` check
    // inverted), the very first characters of a plain word would go
    // looking ahead for a boundary-quote and — when one exists later in
    // the input — would splice unrelated following text into this word
    // instead of leaving it as its own token.
    const tokens = tokenize('ab "cd"')
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).toMatchObject({ kind: 'word', text: 'ab', span: [0, 2] })
    expect(tokens[1]).toMatchObject({ kind: 'quoted', text: '"cd"', span: [3, 7] })
  })

  it.each<[string, string[]]>([
    // A `(` further on belongs to the word it starts.
    ['on-page:work (state:TODO)', ['on-page:work', '(state:TODO)']],
    ['on-page:(prop:note=":) ok") b', ['on-page:(prop:note=":) ok")', 'b']],
    ['on-page:(say" it) b', ['on-page:(say" it)', 'b']],
    ['on-page:([[Smile :) twice]]) b', ['on-page:([[Smile :) twice]])', 'b']],
    ['on-page:(a[b c) d]]', ['on-page:(a[b c)', 'd]]']],
    ['on-page:([[]] a) [[Acme]]', ['on-page:([[]] a)', '[[Acme]]']],
    ['on-page:([[a b) c', ['on-page:([[a b)', 'c']],
    ['on-page:(a]][[b :) c]]) d', ['on-page:(a]][[b :) c]])', 'd']],
  ])('%s ends the query in parentheses at its own `)`', (input, words) => {
    expect(tokenize(input).map(({ text }) => text)).toEqual(words)
  })
})
