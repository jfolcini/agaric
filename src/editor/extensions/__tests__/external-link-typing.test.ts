/** What an Android keyboard composes at the end of a link's label (#8333). */

import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ExternalLink } from '@/editor/extensions/external-link'

// Before the imports: TipTap asks as the editor is made.
vi.hoisted(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/133 Mobile Safari/537.36',
  )
})

const HREF = 'https://example.org'

let editor: Editor

/** An editor with the caret at the end of its link's label. */
function open(): HTMLAnchorElement {
  const element = document.createElement('div')
  document.body.append(element)
  editor = new Editor({
    element,
    extensions: [Document, Paragraph, Text, ExternalLink],
    content: `<p>See <a href="${HREF}">word</a> more</p>`,
  })
  editor.commands.setTextSelection(1 + 'See word'.length)
  const link = editor.view.dom.querySelector('a') as HTMLAnchorElement
  getSelection()?.collapse(link.firstChild, 'word'.length)
  return link
}

/** happy-dom's event has no `getTargetRanges`, the text it is to replace. */
function beforeInput(inputType: string): void {
  const event = new InputEvent('beforeinput', { inputType, bubbles: true })
  editor.view.dom.dispatchEvent(Object.assign(event, { getTargetRanges: () => [] }))
}

afterEach(() => editor.destroy())

describe('a word composed at the end of a link label', () => {
  it('finds no link while it goes in, and the link is whole right after', async () => {
    const link = open()
    beforeInput('insertCompositionText')
    expect(link.hasAttribute('href')).toBe(false)

    await vi.waitFor(() => expect(link.getAttribute('href')).toBe(HREF))
    expect(link.isConnected).toBe(true)
    expect(editor.getHTML()).toContain(`href="${HREF}"`)
  })

  it('finds the link where typing is to leave it', () => {
    const link = open()
    editor.view.dispatch(editor.state.tr.setStoredMarks([]))
    beforeInput('insertCompositionText')
    expect(link.getAttribute('href')).toBe(HREF)
  })

  it('leaves the link alone for a letter that is not composed', () => {
    const link = open()
    beforeInput('insertText')
    expect(link.getAttribute('href')).toBe(HREF)
  })
})
