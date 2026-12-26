/**
 * Insert a native emoji into `editor` at the caret, with the editor's own
 * `insertContentAt` command so the insertion joins the undo history.
 *
 * `editor` is the one the picker was opened for, not the active editor: one
 * that opened behind the picker has never had the focus, which publishes it.
 *
 * Returns `true` when the emoji was inserted, `false` when there is no editor
 * or the insertion threw (logged). Surfaces without an editor (page title, tag
 * name) splice into their own element and should not use this helper.
 */

import type { Editor } from '@tiptap/core'

import { parse } from '@/editor/markdown-serializer'
import { parseEmbedToken } from '@/lib/embed-token'
import { logger } from '@/lib/logger'

/**
 * Whether a block's menu offers an emoji. A query or an embed is its whole text, and one in it
 * would break it; an equation or a divider has no text to put one in.
 */
export function takesEmoji(content: string): boolean {
  return (
    !content.startsWith('{{query ') &&
    parseEmbedToken(content) === null &&
    !parse(content).content?.every(({ type }) => type === 'math_block' || type === 'horizontalRule')
  )
}

export function insertEmoji(editor: Editor | null | undefined, char: string): boolean {
  if (char.length === 0) return false
  if (editor == null || editor.isDestroyed) {
    logger.warn('insert-emoji', 'no editor for emoji insert', { char })
    return false
  }
  try {
    // After what is selected, never over it: a Mac's right-click selects the word under it.
    editor.chain().focus().insertContentAt(editor.state.selection.to, char).run()
    return true
  } catch (err) {
    logger.warn('insert-emoji', 'failed to insert emoji', { char }, err)
    return false
  }
}
