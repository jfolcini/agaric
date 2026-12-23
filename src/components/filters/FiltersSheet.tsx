/**
 * FiltersSheet — a phone's filters (#7609): one button in the view's row of
 * controls, with the number of filters the user set, and the bottom sheet it
 * opens. The view passes the sheet's content: its switches and its `FilterBar`.
 * The added filters also show under the row, as `FilterBar`'s `line`.
 */

import { Filter } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { IconButton } from '@/components/ui/icon-button'
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'

export interface FiltersSheetProps {
  /** How many filters the user set. What is on from the start does not count. */
  count: number
  children: React.ReactNode
}

export function FiltersSheet({ count, children }: FiltersSheetProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Sheet>
      <SheetTrigger asChild>
        <IconButton
          variant="outline"
          className="w-auto gap-1 px-2 coarse:[&_svg]:size-5"
          tooltip={t('filters.title')}
          ariaLabel={count > 0 ? t('filters.titleWithCount', { count }) : t('filters.title')}
          data-testid="filters-button"
        >
          <Filter />
          {/* The number is in the button's name too. */}
          {count > 0 && <span className="tabular-nums">{count}</span>}
        </IconButton>
      </SheetTrigger>
      <SheetContent side="bottom" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>{t('filters.title')}</SheetTitle>
        </SheetHeader>
        <SheetBody>
          <div className="flex flex-col gap-4 pb-1">{children}</div>
        </SheetBody>
      </SheetContent>
    </Sheet>
  )
}
