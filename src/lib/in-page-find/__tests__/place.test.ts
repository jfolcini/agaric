/**
 * Where in-page find starts and where it leaves you. The parts that read the
 * screen (what is visible) are covered by `e2e/in-page-find.spec.ts`.
 */

import { afterEach, describe, expect, it } from 'vitest'

import { parse } from '@/editor/markdown-serializer'
import { blockId, openPage } from '@/editor/page-mode/__tests__/page-mode-fixtures'
import { blockFindText, blockPointAt } from '@/lib/in-page-find/block-text'
import { collectTextNodes, compileQuery, walkSync } from '@/lib/in-page-find/matcher'
import {
  blockMatchSpan,
  domIndexFrom,
  selectDomMatch,
  startAtMatch,
} from '@/lib/in-page-find/place'

const TAG = '01TAG000000000000000000TAG'
const resolveTitle = (id: string) => (id === TAG ? 'urgent' : id)

let editor: ReturnType<typeof openPage> | null = null

afterEach(() => {
  editor?.destroy()
  editor = null
  document.body.replaceChildren()
})

function page(html: string): HTMLElement {
  document.body.innerHTML = `<div data-testid="page">${html}</div>`
  return document.body.firstElementChild as HTMLElement
}

function matchesIn(container: HTMLElement, query: string) {
  const compiled = compileQuery(query, { caseSensitive: false, wholeWord: false, isRegex: false })
  if (compiled.kind !== 'literal') throw new Error(compiled.kind)
  return walkSync(collectTextNodes(container), compiled).matches
}

describe('blockMatchSpan', () => {
  const spanOf = (content: string, words: string) => {
    const start = blockFindText(content, resolveTitle).indexOf(words)
    expect(start).toBeGreaterThanOrEqual(0)
    return blockMatchSpan(content, { start, end: start + words.length }, resolveTitle)
  }

  it('counts the text of the document, not its marks', () => {
    expect(spanOf('a **bold** word', 'bold word')).toEqual({
      from: { textOffset: 2, bias: 'after' },
      to: { textOffset: 11, bias: 'before' },
    })
  })

  it('counts nothing for a chip before the match', () => {
    // The document's own text: "see " + " today".
    expect(parse(`see #[${TAG}] today`).content?.[0]?.content).toHaveLength(3)
    expect(spanOf(`see #[${TAG}] today`, 'today')).toEqual({
      from: { textOffset: 5, bias: 'after' },
      to: { textOffset: 10, bias: 'before' },
    })
  })

  it('is the point after a chip the match is in', () => {
    const after = { textOffset: 4, bias: 'after' }
    expect(spanOf(`see #[${TAG}] today`, 'urgent')).toEqual({ from: after, to: after })
  })
})

describe('domIndexFrom', () => {
  it('is the first match at or after the point, and -1 past the last', () => {
    const container = page('<p>one two one</p><p>one</p>')
    const matches = matchesIn(container, 'one')
    const point = document.createRange()
    const [first, second] = collectTextNodes(container)

    point.setStart(first as Text, 0)
    expect(domIndexFrom(matches, point)).toBe(0)
    point.setStart(first as Text, 1)
    expect(domIndexFrom(matches, point)).toBe(1)
    point.setStart(second as Text, 0)
    expect(domIndexFrom(matches, point)).toBe(2)
    point.setStart(second as Text, 1)
    expect(domIndexFrom(matches, point)).toBe(-1)
  })

  it('is the first match without a point, or with one in a page that is gone', () => {
    const gone = document.createRange()
    gone.setStart(collectTextNodes(page('<p>one</p>'))[0] as Text, 1)
    const matches = matchesIn(page('<p>one</p>'), 'one')

    expect(domIndexFrom(matches, null)).toBe(0)
    expect(domIndexFrom(matches, gone)).toBe(0)
    expect(domIndexFrom([], null)).toBe(-1)
  })
})

describe('startAtMatch', () => {
  it('is where the match starts, with no scroll place to go back to', () => {
    expect(startAtMatch({ blockId: 'B', start: 4, end: 9 })).toEqual({
      block: { blockId: 'B', offset: 4 },
      point: null,
      scrollTop: null,
    })
    const [match] = matchesIn(page('<p>a word</p>'), 'word')
    if (!match) throw new Error('no match')
    const { block, point } = startAtMatch(match)
    expect(block).toBeNull()
    expect([point?.startContainer, point?.startOffset]).toEqual([match.node, 2])
  })
})

describe('blockPointAt', () => {
  const caretIn = (node: Node, offset: number) => {
    const caret = document.createRange()
    caret.setStart(node, offset)
    return caret
  }

  it("counts the block's text before the caret", () => {
    const container = page(
      '<li data-block-id="B">3<div data-testid="block-static">one <b>two</b></div></li>',
    )
    const bold = container.querySelector('b')?.firstChild as Text
    expect(blockPointAt(caretIn(bold, 2))).toEqual({ blockId: 'B', offset: 6 })
  })

  it('is null outside every block', () => {
    const container = page('<p>one</p>')
    expect(blockPointAt(caretIn(container.querySelector('p')?.firstChild as Text, 1))).toBeNull()
  })
})

describe('selectDomMatch', () => {
  it('selects the match in the page-mode editor', () => {
    editor = openPage([
      [blockId(1), 0, 'one'],
      [blockId(2), 0, 'two **words** here'],
    ])
    const container = page('')
    container.append(editor.view.dom)
    const [match] = matchesIn(editor.view.dom, 'words')
    if (!match) throw new Error('no match')

    expect(selectDomMatch(container, match)).toBe(true)

    const { from, to } = editor.state.selection
    expect(editor.state.doc.textBetween(from, to)).toBe('words')
  })

  it('selects the match in an editable title', () => {
    const container = page('<h1 contenteditable="true" tabindex="0">My garden</h1>')
    const [match] = matchesIn(container, 'garden')
    if (!match) throw new Error('no match')

    expect(selectDomMatch(container, match)).toBe(true)

    expect(document.activeElement).toBe(container.querySelector('h1'))
    expect(getSelection()?.toString()).toBe('garden')
  })

  it('leaves a match in no editor alone', () => {
    const container = page('<p>My garden</p>')
    const [match] = matchesIn(container, 'garden')
    if (!match) throw new Error('no match')
    expect(selectDomMatch(container, match)).toBe(false)
  })
})
