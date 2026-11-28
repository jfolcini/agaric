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
 *             ghost | link | priority | status`), and what a chip is, said by
 *             its shape (#7040): `tag` is a tint, `property` an outline around
 *             `key: value`, `metadata` plain muted text (a type label, a count).
 *  - `size`:  `xs | sm | compact | default | lg` — `default` matches the
 *             original `text-xs` pill, `sm` is the dense `PriorityBadge` md
 *             size, `xs` is the very-dense priority-badge sm size, `compact`
 *             matches the legacy `StatusBadge` chrome (no fixed height), and
 *             `lg` mirrors the priority-badge `lg` header chip.
 *
 * Every badge takes `rounded-sm` (`--radius-sm`): a badge carries text, and
 * text never sits in a pill (the radius rule in `src/index.css`).
 *
 * Tone-specific colour data passes through the dedicated props:
 *  - `tone="priority"` → reads `priorityLevel` and delegates to
 * `priorityColor()` (index-based, theme-aware).
 *  - `tone="status"`   → reads `statusState` and applies the matching
 *    `bg-status-*` / `bg-alert-*` token pair.
 *
 * `StatusBadge` and `PriorityBadge` are collapsed into this single primitive
 * so status/priority chrome lives in one place instead of three near-duplicate
 * components.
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
      link: 'text-primary underline-offset-4 [a&]:hover:underline',
      // `priority` and `status` deliberately omit colour classes — the
      // wrapping component appends them via `priorityColor()` or the
      // status-state map below so the tone+state combinations stay in
      // sync with the design tokens.
      priority: 'font-semibold leading-none',
      status: 'font-semibold leading-none',
      // A tag's own colour, where it has one, comes in as `tagColorStyle`.
      tag: 'bg-muted text-muted-foreground',
      property: 'border-border text-muted-foreground',
      metadata: 'font-normal text-muted-foreground',
    },
    size: {
      // `xs` / `sm` mirror the dense `PriorityBadge` sm/md cells
      // (fixed height + min-width so single-glyph `P1` is a centred square).
      xs: 'h-3.5 min-w-3.5 px-0.5 py-0 text-xs',
      sm: 'h-4 min-w-4 px-1 py-0 text-xs',
      // `compact` matches the legacy `StatusBadge` chrome (no fixed
      // height, `px-1 py-0.5` so the badge hugs the text like a label).
      compact: 'px-1 py-0.5 text-xs',
      // `default` is the original `Badge` pill.
      default: 'px-2 py-0.5 text-xs',
      // `lg` mirrors the priority-badge `lg` variant (header chip).
      lg: 'h-6 min-w-6 px-2 py-0 text-sm',
    },
  },
  // Plain text takes no chip padding at any size.
  compoundVariants: [{ tone: 'metadata', class: 'px-0 py-0' }],
  defaultVariants: { tone: 'default', size: 'default' },
})

/**
 * StatusBadge state → background/foreground token pair. Kept in this
 * primitive so `tone="status"` callers only pass `statusState`.
 */
const STATUS_STATE_CLASSES = {
  DONE: 'bg-status-done text-status-done-foreground',
  DOING: 'bg-status-active text-status-active-foreground',
  TODO: 'bg-status-pending text-status-pending-foreground',
  default: 'bg-status-pending text-status-pending-foreground',
  overdue: 'bg-alert-warning text-alert-warning-foreground',
} as const

export type BadgeStatusState = keyof typeof STATUS_STATE_CLASSES

type BadgeOwnProps = VariantProps<typeof badgeVariants> & {
  /** Priority key when `tone='priority'` (e.g. `'1'`, `'A'`). */
  priorityLevel?: string | null
  /** Status state when `tone='status'`. */
  statusState?: BadgeStatusState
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
  statusState,
  asChild = false,
  children,
  ...props
}: BadgeProps) => {
  const Comp = asChild ? Slot.Root : 'span'
  const resolvedTone = tone ?? 'default'

  // Append tone-specific colour classes that the CVA recipe deliberately
  // omits (so `priority`/`status` callers don't have to wire up colours).
  const toneColor =
    resolvedTone === 'priority'
      ? priorityColor(priorityLevel ?? null)
      : resolvedTone === 'status'
        ? STATUS_STATE_CLASSES[statusState ?? 'default']
        : ''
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
