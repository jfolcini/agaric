import type { ZoomTransform } from 'd3-zoom'
import { useEffect, useRef, type PointerEvent, type RefObject } from 'react'

import type { CanvasStore } from './store'

const W = 200
const H = 150

// The board drawn once to an offscreen canvas; each viewport change only
// blits it and strokes the view rectangle.
export function Minimap(props: {
  store: CanvasStore
  transform: RefObject<ZoomTransform>
  onViewport: (fn: () => void) => () => void
  panTo: (x: number, y: number) => void
}) {
  const { store, transform, onViewport, panTo } = props
  const ref = useRef<HTMLCanvasElement>(null)
  const map = useRef({ x: 0, y: 0, s: 1 })

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = W * dpr
    canvas.height = H * dpr
    const board = document.createElement('canvas')
    board.width = canvas.width
    board.height = canvas.height
    const css = getComputedStyle(canvas)
    const color = (v: string) => css.getPropertyValue(v).trim()
    let frame = 0
    let dirty = true

    const drawBoard = () => {
      const rs = [...store.groups.values(), ...store.cards.values()]
      if (rs.length === 0) return
      const x0 = Math.min(...rs.map((r) => r.x))
      const y0 = Math.min(...rs.map((r) => r.y))
      const x1 = Math.max(...rs.map((r) => r.x + r.w))
      const y1 = Math.max(...rs.map((r) => r.y + r.h))
      const s = Math.min(W / (x1 - x0), H / (y1 - y0)) * 0.92
      map.current = { x: x0 - (W / s - (x1 - x0)) / 2, y: y0 - (H / s - (y1 - y0)) / 2, s }
      const b = board.getContext('2d')
      if (!b) return
      b.setTransform(dpr * s, 0, 0, dpr * s, -map.current.x * s * dpr, -map.current.y * s * dpr)
      b.clearRect(map.current.x, map.current.y, W / s, H / s)
      b.fillStyle = color('--border')
      for (const g of store.groups.values()) b.fillRect(g.x, g.y, g.w, g.h)
      b.fillStyle = color('--muted-foreground')
      for (const c of store.cards.values()) b.fillRect(c.x, c.y, c.w, c.h)
    }

    const draw = () => {
      frame = 0
      if (dirty) {
        dirty = false
        drawBoard()
      }
      const { x, y, s } = map.current
      const t = transform.current
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(board, 0, 0)
      ctx.setTransform(dpr * s, 0, 0, dpr * s, -x * s * dpr, -y * s * dpr)
      ctx.strokeStyle = color('--ring')
      ctx.lineWidth = 1.5 / s
      ctx.strokeRect(-t.x / t.k, -t.y / t.k, window.innerWidth / t.k, window.innerHeight / t.k)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw)
    }
    schedule()
    const offViewport = onViewport(schedule)
    const unsubscribe = store.subscribe('geometry', () => {
      dirty = true
      schedule()
    })
    return () => {
      unsubscribe()
      cancelAnimationFrame(frame)
      offViewport()
    }
  }, [store, transform, onViewport])

  const onPointer = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.buttons !== 1) return
    e.stopPropagation()
    const r = e.currentTarget.getBoundingClientRect()
    const { x, y, s } = map.current
    panTo(x + (e.clientX - r.left) / s, y + (e.clientY - r.top) / s)
  }

  return (
    <canvas
      ref={ref}
      className="cv-minimap"
      style={{ width: W, height: H }}
      onPointerDown={onPointer}
      onPointerMove={onPointer}
      aria-label="Minimap"
    />
  )
}
