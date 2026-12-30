/** The line in the text that shows where what is dragged over it would land. */

import { Dropcursor } from '@tiptap/extensions'
import type { EditorView } from '@tiptap/pm/view'

import { carriesFiles } from '@/lib/file-drag'
import { carriesPage } from '@/lib/page-drag'

export const DropMark = Dropcursor.extend({
  extendNodeSchema: ({ name }) => ({
    /** A file goes to the block, not into its text, and a code block takes no link. */
    disableDropCursor: (view: EditorView, _at: unknown, { dataTransfer }: DragEvent) => {
      if (dataTransfer === null) return false
      const none = carriesFiles(dataTransfer) || (name === 'codeBlock' && carriesPage(dataTransfer))
      // The line drawn where the drag was before stays otherwise.
      const drawn = view.dom.offsetParent?.querySelector<HTMLElement>(':scope > .drop-mark')
      if (drawn) drawn.hidden = none
      return none
    },
  }),
}).configure({ color: false, class: 'drop-mark', width: 2 })
