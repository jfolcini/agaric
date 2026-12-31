/**
 * useBlockContextMenu — owns the per-block context-menu position and the
 * editing-key / editing-prop slots that drive the long-press / right-click
 * menu and the inline property editor popover.
 *
 * State:
 * - `contextMenu`: `{ x, y, linkUrl?, pageLinkId?, caret?, turnInto? } | null` — anchor for the floating menu
 * - `editingProp`: `{ key, value } | null` — property currently being edited
 * - `editingKey`:  `{ oldKey, value } | null` — property key currently being renamed
 *
 * Extracted from `SortableBlock`.
 */

import { useCallback, useState } from 'react'

import type { TextPoint } from '@/editor/click-caret'

export interface BlockContextMenuPosition {
  x: number
  y: number
  linkUrl?: string
  /** Target id of the `[[link]]` / `((ref))` chip the menu was opened on. */
  pageLinkId?: string
  /** The right-clicked place in the block's text, while the block only shows it. */
  caret?: TextPoint
  /** Asked for by the *Turn into* key: the menu opens with that open. */
  turnInto?: boolean
}

export interface BlockEditingProp {
  key: string
  value: string
}

export interface BlockEditingKey {
  oldKey: string
  value: string
}

export interface UseBlockContextMenuReturn {
  contextMenu: BlockContextMenuPosition | null
  openContextMenu: (
    x: number,
    y: number,
    linkUrl?: string,
    pageLinkId?: string,
    caret?: TextPoint,
    turnInto?: boolean,
  ) => void
  closeContextMenu: () => void
  editingProp: BlockEditingProp | null
  setEditingProp: React.Dispatch<React.SetStateAction<BlockEditingProp | null>>
  editingKey: BlockEditingKey | null
  setEditingKey: React.Dispatch<React.SetStateAction<BlockEditingKey | null>>
}

export function useBlockContextMenu(): UseBlockContextMenuReturn {
  const [contextMenu, setContextMenu] = useState<BlockContextMenuPosition | null>(null)
  const [editingProp, setEditingProp] = useState<BlockEditingProp | null>(null)
  const [editingKey, setEditingKey] = useState<BlockEditingKey | null>(null)

  const openContextMenu = useCallback(
    (
      x: number,
      y: number,
      linkUrl?: string,
      pageLinkId?: string,
      caret?: TextPoint,
      turnInto?: boolean,
    ) => {
      setContextMenu({
        x,
        y,
        ...(linkUrl ? { linkUrl } : {}),
        ...(pageLinkId ? { pageLinkId } : {}),
        ...(caret ? { caret } : {}),
        ...(turnInto ? { turnInto } : {}),
      })
    },
    [],
  )

  // An action closes its own menu once it is done, not one opened since.
  const closeContextMenu = useCallback(() => {
    setContextMenu((now) => (now === contextMenu ? null : now))
  }, [contextMenu])

  return {
    contextMenu,
    openContextMenu,
    closeContextMenu,
    editingProp,
    setEditingProp,
    editingKey,
    setEditingKey,
  }
}
