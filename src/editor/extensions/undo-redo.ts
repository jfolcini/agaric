/**
 * TipTap's history with its redo chords kept from undoing: ProseMirror tries a Shift chord nobody
 * took again without Shift, so a Ctrl+Shift+Z with nothing left to redo would run Ctrl+Z.
 */

import { UndoRedo } from '@tiptap/extensions'

export const UndoRedoKeys = UndoRedo.extend({
  addKeyboardShortcuts() {
    const redo = () => {
      this.editor.commands.redo()
      return true
    }
    return { ...this.parent?.(), 'Shift-Mod-z': redo, 'Shift-Mod-я': redo }
  },
})
