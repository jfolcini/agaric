/**
 * The drag-to-reorder setup the sidebar's bookmarks and the tab strip share: a
 * dnd-kit sortable list moved by the pointer, or by Space, arrows, Space. The
 * query board's cards take the pointer half and the announcements, the block tree
 * the pointer half.
 */

import {
  type Announcements,
  type Data,
  type KeyboardCoordinateGetter,
  KeyboardCode,
  KeyboardSensor,
  type KeyboardSensorOptions,
  PointerSensor,
  type PointerSensorProps,
  type ScreenReaderInstructions,
  TouchSensor,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { hasSortableData } from '@dnd-kit/sortable'
import type { TFunction } from 'i18next'
import { useMemo } from 'react'
import { flushSync } from 'react-dom'

import { useIsTouch } from '@/hooks/useIsTouch'
import {
  LONG_PRESS_DELAY,
  LONG_PRESS_MOVE_THRESHOLD,
  MOUSE_DRAG_ACTIVATION_DISTANCE,
} from '@/lib/touch-press'

const ARROW_STEPS: Partial<Record<string, { axis: 'x' | 'y'; step: 1 | -1 }>> = {
  [KeyboardCode.Right]: { axis: 'x', step: 1 },
  [KeyboardCode.Left]: { axis: 'x', step: -1 },
  [KeyboardCode.Down]: { axis: 'y', step: 1 },
  [KeyboardCode.Up]: { axis: 'y', step: -1 },
}

/**
 * An arrow carries the item to the centre of its neighbour in list order,
 * along the arrow's axis, so `closestCenter` settles on that neighbour whatever
 * the two sizes. dnd-kit's `sortableKeyboardCoordinates` lines up their far
 * edges instead, and a wide tab beside a narrow one stays over itself.
 */
const neighbourCoordinates: KeyboardCoordinateGetter = (
  event,
  { currentCoordinates, context: { active, over, collisionRect, droppableRects } },
) => {
  const arrow = ARROW_STEPS[event.code]
  if (arrow === undefined) return undefined
  event.preventDefault()
  if (!hasSortableData(active) || collisionRect === null) return undefined
  const { items } = active.data.current.sortable
  const neighbour = items[items.indexOf(over?.id ?? active.id) + arrow.step]
  const rect = neighbour === undefined ? undefined : droppableRects.get(neighbour)
  if (rect === undefined) return undefined
  return arrow.axis === 'x'
    ? { x: rect.left + (rect.width - collisionRect.width) / 2, y: currentCoordinates.y }
    : { x: currentCoordinates.x, y: rect.top + (rect.height - collisionRect.height) / 2 }
}

/**
 * Space picks an item up; Enter is left to the button, so it still opens or
 * activates it. Enter and Tab still drop one that is already up.
 */
const KEYBOARD_SENSOR_OPTIONS: KeyboardSensorOptions = {
  coordinateGetter: neighbourCoordinates,
  keyboardCodes: {
    start: [KeyboardCode.Space],
    cancel: [KeyboardCode.Esc],
    end: [KeyboardCode.Space, KeyboardCode.Enter, KeyboardCode.Tab],
  },
}

/**
 * `Sensor`, whose drag is rendered the moment it starts. dnd-kit tells of a drag's end only if the
 * start has rendered: let go before that, it told of a start alone, and the view dragged on.
 */
function rendersItsStart<T extends typeof PointerSensor | typeof TouchSensor>(Sensor: T): T {
  return class extends (Sensor as new (...args: any[]) => PointerSensor) {
    constructor(props: PointerSensorProps) {
      const onStart: PointerSensorProps['onStart'] = (at) => flushSync(() => props.onStart(at))
      super({ ...props, onStart })
    }
  } as unknown as T
}

/**
 * On a coarse pointer the drag waits for the long-press hold, so a swipe still scrolls; on a fine
 * one it waits for 8px of travel, so a click still activates the item.
 */
export function usePointerDragSensor() {
  const isTouch = useIsTouch()
  const sensor = useMemo(() => rendersItsStart(isTouch ? TouchSensor : PointerSensor), [isTouch])
  return useSensor(sensor, {
    activationConstraint: isTouch
      ? { delay: LONG_PRESS_DELAY, tolerance: LONG_PRESS_MOVE_THRESHOLD }
      : { distance: MOUSE_DRAG_ACTIVATION_DISTANCE },
  })
}

export function useReorderSensors() {
  return useSensors(usePointerDragSensor(), useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS))
}

/** Announcements naming items by `titleOf`: dnd-kit's default reads the id, a ULID. */
export function reorderAccessibility(
  t: TFunction,
  titleOf: (id: UniqueIdentifier, data: Data | undefined) => string,
  instructions: string,
): { announcements: Announcements; screenReaderInstructions: ScreenReaderInstructions } {
  const name = (item: { id: UniqueIdentifier; data: { current?: Data | undefined } }) =>
    titleOf(item.id, item.data.current)
  return {
    announcements: {
      onDragStart: ({ active }) => t('dnd.pickedUp', { block: name(active) }),
      onDragOver: ({ active, over }) =>
        over
          ? t('dnd.movedOver', { block: name(active), target: name(over) })
          : t('dnd.movedOutside', { block: name(active) }),
      onDragEnd: ({ active, over }) =>
        over
          ? t('dnd.dropped', { block: name(active), target: name(over) })
          : t('dnd.droppedOutside', { block: name(active) }),
      onDragCancel: ({ active }) => t('dnd.cancelled', { block: name(active) }),
    },
    screenReaderInstructions: { draggable: instructions },
  }
}
