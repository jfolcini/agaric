import { useEffect } from 'react'

import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useBlockStore } from '@/stores/blocks'

/**
 * Give the roving editor the focus as soon as it is in the focused block's row. The commit moves it
 * there, which drops its focus until `mount()`'s next-frame one: a key typed sooner hits the page.
 * Call it after the effect that publishes the editor on focus: what hears the focus reads that.
 */
export function useFocusOnMount(rovingEditor: RovingEditorHandle): void {
  const focusedBlockId = useBlockStore((s) => s.focusedBlockId)
  const { editor } = rovingEditor
  useEffect(() => {
    if (editor === null || focusedBlockId === null) return
    if (rovingEditor.activeBlockId === focusedBlockId && !editor.view.hasFocus()) {
      editor.view.focus()
    }
  }, [rovingEditor, editor, focusedBlockId])
}
