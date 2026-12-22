/**
 * BlockBatchActionMenu — batch operations toolbar for multi-selected blocks.
 *
 * Renders a sticky toolbar from two selected blocks (the one block
 * Escape selects acts through its own menu and keys, and a bar for it shifted
 * the page) with:
 *   - Count of selected blocks
 *   - TODO state buttons (Clear / TODO / DOING / DONE)
 *   - *Move to page…*
 *   - Delete button with confirmation dialog
 *   - Clear selection button
 *
 * Extracted from BlockTree.tsx for file organization. Renamed from
 * `BlockContextMenu` to disambiguate from the floating long-press / right-click
 * menu in `src/components/editor/BlockContextMenu.tsx`.
 */

import { FileOutput, Signal, Trash2, X } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useBlockStore } from '@/stores/blocks'

interface BlockBatchActionMenuProps {
  selectedBlockIds: string[]
  batchInProgress: boolean
  batchDeleteConfirm: boolean
  onBatchSetTodo: (state: string | null) => void | Promise<void>
  /**
   * Cycle priority across the whole selection. Mirrors the bulk
   * priority path already in the right-click context menu so the discoverable
   * toolbar doesn't teach a lower capability ceiling. Optional: omitted callers
   * (e.g. tests / surfaces without a priority handler) simply hide the button.
   */
  onBatchSetPriority?: (() => void | Promise<void>) | undefined
  /** Ask which page the selection goes to. */
  onMoveToPage: () => void
  onBatchDelete: () => void | Promise<void>
  onSetBatchDeleteConfirm: (open: boolean) => void
  onClearSelection: () => void
}

export function BlockBatchActionMenu({
  selectedBlockIds,
  batchInProgress,
  batchDeleteConfirm,
  onBatchSetTodo,
  onBatchSetPriority,
  onMoveToPage,
  onBatchDelete,
  onSetBatchDeleteConfirm,
  onClearSelection,
}: BlockBatchActionMenuProps): React.ReactElement | null {
  const { t } = useTranslation()
  // The whole selection, not this tree's share: one block selected in each of
  // two journal days is a selection of two, and each day's bar acts on its own.
  // A boolean, so a selection change re-renders every day's bar only when it flips.
  const isMultiSelection = useBlockStore((s) => s.selectedBlockIds.length >= 2)
  if (selectedBlockIds.length === 0 || !isMultiSelection) return null

  return (
    <>
      <div
        // Above the block list, which stacks its rows at z-10, and opaque: rows
        // scroll under it and must not show through.
        className="batch-toolbar sticky top-0 z-20 flex flex-wrap items-center gap-3 rounded-lg border bg-background p-3 mb-2 shadow-(--shadow-resting)"
        data-testid="batch-toolbar"
      >
        <span className="text-sm font-medium tabular-nums">
          {selectedBlockIds.length} {t('blockContext.selected')}
        </span>

        <div className="flex-1" />

        <div className="flex items-center gap-1">
          {[
            { state: null as string | null, label: t('blockContext.clear') },
            { state: 'TODO', label: t('blockContext.todoLabel') },
            { state: 'DOING', label: t('blockContext.doingLabel') },
            { state: 'DONE', label: t('blockContext.doneLabel') },
          ].map(({ state, label }) => (
            <Button
              key={label}
              variant="outline"
              size="xs"
              disabled={batchInProgress}
              onClick={() => void onBatchSetTodo(state)}
            >
              {label}
            </Button>
          ))}
        </div>

        {/* #1734 — Priority parity with the bulk context menu: cycle priority
            across the whole selection from the discoverable toolbar. */}
        {onBatchSetPriority ? (
          <Button
            variant="outline"
            size="xs"
            disabled={batchInProgress}
            onClick={() => void onBatchSetPriority()}
          >
            <Signal className="mr-1" />
            {t('contextMenu.cyclePrioritySelected')}
          </Button>
        ) : null}

        {/* An icon alone: a word more wraps the bar onto another row. */}
        <IconButton
          variant="outline"
          size="icon-xs"
          tooltip={t('contextMenu.moveToPage')}
          ariaLabel={t('contextMenu.moveToPage')}
          disabled={batchInProgress}
          onClick={onMoveToPage}
        >
          <FileOutput />
        </IconButton>

        <Button
          variant="destructive"
          size="sm"
          disabled={batchInProgress}
          onClick={() => onSetBatchDeleteConfirm(true)}
        >
          <Trash2 className="mr-1" />
          {t('blockContext.delete')}
        </Button>

        <Button
          variant="ghost"
          size="sm"
          onClick={() => onClearSelection()}
          aria-label={t('history.clearSelectionButton')}
        >
          <X />
        </Button>
      </div>
      <ConfirmDialog
        open={batchDeleteConfirm}
        onOpenChange={onSetBatchDeleteConfirm}
        titleKey="blockContext.deleteConfirmTitle"
        descriptionKey="blockContext.deleteConfirmDescription"
        confirmKey="blockContext.deleteConfirmAction"
        values={{ count: selectedBlockIds.length }}
        variant="destructive"
        onConfirm={onBatchDelete}
      />
    </>
  )
}
