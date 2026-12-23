/**
 * The small chips of a block or a task row: priority, date, repeat, a PDF's
 * place, `+N`. One
 * height, padding and icon gap, whatever the chip; all grow with the font-size
 * setting. `neutral` is a wash of the text's own colour, so it shows on a
 * hovered row too.
 */

import { cva } from 'class-variance-authority'

export const NEUTRAL_CHIP = 'bg-chip text-chip-foreground'

export const metaChipVariants = cva(
  'inline-flex h-(--block-chip-height) shrink-0 items-center justify-center gap-1 rounded-sm px-1.5 text-block-chip leading-none font-medium tabular-nums select-none',
  {
    variants: {
      tone: {
        /** The caller adds the colour, which its value decides. */
        coloured: '',
        neutral: NEUTRAL_CHIP,
        outline: 'border border-border text-muted-foreground',
      },
    },
  },
)
