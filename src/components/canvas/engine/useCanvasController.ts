/**
 * useCanvasController — a canvas view's camera: d3-zoom on the viewport, the transform
 * written straight to the world element's style, so a pan or zoom frame renders nothing in React.
 * Once a frame at most it hands the camera to the store, whose visible set and tier move React
 * only when they change.
 *
 * The wheel pans; Ctrl + wheel, which is also a trackpad pinch, zooms at the pointer; a middle
 * drag, a drag with Space held, or a finger pans, a flick gliding on (`glideAfterFlick`), and two
 * fingers pinch. A finger a card gesture has is not the camera's: the viewport carries
 * `data-finger` while it is down (`useCanvasGestures`). The keys act while the viewport has focus.
 *
 * A canvas opens fitted, or, on a phone where that is too small to read, at its first card. Come
 * back to in the same session, it opens where it was left, with what was selected.
 */

import { select } from 'd3-selection'
import {
  type D3ZoomEvent,
  zoom,
  type ZoomBehavior,
  zoomIdentity,
  type ZoomTransform,
  zoomTransform,
} from 'd3-zoom'
import type React from 'react'
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { cardsInReadingOrder } from '@/components/canvas/engine/reading-order'
import { SNAP } from '@/components/canvas/engine/sessions'
import { type CanvasStore, type EdgeEnds, FAR_ZOOM } from '@/components/canvas/engine/store'
import type { ZoomControlsTarget } from '@/components/rendering/ZoomControls'
import { getActiveEditor } from '@/editor/active-editor'
import {
  fitTransform,
  reducedMotionDuration,
  ZOOM_BUTTON_DURATION_MS,
  ZOOM_FIT_DURATION_MS,
  ZOOM_STEP,
  wheelStep,
} from '@/lib/graph-sim-helpers'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { glideAfterFlick } from '@/lib/pan-glide'
import { pinnedToolbarCover } from '@/lib/toolbar-cover'

const MAX_ZOOM = 4
/** How far out the zoom goes when the whole board already fits at a larger scale. */
const MIN_ZOOM = 0.1
/** World pixels between the background's dots: one on every second line of the snap grid. */
const DOT_PITCH = 2 * SNAP
/** Screen pixels kept between a card brought into view and the viewport's edge. */
const REVEAL_MARGIN = 16

/** How a canvas was left. */
interface LeftView {
  /** The world point in the viewport's middle and the zoom; null for the view it opened with. */
  camera: { x: number; y: number; k: number } | null
  cards: ReadonlySet<string>
  edge: EdgeEnds | null
}

/** By page, how each canvas opened in this session was left. */
const leftViews = new Map<string, LeftView>()

/** How far a span from `lo` to `hi` moves to show within `size`: its start, if it cannot all fit. */
const intoView = (lo: number, hi: number, size: number): number =>
  lo < REVEAL_MARGIN || hi - lo > size - 2 * REVEAL_MARGIN
    ? REVEAL_MARGIN - lo
    : Math.min(0, size - REVEAL_MARGIN - hi)

export interface CanvasController {
  viewportRef: React.RefObject<HTMLDivElement | null>
  worldRef: React.RefObject<HTMLDivElement | null>
  /** The on-screen cluster's view of the camera; its state moves once per gesture, not per frame. */
  zoomControls: ZoomControlsTarget
  /** The ids of the cards to mount, in paint order. */
  visible: readonly string[]
  /** Whether cards are drawn titles-only. */
  far: boolean
  /** A card's text box's ref: reports the height the text needs to the store while mounted. */
  measure: React.RefCallback<HTMLElement>
  /** Pan card `id` into view, at 100 % if cards are drawn titles-only. */
  reveal: (id: string) => void
  /** Put card `id` at the viewport's middle, at 100 % if cards are drawn titles-only. */
  centre: (id: string) => void
  /** Pan by (`dx`, `dy`) screen pixels, at once. */
  panBy: (dx: number, dy: number) => void
  /** Pan the card being edited into view, or its caret in a card taller than the room there is. */
  followCaret: () => void
  onKeyDown: (e: React.KeyboardEvent) => void
  onKeyUp: (e: React.KeyboardEvent) => void
  onBlur: () => void
}

interface Camera {
  /** Step the zoom in (`1`) or out (`-1`). */
  step: (direction: 1 | -1) => void
  zoomTo: (k: number) => void
  fit: () => void
  reveal: (id: string) => void
  centre: (id: string) => void
  panBy: (dx: number, dy: number) => void
  followCaret: () => void
  /** The text of cards was measured, of the card being `edited` among them or not. */
  measured: (edited: boolean) => void
}

export function useCanvasController(
  store: CanvasStore,
  pageId: string,
  /** On a touch phone, which opens a wide board at its first card. */
  phone: boolean,
): CanvasController {
  const viewportRef = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  const camera = useRef<Camera | null>(null)
  const spaceHeld = useRef(false)
  const [scale, setScale] = useState({ k: 1, min: MIN_ZOOM })
  const [visible, setVisible] = useState(store.visible)
  const [far, setFar] = useState(store.far)
  const isPhone = useEffectEvent(() => phone)
  // One observer for every card.
  // oxlint-disable-next-line react/refs -- the camera is read when the browser measures, not in render
  const [measure] = useState(() => {
    const heights = new ResizeObserver((entries) => {
      store.setMeasuredHeights(
        entries.flatMap(({ target }) => {
          const card = target.closest<HTMLElement>('[data-card-id]')
          if (card === null) return []
          // The text box: what the card's shape must hold, whatever its rect says.
          return [[card.dataset['cardId'] ?? '', (target as HTMLElement).offsetHeight] as const]
        }),
      )
      camera.current?.measured(entries.some(({ target }) => target.closest('[data-editing]')))
    })
    return (box: HTMLElement | null) => {
      // React passes null only to a ref that returns no cleanup; the type still allows it.
      if (box === null) return undefined
      heights.observe(box)
      return () => heights.unobserve(box)
    }
  })

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const world = worldRef.current
    if (!viewport || !world) return
    const selection = select(viewport)
    // Subscribed here, before the opening fit below, so the first paint already holds its cards.
    const unwatch = [
      store.subscribe('visible', () => setVisible(store.visible)),
      store.subscribe('far', () => setFar(store.far)),
    ]
    const setZoomVar = (k: number): void => world.style.setProperty('--canvas-zoom', String(k))
    let frame = 0
    const cull = (): void => {
      cancelAnimationFrame(frame)
      frame = 0
      const t = zoomTransform(viewport)
      store.setCamera(t, viewport.clientWidth, viewport.clientHeight)
      // Every frame only for titles, whose size follows it. Cards' edges read it too, but writing
      // it per frame would restyle every card: they take it once the camera stops (`end`).
      if (store.far) setZoomVar(t.k)
    }

    const behavior: ZoomBehavior<HTMLDivElement, unknown> = zoom<HTMLDivElement, unknown>()
      .filter((e: Event) => {
        if (e.type === 'wheel') return (e as WheelEvent).ctrlKey
        // A finger pans wherever it lands, unless a gesture has it.
        if (e.type.startsWith('touch')) return !viewport.hasAttribute('data-finger')
        const { button } = e as MouseEvent
        return button === 1 || (button === 0 && spaceHeld.current)
      })
      .wheelDelta(wheelStep)
      .on('zoom', ({ transform: t }: { transform: ZoomTransform }) => {
        world.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.k})`
        const tile = DOT_PITCH * t.k
        // A dot is drawn at its tile's centre: half a tile back puts one on the world's origin.
        viewport.style.backgroundPosition = `${t.x - tile / 2}px ${t.y - tile / 2}px`
        viewport.style.backgroundSize = `${tile}px ${tile}px`
        // Synchronous, so the cards a zoom out brings in are drawn in the frame it lands in.
        if (frame === 0) frame = requestAnimationFrame(() => flushSync(cull))
      })
      // Marked while the camera moves, so what is drawn at a fixed screen size can step aside.
      .on('start', ({ sourceEvent }: D3ZoomEvent<HTMLDivElement, unknown>) => {
        viewport.toggleAttribute('data-moving', true)
        if (sourceEvent?.type === 'mousedown') viewport.toggleAttribute('data-grabbing', true)
      })
      .on('end', ({ sourceEvent }: D3ZoomEvent<HTMLDivElement, unknown>) => {
        viewport.removeAttribute('data-moving')
        // A drag at the edge pans too, and holds its card on.
        if (sourceEvent?.type === 'mouseup') viewport.removeAttribute('data-grabbing')
        setZoomVar(zoomTransform(viewport).k)
        syncScale()
      })
    // Its first frame is still to come: marked here, nothing shows for the moment in between.
    glideAfterFlick(behavior, () => viewport.toggleAttribute('data-moving', true))
    // A press stops a glide, on a card too, whose finger d3-zoom's filter keeps from it.
    const onPress = (e: PointerEvent): void => {
      if (!e.isPrimary) return
      selection.interrupt()
      viewport.removeAttribute('data-moving')
    }
    viewport.addEventListener('pointerdown', onPress, { capture: true })
    // d3-zoom asks its filter only as a finger lands. One a gesture takes later, by a hold on
    // empty canvas, was panning by then: its moves stop here, before d3-zoom hears them.
    const onTouchMove = (e: TouchEvent): void => {
      if (viewport.hasAttribute('data-finger')) e.stopImmediatePropagation()
    }
    viewport.addEventListener('touchmove', onTouchMove, { capture: true })
    // A double-click is not a zoom here: on a card it opens the editor, and on empty canvas it
    // adds a card (`useCanvasGestures`).
    selection.call(behavior).on('dblclick.zoom', null)

    function syncScale(): void {
      const k = zoomTransform(viewport as HTMLDivElement).k
      const min = behavior.scaleExtent()[0]
      setScale((held) => (held.k === k && held.min === min ? held : { k, min }))
    }

    /** The camera that shows every card, or null with no card or no room to show one in. */
    function overview(): ZoomTransform | null {
      const bounds = store.bounds()
      const { clientWidth, clientHeight } = viewport as HTMLDivElement
      if (bounds === null || clientWidth === 0 || clientHeight === 0) return null
      const fit = fitTransform(
        [
          { x: bounds.x, y: bounds.y },
          { x: bounds.x + bounds.w, y: bounds.y + bounds.h },
        ],
        clientWidth,
        clientHeight,
      )
      // A board smaller than the viewport is shown at 100 %, centred, never enlarged.
      return fit.k <= 1
        ? fit
        : zoomIdentity.translate(
            clientWidth / 2 - (bounds.x + bounds.w / 2),
            clientHeight / 2 - (bounds.y + bounds.h / 2),
          )
    }

    /** The zoom reaches out to the whole board, however large it has grown. */
    function refreshExtent(): ZoomTransform | null {
      const fit = overview()
      behavior.scaleExtent([Math.min(MIN_ZOOM, fit?.k ?? MIN_ZOOM), MAX_ZOOM])
      syncScale()
      return fit
    }

    /** World point (`x`, `y`) in the viewport's middle, at zoom `k`. */
    const centredAt = (x: number, y: number, k: number): ZoomTransform =>
      zoomIdentity
        .translate(viewport.clientWidth / 2 - k * x, viewport.clientHeight / 2 - k * y)
        .scale(k)
    /** The whole board, or, where a phone would draw it too small to read, its first card. */
    const openingView = (): ZoomTransform | null => {
      const fit = overview()
      const [first] = cardsInReadingOrder(store)
      const card = first === undefined ? null : store.drawnRect(first)
      if (fit === null || card === null || fit.k >= FAR_ZOOM || !isPhone()) return fit
      return zoomIdentity.translate(REVEAL_MARGIN - card.x, REVEAL_MARGIN - card.y)
    }
    /** The canvas as it was left in this session, unless no card would show there any more. */
    const comeBack = (): ZoomTransform | null => {
      const at = leftViews.get(pageId)?.camera
      if (!at) return null
      const [w, h] = [viewport.clientWidth / at.k, viewport.clientHeight / at.k]
      const seen = store.cardsIn({ x: at.x - w / 2, y: at.y - h / 2, w, h })
      return seen.length === 0 ? null : centredAt(at.x, at.y, at.k)
    }
    const moving = (ms: number) => selection.transition().duration(reducedMotionDuration(ms))
    // At once, as the opening fit: a navigation lands on its card with nothing to sit through.
    const centre = (id: string): void => {
      const card = store.drawnRect(id)
      if (card === null) return
      const k = store.far ? 1 : zoomTransform(viewport).k
      behavior.transform(selection, centredAt(card.x + card.w / 2, card.y + card.h / 2, k))
    }
    const panBy = (dx: number, dy: number): void => {
      const { k } = zoomTransform(viewport)
      behavior.translateBy(selection, dx / k, dy / k)
    }
    /** The viewport's room above the toolbar that touch pins over the screen's foot. */
    const roomHeight = (): number => {
      const { bottom } = viewport.getBoundingClientRect()
      return viewport.clientHeight - Math.max(0, pinnedToolbarCover() - (innerHeight - bottom))
    }
    /** Pan `box`, in the viewport's pixels, into view. */
    const panInto = (box: DOMRect): void => {
      panBy(
        intoView(box.left, box.right, viewport.clientWidth),
        intoView(box.top, box.bottom, roomHeight()),
      )
    }
    /** Card `id` as drawn, in the viewport's pixels. */
    const onScreen = (id: string): DOMRect | null => {
      const card = store.drawnRect(id)
      const { k, x, y } = zoomTransform(viewport)
      return card && new DOMRect(x + card.x * k, y + card.y * k, card.w * k, card.h * k)
    }
    /**
     * The card being edited stays in sight as its text is typed and grows, and as a tablet's
     * keyboard lowers the viewport's foot over it, or the caret does in a card taller than the room
     * there is.
     */
    const followCaret = (): void => {
      const id = viewport.querySelector<HTMLElement>('[data-editing]')?.dataset['cardId']
      const card = id === undefined ? null : onScreen(id)
      if (card === null) return
      const editor = getActiveEditor()?.view
      if (card.height <= roomHeight() || !editor || !viewport.contains(editor.dom)) {
        panInto(card)
        return
      }
      const caret = editor.coordsAtPos(editor.state.selection.head)
      const { left, top } = viewport.getBoundingClientRect()
      panInto(new DOMRect(caret.left - left, caret.top - top, 0, caret.bottom - caret.top))
    }
    camera.current = {
      step: (direction) =>
        behavior.scaleBy(
          moving(ZOOM_BUTTON_DURATION_MS),
          direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP,
        ),
      zoomTo: (k) => behavior.scaleTo(moving(ZOOM_BUTTON_DURATION_MS), k),
      fit: () => {
        const fit = refreshExtent()
        if (fit === null) return
        behavior.transform(moving(ZOOM_FIT_DURATION_MS), fit)
        untouched = fit
      },
      // At once, not in a transition: the editor opens in the card where it lands.
      reveal: (id) => {
        const card = onScreen(id)
        if (card === null) return
        if (store.far) {
          centre(id)
          return
        }
        panInto(card)
      },
      centre,
      panBy,
      followCaret,
      measured: (edited) => {
        // The opening fit knew only the cards' rects: text that runs past them is taken in now.
        const fit = zoomTransform(viewport) === opened ? openingView() : null
        opened = null
        if (fit) {
          behavior.transform(selection, fit)
          untouched = fit
        }
        if (edited) followCaret()
      },
    }

    // With no animation to sit through; `CanvasView` then centres a navigation's target card.
    refreshExtent()
    const left = leftViews.get(pageId)
    const back = comeBack()
    const opening = back ?? openingView()
    if (opening) behavior.transform(selection, opening)
    if (left?.edge) store.selectEdge(left.edge)
    else if (left) store.select(left.cards)
    /** The camera as the board opened, until its cards' text is first measured. */
    let opened: ZoomTransform | null = back === null ? zoomTransform(viewport) : null
    /** The camera while nobody has moved it: such a board is fitted anew when come back to. */
    let untouched = opened
    cull()
    const resizes = new ResizeObserver(() => {
      cull()
      followCaret()
    })
    resizes.observe(viewport)

    // d3-zoom takes the wheel only with Ctrl held; without it the wheel pans.
    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey) return
      e.preventDefault()
      // Not every webview turns Shift and the wheel sideways itself.
      const sideways = e.shiftKey && e.deltaX === 0
      panBy(-(sideways ? e.deltaY : e.deltaX), sideways ? 0 : -e.deltaY)
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    const unsubscribe = store.subscribe('scene', refreshExtent)
    return () => {
      const t = zoomTransform(viewport)
      const [x, y] = t.invert([viewport.clientWidth / 2, viewport.clientHeight / 2])
      leftViews.set(pageId, {
        camera: t === untouched ? null : { x, y, k: t.k },
        cards: store.selection,
        edge: store.selectedEdge,
      })
      viewport.removeEventListener('wheel', onWheel)
      viewport.removeEventListener('pointerdown', onPress, { capture: true })
      viewport.removeEventListener('touchmove', onTouchMove, { capture: true })
      unsubscribe()
      for (const off of unwatch) off()
      resizes.disconnect()
      cancelAnimationFrame(frame)
      selection.interrupt().on('.zoom', null)
      camera.current = null
    }
  }, [store, pageId])

  const holdSpace = (held: boolean): void => {
    spaceHeld.current = held
    viewportRef.current?.toggleAttribute('data-pan', held)
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === ' ') holdSpace(true)
    else if (matchesShortcutBinding(e, 'graphZoomIn')) camera.current?.step(1)
    else if (matchesShortcutBinding(e, 'graphZoomOut')) camera.current?.step(-1)
    else if (matchesShortcutBinding(e, 'canvasActualSize')) camera.current?.zoomTo(1)
    else if (matchesShortcutBinding(e, 'canvasFit')) camera.current?.fit()
    else return
    e.preventDefault()
  }

  return {
    viewportRef,
    worldRef,
    zoomControls: {
      zoom: scale.k,
      // Fit is always on offer: a pan leaves the fitted view without changing the scale.
      zoomed: true,
      canZoomIn: scale.k < MAX_ZOOM,
      canZoomOut: scale.k > scale.min,
      // `ZoomControls` steps a `useZoomPan` scale by a quarter; here only the direction counts.
      zoomBy: (delta) => camera.current?.step(delta > 0 ? 1 : -1),
      zoomTo: (k) => camera.current?.zoomTo(k),
      resetZoom: () => camera.current?.fit(),
    },
    visible,
    far,
    measure,
    reveal: (id) => camera.current?.reveal(id),
    centre: (id) => camera.current?.centre(id),
    panBy: (dx, dy) => camera.current?.panBy(dx, dy),
    followCaret: () => camera.current?.followCaret(),
    onKeyDown,
    onKeyUp: (e) => {
      if (e.key === ' ') holdSpace(false)
    },
    onBlur: () => holdSpace(false),
  }
}
