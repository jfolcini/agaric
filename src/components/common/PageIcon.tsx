import type React from 'react'

import { usePageIcon } from '@/hooks/usePageIcons'
import { cn } from '@/lib/utils'

interface PageIconProps {
  pageId: string
  /** The glyph the icon takes the place of; without one, a page with no icon shows nothing. */
  fallback?: React.ReactNode
  className?: string
}

/**
 * A page's icon before its name in a list, as wide as the glyphs beside it, so an emoji's own
 * width does not shift the name. Decoration: hidden from screen readers.
 */
export function PageIcon({ pageId, fallback, className }: PageIconProps): React.ReactNode {
  const icon = usePageIcon(pageId)
  if (icon === undefined) return fallback
  return (
    <span
      data-page-icon=""
      aria-hidden="true"
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center text-sm leading-none',
        className,
      )}
    >
      {icon}
    </span>
  )
}
