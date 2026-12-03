/**
 * The HTML paste's converter is a lazy chunk (#750). When its `import()`
 * rejects, `convertAndInsert` pastes the plain text instead, unless the view
 * was destroyed while the import was in flight (#2033): then nothing may be
 * dispatched against it.
 */

import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Text from '@tiptap/extension-text'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { convertAndInsert, HtmlPaste } from '@/editor/extensions/html-paste'
import { TaskParagraph } from '@/editor/extensions/task-paragraph'
import { logger } from '@/lib/logger'

vi.mock('@/editor/inline-turndown', () => {
  throw new Error('chunk load failed')
})

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  editor = null
  vi.restoreAllMocks()
})

function build(): Editor {
  return new Editor({
    element: document.createElement('div'),
    extensions: [Document, TaskParagraph, Text, HtmlPaste],
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi ' }] }],
    },
  })
}

describe('convertAndInsert — the converter chunk fails to load', () => {
  it('pastes the plain text, and logs why', async () => {
    const warn = vi.spyOn(logger, 'warn')
    editor = build()
    editor.commands.setTextSelection(4)

    await convertAndInsert(editor.view, '<p>pasted</p>', 'pasted', null)

    expect(editor.state.doc.textContent).toBe('hi pasted')
    expect(warn).toHaveBeenCalledWith(
      'htmlPaste',
      'conversion failed; falling back to plain text',
      undefined,
      // vitest wraps the factory's throw in an error from its own realm
      expect.anything(),
    )
  })

  it('dispatches nothing when the view was destroyed while the chunk loaded', async () => {
    const ed = build()
    const { view } = ed
    const dispatch = vi.spyOn(view, 'dispatch')

    const pending = convertAndInsert(view, '<p>pasted</p>', 'pasted', null)
    ed.destroy()

    await expect(pending).resolves.toBeUndefined()
    expect(dispatch).not.toHaveBeenCalled()
  })
})
