/**
 * useLook — the look of Light, Dark and System (`LOOKS`, `src/lib/looks.ts`).
 *
 * `useTheme` puts it on `<html data-look>`; the other themes have none.
 */

import { useSyncExternalStore } from 'react'

import {
  type Look,
  type LookPreference,
  PREFERENCES,
  readPreference,
  usePreference,
} from '@/lib/preferences'

/** More contrast and forced colours are drawn on Plain. */
const PLAIN_ONLY = '(prefers-contrast: more), (forced-colors: active)'

function subscribePlainOnly(callback: () => void): () => void {
  const query = window.matchMedia(PLAIN_ONLY)
  query.addEventListener('change', callback)
  return () => query.removeEventListener('change', callback)
}

const isPlainOnly = () => window.matchMedia(PLAIN_ONLY).matches

function resolveLook(picked: LookPreference, plainOnly: boolean): Look {
  if (plainOnly) return 'plain'
  return picked === 'default' ? 'spore' : picked
}

/** The look as Light and Dark show it now, read outside React. */
export function readLook(): Look {
  return resolveLook(readPreference(PREFERENCES.look), isPlainOnly())
}

export function useLook(): {
  /** The choice in Settings. */
  picked: Look
  /** What Light and Dark show: Plain under more contrast and forced colours. */
  look: Look
  /** More contrast or forced colours are on, so no pick shows. */
  plainOnly: boolean
  setLook: (look: Look) => void
} {
  const [stored, setLook] = usePreference(PREFERENCES.look)
  const plainOnly = useSyncExternalStore(subscribePlainOnly, isPlainOnly)
  return {
    picked: resolveLook(stored, false),
    look: resolveLook(stored, plainOnly),
    plainOnly,
    setLook,
  }
}
