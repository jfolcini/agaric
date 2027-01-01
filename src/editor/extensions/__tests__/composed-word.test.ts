/** A word an Android keyboard is composing, in a block's editor and in the page's Markdown. */

import { renderHook, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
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

let mount: (content: string) => void

async function blockEditor(content: string): Promise<Editor> {
  const hook = renderHook(() => useRovingEditor({}))
  await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
  mount = (text) => hook.result.current.mount('01BLOCK0000000000000000001', text)
  mount(content)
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

    await compose('go smil')
    editor.commands.insertContentAt({ from: 4, to: 8 }, '🥰')
    expect(editor.view.dom).toHaveAttribute('inputmode', 'text')
  })

  it('the keyboard goes on beside a letter of a connected one', async () => {
    await start(open, 'go sm')
    await compose('go smi')
    editor.view.dom.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertText', data: '!', bubbles: true }),
    )
    const text = document.createTreeWalker(editor.view.dom, NodeFilter.SHOW_TEXT).nextNode() as Text
    text.data = 'go smi!'
    getSelection()?.collapse(text, 7)
    await settled()
    expect(editor.state.doc.textContent).toBe('go smi!')
    expect(editor.view.dom).toHaveAttribute('inputmode', 'text')

    editor.commands.insertContentAt({ from: 4, to: 7 }, '🥰')
    expect(editor.view.dom).not.toHaveAttribute('inputmode')
  })

  it('the keyboard starts again once Enter on a connected one has picked an entry', async () => {
    await start(open, 'go sm')
    await compose('go smi')
    editor.view.dom.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true }),
    )
    editor.commands.insertContentAt({ from: 4, to: 7 }, '🥰')

    expect(editor.view.dom).not.toHaveAttribute('inputmode')
  })

  it('the keyboard goes on once its word is over', async () => {
    await start(open, 'go sm')
    await compose('go smi')
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    editor.commands.insertContentAt({ from: 4, to: 7 }, '🥰')

    expect(editor.view.dom).toHaveAttribute('inputmode', 'text')
  })
})

describe('the word the keyboard takes up', () => {
  /** The caret at the line's end, typing there in `marks`; the text node it is behind. */
  async function takeUp(
    line: string,
    marks: string[],
    event = 'compositionstart',
  ): Promise<Node | null | undefined> {
    await start(blockEditor, line)
    const { schema, doc, tr } = editor.state
    const end = TextSelection.create(doc, doc.content.size - 1)
    const stored = marks.map((name) => schema.mark(name))
    editor.view.dispatch(tr.setSelection(end).setStoredMarks(stored))
    const text = [...editor.view.dom.querySelectorAll('p, strong')].at(-1)?.firstChild
    editor.view.dom.dispatchEvent(new CompositionEvent(event, { bubbles: true }))
    return text
  }

  // Redrawn, it would restart the keyboard, which would take it up again, without end.
  it.each([
    ['go **on**', []],
    ['go on', ['bold']],
  ])('is not redrawn at the end of %s', async (line, marks) => {
    const text = await takeUp(line, marks)
    expect(editor.view.composing).toBe(true)
    expect(text?.isConnected).toBe(true)
    expect(editor.view.dom.querySelector('img')).toBeNull()
  })

  it('is not redrawn by its next letter after a rest', async () => {
    const text = await takeUp('go **on**', [], 'compositionupdate')
    expect(text?.isConnected).toBe(true)
    expect(editor.view.dom.querySelector('img')).toBeNull()
  })

  it.each(['go ', ''])('has its formatting ready where no word is, behind “%s”', async (line) => {
    await takeUp(line, ['bold'])
    expect(editor.view.dom.querySelector('strong > img')).not.toBeNull()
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

  it.each(['go', `[[${PAGE_ID}]]ok`, `x[[${PAGE_ID}]]`])(
    'is the web view’s in %s',
    async (line) => {
      await start(blockEditor, line)
      editor.commands.setTextSelection(line.startsWith('x') ? 2 : editor.state.doc.content.size - 1)
      expect(backspace()).toBe(false)
    },
  )
})

describe('the caret Chromium puts in a chip', () => {
  /** What ProseMirror makes of it, with the caret at `caret` before. */
  const selectChip = (caret: number) => {
    editor.commands.setTextSelection(caret)
    const title = editor.view.dom.querySelector('[data-type="block-link"]')?.lastChild
    getSelection()?.collapse(title?.firstChild ?? null, 1)
    const { state } = editor.view
    editor.view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, 4)))
    return editor.state.selection.toJSON()
  }
  const chip = { type: 'node', anchor: 4 }

  beforeEach(async () => {
    await start(blockEditor, `go [[${PAGE_ID}]]`)
    editor.view.dom.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText' }))
  })

  it.each([4, 5])('goes back beside the chip, to %s, after an edit, once', (caret) => {
    expect(selectChip(caret)).toEqual({ type: 'text', anchor: caret, head: caret })
    expect(selectChip(caret)).toEqual(chip)
  })

  it('selects a chip it was not beside', () => {
    expect(selectChip(2)).toEqual(chip)
  })

  // As a tap on an equation in another block does: the editor moves there, and the field opens.
  it('selects the equation of the block the editor moved to', () => {
    mount('$x$')
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 1)))
    expect(editor.state.selection.toJSON()).toEqual({ type: 'node', anchor: 1 })
  })

  it.each(['keydown', 'mousedown'])('selects the chip after a %s', (type) => {
    editor.view.dom.dispatchEvent(new Event(type))
    expect(selectChip(5)).toEqual(chip)
  })
})
