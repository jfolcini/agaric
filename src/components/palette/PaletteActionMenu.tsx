/**
 * What can be done with one row of the palette: a menu under that row, opened with Tab, a right
 * click or a hold. A popover placed at the row rather than a `ContextMenu`, whose trigger only
 * opens from the pointer.
 */

import type React from 'react'
import { useCallback, useState } from 'react'

import { Kbd } from '@/components/ui/kbd'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { noteOpener, rememberFocus } from '@/hooks/useReturnFocus'

export interface PaletteAction {
  /** Stable id passed back to `onAction`. */
  id: string
  /** Human label rendered as the menu item content. */
  label: string
  /** Optional right-aligned chord in catalog notation (`↵`, `Ctrl + Enter`). */
  hint?: string
}

export interface PaletteActionMenuProps {
  /** The row the menu is about. */
  row: HTMLElement
  /** Ordered list of actions to render. Empty list = menu does not render. */
  actions: ReadonlyArray<PaletteAction>
  /** Called with the action id when the user selects an action. */
  onAction: (id: string) => void
  /** Called when the menu should close without an action (Escape / outside click). */
  onClose: () => void
}

export function PaletteActionMenu({
  row,
  actions,
  onAction,
  onClose,
}: PaletteActionMenuProps): React.ReactElement | null {
  // A dialog a shortcut opens from in here gives the focus back past the menu and the palette.
  const [opener] = useState(rememberFocus)
  const noteMenu = useCallback(
    (menu: HTMLDivElement | null) => {
      if (menu) noteOpener(menu, opener)
    },
    [opener],
  )
  if (actions.length === 0) return null
  return (
    <Popover open onOpenChange={onClose}>
      <PopoverAnchor virtualRef={{ current: row }} />
      <MenuPopoverContent
        ref={noteMenu}
        role="menu"
        aria-label={row.textContent}
        align="start"
        data-testid="palette-action-menu"
        // The palette has given the focus to its field, or to what the action opened.
        onCloseAutoFocus={(e) => e.preventDefault()}
        // The list the menu is in would run its lit row on this Enter too.
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.stopPropagation()
        }}
      >
        {actions.map((a) => (
          <PopoverMenuItem
            key={a.id}
            role="menuitem"
            onClick={() => onAction(a.id)}
            data-testid={`palette-action-${a.id}`}
          >
            <span className="flex-1 text-left">{a.label}</span>
            {a.hint != null && (
              // Decorative within an interactive row → aria-hidden. `Kbd` shows
              // `Ctrl` as this platform's mod key.
              <span aria-hidden="true" data-testid={`palette-action-${a.id}-hint`}>
                <Kbd keys={a.hint} tone="muted" />
              </span>
            )}
          </PopoverMenuItem>
        ))}
      </MenuPopoverContent>
    </Popover>
  )
}
