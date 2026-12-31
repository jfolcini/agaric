/**
 * Kbd — the one way a keyboard shortcut is drawn.
 *
 * Takes a shortcut in the catalog's format (`keyboard-config/catalog.ts`):
 * tokens joined by ` + ` (`Ctrl + Shift + Arrow Up`), alternatives by ` / `.
 * Each alternative is one keycap. On macOS the modifiers are glyphs and touch
 * (`⌘⇧↑`, the catalog's `Ctrl` being the platform's mod key); elsewhere they
 * are words joined by `+` (`Ctrl+Shift+↑`). Arrow keys are glyphs everywhere,
 * and the other keys' names are the app's language's (`key-names.ts`).
 * An action without a key (`''`) draws nothing.
 *
 * The keycap carries its own background and foreground (`bg-background
 * text-foreground border-border`) so it stays legible on a selected
 * row whose own colour is `bg-accent text-accent-foreground`.
 *
 * `size`: `sm` for rows (pickers, the palette), `md` for the help and
 * settings tables. `tone="muted"` drops the keycap for a menu's hint, which is
 * secondary text beside the row's label.
 */

import { cva, type VariantProps } from 'class-variance-authority'
import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'

import { formatChord } from '@/lib/keyboard-config/format'
import { cn } from '@/lib/utils'

const kbdVariants = cva(
  'inline-flex items-center justify-center whitespace-nowrap rounded-sm border border-border bg-background font-mono leading-none text-foreground',
  {
    variants: {
      size: {
        sm: 'px-1.5 py-0.5 text-xs',
        md: 'px-1.5 py-0.5 text-xs font-semibold shadow-(--shadow-resting)',
      },
      tone: {
        chip: '',
        muted: 'border-transparent bg-transparent px-0 font-sans text-muted-foreground',
      },
    },
    defaultVariants: { size: 'sm', tone: 'chip' },
  },
)

export type KbdProps = Omit<React.ComponentProps<'kbd'>, 'children' | 'ref'> &
  VariantProps<typeof kbdVariants> & {
    /** The shortcut, in the catalog's `Ctrl + K` / `A / B` format. */
    keys: string
  }

export function Kbd({
  keys,
  size,
  tone,
  className,
  ...props
}: KbdProps): React.ReactElement | null {
  const { t } = useTranslation()
  if (keys === '') return null
  const alternatives = keys.split(' / ').map((chord) => formatChord(chord, t))
  if (alternatives.length === 1) {
    return (
      <kbd className={cn(kbdVariants({ size, tone }), className)} {...props}>
        {alternatives[0]}
      </kbd>
    )
  }
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-1', className)} {...props}>
      {alternatives.map((alternative, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- alternatives are positional and never reordered, and one can repeat
        <Fragment key={i}>
          {i > 0 && <span className="font-normal opacity-75">/</span>}
          <kbd className={cn(kbdVariants({ size, tone }))}>{alternative}</kbd>
        </Fragment>
      ))}
    </span>
  )
}
Kbd.displayName = 'Kbd'
