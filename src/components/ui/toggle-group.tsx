/**
 * ToggleGroup — the segmented control for a one-of-N choice, on Radix
 * `react-toggle-group` with `type="single"`: a `radiogroup` of `radio`s.
 *
 * The selected segment is `bg-secondary text-foreground` inside a
 * `border-foreground` outline. The fill alone barely differs from the track, so
 * the outline is the 3:1 cue. The track stays `bg-background`, on which the
 * muted unselected labels keep 4.5:1; `theme-contrast.test.ts` pins both in
 * every theme. The look is keyed on `aria-checked`, not `data-state`, because a
 * `TooltipTrigger asChild` writes its own `data-state` over the item's.
 *
 * Keyboard, per the APG radio group: Tab reaches the checked segment, and an
 * arrow key (or Home / End) moves focus and the selection together. Radix's
 * roving focus only moves focus, so the group checks the segment it focused.
 *
 * Radix reports pressing the checked segment again as `''`; callers ignore it.
 *
 * `variant="cards"` lays the choices out as a grid of `ToggleGroupCard`s, each a
 * picture over its name, for a choice better made by looking than by reading.
 *
 * On a phone (`useIsTouch() && usePhoneLayout()`) a group of up to four
 * segments fills the room its row leaves it, in equal segments, as Material's
 * fixed tabs and iOS's segmented control do; elsewhere, and with more
 * segments, they hug their labels.
 */

'use client'

import { cva, type VariantProps } from 'class-variance-authority'
import { Check } from 'lucide-react'
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui'
import type * as React from 'react'
import { Children, useId, useRef } from 'react'

import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { cn } from '@/lib/utils'

/** The most segments that still fit a phone's column in equal widths. */
const MAX_SPANNING_SEGMENTS = 4

/** The keys Radix's roving focus moves focus with. */
const ROVING_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])

const toggleGroupVariants = cva('', {
  variants: {
    variant: {
      // On a coarse pointer the frame is one button high (`Button`): 32 px
      // items, a 1 px inset and the border make 36 px, at every size.
      segmented:
        'inline-flex items-center rounded-md border border-input bg-background p-0.5 coarse:p-px',
      // By the room the group has, not the window's: a settings panel is narrower.
      // The margin hangs each card's ring outside, so the pictures line up with their label.
      cards: '-mx-1 grid grid-cols-2 gap-3 @md:grid-cols-4',
    },
    size: {
      // 32 px on a fine pointer.
      default: '',
      // 28 px on a fine pointer, as tall as an `xs` Button and a `sm` Select
      // in the same row.
      sm: '[&>[data-slot=toggle-group-item]]:py-0.5',
    },
  },
  defaultVariants: { size: 'default' },
})

function ToggleGroup({
  className,
  variant = 'segmented',
  size,
  onKeyDown,
  onFocus,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  VariantProps<typeof toggleGroupVariants>) {
  // Roving focus moves focus in a timeout after the keydown, so the focus
  // handler learns from this flag that a roving key, not Tab or a click, moved it.
  const rovingKeyRef = useRef(false)
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const spans =
    variant === 'segmented' &&
    isTouch &&
    phoneLayout &&
    Children.toArray(props.children).length <= MAX_SPANNING_SEGMENTS
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      className={cn(
        toggleGroupVariants({ variant, size }),
        // `max-h-fit`: in a flex column `grow` would stretch it down, not across.
        spans && 'flex grow max-h-fit [&>[data-slot=toggle-group-item]]:flex-1',
        className,
      )}
      onKeyDown={(event) => {
        // Radix ignores a roving key with a modifier, so no focus move follows it.
        rovingKeyRef.current =
          ROVING_KEYS.has(event.key) &&
          !(event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
        onKeyDown?.(event)
      }}
      onFocus={(event) => {
        const target = event.target
        if (
          rovingKeyRef.current &&
          props.type === 'single' &&
          target instanceof HTMLElement &&
          target.getAttribute('role') === 'radio' &&
          target.getAttribute('aria-checked') === 'false'
        ) {
          target.click()
        }
        rovingKeyRef.current = false
        onFocus?.(event)
      }}
      {...props}
    />
  )
}
ToggleGroup.displayName = 'ToggleGroup'

function ToggleGroupItem({
  className,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn(
        'inline-flex items-center justify-center rounded-sm border border-transparent px-3 py-1 text-xs font-medium',
        // A coarse pointer gets a readable 32 px segment and its 44 px target
        // invisibly (`touch-hit-area`), not a 44 px box around a 12 px label.
        'coarse:h-8 coarse:px-3 coarse:text-sm touch-hit-area',
        'text-muted-foreground transition-colors',
        'hover:bg-accent hover:text-accent-foreground',
        'focus-ring-visible',
        'aria-checked:border-foreground aria-checked:bg-secondary aria-checked:text-foreground',
        'disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}
ToggleGroupItem.displayName = 'ToggleGroupItem'

/**
 * One choice of a `cards` group: `children` is its picture, hidden from assistive
 * tech, `label` names it, and `description` is a line under the name. The frame and the check mark key on `aria-checked`.
 */
function ToggleGroupCard({
  className,
  label,
  description,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ToggleGroupPrimitive.Item>, 'aria-label'> & {
  label: string
  description?: string
}) {
  const id = useId()
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-card"
      aria-labelledby={`${id}-label`}
      aria-describedby={description === undefined ? undefined : `${id}-description`}
      className={cn(
        'group/card flex min-w-0 flex-col items-center gap-1.5 rounded-lg text-sm text-muted-foreground',
        'transition-colors hover:text-foreground focus-ring-visible',
        'aria-checked:font-medium aria-checked:text-foreground',
        'disabled:pointer-events-none disabled:opacity-50',
        // Forced colours outline the chosen card on its own edge, which the name sits on.
        'forced-colors:pb-1',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className="relative w-full rounded-lg border-2 border-transparent p-0.5 group-hover/card:border-border group-aria-checked/card:border-foreground"
      >
        {children}
        <span className="absolute top-2 right-2 hidden size-5 items-center justify-center rounded-full bg-foreground text-background ring-2 ring-background group-aria-checked/card:flex">
          <Check className="size-3.5" strokeWidth={3} />
        </span>
      </span>
      <span id={`${id}-label`} className="max-w-full">
        {label}
      </span>
      {description === undefined ? null : (
        <span
          id={`${id}-description`}
          className="-mt-1.5 max-w-full text-xs font-normal text-muted-foreground"
        >
          {description}
        </span>
      )}
    </ToggleGroupPrimitive.Item>
  )
}
ToggleGroupCard.displayName = 'ToggleGroupCard'

export { ToggleGroup, ToggleGroupCard, ToggleGroupItem }
