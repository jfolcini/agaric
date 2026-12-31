import { describe, expect, it } from 'vitest'

import { estimatedLines } from '@/components/editor/estimated-lines'

const DESKTOP = 1280
const PHONE = 390

describe('estimatedLines', () => {
  it.each([
    ['an empty block', '', 1],
    ['a line that fits', 'x'.repeat(84), 1],
    ['a line that wraps', 'x'.repeat(85), 2],
    ['two short lines', 'one\ntwo', 2],
    ['a link by its words', `[Article](https://example.org/${'x'.repeat(200)}) read later`, 1],
  ])('%s', (_name, text, lines) => {
    expect(estimatedLines(text, DESKTOP)).toBe(lines)
  })

  it('wraps sooner on a phone', () => {
    expect(estimatedLines('x'.repeat(84), PHONE)).toBe(2)
  })

  it('counts the lines of code as they are, and the frame round them', () => {
    const code = `\`\`\`js\n${'x'.repeat(200)}\nb\nc\n\`\`\``
    expect(estimatedLines(code, DESKTOP)).toBe(5)
  })

  it('counts a table by its rows, less the rule under its head', () => {
    const rows = estimatedLines('| a | b |\n| --- | :-: |\n| 1 | 2 |', DESKTOP)
    expect(rows).toBeCloseTo(2 * estimatedLines('| a | b |', DESKTOP))
  })

  it('makes a heading taller than a line of text', () => {
    expect(estimatedLines('## Garden', DESKTOP)).toBeGreaterThan(1)
    expect(estimatedLines('#garden', DESKTOP)).toBe(1)
  })
})
