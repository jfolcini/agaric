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

  it('keeps the backslashes of Windows paths on several lines, and the Markdown beside them', () => {
    const text = outsideText('C:\\.ssh\\a **now**\nD:\\_b\n\\\\srv\\_x\n- %APPDATA%\\_y\n\\*z\\*')
    const read = parsePastedText(text).map((block) => linesIn(block.content))
    expect(read).toEqual(['C:\\.ssh\\a now\nD:\\_b\n\\\\srv\\_x', '%APPDATA%\\_y\n*z*'])
  })

  it.each(['$$ Italian', '$$$ deals', 'x = $$\n1\n$$'])(
    'reads the list and the path under %j, which is no equation',
    (line) => {
      expect(outsideText(`${line}\n• a\nC:\\.b`)).toBe(`${line}\n- a\nC:\\\\.b`)
    },
  )

  it('keeps a Windows path beside code, and in a table’s row with a pipe in a cell', () => {
    expect(outsideText('```\nC:\\.a\n```\nC:\\.b')).toBe('```\nC:\\.a\n```\nC:\\\\.b')
    expect(outsideText('| a | b |\n| --- | --- |\n| C:\\.a | c \\| d |')).toBe(
      '| a | b |\n| --- | --- |\n| C:\\\\.a | c \\| d |',
    )
  })

  it('leaves the address in an HTML tag of an indented line as text', () => {
    const html = '<ul>\n  <li><a href="https://a.b/d">text</a></li>\n  <li>https://a.b</li>\n</ul>'
    const [block] = parsePastedText(outsideText(html))
    expect(linesIn(block?.content ?? '')).toBe(html)
    const links = JSON.stringify(parse(block?.content ?? '')).match(/"href":"[^"]*"/g)
    expect(links).toEqual(['"href":"https://a.b"'])
  })

  it('makes a link of an address in an indented line', () => {
    const address = 'https://a.b/c_d_e'
    const [block] = parsePastedText(outsideText(`Links\n    x = ${address}, and\n\n    b_1()`))
    const [paragraph] = parse(block?.content ?? '').content ?? []
    const linked = (paragraph?.content ?? []).filter((node) => 'marks' in node && node.marks)
    expect(linked).toEqual([
      { type: 'text', text: address, marks: [{ type: 'link', attrs: { href: address } }] },
    ])
  })

  it.each([
    'a\n\nb',
    'one\ntwo\n  three',
    '- a\n  b\n\n  c\n  - d',
    'Step\n    1. a\n    2. b',
    '```\n• a\n```',
    '~~~\ncd C:\\.a\n~~~\nb',
    '> ```\n> C:\\.a\n> ```\nb',
    '1. ```js\n   cd C:\\.a\n   ```\nb',
    '- [ ] ```\n  cd C:\\.a\n  ```\nb',
    '$$C:\\alpha$$\nb',
    '- $$\n  C:\\alpha\n  $$\nb',
    '```\nC:\\.a\nb',
    'note\n  a:: b\n  c:: d',
    '# Setup\n    npm i\n    npm start\n\n## Next',
    'Dear Ann,\n  thanks for the [link](https://a.b).\n  See you.',
    'Links:\n  https://a.b/c\n  https://a.b/d',
    'Note:\n  this **matters**\n  a lot',
    'path:: C:\\.a\nb',
    '$$\nC:\\alpha\n$$',
    'C:\\\\.a\nb',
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
