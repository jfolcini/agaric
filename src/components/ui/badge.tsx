import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import type * as React from 'react'
import { Children } from 'react'

import { priorityColor } from '@/lib/priority-color'
import { cn } from '@/lib/utils'

/**
 * Unified Badge primitive (UX item 4 / Maintain 2c).
 *
 * Axes:
 *  - `tone`:  visual intent (`default | secondary | destructive | outline |
 *             ghost | priority`), and what a chip is, said by its shape: `tag`
 *             is a tint, `property` an outline around `key: value`, `metadata`
 *             plain muted text (a type label, a count).
 *  - `size`:  `default` is the `text-xs` pill, `compact` hugs its text, and
 *             `sm` is the priority cell.
 *
 * Every badge takes `rounded-sm` (`--radius-sm`): a badge carries text, and
 * text never sits in a pill (the radius rule in `src/index.css`).
 *
 * `tone="priority"` reads `priorityLevel` and takes its colour from
 * `priorityColor()`.
 */

// A leading icon's box carries whitespace beside its glyph, so it is pulled into
// the start padding (`data-leading-icon`, set as `Button` sets it).
const BASE =
  'inline-flex w-fit rounded-sm shrink-0 items-center justify-center gap-1 overflow-visible border border-transparent font-medium tabular-nums whitespace-nowrap transition-[color,box-shadow] focus-visible:border-ring focus-ring-visible aria-invalid:border-destructive [&>svg]:pointer-events-none [&>svg]:size-3 data-leading-icon:[&>svg:first-child]:-ms-0.5'

const badgeVariants = cva(BASE, {
  variants: {
    tone: {
      default: 'bg-primary text-primary-foreground [a&]:hover:bg-primary/90',
      secondary: 'bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90',
      destructive: 'bg-destructive text-destructive-foreground [a&]:hover:bg-destructive/90',
      outline:
        'border-border text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
      ghost: '[a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
      // Its colour is the level's (`priorityColor()`), appended by the component.
      priority: 'font-semibold leading-none',
      // A tag's own colour, where it has one, comes in as `tagColorStyle`.
      tag: 'bg-muted text-muted-foreground',
      property: 'border-border text-muted-foreground',
      metadata: 'font-normal text-muted-foreground',
    },
    size: {
      // A fixed height and a least width, so `P1` is a centred square.
      sm: 'h-4 min-w-4 px-1 py-0 text-xs',
      compact: 'px-1 py-0.5 text-xs',
      default: 'px-2 py-0.5 text-xs',
    },
  },
  // Plain text takes no chip padding at any size.
  compoundVariants: [{ tone: 'metadata', class: 'px-0 py-0' }],
  defaultVariants: { tone: 'default', size: 'default' },
})

type BadgeOwnProps = VariantProps<typeof badgeVariants> & {
  /** Priority key when `tone='priority'` (e.g. `'1'`, `'A'`). */
  priorityLevel?: string | null
  asChild?: boolean
  className?: string
}

export type BadgeProps = Omit<React.ComponentProps<'span'>, 'children'> &
  BadgeOwnProps & { children?: React.ReactNode }

const Badge = ({
  ref,
  className,
  tone,
  size,
  priorityLevel,
  asChild = false,
  children,
  ...props
}: BadgeProps) => {
  const Comp = asChild ? Slot.Root : 'span'
  const resolvedTone = tone ?? 'default'

  const toneColor = resolvedTone === 'priority' ? priorityColor(priorityLevel ?? null) : ''
  const [first, ...rest] = Children.toArray(children)
  const leadingIcon =
    typeof first === 'object' && rest.some((c) => typeof c === 'string' || typeof c === 'number')

  return (
    <Comp
      ref={ref}
      data-slot="badge"
      // Retains the legacy `data-variant` attribute name (the prop is `tone`)
      // for test/CSS-selector stability; see badge.test.tsx and PageHeader.test.tsx.
      data-variant={resolvedTone}
      data-leading-icon={leadingIcon || undefined}
      className={cn(badgeVariants({ tone: resolvedTone, size }), toneColor, className)}
      {...props}
    >
      {children}
    </Comp>
  )
}
Badge.displayName = 'Badge'

export { Badge, badgeVariants }
