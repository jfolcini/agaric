/**
 * Dragging a task to another day. A view that shows days wraps itself in this,
 * which makes its task rows liftable (`useTaskDragSource`) and has its notes
 * change the date of a task whose grip is let go over another day
 * (`useBlockDnD`). The days are `data-drop-date` elements (`useDropDay`).
 *
 * With a mouse, or a finger that holds the row first. From the keyboard a date is
 * changed in its chip's editor.
 */

import {
  type Announcements,
  DndContext,
  DragOverlay,
  type DragStartEvent,
  type Modifier,
  useSensors,
} from '@dnd-kit/core'
import { getEventCoordinates } from '@dnd-kit/utilities'
import type { ReactElement, ReactNode } from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { TaskDragCard } from '@/components/journal/TaskDragCard'
import { usePointerDragSensor } from '@/components/layout/reorder-dnd'
import { moveTasks } from '@/hooks/block-value-write'
import type { PlacedTask } from '@/hooks/task-dates'
import { useAutoScrollUnderPointer } from '@/hooks/useAutoScrollOnDrag'
import { dropDayAt, useDropDay } from '@/hooks/useDropDay'
import { RescheduleDragSourceContext } from '@/hooks/useRescheduleDragSource'
import { shownText } from '@/hooks/useUndoShortcuts'

interface Lifted {
  placed: PlacedTask
  /** The day it was lifted from. */
  from: string | null
  /** Where the card starts. */
  left: number
  top: number
}

/** Between the card and the window's right edge, in px. */
const EDGE_GAP = 8

/** The button is still down after Escape: letting it go over the row would count as a click on it. */
function skipReleaseClick() {
  // A click from the keyboard has no `detail`.
  const stop = (e: MouseEvent) => e.detail > 0 && e.stopPropagation()
  const untilNextPress = new AbortController()
  const options = { capture: true, signal: untilNextPress.signal }
  document.addEventListener('click', stop, options)
  document.addEventListener('pointerdown', () => untilNextPress.abort(), options)
}

export function RescheduleDragSourceProvider({ children }: { children: ReactNode }): ReactElement {
  const { t } = useTranslation()
  const sensors = useSensors(usePointerDragSensor())
  // Kept from the start of the drag: a row that leaves the page meanwhile takes its data along.
  const [lifted, setLifted] = useState<Lifted | null>(null)
  const readDropDay = useDropDay(lifted !== null, lifted?.from ?? null)
  useAutoScrollUnderPointer(lifted !== null)

  const nameOf = (placed: PlacedTask | undefined) =>
    shownText(placed?.task.content ?? '') || t('dnd.genericBlock')
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      t('dnd.pickedUp', { block: nameOf(active.data.current as PlacedTask) }),
    // The toast says where it went.
    onDragOver: () => undefined,
    onDragEnd: () => undefined,
    onDragCancel: () => t('dnd.cancelled', { block: nameOf(lifted?.placed) }),
  }

  const insideWindow: Modifier = ({ transform, overlayNodeRect, windowRect }) => {
    if (!lifted || !overlayNodeRect || !windowRect) return transform
    const farthest = windowRect.width - EDGE_GAP - overlayNodeRect.width - lifted.left
    return { ...transform, x: Math.min(transform.x, farthest) }
  }

  return (
    <RescheduleDragSourceContext.Provider value>
      <DndContext
        sensors={sensors}
        autoScroll={false}
        // dnd-kit's own text is in the page, hidden, where the find bar would count it.
        accessibility={{ announcements, screenReaderInstructions: { draggable: '' } }}
        onDragStart={({ active, activatorEvent }: DragStartEvent) => {
          const press = getEventCoordinates(activatorEvent)
          if (!press) return
          setLifted({
            placed: active.data.current as PlacedTask,
            from: dropDayAt(press)?.dataset['dropDate'] ?? null,
            left: press.x + 12,
            // Above a finger, which would hide it.
            top: press.y + (activatorEvent.type === 'touchstart' ? -64 : 8),
          })
        }}
        onDragEnd={() => {
          const to = readDropDay()
          setLifted(null)
          if (lifted && to !== null) void moveTasks([lifted.placed], to)
        }}
        onDragCancel={() => {
          setLifted(null)
          skipReleaseClick()
        }}
      >
        {children}
        {/* No drop animation: it would fly back to the row while the task leaves it. */}
        <DragOverlay
          dropAnimation={null}
          modifiers={[insideWindow]}
          className="pointer-events-none"
          // At the pointer, not at the start of the row, which is far wider than the card.
          style={{ width: 'auto', height: 'auto', left: lifted?.left, top: lifted?.top }}
        >
          {lifted && <TaskDragCard tasks={[lifted.placed.task]} />}
        </DragOverlay>
      </DndContext>
    </RescheduleDragSourceContext.Provider>
  )
}
