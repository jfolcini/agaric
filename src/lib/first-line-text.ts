import { parse } from '@/editor/markdown-serializer'
import type { BlockLevelNode, InlineNode } from '@/editor/types'
import { getPageDisplayName } from '@/lib/page-display'

/** How a link and a tag in the text read their targets. */
export interface LinkNames {
  title: (id: string) => string
  tagName: (id: string) => string
}

function inlineText(node: InlineNode, names: LinkNames): string {
  switch (node.type) {
    case 'text': {
      return node.text
    }
    case 'block_link': {
      return node.attrs.label ?? getPageDisplayName(names.title(node.attrs.id), 'leaf').label
    }
    case 'block_ref': {
      return names.title(node.attrs.id)
    }
    case 'tag_ref': {
      return `#${names.tagName(node.attrs.id)}`
    }
    case 'footnote_ref':
    case 'hardBreak':
    case 'image':
    case 'math_inline': {
      return ''
    }
  }
}

/** The text of a line's block: a paragraph or heading, alone or first in a quote or list. */
function blockText(node: BlockLevelNode | undefined, names: LinkNames): string {
  switch (node?.type) {
    case 'paragraph':
    case 'heading': {
      const inline = node.content ?? []
      const lineEnd = inline.findIndex((child) => child.type === 'hardBreak')
      return (lineEnd < 0 ? inline : inline.slice(0, lineEnd))
        .map((child) => inlineText(child, names))
        .join('')
    }
    case 'blockquote': {
      return blockText(node.content?.[0], names)
    }
    case 'bulletList':
    case 'orderedList': {
      return blockText(node.content?.[0]?.content?.[0], names)
    }
    case undefined:
    case 'codeBlock':
    case 'horizontalRule':
    case 'math_block':
    case 'table': {
      return ''
    }
  }
}

/**
 * The first line of a block's Markdown as plain text, its links read as their
 * chips read them; '' for a line without words (an empty one, a table, code, a
 * picture).
 */
export function firstLineText(content: string, names: LinkNames): string {
  // All of it, not its first line: an equation's would read as the text `$$`.
  return blockText(parse(content).content?.[0], names)
}
