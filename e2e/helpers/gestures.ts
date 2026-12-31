import { expect, type Locator, type Page } from '@playwright/test'

// ---------------------------------------------------------------------------
// dnd-kit drag helpers — split by sensor.
//
// The product picks its @dnd-kit sensor by pointer coarseness
// (`src/components/layout/reorder-dnd.ts`):
//
//   - FINE pointer (mouse / desktop): a PointerSensor with `{ distance: 8 }` on
//     the gutter grip — the drag activates as soon as the pointer travels 8 px,
//     with no time delay, so the desktop helper burns no artificial hold.
//   - COARSE pointer (touch): a TouchSensor with `{ delay: 400, tolerance: 5 }`
//     on the WHOLE block row — hold still past 400 ms, then move. It listens to
//     touch events, not the pointer stream, so the touch helper dispatches real
//     touches through Chromium's own input pipeline (CDP `Input.dispatchTouchEvent`,
//     see `withTouch` below), never `page.mouse`.
// ---------------------------------------------------------------------------

interface PointerDragOptions {
  /** Final horizontal pixel delta from source X (indent/dedent projection). */
  offsetX?: number
}

/**
 * Shared pointer-drag primitive backing the desktop helpers.
 *
 * Sequence: move to source center → pointerdown → step vertically to the
 * target row → (optional) step horizontally for the indent/dedent offset →
 * a rendered frame → pointerup.
 */
async function performPointerDrag(
  page: Page,
  source: Locator,
  target: Locator,
  { offsetX = 0 }: PointerDragOptions = {},
): Promise<void> {
  const sourceBox = await source.boundingBox()
  const targetBox = await target.boundingBox()
  if (!sourceBox || !targetBox)
    throw new Error('Could not get bounding boxes for drag source/target')

  const sx = sourceBox.x + sourceBox.width / 2
  const sy = sourceBox.y + sourceBox.height / 2
  const ty = targetBox.y + targetBox.height / 2

  await page.mouse.move(sx, sy)
  await page.mouse.down()

  const steps = 20
  // Phase 1 — vertical travel to the target row (no horizontal drift so the
  // projected depth stays put until we deliberately push sideways).
  for (let i = 1; i <= steps; i++) {
    const y = sy + (ty - sy) * (i / steps)
    await page.mouse.move(sx, y)
  }

  // Phase 2 — horizontal offset for indent/dedent projection (skipped at 0).
  if (offsetX !== 0) {
    for (let i = 1; i <= steps; i++) {
      const x = sx + offsetX * (i / steps)
      await page.mouse.move(x, ty)
    }
  }

  await renderedFrame(page)
  await page.mouse.up()
}

/**
 * Resolve once the page has rendered two frames: a drag's last move has
 * committed and @dnd-kit's "over" state, set from an effect of that commit,
 * has committed too, so a release drops where the pointer is.
 */
export async function renderedFrame(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
}

/**
 * Nothing in `surface` moves any more, so that what is read next is where and how it rests. A
 * move cut short rejects its `finished`, and one that replaces it is waited for too.
 */
export function atRest(surface: Locator): Promise<void> {
  return surface.evaluate(async (el) => {
    const moves = () =>
      el
        .getAnimations({ subtree: true })
        .filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity)
    for (let now = moves(); now.length > 0; now = moves()) {
      await Promise.allSettled(now.map((a) => a.finished))
    }
  })
}

/**
 * Stop the installed clock, so only `runFor` moves it. It stops a minute ahead: `pauseAt` refuses a
 * time already past, and a slow page takes over a second to stop.
 */
export async function pauseClock(page: Page): Promise<void> {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 60_000)
}

/**
 * Resolve once a dnd-kit gesture that just ended lets clicks through again. Its
 * sensors swallow every click until a 50 ms timer set at the release runs, to
 * eat the release's own; a click or tap sent at machine speed beats that timer
 * and is lost. A 50 ms timer set after the release runs after it.
 */
export async function dndClickGuardLifted(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)))
}

/**
 * Keep a finger that is down where it is for `ms` of the page's own time. A page
 * that is busy runs its timers late, and this one after the press's own: a hold
 * timed out here instead could lift before the page has seen it.
 */
export async function holdStill(page: Page, ms: number): Promise<void> {
  await page.evaluate((hold) => new Promise((resolve) => setTimeout(resolve, hold)), ms)
}

/**
 * DESKTOP drag — distance-activated, no artificial hold.
 *
 * Drives the fine-pointer `{ distance: 8 }` sensor. Moves vertically only so
 * @dnd-kit doesn't read a horizontal delta as indent/dedent.
 */
export async function dragBlock(page: Page, source: Locator, target: Locator): Promise<void> {
  await performPointerDrag(page, source, target)
}

/**
 * Drag a block handle to a target row while ALSO applying a horizontal offset
 * at the end — exercises drag-to-indent / drag-to-dedent (dnd-kit interprets
 * the horizontal delta as a depth change via `getProjection`).
 *
 * `offsetX` is the final horizontal pixel delta from the source X. Use a
 * positive value to indent (nest deeper) and a negative value to dedent. To
 * indent a block under its previous sibling WITHOUT reordering, pass the
 * block's own row as `target` so the drag stays "over" itself and only the
 * horizontal offset changes the projected depth.
 */
export async function dragBlockWithOffset(
  page: Page,
  source: Locator,
  target: Locator,
  offsetX: number,
): Promise<void> {
  // Desktop indent/dedent: distance-activated sensor, no artificial hold.
  await performPointerDrag(page, source, target, { offsetX })
}

// ---------------------------------------------------------------------------
// Real touches.
//
// One hold on a block row serves both the TouchSensor drag and the long-press
// menu (`useBlockTouchLongPress`): hold 400 ms, then move to drag or lift to
// open the menu. Both listen to touch events, so these helpers drive Chromium's
// own touch pipeline through CDP — the sensor's target-bound listeners, React's
// `onTouch*`, the compat mouse events and the native long-press all run as on a
// device. Coordinates are viewport CSS pixels. Needs a `hasTouch` context.
// ---------------------------------------------------------------------------

// The 400 ms hold (`LONG_PRESS_DELAY`) + headroom: a menu press must out-wait
// it before lifting. Do not lower without checking it.
export const TOUCH_HOLD_MS = 550

interface TouchPoint {
  x: number
  y: number
}

/** `others` are the places of more fingers on the screen. */
interface TouchPipeline {
  start: (x: number, y: number, ...others: TouchPoint[]) => Promise<void>
  move: (x: number, y: number, ...others: TouchPoint[]) => Promise<void>
  end: () => Promise<void>
}

export async function withTouch(
  page: Page,
  run: (touch: TouchPipeline) => Promise<void>,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const dispatch = async (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    fingers: TouchPoint[] = [],
  ): Promise<void> => {
    await cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: fingers.map((at, id) => ({ ...at, id })),
    })
  }
  try {
    await run({
      start: (x, y, ...others) => dispatch('touchStart', [{ x, y }, ...others]),
      move: (x, y, ...others) => dispatch('touchMove', [{ x, y }, ...others]),
      end: () => dispatch('touchEnd'),
    })
  } finally {
    await cdp.detach()
  }
}

/** Two fingers, one above and one below `at`, that move from `from` px off it to `to` px. */
export async function pinch(page: Page, at: TouchPoint, from: number, to: number): Promise<void> {
  const fingers = (off: number): [number, number, TouchPoint] => [
    at.x,
    at.y - off,
    { x: at.x, y: at.y + off },
  ]
  await withTouch(page, async (touch) => {
    await touch.start(...fingers(from))
    for (let i = 1; i <= 10; i++) {
      await touch.move(...fingers(from + ((to - from) * i) / 10))
      await renderedFrame(page)
    }
    await touch.end()
  })
}

/** The centre of `locator`'s box as the page lays it out now. */
export async function centerOf(locator: Locator, what: string): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox()
  if (!box) throw new Error(`${what}: no bounding box`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * Carry a held pointer (`move` is its mouse or touch move) from `from` onto the
 * centre of `target`, measuring `target` again before every step. A page that
 * scrolls mid-drag (dnd-kit's edge auto-scroll, a layout shift) moves the
 * target, so a centre taken before the press aims at where it was and the drop
 * misses.
 */
export async function carryOver(
  from: { x: number; y: number },
  target: Locator,
  move: (x: number, y: number) => Promise<void>,
  steps = 20,
): Promise<void> {
  for (let i = 1; i <= steps; i++) {
    const to = await centerOf(target, 'carryOver target')
    await move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps)
  }
}

/**
 * TOUCH drag — hold `source` until the row lifts, then move onto `target`.
 * `source` is any point on the block row (the row is the activator), e.g. its
 * `block-static` text. Vertical-only: no horizontal drift, so the projected
 * depth stays put.
 */
export async function dragBlockTouch(page: Page, source: Locator, target: Locator): Promise<void> {
  const from = await centerOf(source, 'dragBlockTouch source')
  const to = await centerOf(target, 'dragBlockTouch target')
  await withTouch(page, async (touch) => {
    await touch.start(from.x, from.y)
    // The row lifts once the sensor's hold has elapsed: the block tree shows
    // its drag overlay, other lists get dnd-kit's pressed handle.
    const lifted = page
      .getByTestId('sortable-block-overlay')
      .or(page.locator('[aria-roledescription][aria-pressed="true"]'))
    await expect(lifted.first()).toBeAttached()
    const steps = 20
    for (let i = 1; i <= steps; i++) {
      await touch.move(from.x, from.y + (to.y - from.y) * (i / steps))
    }
    await renderedFrame(page)
    await touch.end()
  })
}

/**
 * Tap `target` as a finger does, lifting once the screen has drawn what the
 * press changed: `tap` lifts at once, before a control that acts on the press
 * has put anything under the finger for the lift's click to land on.
 */
export async function fingerTap(page: Page, target: Locator): Promise<void> {
  const point = await centerOf(target, 'fingerTap target')
  await withTouch(page, async (touch) => {
    await touch.start(point.x, point.y)
    await renderedFrame(page)
    await touch.end()
  })
}

/**
 * Hold the center of `selector` past the 400 ms delay and lift WITHOUT moving,
 * so the row's hold opens the BlockContextMenu on release (a touch inside the
 * mounted editor opens nothing: the native selection owns it). The press point
 * doubles as the menu's anchor and is returned so callers can assert it.
 */
export async function touchLongPress(
  page: Page,
  selector: string,
  holdMs = TOUCH_HOLD_MS,
): Promise<{ x: number; y: number }> {
  const point = await centerOf(page.locator(selector).first(), `touchLongPress ${selector}`)
  await withTouch(page, async (touch) => {
    await touch.start(point.x, point.y)
    await holdStill(page, holdMs)
    await touch.end()
  })
  // A hold on a block row lifts it for the TouchSensor, so this release ends a dnd-kit gesture.
  await dndClickGuardLifted(page)
  return point
}

// ---------------------------------------------------------------------------
// Raw TouchEvent dispatch for the swipe recognizer.
//
// `useBlockSwipeActions` binds to React `onTouchStart` / `onTouchMove` /
// `onTouchEnd`. We build real `Touch` + `TouchEvent` objects in the page and
// dispatch them on the target element; React's delegated listener at the
// document root picks them up like a genuine finger. The row's TouchSensor
// sees them too, and cancels its pending drag on the first move past 5 px.
//
// `selector` must resolve to a single element in the page (e.g. a
// `data-testid`/`data-block-id` query). Coordinates are viewport CSS pixels.
// ---------------------------------------------------------------------------

/** Dispatch a single native touch event of `type` at `(x, y)` on `selector`. */
async function dispatchTouch(
  page: Page,
  selector: string,
  type: 'touchstart' | 'touchmove' | 'touchend',
  x: number,
  y: number,
): Promise<void> {
  await page.evaluate(
    ({ selector: sel, type: evType, x: cx, y: cy }) => {
      const el = document.querySelector(sel)
      if (!el) throw new Error(`dispatchTouch: no element for selector ${sel}`)
      const touch = new Touch({
        identifier: 1,
        target: el,
        clientX: cx,
        clientY: cy,
        pageX: cx,
        pageY: cy,
      })
      // touchend carries no live `touches`, only `changedTouches`.
      const active = evType === 'touchend' ? [] : [touch]
      const ev = new TouchEvent(evType, {
        bubbles: true,
        cancelable: true,
        composed: true,
        touches: active,
        targetTouches: active,
        changedTouches: [touch],
      })
      el.dispatchEvent(ev)
    },
    { selector, type, x, y },
  )
}

/**
 * Horizontal swipe across `selector` for `useBlockSwipeActions`.
 *
 * `dx` is the total horizontal travel in CSS px (negative = left / delete,
 * positive = right / indent). Movement is stepped so the hook's running-delta
 * math (reveal vs auto-delete bands) sees a realistic gesture. Vertical drift
 * is kept at 0 so the `VERTICAL_CANCEL_THRESHOLD` guard never fires.
 */
export async function touchSwipe(page: Page, selector: string, dx: number): Promise<void> {
  const box = await page.locator(selector).first().boundingBox()
  if (!box) throw new Error(`touchSwipe: no bounding box for ${selector}`)
  // Start from the side opposite the swipe direction so the full `dx` stays on-row.
  const startX = dx < 0 ? box.x + box.width * 0.85 : box.x + box.width * 0.15
  const y = box.y + box.height / 2
  await dispatchTouch(page, selector, 'touchstart', startX, y)
  const steps = 12
  for (let i = 1; i <= steps; i++) {
    await dispatchTouch(page, selector, 'touchmove', startX + (dx * i) / steps, y)
  }
  await dispatchTouch(page, selector, 'touchend', startX + dx, y)
}
