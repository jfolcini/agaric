/** Page mode's `/footnote`: its number at the caret, and the note at the page's end with the caret in it. */

import type { NodeType } from '@tiptap/pm/model'
import { type EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'

import { nextFootnoteLabel } from '@/editor/footnotes'

export function insertFootnote({ doc, schema, tr }: EditorState): Transaction {
  const labels = new Set<string>()
  doc.descendants((node) => {
    if (node.type.name === 'footnote_ref') labels.add(node.attrs['label'] as string)
  })
  const label = nextFootnoteLabel(labels)
  const { footnote_ref, pageBlock, paragraph } = schema.nodes as Record<string, NodeType>
  const ref = () => (footnote_ref as NodeType).create({ label })
  tr.replaceSelectionWith(ref(), false)
  const note = (paragraph as NodeType).create(null, [ref(), schema.text(': ')])
  const at = tr.doc.content.size
  tr.insert(at, (pageBlock as NodeType).create({ blockId: null, depth: 0 }, note))
  // Past the opening of the block and of its paragraph.
  tr.setSelection(TextSelection.create(tr.doc, at + 2 + note.content.size))
  return tr.scrollIntoView()
}
