/** Whether a view lets its tasks be dragged to another day, and the rows it lifts. */

import { useDraggable } from '@dnd-kit/core'
import type { DOMAttributes, SyntheticEvent } from 'react'
import { createContext, useContext, useId } from 'react'

import type { PlacedTask } from '@/hooks/useBlockReschedule'

/** Provided by `RescheduleDragSourceProvider`. */
export const RescheduleDragSourceContext = createContext(false)

/** Whether the view around it takes tasks on its days. */
export function useRescheduleDragSourceEnabled(): boolean {
  return useContext(RescheduleDragSourceContext)
}

/** Makes a row lift the task it lists, where a view takes it; without one, not. */
export function useTaskDragSource(placed: PlacedTask | undefined): {
  setNodeRef: (node: HTMLElement | null) => void
  /** What picks the row up: a press of the mouse, or the hold of a finger. */
  pickUp: DOMAttributes<HTMLElement>
  isLifted: boolean
} {
  const enabled = useRescheduleDragSourceEnabled() && placed !== undefined
  // A task on two days has two rows.
  const id = useId()
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id,
    disabled: !enabled,
    ...(placed && { data: { ...placed } }),
  })
  return {
    setNodeRef,
    pickUp: Object.fromEntries(
      Object.entries(listeners ?? {}).map(([event, start]) => [
        event,
        (e: SyntheticEvent) => {
          const target = e.target as Element
          // Not a press in a menu or an editor the row opened, which React bubbles here,
          // nor the hold of the checkbox, which opens its menu.
          const ownHold = e.type === 'touchstart' && target.closest('.task-marker')
          if (e.currentTarget.contains(target) && !ownHold) start(e)
        },
      ]),
    ),
    isLifted: isDragging,
  }
}
