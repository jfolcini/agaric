/**
 * FilterBar — the one filter-bar layout every view shares: the
 * active chips on their own wrapping row, then one actions row of Add filter,
 * Clear all and the view's own trailing controls, which end the row at the
 * inline end. Each view keeps its chips,
 * actions and data flow; this only places them. On a phone Pages, Search and
 * Graph have the bar in a `FiltersSheet`, and its `line` under their controls.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'

export interface FilterBarProps {
  /** Whether any chip is active; without one the chips row and Clear all are left out. */
  hasChips: boolean
  chips: React.ReactNode
  /** Absent where it stands outside the bar. */
  addFilter?: React.ReactNode
  /** Removes every chip. The bar draws the button. */
  onClearAll?: (() => void) | undefined
  /** The view's own controls, pushed to the end of the actions row. */
  trailing?: React.ReactNode
  /** The chips alone, on one line that scrolls sideways; nothing without a chip. */
  line?: boolean | undefined
  className?: string
  'data-testid'?: string
}

// On touch a wrapped line sits far enough below the chips that its controls'
// 44 px hit areas do not take the chips' lower edge.
const ROW = 'flex flex-wrap items-center gap-1.5 coarse:gap-y-4'

export function FilterBar({
  hasChips,
  chips,
  addFilter,
  onClearAll,
  trailing,
  line = false,
  className,
  'data-testid': testId,
}: FilterBarProps): React.ReactElement | null {
  const { t } = useTranslation()
  if (line) {
    if (!hasChips) return null
    return (
      <div className={cn('min-w-0', className)} data-testid={testId} data-slot="filter-bar-line">
        {/* As high as the chips' 44 px targets, which the scroller would cut;
            the margin gives the empty part of that height back. */}
        <ScrollArea orientation="horizontal" className="coarse:-my-2">
          <div className="flex w-max items-center gap-1.5 coarse:h-(--touch-target)">{chips}</div>
        </ScrollArea>
      </div>
    )
  }
  const clearAll = hasChips && onClearAll && (
    <Button
      variant="ghost"
      size="xs"
      onClick={onClearAll}
      // The focus stays where it was: this button goes with the last chip, and a
      // search field that loses the focus closes the list below it, which moves
      // the button from under the pointer.
      onMouseDown={(e) => e.preventDefault()}
    >
      <X />
      {t('filter.clearAll')}
    </Button>
  )
  // With Add filter elsewhere, Clear all alone is no reason for a second row.
  const hasActions = addFilter !== undefined || trailing !== undefined
  return (
    <div
      className={cn('flex min-w-0 flex-col gap-1.5 coarse:gap-4', className)}
      data-testid={testId}
    >
      {hasChips && (
        <div className={ROW} data-slot="filter-bar-chips">
          {chips}
          {!hasActions && clearAll}
        </div>
      )}
      {hasActions && (
        <div className={ROW} data-slot="filter-bar-actions">
          {addFilter}
          {clearAll}
          {trailing !== undefined && (
            <div className="ms-auto flex flex-wrap items-center gap-1.5">{trailing}</div>
          )}
        </div>
      )}
    </div>
  )
}
