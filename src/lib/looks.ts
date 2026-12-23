/**
 * The looks Light, Dark and System come in (Settings › Appearance › *Look*).
 * Each is an entry here and the `[data-look]` blocks in `src/index.css`.
 */

import sporeAgenda from '@/assets/spore/agenda.svg?raw'
import sporePages from '@/assets/spore/pages.svg?raw'
import sporeTrash from '@/assets/spore/trash.svg?raw'
import type { Look, NoteFont } from '@/lib/preferences'
import { type DayPicture, drawSporePrint } from '@/lib/spore-print'

/** The empty screens a look has a drawing for. */
export type EmptyScreen = 'trash' | 'agenda' | 'pages'

export type DrawDay = (context: CanvasRenderingContext2D, picture: DayPicture) => void

export const LOOKS = {
  plain: {
    label: 'settings.lookPlain',
    description: 'settings.lookPlainHelp',
    noteFont: 'inter',
    drawDay: null,
    empty: null,
  },
  spore: {
    label: 'settings.lookSpore',
    description: 'settings.lookSporeHelp',
    noteFont: 'literata',
    drawDay: drawSporePrint,
    empty: { trash: sporeTrash, agenda: sporeAgenda, pages: sporePages },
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
    /** An SVG for each empty screen, in `currentColor`, `--muted` and `--background`. */
    empty: Record<EmptyScreen, string> | null
  }
>
