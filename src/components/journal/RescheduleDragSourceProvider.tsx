/**
 * Dragging a task to another day. A view that shows days wraps itself in this,
 * which makes its task rows liftable (`useTaskDragSource`) and has its notes
 * change the date of a task whose grip is let go over another day
 * (`useBlockDnD`). The days are `data-drop-date` elements (`useDropDay`).
 *
 * With a mouse only. From the keyboard a date is changed in its chip's editor.
 */

import {
  type Announcements,
  DndContext,
  DragOverlay,
  type DragStartEvent,
  type Modifier,
  useSensors,
} from '@dnd-kit/core'
import type { ReactElement, ReactNode } from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { TaskDragCard } from '@/components/journal/TaskDragCard'
import { usePointerDragSensor } from '@/components/layout/reorder-dnd'
import { moveTasks } from '@/hooks/block-value-write'
import { useAutoScrollUnderPointer } from '@/hooks/useAutoScrollOnDrag'
import type { PlacedTask } from '@/hooks/useBlockReschedule'
import { dropDayOf, useDropDay } from '@/hooks/useDropDay'
import { useIsTouch } from '@/hooks/useIsTouch'
import { RescheduleDragSourceContext } from '@/hooks/useRescheduleDragSource'
import { shownText } from '@/hooks/useUndoShortcuts'

/** The card is far smaller than the row it stands for: it hangs at the pointer, not at the row's start. */
const atPointer: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
  const press = activatorEvent as globalThis.PointerEvent | null
  if (!press || !activeNodeRect) return transform
  return {
    ...transform,
    x: transform.x + press.clientX - activeNodeRect.left + 12,
    y: transform.y + press.clientY - activeNodeRect.top + 8,
  }
}

export function RescheduleDragSourceProvider({ children }: { children: ReactNode }): ReactElement {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const sensors = useSensors(usePointerDragSensor())
  // Kept from the start of the drag: a row that leaves the page meanwhile takes its data along.
  const [lifted, setLifted] = useState<{ placed: PlacedTask; from: string | null } | null>(null)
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

  return (
    <RescheduleDragSourceContext.Provider value={!isTouch}>
      <DndContext
        sensors={sensors}
        autoScroll={false}
        accessibility={{ announcements, screenReaderInstructions: { draggable: '' } }}
        onDragStart={({ active, activatorEvent }: DragStartEvent) =>
          setLifted({
            placed: active.data.current as PlacedTask,
            from: dropDayOf(activatorEvent.target)?.dataset['dropDate'] ?? null,
          })
        }
        onDragEnd={() => {
          const to = readDropDay()
          setLifted(null)
          if (lifted && to !== null) void moveTasks([lifted.placed], to)
        }}
        onDragCancel={() => setLifted(null)}
      >
        {children}
        {/* No drop animation: it would fly back to the row while the task leaves it. */}
        <DragOverlay
          dropAnimation={null}
          modifiers={[atPointer]}
          className="pointer-events-none"
          style={{ width: 'auto', height: 'auto' }}
        >
          {lifted && <TaskDragCard tasks={[lifted.placed.task]} />}
        </DragOverlay>
      </DndContext>
    </RescheduleDragSourceContext.Provider>
  )
}
