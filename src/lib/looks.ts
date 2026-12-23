/**
 * The looks Light, Dark and System come in (Settings › Appearance › *Look*).
 * Each is an entry here and the `[data-look]` blocks in `src/index.css`.
 */

import type { Look, NoteFont } from '@/lib/preferences'
import { type DayPicture, drawSporePrint } from '@/lib/spore-print'

export type DrawDay = (context: CanvasRenderingContext2D, picture: DayPicture) => void

export const LOOKS = {
  plain: {
    label: 'settings.lookPlain',
    description: 'settings.lookPlainHelp',
    noteFont: 'inter',
    drawDay: null,
  },
  spore: {
    label: 'settings.lookSpore',
    description: 'settings.lookSporeHelp',
    noteFont: 'literata',
    drawDay: drawSporePrint,
  },
} as const satisfies Record<
  Look,
  {
    label: string
    description: string
    /** The face its `--font-note` names, for *Note typeface* to show until one is picked. */
    noteFont: NoteFont
    /** Draws the picture beside a journal day (`DayPicture`). */
    drawDay: DrawDay | null
  }
>
