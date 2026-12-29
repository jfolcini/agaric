/**
 * A view's search text that outlives the view: opening a result unmounts the
 * view (`ViewDispatcher` switches on `currentView`), so plain `useState`
 * comes back empty when the user presses Back. Kept in memory for the app's
 * lifetime, like the Pages view's chips, and cleared on restart.
 */

import { type Dispatch, type SetStateAction, useEffect, useState } from 'react'

const retained = new Map<string, string>()

/** `seed`, when given, wins over the retained text (a palette handoff). */
export function useRetainedText(
  key: string,
  seed?: string | null,
): [string, Dispatch<SetStateAction<string>>] {
  const [text, setText] = useState(() => seed ?? retained.get(key) ?? '')
  useEffect(() => {
    retained.set(key, text)
  }, [key, text])
  return [text, setText]
}

/** The text the view of `key` opens with next. */
export function retainText(key: string, text: string): void {
  retained.set(key, text)
}

export function _resetRetainedTextForTest(): void {
  retained.clear()
}
