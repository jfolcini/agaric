/** An Android keyboard's Backspace on a character right behind a chip (#8315). */

import { renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useRovingEditor } from '@/editor/use-roving-editor'

// Before the imports: ProseMirror asks once, as it loads.
vi.hoisted(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/133 Mobile Safari/537.36',
  )
})

const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

let editor: Editor

async function open(content: string): Promise<void> {
  const hook = renderHook(() => useRovingEditor({}))
  await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
  hook.result.current.mount('01BLOCK0000000000000000001', content)
  editor = hook.result.current.editor as Editor
  document.body.append(editor.view.dom)
  editor.view.focus()
  // The mount takes the focus a moment later, which would put the caret right by itself.
  await settled()
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

afterEach(() => {
  editor.view.dom.remove()
  editor.destroy()
})

const line = () => editor.view.dom.querySelector('p') as HTMLElement

/** The text node and place `count` characters into the line, a chip's own counted, as Chromium has it. */
function placeAt(count: number): [Text, number] {
  const texts = document.createTreeWalker(line(), NodeFilter.SHOW_TEXT)
  let left = count
  let node = texts.nextNode() as Text
  while (left > node.data.length) {
    left -= node.data.length
    node = texts.nextNode() as Text
  }
  return [node, left]
}

/** Deletes the character at the start of the line's last text as Chromium does for a keyboard. */
function backspace(): void {
  const { dom } = editor.view
  const last = [...line().childNodes].findLast((n) => n.nodeType === Node.TEXT_NODE) as Text
  const before = (line().textContent ?? '').length - last.data.length
  getSelection()?.collapse(last, 1)
  const init = { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' }
  dom.dispatchEvent(new InputEvent('beforeinput', init))
  last.data = last.data.slice(1)
  getSelection()?.collapse(last, 0)
  dom.dispatchEvent(new InputEvent('input', init))
  // One character short, where the chip's text ends.
  getSelection()?.collapse(...placeAt(before - 1))
}

const caretIsInChip = () =>
  getSelection()?.focusNode?.parentElement?.closest('[contenteditable="false"]') != null

const caretInEditor = () => {
  const { node, offset } = editor.view.domAtPos(editor.state.selection.from)
  return [node, offset]
}
const caretInPage = () => [getSelection()?.focusNode, getSelection()?.focusOffset]

describe('Backspace on a space right behind a chip', () => {
  it.each([
    ['a link', `go [[${ID}]]`],
    ['a tag', `go #[${ID}]`],
    ['a block', `go ((${ID}))`],
    ['a footnote', 'go [^1]'],
    ['an equation', 'go $x$'],
    ['a tag before an equation', `go #[${ID}]$x$`],
  ])('leaves the caret out of %s, and the line as it is', async (_, start) => {
    await open(`${start} more`)
    const { nodeSize } = editor.state.doc
    backspace()
    expect(caretIsInChip()).toBe(false)

    await settled()
    expect(editor.state.doc.nodeSize).toBe(nodeSize - 1)
    expect(editor.state.selection.$from.nodeAfter?.text).toBe('more')
    expect(line().textContent).not.toContain('\u200B')
    expect(caretInPage()).toEqual(caretInEditor())

    editor.view.dispatch(editor.state.tr.insertText('ok'))
    expect(editor.state.doc.textContent).toBe('go okmore')
  })
})

describe('the end of a composed word with the caret right behind a chip', () => {
  /** The keyboard lets go of `more`, and Chromium of the caret. */
  async function endComposition(): Promise<void> {
    await open(`go #[${ID}]more`)
    const caret = editor.state.doc.content.size - 1 - 'more'.length
    editor.commands.setTextSelection(caret)
    getSelection()?.removeAllRanges()
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  }

  it('leaves the page a caret that takes typing', async () => {
    await endComposition()
    expect(line().contains(getSelection()?.focusNode ?? null)).toBe(true)
    expect(caretIsInChip()).toBe(false)
  })

  it.each(['keydown', 'beforeinput', 'compositionstart'])(
    'has the caret behind the chip for a %s that comes at once',
    async (type) => {
      await endComposition()
      editor.view.dom.dispatchEvent(new Event(type, { bubbles: true }))
      expect(line().textContent).not.toContain('\u200B')
      expect(caretInPage()).toEqual(caretInEditor())
    },
  )

  it('has the caret behind the chip when the keyboard lets go of the word it deleted', async () => {
    await open(`go #[${ID}] more`)
    backspace()
    const { from } = editor.state.selection
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await settled()
    expect(editor.state.selection.from).toBe(from)
    expect(caretInPage()).toEqual(caretInEditor())
    expect(line().textContent).not.toContain('\u200B')
  })

  it('leaves a word still being composed alone', async () => {
    await open(`go #[${ID}]`)
    const inputType = 'insertCompositionText'
    editor.view.dom.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }))
    expect(line().textContent).not.toContain('\u200B')
  })

  it('leaves the line alone when the composition ends by leaving the editor', async () => {
    await open(`go #[${ID}]`)
    otherField().focus()
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(line().textContent).not.toContain('\u200B')
  })

  it('takes no focus back from a field that got it meanwhile', async () => {
    await endComposition()
    const field = otherField()
    field.focus()
    await settled()
    expect(document.activeElement).toBe(field)
    expect(line().textContent).not.toContain('\u200B')
  })
})

function otherField(): HTMLInputElement {
  const field = document.createElement('input')
  document.body.append(field)
  return field
}
