import * as React from 'react'

import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { isEditableTarget } from '@/lib/keyboard-config/match'
import { openWindowCount, TOGGLE_SIDEBAR_EVENT } from '@/lib/overlay-events'

/**
 * Keyboard shortcut handler for the Sidebar primitive.
 *
 * Extracted from `sidebar.tsx`. Binds the rebindable `toggleSidebar`
 * shortcut (`Cmd+B` / `Ctrl+B` by default — routed through
 * `matchesShortcutBinding`) to `toggleSidebar()` at the `window`
 * level, but bails out in a contenteditable surface (TipTap maps Ctrl+B to Bold).
 *
 * Also listens for `TOGGLE_SIDEBAR_EVENT`, the editor-agnostic
 * signal the command palette's "Toggle sidebar" entry dispatches
 * (`palette-commands.ts` is a plain module outside the React tree and
 * can't reach `toggleSidebar()` — sidebar open/closed state lives in this
 * provider's local context, not a store).
 */

export function useSidebarKeyboard(toggleSidebar: () => void): void {
  // The current one at each press: Focus mode swaps it, and Ctrl+B may follow F11 at once.
  const toggle = React.useEffectEvent(toggleSidebar)
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcutBinding(event, 'toggleSidebar')) return
      const target = event.target as HTMLElement | null
      if (target?.isContentEditable || target?.getAttribute?.('contenteditable') === 'true') return
      // A plain field has no bold, but types a key the shortcut was rebound to without a modifier.
      if (isEditableTarget(target) && !event.ctrlKey && !event.metaKey) return
      // On a narrow window it closes its own sheet.
      const own = document.querySelector('[data-slot="sidebar"][data-state="open"]') ? 1 : 0
      if (openWindowCount() > own) return
      event.preventDefault()
      toggle()
    }
    const handleToggleEvent = () => toggle()

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener(TOGGLE_SIDEBAR_EVENT, handleToggleEvent)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener(TOGGLE_SIDEBAR_EVENT, handleToggleEvent)
    }
  }, [])
}
