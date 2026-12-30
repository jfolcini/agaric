/**
 * useCanvasGestures — what the pointer and the keys do to a canvas's cards: select them, by
 * a click or a marquee, move them, by a drag or the arrow keys, resize one, by a handle or
 * Alt+Shift and the arrow keys, connect two, by a side dot (`useConnectSession`), delete them, open
 * one for editing, by a double-click or a key, and add one, by a double-click on empty canvas or a
 * key, or connected from another, by a click on its dot, a drag from its dot onto empty canvas, or
 * Alt and an arrow key (`useNewCard`). A click on empty canvas within `CONNECTOR_REACH` screen
 * pixels of a connector, or on its label, selects that connector instead: Delete removes it, and a
 * double-click opens its label field (`EdgeLabels`). Cards and a connector are never selected
 * together, so a modified click selects either kind alone. A pointer move writes to the
 * `CanvasStore` and to the marquee's style only, so a drag frame renders the cards it moves and
 * nothing else; the write goes out when the gesture ends (`commit.ts`). A screen reader hears a
 * change of the selection, and a gesture once it is saved (`useCanvasAnnouncer`).
 *
 * A press inside the open card editor is the editor's, as its keys are (`CanvasView`), and one on
 * its card around the text leaves it open.
 *
 * A finger does the same in its own terms. A tap selects; a drag that starts on a card, a handle
 * or a dot moves, resizes or connects at once; a drag on empty canvas is the camera's pan
 * (`useCanvasController`), unless the finger was first held still for `LONG_PRESS_DELAY`, which
 * makes it a marquee. A hold on a card, let go, opens the card menu, and a second tap on a card
 * within `DOUBLE_TAP` opens its editor. While a finger is a gesture's the viewport carries
 * `data-finger`, which keeps the camera off it; a second finger gives the gesture up, since two
 * are the camera's pinch. A touch phone only views the canvas (`viewOnly`): there a finger pans
 * wherever it lands, and its tap selects a card.
 */

import { zoomTransform } from 'd3-zoom'
import type React from 'react'
import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'

import {
  beginGesture,
  cancelGesture,
  commitGesture,
  type Gesture,
} from '@/components/canvas/commit'
import {
  CONNECTOR_REACH,
  NORMALS,
  type Side,
  TOUCH_TARGET,
} from '@/components/canvas/engine/geometry'
import { nestedCounts } from '@/components/canvas/engine/scene'
import {
  disconnected,
  DOUBLE_TAP,
  DRAG_THRESHOLD,
  dragged,
  type Handle,
  HANDLES,
  NUDGE,
  NUDGE_FAR,
  rectBetween,
  resized,
  shifted,
  SNAP,
  toggled,
} from '@/components/canvas/engine/sessions'
import type { CanvasStore, EdgeEnds } from '@/components/canvas/engine/store'
import {
  type Connect,
  type ConnectSession,
  dotUnder,
  type DotPress,
  useConnectSession,
  worldAt,
} from '@/components/canvas/engine/useConnectSession'
import type { ToolbarHandle } from '@/components/canvas/SelectionToolbar'
import type { CanvasAnnouncer } from '@/components/canvas/useCanvasAnnouncer'
import type { NewCard, NewConnectedCard } from '@/components/canvas/useNewCard'
import { type TextPoint, textPointAtClick } from '@/editor/click-caret'
import { offerUndo, takeBack } from '@/hooks/undo-message'
import { pressesFocusedControl } from '@/hooks/useListKeyboardNavigation'
import { haptic } from '@/lib/haptics'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { notifyPagesRemoved } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { exceedsThreshold, LONG_PRESS_DELAY } from '@/lib/touch-press'
import { usePageBlockStoreApi } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'

/** A button or a finger held down that has not yet travelled far enough to be a drag. */
interface Press {
  pointerId: number
  x: number
  y: number
  /** The card under it, or null on empty canvas. */
  cardId: string | null
  /** The resize handle under it, of card `cardId`. */
  handle: Handle | null
  /** The connect dot under it. */
  dot: DotPress | null
  /** The connector whose label is under it. */
  label: EdgeEnds | null
  /** Shift, Ctrl or Cmd was held: the press adds to the selection. */
  additive: boolean
  /** A card's text was being edited: the press ends that, and on empty canvas does no more. */
  endsEdit: boolean
  /** A finger's, not a mouse's. */
  touch: boolean
  /** The finger stayed still for `LONG_PRESS_DELAY`. */
  held: boolean
}

/** The card editor, as the gestures use it (`useCardEditor`). */
export interface CardEditing {
  /** The card whose text is being edited, or null. */
  editingId: string | null
  /** Open the editor in card `id`, its caret at `caret` or, with none, at the end. */
  begin: (id: string, caret?: TextPoint | null) => void
  caretToEnd: () => void
  create: NewCard
  createConnected: NewConnectedCard
}

/** The connector whose label `target` is in, as `EdgeLabels` marks it, or null. */
function labelUnder(target: Element): EdgeEnds | null {
  const chip = target.closest<HTMLElement>('[data-edge-label]')
  const [source, to] = [chip?.dataset['edgeSource'], chip?.dataset['edgeTarget']]
  return source === undefined || to === undefined ? null : { source, target: to }
}

/** Whether `target` is in the open editor, as `CardView` marks it inside its card. */
export const inCardEditor = (target: EventTarget): boolean =>
  (target as Element).closest('[data-card-editor]') !== null

/** A pointer's sessions carry the press that began them; a key's end when the key comes up. */
type Session =
  | { kind: 'move'; press: Press; gesture: Gesture }
  | { kind: 'resize'; press: Press; handle: Handle; gesture: Gesture }
  | { kind: 'marquee'; press: Press; before: ReadonlySet<string> }
  | { kind: 'connect'; press: Press; connect: ConnectSession }
  | { kind: 'nudge' | 'keyResize'; gesture: Gesture }

const ARROWS: Readonly<Record<string, Side>> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'top',
  ArrowDown: 'bottom',
}

export interface CanvasGestures {
  marqueeRef: React.RefObject<HTMLDivElement | null>
  connectPreviewRef: Connect['previewRef']
  onPointerDown: (e: React.PointerEvent) => void
  onPointerMove: (e: React.PointerEvent) => void
  onPointerUp: (e: React.PointerEvent) => void
  onPointerCancel: (e: React.PointerEvent) => void
  /** As a cancel: without its pointer the gesture cannot finish. */
  onLostPointerCapture: (e: React.PointerEvent) => void
  onDoubleClick: (e: React.MouseEvent) => void
  onContextMenu: (e: React.MouseEvent) => void
  onTouchEnd: (e: React.TouchEvent) => void
  /** Whether the key was one of these gestures', and so not the camera's. */
  onKeyDown: (e: React.KeyboardEvent) => boolean
  onKeyUp: (e: React.KeyboardEvent) => void
  onBlur: () => void
  /** Send the selected cards to the Trash, or delete the selected connector, as Delete does. */
  removeSelected: () => void
}

export function useCanvasGestures(
  store: CanvasStore,
  pageId: string,
  viewportRef: React.RefObject<HTMLDivElement | null>,
  editing: CardEditing,
  announcer: CanvasAnnouncer,
  /** Open connector `edge`'s label field. */
  editLabel: (edge: EdgeEnds) => void,
  /** Open the selected cards' menu (`SelectionToolbar`). */
  openMenu: ToolbarHandle['openMenu'],
  /** On a touch phone, where a finger pans and selects cards and does no more. */
  viewOnly: boolean,
): CanvasGestures {
  const { t } = useTranslation()
  const pageStore = usePageBlockStoreApi()
  const marqueeRef = useRef<HTMLDivElement>(null)
  const press = useRef<Press | null>(null)
  const session = useRef<Session | null>(null)
  const lastPressWasTouch = useRef(false)
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastTap = useRef<{ cardId: string | null; at: number } | null>(null)
  const menuOnRelease = useRef(false)
  const connect = useConnectSession(store, pageId, viewportRef, editing.createConnected)
  useEffect(() => () => clearTimeout(hold.current), [])

  /**
   * Whether the camera pans under the finger of press `p`: anywhere on a touch phone, and on
   * empty canvas unless the finger was held still first.
   */
  const pans = (p: Press): boolean =>
    p.touch && (viewOnly || (p.cardId === null && p.dot === null && !p.held))

  /** Keep the camera off the finger that is down on `viewport`, or let it have the next one. */
  const keepFinger = (viewport: Element, kept: boolean): void => {
    viewport.toggleAttribute('data-finger', kept)
  }

  /** A finger is down: it is the gesture's where the camera does not pan, and its hold begins. */
  const fingerDown = (viewport: Element, pressed: Press): void => {
    keepFinger(viewport, !pans(pressed))
    // A handle and a dot are only dragged, a label only tapped, and a phone has no hold.
    if (viewOnly || pressed.handle !== null || pressed.dot !== null || pressed.label !== null) {
      return
    }
    hold.current = setTimeout(() => {
      pressed.held = true
      haptic('tick')
      // On empty canvas the camera began a pan as the finger landed: from here it is a marquee's.
      keepFinger(viewport, true)
      // As a drag: a card outside the selection becomes it.
      if (pressed.cardId !== null && !store.selection.has(pressed.cardId)) {
        announcer.select([pressed.cardId])
      }
    }, LONG_PRESS_DELAY)
  }

  /** The finger is up, or the camera's: its hold is off. */
  const fingerUp = (viewport: Element): void => {
    clearTimeout(hold.current)
    keepFinger(viewport, false)
  }

  /** The marquee from where `from` went down to where `e` is: drawn, and selecting what it touches. */
  const sweep = (from: Press, before: ReadonlySet<string>, e: React.PointerEvent): void => {
    const viewport = viewportRef.current
    const marquee = marqueeRef.current
    if (!viewport || !marquee) return
    const box = viewport.getBoundingClientRect()
    const local = (x: number, y: number) => ({
      x: x - box.left - viewport.clientLeft,
      y: y - box.top - viewport.clientTop,
    })
    const [a, b] = [local(from.x, from.y), local(e.clientX, e.clientY)]
    const drawn = rectBetween(a, b)
    marquee.hidden = false
    marquee.style.transform = `translate(${drawn.x}px, ${drawn.y}px)`
    marquee.style.width = `${drawn.w}px`
    marquee.style.height = `${drawn.h}px`
    const camera = zoomTransform(viewport)
    const world = ({ x, y }: { x: number; y: number }) => {
      const [wx, wy] = camera.invert([x, y])
      return { x: wx, y: wy }
    }
    const touched = store.cardsIn(rectBetween(world(a), world(b)))
    store.select(from.additive ? [...before, ...touched] : touched)
  }

  const drag = (from: Press, gesture: Gesture, e: React.PointerEvent): void => {
    const viewport = viewportRef.current
    if (!viewport || from.cardId === null) return
    const { k } = zoomTransform(viewport)
    store.place(
      dragged(gesture.snapshot, from.cardId, (e.clientX - from.x) / k, (e.clientY - from.y) / k),
    )
  }

  const stretch = (from: Press, handle: Handle, gesture: Gesture, e: React.PointerEvent): void => {
    const viewport = viewportRef.current
    const origin = from.cardId === null ? undefined : gesture.snapshot.get(from.cardId)
    if (!viewport || !origin) return
    const { k } = zoomTransform(viewport)
    const [dx, dy] = [(e.clientX - from.x) / k, (e.clientY - from.y) / k]
    store.place([resized(origin, handle, dx, dy, store.textHeight(origin.id))])
  }

  /**
   * The press has become a drag: of a connect dot, of a resize handle, of the card under it, or of
   * a marquee on empty canvas.
   */
  const begin = (from: Press): void => {
    if (from.dot !== null) {
      const connecting = connect.begin(from.dot)
      if (connecting === null) return
      session.current = { kind: 'connect', press: from, connect: connecting }
    } else if (from.handle !== null && from.cardId !== null) {
      const gesture = beginGesture(store, [from.cardId])
      if (gesture === null) return
      session.current = { kind: 'resize', press: from, handle: from.handle, gesture }
    } else if (from.cardId === null) {
      session.current = { kind: 'marquee', press: from, before: store.selection }
    } else {
      // A card dragged from outside the selection becomes the selection.
      const moving = store.selection.has(from.cardId) ? store.selection : [from.cardId]
      const gesture = beginGesture(store, moving)
      if (gesture === null) return
      store.select(moving)
      session.current = { kind: 'move', press: from, gesture }
    }
    // Captured only now: a captured pointer's click goes to the viewport, not the link under it.
    viewportRef.current?.setPointerCapture(from.pointerId)
    // Marked while the pointer drags, so what floats over the cards can step aside.
    viewportRef.current?.toggleAttribute('data-dragging', true)
  }

  const end = (commit: boolean): void => {
    const ending = session.current
    if (ending === null) return
    session.current = null
    viewportRef.current?.removeAttribute('data-dragging')
    if (ending.kind === 'marquee') {
      if (marqueeRef.current) marqueeRef.current.hidden = true
      if (commit) announcer.since({ cards: ending.before, edge: null })
      else store.select(ending.before)
    } else if (ending.kind === 'connect') {
      // A drop onto a card the source already runs to selects that connector.
      const prior = announcer.selected()
      connect.end(ending.connect, commit)
      announcer.since(prior)
    } else if (!commit) cancelGesture(store, ending.gesture)
    else {
      const resizing = ending.kind === 'resize' || ending.kind === 'keyResize'
      const [first = ''] = ending.gesture.snapshot.keys()
      const count = ending.gesture.snapshot.size
      void commitGesture(
        store,
        pageId,
        ending.gesture,
        resizing ? 'canvas.resizeFailed' : 'canvas.moveFailed',
      ).then((saved) => {
        if (saved && resizing) announcer.resized(first)
        else if (saved) announcer.moved(count)
      })
    }
  }

  /**
   * The connector within reach of screen point (`clientX`, `clientY`), or null: a finger's reach
   * is half a touch target.
   */
  const connectorAt = (clientX: number, clientY: number, touch = false): EdgeEnds | null => {
    const viewport = viewportRef.current
    if (!viewport) return null
    const reach = (touch ? TOUCH_TARGET / 2 : CONNECTOR_REACH) / zoomTransform(viewport).k
    return store.edgeAt(worldAt(viewport, clientX, clientY), reach)
  }

  const click = ({ cardId, additive, endsEdit, label, touch, x, y }: Press): void => {
    if (cardId !== null) {
      announcer.select(additive ? toggled(store.selection, cardId) : [cardId])
      return
    }
    if (endsEdit) return
    // A touch phone selects no connector: its toolbar restyles it.
    const edge = viewOnly ? null : (label ?? connectorAt(x, y, touch))
    if (edge !== null) announcer.selectEdge(edge)
    else if (!additive) announcer.select([])
  }

  const nudge = (e: React.KeyboardEvent, [dx, dy]: readonly [number, number]): void => {
    if (session.current === null) {
      const gesture = beginGesture(store, store.selection)
      if (gesture === null) return
      session.current = { kind: 'nudge', gesture }
    }
    if (session.current.kind !== 'nudge') return
    const step = e.shiftKey ? NUDGE_FAR : NUDGE
    const held = [...session.current.gesture.snapshot.keys()].flatMap(
      (id) => store.cards.get(id) ?? [],
    )
    store.place(shifted(held, dx * step, dy * step))
  }

  /** Right and Down grow the one selected card by a grid step, Left and Up shrink it. */
  const resizeBy = ([dx, dy]: readonly [number, number]): void => {
    if (session.current === null) {
      const gesture = beginGesture(store, store.selection)
      if (gesture === null) return
      session.current = { kind: 'keyResize', gesture }
    }
    if (session.current.kind !== 'keyResize') return
    const [id] = session.current.gesture.snapshot.keys()
    const card = id === undefined ? undefined : store.cards.get(id)
    if (!card) return
    const handle = dx === 0 ? 's' : 'e'
    store.place([resized(card, handle, dx * SNAP, dy * SNAP, store.textHeight(card.id))])
  }

  const removeEdge = (edge: EdgeEnds): void => {
    const card = store.cards.get(edge.source)
    const gesture = card ? beginGesture(store, [edge.source]) : null
    if (!card || gesture === null) return
    store.select([])
    store.place([disconnected(card, edge.target)])
    void commitGesture(store, pageId, gesture, 'canvas.disconnectFailed').then((saved) => {
      if (saved) announcer.connectorDeleted(edge)
    })
  }

  const removeSelected = (): void => {
    if (store.selectedEdge !== null) {
      removeEdge(store.selectedEdge)
      return
    }
    const ids = store.order.filter((id) => store.selection.has(id))
    const spaceId = useSpaceStore.getState().currentSpaceId
    const nested = nestedCounts(pageId, pageStore.getState().blocks)
    void pageStore
      .getState()
      .removeMany(ids)
      .then(({ failed, affectedPageIds, opRefs }) => {
        // A page nested under a deleted card went with it: the `[[` picker hears of it only here.
        notifyPagesRemoved([], spaceId, affectedPageIds)
        if (failed.length < ids.length) announcer.deleted(ids.length - failed.length)
        const gone = ids.filter((id) => !failed.includes(id))
        const under = gone.reduce((count, id) => count + (nested.get(id) ?? 0), 0)
        // The board shows only the cards go.
        if (under > 0) {
          const message = t('canvas.nestedDeleted', { count: under })
          offerUndo(message, opRefs, () => void takeBack([pageId], opRefs), { kind: 'success' })
        }
        if (failed.length === 0) return
        notify.error(
          t('blockTree.deleteFailedMessage', {
            failCount: failed.length,
            totalCount: ids.length,
          }),
        )
      })
  }

  /** Open card `id`'s editor, its caret where the press on `target` landed. */
  const editAt = (id: string, target: Element, at: { clientX: number; clientY: number }): void =>
    editing.begin(id, textPointIn(id, target, at))

  /** The place in card `id`'s text under a click at `at` on `target`, or null beside its text. */
  const textPointIn = (
    id: string,
    target: Element,
    at: { clientX: number; clientY: number },
  ): TextPoint | null => {
    const root = target.closest('.block-static')
    const content = pageStore.getState().blocksById.get(id)?.content ?? ''
    return root && textPointAtClick(root, content, at.clientX, at.clientY)
  }

  /**
   * The card whose editor the tap of `pressed`, at time `at`, opens: its own, when a finger tapped
   * it within `DOUBLE_TAP` before, or else null. A tablet finger's tap is remembered for the one
   * after it.
   */
  const secondTap = ({ touch, cardId }: Press, at: number): string | null => {
    const prior = lastTap.current
    lastTap.current = !touch || viewOnly ? null : { cardId, at }
    return prior?.cardId === cardId && at - prior.at <= DOUBLE_TAP ? cardId : null
  }

  /** Give up what the pointer began, sending nothing. */
  const drop = ({ currentTarget }: React.PointerEvent): void => {
    press.current = null
    fingerUp(currentTarget)
    if (session.current !== null && 'press' in session.current) end(false)
  }

  /** An arrow key moves the selection; with Alt, on one card, it resizes it or adds a card. */
  const arrowKey = (e: React.KeyboardEvent): boolean => {
    const side = e.ctrlKey || e.metaKey ? undefined : ARROWS[e.key]
    if (side === undefined) return false
    const arrow = [NORMALS[side].x, NORMALS[side].y] as const
    const [only] = store.selection
    if (!e.altKey) nudge(e, arrow)
    else if (store.selection.size > 1 || only === undefined) return false
    else if (e.shiftKey) resizeBy(arrow)
    // One card each press: a held key adds no more.
    else if (session.current === null && !e.repeat) editing.createConnected(only, side)
    return true
  }

  const ownsKey = (e: React.KeyboardEvent): boolean => {
    if (matchesShortcutBinding(e, 'canvasClearSelection')) {
      if (session.current !== null) end(false)
      else if (store.selection.size > 0 || store.selectedEdge !== null) announcer.select([])
      else return false
      return true
    }
    if (matchesShortcutBinding(e, 'canvasSelectAll')) {
      announcer.select(store.order)
      return true
    }
    if (session.current === null && matchesShortcutBinding(e, 'canvasDelete')) {
      if (store.selection.size === 0 && store.selectedEdge === null) return false
      removeSelected()
      return true
    }
    if (session.current === null && matchesShortcutBinding(e, 'canvasNewCard')) {
      editing.create()
      return true
    }
    if (store.selection.size === 0) return false
    if (matchesShortcutBinding(e, 'canvasEditCard')) {
      const [only] = store.selection
      if (store.selection.size > 1 || only === undefined || session.current !== null) return false
      // Enter on a link or a button in a card presses it.
      if (pressesFocusedControl(e.nativeEvent, viewportRef.current)) return false
      editing.begin(only)
      return true
    }
    return arrowKey(e)
  }

  return {
    marqueeRef,
    connectPreviewRef: connect.previewRef,
    onPointerDown: (e) => {
      const touch = e.pointerType === 'touch'
      lastPressWasTouch.current = touch
      // A second finger makes two, the camera's pinch: what the first began is given up.
      if (touch && !e.isPrimary) {
        drop(e)
        return
      }
      // The middle button and a Space-drag are the camera's.
      if (e.button !== 0) return
      if (viewportRef.current?.hasAttribute('data-pan') === true) return
      // A press in a dialog a card opened bubbles here through React, though not through the DOM.
      if (!e.currentTarget.contains(e.target as Node)) return
      // In the open editor it places the caret or selects text.
      if (inCardEditor(e.target)) return
      const target = e.target as Element
      const name = target.closest<HTMLElement>('[data-handle]')?.dataset['handle']
      // Handles show only on a single selected card.
      const handle = HANDLES.find((h) => h === name) ?? null
      const [selected = null] = store.selection
      const cardId =
        handle === null
          ? (target.closest<HTMLElement>('[data-card-id]')?.dataset['cardId'] ?? null)
          : selected
      // Around the text of the card being edited it is still that card's: the editor keeps the
      // focus the browser would take from it.
      if (handle === null && cardId !== null && cardId === editing.editingId) {
        e.preventDefault()
        editing.caretToEnd()
        return
      }
      end(true)
      press.current = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        cardId,
        handle,
        dot: dotUnder(target),
        label: labelUnder(target),
        additive: e.shiftKey || e.ctrlKey || e.metaKey,
        endsEdit: editing.editingId !== null,
        touch,
        held: false,
      }
      if (touch) fingerDown(e.currentTarget, press.current)
    },
    onPointerMove: (e) => {
      const pressed = press.current
      if (session.current === null && pressed?.pointerId === e.pointerId) {
        if (e.buttons === 0) {
          // The button came up where the viewport did not hear it.
          press.current = null
          return
        }
        const [dx, dy] = [e.clientX - pressed.x, e.clientY - pressed.y]
        // A finger drifts as the outline's does before its press is a drag (`touch-press.ts`).
        const travelled = pressed.touch
          ? exceedsThreshold(dx, dy)
          : Math.hypot(dx, dy) > DRAG_THRESHOLD
        if (!travelled) return
        press.current = null
        clearTimeout(hold.current)
        if (!pans(pressed)) begin(pressed)
      }
      const moving = session.current
      if (moving === null || !('press' in moving) || moving.press.pointerId !== e.pointerId) {
        return
      }
      if (moving.kind === 'move') drag(moving.press, moving.gesture, e)
      else if (moving.kind === 'resize') stretch(moving.press, moving.handle, moving.gesture, e)
      else if (moving.kind === 'connect') connect.move(moving.connect, e)
      else sweep(moving.press, moving.before, e)
    },
    onPointerUp: (e) => {
      const pressed = press.current
      press.current = null
      fingerUp(e.currentTarget)
      if (session.current !== null) {
        if ('press' in session.current) end(true)
        return
      }
      if (pressed?.pointerId !== e.pointerId) return
      // A click on a connect dot adds a card on that side, connected from the dot's card.
      if (pressed.dot !== null) editing.createConnected(pressed.dot.cardId, pressed.dot.side)
      else if (pressed.held) {
        // The hold selected the card.
        if (pressed.cardId !== null) {
          openMenu()
          menuOnRelease.current = true
        }
      } else {
        const tapped = secondTap(pressed, performance.now())
        if (tapped === null) click(pressed)
        else editAt(tapped, e.target as Element, e)
      }
    },
    onPointerCancel: drop,
    onLostPointerCapture: (e) => {
      // A finger is captured by what it lands on, which loses it to the viewport as a drag begins.
      if (e.target === e.currentTarget) drop(e)
    },
    onContextMenu: (e) => {
      if (viewOnly) return
      // Android sends its own long-press menu as the hold lands (`use-block-touch-long-press.ts`),
      // over the card menu a tablet finger's hold opens.
      if (press.current?.touch === true) {
        e.preventDefault()
        return
      }
      const target = e.target as Element
      const cardId = target.closest<HTMLElement>('[data-card-id]')?.dataset['cardId']
      // The open editor keeps the webview's own menu, with its Paste.
      if (inCardEditor(target)) return
      if (cardId === undefined) {
        // A connector has no menu: the click selects it, which shows its toolbar.
        const onCanvas = target === viewportRef.current
        const edge = labelUnder(target) ?? (onCanvas ? connectorAt(e.clientX, e.clientY) : null)
        if (edge !== null) announcer.selectEdge(edge)
        return
      }
      e.preventDefault()
      // A Mac's Ctrl+click is a press too, whose release would take the card out of the selection.
      press.current = null
      const caret = textPointIn(cardId, target, e)
      // The menu is the toolbar's, which shows only once a card is selected.
      if (!store.selection.has(cardId)) flushSync(() => announcer.select([cardId]))
      openMenu(caret, e)
    },
    onTouchEnd: (e) => {
      // A release the browser takes for a tap is followed by mouse events, whose `mousedown` takes
      // the focus from the menu this release opened, closing it. A tap keeps its click.
      if (menuOnRelease.current) e.preventDefault()
      menuOnRelease.current = false
    },
    onDoubleClick: (e) => {
      // A finger's double tap is read from its taps (`onPointerUp`): the double-click a browser
      // sends after them is not another.
      if (lastPressWasTouch.current || !e.currentTarget.contains(e.target as Node)) return
      const target = e.target as Element
      // Empty canvas is the viewport itself: a card, a handle, a dot or a label lies over it.
      const viewport = viewportRef.current
      const label = labelUnder(target)
      if (label !== null) {
        editLabel(label)
        return
      }
      if (viewport !== null && target === viewport) {
        // On a connector it is the connector's, which its first click selected.
        const edge = connectorAt(e.clientX, e.clientY)
        if (edge !== null) editLabel(edge)
        else editing.create(worldAt(viewport, e.clientX, e.clientY))
        return
      }
      const id = target.closest<HTMLElement>('[data-card-id]')?.dataset['cardId']
      // In the card being edited it selects a word, or does nothing.
      if (id !== undefined && id !== editing.editingId) editAt(id, target, e)
    },
    onKeyDown: (e) => {
      if (!ownsKey(e)) return false
      e.preventDefault()
      // The app's own listeners sit at the document and the window: this key was the canvas's.
      e.stopPropagation()
      return true
    },
    onKeyUp: (e) => {
      if (ARROWS[e.key] && session.current !== null && !('press' in session.current)) end(true)
    },
    onBlur: () => {
      if (session.current !== null && !('press' in session.current)) end(true)
    },
    removeSelected,
  }
}
