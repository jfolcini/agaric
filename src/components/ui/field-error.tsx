/**
 * FieldError — what is wrong with a field, under it, or what a dialog's action
 * failed on. Announced when it appears; the field points at it with
 * `aria-describedby` and is `aria-invalid`, which paints its border.
 *
 * It keeps 4 px from what is above, so inside a `gap` or `space-y` stack the
 * field and its error share one plain `<div>`.
 */

import type * as React from 'react'

import { cn } from '@/lib/utils'

function FieldError({ className, ...props }: React.ComponentProps<'p'>): React.ReactElement {
  return (
    <p
      data-slot="field-error"
      role="alert"
      className={cn('mt-1 text-xs text-destructive coarse:text-sm', className)}
      {...props}
    />
  )
}

export { FieldError }
