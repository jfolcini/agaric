/**
 * #5691 G2b — the buffer's reading of `conformance/document-lines.vectors.json`,
 * which Rust authors from the Document dialect's hard cases
 * (`markdown_document_tests.rs`). Each case's text, read by the ids beside its
 * lines, is the case's tree, each block starting on the line that carries its
 * id; each typed text, no line carrying one, reads as its tree; and each pasted
 * text reads as its tree as a paste reads it.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { Editor } from '@tiptap/core'
import MarkdownIt from 'markdown-it'
import { afterEach, describe, expect, it } from 'vitest'

import { linesContent, sourceBufferExtensions } from '@/editor/source-buffer'
import { type BlockReading, blockAt, readBlocks } from '@/editor/source-buffer-blocks'
import {
  type DocumentBlock,
  DocumentLayout,
  parseDocument,
  parseMarkdownFile,
  parsePastedText,
  pushDocumentLines,
  readPastedText,
} from '@/editor/source-buffer-document'

interface TreeBlock {
  id?: string
  depth: number
  content: string
  properties: Record<string, string>
}

interface Vectors {
  names: string[]
  cases: Array<{ name: string; tree: TreeBlock[]; text: string; lineIds: Array<string | null> }>
  typed: Array<{ name: string; tree: TreeBlock[]; text: string }>
  pasted: Array<{ name: string; tree: TreeBlock[]; text: string }>
}

const VECTORS_PATH = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'conformance',
  'document-lines.vectors.json',
)
const vectors = JSON.parse(readFileSync(VECTORS_PATH, 'utf8')) as Vectors

/** A block as the vectors spell it: its markers and property lines one map, the last winning. */
function asTree({ depth, text, listStyle, taskState, properties }: BlockReading): TreeBlock {
  return {
    depth,
    content: text,
    properties: {
      ...(listStyle === 'none' ? {} : { listStyle }),
      ...(taskState === null ? {} : { todo_state: taskState }),
      ...Object.fromEntries(properties),
    },
  }
}

const withoutIds = (tree: TreeBlock[]): TreeBlock[] => tree.map(({ id: _, ...block }) => block)

/** A pasted block as the vectors spell it. */
function pastedTree({
  depth,
  content,
  listStyle,
  todoState,
  properties,
}: DocumentBlock): TreeBlock {
  return {
    depth,
    content,
    properties: {
      ...(listStyle === null ? {} : { listStyle }),
      ...(todoState === null ? {} : { todo_state: todoState }),
      ...Object.fromEntries(properties),
    },
  }
}

describe('the Document dialect vectors (#5691)', () => {
  it.each(vectors.cases.map((row) => [row.name, row] as const))(
    '%s: the text read by its line ids is the tree',
    (_name, row) => {
      const texts = row.text.split('\n')
      expect(texts).toHaveLength(row.lineIds.length)

      expect(readBlocks(texts, row.lineIds, vectors.names).map(asTree)).toEqual(
        withoutIds(row.tree),
      )
      const read = parseDocument(row.text, row.lineIds, undefined, vectors.names)
      expect(read.blocks.map((block) => row.lineIds[block.line - 1])).toEqual(
        row.tree.map((block) => block.id),
      )
      expect(read.warnings).toEqual([])
    },
  )

  it.each(vectors.typed.map((row) => [row.name, row] as const))('%s, typed', (_name, row) => {
    const texts = row.text.split('\n')
    const ids = texts.map(() => null)
    expect(readBlocks(texts, ids, vectors.names).map(asTree)).toEqual(row.tree)
  })

  it.each(vectors.pasted.map((row) => [row.name, row] as const))('%s, pasted', (_name, row) => {
    expect(readPastedText(row.text, vectors.names).blocks.map(pastedTree)).toEqual(row.tree)
  })

  it('reads a quoted property value as JSON, but a lone surrogate escape as written', () => {
    const read = (value: string) => parseDocument(`a\n  k:: ${value}`, null).blocks[0]?.properties
    expect(read('"\\ud83d\\ude00"')).toEqual([['k', '\u{1F600}']])
    expect(read('"\\ud83d"')).toEqual([['k', '"\\ud83d"']])
    expect(read('"\\ude00"')).toEqual([['k', '"\\ude00"']])
  })
})

// #6277 decision 1 — `import::parse_markdown_file`, which the mock's import reads with.
describe('a Markdown file read as an import reads it', () => {
  it('reads the blocks as a paste does: a heading owns nothing, `- x` is a bullet', () => {
    const read = parseMarkdownFile('# Plan\nIntro\n- milk\n* [x] done')
    expect(read.map(pastedTree)).toEqual([
      { depth: 0, content: '# Plan', properties: {} },
      { depth: 0, content: 'Intro', properties: {} },
      { depth: 0, content: 'milk', properties: { listStyle: 'bullet' } },
      { depth: 0, content: 'done', properties: { todo_state: 'DONE' } },
    ])
  })

  it('leaves the front matter and the leading `key:: value` lines to the page', () => {
    const read = parseMarkdownFile('---\ntags: [a]\n---\nsource:: web\n\nbody\n')
    expect(read.map(pastedTree)).toEqual([{ depth: 0, content: 'body', properties: {} }])
  })

  it('keeps a trailing `^word` as the anchor a paste would keep as text', () => {
    const [block] = parseMarkdownFile('the step ^step\n')
    expect(block?.content).toBe('the step')
    expect(block?.anchor).toBe('step')
    expect(parsePastedText('the step ^step\n')[0]?.content).toBe('the step ^step')
  })

  it('ends an unterminated fence with its list item, and reads no block in an empty file', () => {
    const read = parseMarkdownFile('- ```\n  never closed\n- next\n')
    expect(read.map((block) => block.content)).toEqual(['```\nnever closed', 'next'])
    expect(parseMarkdownFile('')).toEqual([])
  })
})

describe('a leading BOM (#6277)', () => {
  it('is no text: a buffer reads its front matter past it, and a paste drops it', () => {
    const text = '---\nalias: hello\n---\n\nbody'
    expect(parseDocument(`\uFEFF${text}`, null)).toEqual(parseDocument(text, null))
    expect(parseDocument(text, null).blocks.map((block) => block.content)).toEqual(['body'])
    expect(parsePastedText('\uFEFFbody').map((block) => block.content)).toEqual(['body'])
  })
})

describe('a paste opening with front matter (#6277 E4)', () => {
  it('drops it with one warning, its lines still counted', () => {
    const read = readPastedText('---\naliases: [a]\n---\n\n# T\n\nx\n')
    expect(read.blocks.map((block) => [block.content, block.line])).toEqual([
      ['# T', 5],
      ['x', 7],
    ])
    expect(read.warnings).toEqual([
      "the front matter the text opens with is a page's, so it was not pasted",
    ])
  })

  it('reads `---` after text, or one no `---` closes, as text', () => {
    for (const text of ['x\n\n---\naliases: [a]\n---\n', '---\naliases: [a]\n']) {
      const read = readPastedText(text)
      expect(read.blocks.map((block) => block.content)).toContain('aliases: [a]')
      expect(read.warnings).toEqual([])
    }
  })
})

describe('the block at a line of a Document buffer', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  const A = '01J0000000000000000000000A'
  const B = '01J0000000000000000000000B'
  const C = '01J0000000000000000000000C'

  it('is the block starting there or above, as the grammar reads the buffer', () => {
    const rows: Array<[string, string | null]> = [
      ['para', A],
      ['## typed under it', null],
      ['', null],
      ['  child', B],
      ['  more', null],
      ['', null],
      ['next', C],
    ]
    editor = new Editor({
      element: document.createElement('div'),
      extensions: sourceBufferExtensions([]),
      content: linesContent({
        text: rows.map(([text]) => text).join('\n'),
        lineIds: rows.map(([, id]) => id),
      }),
    })
    const { doc } = editor.state

    expect(blockAt(doc, 0)).toEqual({ line: 0, end: 1, subtreeEnd: 1, id: A })
    expect(blockAt(doc, 1)).toEqual({ line: 1, end: 2, subtreeEnd: 5, id: null })
    expect(blockAt(doc, 2)?.line).toBe(1)
    expect(blockAt(doc, 4)).toEqual({ line: 3, end: 5, subtreeEnd: 5, id: B })
    expect(blockAt(doc, 6)).toEqual({ line: 6, end: 7, subtreeEnd: 7, id: C })
  })
})

describe('the Document writer', () => {
  it('writes a chain of plain blocks as an outline other tools nest, not as code (decision 2, #6277)', () => {
    const layout = new DocumentLayout()
    const lines: string[] = []
    for (const [depth, text] of ['a', 'b', 'c'].entries()) {
      const place = layout.place(depth, '', null, false)
      if (place.blank) lines.push('')
      pushDocumentLines(lines, place.indent, place.marker, place.taskMarker, text)
    }

    const html = new MarkdownIt('commonmark').render(lines.join('\n'))

    expect(html).not.toContain('<pre>')
    expect(parseDocument(lines.join('\n'), null).blocks.map((b) => [b.depth, b.content])).toEqual([
      [0, 'a'],
      [1, 'b'],
      [2, 'c'],
    ])
  })
})
