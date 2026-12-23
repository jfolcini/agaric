/**
 * SectionHeading — the title of a part of a view, a dialog or a settings panel.
 *
 * `level` is the place in the document's outline and `size` is the look; they
 * are chosen apart. The header row of a list is `listHeaderVariants` or
 * `SectionGroupHeader`, and a view's own title is `FeaturePageHeader`.
 */

import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'

import { SectionCount } from '@/components/ui/section-count'
import { cn } from '@/lib/utils'

const sectionHeadingVariants = cva('min-w-0 font-semibold', {
  variants: {
    size: {
      section: 'text-base leading-tight',
      sub: 'text-sm',
    },
  },
})

interface SectionHeadingProps
  extends React.ComponentProps<'h2'>, Required<VariantProps<typeof sectionHeadingVariants>> {
  level: 2 | 3 | 4
  /** Drawn after the title in the muted count tone. */
  count?: number | string | undefined
  /** A button at the end of the title's row. */
  action?: React.ReactNode
}

function SectionHeading({
  level,
  size,
  count,
  action,
  className,
  children,
  ...props
}: SectionHeadingProps): React.ReactElement {
  const Tag = `h${level}` as const
  const heading = (
    <Tag
      data-slot="section-heading"
      className={cn(sectionHeadingVariants({ size }), !action && className)}
      {...props}
    >
      {count === undefined ? children : <SectionCount label={children} count={count} />}
    </Tag>
  )
  if (!action) return heading
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-2', className)}>
      {heading}
      {action}
    </div>
  )
}

export { SectionHeading }
