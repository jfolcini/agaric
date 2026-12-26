import { useEffect } from 'react'

import type { RovingEditorHandle } from '@/editor/use-roving-editor'

/**
 * Give the roving editor the focus as soon as it is in the focused block's row. The commit moves it
 * there, which drops its focus until `mount()`'s next-frame one: a key typed sooner hits the page.
 * Call it after the effect that publishes the editor on focus: what hears the focus reads that.
 * `focusedBlockId` is the caller's own (null when another page has it), so a focus move elsewhere
 * does not re-render the caller.
 */
export function useFocusOnMount(
  rovingEditor: RovingEditorHandle,
  focusedBlockId: string | null,
): void {
  const { editor } = rovingEditor
  useEffect(() => {
    if (editor === null || focusedBlockId === null) return
    if (rovingEditor.activeBlockId === focusedBlockId && !editor.view.hasFocus()) {
      editor.view.focus()
    }
  }, [rovingEditor, editor, focusedBlockId])
}
