/** What plain text of another program is read as. */

import { describe, expect, it } from 'vitest'

import { parse } from '@/editor/markdown-serializer'
import { asLinesOf, outsideText } from '@/editor/pasted-text'
import { parsePastedText } from '@/editor/source-buffer-document'

/** The lines `text` holds as one paragraph, a hard break between two. */
function linesIn(text: string): string {
  const [paragraph] = parse(text).content ?? []
  return (paragraph?.content ?? [])
    .map((node) => (node.type === 'text' ? (node as { text: string }).text : '\n'))
    .join('')
}

describe('outsideText', () => {
  it('reads lines after a bullet as list items, a nested one under its own', () => {
    const text = outsideText('Buy:\n• milk\n\t◦ whole\n\t◦ raw\n•\tbread')

    expect(parsePastedText(text).map((b) => [b.depth, b.content, b.listStyle])).toEqual([
      [0, 'Buy:', null],
      [0, 'milk', 'bullet'],
      [1, 'whole', 'bullet'],
      [1, 'raw', 'bullet'],
      [0, 'bread', 'bullet'],
    ])
  })

  it.each([
    ['Python', 'def f(a):\n    # sum\n    b = a * 2 * a\n\n    return __b__[0]'],
    ['JavaScript', 'if (x) {\n\tlog(`$' + '{x}`)\n\n\t<b>x</b>\n\ty_z_w()\n}'],
    ['a comment', '/**\n * Adds.\n * - [a](https://a.b)\n */\nfunction f() {\n  return 1\n}'],
    ['a config', 'server:\n  port: 80\n  hosts:\n    \\d+.example'],
  ])('keeps %s one block with its lines and indentation', (_, code) => {
    const blocks = parsePastedText(outsideText(`${code}\n`))

    expect(blocks).toHaveLength(1)
    expect(linesIn(blocks[0]?.content ?? '')).toBe(code)
  })

  it.each([
    'a\n\nb',
    'one\ntwo\n  three',
    '- a\n  b\n\n  c\n  - d',
    'Step\n    1. a\n    2. b',
    '```\n• a\n```',
    'note\n  a:: b\n  c:: d',
    '# Setup\n    npm i\n    npm start\n\n## Next',
    'Dear Ann,\n  thanks for the [link](https://a.b).\n  See you.',
    'Links:\n  https://a.b/c\n  https://a.b/d',
    'Note:\n  this **matters**\n  a lot',
  ])('leaves %j as it is', (text) => {
    expect(outsideText(text)).toBe(text)
  })
})

describe('asLinesOf', () => {
  const LINES = 'Alpha\nBeta\n\nGamma\n'

  it.each([
    ['DOING' as const, 'none' as const, '- [/] Alpha\n- [/] Beta\n- [/] Gamma'],
    [null, 'bullet' as const, '- Alpha\n- Beta\n- Gamma'],
    [null, 'ordered' as const, '1. Alpha\n1. Beta\n1. Gamma'],
    [null, 'none' as const, LINES],
  ])('makes each line one like the block it goes in: %s %s', (state, style, text) => {
    expect(asLinesOf(LINES, state, style)).toBe(text)
  })

  it.each(['Alpha', '- [x] a\n- [ ] b', '# a\nb', '> a\nb', 'a\n\n| b |\n| --- |'])(
    'leaves %j as it is',
    (text) => {
      expect(asLinesOf(text, 'TODO', 'none')).toBe(text)
    },
  )
})
