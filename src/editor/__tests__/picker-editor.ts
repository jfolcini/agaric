/**
 * A real editor around one picker extension, for typing at its input rules and
 * running its commands: what they did is read off the document.
 */

import { type Extension, Editor, type JSONContent } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { onTestFinished } from 'vitest'

import { BlockLink } from '@/editor/extensions/block-link'
import { BlockRef } from '@/editor/extensions/block-ref'
import { TagRef } from '@/editor/extensions/tag-ref'

/** An editor on one paragraph of `text`, all of it selected when `selected`. */
export function pickerEditor(picker: Extension, text = '', selected = false): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [Document, Paragraph, Text, TagRef, BlockLink, BlockRef, picker],
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }],
    },
  })
  onTestFinished(() => editor.destroy())
  editor.commands.focus('end')
  if (selected) editor.commands.setTextSelection({ from: 1, to: 1 + text.length })
  return editor
}

/** The paragraph's content: its text as strings, its chips as `{ type, attrs }` without empty attrs. */
export function inlineOf(editor: Editor): (string | JSONContent)[] {
  return ((editor.getJSON() as JSONContent).content?.[0]?.content ?? []).map((node) =>
    node.type === 'text'
      ? (node.text ?? '')
      : {
          type: node.type as string,
          attrs: Object.fromEntries(
            Object.entries(node.attrs ?? {}).filter(([, value]) => value != null),
          ),
        },
  )
}

/** Past every lookup and create whose mock has answered. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
