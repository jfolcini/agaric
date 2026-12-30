/**
 * commit — how a canvas gesture reaches the backend. A gesture snapshots the records it
 * may change and changes them in the `CanvasStore` alone; when it ends, what differs from the
 * snapshot goes out as one `set_canvas_properties` call, so one gesture is one transaction and
 * one undo step. A cancelled gesture puts the snapshot back and sends nothing; a refused write
 * puts back the cards that still hold what it sent.
 */

import type { SceneCard } from '@/components/canvas/engine/scene'
import { type CanvasStore, sameRect } from '@/components/canvas/engine/store'
import { unwrap } from '@/lib/app-error'
import { type CanvasWrite, commands, type OpRef } from '@/lib/bindings'
import {
  CANVAS_COLOR_KEY,
  CANVAS_RECT_KEY,
  CANVAS_SHAPE_KEY,
  edgeKey,
  formatRect,
} from '@/lib/canvas-props'
import { formatErrorForDisplay } from '@/lib/error-display'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { notify } from '@/lib/notify'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface Gesture {
  /** The records the gesture may change, as they were when it began. */
  snapshot: ReadonlyMap<string, SceneCard>
  /** Ends the store's hold on reads of the cards' properties. */
  release: () => void
}

/**
 * Begin a gesture on the cards `ids`, or refuse it with `tooMany`: one write carries at most
 * `MAX_BATCH_BLOCK_IDS` cards, and refusing here means no card changes only to snap back.
 */
export function beginGesture(
  store: CanvasStore,
  ids: Iterable<string>,
  tooMany: 'canvas.moveTooMany' | 'canvas.styleTooMany' = 'canvas.moveTooMany',
): Gesture | null {
  const snapshot = new Map<string, SceneCard>()
  for (const id of ids) {
    const card = store.cards.get(id)
    if (card) snapshot.set(id, card)
  }
  if (snapshot.size > MAX_BATCH_BLOCK_IDS) {
    // One toast however long an arrow key is held.
    notify.error(t(tooMany, { max: MAX_BATCH_BLOCK_IDS }), {
      id: 'canvas-too-many',
    })
    return null
  }
  return { snapshot, release: store.hold() }
}

/** The writes that take the backend from `snapshot` to `cards`. */
export function writesSince(
  snapshot: ReadonlyMap<string, SceneCard>,
  cards: ReadonlyMap<string, SceneCard>,
): CanvasWrite[] {
  const writes: CanvasWrite[] = []
  for (const [id, was] of snapshot) {
    const now = cards.get(id)
    if (!now) continue
    if (!sameRect(now, was)) {
      writes.push({ blockId: id, key: CANVAS_RECT_KEY, value: formatRect(now) })
    }
    // Back to the default deletes the key.
    if (now.shape !== was.shape) {
      writes.push({ blockId: id, key: CANVAS_SHAPE_KEY, value: now.shape ?? null })
    }
    if (now.color !== was.color) {
      writes.push({ blockId: id, key: CANVAS_COLOR_KEY, value: now.color ?? null })
    }
    for (const [target, value] of now.edges ?? []) {
      if (was.edges?.get(target) !== value)
        writes.push({ blockId: id, key: edgeKey(target), value })
    }
    for (const target of was.edges?.keys() ?? []) {
      if (now.edges?.has(target) !== true) {
        writes.push({ blockId: id, key: edgeKey(target), value: null })
      }
    }
  }
  return writes
}

/** End `gesture` with the cards back where it found them, and nothing sent. */
export function cancelGesture(store: CanvasStore, gesture: Gesture): void {
  store.place(gesture.snapshot.values())
  gesture.release()
}

/** The toast each kind of gesture shows when its write is refused. */
type GestureFailed =
  | 'canvas.moveFailed'
  | 'canvas.resizeFailed'
  | 'canvas.connectFailed'
  | 'canvas.styleFailed'
  | 'canvas.connectorStyleFailed'
  | 'canvas.connectorLabelFailed'
  | 'canvas.disconnectFailed'

/** What the messages of undo and redo call each kind of gesture (`undo.op.*`). */
const UNDO_NAME: Readonly<Record<GestureFailed, string>> = {
  'canvas.moveFailed': 'moveBlock',
  'canvas.resizeFailed': 'resizeCard',
  'canvas.connectFailed': 'connectCards',
  'canvas.styleFailed': 'styleCard',
  'canvas.connectorStyleFailed': 'styleConnector',
  'canvas.connectorLabelFailed': 'labelConnector',
  'canvas.disconnectFailed': 'deleteConnector',
}

/**
 * End `gesture`, sending what it changed as one write; resolves the write's op refs, none when it
 * changed nothing, or null when the write was refused, which toasts `failed`.
 */
export async function sendGesture(
  store: CanvasStore,
  gesture: Gesture,
  failed: GestureFailed,
): Promise<OpRef[] | null> {
  const writes = writesSince(gesture.snapshot, store.cards)
  if (writes.length === 0) {
    gesture.release()
    return []
  }
  const sent = new Map(writes.map(({ blockId }) => [blockId, store.cards.get(blockId)]))
  store.writeSeq++
  try {
    return unwrap(await commands.setCanvasProperties(writes)).op_refs
  } catch (err) {
    // Only a card still holding the record this write sent goes back: one moved again since
    // holds a newer one, and keeps it.
    store.place(
      [...gesture.snapshot.values()].filter(({ id }) => store.cards.get(id) === sent.get(id)),
    )
    notify.error(t(failed, { reason: formatErrorForDisplay(err) }))
    return null
  } finally {
    gesture.release()
  }
}

/**
 * End `gesture`, sending what it changed as one write and recording it as one undo step; a
 * refused write toasts `failed`. Resolves whether a change was saved.
 */
export async function commitGesture(
  store: CanvasStore,
  pageId: string,
  gesture: Gesture,
  failed: GestureFailed,
): Promise<boolean> {
  const recorded = holdUndo(pageId)
  try {
    const refs = await sendGesture(store, gesture, failed)
    if (refs === null || refs.length === 0) return false
    useUndoStore.getState().onNewAction(pageId, refs, undefined, {
      merge: false,
      name: UNDO_NAME[failed],
    })
    return true
  } finally {
    recorded()
  }
}
