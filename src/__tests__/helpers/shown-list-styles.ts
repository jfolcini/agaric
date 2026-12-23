/**
 * The list styles a suite shows, in place of `BatchPropertiesProvider`: a style
 * is `shown` as it is asked for, and a refused write puts back the one before it.
 */

import { type ListStyle, onListStyleShown } from '@/lib/list-style'

export function trackShownListStyles(): { shown: Map<string, ListStyle>; stop: () => void } {
  const shown = new Map<string, ListStyle>()
  const stop = onListStyleShown((id, style) => {
    const before = shown.get(id) ?? 'none'
    shown.set(id, style)
    return (written) => {
      if (!written) shown.set(id, before)
    }
  })
  return { shown, stop }
}
