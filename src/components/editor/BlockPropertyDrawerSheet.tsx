/**
 * BlockPropertyDrawerSheet -- block-level property drawer side-sheet.
 *
 * Thin extraction wrapper that keeps the BlockPropertyDrawer rendering
 * out of BlockTree's JSX.  Props follow the same open/close contract
 * used by all Sheet-based drawers in the app.
 */

import type React from 'react'

import { BlockPropertyDrawer } from '@/components/editor/BlockPropertyDrawer'

export interface BlockPropertyDrawerSheetProps {
  /** The block whose properties to display, or null when idle. */
  blockId: string | null
  /** Whether the sheet is open. */
  open: boolean
  /** Called when the sheet requests to open or close. */
  onOpenChange: (open: boolean) => void
  /** The property whose field to open on. */
  focusKey?: string | undefined
}

export function BlockPropertyDrawerSheet({
  blockId,
  open,
  onOpenChange,
  focusKey,
}: BlockPropertyDrawerSheetProps): React.ReactElement {
  return (
    <BlockPropertyDrawer
      blockId={blockId}
      open={open}
      onOpenChange={onOpenChange}
      focusKey={focusKey}
    />
  )
}
