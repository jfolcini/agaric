/**
 * useNoteFont — the typeface of note text and of page and day titles.
 *
 * Applied as `<html data-note-font>`, which points `--font-note` (`src/index.css`)
 * at the picked face; until one is picked there is no attribute and the token
 * keeps its default. Mounted in the app shell to apply at boot, and by the
 * Appearance tab for its cards.
 */

import { useEffect } from 'react'

import { type NoteFont, PREFERENCES, usePreference } from '@/lib/preferences'

export function useNoteFont(): {
  noteFont: NoteFont
  setNoteFont: (font: NoteFont) => void
} {
  const [noteFont, setNoteFont] = usePreference(PREFERENCES.noteFont)

  useEffect(() => {
    const root = document.documentElement
    if (noteFont === 'default') root.removeAttribute('data-note-font')
    else root.setAttribute('data-note-font', noteFont)
  }, [noteFont])

  return { noteFont, setNoteFont }
}
