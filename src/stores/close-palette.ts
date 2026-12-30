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
