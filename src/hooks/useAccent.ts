/**
 * useAccent — the colour of buttons, focus rings, icons, selected rows and links.
 *
 * Applied as `<html data-accent>` plus the `--accent-seed` that `src/index.css`
 * mixes it from; with the theme's own colours there is neither. Mounted in the
 * app shell to apply at boot, and by the Appearance tab for its swatches.
 */

import { useEffect } from 'react'

import { type Accent, PREFERENCES, usePreference } from '@/lib/preferences'
import { isAccentToken } from '@/lib/tag-colors'
import { DEFAULT_ACCENT_TOKEN, useSpaceStore } from '@/stores/space'

export function useAccent(): { accent: Accent; setAccent: (accent: Accent) => void } {
  const [accent, setAccent] = usePreference(PREFERENCES.accent)
  const spaceToken = useSpaceStore((s) => s.getCurrentAccent())

  useEffect(() => {
    const root = document.documentElement
    if (accent === 'default') {
      root.removeAttribute('data-accent')
      root.style.removeProperty('--accent-seed')
      return
    }
    // A colour a newer version gave the space has no token here. `accentVar`'s
    // fallback, `--accent-current`, would not do: it can lead back to `--primary`,
    // which is made from this seed.
    const spaceSeed = isAccentToken(spaceToken) ? spaceToken : DEFAULT_ACCENT_TOKEN
    root.setAttribute('data-accent', accent)
    root.style.setProperty('--accent-seed', `var(--${accent === 'space' ? spaceSeed : accent})`)
  }, [accent, spaceToken])

  return { accent, setAccent }
}
