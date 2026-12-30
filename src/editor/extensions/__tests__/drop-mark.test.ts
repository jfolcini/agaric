import { Editor } from '@tiptap/core'
import { CodeBlock } from '@tiptap/extension-code-block'
import { Document } from '@tiptap/extension-document'
import { Paragraph } from '@tiptap/extension-paragraph'
import { Text } from '@tiptap/extension-text'
import { afterEach, describe, expect, it } from 'vitest'

import { DropMark } from '@/editor/extensions/drop-mark'
import { setPageDragData } from '@/lib/page-drag'

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  document.body.innerHTML = ''
})

describe('DropMark', () => {
  it('shows no line for a file, nor for a page over code', () => {
    document.body.innerHTML = '<div id="box"><div class="drop-mark"></div></div>'
    const element = document.getElementById('box') as HTMLElement
    const drawn = element.firstElementChild as HTMLElement
    editor = new Editor({
      element,
      extensions: [Document, Paragraph, Text, CodeBlock, DropMark],
      content: '<p>text</p><pre><code>code</code></pre>',
    })
    const { view } = editor
    Object.defineProperty(view.dom, 'offsetParent', { value: element })
    const [text, code] = [view.state.doc.child(0), view.state.doc.child(1)]
    const none = (node: typeof text, dataTransfer: DataTransfer) =>
      node.type.spec['disableDropCursor'](view, null, { dataTransfer })
    const file = { types: ['Files'] } as unknown as DataTransfer
    const page = new DataTransfer()
    setPageDragData(page, 'PAGE')

    expect(none(text, file)).toBe(true)
    expect(none(text, page)).toBe(false)
    expect(drawn.hidden).toBe(false)
    expect(none(code, page)).toBe(true)
    expect(drawn.hidden).toBe(true)
  })
})
