/** A word an Android keyboard is composing, in a block's editor and in the page's Markdown. */

import { renderHook, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { linesContent, sourceBufferExtensions } from '@/editor/source-buffer'
import { useRovingEditor } from '@/editor/use-roving-editor'

const PAGE_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

let editor: Editor

beforeEach(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/133 Mobile Safari/537.36',
  )
})
afterEach(() => {
  editor.view.dom.remove()
  editor.destroy()
  vi.restoreAllMocks()
})

async function blockEditor(content: string): Promise<Editor> {
  const hook = renderHook(() => useRovingEditor({}))
  await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
  hook.result.current.mount('01BLOCK0000000000000000001', content)
  return hook.result.current.editor as Editor
}

const sourceBuffer = (text: string) =>
  Promise.resolve(
    new Editor({
      extensions: sourceBufferExtensions([]),
      content: linesContent({ text, lineIds: [null] }),
      editorProps: { attributes: { inputmode: 'text' } },
    }),
  )

/** In the page, where the caret can be put in it. */
async function start(open: (content: string) => Promise<Editor>, content: string): Promise<void> {
  editor = await open(content)
  document.body.append(editor.view.dom)
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Types `to` over the line as a keyboard composing does: Chromium writes it, then ProseMirror reads it. */
async function compose(to: string): Promise<void> {
  const { dom } = editor.view
  const text = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT).nextNode() as Text
  if (!editor.view.composing)
    dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  dom.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: to }))
  text.data = to
  getSelection()?.collapse(text, to.length)
  await settled()
  expect(editor.state.doc.textContent).toBe(to)
}

describe.each([
  ['a block', blockEditor],
  ['the page’s Markdown', sourceBuffer],
])('in %s', (_, open) => {
  it('the keyboard goes on with a word nothing but it has written', async () => {
    await start(open, 'go sm')
    await compose('go smi')
    await compose('go smil')
    editor.view.dispatch(editor.state.tr)

    expect(editor.view.dom).toHaveAttribute('inputmode', 'text')
    expect(editor.view.composing).toBe(true)
  })

  it('the keyboard starts again once the editor has rewritten its word', async () => {
    await start(open, 'go sm')
    await compose('go smi')
    editor.commands.insertContentAt({ from: 4, to: 7 }, '🥰')

    expect(editor.view.dom).not.toHaveAttribute('inputmode')
    expect(editor.view.composing).toBe(false)
  })
})

describe('the keyboard’s Backspace', () => {
  /** Whether the web view was kept from doing it. */
  function backspace(): boolean {
    const event = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      bubbles: true,
      cancelable: true,
    })
    editor.view.dom.dispatchEvent(event)
    return event.defaultPrevented
  }

  const chip = () => editor.view.dom.querySelector('[data-type="block-link"]')

  it('takes the chip the caret is behind, not a letter of its text', async () => {
    await start(blockEditor, `go [[${PAGE_ID}]]`)
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)

    expect(backspace()).toBe(true)
    expect(editor.state.doc.textContent).toBe('go ')
    expect(chip()).toBeNull()
  })

  it.each(['x', '🥰'])(
    'takes %s behind a chip, and leaves the caret behind the chip',
    async (last) => {
      await start(blockEditor, `go [[${PAGE_ID}]]${last}`)
      editor.commands.setTextSelection(editor.state.doc.content.size - 1)

      expect(backspace()).toBe(true)
      expect(editor.state.doc.textContent).toBe('go ')
      expect(chip()).not.toBeNull()
      expect(editor.state.selection.$from.nodeBefore?.type.name).toBe('block_link')
    },
  )

  it.each(['go', `[[${PAGE_ID}]]ok`, `x[[${PAGE_ID}]]`])(
    'is the web view’s in %s',
    async (line) => {
      await start(blockEditor, line)
      editor.commands.setTextSelection(line.startsWith('x') ? 2 : editor.state.doc.content.size - 1)
      expect(backspace()).toBe(false)
    },
  )
})
