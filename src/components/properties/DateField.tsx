/**
 * DateField — a date in a form or a property's row: a button that shows it and
 * opens the date editor.
 */

import type React from 'react'
import { Suspense, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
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
  /** The field is in a form that is a sheet on a phone: its editor opens over it, not in a second sheet. */
  inSheet?: boolean
  /** The shown date is not saved yet (`unsaved-field.ts`). */
  unsaved?: boolean | undefined
  /** The editor has closed and the focus has gone back to the button, or where the user pressed. */
  onClosed?: (() => void) | undefined
  id?: string
  testId?: string | undefined
  className?: string
}

export function DateField({
  value,
  ariaLabel,
  onPick,
  onClear,
  inSheet = false,
  unsaved,
  onClosed,
  id,
  testId,
  className,
}: DateFieldProps): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const valueId = useId()

  return (
    <Popover open={open} onOpenChange={setOpen} {...(!inSheet && { sheetTitle: ariaLabel })}>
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
          // WebKit takes the focus from the fields on a press of a button, which would end the edit.
          onMouseDown={unsaved ? (e) => e.preventDefault() : undefined}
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
          // Radix moves the focus after this handler.
          onCloseAutoFocus={onClosed && (() => queueMicrotask(onClosed))}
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
