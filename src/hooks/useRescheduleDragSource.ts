/** Whether a view lets its tasks be dragged to another day, and the rows it lifts. */

import { useDraggable } from '@dnd-kit/core'
import type { PointerEvent } from 'react'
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
  onPointerDown: ((e: PointerEvent) => void) | undefined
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
    onPointerDown: listeners
      ? (e) => {
          // Not a press in a menu or an editor the row opened, which React bubbles here.
          if (e.currentTarget.contains(e.target as Node)) listeners['onPointerDown']?.(e)
        }
      : undefined,
    isLifted: isDragging,
  }
}
