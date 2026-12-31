import type * as React from 'react'

import { PopoverContent, type PopoverContentProps } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'

/**
 * Thin wrapper around `PopoverContent` that locks menu-style
 * popovers (lists of selectable items) to a canonical width + viewport
 * clamp. The plan audit found `w-56`, `w-64`, `w-72`, and `w-80` all in
 * use across menu callsites, with several omitting `max-w-[calc(...)]`,
 * so picking one canonical class string is what gets us consistency.
 *
 * Canonical: `w-64 max-w-[calc(100vw-1.5rem)] p-1`. `p-1` is the floating-menu
 * padding (rows carry their own `px-2`); `PopoverContent`'s `p-3` is for
 * form-style popovers. Any consumer-supplied `className` flows through
 * `cn()` (tailwind-merge), so a caller that passes `w-72` or `p-3` overrides
 * the default — but the *default* covers ~95% of menu sites without the
 * per-callsite copy-paste.
 *
 * Intentionally NOT used by:
 *  - calendar / color-picker popovers (need `w-auto` to fit the grid)
 *  - form-style popovers (filter forms, options editors, JSON editors —
 *    they pick `w-72` / `w-56` based on field layout, not menu density)
 *  - the breadcrumb overflow popover (auto-shrinks to fit longest crumb)
 */
const MenuPopoverContent = ({
  ref,
  className,
  footer,
  children,
  ...props
}: PopoverContentProps & {
  /** Below the rows, outside what scrolls. */
  footer?: React.ReactNode
}) => (
  <PopoverContent
    ref={ref}
    className={cn(
      'w-64 max-w-[calc(100vw-1.5rem)] p-1',
      footer != null && 'flex flex-col overflow-hidden',
      className,
    )}
    {...props}
  >
    {footer == null ? (
      children
    ) : (
      <>
        {/* No room kept for a bar, or the rows' lines would end short of the footer's. */}
        <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block overflow-y-auto!">
          {children}
        </ScrollArea>
        {footer}
      </>
    )}
  </PopoverContent>
)

MenuPopoverContent.displayName = 'MenuPopoverContent'

export { MenuPopoverContent }
