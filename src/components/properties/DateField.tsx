/**
 * DateField — a date in a form or a property's row: a button that shows it and
 * opens the date editor.
 */

import type React from 'react'
import { Suspense, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { formatCompactDate } from '@/lib/date-utils'
import { lazyPart } from '@/lib/lazy-with-preload'
import { isIsoDate } from '@/lib/search-query/is-iso-date'
import { cn } from '@/lib/utils'

// Lazy: react-day-picker loads when a date first opens, not with every property row.
const DateEditor = lazyPart(() =>
  import('@/components/common/DateEditor').then((m) => ({ default: m.DateEditor })),
)

export interface DateFieldProps {
  /** The held text: an ISO date, a value that is no date (shown as it is), or empty. */
  value: string
  ariaLabel: string
  onPick: (date: string) => void
  /** Offers *Clear*. A property's row leaves it out: its own button removes the property. */
  onClear?: (() => void) | undefined
  /** The shown date is not saved yet (`unsaved-field.ts`). */
  unsaved?: boolean | undefined
  id?: string
  testId?: string | undefined
  className?: string
}

export function DateField({
  value,
  ariaLabel,
  onPick,
  onClear,
  unsaved,
  id,
  testId,
  className,
}: DateFieldProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const valueId = useId()
  const isTouch = useIsTouch()
  const isPhone = usePhoneLayout() && isTouch

  return (
    <Popover open={open} onOpenChange={setOpen} sheetTitle={ariaLabel}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          size="xs"
          className={cn('w-full min-w-0 shrink justify-start font-normal', className)}
          aria-label={ariaLabel}
          aria-describedby={valueId}
          data-testid={testId}
          data-unsaved={unsaved || undefined}
          // WebKit gives a pressed button no focus, and the fields would lose it.
          onMouseDown={
            unsaved
              ? (e) => {
                  e.preventDefault()
                  e.currentTarget.focus()
                }
              : undefined
          }
        >
          <span id={valueId} className={cn('truncate', value === '' && 'text-muted-foreground')}>
            {isIsoDate(value) ? formatCompactDate(value) : value || t('taskRow.menuPickDate')}
          </span>
        </Button>
      </PopoverTrigger>
      {/* Outside the content so the popover's shell and the editor appear together. */}
      <Suspense fallback={null}>
        <PopoverContent
          align="start"
          className="w-auto"
          aria-label={ariaLabel}
          // The form it is in, a sheet too, takes the focus back from `DateEditor` until this one has it.
          onOpenAutoFocus={(e) => {
            if (!isPhone) return
            e.preventDefault()
            ;(e.currentTarget as HTMLElement).focus()
          }}
        >
          <DateEditor
            value={value}
            onPick={(date) => {
              setOpen(false)
              if (date !== value) onPick(date)
            }}
            onClear={
              onClear &&
              (() => {
                setOpen(false)
                onClear()
              })
            }
          />
        </PopoverContent>
      </Suspense>
    </Popover>
  )
}
