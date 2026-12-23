/**
 * Alert — a message in the page: a tint, an icon and a live role, all three
 * fixed by the tone, then an optional title, the body and an action at the end.
 *
 * Toasts (`notify`) report an event; an Alert states what is so while it shows.
 */

import { cva, type VariantProps } from 'class-variance-authority'
import { AlertCircle, AlertTriangle, Info, type LucideIcon, StickyNote } from 'lucide-react'
import type * as React from 'react'

import { cn } from '@/lib/utils'

const alertVariants = cva('rounded-md border', {
  variants: {
    tone: {
      info: 'border-alert-info-border bg-alert-info text-alert-info-foreground',
      warning: 'border-alert-warning-border bg-alert-warning text-alert-warning-foreground',
      error: 'border-alert-error-border bg-alert-error text-alert-error-foreground',
      note: 'border-alert-note-border bg-alert-note text-alert-note-foreground',
    },
    size: {
      default: 'p-3 text-sm',
      sm: 'px-3 py-1.5 text-xs',
    },
  },
  defaultVariants: { size: 'default' },
})

type AlertTone = NonNullable<VariantProps<typeof alertVariants>['tone']>

const ALERT_ICONS: Record<AlertTone, LucideIcon> = {
  info: Info,
  warning: AlertTriangle,
  error: AlertCircle,
  note: StickyNote,
}

interface AlertProps extends Omit<React.ComponentProps<'div'>, 'title'> {
  tone: AlertTone
  /** `sm` is one line above a list, as in the palette. */
  size?: 'default' | 'sm'
  title?: React.ReactNode
  /** `false` inside another live region, or where the box holds a list to work through. */
  live?: boolean
  /** Usually a `<Button variant="alert" size="sm">`. */
  action?: React.ReactNode
}

function Alert({
  tone,
  size = 'default',
  title,
  action,
  live = true,
  className,
  children,
  ...props
}: AlertProps): React.ReactElement {
  const Icon = ALERT_ICONS[tone]
  return (
    <div
      data-slot="alert"
      role={live ? (tone === 'error' ? 'alert' : 'status') : undefined}
      className={cn(
        alertVariants({ tone, size }),
        'flex flex-wrap items-center justify-between gap-x-3 gap-y-2',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 basis-48 items-start gap-2">
        <Icon
          className={size === 'sm' ? 'mt-px size-3.5 shrink-0' : 'mt-0.5 size-4 shrink-0'}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
          {title !== undefined && <div className="font-semibold">{title}</div>}
          {children}
        </div>
      </div>
      {action}
    </div>
  )
}

export { Alert, ALERT_ICONS, alertVariants }
