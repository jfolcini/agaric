/**
 * What a copy puts on the clipboard, from the Document text of the blocks
 * copied (`get_blocks_source`): HTML for apps that show formatting, a nested
 * list with no classes, styles or ids; plain text for those that do not; and,
 * on the HTML's outermost element, the Document text itself
 * (`data-agaric-blocks`, base64 of its UTF-8), so a paste into Agaric loses
 * nothing. An attribute survives every system clipboard, as ProseMirror's
 * `data-pm-slice` does.
 */

import { blockFootnotes, definedLabel, numberFootnotes } from '@/editor/footnotes'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { parse, serialize } from '@/editor/markdown-serializer'
import { COPIED_BLOCKS_ATTRIBUTE } from '@/editor/pasted-input'
import {
  type DocumentBlock,
  DocumentLayout,
  filesLine,
  parsePastedText,
  pushDocumentLines,
  withoutFiles,
  writeSourcePropertyValue,
} from '@/editor/source-buffer-document'
import type { BlockLevelNode, DocNode, InlineNode, PMMark, TableNode } from '@/editor/types'
import type { InlineProperty } from '@/hooks/useExtraBlockProperties'
import type { AttachmentRow } from '@/lib/bindings'
import type { CopiedForms } from '@/lib/clipboard'
import type { ListStyle } from '@/lib/list-style'
import { TASK_STATE_TO_MARKER } from '@/lib/task-states'
import { useResolveStore } from '@/stores/resolve'

/** `documentText` as the attribute carries it. */
function encode(documentText: string): string {
  let bytes = ''
  for (const byte of new TextEncoder().encode(documentText)) bytes += String.fromCharCode(byte)
  return btoa(bytes)
}

/** A block as the page shows it, or the part of it that is selected. */
export interface ShownBlock {
  depth: number
  style: ListStyle
  todoState: string | null
  doc: DocNode
  /** The files attached to it that are copied with it. */
  files: readonly Pick<AttachmentRow, 'id' | 'filename'>[]
  /** Its properties, of which a copy takes how its attached picture is laid out. */
  properties: readonly InlineProperty[]
}

const PICTURE_LAYOUT = new Set(['image_width', 'image_alignment', 'image_caption'])

/** The Document text of `blocks`, in the order shown. */
export function documentTextOf(blocks: readonly ShownBlock[]): string {
  const layout = new DocumentLayout()
  const lines: string[] = []
  /** The depths of the block before and those it is under: the blocks can start deeper than they end. */
  const open: number[] = []
  for (const { depth, style, todoState, doc, files, properties } of blocks) {
    while ((open.at(-1) ?? -1) >= depth) open.pop()
    const { blank, indent, marker, taskMarker, childIndent } = layout.place(
      open.length,
      style === 'none' ? '' : style === 'bullet' ? '- ' : '1. ',
      todoState,
      false,
    )
    open.push(depth)
    if (blank) lines.push('')
    pushDocumentLines(lines, indent, marker, taskMarker, serialize(doc, notifyUnknownNodeTypeToast))
    if (files.length === 0) continue
    for (const { key, value } of properties)
      if (PICTURE_LAYOUT.has(key))
        lines.push(`${childIndent}${key}:: ${writeSourcePropertyValue(value)}`)
    lines.push(childIndent + filesLine(files))
  }
  return `${lines.join('\n')}\n`
}

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

const titleOf = (id: string): string => useResolveStore.getState().resolveTitle(id)

/** `text` with the names of its page links and tags as they are read: `[[Page|label]]` as its label. */
const readNames = (text: string): string =>
  text.replace(/!?\[\[([^\]\n]+)\]\]/g, (_, body: string) => body.split('|').at(-1) ?? body)

/** What an inline node shows, its marks aside. */
function inlineText(node: InlineNode): string {
  switch (node.type) {
    case 'text': {
      return node.marks?.some((mark) => mark.type === 'code') ? node.text : readNames(node.text)
    }
    case 'hardBreak': {
      return '\n'
    }
    case 'tag_ref': {
      return `#${titleOf(node.attrs.id)}`
    }
    case 'block_link': {
      return node.attrs.label ?? titleOf(node.attrs.id)
    }
    case 'block_ref': {
      return titleOf(node.attrs.id)
    }
    case 'math_inline': {
      return `$${node.attrs.latex}$`
    }
    case 'image': {
      return node.attrs.alt
    }
    case 'footnote_ref': {
      return `[^${node.attrs.label}]`
    }
  }
}

/** A link another app can open: an attachment's or a page's address means nothing there. */
const opensElsewhere = (href: string): boolean => /^(?:https?|mailto|tel):/i.test(href)

const MARK_TAG = {
  bold: 'strong',
  italic: 'em',
  code: 'code',
  strike: 's',
  highlight: 'mark',
  underline: 'u',
} as const

function withMark(html: string, mark: PMMark): string {
  if (mark.type !== 'link') return `<${MARK_TAG[mark.type]}>${html}</${MARK_TAG[mark.type]}>`
  const { href } = mark.attrs
  return opensElsewhere(href) ? `<a href="${escapeHtml(href)}">${html}</a>` : html
}

/** The number each footnote label of a copy has, in the order the copy refers to them. */
type NoteNumbers = ReadonlyMap<string, number>

function inlineHtml(nodes: readonly InlineNode[] | undefined, notes: NoteNumbers): string {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === 'footnote_ref') {
        const { label } = node.attrs
        return `<sup>${escapeHtml(String(notes.get(label) ?? label))}</sup>`
      }
      const { alt, src } = node.type === 'image' ? node.attrs : { alt: '', src: '' }
      const html = opensElsewhere(src)
        ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`
        : escapeHtml(inlineText(node)).replaceAll('\n', '<br>')
      const marks = 'marks' in node ? (node.marks ?? []) : []
      return marks.reduce<string>(withMark, html)
    })
    .join('')
}

const wrap = (tag: string, html: string): string => `<${tag}>${html}</${tag}>`

/** `doc`'s nodes, a footnote's note read as `5. Its text`. */
function readNote(doc: DocNode, notes: NoteNumbers): readonly BlockLevelNode[] | undefined {
  const label = definedLabel(doc)
  const [first, ...others] = doc.content ?? []
  if (label === null || first?.type !== 'paragraph') return doc.content
  const [, colon, ...rest] = first.content ?? []
  if (colon?.type !== 'text') return doc.content
  const text = `${notes.get(label) ?? label}. ${colon.text.slice(2)}`
  return [{ ...first, content: [{ ...colon, text }, ...rest] }, ...others]
}

/** `nodes` as HTML; in a list item (`inItem`) the first paragraph is the item's own text. */
function nodesHtml(
  nodes: readonly BlockLevelNode[] | undefined,
  inItem: boolean,
  notes: NoteNumbers,
): string {
  return (nodes ?? [])
    .map((node, i) => {
      switch (node.type) {
        case 'paragraph': {
          const html = inlineHtml(node.content, notes)
          return inItem && i === 0 ? html : wrap('p', html)
        }
        case 'heading': {
          return wrap(`h${node.attrs.level}`, inlineHtml(node.content, notes))
        }
        case 'codeBlock': {
          return wrap('pre', wrap('code', escapeHtml(node.content?.[0].text ?? '')))
        }
        case 'blockquote': {
          return wrap('blockquote', nodesHtml(node.content, false, notes))
        }
        case 'bulletList':
        case 'orderedList': {
          const items = (node.content ?? []).map((item) =>
            wrap('li', nodesHtml(item.content, true, notes)),
          )
          return wrap(node.type === 'bulletList' ? 'ul' : 'ol', items.join(''))
        }
        case 'table': {
          const rows = (node.content ?? []).map((row) =>
            wrap(
              'tr',
              (row.content ?? [])
                .map((cell) =>
                  wrap(
                    cell.type === 'tableHeader' ? 'th' : 'td',
                    nodesHtml(cell.content, true, notes),
                  ),
                )
                .join(''),
            ),
          )
          return wrap('table', wrap('tbody', rows.join('')))
        }
        case 'horizontalRule': {
          return '<hr>'
        }
        case 'math_block': {
          return wrap('p', escapeHtml(`$$${node.attrs.latex}$$`))
        }
      }
    })
    .join('')
}

/** Table cells selected, as text: a tab between two, a line for each row. */
export const cellsText = (rows: TableNode['content']): string =>
  nodesText([{ type: 'table', ...(rows === undefined ? {} : { content: rows }) }])

/** `nodes` as the lines a reader sees with no formatting: a table's cells apart by tabs. */
function nodesText(nodes: readonly BlockLevelNode[] | undefined): string {
  return (nodes ?? [])
    .map((node) => {
      switch (node.type) {
        case 'paragraph':
        case 'heading': {
          return (node.content ?? []).map(inlineText).join('')
        }
        case 'codeBlock': {
          return node.content?.[0].text ?? ''
        }
        case 'blockquote': {
          return nodesText(node.content).replace(/^/gm, '> ')
        }
        case 'bulletList':
        case 'orderedList': {
          return (node.content ?? [])
            .map((item, i) => {
              const marker = node.type === 'bulletList' ? '- ' : `${(node.attrs?.start ?? 1) + i}. `
              return marker + nodesText(item.content).replaceAll('\n', '\n  ')
            })
            .join('\n')
        }
        case 'table': {
          return (node.content ?? [])
            .map((row) => (row.content ?? []).map((cell) => nodesText(cell.content)).join('\t'))
            .join('\n')
        }
        case 'horizontalRule': {
          return '---'
        }
        case 'math_block': {
          return `$$${node.attrs.latex}$$`
        }
      }
    })
    .join('\n')
}

interface CopiedBlock {
  block: DocumentBlock
  doc: DocNode
  /** `1. ` in a numbered list, else `- `; empty for a block shown on its own. */
  marker: string
  children: CopiedBlock[]
}

/**
 * The blocks of `documentText` as a tree, without its files' lines, which are for Agaric alone;
 * `names` are the property names of its space, whose lines are properties. A block is a list item in a list, as
 * a task, and under another block; a paragraph with blocks under it is one too,
 * so what is under it reads as its own. Any other block stands on its own.
 */
function copiedBlocks(documentText: string, names: readonly string[]): CopiedBlock[] {
  const roots: CopiedBlock[] = []
  const open: CopiedBlock[] = []
  for (const block of parsePastedText(withoutFiles(documentText), names)) {
    const copied: CopiedBlock = {
      block,
      doc: parse(block.contentAsWritten),
      marker: '',
      children: [],
    }
    open.length = Math.min(open.length, block.depth)
    ;(open.at(-1)?.children ?? roots).push(copied)
    open.push(copied)
  }
  const mark = (blocks: CopiedBlock[], nested: boolean): void => {
    let number = 0
    for (const copied of blocks) {
      const { block, doc, children } = copied
      number = block.listStyle === 'ordered' ? number + 1 : 0
      const isItem =
        nested ||
        block.listStyle !== null ||
        block.todoState !== null ||
        (children.length > 0 && doc.content?.[0]?.type === 'paragraph')
      if (isItem) copied.marker = number > 0 ? `${number}. ` : '- '
      mark(children, true)
    }
  }
  mark(roots, false)
  return roots
}

/** The numbers of the footnotes `docs` refer to. */
const numbersIn = (docs: readonly DocNode[]): NoteNumbers =>
  numberFootnotes(docs.map((doc) => ({ id: '', footnotes: blockFootnotes(doc) }))).numbers

const docsOf = (blocks: readonly CopiedBlock[]): DocNode[] =>
  blocks.flatMap(({ doc, children }) => [doc, ...docsOf(children)])

function blocksHtml(blocks: readonly CopiedBlock[], notes: NoteNumbers): string {
  let html = ''
  let list = ''
  for (const { block, doc, marker, children } of blocks) {
    const tag = marker === '' ? '' : marker === '- ' ? 'ul' : 'ol'
    if (tag !== list) html += (list && `</${list}>`) + (tag && `<${tag}>`)
    list = tag
    const checked = block.todoState === 'DONE' ? ' checked' : ''
    const box = block.todoState === null ? '' : `<input type="checkbox"${checked} disabled> `
    const body =
      box + nodesHtml(readNote(doc, notes), tag !== '', notes) + blocksHtml(children, notes)
    html += tag === '' ? body : wrap('li', body)
  }
  return html + (list && `</${list}>`)
}

/**
 * The lines of `blocks`, `write` giving each block's own from its indent. Items
 * follow one another; a blank line sets any other block off.
 */
function blocksLines(
  blocks: readonly CopiedBlock[],
  write: (lines: string[], block: CopiedBlock, indent: string) => void,
  stepOf: (marker: string) => number,
): string {
  const lines: string[] = []
  let itemBefore = true
  const walk = (siblings: readonly CopiedBlock[], indent: string): void => {
    for (const copied of siblings) {
      const isItem = copied.marker !== ''
      if (lines.length > 0 && !(itemBefore && isItem)) lines.push('')
      itemBefore = isItem
      write(lines, copied, indent)
      walk(copied.children, indent + ' '.repeat(isItem ? stepOf(copied.marker) : 0))
    }
  }
  walk(blocks, '')
  return lines.map((line) => `${line}\n`).join('')
}

const taskMarker = ({ todoState }: DocumentBlock): string =>
  todoState === null ? '' : `[${TASK_STATE_TO_MARKER[todoState]}] `

/** The blocks of `documentText` as text with no formatting: `- ` items, two spaces a level. */
export function plainTextOf(documentText: string, names: readonly string[] = []): string {
  return blocksLines(
    copiedBlocks(documentText, names),
    (lines, { block, doc, marker }, indent) => {
      const [first = '', ...rest] = nodesText(doc.content).split('\n')
      lines.push((indent + marker + taskMarker(block) + first).trimEnd())
      for (const line of rest) lines.push((indent + ' '.repeat(marker.length) + line).trimEnd())
    },
    () => 2,
  )
}

/** Markdown with the page links, tags and block refs of ours by name. */
const namedMarkdown = (markdown: string): string =>
  markdown
    .replace(/#\[([0-9A-Z]{26})\]/g, (_, id: string) => `#${titleOf(id)}`)
    .replace(
      /\[\[([0-9A-Z]{26})(\|[^\]\n]+)?\]\]/g,
      (_, id: string, label = '') => `[[${titleOf(id)}${label}]]`,
    )
    .replace(/\(\(([0-9A-Z]{26})\)\)/g, (_, id: string) => titleOf(id))

/** The blocks of `documentText` as Markdown other apps read. */
export function markdownOf(documentText: string, names: readonly string[] = []): string {
  return blocksLines(
    copiedBlocks(documentText, names),
    (lines, { block, marker }, indent) => {
      const text = namedMarkdown(block.contentAsWritten)
      pushDocumentLines(lines, indent, marker, taskMarker(block), text, [])
    },
    (marker) => marker.length,
  )
}

/** Charset first, as browsers write it: without one, some apps misread text past ASCII. */
const htmlFrom = (documentText: string, body: string): string =>
  `<meta charset="utf-8"><div ${COPIED_BLOCKS_ATTRIBUTE}="${encode(documentText)}">${body}</div>`

/** The forms a copy of the blocks of `documentText` takes. */
export function copiedForms(documentText: string, names: readonly string[] = []): CopiedForms {
  const blocks = copiedBlocks(documentText, names)
  return {
    documentText,
    html: htmlFrom(documentText, blocksHtml(blocks, numbersIn(docsOf(blocks)))),
    text: plainTextOf(documentText, names),
  }
}

/** The forms a copy of text inside one block takes, `markdown` being `doc` as Markdown. */
export function copiedTextForms(doc: DocNode, markdown: string): CopiedForms {
  const notes = numbersIn([doc])
  return {
    documentText: markdown,
    html: htmlFrom(markdown, nodesHtml(readNote(doc, notes), doc.content?.length === 1, notes)),
    text: nodesText(doc.content),
  }
}

/** The forms a link to block `id` takes: its address for other apps, a block reference in Agaric. */
export function linkForms(id: string, content: string): CopiedForms {
  const address = `agaric://block/${id}`
  const documentText = `((${id}))`
  const name = nodesText(parse(content).content).split('\n')[0] || address
  return {
    documentText,
    html: htmlFrom(documentText, `<a href="${address}">${escapeHtml(name)}</a>`),
    text: address,
  }
}
