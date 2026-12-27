/**
 * TipTap extension: a copied reference pasted after a typed `((` or `[[`.
 *
 * *Copy as* > *Block reference* puts `((ULID))` on the clipboard. Pasted alone it
 * reads as its chip; pasted after an opening bracket, which is how a
 * reference is started by hand, it takes that bracket with it, so the text
 * keeps no stray `((` and the open picker does not search for the id.
 */

import { Extension } from '@tiptap/core'
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state'

const TOKENS = [
  { shape: /^\(\(([0-9A-Z]{26})\)\)$/, type: 'block_ref' },
  { shape: /^\[\[([0-9A-Z]{26})\]\]$/, type: 'block_link' },
]

/** The chip `text` is a copied reference to: its node type and target. */
export function copiedReference(text: string): { type: string; id: string } | null {
  for (const { shape, type } of TOKENS) {
    const id = shape.exec(text.trim())?.[1]
    if (id !== undefined) return { type, id }
  }
  return null
}

/** Where the `((` or `[[` just before the caret starts, or null. */
export function openedBrackets({ doc, selection: { $from, from, empty } }: EditorState) {
  if (!empty || $from.parent.type.spec.code || $from.parentOffset < 2) return null
  return ['((', '[['].includes(doc.textBetween(from - 2, from)) ? from - 2 : null
}

export const RefPaste = Extension.create({
  name: 'refPaste',
  // Ahead of the paste handlers that read the clipboard as Markdown or HTML.
  priority: 1100,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('refPaste'),
        props: {
          handlePaste: (view, event) => {
            const copied = copiedReference(event.clipboardData?.getData('text/plain') ?? '')
            const start = openedBrackets(view.state)
            if (copied === null || start === null) return false
            const { schema, selection, tr } = view.state
            const node = schema.nodes[copied.type]?.create({ id: copied.id })
            if (!node) return false
            view.dispatch(tr.replaceWith(start, selection.from, node).scrollIntoView())
            return true
          },
        },
      }),
    ]
  },
})
