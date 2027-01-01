/** What an on-screen keyboard commits, in a block's editor and in the page's Markdown. */

import { renderHook, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { sourceBufferExtensions } from '@/editor/source-buffer'
import { useRovingEditor } from '@/editor/use-roving-editor'

let editor: Editor | null = null
afterEach(() => editor?.destroy())

async function blockEditor(): Promise<Editor> {
  const hook = renderHook(() => useRovingEditor({}))
  await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
  hook.result.current.mount('01BLOCK0000000000000000001', 'Above')
  return hook.result.current.editor as Editor
}

const sourceBuffer = () =>
  Promise.resolve(new Editor({ extensions: sourceBufferExtensions([]), content: '' }))

/** Commit `data` on `target`; what was pasted of it, and whether the web view was kept from it. */
function commit(ed: Editor, data: string, target: HTMLElement = ed.view.dom) {
  const pasted = vi.fn()
  ed.view.dom.addEventListener(
    'paste',
    (e) => {
      e.stopImmediatePropagation()
      pasted(e.clipboardData?.getData('text/plain'))
    },
    { capture: true, once: true },
  )
  const event = new InputEvent('beforeinput', {
    inputType: 'insertText',
    data,
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(event)
  return { pasted: pasted.mock.calls.flat(), kept: event.defaultPrevented }
}

describe.each([
  ['a block', blockEditor],
  ['the page’s Markdown', sourceBuffer],
])('in %s', (_, open) => {
  it('several lines are pasted, and nothing is typed', async () => {
    editor = await open()
    expect(commit(editor, 'Apples\nPlums')).toEqual({ pasted: ['Apples\nPlums'], kept: true })
  })

  it('a word is left to be typed', async () => {
    editor = await open()
    expect(commit(editor, 'Apples')).toEqual({ pasted: [], kept: false })
  })
})

it('a field inside the text takes its own lines', async () => {
  editor = await blockEditor()
  const field = document.createElement('textarea')
  editor.view.dom.append(field)
  expect(commit(editor, 'x\ny', field)).toEqual({ pasted: [], kept: false })
})
