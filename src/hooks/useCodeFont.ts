/**
 * useCodeFont — the typeface of code, wherever the app shows it.
 *
 * Applied as `--code-font` on `<html>`, which `--font-mono` (`src/styles/tokens.css`)
 * reads; a custom stylesheet sets `--font-mono` itself, so it wins. Applied and
 * mounted where `useNoteFont` is.
 */

import { useEffect } from 'react'

import { type CodeFont, PREFERENCES, usePreference } from '@/lib/preferences'

/** The `font-family` of a pick: its font, then the system's monospace. */
export function codeFontFamily({ face, name }: CodeFont): string {
  const system = 'var(--font-system-mono)'
  if (face === 'jetbrains-mono') return `"JetBrains Mono Variable", ${system}`
  const typed = face === 'other' ? name.trim() : ''
  return typed === '' ? system : `"${CSS.escape(typed)}", ${system}`
}

export function applyCodeFont(codeFont: CodeFont): void {
  document.documentElement.style.setProperty('--code-font', codeFontFamily(codeFont))
}

export function useCodeFont(): {
  codeFont: CodeFont
  setCodeFont: (font: CodeFont) => void
} {
  const [codeFont, setCodeFont] = usePreference(PREFERENCES.codeFont)

  useEffect(() => {
    applyCodeFont(codeFont)
  }, [codeFont])

  return { codeFont, setCodeFont }
}
