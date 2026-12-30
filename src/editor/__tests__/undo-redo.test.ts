import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { describe, expect, it, onTestFinished } from 'vitest'

import { UndoRedoKeys } from '@/editor/extensions/undo-redo'

describe('UndoRedoKeys', () => {
  it('Ctrl+Shift+Z with nothing left to redo takes nothing back', () => {
    const editor = new Editor({ extensions: [Document, Paragraph, Text, UndoRedoKeys] })
    onTestFinished(() => editor.destroy())
    const press = (shiftKey: boolean) =>
      editor.view.someProp('handleKeyDown', (handle) =>
        handle(
          editor.view,
          new KeyboardEvent('keydown', {
            key: shiftKey ? 'Z' : 'z',
            // oxlint-disable-next-line typescript/no-deprecated -- prosemirror-keymap finds a shifted letter by it
            keyCode: 90,
            ctrlKey: true,
            shiftKey,
          }),
        ),
      )
    editor.commands.insertContent('Hello')
    press(false)
    expect(editor.getText()).toBe('')
    for (let i = 0; i < 2; i++) {
      expect(press(true)).toBe(true)
      expect(editor.getText()).toBe('Hello')
    }
  })
})
