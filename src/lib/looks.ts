/**
 * The looks Light, Dark and System come in (Settings › Appearance › *Look*).
 * Each is an entry here and the `[data-look]` blocks in `src/index.css`.
 */

import type { Look, NoteFont } from '@/lib/preferences'

export const LOOKS = {
  plain: {
    label: 'settings.lookPlain',
    description: 'settings.lookPlainHelp',
    noteFont: 'inter',
  },
  spore: {
    label: 'settings.lookSpore',
    description: 'settings.lookSporeHelp',
    noteFont: 'literata',
  },
} as const satisfies Record<
  Look,
  {
    label: string
    description: string
    /** The face its `--font-note` names, for *Note typeface* to show until one is picked. */
    noteFont: NoteFont
  }
>
