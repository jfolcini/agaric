/** What a command that writes a value leaves of the editor's own undo steps. */

import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { UndoRedo } from '@tiptap/extensions'
import { expect, it, onTestFinished } from 'vitest'

import { makeSyntheticCtx } from '@/components/block-tree/use-block-slash-commands/__tests__/test-utils'
import { saveTyping } from '@/components/block-tree/use-block-slash-commands/helpers'
import type { SlashCommandContext } from '@/components/block-tree/use-block-slash-commands/types'

it.each([
  ['typed', 'forgets the editor’s steps once the text is saved', false],
  ['', 'keeps them while the text is not saved', true],
])('with %j stored, it %s', async (storedMarkdown, _, undoable) => {
  const editor = new Editor({ extensions: [Document, Paragraph, Text, UndoRedo] })
  onTestFinished(() => editor.destroy())
  editor.commands.insertContent('typed')
  const { ctx } = makeSyntheticCtx()
  const rovingEditor = { ...ctx.rovingEditor, editor, activeBlockId: ctx.blockId, storedMarkdown }

  await saveTyping({ ...ctx, rovingEditor } as SlashCommandContext)

  expect(editor.can().undo()).toBe(undoable)
})
