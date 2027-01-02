/**
 * HistoryListItem --- a single row in the history list.
 *
 * Shows op type badge, timestamp, content summary, word-level diff for edits,
 * and selection checkbox. Supports click/shift-click selection.
 *
 * Extracted from HistoryView for testability.
 *
 * This file is the orchestrator: the shared `HistoryItemCore` and the
 * per-block-history `BlockHistoryItem` row live as sibling files under
 * `./HistoryListItem/`. The named exports (`opIcon`, `HistoryItemCore`,
 * `HistoryItemCoreProps`, `BlockHistoryItem`, `BlockHistoryItemProps`,
 * `BlockHistoryDiffMode`) are re-exported here so external consumers
 * (`HistoryListView`, `HistoryPanel`, the test file) keep working
 * without import-path churn.
 */

import { Lock, RotateCcw } from 'lucide-react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import {
  HistoryItemCore,
  type HistoryItemCoreProps,
} from '@/components/HistoryListItem/HistoryItemCore'
import { DiffDisplay } from '@/components/rendering/DiffDisplay'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { InfoPopover } from '@/components/ui/info-popover'
import { listRowVariants } from '@/components/ui/list-item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { entryKey } from '@/hooks/useHistorySelection'
import { stopRowKeys } from '@/hooks/useListKeyboardNavigation'
import type { DiffSpan, HistoryEntry } from '@/lib/bindings'
import { formatTimestamp } from '@/lib/format'
import { opTypeLabel } from '@/lib/history-utils'
import { cn } from '@/lib/utils'

export type { BlockHistoryItemProps } from '@/components/HistoryListItem/BlockHistoryItem'
/**
 * @public Re-exported from the sibling module so this barrel stays a drop-in
 * import path; no in-repo caller uses this specific `./HistoryListItem`
 * specifier today (consumers import the row type straight from
 * `BlockHistoryItem`), but removing it would silently narrow the facade.
 */
export type { BlockHistoryDiffMode } from '@/components/HistoryListItem/BlockHistoryItem'
export { BlockHistoryItem } from '@/components/HistoryListItem/BlockHistoryItem'
/**
 * @public Re-exported from the sibling module so this barrel stays a drop-in
 * import path; no in-repo caller uses this specific `./HistoryListItem`
 * specifier today (consumers import the props type straight from
 * `HistoryItemCore`), but removing it would silently narrow the facade.
 */
export type { HistoryItemCoreProps } from '@/components/HistoryListItem/HistoryItemCore'
// Re-export public surface from the extracted siblings so consumers can
// keep importing from `./HistoryListItem`.
/**
 * @public Re-exported from the sibling module so this barrel stays a drop-in
 * import path. `opIcon` IS used via this exact `./HistoryListItem` specifier
 * (see `HistoryListItem.test.tsx`'s "opIcon helper" suite); `HistoryItemCore`
 * itself has no in-repo caller through this barrel (consumers import it
 * straight from its own module), but removing either export would silently
 * narrow the facade.
 */
export { HistoryItemCore, opIcon } from '@/components/HistoryListItem/HistoryItemCore'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface HistoryListItemProps {
  entry: HistoryEntry
  deletedName?: HistoryItemCoreProps['deletedName']
  page?: HistoryItemCoreProps['page']
  group?: HistoryItemCoreProps['group']
  onToggleGroup?: HistoryItemCoreProps['onToggleGroup']
  index: number
  isSelected: boolean
  isFocused: boolean
  isNonReversible: boolean
  isExpanded: boolean
  isLoadingDiff: boolean
  diffSpans: DiffSpan[] | undefined
  onRowClick: (index: number, e: React.MouseEvent) => void
  onToggleSelection: (index: number) => void
  onToggleDiff: (entry: HistoryEntry) => void
  onRestoreToHere: (entry: HistoryEntry) => void
  /**
   * Optional inline `style` —
   * `@tanstack/react-virtual` consumers in `HistoryListView` apply
   * `position: absolute` + `transform: translateY(...)` so each
   * virtualized row keeps its single `<div role="row">` element without
   * a wrapper that would break the grid row/cell ARIA chain.
   */
  style?: React.CSSProperties
  /** Optional ref forwarded to the row `<div>` for the virtualizer's `measureElement`. */
  rowRef?: (node: HTMLDivElement | null) => void
  /** Forwarded `data-index` so the virtualizer can identify the row when measuring. */
  dataIndex?: number
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function HistoryListItemInner({
  entry,
  deletedName,
  page,
  group,
  onToggleGroup,
  index,
  isSelected,
  isFocused,
  isNonReversible,
  isExpanded,
  isLoadingDiff,
  diffSpans,
  onRowClick,
  onToggleSelection,
  onToggleDiff,
  onRestoreToHere,
  style,
  rowRef,
  dataIndex,
}: HistoryListItemProps): React.ReactElement {
  const { t } = useTranslation()

  return (
    <div
      ref={rowRef}
      style={style}
      data-index={dataIndex}
      data-history-item
      data-entry-key={entryKey(entry)}
      data-testid={`history-item-${index}`}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- row in an aria grid (virtualized flex list); a <tr> requires table ancestry and would break the flex layout
      role="row"
      aria-selected={isSelected}
      className={cn(
        listRowVariants({
          selected: isSelected,
          className: 'history-item flex-col items-stretch gap-2 cursor-pointer',
        }),
        isFocused && 'list-cursor',
        isNonReversible && 'opacity-50',
      )}
      onClick={(e) => onRowClick(index, e)}
      onKeyDown={(e) => {
        // A Space on a control inside the row presses that control.
        if (e.key === ' ' && e.target === e.currentTarget) {
          e.preventDefault()
          // The list's document-level Space toggles the cursor row too.
          e.stopPropagation()
          onToggleSelection(index)
        }
      }}
      tabIndex={isFocused ? 0 : -1}
      aria-disabled={isNonReversible || undefined}
    >
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell in an aria grid; <td> requires table ancestry and breaks the flex layout
        role="gridcell"
        className="history-row-cell w-full"
      >
        {/* Checkbox.
             sub-fix 5: keep both row-click and checkbox-click as active
            selection paths (matches the existing test contract), but surface
            a clearly visible focus-ring on the checkbox so keyboard users
            can see when it owns focus and Space-toggle works deterministically. */}
        <Checkbox
          checked={isSelected}
          disabled={isNonReversible}
          onCheckedChange={() => onToggleSelection(index)}
          onClick={(e) => {
            // With Shift the row picks the range.
            if (e.shiftKey) e.preventDefault()
            else e.stopPropagation()
          }}
          // These two press the checkbox; the list hears them too.
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
          }}
          aria-label={t('history.selectOperationLabel', {
            opType: opTypeLabel(entry.op_type, t),
            seq: entry.seq,
          })}
          data-testid={`history-checkbox-${index}`}
        />

        {/* Shared core content */}
        <HistoryItemCore
          entry={entry}
          deletedName={deletedName}
          page={page}
          group={group}
          onToggleGroup={onToggleGroup}
          isExpanded={isExpanded}
          isLoadingDiff={isLoadingDiff}
          onToggleDiff={onToggleDiff}
        />

        {/* Restore to here button — only for reversible ops.
             sub-fix 6: tooltips don't fire on touch (no hover), so an
            icon-only affordance is unlabelled there. The trailing span is
            hidden, and inline under `coarse:` — the
            text appears beside the icon on touch devices only, preserving
            the compact desktop layout. */}
        {!isNonReversible && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="restore-to-here-btn shrink-0 px-2"
                onClick={(e) => {
                  e.stopPropagation()
                  onRestoreToHere(entry)
                }}
                aria-label={`${t('history.restoreToHereLabel')} ${formatTimestamp(entry.created_at, 'full')}`}
              >
                <RotateCcw />
                {/* Visible only on touch (`coarse:`) so SRs that
                    already read aria-label aren't fed a duplicate. */}
                <span
                  aria-hidden="true"
                  className="hidden coarse:inline ml-1 text-xs"
                  data-testid="restore-to-here-touch-label"
                >
                  {t('history.restoreToHereTouchLabel')}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>{t('history.restoreToHereTooltip')}</p>
            </TooltipContent>
          </Tooltip>
        )}

        {/* Lock icon + visible "Non-reversible" label for non-reversible ops.
            opacity-50 alone is a single visual cue (WCAG concern); the
            visible text label adds a second cue for both visual and SR users. */}
        {isNonReversible && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground shrink-0">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('history.nonReversibleLabel')}</span>
            <InfoPopover
              variant="icon"
              ariaLabel={t('history.nonReversibleInfoLabel')}
              content={t('history.nonReversibleTooltip')}
            />
          </span>
        )}
      </div>
      {isExpanded && diffSpans != null && (
        // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- gridcell focus is delegated to inner controls
        <div
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell in an aria grid; <td> requires table ancestry and breaks the flex layout
          role="gridcell"
          className="diff-container mt-2 w-full"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={stopRowKeys}
        >
          <DiffDisplay spans={diffSpans} />
        </div>
      )}
    </div>
  )
}

export const HistoryListItem = React.memo(HistoryListItemInner)
HistoryListItem.displayName = 'HistoryListItem'
