/** `insertEmojiIntoActiveEditor` unit tests. */

import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { setActiveEditor } from '@/editor/active-editor'
import { insertEmojiIntoActiveEditor } from '@/editor/insert-emoji'

afterEach(() => {
  setActiveEditor(null)
})

/** An editor holding `content`, the active one. */
function activate(content: string): Editor {
  const editor = new Editor({
    extensions: [Document, Paragraph, Text, HorizontalRule],
    content,
  })
  setActiveEditor(editor)
  return editor
}

describe('insertEmojiIntoActiveEditor', () => {
  it('inserts the emoji at the cursor, with the cursor behind it', () => {
    const editor = activate('<p>Wonderful</p>')
    editor.commands.setTextSelection(5)
    expect(insertEmojiIntoActiveEditor('\u{1F680}')).toBe(true)
    expect(editor.getText()).toBe('Wond\u{1F680}erful')
    expect(editor.state.selection.anchor).toBe(7)
  })

  it('inserts it after a selected word, and keeps the word', () => {
    const editor = activate('<p>Wonderful morning</p>')
    editor.commands.setTextSelection({ from: 1, to: 10 })
    expect(insertEmojiIntoActiveEditor('\u{1F680}')).toBe(true)
    expect(editor.getText()).toBe('Wonderful\u{1F680} morning')
  })

  it('keeps a selected divider', () => {
    const editor = activate('<p>above</p><hr>')
    editor.commands.setNodeSelection(7)
    expect(insertEmojiIntoActiveEditor('\u{1F680}')).toBe(true)
    expect(editor.getHTML()).toContain('<p>above</p><hr>')
    expect(editor.getText()).toContain('\u{1F680}')
  })

  it('returns false (no-op) when there is no active editor', () => {
    setActiveEditor(null)
    expect(insertEmojiIntoActiveEditor('\u{1F600}')).toBe(false)
  })

  it('returns false for an empty char without touching the editor', () => {
    const editor = activate('<p>Wonderful</p>')
    expect(insertEmojiIntoActiveEditor('')).toBe(false)
    expect(editor.getText()).toBe('Wonderful')
  })

  it('returns false when the chain throws (logged, not propagated)', () => {
    const editor = {
      chain: () => {
        throw new Error('editor destroyed')
      },
    } as unknown as Editor
    setActiveEditor(editor)

    expect(insertEmojiIntoActiveEditor('\u{1F525}')).toBe(false)
  })

  it('no-ops gracefully on a destroyed active editor (no chain, no throw) (#1064)', () => {
    // The registry hands out a destroyed handle (e.g. a destroy raced the
    // focus-event publish). `getActiveEditor()` nulls it at the chokepoint
    // and the `isDestroyed` short-circuit belts it: we never touch the chain.
    const chain = vi.fn()
    const dead = {
      isDestroyed: true,
      chain,
    } as unknown as Editor
    setActiveEditor(dead)

    expect(insertEmojiIntoActiveEditor('\u{1F525}')).toBe(false)
    expect(chain).not.toHaveBeenCalled()
  })
})
