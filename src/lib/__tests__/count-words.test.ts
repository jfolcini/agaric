import { describe, expect, it } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { countBlockWords } from '@/lib/count-words'

describe('countBlockWords', () => {
  it('counts words across multiple blocks', () => {
    const blocks = [
      makeBlock({ id: '1', content: 'hello world' }),
      makeBlock({ id: '2', content: 'foo bar baz' }),
    ]
    expect(countBlockWords(blocks)).toBe(5)
  })

  it('returns 0 for empty blocks array', () => {
    expect(countBlockWords([])).toBe(0)
  })

  it('handles blocks with null content', () => {
    const blocks = [
      makeBlock({ id: '1', content: null }),
      makeBlock({ id: '2', content: 'one two' }),
    ]
    expect(countBlockWords(blocks)).toBe(2)
  })

  it('handles blocks with empty string content', () => {
    const blocks = [makeBlock({ id: '1', content: '' }), makeBlock({ id: '2', content: '  ' })]
    expect(countBlockWords(blocks)).toBe(0)
  })

  it('leaves out the markers of Markdown', () => {
    const blocks = [
      makeBlock({ id: '1', content: '## Notes' }),
      makeBlock({ id: '2', content: '> 3 días – ok' }),
    ]
    expect(countBlockWords(blocks)).toBe(4)
  })

  it('handles blocks with extra whitespace', () => {
    const blocks = [makeBlock({ id: '1', content: '  hello   world  ' })]
    expect(countBlockWords(blocks)).toBe(2)
  })
})
