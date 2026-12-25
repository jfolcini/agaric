/** A copied `((ULID))` or `[[ULID]]` pasted after a typed `((` or `[[`. */

import { renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'

import { copiedReference } from '@/editor/extensions/ref-paste'
import { type RovingEditorHandle, useRovingEditor } from '@/editor/use-roving-editor'

const ID = '01BLOCK0000000000000000REF'

let handle: RovingEditorHandle | null = null
afterEach(() => handle?.editor?.destroy())

/** What the block holds after `text` is pasted at its end. */
async function pasted(markdown: string, text: string): Promise<string | null> {
  const hook = renderHook(() => useRovingEditor({}))
  await waitFor(() => expect(hook.result.current.editor).not.toBeNull())
  handle = hook.result.current
  handle.mount('01BLOCK0000000000000000001', markdown)
  const editor = handle.editor as Editor
  editor.commands.focus('end')
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', text)
  const event = new ClipboardEvent('paste', { clipboardData })
  editor.view.someProp('handlePaste', (fn) =>
    fn(editor.view, event, editor.state.selection.content()),
  )
  return handle.unmount()
}

describe('copiedReference', () => {
  it('reads a whole reference, and nothing else', () => {
    expect(copiedReference(` ((${ID}))\n`)).toEqual({ type: 'block_ref', id: ID })
    expect(copiedReference(`[[${ID}]]`)).toEqual({ type: 'block_link', id: ID })
    expect(copiedReference(`see ((${ID}))`)).toBeNull()
    expect(copiedReference(ID)).toBeNull()
  })
})

describe('a copied reference pasted after an open bracket', () => {
  it.each([
    ['see ((', `((${ID}))`],
    ['see [[', `((${ID}))`],
    ['see [[', `[[${ID}]]`],
  ])('%s and %s leave the reference alone', async (typed, copied) => {
    expect(await pasted(typed, copied)).toBe(`see ${copied}`)
  })

  it('is left to the code block it is pasted in', async () => {
    expect(await pasted('```\nf((\n```', `((${ID}))`)).toBeNull()
  })
})
