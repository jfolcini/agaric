/** What plain text another program copied is, read the same in block mode and page mode. */

import { parse, serialize } from '@/editor/markdown-serializer'
import { parsePastedText } from '@/editor/source-buffer-document'
import type { InlineNode } from '@/editor/types'
import type { ListStyle } from '@/lib/list-style'
import { TASK_STATE_TO_MARKER, type TodoState } from '@/lib/task-states'

/** The sign a list copied as text has where Markdown has `-`. */
const BULLET_RE = /^([ \t]*)[•◦▪‣][ \t]+(?=\S)/gm

/** What code has no line of: a list item, a quote, a table's row, a fence or a property. */
const MARKDOWN_LINE_RE = /^[ \t]*(?:[-*+>|][ \t]|\d{1,9}[.)][ \t]|```|~~~|[\w-]+::(?:[ \t]|$))/

const linesOf = (text: string): string[] => text.replace(/\r\n?/g, '\n').split('\n')

/** Whether the lines of `text` are indented as code is: under a line that is not, two or more. */
function isIndentedAsCode(text: string): boolean {
  const lines = linesOf(text)
  if (lines.some((line) => MARKDOWN_LINE_RE.test(line))) return false
  const isIndented = (line: string | undefined): boolean => /^(?: {2}|\t)\s*\S/.test(line ?? '')
  return (
    lines.filter(isIndented).length > 1 &&
    lines.some((line, i) => /^\S/.test(line) && isIndented(lines[i + 1]))
  )
}

/**
 * `text` of another program as the Markdown to read it as: a line after `•` is a list item, and
 * code is one block with its lines, the empty ones and their indentation too.
 */
export function outsideText(text: string): string {
  if (isIndentedAsCode(text)) {
    const lines = text.replace(/\s+$/, '').split(/\r\n?|\n/)
    const content: InlineNode[] = []
    for (const [i, line] of lines.entries()) {
      if (i > 0) content.push({ type: 'hardBreak' })
      if (line !== '') content.push({ type: 'text', text: line })
    }
    const written = serialize({ type: 'doc', content: [{ type: 'paragraph', content }] })
    // The block's text reads an indented `#` as text, a paste as a heading.
    return written.replace(/^([ \t]+)(?=#{1,6}(?:[ \t]|$))/gm, '$1\\')
  }
  return text.includes('```') ? text : text.replace(BULLET_RE, '$1- ')
}

/**
 * `text` pasted into an empty task or list block, each of its lines one of that kind; as it is where
 * it is one line, code, or has any other block in it.
 */
export function asLinesOf(text: string, todoState: TodoState | null, style: ListStyle): string {
  if ((todoState === null && style === 'none') || isIndentedAsCode(text)) return text
  const lines = linesOf(text).filter((line) => line.trim() !== '')
  const isPlain = parsePastedText(text).every(
    (block) =>
      block.depth === 0 &&
      block.listStyle === null &&
      block.todoState === null &&
      block.propertyLines.length === 0 &&
      parse(block.contentAsWritten).content?.every((node) => node.type === 'paragraph'),
  )
  if (lines.length < 2 || !isPlain) return text
  const item = style === 'ordered' ? '1. ' : '- '
  const sign = todoState === null ? item : `- [${TASK_STATE_TO_MARKER[todoState]}] `
  return lines.map((line) => sign + line.trim()).join('\n')
}
