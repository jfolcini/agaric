/**
 * A click on a block's static render is read as a point in the block's
 * text and mapped into the editor's document after the mount. Each case
 * renders the content the way `StaticBlock` does, takes a DOM point in that
 * render, and inserts a marker where the mapped position is, so the expected
 * Markdown shows where the caret would be. A selection held while the document is
 * replaced (`held-selection.ts`) is marked the same way.
 */

// axe-exempt: the static render is only a mapping's input; StaticBlock's and RichContentRenderer's tests audit it.

import { render } from '@testing-library/react'
import { Editor, type JSONContent } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderRichContent } from '@/components/RichContentRenderer'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  caretAt,
  clickedNode,
  endOfChange,
  equationAt,
  highlightIn,
  posAtTextPoint,
  posOfSpan,
  type TextPoint,
  onLineOfText,
  textPointAt,
  textPointAtClick,
  textPointAtLine,
} from '@/editor/click-caret'
import { heldIn, holdSelection } from '@/editor/held-selection'
import { parse, serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { contentExtensions } from '@/editor/use-roving-editor'

const TAG = '01CRZ3NDEKTSV4RRFFQ69G5FAV'
const TABLE = '| A | B |\n| --- | --- |\n| one | two |'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

function staticRender(content: string): HTMLElement {
  const { container } = render(
    <TooltipProvider>
      {renderRichContent(content, {
        interactive: true,
        resolveTagName: () => 'work',
        resolveBlockTitle: () => 'Docs',
      })}
    </TooltipProvider>,
  )
  return container
}

/** The DOM point `offset` characters into the first text node holding `text` in full. */
function inText(root: Node, text: string, offset: number): { node: Node; offset: number } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.textContent === text) return { node, offset }
  }
  throw new Error(`no text node is ${JSON.stringify(text)}`)
}

/** An editor with the roving editor's content schema, holding `content`. */
function editorWith(content: string): Editor {
  const groups = contentExtensions({
    resolveTagName: () => 'work',
    resolveBlockTitle: () => 'Docs',
    resolveBlockStatus: () => 'active',
    resolveTagStatus: () => 'active',
    onNavigate: () => {},
    onTagClick: () => {},
    searchTags: () => [],
    onCreateTag: (name) => Promise.resolve(name),
    searchPages: () => [],
    onCreatePage: (label) => Promise.resolve(label),
    searchBlockRefs: () => [],
    listInputRules: true,
  })
  return new Editor({
    element: document.createElement('div'),
    extensions: [Document, ...Object.values(groups).flat()],
    content: parse(content) as unknown as JSONContent,
  })
}

/** `content` with `Q` inserted where `point` maps in the editor's document. */
function markAt(content: string, point: TextPoint | null): string {
  editor = editorWith(content)
  expect(point).not.toBeNull()
  const pos = posAtTextPoint(editor.state.doc, point as TextPoint)
  expect(pos).not.toBeNull()
  editor.view.dispatch(editor.state.tr.insertText('Q', pos as number))
  return serialize(editor.getJSON() as unknown as DocNode)
}

function clickIn(content: string, text: string, offset: number): string {
  const root = staticRender(content)
  return markAt(content, textPointAt(root, content, inText(root, text, offset)))
}

describe('a click on the static render maps into the editor document (#6562)', () => {
  it('inside a bold run and an italic one', () => {
    const content = 'plain **bold** and *it*'
    expect(clickIn(content, 'bold', 2)).toBe('plain **boQld** and *it*')
    expect(clickIn(content, 'it', 1)).toBe('plain **bold** and *iQt*')
  })

  it('on either side of a chip, and on its label', () => {
    const content = `say #[${TAG}] then`
    expect(clickIn(content, ' then', 0)).toBe(`say #[${TAG}]Q then`)
    expect(clickIn(content, 'say ', 4)).toBe(`say Q#[${TAG}] then`)
    expect(clickIn(content, ' then', 3)).toBe(`say #[${TAG}] thQen`)
    expect(clickIn(content, 'work', 2)).toBe(`say #[${TAG}]Q then`)
    expect(clickIn(content, 'work', 0)).toBe(`say Q#[${TAG}] then`)
  })

  it('right of a chip that ends the block', () => {
    const content = `see #[${TAG}]`
    expect(clickIn(content, 'work', 4)).toBe(`see #[${TAG}]Q`)
  })

  it('in the second of two paragraphs, and on the space the render puts between them', () => {
    const content = 'first para\n\nsecond para'
    expect(clickIn(content, 'second para', 0)).toBe('first para\n\nQsecond para')
    expect(clickIn(content, 'second para', 3)).toBe('first para\n\nsecQond para')
    expect(clickIn(content, ' ', 0)).toBe('first paraQ\n\nsecond para')
    expect(clickIn(content, ' ', 1)).toBe('first para\n\nQsecond para')
  })

  it('after a link, and in a later paragraph that opens with a chip', () => {
    expect(clickIn('see [docs](https://x.y) now', ' now', 2)).toBe('see [docs](https://x.y) nQow')
    const content = `intro\n\n#[${TAG}] some text`
    expect(clickIn(content, ' some text', 3)).toBe(`intro\n\n#[${TAG}] soQme text`)
  })

  it('at the start of a table cell and the end of the one before it', () => {
    expect(clickIn(TABLE, 'two', 0)).toBe('| A | B |\n| --- | --- |\n| one | Qtwo |')
    expect(clickIn(TABLE, 'one', 3)).toBe('| A | B |\n| --- | --- |\n| oneQ | two |')
    expect(clickIn(TABLE, 'B', 1)).toBe('| A | BQ |\n| --- | --- |\n| one | two |')
  })

  it('in a cell with no text, by its row and column', () => {
    const empty = '| A | B |\n| --- | --- |\n| one |  |\n|  | two |'
    const content = `${TABLE}\n\n${empty}`
    const root = staticRender(content)
    const at = (table: number, row: number, col: number) => {
      const cell = root.querySelectorAll('table')[table]?.rows[row]?.cells[col] ?? null
      const on = clickedNode(root, cell)
      return on === null ? null : markAt(content, { textOffset: 0, bias: 'after', on })
    }
    expect(at(1, 1, 1)).toBe(content.replace('| one |  |', '| one | Q |'))
    editor?.destroy()
    expect(at(1, 2, 0)).toBe(content.replace('|  | two |', '| Q | two |'))
    // A cell with text is placed by that text.
    expect(at(1, 2, 1)).toBeNull()
    expect(clickedNode(root, root)).toBeNull()
    expect(clickedNode(root, document.body)).toBeNull()
  })

  it('on a blank line, and beside a picture that a break follows', () => {
    const content = 'one\\\n\\\n![lake](attachment:01J00000000000000000000009)\ntwo'
    const root = document.createElement('div')
    root.innerHTML = '<span>one</span><br><br><span><span><img alt=""></span></span><br>two'
    const at = (node: Node, offset: number) => {
      Object.assign(document, {
        elementFromPoint: () => root,
        caretPositionFromPoint: () => ({ offsetNode: node, offset }),
      })
      return markAt(content, textPointAtClick(root, content, 0, 0))
    }
    expect(at(root, 2)).toBe('one\nQ\n![lake](attachment:01J00000000000000000000009)\ntwo')
    editor?.destroy()
    expect(at(root.querySelector('img')?.parentNode as Node, 1)).toContain('09)Q\ntwo')
    Reflect.deleteProperty(document, 'elementFromPoint')
    Reflect.deleteProperty(document, 'caretPositionFromPoint')
  })

  it('on an equation, which it names by its place among the block’s', () => {
    const content = 'say $a$ and $b$\n\n$$\nc\n$$'
    const root = document.createElement('div')
    root.innerHTML =
      'say <span class="katex-inline-wrapper"><i>a</i></span> and <code class="katex-error-fallback">b</code><div class="katex-display-wrapper"><i>c</i></div>'
    editor = editorWith(content)
    const { doc } = editor.state
    const latex = (element: Element | null) => {
      const on = clickedNode(root, element)
      const pos = on === null ? null : equationAt(doc, { textOffset: 0, bias: 'after', on })
      return pos === null ? null : doc.nodeAt(pos)?.attrs['latex']
    }
    expect(latex(root.querySelector('.katex-inline-wrapper i'))).toBe('a')
    expect(latex(root.querySelector('.katex-error-fallback'))).toBe('b')
    expect(latex(root.querySelector('.katex-display-wrapper i'))).toBe('c')
    expect(latex(root)).toBeNull()
    expect(equationAt(doc, { textOffset: 2, bias: 'after' })).toBeNull()
  })

  it('in a code block whose highlighting splits its text over several nodes', () => {
    const content = '```js\nconst x = 1\n```'
    const root = document.createElement('pre')
    root.innerHTML = '<code><span class="hljs-keyword">const</span> x = 1</code>'
    expect(markAt(content, textPointAt(root, content, inText(root, ' x = 1', 3)))).toBe(
      '```js\nconst x Q= 1\n```',
    )
  })

  it('after a diagram, whose render shows none of its source', () => {
    const content = 'first\n\n```mermaid\ngraph A\n```\n\nlast'
    const root = document.createElement('div')
    root.innerHTML =
      '<span>first</span><span> </span><div><span>A</span></div><span> </span><span>last</span>'
    expect(markAt(content, textPointAt(root, content, inText(root, 'last', 1)))).toBe(
      serialize(parse(content.replace('last', 'lQast'))),
    )
  })

  it('before all the text at its start, and past it at its end', () => {
    const content = 'plain **bold**'
    const root = staticRender(content)
    expect(textPointAt(root, content, { node: root, offset: 0 })).toEqual({
      textOffset: 0,
      bias: 'after',
    })
    expect(textPointAt(root, content, { node: root, offset: root.childNodes.length })).toEqual({
      textOffset: 10,
      bias: 'after',
    })
  })

  it('reads no point from a render that shows none of the text', () => {
    const root = document.createElement('div')
    root.textContent = 'something else'
    expect(textPointAt(root, 'plain text', { node: root.firstChild as Node, offset: 2 })).toBeNull()
  })

  it('clamps a point past the end of the text to the end of the last textblock', () => {
    editor = editorWith(`hello\n\nbye #[${TAG}]`)
    const end = editor.state.doc.content.size - 1
    expect(posAtTextPoint(editor.state.doc, { textOffset: 99, bias: 'before' })).toBe(end)
    expect(posAtTextPoint(editor.state.doc, { textOffset: 9, bias: 'after' })).toBe(end)
    expect(posAtTextPoint(editor.state.doc, { textOffset: 9, bias: 'before' })).toBe(end - 1)
  })
})

describe('Arrow Up / Down read their landing on a line of the static render (#6537)', () => {
  /** jsdom lays nothing out: two lines of text, a box from x 100 to 300, and the probed points. */
  function laidOut(root: HTMLElement): { x: number; y: number }[] {
    const probed: { x: number; y: number }[] = []
    const text = root.firstChild as Text
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 200, 20))
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [new DOMRect(100, 0, 200, 10), new DOMRect(100, 10, 50, 10)],
    })
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: (x: number, y: number) => {
        probed.push({ x, y })
        return { offsetNode: text, offset: 3 }
      },
    })
    return probed
  }

  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(Range.prototype, 'getClientRects')
    Reflect.deleteProperty(document, 'caretPositionFromPoint')
  })

  it('probes the middle of the first or last line, with x held inside the render', () => {
    const root = document.createElement('div')
    root.textContent = 'plain text'
    document.body.append(root)
    const probed = laidOut(root)

    expect(textPointAtLine(root, 'plain text', 40, 'first')).toEqual({
      textOffset: 3,
      bias: 'before',
    })
    expect(textPointAtLine(root, 'plain text', 180, 'last')).toEqual({
      textOffset: 3,
      bias: 'before',
    })
    expect(probed).toEqual([
      { x: 101, y: 5 },
      { x: 180, y: 15 },
    ])
    root.remove()
  })

  // Over a chip's `::before` WebKitGTK gives the start of the block: its list marker, or else its first text.
  it.each([
    ['its list marker', '<span class="list-marker">•</span>'],
    ['its first text', ''],
  ])('lands at a link whose icon is under x, where WebKitGTK answers with %s', (_, marker) => {
    const content = `see [[${TAG}]] now`
    const root = document.createElement('div')
    root.innerHTML = `${marker}<span>see </span><span class="block-link-chip" data-icon="🛒">Docs</span><span> now</span>`
    document.body.append(root)
    laidOut(root)
    const first = root.firstElementChild as Element
    const start = marker === '' ? (first.firstChild as Text) : first
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(root.querySelector('.block-link-chip'))
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: start, offset: 0 }),
    })

    expect(markAt(content, textPointAtLine(root, content, 140, 'first'))).toBe(
      `see Q[[${TAG}]] now`,
    )
    root.remove()
  })

  it('keeps the browser’s answer past a link at its right edge, given in the paragraph it is in', () => {
    const line = document.createElement('p')
    line.innerHTML = 'see <span class="block-link-chip">Docs</span>'
    document.body.append(line)
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(line.querySelector('.block-link-chip'))
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: line, offset: 2 }),
    })
    expect(caretAt(140, 5)).toEqual({ node: line, offset: 2 })
    line.remove()
  })

  it('reads no point from a render with no text', () => {
    const root = document.createElement('div')
    root.append(document.createElement('span'))
    expect(textPointAtLine(root, '', 40, 'first')).toBeNull()
  })
})

describe('a highlight on the static render maps into the editor document (#7964)', () => {
  const content = 'plain **bold** end'

  /** What is selected in the editor of `content` for the highlight set by `highlight`. */
  function mapped(highlight: (root: HTMLElement) => void): string | null {
    const root = staticRender(content)
    highlight(root)
    const span = highlightIn(root, content)
    getSelection()?.removeAllRanges()
    if (span === null) return null
    editor = editorWith(content)
    const { from, to } = posOfSpan(editor.state.doc, span)
    return editor.state.doc.textBetween(from, to)
  }

  it('from a plain run into a bold one, dragged either way', () => {
    const drag = (root: HTMLElement, back: boolean) => {
      const ends = [inText(root, 'plain ', 2), inText(root, 'bold', 3)] as const
      const [a, b] = back ? [ends[1], ends[0]] : ends
      getSelection()?.setBaseAndExtent(a.node, a.offset, b.node, b.offset)
    }
    expect(mapped((root) => drag(root, false))).toBe('ain bol')
    editor?.destroy()
    expect(mapped((root) => drag(root, true))).toBe('ain bol')
  })

  it('to the block’s own end where it goes on into another block', () => {
    expect(
      mapped((root) => {
        const { node, offset } = inText(root, 'bold', 1)
        const next = document.createElement('p')
        document.body.append(next)
        next.textContent = 'next'
        getSelection()?.setBaseAndExtent(node, offset, next.firstChild as Node, 2)
      }),
    ).toBe('old end')
  })

  it('takes a chip it starts or ends in whole', () => {
    const LINK = `[[${'01H'.padEnd(26, 'A')}]]`
    /** The Markdown between the highlight's ends, from the middle of `one` to the middle of `other`. */
    const taken = (text: string, one: (root: Element) => Node, other: (root: Element) => Node) => {
      const root = staticRender(text)
      getSelection()?.setBaseAndExtent(one(root), 1, other(root), 1)
      const span = highlightIn(root, text)
      getSelection()?.removeAllRanges()
      if (span === null) throw new Error('no highlight')
      editor?.destroy()
      editor = editorWith(text)
      const { from, to } = posOfSpan(editor.state.doc, span)
      return editor.state.doc.textBetween(from, to, '', '*')
    }
    const chip = (root: Element) => root.querySelector('.block-link-chip')?.firstChild as Node
    const text = (words: string) => (root: Element) => inText(root as HTMLElement, words, 1).node

    expect(taken(`see ${LINK} then`, chip, text(' then'))).toBe('* ')
    expect(taken(`see ${LINK} then`, text('see '), chip)).toBe('ee *')
    expect(taken(`${LINK} then`, chip, text(' then'))).toBe('* ')
    expect(taken(`see ${LINK}`, text('see '), chip)).toBe('ee *')

    // No more than was lit: the other chip, the line above and the cell before stay out.
    const second = (root: Element) =>
      root.querySelectorAll('.block-link-chip')[1]?.firstChild as Node
    expect(taken(`see ${LINK} ${LINK} then`, second, text(' then'))).toBe('* ')
    expect(taken(`see ${LINK} ${LINK} then`, text('see '), chip)).toBe('ee *')
    expect(taken(`one\n${LINK} then`, chip, text(' then'))).toBe('* ')
    expect(taken(`- one\n- ${LINK} then`, chip, text(' then'))).toBe('* ')
    expect(taken(`| h | i |\n| --- | --- |\n| a | ${LINK} b |`, chip, text(' b'))).toBe('* ')
  })

  it('a caret, or a highlight elsewhere, is none', () => {
    expect(mapped((root) => getSelection()?.collapse(inText(root, 'bold', 1).node, 1))).toBeNull()
    expect(
      mapped(() => {
        const other = document.createElement('p')
        document.body.append(other)
        other.textContent = 'other'
        getSelection()?.selectAllChildren(other)
      }),
    ).toBeNull()
  })
})

/** `from`'s selection, `a` to `b` in its document, marked `‹` and `›` (a caret `|`) where `to`'s holds it. */
function held(from: string, [anchor, head]: [number, number], to: string): string | null {
  const selection = holdSelection(editorWith(from).state.doc, { anchor, head })
  if (selection === null) return null
  const next = editorWith(to)
  const at = heldIn(next.state.doc, selection)
  if (at === null) return null
  const { tr } = next.state
  const marks =
    at.from === at.to
      ? ([[at.from, '|']] as const)
      : ([
          [at.from, '‹'],
          [at.to, '›'],
        ] as const)
  for (const [pos, mark] of marks.toSorted(([a], [b]) => b - a)) tr.insertText(mark, pos)
  next.view.dispatch(tr)
  return serialize(next.getJSON() as DocNode)
}

describe('a selection held over a change of the document', () => {
  it.each<[string, string, [number, number], string, string]>([
    ['stays in the same text', 'one two', [5, 8], 'one two', 'one ‹two›'],
    ['stays backwards', 'one two', [8, 5], 'one two', 'one ›two‹'],
    ['is not moved by a heading', 'one two', [5, 8], '## one two', '## one ‹two›'],
    ['is not moved by a quote', 'one two', [5, 8], '> one two', '> one ‹two›'],
    ['leaves a quote', '> one two', [6, 9], 'one two', 'one ‹two›'],
    ['is not moved by a list', 'one two', [5, 8], '- one two', '- one ‹two›'],
    [
      'tells the sides of a chip apart',
      `#[${TAG}]#[${TAG}]`,
      [2, 2],
      `# #[${TAG}]#[${TAG}]`,
      `# #[${TAG}]|#[${TAG}]`,
    ],
    ['ends with a text that got shorter', 'one two', [5, 8], 'one', 'one|'],
    ['is at the end once its paragraph is gone', 'one\n\ntwo', [7, 8], 'one', 'one|'],
  ])('%s', (_what, from, at, to, expected) => {
    expect(held(from, at, to)).toBe(expected)
  })

  it('is none outside the text, or where there is none', () => {
    const { doc } = editorWith('one').state
    expect(holdSelection(doc, { anchor: -3, head: 1 })).toBeNull()
    expect(holdSelection(doc, { anchor: 1, head: 9 })).toBeNull()
    expect(holdSelection(editorWith('---').state.doc, { anchor: 0, head: 1 })).toBeNull()
  })

  it('is nowhere in a document without text', () => {
    const selection = holdSelection(editorWith('one').state.doc, { anchor: 1, head: 1 })
    expect(selection).not.toBeNull()
    if (selection) expect(heldIn(editorWith('---').state.doc, selection)).toBeNull()
  })
})

describe('the line of text a press is on', () => {
  /** Two lines, 10 to 20 and 30 to 40. */
  function twoLines(): HTMLElement {
    const root = document.createElement('div')
    root.innerHTML = '<p>one</p><p>two</p>'
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const top = this.toString() === 'one' ? 10 : 30
      return [new DOMRect(0, top, 50, 10)] as unknown as DOMRectList
    })
    return root
  }

  afterEach(() => vi.restoreAllMocks())

  it.each([
    [0, 15],
    [12, 12],
    [20, 20],
    [24, 15],
    [26, 35],
    [99, 35],
  ])('for a press at %i is at %i', (y, expected) => {
    expect(onLineOfText(twoLines(), y)).toBe(expected)
  })

  it('counts a blank line and a picture as lines', () => {
    const root = document.createElement('div')
    root.innerHTML = 'one<br><b></b><img alt="">'
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const { nodeName } = this.startContainer.childNodes[this.startOffset] as Node
      const top = { '#text': 10, BR: 30, B: 50, IMG: 70 }[nodeName] ?? 0
      return [new DOMRect(0, top, 50, 10)] as unknown as DOMRectList
    })
    expect(onLineOfText(root, 32)).toBe(32)
    expect(onLineOfText(root, 44)).toBe(35)
    expect(onLineOfText(root, 55)).toBe(35)
    expect(onLineOfText(root, 72)).toBe(72)
  })

  it('is where the press was when there is no text', () => {
    expect(onLineOfText(document.createElement('div'), 7)).toBe(7)
  })
})

describe('endOfChange', () => {
  it.each([
    ['a word put back', 'make blank blocks', 'make new blocks', { textOffset: 8, bias: 'before' }],
    ['a word taken out', 'one two three', 'one three', { textOffset: 3, bias: 'before' }],
    ['a word taken off the start', 'one two', 'two', { textOffset: 0, bias: 'after' }],
    ['repeated letters', 'aaa', 'aa', { textOffset: 2, bias: 'after' }],
    ['a sentence taken off the end', 'One. Two.', 'One.', { textOffset: 4, bias: 'after' }],
    ['a sentence put back at the end', 'One.', 'One. Two.', { textOffset: 9, bias: 'after' }],
    ['a sentence taken out of the middle', 'A. B. C.', 'A. C.', { textOffset: 2, bias: 'before' }],
    ['a sentence put back in the middle', 'A. C.', 'A. B. C.', { textOffset: 5, bias: 'before' }],
    ['a bracket taken from before another', 'x(b)(c)', 'x(c)', { textOffset: 1, bias: 'before' }],
    ['all of it taken', 'one', '', { textOffset: 0, bias: 'after' }],
    ['text after a mark', '**bold** and x', '**bold** and', { textOffset: 8, bias: 'after' }],
    [
      'a letter put back in a word',
      'the cat sat',
      'the cart sat',
      { textOffset: 7, bias: 'before' },
    ],
    [
      'words that end as those did',
      'alpha one',
      'alpha X three',
      { textOffset: 13, bias: 'before' },
    ],
    [
      'a word that ends as that did',
      'go home now',
      'go there now',
      { textOffset: 8, bias: 'before' },
    ],
    [
      'a word with the same accent on another letter',
      'a fe\u0301 now',
      'a go\u0301 now',
      { textOffset: 5, bias: 'before' },
    ],
    ['the same text as a heading', 'title', '## title', null],
  ] as const)('of %s', (_, before, after, expected) => {
    expect(endOfChange(before, after)).toEqual(expected)
  })

  it('is past a link that the text left ends in', () => {
    const left = `see [[${TAG}]]`
    const { doc } = editorWith(left).state
    const point = endOfChange(`${left} now`, left)
    expect(posAtTextPoint(doc, point as TextPoint)).toBe(doc.content.size - 1)
  })
})
