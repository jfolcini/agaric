/**
 * Tests for the `SnippetHighlight` renderer + `parseSnippet` parser.
 *
 * Covers the Phase 1 "Testing surface — frontend / Unit" cases
 * for `SearchResultBlockRow.tsx`'s snippet path:
 *
 *  - Plain text (no sentinel boundaries) → single text span.
 *  - One sentinel pair (U+E000 / U+E001) → text + mark + text.
 *  - Multiple sentinel pairs → alternating text/mark sequence.
 *  - Literal `<` and `&` in source → rendered as text content (React
 *    escapes), zero XSS surface.
 *  - #828: a literal `<mark>` substring in content → rendered verbatim as
 *    text, NEVER treated as a highlight boundary.
 *  - Hypothetical `<script>` payload → rendered as text, no script
 *    executes (this defends against a future regression where a
 *    `dangerouslySetInnerHTML` slip-up would otherwise execute the
 *    payload).
 *  - Defensive: unpaired OPEN or CLOSE sentinel → no exception thrown.
 *  - `null` / empty / undefined snippet → empty fragment list.
 */

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { markWords, parseSnippet, SnippetHighlight } from '@/components/search/SnippetHighlight'

// The backend snippet sentinels the parser recognises.
const OPEN = '\u{E000}'
const CLOSE = '\u{E001}'

describe('parseSnippet', () => {
  it('returns [] for null / undefined / empty', () => {
    expect(parseSnippet(null)).toEqual([])
    expect(parseSnippet(undefined)).toEqual([])
    expect(parseSnippet('')).toEqual([])
  })

  it('parses plain text without sentinels as a single fragment', () => {
    const out = parseSnippet('plain content')
    expect(out).toEqual([{ text: 'plain content', marked: false }])
  })

  it('parses a single sentinel pair into text / mark / text', () => {
    const out = parseSnippet(`hello ${OPEN}world${CLOSE} bye`)
    expect(out).toEqual([
      { text: 'hello ', marked: false },
      { text: 'world', marked: true },
      { text: ' bye', marked: false },
    ])
  })

  it('parses multiple sentinel pairs in order', () => {
    const out = parseSnippet(`${OPEN}a${CLOSE}-${OPEN}b${CLOSE}-${OPEN}c${CLOSE}`)
    expect(out).toEqual([
      { text: 'a', marked: true },
      { text: '-', marked: false },
      { text: 'b', marked: true },
      { text: '-', marked: false },
      { text: 'c', marked: true },
    ])
  })

  it('preserves literal `<` and `&` characters as text', () => {
    const out = parseSnippet(`a < b && c ${OPEN}x${CLOSE}`)
    expect(out).toEqual([
      { text: 'a < b && c ', marked: false },
      { text: 'x', marked: true },
    ])
  })

  it('#828: a literal `<mark>` substring in content is plain text, never a boundary', () => {
    // Only the real sentinel pair around `foo` is a highlight; the typed
    // `<mark>` is rendered verbatim.
    const out = parseSnippet(`use ${OPEN}foo${CLOSE} with <mark> literal`)
    expect(out).toEqual([
      { text: 'use ', marked: false },
      { text: 'foo', marked: true },
      { text: ' with <mark> literal', marked: false },
    ])
  })

  it('renders a `<script>` payload defensively as literal text', () => {
    const out = parseSnippet('<script>alert(1)</script>')
    // No sentinel markers — the whole thing is one plain-text fragment.
    expect(out).toEqual([{ text: '<script>alert(1)</script>', marked: false }])
  })

  it('handles an unpaired OPEN sentinel by emitting the rest as text', () => {
    // The dangling open sentinel itself is rendered as literal text — the
    // parser never throws.
    const out = parseSnippet(`before ${OPEN}unterminated end`)
    expect(out).toEqual([
      { text: 'before ', marked: false },
      { text: `${OPEN}unterminated end`, marked: false },
    ])
  })

  it('treats an unpaired CLOSE sentinel as plain text', () => {
    const out = parseSnippet(`orphan ${CLOSE} close`)
    expect(out).toEqual([{ text: `orphan ${CLOSE} close`, marked: false }])
  })
})

describe('SnippetHighlight', () => {
  it('renders plain text as a single span (no <mark>)', () => {
    const { container } = render(<SnippetHighlight snippet="plain text" />)
    expect(container.textContent).toBe('plain text')
    expect(container.querySelector('mark')).toBeNull()
  })

  it('renders a sentinel highlight with the `.search-result-mark` class', () => {
    render(<SnippetHighlight snippet={`hello ${OPEN}world${CLOSE} bye`} />)
    const marks = document.querySelectorAll('mark.search-result-mark')
    expect(marks).toHaveLength(1)
    expect(marks[0]?.textContent).toBe('world')
  })

  it('renders multiple marks for multiple sentinel pairs', () => {
    const { container } = render(
      <SnippetHighlight snippet={`${OPEN}a${CLOSE}-${OPEN}b${CLOSE}-${OPEN}c${CLOSE}`} />,
    )
    const marks = container.querySelectorAll('mark.search-result-mark')
    expect(marks).toHaveLength(3)
    expect(Array.from(marks).map((m) => m.textContent)).toEqual(['a', 'b', 'c'])
  })

  it('cuts a long text before the first mark to its last words, for a narrow row', () => {
    const lead = 'We agreed to paint the walls before'
    const shown = (snippet: string, maxLead?: number) =>
      render(<SnippetHighlight snippet={snippet} maxLead={maxLead} />).container.textContent
    const snippet = `${lead} the ${OPEN}guests${CLOSE} arrive on ${OPEN}Friday${CLOSE}`

    expect(shown(snippet, 24)).toBe('…the walls before the guests arrive on Friday')
    expect(shown(snippet, 40)).toBe(`${lead} the guests arrive on Friday`)
    expect(shown(snippet)).toBe(`${lead} the guests arrive on Friday`)
    expect(shown(`${'長'.repeat(30)}${OPEN}京${CLOSE}都`, 24)).toBe(`…${'長'.repeat(12)}京都`)
    expect(shown(`${'長'.repeat(30)} ${OPEN}京${CLOSE}`, 24)).toBe(`…${'長'.repeat(11)} 京`)
    expect(shown(lead, 24)).toBe(lead)
  })

  it('keeps the whole text for a list with the room, except one too wide for any', () => {
    const cutWhenWide = (lead: string) => {
      const { container } = render(
        <SnippetHighlight snippet={`${lead}${OPEN}x${CLOSE}`} maxLead={24} wholeWhenWide />,
      )
      return container.querySelector('.hidden')?.textContent
    }
    expect(cutWhenWide('We agreed to paint the walls before the ')).toBe('We agreed to paint ')
    expect(cutWhenWide('長'.repeat(101))).toBeUndefined()
  })

  it('escapes literal `<` and `&` via React (text content, not parsed HTML)', () => {
    const { container } = render(<SnippetHighlight snippet={`a < b && c ${OPEN}x${CLOSE}`} />)
    expect(container.textContent).toBe('a < b && c x')
    // Verify the `<` did NOT spawn a stray element.
    expect(container.querySelectorAll('mark').length).toBe(1)
  })

  it('renders `<script>` payloads inert (no script execution, no <script> element)', () => {
    const { container } = render(<SnippetHighlight snippet="<script>alert(1)</script>" />)
    // React renders the entire string as text; no script element is created.
    expect(container.querySelector('script')).toBeNull()
    expect(container.textContent).toBe('<script>alert(1)</script>')
  })

  it('renders nothing for null snippet (empty wrapper span only)', () => {
    const { container } = render(<SnippetHighlight snippet={null} />)
    expect(container.textContent).toBe('')
    expect(container.querySelector('mark')).toBeNull()
  })

  it('does not throw on an unpaired OPEN sentinel', () => {
    expect(() =>
      render(<SnippetHighlight snippet={`before ${OPEN}unterminated end`} />),
    ).not.toThrow()
    // The literal dangling sentinel appears as text — verifies no mark
    // element was emitted.
    expect(screen.queryByText(/unterminated end/)).toBeTruthy()
  })
})

describe('markWords', () => {
  const marked = (text: string, typed: string) =>
    parseSnippet(markWords(text, typed))
      .filter((part) => part.marked)
      .map((part) => part.text)

  it.each([
    ['Node.js', 'nodejs', ['Node.js']],
    ["What's next?", 'whats next', ["What's next"]],
    ['Plans: Café (new) notes', 'cafe new', ['Café (new']],
    ['Red roses', 'roses red', ['Red', 'roses']],
    ['Node.js', 'node', ['Node']],
  ])('in %j marks for %j %j', (text, typed, words) => {
    expect(marked(text, typed)).toEqual(words)
  })
})
