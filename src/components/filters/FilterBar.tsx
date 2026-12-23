/**
 * FilterBar — the one filter-bar layout every view shares: the
 * active chips on their own wrapping row, then one actions row of Add filter,
 * Clear all and the view's own trailing controls, which end the row at the
 * inline end. Each view keeps its chips,
 * actions and data flow; this only places them.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export interface FilterBarProps {
  /** Whether any chip is active; without one the chips row and Clear all are left out. */
  hasChips: boolean
  chips: React.ReactNode
  addFilter: React.ReactNode
  /** Removes every chip. The bar draws the button. */
  onClearAll?: (() => void) | undefined
  /** Graph's own *Clear all*, until its bar takes `onClearAll` (#7602). */
  clearAll?: React.ReactNode
  /** The view's own controls, pushed to the end of the actions row. */
  trailing?: React.ReactNode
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
  clearAll,
  trailing,
  className,
  'data-testid': testId,
}: FilterBarProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      className={cn('flex min-w-0 flex-col gap-1.5 coarse:gap-4', className)}
      data-testid={testId}
    >
      {hasChips && (
        <div className={ROW} data-slot="filter-bar-chips">
          {chips}
        </div>
      )}
      <div className={ROW} data-slot="filter-bar-actions">
        {addFilter}
        {hasChips && onClearAll && (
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
        )}
        {hasChips && clearAll}
        {trailing !== undefined && (
          <div className="ms-auto flex flex-wrap items-center gap-1.5">{trailing}</div>
        )}
      </div>
    </div>
  )
}
