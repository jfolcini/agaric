/**
 * TrashPurgeDialog — confirms permanently deleting a single trashed
 * block (the per-row `t('trash.purgeButton')` flow). Sibling extracted
 * from TrashView.tsx to keep the orchestrator thin.
 */

import type React from 'react'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'

interface TrashPurgeDialogProps {
  blockId: string | null
  /** What the item is called: its page title, or its text in plain words. */
  name: string
  onOpenChange: (open: boolean) => void
  onConfirm: (blockId: string) => void
}

export function TrashPurgeDialog({
  blockId,
  name,
  onOpenChange,
  onConfirm,
}: TrashPurgeDialogProps): React.ReactElement {
  return (
    <ConfirmDialog
      open={!!blockId}
      onOpenChange={onOpenChange}
      titleKey="trash.permanentlyDeleteTitle"
      descriptionKey="trash.permanentlyDeleteDescription"
      confirmKey="trash.deleteForGood"
      values={{ name }}
      variant="destructive"
      onConfirm={() => {
        if (blockId) onConfirm(blockId)
      }}
      className="trash-purge-confirm"
      contentTestId="trash-purge-confirm"
      cancelTestId="trash-purge-no"
      actionTestId="trash-purge-yes"
    />
  )
}
