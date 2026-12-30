/**
 * FilterBar — the one filter-bar layout every view shares: the
 * active chips, then Add filter, Clear all and the view's own trailing
 * controls, which end the row at the inline end. They share one wrapping row;
 * on touch the chips have a row of their own. Each view keeps its chips,
 * actions and data flow; this only places them. On a phone Pages, Search and
 * Graph have the bar in a `FiltersSheet`, and its `line` under their controls.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useFocusNear } from '@/hooks/useFocusNear'
import { cn } from '@/lib/utils'

export interface FilterBarProps {
  /** Whether any chip is active; without one the chips and Clear all are left out. */
  hasChips: boolean
  chips: React.ReactNode
  /** Absent where it stands outside the bar. */
  addFilter?: React.ReactNode
  /** Removes every chip. The bar draws the button. */
  onClearAll?: (() => void) | undefined
  /** The view's own controls, pushed to the end of the row. */
  trailing?: React.ReactNode
  /** The chips alone, on one line that scrolls sideways; nothing without a chip. */
  line?: boolean | undefined
  className?: string
  'data-testid'?: string
}

// On touch a wrapped line sits far enough below the chips that its controls'
// 44 px hit areas do not take the chips' lower edge.
const ROW = 'contents coarse:flex flex-wrap items-center gap-1.5 coarse:gap-y-4'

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
  const barRef = useFocusNear<HTMLDivElement>('[data-slot="filter-pill"]')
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
  return (
    <div
      ref={barRef}
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-1.5 coarse:flex-col coarse:items-stretch coarse:gap-4',
        className,
      )}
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
        {trailing !== undefined && (
          <div className="ms-auto flex flex-wrap items-center gap-1.5">{trailing}</div>
        )}
      </div>
    </div>
  )
}
