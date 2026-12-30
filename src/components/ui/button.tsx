import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import { useComposedRefs } from 'radix-ui/internal'
import type * as React from 'react'
import { Children, useLayoutEffect, useRef } from 'react'

import { Spinner } from '@/components/ui/spinner'
import { focusIsFree } from '@/hooks/useFocusOnClose'
import { cn } from '@/lib/utils'

// Icon sizes sit at zero specificity, so a `size-*`, `h-*` or `w-*` on the icon wins.
// A leading icon's box carries whitespace beside its glyph, so it is pulled into
// the start padding (`data-leading-icon`); a margin, not padding, so a caller's
// own `px-*` still holds.
// A button that is on (`aria-pressed`) has one look in every variant, under the
// pointer or not: the fill alone barely differs from a hover, so the inset line
// is the 3:1 cue, as on a `ToggleGroup`'s checked segment.
const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,opacity,transform,scale] active:scale-[0.97] focus-ring-visible disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed aria-invalid:border-destructive aria-pressed:bg-secondary aria-pressed:text-foreground aria-pressed:inset-ring aria-pressed:inset-ring-foreground dark:aria-pressed:bg-secondary [&_svg]:pointer-events-none [&_svg]:shrink-0 [:where(&)_svg]:size-4 data-leading-icon:[&>svg:first-child]:-ms-0.5',
  {
    variants: {
      variant: {
        // A fill is not painted in the system's own colours (`forced-colors`): a border stands in.
        default:
          'bg-primary forced-colors:border text-primary-foreground hover:bg-primary/90 active:bg-primary/80',
        destructive:
          'bg-destructive forced-colors:border text-destructive-foreground hover:bg-destructive/90 active:bg-destructive/80',
        outline:
          'border bg-background text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground active:bg-[color-mix(in_oklch,var(--accent),var(--foreground)_8%)] dark:border-input dark:bg-input/30 dark:hover:bg-input/50 dark:active:bg-input/70 aria-pressed:border-foreground aria-pressed:inset-ring-0 dark:aria-pressed:border-foreground',
        secondary:
          'bg-secondary forced-colors:border text-secondary-foreground hover:bg-secondary/80 active:bg-secondary/70',
        ghost:
          'hover:bg-accent hover:text-accent-foreground active:bg-[color-mix(in_oklch,var(--accent),var(--foreground)_8%)] dark:hover:bg-accent/50 dark:active:bg-accent/70',
        link: 'text-primary underline underline-offset-4 decoration-muted-foreground/60 hover:decoration-current',
        // An action inside a tinted alert: label and edge take the alert's own
        // text colour (its `text-alert-*-foreground`), which already clears the
        // alert's fill; an outline's translucent dark fill sank into the red.
        alert:
          'border border-current bg-transparent text-current hover:bg-current/10 active:bg-current/20',
      },
      size: {
        // Three heights on a fine pointer (28, 32, 36 px) and one on a coarse
        // pointer: every text size paints 36 px with a 14 px label, and takes
        // the rest of its 44 px target invisibly (`touch-hit-area`), so a row
        // of buttons reads as one height however long each label is.
        default: 'h-9 gap-1.5 px-4 py-2 touch-hit-area',
        sm: 'h-8 gap-1.5 rounded-md px-3 coarse:h-9 coarse:text-sm touch-hit-area',
        xs: 'h-7 gap-1 rounded-md px-3 text-xs [:where(&)_svg]:size-3 coarse:h-9 coarse:text-sm coarse:[:where(&)_svg]:size-4 touch-hit-area',
        // On a coarse pointer an icon button is 36 px like the rest, with a
        // 20 px glyph and its 44 px target invisible (`touch-hit-area`).
        icon: 'size-9 coarse:[:where(&)_svg]:size-5 touch-hit-area',
        'icon-xs': 'size-6 rounded-md coarse:size-9 coarse:[:where(&)_svg]:size-5 touch-hit-area',
        'icon-sm': 'size-8 coarse:size-9 coarse:[:where(&)_svg]:size-5 touch-hit-area',
      },
    },
    compoundVariants: [
      // A frameless icon paints nothing at rest, so its 44 px box shows only as
      // the hover fill, and the phone's header and toolbars are laid out on it.
      {
        variant: ['ghost', 'link'],
        size: ['icon', 'icon-xs', 'icon-sm'],
        class: 'coarse:size-(--touch-target)',
      },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

/** Ghost and outline icons take the theme's icon color; a `text-*` on the icon wins. */
const paletteIcons = "[&_svg:not([class*='text-'])]:text-icon"

type ButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    /**
     * Button contents — text, icons, or fragments. Explicit (rather than
     * relying on the implicit `children` from `ComponentProps<'button'>`) so
     * the signature documents intent. For icon-only buttons use `IconButton`,
     * which enforces a tooltip + accessible name.
     */
    children?: React.ReactNode
  } & (
    | {
        asChild?: false
        /**
         * The button's action is running: it is disabled and busy, and a spinner
         * takes the icon's place, or lies over the label when there is no icon, so
         * the button keeps its width. Leave the label as it is.
         */
        loading?: boolean
      }
    // The child is the button, so there is no content of its own to put a spinner in.
    | { asChild: true; loading?: never }
  )

const Button = ({
  ref,
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  loading,
  disabled,
  children,
  ...props
}: ButtonProps) => {
  const Comp = asChild ? Slot.Root : 'button'
  const off = disabled || loading
  const buttonRef = useRef<HTMLButtonElement>(null)
  const composedRef = useComposedRefs(ref, buttonRef)
  // The browser takes the focus from a button that goes off while it works.
  const hadFocus = useRef(false)
  useLayoutEffect(() => {
    if (off) {
      hadFocus.current = document.activeElement === buttonRef.current
      return
    }
    if (hadFocus.current && focusIsFree()) buttonRef.current?.focus({ preventScroll: true })
    hadFocus.current = false
  }, [off])
  // A text color the caller sets on the button reaches its icons too, so a
  // row action's red delete hover is not stopped at the glyph. tailwind-merge
  // drops `text-icon` only for a color, so `text-xs` or `text-left` keep the tint.
  const tintsIcons =
    (variant === 'ghost' || variant === 'outline') &&
    cn('text-icon', className).split(' ').includes('text-icon')

  // CSS cannot see text nodes, so only here does an icon before a bare label
  // differ from an icon alone, one beside a visually hidden name, or a chevron
  // after one.
  const [first, ...rest] = Children.toArray(children)
  const leadingIcon =
    typeof first === 'object' && rest.some((c) => typeof c === 'string' || typeof c === 'number')

  const swapsIcon = leadingIcon || (typeof first === 'object' && size?.startsWith('icon'))
  let content = children
  if (loading) {
    // No size of its own: it takes the icon's from the button.
    content = swapsIcon ? (
      <>
        <Spinner size={null} />
        {rest}
      </>
    ) : (
      <>
        <Spinner size={null} className="absolute inset-0 m-auto" />
        {/* Transparent, not `invisible`, so the button keeps its name. */}
        <span className="inline-flex items-center gap-[inherit] opacity-0">{children}</span>
      </>
    )
  }

  return (
    <Comp
      ref={composedRef}
      disabled={off}
      aria-busy={loading}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-leading-icon={leadingIcon || undefined}
      className={cn(
        buttonVariants({ variant, size }),
        tintsIcons && paletteIcons,
        loading && !swapsIcon && 'relative',
        className,
      )}
      {...props}
    >
      {content}
    </Comp>
  )
}
Button.displayName = 'Button'

export { Button, buttonVariants }
