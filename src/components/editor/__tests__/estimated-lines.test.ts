import { describe, expect, it } from 'vitest'

import { estimatedLines, estimatedRowHeight } from '@/components/editor/estimated-lines'

const DESKTOP = 1280
const PHONE = 390

it('goes by the room the view has, not the window', () => {
  const view = document.createElement('main')
  view.id = 'main-content'
  document.body.append(view)
  const heightIn = (width: number) => {
    Object.defineProperty(view, 'clientWidth', { value: width, configurable: true })
    return estimatedRowHeight('x'.repeat(78), 0)
  }
  expect(heightIn(PHONE)).toContain('* 2 +')
  expect(heightIn(DESKTOP)).toContain('* 1 +')
  view.remove()
})

describe('estimatedLines', () => {
  it.each([
    ['an empty block', '', 1],
    ['a line that fits', 'x'.repeat(84), 1],
    ['a line that wraps', 'x'.repeat(85), 2],
    ['two short lines', 'one\ntwo', 2],
    ['a link by its words', `[Article](https://example.org/${'x'.repeat(200)}) read later`, 1],
  ])('%s', (_name, text, lines) => {
    expect(estimatedLines(text, DESKTOP, 0)).toBe(lines)
  })

  it('wraps sooner on a phone', () => {
    expect(estimatedLines('x'.repeat(78), PHONE, 0)).toBe(2)
  })

  it('wraps sooner under other blocks, whose indents narrow the line', () => {
    expect(estimatedLines('x'.repeat(84), DESKTOP, 5)).toBe(2)
  })

  it('counts the lines of code as they are, and the frame round them', () => {
    const code = `\`\`\`js\n${'x'.repeat(200)}\nb\nc\n\`\`\``
    expect(estimatedLines(code, DESKTOP, 0)).toBe(5)
  })

  it('counts a table by its rows, less the rule under its head', () => {
    const rows = estimatedLines('| a | b |\n| --- | :-: |\n| 1 | 2 |', DESKTOP, 0)
    expect(rows).toBeCloseTo(2 * estimatedLines('| a | b |', DESKTOP, 0))
  })

  it('makes a heading taller than a line of text', () => {
    expect(estimatedLines('## Garden', DESKTOP, 0)).toBeGreaterThan(1)
    expect(estimatedLines('#garden', DESKTOP, 0)).toBe(1)
  })
})
