/**
 * useToolbarOverflow — priority-based overflow hook for the per-block
 * `FormattingToolbar` (Layer B).
 *
 * Inputs:
 *  - `containerRef`: ref to the toolbar's visible container. The hook
 *    observes its `clientWidth` via `ResizeObserver` and uses that as
 *    the available budget.
 *  - `sentinelRef`: ref to an off-screen container that mirrors every
 *    item in the toolbar (rendered with
 *    `visibility: hidden; position: absolute; pointer-events: none`).
 *    Each child must carry a `data-toolbar-item-key="<item.key>"`
 *    attribute so the hook can read its natural width via
 *    `getBoundingClientRect`.
 *  - `items`: the flat ordered list of `ToolbarItem`s (buttons +
 *    separators).
 *  - `overflowTriggerWidth` and `gap`: what the bar draws beside the items.
 *
 * Outputs:
 *  - `visible`: items that fit inline. Separators are auto-included
 *    only when both adjacent groups still have at least one visible
 *    button.
 *  - `overflowed`: buttons that didn't fit, and those marked `inMore`,
 *    in their original order. Separators never overflow (they collapse
 *    instead).
 *
 * Algorithm: greedy drop. Start with all items visible; if the total
 * width exceeds the container budget (minus a reserve for the overflow
 * trigger button), drop the lowest-priority button. Tie-break: drop
 * the later-positioned button first so trailing items collapse before
 * leading ones. Repeat until everything fits.
 *
 * The callback only `setState`s — no DOM mutation — so the
 * `ResizeObserver loop completed with undelivered notifications`
 * warning is not a concern. React 19 batches by default.
 */

import type { RefObject } from 'react'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'

/** Approximate width of the overflow trigger (`MoreHorizontal`) button. */
export const OVERFLOW_TRIGGER_WIDTH_PX = 28

/** The same button on touch, as tall and wide as a finger needs (`--touch-target`). */
export const TOUCH_OVERFLOW_TRIGGER_WIDTH_PX = 44

/**
 * Reserve added to popover-trigger items (heading, code block) to absorb
 * width drift caused by the variable inner badge (level number /
 * Language label).
 */
export const POPOVER_TRIGGER_VARIABLE_RESERVE_PX = 24

export interface ToolbarItemBase {
  /** Stable identifier — used as React key + sentinel data attribute. */
  key: string
  /** 0 = drops first, 100 = always visible. */
  priority: number
  /** Group id used by separator-collapse logic. */
  group: number
}

export type ToolbarItem =
  | (ToolbarItemBase & {
      kind: 'button'
      isPopoverTrigger?: boolean
      /** In the overflow menu whatever the width. */
      inMore?: boolean
    })
  | (ToolbarItemBase & { kind: 'separator' })

export interface UseToolbarOverflowResult<T extends ToolbarItem> {
  visible: T[]
  overflowed: T[]
}

/** Reads each sentinel child's width and returns a key→width map. */
function readSentinelWidths(sentinel: HTMLElement): Map<string, number> {
  const widths = new Map<string, number>()
  const els = sentinel.querySelectorAll<HTMLElement>('[data-toolbar-item-key]')
  for (const el of els) {
    const key = el.getAttribute('data-toolbar-item-key')
    if (!key) continue
    widths.set(key, el.getBoundingClientRect().width)
  }
  return widths
}

/**
 * Compute which items fit inside `containerWidth` after dropping the
 * lowest-priority items first. Separators are kept only when both
 * surrounding groups still have a visible button. `gap` is the space between
 * two items of the bar, its trigger included.
 */
export function computeOverflow<T extends ToolbarItem>(
  items: readonly T[],
  containerWidth: number,
  itemWidths: Map<string, number>,
  overflowTriggerWidth: number,
  gap = 0,
): UseToolbarOverflowResult<T> {
  const forced = new Set(
    items.flatMap((item) => (item.kind === 'button' && item.inMore === true ? [item.key] : [])),
  )
  if (containerWidth <= 0 && forced.size === 0) {
    // Container hasn't been measured yet — show everything, defer split.
    return { visible: items.slice(), overflowed: [] }
  }

  // ── Helpers ───────────────────────────────────────────────────────
  const widthOf = (item: T): number => {
    const base = (itemWidths.get(item.key) ?? 0) + gap
    if (item.kind === 'button' && item.isPopoverTrigger) {
      return base + POPOVER_TRIGGER_VARIABLE_RESERVE_PX
    }
    return base
  }

  /** Count of kept (non-dropped) buttons across the whole list. */
  const countKeptButtons = (droppedKeys: Set<string>): number => {
    let kept = 0
    for (const item of items) {
      if (item && item.kind === 'button' && !droppedKeys.has(item.key)) kept++
    }
    return kept
  }

  /**
   * Total width of items, treating separators as kept iff both adjacent
   * groups have a kept button.
   *
   * Single left-to-right pass: track `keptBefore` (kept buttons seen so
   * far) and `keptSinceSeparator` (kept buttons since the last kept
   * separator, so a group with none left leaves one rule, not two), and
   * derive "any kept button after" as `totalKept - keptBefore > 0`. This
   * avoids the per-separator `slice().some()` prefix/suffix rescans
   * (previously O(n) each, making the whole call O(n²) and the greedy loop
   * O(n³)).
   */
  const totalKeptWidth = (droppedKeys: Set<string>, totalKept: number): number => {
    let total = 0
    let keptBefore = 0
    let keptSinceSeparator = 0
    for (const item of items) {
      if (!item) continue
      if (item.kind === 'button') {
        if (!droppedKeys.has(item.key)) {
          total += widthOf(item)
          keptBefore++
          keptSinceSeparator++
        }
      } else if (keptSinceSeparator > 0 && totalKept - keptBefore > 0) {
        total += widthOf(item)
        keptSinceSeparator = 0
      }
    }
    return total
  }

  // First pass: do all items fit without an overflow trigger?
  const allButtonsKept = countKeptButtons(forced)
  if (forced.size === 0 && totalKeptWidth(forced, allButtonsKept) - gap <= containerWidth) {
    return { visible: items.slice(), overflowed: [] }
  }

  // Need overflow. Budget excludes the trigger button.
  const budget = Math.max(0, containerWidth - overflowTriggerWidth)

  // Sort buttons by drop-order: ascending priority first; later-positioned
  // first within ties (so trailing items collapse before leading ones).
  const buttons = items
    .map((item, idx) => ({ item, idx }))
    .filter((b): b is { item: T & { kind: 'button' }; idx: number } => b.item.kind === 'button')

  const dropOrder = buttons.slice().toSorted((a, b) => {
    if (a.item.priority !== b.item.priority) return a.item.priority - b.item.priority
    return b.idx - a.idx
  })

  const droppedKeys = new Set(forced)
  // `keptButtons` tracks the live count as candidates drop, so each
  // `totalKeptWidth` call is O(n) (no separate recount).
  let keptButtons = allButtonsKept
  // Unmeasured, only the `inMore` buttons go.
  for (const candidate of containerWidth > 0 ? dropOrder : []) {
    if (droppedKeys.has(candidate.item.key)) continue
    if (totalKeptWidth(droppedKeys, keptButtons) <= budget) break
    droppedKeys.add(candidate.item.key)
    keptButtons--
  }

  // Final assembly — single pass, same "kept button before/after"
  // separator rule as `totalKeptWidth` (no per-separator slice rescans).
  const visible: T[] = []
  const overflowed: T[] = []
  let keptBefore = 0
  let keptSinceSeparator = 0
  for (const item of items) {
    if (!item) continue
    if (item.kind === 'button') {
      if (droppedKeys.has(item.key)) overflowed.push(item)
      else {
        visible.push(item)
        keptBefore++
        keptSinceSeparator++
      }
    } else if (keptSinceSeparator > 0 && keptButtons - keptBefore > 0) {
      // separator: keep only if a kept button exists on each side
      // (separators never go to overflowed).
      visible.push(item)
      keptSinceSeparator = 0
    }
  }

  return { visible, overflowed }
}

export function useToolbarOverflow<T extends ToolbarItem>(
  containerRef: RefObject<HTMLElement | null>,
  sentinelRef: RefObject<HTMLElement | null>,
  items: readonly T[],
  overflowTriggerWidth: number = OVERFLOW_TRIGGER_WIDTH_PX,
  gap = 0,
): UseToolbarOverflowResult<T> {
  const [containerWidth, setContainerWidth] = useState(0)
  const [itemWidths, setItemWidths] = useState<Map<string, number>>(() => new Map())

  // Observe container width. Callback-only-setState keeps us out of the
  // ResizeObserver-loop hazard.
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return

    // Seed with the current width so the first render has a budget.
    setContainerWidth(el.clientWidth)

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      // contentRect.width is the inline-size; matches clientWidth for
      // box-sizing: content-box and is close enough for border-box.
      setContainerWidth(entry.contentRect.width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [containerRef])

  // Measure sentinel children whenever items change. Layout effect so
  // the measurement happens before paint. The function body doesn't
  // close over `items` directly — it reads widths from the DOM — but
  // we DO want to re-measure when the items array reference changes
  // (caller's useMemo deps drive identity). oxlint flags `items` as
  // unnecessary here; that's the rare case where the React-hooks-style
  // "use as a re-run trigger" pattern is intentional.
  useLayoutEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const next = readSentinelWidths(el)
    setItemWidths((prev) => {
      // Skip re-render when widths are stable.
      if (prev.size === next.size) {
        let same = true
        for (const [k, v] of next) {
          if (prev.get(k) !== v) {
            same = false
            break
          }
        }
        if (same) return prev
      }
      return next
    })
  }, [items, sentinelRef])

  return useMemo(
    () => computeOverflow(items, containerWidth, itemWidths, overflowTriggerWidth, gap),
    [items, containerWidth, itemWidths, overflowTriggerWidth, gap],
  )
}
