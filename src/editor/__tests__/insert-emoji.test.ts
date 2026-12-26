/** `insertEmoji` unit tests. */

import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { describe, expect, it, vi } from 'vitest'

import { insertEmoji } from '@/editor/insert-emoji'
import { logger } from '@/lib/logger'

/** An editor holding `content`. */
function editing(content: string): Editor {
  return new Editor({
    extensions: [Document, Paragraph, Text, HorizontalRule],
    content,
  })
}

describe('insertEmoji', () => {
  it('inserts the emoji at the cursor, with the cursor behind it', () => {
    const editor = editing('<p>Wonderful</p>')
    editor.commands.setTextSelection(5)
    expect(insertEmoji(editor, '\u{1F680}')).toBe(true)
    expect(editor.getText()).toBe('Wond\u{1F680}erful')
    expect(editor.state.selection.anchor).toBe(7)
  })

  it('inserts it after a selected word, and keeps the word', () => {
    const editor = editing('<p>Wonderful morning</p>')
    editor.commands.setTextSelection({ from: 1, to: 10 })
    expect(insertEmoji(editor, '\u{1F680}')).toBe(true)
    expect(editor.getText()).toBe('Wonderful\u{1F680} morning')
  })

  it('keeps a selected divider', () => {
    const editor = editing('<p>above</p><hr>')
    editor.commands.setNodeSelection(7)
    expect(insertEmoji(editor, '\u{1F680}')).toBe(true)
    expect(editor.getHTML()).toContain('<p>above</p><hr>')
    expect(editor.getText()).toContain('\u{1F680}')
  })

  it('returns false (no-op) when there is no editor', () => {
    const warned = vi.spyOn(logger, 'warn')
    expect(insertEmoji(null, '\u{1F600}')).toBe(false)
    expect(warned).toHaveBeenCalledExactlyOnceWith('insert-emoji', 'no editor for emoji insert', {
      char: '\u{1F600}',
    })
    warned.mockRestore()
  })

  it('returns false for an empty char without touching the editor', () => {
    const editor = editing('<p>Wonderful</p>')
    expect(insertEmoji(editor, '')).toBe(false)
    expect(editor.getText()).toBe('Wonderful')
  })

  it('returns false when the chain throws (logged, not propagated)', () => {
    const editor = {
      chain: () => {
        throw new Error('editor destroyed')
      },
    } as unknown as Editor

    expect(insertEmoji(editor, '\u{1F525}')).toBe(false)
  })

  it('no-ops gracefully on a destroyed editor (no chain, no throw) (#1064)', () => {
    const chain = vi.fn()
    const dead = {
      isDestroyed: true,
      chain,
    } as unknown as Editor

    expect(insertEmoji(dead, '\u{1F525}')).toBe(false)
    expect(chain).not.toHaveBeenCalled()
  })
})
