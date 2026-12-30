import { beforeEach, describe, expect, it } from 'vitest'

import {
  copiedForms,
  copiedTextForms,
  linkForms,
  markdownOf,
  plainTextOf,
} from '@/editor/block-clipboard'
import { parse } from '@/editor/markdown-serializer'
import { copiedDocumentText } from '@/editor/pasted-input'
import { useResolveStore } from '@/stores/resolve'

const PAGE = '01HZX9P3QABCDEF0123456789A'

/** The HTML a copy of `documentText` gives other apps, without what carries it to Agaric. */
const body = (documentText: string): string =>
  copiedForms(documentText)
    .html.replace(/^<meta charset="utf-8"><div data-agaric-blocks="[^"]*">/, '')
    .replace(/<\/div>$/, '')

/** What Agaric reads from a paste of `html`. */
function pasted(html: string): string | null {
  return copiedDocumentText(html, '')
}

beforeEach(() => {
  useResolveStore.setState({ resolveTitle: (id) => (id === PAGE ? 'Paris' : id) })
})

describe('the HTML of a copy', () => {
  it.each([
    [
      'items nested by depth',
      '- one\n  - two\n- three\n',
      '<ul><li>one<ul><li>two</li></ul></li><li>three</li></ul>',
    ],
    ['a numbered list', '1. one\n2. two\n', '<ol><li>one</li><li>two</li></ol>'],
    [
      'a paragraph with a block under it as an item',
      'one\n\n  + two\n',
      '<ul><li>one<ul><li>two</li></ul></li></ul>',
    ],
    [
      'tasks with their checkbox',
      '- [x] done\n- [ ] open\n',
      '<ul><li><input type="checkbox" checked disabled> done</li><li><input type="checkbox" disabled> open</li></ul>',
    ],
    ['a heading and a paragraph on their own', '## Title\n\ntext\n', '<h2>Title</h2><p>text</p>'],
    [
      'bold, code and a link',
      '**b** `c` [x](https://e.org/?a=1&b=2)\n',
      '<p><strong>b</strong> <code>c</code> <a href="https://e.org/?a=1&amp;b=2">x</a></p>',
    ],
    ['a page link by its title', `[[${PAGE}]]\n`, '<p>Paris</p>'],
    [
      'code as written, its markup escaped',
      '```\na < b\n**c**\n```\n',
      '<pre><code>a &lt; b\n**c**</code></pre>',
    ],
    [
      'footnotes by number, a note as `1. `',
      'a[^b] c[^x]\n\n[^x]: **two**\n\n[^b]: one\n\n[^z]: unused\n',
      '<p>a<sup>1</sup> c<sup>2</sup></p><p>2. <strong>two</strong></p><p>1. one</p><p>z. unused</p>',
    ],
  ])('%s', (_name, documentText, html) => {
    expect(body(documentText)).toBe(html)
    expect(pasted(copiedForms(documentText).html)).toBe(documentText)
  })

  it('has no classes, styles or ids', () => {
    expect(copiedForms('- **one**\n  - [ ] two\n').html).not.toMatch(/\s(?:class|style|id)=/)
  })

  it('carries the Document text, whatever is in it', () => {
    const documentText = '- [ ] "é" 日本 🎉 <b>\n  priority:: 1\n'
    expect(pasted(copiedForms(documentText).html)).toBe(documentText)
    expect(pasted('<p>from elsewhere</p>')).toBeNull()
  })
})

describe('plain text and Markdown', () => {
  const documentText = `1. **one**\n   - [ ] two [[${PAGE}]]\n2. three\n\n## Title\n`

  it('plain text has markers, two spaces a level, and no formatting', () => {
    expect(plainTextOf(documentText)).toBe('1. one\n  - [ ] two Paris\n2. three\n\nTitle\n')
  })

  it('Markdown keeps the formatting, and names what only Agaric can look up', () => {
    expect(markdownOf(documentText)).toBe(
      '1. **one**\n   - [ ] two [[Paris]]\n2. three\n\n## Title\n',
    )
  })

  it('a plain child is a `- ` item, not the `+ ` of the Document text', () => {
    expect(plainTextOf('one\n\n  + two\n')).toBe('- one\n  - two\n')
    expect(markdownOf('one\n\n  + two\n')).toBe('- one\n  - two\n')
  })
})

describe('text inside a block, and a link to one', () => {
  it('a few words are words, with their formatting for other apps', () => {
    const { html, text } = copiedTextForms(parse('two **words**'), 'two **words**')
    expect(html).toContain('>two <strong>words</strong></div>')
    expect(text).toBe('two words')
    expect(pasted(html)).toBe('two **words**')
  })

  it('a link has the address elsewhere, the first line as its name, and is a reference here', () => {
    const { documentText, html, text } = linkForms('ID', 'a **b**\nmore')
    expect(text).toBe('agaric://block/ID')
    expect(html).toContain('<a href="agaric://block/ID">a b</a>')
    expect(documentText).toBe('((ID))')
    expect(linkForms('ID', '').html).toContain('>agaric://block/ID</a>')
  })
})
