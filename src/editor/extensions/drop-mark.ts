/** The line in the text that shows where what is dragged over it would land. */

import { Dropcursor } from '@tiptap/extensions'

export const DropMark = Dropcursor.configure({ color: false, class: 'drop-mark', width: 2 })
