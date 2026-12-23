import type * as React from 'react'

import { cn } from '@/lib/utils'

export const SHARED_INPUT_CLASSES = [
  'focus-visible:border-ring focus-ring-visible',
  'aria-invalid:border-destructive',
] as const

const Input = ({
  ref,
  className,
  type,
  size = 'default',
  ...props
}: Omit<React.ComponentProps<'input'>, 'size'> & {
  /** `sm` for a field beside `sm` selects or `xs` buttons. On touch both are 36 px. */
  size?: 'default' | 'sm'
}) => (
  // `coarse:text-base` keeps 16 px text on touch: iOS Safari zooms the
  // viewport into a focused field whose text is smaller.
  // 36 px on every pointer, a button's height, so a field lines up with the
  // buttons beside it. An input cannot carry a pseudo-element hit area, so on
  // touch it trades 8 px of tap height for that alignment.
  <input
    ref={ref}
    type={type}
    data-slot="input"
    className={cn(
      'w-full min-w-0 rounded-md border border-input bg-transparent py-1 coarse:text-base shadow-xs transition-[color,box-shadow] outline-hidden file:inline-flex file:h-7 file:border-0 file:bg-accent file:text-accent-foreground file:cursor-pointer file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 contrast-more:dark:bg-transparent',
      size === 'sm' ? 'h-7 px-2 text-xs coarse:h-9' : 'h-9 px-3 text-sm',
      SHARED_INPUT_CLASSES,
      className,
    )}
    {...props}
  />
)

Input.displayName = 'Input'

export { Input }
