/**
 * useNoteFont — the typeface of note text and of page and day titles.
 *
 * Applied as `<html data-note-font>`, which points `--font-note` (`src/index.css`)
 * at the picked face; until one is picked there is no attribute and the look's
 * own face stands. `main.tsx` applies it before the first render; the app shell
 * mounts the hook for a change made in another window, and the Appearance tab
 * for its cards.
 */

import { useEffect } from 'react'

import { type NoteFont, PREFERENCES, usePreference } from '@/lib/preferences'

export function applyNoteFont(noteFont: NoteFont): void {
  const root = document.documentElement
  if (noteFont === 'default') root.removeAttribute('data-note-font')
  else root.setAttribute('data-note-font', noteFont)
}

export function useNoteFont(): {
  noteFont: NoteFont
  setNoteFont: (font: NoteFont) => void
} {
  const [noteFont, setNoteFont] = usePreference(PREFERENCES.noteFont)

  useEffect(() => {
    applyNoteFont(noteFont)
  }, [noteFont])

  return { noteFont, setNoteFont }
}
