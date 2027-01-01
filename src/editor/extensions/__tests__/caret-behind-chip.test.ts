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
    const { node, offset } = editor.view.domAtPos(editor.state.selection.from)
    expect([getSelection()?.focusNode, getSelection()?.focusOffset]).toEqual([node, offset])

    editor.view.dispatch(editor.state.tr.insertText('ok'))
    expect(editor.state.doc.textContent).toBe('go okmore')
  })
})
