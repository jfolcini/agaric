import { leaveUnsavedField } from '@/lib/unsaved-field'
import { useBlockStore } from '@/stores/blocks'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

/**
 * Close the open palette, and the search sheet when that shows it, before a shortcut that acts on
 * the page: under the palette nobody would see what it did.
 */
export function closePalette(): void {
  const { inSheet, close } = useCommandPaletteStore.getState()
  if (inSheet) useSearchSheetStore.getState().close()
  else close()
}

/** The palette's focus took the caret from the page being left, which Back gives it back. */
export function keepCaret(): void {
  const { heldSpan } = useCommandPaletteStore.getState()
  if (heldSpan) useBlockStore.getState().setFocused(heldSpan.blockId, heldSpan.span)
}

/** What a shortcut that leaves the page does first. */
export function leavePage(): void {
  if (useCommandPaletteStore.getState().open) keepCaret()
  closePalette()
  leaveUnsavedField()
}
