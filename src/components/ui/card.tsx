import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'

import { cn } from '@/lib/utils'

const cardVariants = cva(
  'flex flex-col gap-6 rounded-lg border bg-card py-6 text-card-foreground shadow-(--shadow-resting)',
  {
    variants: {
      variant: {
        // A card that only groups settings drops its box on a phone (`md`, the
        // phone layout's width): inside the view's 16 px gutter a second inset
        // leaves its text on its own edge.
        section:
          'max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:py-0 max-md:shadow-none max-md:*:px-0',
        // A card that is one item of a list keeps its box at every width.
        item: '',
      },
    },
    defaultVariants: { variant: 'section' },
  },
)

const Card = ({
  ref,
  className,
  variant,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof cardVariants>) => (
  <div ref={ref} data-slot="card" className={cn(cardVariants({ variant }), className)} {...props} />
)

Card.displayName = 'Card'

const CardHeader = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="card-header"
    className={cn(
      '@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-2 px-6 [.border-b]:pb-6',
      className,
    )}
    {...props}
  />
)

CardHeader.displayName = 'CardHeader'

/** The card's heading: one size for every card, and a heading to screen readers. */
const CardTitle = ({ ref, className, children, ...props }: React.ComponentProps<'h2'>) => (
  <h2
    ref={ref}
    data-slot="card-title"
    className={cn('text-base leading-none font-semibold tracking-tight', className)}
    {...props}
  >
    {children}
  </h2>
)

CardTitle.displayName = 'CardTitle'

const CardDescription = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="card-description"
    // The size of a setting row's description (`SettingRow`), so a card's intro reads as one.
    className={cn('text-xs text-muted-foreground', className)}
    {...props}
  />
)

CardDescription.displayName = 'CardDescription'

const CardContent = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div ref={ref} data-slot="card-content" className={cn('px-6', className)} {...props} />
)

CardContent.displayName = 'CardContent'

export { Card, CardContent, CardDescription, CardHeader, CardTitle }
