// In-page benchmark driver. Each engine registers the same small API; the
// scenarios drive it one step per animation frame and record frame intervals.

import type { Scene } from './scene'

export interface Viewport {
  x: number
  y: number
  k: number
}

export interface EngineApi {
  setViewport(v: Viewport): void
  selectIds(ids: string[]): void
  cardElement(id: string): HTMLElement | null
}

export interface FrameStats {
  frames: number
  fps: number
  p50: number
  p95: number
  p99: number
  max: number
  droppedPct: number
  longTaskMs: number | null
}

let api: EngineApi | null = null
let t0 = 0
let resolveReady: (ms: number) => void = () => {}
const ready = new Promise<number>((r) => (resolveReady = r))

export function startClock(): void {
  t0 = performance.now()
}

export function registerEngine(engineApi: EngineApi): void {
  api = engineApi
}

export function markReady(): void {
  requestAnimationFrame(() => requestAnimationFrame(() => resolveReady(performance.now() - t0)))
}

const FRAME = 1000 / 60

function summarise(deltas: number[], longTaskMs: number | null): FrameStats {
  const sorted = deltas.toSorted((a, b) => a - b)
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0
  const total = deltas.reduce((a, b) => a + b, 0)
  const expected = total / FRAME
  const dropped = deltas.reduce((a, d) => a + Math.max(0, Math.round(d / FRAME) - 1), 0)
  const r = (v: number) => Math.round(v * 10) / 10
  return {
    frames: deltas.length,
    fps: r((deltas.length / total) * 1000),
    p50: r(q(0.5)),
    p95: r(q(0.95)),
    p99: r(q(0.99)),
    max: r(sorted.at(-1) ?? 0),
    droppedPct: r((dropped / expected) * 100),
    longTaskMs,
  }
}

function run(durationMs: number, step: (p: number) => void): Promise<FrameStats> {
  let longTask = 0
  let observer: PerformanceObserver | null = null
  try {
    observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) longTask += e.duration
    })
    observer.observe({ type: 'longtask', buffered: false })
  } catch {
    observer = null
  }
  return new Promise((resolve) => {
    const deltas: number[] = []
    let start = -1
    let last = 0
    const tick = (now: number) => {
      if (start < 0) {
        start = now
      } else {
        deltas.push(now - last)
      }
      last = now
      const p = (now - start) / durationMs
      if (p >= 1) {
        observer?.disconnect()
        resolve(summarise(deltas, observer ? Math.round(longTask) : null))
        return
      }
      step(p)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

function fire(target: EventTarget, type: string, x: number, y: number): void {
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button: 0,
    buttons: type.endsWith('up') ? 0 : 1,
    view: window,
  }
  const ev = type.startsWith('pointer')
    ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true })
    : new MouseEvent(type, init)
  target.dispatchEvent(ev)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const centerOn = (wx: number, wy: number, k: number): Viewport => ({
  x: window.innerWidth / 2 - wx * k,
  y: window.innerHeight / 2 - wy * k,
  k,
})

// Both engines open here: the first group, at reading zoom.
export function homeViewport(scene: Scene): Viewport {
  const g = scene.groups[0]
  return centerOn(g ? g.x + g.w / 2 : 0, g ? g.y + g.h / 2 : 0, 1)
}

export function installBench(scene: Scene, info: Record<string, unknown>): void {
  const W = () => window.innerWidth
  const H = () => window.innerHeight
  const need = () => {
    if (!api) throw new Error('engine not registered')
    return api
  }
  const home = homeViewport(scene)
  const settle = async (v: Viewport) => {
    need().setViewport(v)
    await sleep(300)
  }

  const bench = {
    ready,
    info: () => ({
      ...info,
      domNodes: document.getElementsByTagName('*').length,
      heapMb:
        'memory' in performance
          ? Math.round(
              (performance as unknown as { memory: { usedJSHeapSize: number } }).memory
                .usedJSHeapSize / 1e5,
            ) / 10
          : null,
    }),
    // A fast pan across readable cards: what reading a big board feels like.
    async pan(ms = 3000) {
      await settle(home)
      return run(ms, (p) =>
        need().setViewport({ ...home, x: home.x - p * 3000, y: home.y - p * 1200 }),
      )
    },
    // Zoom from reading distance to the whole board and back: every card on screen.
    async zoom(ms = 3000) {
      const b = scene.bounds
      const kMin = Math.min(W() / b.w, H() / b.h) * 0.9
      await settle(centerOn(b.w / 2, b.h / 2, 1))
      return run(ms, (p) => {
        const tri = p < 0.5 ? p * 2 : 2 - p * 2
        const k = Math.exp(Math.log(1) + (Math.log(kMin) - Math.log(1)) * tri)
        need().setViewport(centerOn(b.w / 2, b.h / 2, k))
      })
    },
    // Pan with the whole board visible.
    async overviewPan(ms = 3000) {
      const b = scene.bounds
      const k = Math.min(W() / b.w, H() / b.h) * 1.4
      await settle(centerOn(b.w / 2, b.h / 2, k))
      return run(ms, (p) =>
        need().setViewport(centerOn(b.w / 2 + Math.sin(p * Math.PI * 2) * b.w * 0.15, b.h / 2, k)),
      )
    },
    // Drag one card (or a selection of `count` cards) in a circle with real events.
    async drag(ms = 3000, count = 1) {
      await settle(home)
      const ids = scene.cards.slice(0, count).map((c) => c.id)
      need().selectIds(count > 1 ? ids : [])
      await sleep(200)
      const el = need().cardElement(ids[0] as string)
      if (!el) throw new Error('card not rendered')
      const r = el.getBoundingClientRect()
      const sx = r.left + r.width / 2
      const sy = r.top + 18
      const target = document.elementFromPoint(sx, sy) ?? el
      fire(target, 'pointerdown', sx, sy)
      fire(target, 'mousedown', sx, sy)
      const stats = await run(ms, (p) => {
        const a = p * Math.PI * 4
        const x = sx + Math.sin(a) * 180
        const y = sy + (1 - Math.cos(a)) * 120
        fire(document, 'pointermove', x, y)
        fire(document, 'mousemove', x, y)
      })
      fire(document, 'pointerup', sx, sy)
      fire(document, 'mouseup', sx, sy)
      await sleep(100)
      return stats
    },
    // Centre the board at zoom k (screenshots).
    view(k: number) {
      need().setViewport(centerOn(scene.bounds.w / 2, scene.bounds.h / 2, k))
    },
    // Everything, in one call, so both browsers run the identical sequence.
    async suite(ms = 3000) {
      const mountMs = Math.round(await ready)
      const before = bench.info()
      return {
        mountMs,
        before,
        pan: await bench.pan(ms),
        zoom: await bench.zoom(ms),
        overviewPan: await bench.overviewPan(ms),
        drag1: await bench.drag(ms, 1),
        drag40: await bench.drag(ms, 40),
      }
    },
  }
  ;(window as unknown as { __bench: typeof bench }).__bench = bench
}
