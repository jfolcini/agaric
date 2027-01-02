import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { focusSoon } from '@/editor/focus-soon'

let editor: Editor
let view: HTMLElement
let field: HTMLInputElement

beforeEach(() => {
  document.body.innerHTML = '<main tabindex="-1"><div id="editor"></div></main><input />'
  view = document.querySelector('main') as HTMLElement
  field = document.querySelector('input') as HTMLInputElement
  editor = new Editor({
    element: document.querySelector('#editor') as HTMLElement,
    extensions: [Document, Paragraph, Text],
  })
})

afterEach(() => {
  editor.destroy()
  document.body.innerHTML = ''
})

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

it('takes the focus from the view around it, which a page that opens gets', async () => {
  focusSoon(editor)
  view.focus()
  await nextFrame()
  expect(editor.view.dom).toHaveFocus()
})

it('leaves a field the user went to its focus', async () => {
  focusSoon(editor)
  field.focus()
  await nextFrame()
  expect(field).toHaveFocus()
})
