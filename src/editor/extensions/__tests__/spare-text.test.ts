import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SpareText } from '@/editor/extensions/spare-text'

// Off in every other test (`src/test-setup.ts`).
vi.unmock('@/editor/extensions/spare-text')

const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)'

let editor: Editor | undefined

function open(userAgent: string): Editor {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  editor = new Editor({
    extensions: [Document, Paragraph, Text, SpareText],
    content: '<p>one</p><p>two</p>',
  })
  return editor
}

describe('SpareText', () => {
  afterEach(() => {
    editor?.destroy()
    vi.restoreAllMocks()
  })

  it('keeps an unseen line after the last block in WebKitGTK', () => {
    const { view, commands } = open(`${LINUX} Version/26.0 Safari/605.1.15`)
    commands.insertContentAt(view.state.doc.content.size, '<p>three</p>')

    expect(Array.from(view.dom.children, (child) => child.tagName)).toEqual(['P', 'P', 'P', 'SPAN'])
    const spare = view.dom.lastElementChild
    expect(spare?.textContent).toMatch(/^ {1000,}$/)
    expect(spare).toHaveClass('sr-only', 'select-none')
    expect(spare).toHaveAttribute('role', 'img')
    expect(spare).toHaveAttribute('aria-hidden', 'true')
    expect(spare).toHaveAttribute('data-find-skip')
    expect(view.state.doc.textContent).toBe('onetwothree')
  })

  it('adds nothing in another webview', () => {
    const { view } = open(`${LINUX} Chrome/140.0 Safari/537.36`)
    expect(view.dom.children).toHaveLength(2)
  })
})
