/**
 * HistorySelectionToolbar --- batch selection toolbar for history view.
 *
 * Appears when one or more history entries are selected.
 * Shows selection count, revert button, clear selection button,
 * and keyboard hint.
 *
 * Extracted from HistoryView for testability.
 */

import { RotateCcw, X } from 'lucide-react'
import type { RefObject } from 'react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { BatchActionToolbar } from '@/components/common/BatchActionToolbar'
import { Button } from '@/components/ui/button'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface HistorySelectionToolbarProps {
  selectedCount: number
  listRef: RefObject<HTMLElement | null>
  reverting: boolean
  onRevertClick: () => void
  onClearSelection: () => void
  /** The selection is every change read so far, and older ones are not read yet. */
  olderNotLoaded?: boolean
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function HistorySelectionToolbar({
  selectedCount,
  listRef,
  reverting,
  onRevertClick,
  onClearSelection,
  olderNotLoaded = false,
}: HistorySelectionToolbarProps): React.ReactElement {
  const { t } = useTranslation()

  return (
    <BatchActionToolbar
      selectedCount={selectedCount}
      listRef={listRef}
      onClear={onClearSelection}
      className="history-selection-toolbar"
      suppressRangeSelectHint
    >
      <Button
        variant="outline"
        size="sm"
        onClick={onRevertClick}
        disabled={reverting || selectedCount === 0}
      >
        <RotateCcw />
        {reverting ? t('history.revertingButton') : t('history.revertSelectedButton')}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={onClearSelection}
        disabled={reverting || selectedCount === 0}
      >
        <X />
        {t('history.clearSelectionButton')}
      </Button>
      {olderNotLoaded && (
        <span className="text-xs text-muted-foreground">{t('history.olderNotSelected')}</span>
      )}
      <span className="text-xs text-muted-foreground ml-auto hidden sm:not-coarse:inline">
        {t('history.keyboardHint')}
      </span>
    </BatchActionToolbar>
  )
}
