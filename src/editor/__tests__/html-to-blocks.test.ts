/**
 * Tests for the clipboard-HTML → Agaric-Markdown block converter (MVP).
 *
 * Drives the REAL Turndown configuration (`createInlineTurndown`) through the
 * DOM walk (`htmlBodyToOutline`) so the assertions cover the production
 * conversion, then verifies each emitted block's content re-parses into the
 * expected node via the editor's `parse`. How the blocks are written as the
 * Document text a paste sends is `html-to-document.test.ts`.
 */

import { describe, expect, it, vi } from 'vitest'

import { parseUsableHtmlBody } from '@/editor/clipboard-html'
import { htmlBodyToOutline, type OutlineBlock } from '@/editor/html-to-blocks'
import { createInlineTurndown } from '@/editor/inline-turndown'
import { parse } from '@/editor/markdown-serializer'

/** Convert an HTML fragment to the outline blocks via the real Turndown config. */
function convert(html: string): OutlineBlock[] {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  const { inline } = createInlineTurndown()
  return htmlBodyToOutline(body, inline)
}

// These used to drive `isUsableHtml`, a boolean wrapper that
// #3277 left with no production caller: `handlePaste` gates on
// `parseUsableHtmlBody(html)` directly (one parse, and it needs the body it
// returns). Worse, the wrapper's `typeof DOMParser === 'undefined'` regex
// fallback answered TRUE where production answers "not usable" and falls
// through to the plain-text path, so the block asserted a behaviour the app
// no longer had. Retargeted at the function `handlePaste` actually calls:
// a `null` return IS the "fall through to plain text" answer.
describe('parseUsableHtmlBody — handlePaste’s usability gate', () => {
  it('rejects empty payloads, without parsing them', () => {
    const domParse = vi.spyOn(DOMParser.prototype, 'parseFromString')
    expect(parseUsableHtmlBody('')).toBeNull()
    expect(domParse).not.toHaveBeenCalled()
    domParse.mockRestore()
  })

  it('rejects tag-free escaped plain text', () => {
    expect(parseUsableHtmlBody('just some plain text, no tags')).toBeNull()
  })

  it('rejects a bare wrapper with no visible text', () => {
    expect(
      parseUsableHtmlBody('<html><body><!--StartFragment--><!--EndFragment--></body></html>'),
    ).toBeNull()
    expect(parseUsableHtmlBody('<div></div>')).toBeNull()
  })

  it('accepts a real fragment with visible text, returning the parsed body', () => {
    const body = parseUsableHtmlBody('<p>hello <b>world</b></p>')
    expect(body).not.toBeNull()
    expect((body as ParentNode & { textContent: string }).textContent).toBe('hello world')
    expect(
      parseUsableHtmlBody(
        '<html><body><!--StartFragment--><h1>Hi</h1><!--EndFragment--></body></html>',
      ),
    ).not.toBeNull()
  })

  it('rejects everything when the platform has no DOMParser', () => {
    const original = globalThis.DOMParser
    // @ts-expect-error — deliberately removing the global to hit the guard.
    delete globalThis.DOMParser
    try {
      expect(parseUsableHtmlBody('<p>hello</p>')).toBeNull()
    } finally {
      globalThis.DOMParser = original
    }
  })
})

describe('htmlBodyToOutline — block structure', () => {
  it('converts paragraphs to plain blocks', () => {
    expect(convert('<p>First</p><p>Second</p>')).toEqual([
      { content: 'First', depth: 0 },
      { content: 'Second', depth: 0 },
    ])
  })

  it('converts an unordered list to one bullet block per item', () => {
    expect(convert('<ul><li>a</li><li>b</li></ul>')).toEqual([
      { content: 'a', depth: 0, listMarker: '- ' },
      { content: 'b', depth: 0, listMarker: '- ' },
    ])
  })

  it('converts an ordered list to numbered blocks', () => {
    expect(convert('<ol><li>one</li><li>two</li></ol>')).toEqual([
      { content: 'one', depth: 0, listMarker: '1. ' },
      { content: 'two', depth: 0, listMarker: '2. ' },
    ])
  })

  it('nests a child list one depth under its parent item', () => {
    const html = '<ul><li>parent<ul><li>child</li><li>child2</li></ul></li><li>sibling</li></ul>'
    expect(convert(html)).toEqual([
      { content: 'parent', depth: 0, listMarker: '- ' },
      { content: 'child', depth: 1, listMarker: '- ' },
      { content: 'child2', depth: 1, listMarker: '- ' },
      { content: 'sibling', depth: 0, listMarker: '- ' },
    ])
  })

  it('nests a child list WRAPPED in a div one depth under its parent item (#2024)', () => {
    // A nested list wrapped in a non-list element (common in web exports) is
    // stripped from the parent item's text by the recursive `querySelectorAll`
    // removal; the recursion must reach it too (via the nearest-descendant
    // walk) or its items are silently dropped (#1960 lossless-paste).
    const html =
      '<ul><li>parent<div><ul><li>child</li><li>child2</li></ul></div></li><li>sibling</li></ul>'
    expect(convert(html)).toEqual([
      { content: 'parent', depth: 0, listMarker: '- ' },
      { content: 'child', depth: 1, listMarker: '- ' },
      { content: 'child2', depth: 1, listMarker: '- ' },
      { content: 'sibling', depth: 0, listMarker: '- ' },
    ])
  })

  it('nests a doubly-wrapped child list at the right depth (#2024)', () => {
    const html = '<ol><li>parent<section><div><ol><li>child</li></ol></div></section></li></ol>'
    expect(convert(html)).toEqual([
      { content: 'parent', depth: 0, listMarker: '1. ' },
      { content: 'child', depth: 1, listMarker: '1. ' },
    ])
  })

  it('keeps deeper wrapped lists one level apart, not collapsed (#2024)', () => {
    // Grandchild list wrapped in a div inside the (also wrapped) child list:
    // each level must add exactly one depth, recursed once at the right level.
    const html = '<ul><li>a<div><ul><li>b<div><ul><li>c</li></ul></div></li></ul></div></li></ul>'
    expect(convert(html)).toEqual([
      { content: 'a', depth: 0, listMarker: '- ' },
      { content: 'b', depth: 1, listMarker: '- ' },
      { content: 'c', depth: 2, listMarker: '- ' },
    ])
  })

  it('descends into wrapper divs without creating extra blocks', () => {
    expect(convert('<div><p>wrapped</p></div>')).toEqual([{ content: 'wrapped', depth: 0 }])
  })

  it.each([
    '<ul><li>a</li><li>b</li><li></li></ul>',
    '<ul><li>a</li><li>b<ul><li><p>&nbsp;</p></li></ul></li></ul>',
  ])('drops an empty item a selection ends in: %s', (html) => {
    expect(convert(html).map((block) => block.content)).toEqual(['a', 'b'])
  })

  it('returns [] for whitespace-only / structurally-empty HTML', () => {
    expect(convert('<div>   </div>')).toEqual([])
  })
})

describe('htmlBodyToOutline — inline marks', () => {
  it('converts bold / italic / code / strike marks', () => {
    const blocks = convert('<p><b>bold</b> <i>italic</i> <code>code</code> <s>struck</s></p>')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.content).toBe('**bold** *italic* `code` ~~struck~~')
  })

  it('keeps an http(s) link as [text](url)', () => {
    const blocks = convert('<p>see <a href="https://example.com">site</a></p>')
    expect(blocks[0]?.content).toBe('see [site](https://example.com)')
  })
})

describe('htmlBodyToOutline — inline content outside a paragraph', () => {
  it.each([
    ['a lone link', '<a href="https://example.com">text</a>', ['[text](https://example.com)']],
    ['a lone mark', '<b>text</b>', ['**text**']],
    [
      'a link in loose text',
      'see <a href="https://example.com">site</a> now',
      ['see [site](https://example.com) now'],
    ],
    [
      'the space at the edge of a span',
      '<span>some </span><a href="https://example.com">link</a>',
      ['some [link](https://example.com)'],
    ],
    ['a line break, as in a paragraph', '<div>line1<br>line2</div>', ['line1\nline2']],
    ['text that reads as Markdown', '<div>__init__.py</div>', ['\\_\\_init\\_\\_.py']],
    ['a run after a paragraph', '<p>a</p><i>b</i> c<p>d</p>', ['a', '*b* c', 'd']],
    ['a run before a list', 'see <i>b</i><ul><li>c</li></ul>', ['see *b*', 'c']],
  ])('keeps %s', (_what, html, contents) => {
    expect(convert(html).map((block) => block.content)).toEqual(contents)
  })

  it.each([
    ['<b><p>a</p><p>b</p></b>', ['a', 'b']],
    ['<span><i>x</i> y<div>a</div></span>', ['*x* y', 'a']],
    ['<header><h2>a</h2>b</header>', ['## a', 'b']],
    ['a<b><p>b</p></b>c', ['a', 'b', 'c']],
    // Google Docs wraps a copied phrase in a `<b>` styled plain; bold inside such a tag stays.
    ['<b style="font-weight:normal;" id="docs-internal-guid-1"><span>plain</span></b>', ['plain']],
    ['<strong style="font-weight:400">a <b>b</b></strong>', ['a **b**']],
    ['<em style="font-weight:400">a</em>', ['*a*']],
    ['<span><b><ul><li>a</li><li>b</li></ul></b></span>', ['a', 'b']],
  ])('finds the blocks a wrapper holds: %s', (html, contents) => {
    expect(convert(html).map((block) => block.content)).toEqual(contents)
  })

  it('links the text of every block a link holds, and nothing empty', () => {
    const html = '<a href="https://example.com">\n<h3>a</h3>\n<p></p>\n<p>b <i>c</i></p>\n</a>'
    expect(convert(html).map((block) => block.content)).toEqual([
      '### [a](https://example.com)',
      '[b *c*](https://example.com)',
    ])
  })
})

describe('security guards', () => {
  it('drops a javascript: link to plain text (de-linked)', () => {
    const blocks = convert('<p>click <a href="javascript:alert(1)">here</a></p>')
    expect(blocks[0]?.content).toBe('click here')
    expect(blocks[0]?.content).not.toContain('javascript:')
    expect(blocks[0]?.content).not.toContain('(')
  })

  it('drops the scheme of a link outside a paragraph, and of one holding blocks', () => {
    expect(convert('<a href="javascript:alert(1)">x</a>')).toEqual([{ content: 'x', depth: 0 }])
    expect(convert('<a href="javascript:alert(1)"><p>x</p></a>')).toEqual([
      { content: 'x', depth: 0 },
    ])
  })

  it('drops a data: link to plain text', () => {
    const blocks = convert('<p><a href="data:text/html,<script>1</script>">x</a></p>')
    expect(blocks[0]?.content).toBe('x')
    expect(blocks[0]?.content).not.toContain('data:')
  })

  it('strips <script> content entirely', () => {
    const blocks = convert('<p>safe</p><script>alert("xss")</script>')
    const md = blocks.map((b) => b.content).join('\n')
    expect(md).toBe('safe')
    expect(md).not.toContain('alert')
  })

  it('strips <style> and <noscript> content', () => {
    const blocks = convert('<style>.x{color:red}</style><p>visible</p><noscript>nojs</noscript>')
    const md = blocks.map((b) => b.content).join('\n')
    expect(md).toBe('visible')
    expect(md).not.toContain('color')
    expect(md).not.toContain('nojs')
  })
})

describe('outline → pasted blocks', () => {
  it('gives a nested list its parent/child depths', () => {
    expect(convert('<ul><li>parent<ul><li>child</li></ul></li></ul>')).toEqual([
      { content: 'parent', depth: 0, listMarker: '- ' },
      { content: 'child', depth: 1, listMarker: '- ' },
    ])
  })

  it('emits a heading whose content re-parses to a heading node', () => {
    const [heading] = convert('<h2>Hello <b>bold</b></h2>')
    const markdown = heading?.content ?? ''
    expect(markdown).toBe('## Hello **bold**')
    const doc = parse(markdown)
    const block = doc.content?.[0]
    expect(block?.type).toBe('heading')
    expect((block as { attrs?: { level?: number } }).attrs?.level).toBe(2)
  })

  it('emits a paragraph whose marks survive a re-parse', () => {
    const doc = parse(convert('<p>a <b>b</b> c</p>')[0]?.content ?? '')
    const inline = doc.content?.[0]?.content ?? []
    // The bold run carries the bold mark.
    const bold = inline.find((n) => n.type === 'text' && (n as { text?: string }).text === 'b') as
      | { marks?: Array<{ type: string }> }
      | undefined
    expect(bold?.marks?.some((m) => m.type === 'bold')).toBe(true)
  })
})

// ── #1439 Phase 2: tables, code fences, images, blockquotes, task lists ───────

/**
 * Drive a single fragment through the DOM walk, then `parse` each block's
 * content, and return each block's content with its reparsed top-level node.
 */
function pasteRoundTrip(html: string): { content: string; node: ReturnType<typeof parse> }[] {
  return convert(html).map((b) => ({ content: b.content, node: parse(b.content) }))
}

describe('htmlBodyToOutline — tables (Phase 2)', () => {
  it('emits a single GFM pipe-table block that re-parses to one table node', () => {
    const html =
      '<table><thead><tr><th>H1</th><th>H2</th></tr></thead>' +
      '<tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></tbody></table>'
    const blocks = convert(html)
    expect(blocks).toHaveLength(1)
    // One block; its content is multi-line GFM with a separator row.
    expect(blocks[0]?.content).toBe('| H1 | H2 |\n| --- | --- |\n| a | b |\n| c | d |')

    // The multi-line block survives the line-oriented outline as ONE block …
    const round = pasteRoundTrip(html)
    expect(round).toHaveLength(1)
    expect(round[0]?.content).toContain('\n') // newlines restored
    // … and re-parses to a single table node with the right shape.
    const doc = round[0]?.node
    const table = doc?.content?.[0]
    expect(table?.type).toBe('table')
    expect((table as unknown as { content?: unknown[] }).content).toHaveLength(3) // header + 2 data rows
  })

  it("keeps each column's cell alignment in the delimiter row (#6277)", () => {
    const html =
      '<table><tr><th align="right">H1</th><th style="text-align: center">H2</th><th>H3</th><th>H4</th></tr>' +
      '<tr><td>a</td><td>b</td><td align="left">c</td><td>d</td></tr></table>'
    expect(convert(html)[0]?.content).toBe(
      '| H1 | H2 | H3 | H4 |\n| ---: | :---: | :--- | --- |\n| a | b | c | d |',
    )
  })

  it('escapes a literal pipe inside a cell so it is not a column boundary', () => {
    const blocks = convert('<table><tr><td>a|b</td><td>c</td></tr></table>')
    expect(blocks[0]?.content).toContain('a\\|b')
    // Re-parses to a single 2-column row (the escaped pipe stays in the cell).
    const doc = parse(blocks[0]?.content ?? '')
    const table = doc.content?.[0] as unknown as { content?: { content?: unknown[] }[] } | undefined
    const row = table?.content?.[0]
    expect(row?.content).toHaveLength(2)
  })

  it('escapes a trailing backslash so it cannot escape the column delimiter', () => {
    // A literal `\` at the end of a cell must not shield the next `|` separator
    // (CodeQL js/incomplete-sanitization). Backslash is escaped first → `\\`.
    const blocks = convert('<table><tr><td>a\\</td><td>b</td></tr></table>')
    expect(blocks[0]?.content).toContain('a\\\\')
    // Re-parses to a single 2-column row — the delimiter survived.
    const doc = parse(blocks[0]?.content ?? '')
    const table = doc.content?.[0] as unknown as { content?: { content?: unknown[] }[] } | undefined
    const row = table?.content?.[0]
    expect(row?.content).toHaveLength(2)
  })
})

describe('htmlBodyToOutline — fenced code blocks (Phase 2)', () => {
  it('emits a fenced block carrying the language from a language-xxx class', () => {
    const html = '<pre><code class="language-ts">const x = 1\nconst y = 2</code></pre>'
    const blocks = convert(html)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.content).toBe('```ts\nconst x = 1\nconst y = 2\n```')

    const doc = parse(blocks[0]?.content ?? '')
    const code = doc.content?.[0]
    expect(code?.type).toBe('codeBlock')
    expect((code as unknown as { attrs?: { language?: string } }).attrs?.language).toBe('ts')
    expect((code as unknown as { content?: { text?: string }[] }).content?.[0]?.text).toBe(
      'const x = 1\nconst y = 2',
    )
  })

  it('grows the fence past a backtick run inside the code so it cannot close early', () => {
    const html = '<pre><code>a ``` b</code></pre>'
    const content = convert(html)[0]?.content ?? ''
    // Fence is at least 4 backticks (longer than the inner ``` run).
    expect(content.startsWith('````')).toBe(true)
    const doc = parse(content)
    const code = doc.content?.[0]
    expect(code?.type).toBe('codeBlock')
    expect(
      (code as unknown as { content?: { text?: string }[] } | undefined)?.content?.[0]?.text,
    ).toBe('a ``` b')
  })

  it('survives the outline round-trip as one code block', () => {
    const round = pasteRoundTrip('<pre><code class="language-js">line1\nline2</code></pre>')
    expect(round).toHaveLength(1)
    expect(round[0]?.node.content?.[0]?.type).toBe('codeBlock')
  })
})

describe('htmlBodyToOutline — code and cells other programs wrote', () => {
  const VSCODE = 'font-family: Menlo, monospace; white-space: pre;'
  it.each([
    ['one line of VS Code', `<div style="${VSCODE}"><div>total += x</div></div>`, 'total += x'],
    [
      'one line of VS Code with its line break',
      `<div style="${VSCODE}"><div>total += x</div><br></div>`,
      'total += x',
    ],
    [
      'lines in another font',
      '<div style="font-family: Arial; white-space: pre;"><div>a</div><div>b</div></div>',
      'a|b',
    ],
    [
      'lines in a monospace font that wrap',
      '<div style="font-family: monospace;"><div>a</div><div>b</div></div>',
      'a|b',
    ],
    [
      'a line for each element of a code block, one empty',
      '<pre><div>a</div><div><br></div><div><div>  b</div></div></pre>',
      '```\na\n\n  b\n```',
    ],
    ['a cell of two paragraphs', '<table><tr><td><p>a</p><p>b</p></td></tr></table>', 'a|b'],
    ['a heading cell alone', '<table><tr><th>a</th></tr></table>', 'a'],
    [
      'an emoji of another chat, by its name',
      'go <img alt=":wave::skin-tone-4:" src="https://x.example/1f44b-1f3fd.png"> now',
      'go 👋🏽 now',
    ],
    [
      'a picture',
      'go <img alt="map" src="https://x.example/a.png">',
      'go|![map](https://x.example/a.png)',
    ],
  ])('%s', (_, html, blocks) => {
    expect(
      convert(html)
        .map(({ content }) => content)
        .join('|'),
    ).toBe(blocks)
  })
})

describe('htmlBodyToOutline — images (Phase 2)', () => {
  it('emits ![alt](src) for a block-level http(s) image', () => {
    const blocks = convert('<img src="https://x.com/c.png" alt="cat">')
    expect(blocks).toEqual([{ content: '![cat](https://x.com/c.png)', depth: 0 }])
    const doc = parse(blocks[0]?.content ?? '')
    expect(doc.content?.[0]?.content?.[0]).toEqual({
      type: 'image',
      attrs: { alt: 'cat', src: 'https://x.com/c.png' },
    })
  })

  it('DROPS a javascript: image src (no block emitted)', () => {
    expect(convert('<img src="javascript:alert(1)" alt="x">')).toEqual([])
  })

  it('DROPS a data: image src (no block emitted)', () => {
    expect(convert('<img src="data:image/png;base64,AAAA" alt="x">')).toEqual([])
  })

  it('drops the src of an INLINE image with a javascript: scheme, keeping only alt', () => {
    // An inline image (inside a paragraph) goes through Turndown's safeImage rule.
    const blocks = convert('<p>see <img src="javascript:alert(1)" alt="bad"> here</p>')
    expect(blocks[0]?.content).not.toContain('javascript:')
    expect(blocks[0]?.content).not.toContain('](') // no image markdown emitted
    expect(blocks[0]?.content).toContain('bad') // alt text survives
  })

  it('keeps the address of a link or an image that holds a space', () => {
    const blocks = convert(
      '<p><a href="https://x.com/a b">a</a> <img src="https://x.com/c d.png" alt="cat"></p>',
    )
    expect(blocks[0]?.content).toBe('[a](https://x.com/a b) ![cat](https://x.com/c d.png)')
  })

  it('keeps an inline http(s) image as ![alt](src)', () => {
    const blocks = convert('<p><img src="https://x.com/c.png" alt="cat"></p>')
    expect(blocks[0]?.content).toBe('![cat](https://x.com/c.png)')
  })

  it('escapes ] and \\ in an inline image alt so it cannot inject markdown', () => {
    // A crafted alt must not break out of ![alt](src) to smuggle a second image
    // with a javascript: src that bypasses isValidHttpUrl.
    const blocks = convert('<p><img src="https://x.com/ok.png" alt="](javascript:xss) ![fake"></p>')
    const content = blocks[0]?.content ?? ''
    // The leading `]` is escaped to `\]`, so the alt span is not closed early
    // and the only image src is the safe https one.
    expect(content).toBe('![\\](javascript:xss) ![fake](https://x.com/ok.png)')
  })
})

describe('htmlBodyToOutline — blockquotes (Phase 2)', () => {
  it('emits a > -prefixed block that re-parses to a blockquote node', () => {
    const blocks = convert('<blockquote><p>quoted line</p></blockquote>')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.content).toBe('> quoted line')
    const doc = parse(blocks[0]?.content ?? '')
    expect(doc.content?.[0]?.type).toBe('blockquote')
  })

  it('prefixes every inner line of a multi-paragraph quote', () => {
    const content = convert('<blockquote><p>one</p><p>two</p></blockquote>')[0]?.content ?? ''
    expect(content).toBe('> one\n> two')
    expect(parse(content).content?.[0]?.type).toBe('blockquote')
  })
})

describe('htmlBodyToOutline — task lists (Phase 2)', () => {
  it('emits TODO / DONE task items for a checkbox list (checked + unchecked)', () => {
    const html =
      '<ul>' +
      '<li><input type="checkbox"> todo item</li>' +
      '<li><input type="checkbox" checked> done item</li>' +
      '</ul>'
    expect(convert(html)).toEqual([
      { content: 'todo item', depth: 0, listMarker: '- ', todoState: 'TODO' },
      { content: 'done item', depth: 0, listMarker: '- ', todoState: 'DONE' },
    ])
  })

  it('recurses into a task list WRAPPED in a div inside a task item (#2024)', () => {
    // The nested task list lives inside a <div>, so the direct-children
    // recursion missed it; the nearest-descendant walk must still visit it.
    const html =
      '<ul>' +
      '<li><input type="checkbox"> parent' +
      '<div><ul><li><input type="checkbox" checked> child</li></ul></div>' +
      '</li>' +
      '</ul>'
    expect(convert(html)).toEqual([
      { content: 'parent', depth: 0, listMarker: '- ', todoState: 'TODO' },
      { content: 'child', depth: 1, listMarker: '- ', todoState: 'DONE' },
    ])
  })

  it('recurses into a plain list wrapped in a div under a task item (#2024)', () => {
    const html =
      '<ul>' +
      '<li><input type="checkbox" checked> parent' +
      '<div><ul><li>plain child</li></ul></div>' +
      '</li>' +
      '</ul>'
    expect(convert(html)).toEqual([
      { content: 'parent', depth: 0, listMarker: '- ', todoState: 'DONE' },
      { content: 'plain child', depth: 1, listMarker: '- ' },
    ])
  })

  it('keeps the checkboxes of a task list nested under a plain item', () => {
    const html =
      '<ul><li>plain parent<ul>' +
      '<li><input type="checkbox"> todo child</li>' +
      '<li><input type="checkbox" checked> done child</li>' +
      '</ul></li></ul>'
    expect(convert(html)).toEqual([
      { content: 'plain parent', depth: 0, listMarker: '- ' },
      { content: 'todo child', depth: 1, listMarker: '- ', todoState: 'TODO' },
      { content: 'done child', depth: 1, listMarker: '- ', todoState: 'DONE' },
    ])
  })

  it('nests a list written directly inside a list under the item before it', () => {
    // Google Docs and Word write a sub-list as a sibling of its parent item.
    expect(convert('<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>')).toEqual([
      { content: 'a', depth: 0, listMarker: '- ' },
      { content: 'b', depth: 1, listMarker: '- ' },
      { content: 'c', depth: 0, listMarker: '- ' },
    ])
    expect(convert('<ul><li><input type="checkbox"> a</li><ol><li>b</li></ol></ul>')).toEqual([
      { content: 'a', depth: 0, listMarker: '- ', todoState: 'TODO' },
      { content: 'b', depth: 1, listMarker: '1. ' },
    ])
  })

  it('a non-task <ul> still produces plain bullets (no regression)', () => {
    expect(convert('<ul><li>a</li><li>b</li></ul>')).toEqual([
      { content: 'a', depth: 0, listMarker: '- ' },
      { content: 'b', depth: 0, listMarker: '- ' },
    ])
  })
})

describe('multi-line blocks (Phase 2)', () => {
  it('keeps a multi-line table as ONE block with its newlines', () => {
    const html = '<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>'
    const blocks = convert(html)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.content.split('\n')).toHaveLength(3)
  })
})

// ── #1960: "Turn into" styles — HTML paste parity ────────────────────────────
// Every block style the "Turn into" menu can apply that ALSO has an HTML
// representation must survive an HTML paste: the clipboard fragment must walk
// to markdown that re-parses to the correct block node (the hard
// constraint covers the HTML paste/export path, not just markdown). Callout has
// no standard HTML element, so it is intentionally absent here — it is reached
// via markdown (`> [!INFO]`) and the slash/turn-into path, both covered by the
// markdown round-trip suite. A list item's style is its `listStyle`, not a node
// in its content: `html-to-document.test.ts` pins `<ul>` and `<ol>`.
describe('"Turn into" styles — HTML paste parity (#1960)', () => {
  /** First top-level node type produced by pasting a single-block fragment. */
  function firstNodeType(html: string): string | undefined {
    return pasteRoundTrip(html)[0]?.node.content?.[0]?.type
  }

  it('paragraph: <p> → paragraph node', () => {
    expect(firstNodeType('<p>plain text</p>')).toBe('paragraph')
  })

  it('heading: <h1>/<h2>/<h3> → heading node with matching level', () => {
    for (const level of [1, 2, 3] as const) {
      const block = pasteRoundTrip(`<h${level}>Title</h${level}>`)[0]
      const node = block?.node.content?.[0]
      expect(node?.type).toBe('heading')
      expect((node as { attrs?: { level?: number } }).attrs?.level).toBe(level)
    }
  })

  it('quote: <blockquote> → blockquote node (no callout type)', () => {
    const node = pasteRoundTrip('<blockquote>quoted</blockquote>')[0]?.node.content?.[0]
    expect(node?.type).toBe('blockquote')
    expect((node as { attrs?: { calloutType?: string } }).attrs?.calloutType).toBeFalsy()
  })

  it('code block: <pre><code> → codeBlock node', () => {
    expect(firstNodeType('<pre><code>const x = 1</code></pre>')).toBe('codeBlock')
  })

  it('divider: <hr> → horizontalRule node (not dropped)', () => {
    const blocks = pasteRoundTrip('<p>a</p><hr><p>b</p>')
    // The divider is preserved between the two paragraphs (regression guard:
    // it used to be silently dropped, merging the surrounding blocks).
    const types = blocks.map((b) => b.node.content?.[0]?.type)
    expect(types).toEqual(['paragraph', 'horizontalRule', 'paragraph'])
  })
})
