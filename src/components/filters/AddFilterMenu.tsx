/**
 * AddFilterMenu — the one *Add filter* menu: the button, and a popover (a
 * bottom sheet on a phone) with a row per filter. A row adds its filter at
 * once, or turns the popover into that filter's own small form with a back
 * arrow. Each view passes its own rows; the forms are in `forms/`.
 *
 * Plain buttons in the popover's dialog, not `role="menu"`: a row can turn into
 * a form.
 */

import { ArrowLeft, Filter, type LucideIcon } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { keepFocusThatMovedOn } from '@/lib/keep-focus-that-moved-on'
import { cn } from '@/lib/utils'

export type AddFilterItem = {
  key: string
  icon: LucideIcon
  label: string
  /** What such a filter looks like, at the row's end. */
  example?: string
  disabled?: boolean
} & (
  | {
      /** Adds the filter at once. */
      onSelect: () => void
    }
  | {
      /** The filter's form; it calls `close` once it has added its filter. */
      form: (close: () => void) => React.ReactNode
      /** What the filter finds, above its form. */
      description?: string
    }
)

export interface AddFilterMenuProps {
  items: readonly AddFilterItem[]
  /** A line under the rows. */
  note?: string | undefined
  /** For a view that puts the focus back on the button when a chip goes. */
  triggerRef?: React.Ref<HTMLButtonElement>
}

export function AddFilterMenu({ items, note, triggerRef }: AddFilterMenuProps): React.ReactElement {
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState<{ form: string | null; from: string | null }>(MENU)
  const current = items.find((item) => item.key === shown.form)
  const form = current && 'form' in current ? current : null

  const handleOpenChange = (next: boolean): void => {
    setOpen(next)
    if (!next) setShown(MENU)
  }
  const close = (): void => handleOpenChange(false)
  const back = (): void => setShown({ form: null, from: shown.form })

  return (
    <Popover open={open} onOpenChange={handleOpenChange} sheetTitle={t('filters.addFilter')}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          size="xs"
          disabled={items.length === 0}
          data-testid="add-filter-button"
          // A field that has the focus keeps it: its blur closes the suggestions
          // above, which moves this button from under the pointer before the click.
          onMouseDown={(e) => e.preventDefault()}
        >
          <Filter aria-hidden="true" />
          {t('filters.addFilter')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn('w-80', form ? 'space-y-2' : 'p-1')}
        aria-label={t('filters.addFilter')}
        // A phone's Back is an Escape, and leaves the form as its arrow does.
        onEscapeKeyDown={(e) => {
          if (form === null || !phoneLayout) return
          e.preventDefault()
          back()
        }}
        // Its close is still running when the next button is pressed.
        onCloseAutoFocus={keepFocusThatMovedOn}
      >
        {form ? (
          <>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="-ml-1"
                // No tooltip: it would open with the focus this takes.
                aria-label={t('filters.back')}
                onClick={back}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- the row just pressed is gone, so the focus would fall to the page; a form with a field of its own takes it from here
                autoFocus
              >
                <ArrowLeft aria-hidden="true" />
              </Button>
              <h3 className="text-sm font-medium">{form.label}</h3>
            </div>
            {form.description && (
              <p className="text-xs text-muted-foreground">{form.description}</p>
            )}
            {form.form(close)}
          </>
        ) : (
          <div data-testid="add-filter-menu">
            {items.map((item) => (
              <PopoverMenuItem
                key={item.key}
                disabled={item.disabled}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- back from a form, on the row that opened it
                autoFocus={item.key === shown.from}
                onClick={() => {
                  if ('form' in item) {
                    setShown({ form: item.key, from: null })
                    return
                  }
                  item.onSelect()
                  close()
                }}
              >
                <item.icon aria-hidden="true" className="text-muted-foreground" />
                <span className="shrink-0">{item.label}</span>
                {item.example !== undefined && (
                  <span className="ml-auto truncate text-xs text-muted-foreground">
                    {item.example}
                  </span>
                )}
              </PopoverMenuItem>
            ))}
            {note !== undefined && (
              <p className="px-2 pt-2 pb-1 text-xs text-muted-foreground" role="note">
                {note}
              </p>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

const MENU = { form: null, from: null }
