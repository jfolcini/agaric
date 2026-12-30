/**
 * Whether a toolbar is pinned to the bottom of the screen: an editing toolbar
 * on touch (`ToolbarFrame`), a selection's on a phone (`BatchActionToolbar`).
 * The phone's bottom bar gives way while one is, since both claim that edge.
 * A count, because a toolbar can mount before the one it replaces unmounts.
 */

import { useEffect, useSyncExternalStore } from 'react'

import { getActiveEditor } from '@/editor/active-editor'
import { pinnedToolbarCover } from '@/lib/toolbar-cover'

let pinned = 0
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Count this toolbar as pinned while `active`. */
export function usePinToolbar(active: boolean): void {
  useEffect(() => {
    if (!active) return
    pinned += 1
    emit()
    return () => {
      pinned -= 1
      emit()
    }
  }, [active])
}

export function usePinnedToolbarShown(): boolean {
  return useSyncExternalStore(subscribe, () => pinned > 0)
}

/** Scroll the cursor out from under what `pinnedToolbarCover` counts; one scrolled away stays there. */
export function uncoverCursor(): void {
  const cover = pinnedToolbarCover()
  const view = getActiveEditor()?.view
  if (view?.hasFocus() !== true) return
  const { top, bottom } = view.coordsAtPos(view.state.selection.head)
  if (top >= window.innerHeight || bottom <= window.innerHeight - cover) return
  view.dispatch(view.state.tr.scrollIntoView())
}
