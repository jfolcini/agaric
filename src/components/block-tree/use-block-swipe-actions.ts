import { useCallback, useRef, useState } from 'react'

import { useIsTouch } from '@/hooks/useIsTouch'

/** Minimum leftward drag to reveal the delete button (px). */
export const REVEAL_THRESHOLD = 80

/** Leftward drag distance that triggers an auto-delete (px), and on a wide row its share of the width. */
export const AUTO_DELETE_THRESHOLD = 200
export const AUTO_DELETE_SHARE = 0.6

/** Maximum vertical movement before the gesture is cancelled (px). */
export const VERTICAL_CANCEL_THRESHOLD = 10

/**
 * Rightward drag distance that triggers an indent (px).
 *
 * Chosen at 60 px — large enough to clear an accidental horizontal jitter
 * during vertical scroll, small enough to feel like a flick. Indent is a
 * non-destructive, easily-reversible action, so a low bar is appropriate.
 */
export const INDENT_THRESHOLD = 60

/**
 * Minimum leftward drag that triggers an outdent (px).
 *
 * Mirrors the indent threshold (60) so the two structural gestures feel
 * symmetric.
 */
export const OUTDENT_THRESHOLD = 60

/**
 * Upper bound of the outdent band (px). A SHORT left swipe
 * (`OUTDENT_THRESHOLD` ≤ |dx| < `OUTDENT_MAX`) outdents; a longer left swipe
 * falls through to the delete ladder (reveal at `REVEAL_THRESHOLD`, auto-delete
 * past `AUTO_DELETE_SHARE` of the row and at least `AUTO_DELETE_THRESHOLD`).
 *
 * The bands are deliberately non-overlapping with a clear gap below the
 * delete affordance:
 *   indent  : dx ≥ +60 (right)
 *   outdent : −60 ≥ dx > −110 (short left)
 *   reveal  : −110 ≥ dx ≥ −deleteAt (left, shows delete button)
 *   delete  : dx < −deleteAt (long left)
 *
 * 110 sits roughly midway between the outdent floor (60) and the reveal
 * threshold (80)… — note 110 > REVEAL_THRESHOLD (80), so when the structural
 * gestures are active the reveal band starts at OUTDENT_MAX rather than
 * REVEAL_THRESHOLD, keeping outdent and reveal from overlapping.
 */
export const OUTDENT_MAX = 110

interface SwipeState {
  startX: number
  startY: number
  currentX: number
  swiping: boolean
  /** The gesture began with the Delete button revealed, so it only closes it. */
  closing: boolean
  /** How far left this row is swiped before the release deletes it (px). */
  deleteAt: number
}

/**
 * Which structural/destructive gesture the current drag is armed
 * to fire on release, derived live during `onTouchMove`. The overlay keys its
 * backdrop on this so the affordance always matches the action:
 * - `'indent'`  — right swipe past {@link INDENT_THRESHOLD} (non-destructive)
 * - `'outdent'` — short left swipe in the outdent band (non-destructive)
 * - `'delete'`  — left swipe at/past the reveal floor (destructive)
 * - `null`      — no gesture armed yet (below all thresholds, or no handler)
 *
 * Without it the overlay could only render the destructive delete backdrop
 * for ANY left translate (so an outdent would show the red delete cue) and no
 * backdrop at all for right swipes.
 */
export type SwipeGestureIntent = 'indent' | 'outdent' | 'delete' | null

/** Optional structural-gesture handlers (#927 f4). */
interface SwipeOptions {
  /** Right-swipe-to-indent handler. Omit to disable indent. */
  onIndent?: (() => void) | undefined
  /** Short-left-swipe-to-outdent handler. Omit to disable outdent. */
  onOutdent?: (() => void) | undefined
}

/**
 * Hook that provides swipe gesture handling for mobile block rows.
 *
 * Only active on coarse-pointer (touch) devices.
 *
 * Delete ladder (always available):
 * - Swipe left > 80 px → reveals a delete button behind the content
 * - Swipe left > {@link AUTO_DELETE_THRESHOLD} px and {@link AUTO_DELETE_SHARE} of the row → auto-confirms deletion (and `thresholdCrossed`
 *   flips to `true` mid-drag so callers can render a progressive cue —
 *   colour change + `t('block.swipe.releaseToDelete')` label — before the gesture
 * Actually fires;).
 * - Vertical scroll > 10 px cancels the gesture (avoids scroll conflicts)
 * - Any swipe that starts with the button revealed only closes it.
 *
 * Structural gestures (only when the matching handler is supplied):
 * - Swipe RIGHT > {@link INDENT_THRESHOLD} px → indent (`onIndent`)
 * - SHORT swipe LEFT in [{@link OUTDENT_THRESHOLD}, {@link OUTDENT_MAX}) px →
 *   outdent (`onOutdent`)
 *
 * When `onOutdent` is supplied the left-swipe reveal band starts at
 * {@link OUTDENT_MAX} instead of {@link REVEAL_THRESHOLD}, so outdent and the
 * delete-reveal never overlap. When neither structural handler is supplied the
 * hook behaves exactly as the original delete-only swipe (backward compatible).
 *
 * The returned `gestureIntent` ({@link SwipeGestureIntent}) reports which
 * gesture the live drag would fire on release, so the overlay can render a
 * backdrop that matches the action: the destructive delete cue ONLY in the
 * delete band, a neutral indent cue while a right swipe is armed,
 * and a neutral outdent cue in the outdent band.
 */
export function useBlockSwipeActions(onDelete: () => void, options?: SwipeOptions) {
  const onIndent = options?.onIndent
  const onOutdent = options?.onOutdent

  const [translateX, setTranslateX] = useState(0)
  const [isRevealed, setIsRevealed] = useState(false)
  // Live "you are past the auto-delete threshold" flag, exposed
  // so the overlay can switch from the muted reveal state to a
  // destructive "release to delete" affordance before touch-end.
  const [thresholdCrossed, setThresholdCrossed] = useState(false)
  // The gesture the current drag would fire on release, so the
  // overlay can render a matching (and direction-correct) backdrop instead of
  // assuming every left translate is a delete and every right translate is
  // un-cued. Derived from the same band logic that touchEnd dispatches on.
  const [gestureIntent, setGestureIntent] = useState<SwipeGestureIntent>(null)
  const stateRef = useRef<SwipeState>({
    startX: 0,
    startY: 0,
    currentX: 0,
    swiping: false,
    closing: false,
    deleteAt: AUTO_DELETE_THRESHOLD,
  })

  // Only active on coarse pointer devices (touch screens). useIsTouch
  // subscribes to the media query once instead of re-evaluating
  // matchMedia in the render body per block per render, and is
  // reactive if the pointer mode changes (e.g. mouse attached).
  const isTouch = useIsTouch()

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!isTouch) return
      const touch = e.touches[0]
      if (!touch) return
      stateRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        currentX: touch.clientX,
        swiping: false,
        closing: isRevealed,
        deleteAt: Math.max(
          AUTO_DELETE_THRESHOLD,
          e.currentTarget.getBoundingClientRect().width * AUTO_DELETE_SHARE,
        ),
      }
    },
    [isTouch, isRevealed],
  )

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!isTouch) return
      const touch = e.touches[0]
      if (!touch) return
      const dx = touch.clientX - stateRef.current.startX
      const dy = Math.abs(touch.clientY - stateRef.current.startY)

      // Cancel if vertical scroll exceeds threshold before swiping started
      if (dy > VERTICAL_CANCEL_THRESHOLD && !stateRef.current.swiping) return

      if (stateRef.current.closing) {
        if (Math.abs(dx) <= 10) return
        // `currentX` stays at the start, so the release snaps the row back and acts on nothing.
        stateRef.current.swiping = true
        setTranslateX(Math.min(Math.max(dx, 0) - REVEAL_THRESHOLD, 0))
        return
      }

      // Right swipe (positive dx) is the indent gesture. Track it so
      // touchEnd can fire indent, and give visual feedback by translating the
      // row rightward (clamped to the indent threshold so it reads as a hint,
      // not free dragging). Only when an indent handler is wired up — otherwise
      // right swipes are ignored exactly as before.
      if (dx > 10 && onIndent) {
        stateRef.current.swiping = true
        stateRef.current.currentX = touch.clientX
        setTranslateX(Math.min(dx, INDENT_THRESHOLD))
        setThresholdCrossed(false)
        // Arm the (non-destructive) indent affordance once the drag has
        // travelled far enough that release would actually indent.
        setGestureIntent(dx >= INDENT_THRESHOLD ? 'indent' : null)
        return
      }

      // Left swipe (negative dx): delete ladder (+ outdent band when wired).
      if (dx < -10) {
        stateRef.current.swiping = true
        stateRef.current.currentX = touch.clientX
        const { deleteAt } = stateRef.current
        setTranslateX(Math.max(dx, -deleteAt)) // Clamp to max swipe distance
        // Track the auto-delete threshold against the raw delta
        // (translateX is clamped, so it would always equal the threshold
        // once reached — we need the unclamped value to flip back if the
        // user drags partway back without lifting their finger).
        setThresholdCrossed(dx < -deleteAt)
        // Classify the left swipe against the SAME bands touchEnd
        // dispatches on, so the overlay shows the destructive delete backdrop
        // ONLY in the delete band — the outdent band gets its own neutral cue
        // instead of the red "delete then outdent" contradiction.
        const leftDist = -dx
        const revealFloor = onOutdent ? OUTDENT_MAX : REVEAL_THRESHOLD
        if (onOutdent && leftDist >= OUTDENT_THRESHOLD && leftDist < OUTDENT_MAX) {
          setGestureIntent('outdent')
        } else if (leftDist >= revealFloor) {
          setGestureIntent('delete')
        } else {
          setGestureIntent(null)
        }
      }
    },
    [isTouch, onIndent, onOutdent],
  )

  const reset = useCallback(() => {
    stateRef.current.swiping = false
    setTranslateX(0)
    setIsRevealed(false)
    setThresholdCrossed(false)
    setGestureIntent(null)
  }, [])

  const onTouchEnd = useCallback(() => {
    if (!stateRef.current.swiping) return

    // Read final delta from ref to avoid stale closure over translateX
    const dx = stateRef.current.currentX - stateRef.current.startX

    // Right swipe past the indent threshold → indent.
    if (onIndent && dx >= INDENT_THRESHOLD) {
      onIndent()
      reset()
      return
    }

    const leftDist = -dx // positive magnitude of a leftward swipe

    // SHORT left swipe in the outdent band → outdent. Sits entirely
    // below the delete-reveal band so the two never collide.
    if (onOutdent && leftDist >= OUTDENT_THRESHOLD && leftDist < OUTDENT_MAX) {
      onOutdent()
      reset()
      return
    }

    // When outdent is active, the delete-reveal band starts at OUTDENT_MAX so
    // it never overlaps the outdent band. Otherwise it keeps the original
    // REVEAL_THRESHOLD behaviour (backward compatible).
    const revealFloor = onOutdent ? OUTDENT_MAX : REVEAL_THRESHOLD

    if (dx < -stateRef.current.deleteAt) {
      // Full swipe — auto-delete
      onDelete()
      setTranslateX(0)
      setIsRevealed(false)
      setGestureIntent(null)
    } else if (leftDist >= revealFloor) {
      // Partial swipe — reveal delete button (stays open, so keep the
      // destructive intent armed so the overlay keeps its delete backdrop).
      setTranslateX(-REVEAL_THRESHOLD)
      setIsRevealed(true)
      setGestureIntent('delete')
    } else {
      // Below threshold — snap back
      setTranslateX(0)
      setIsRevealed(false)
      setGestureIntent(null)
    }
    stateRef.current.swiping = false
    setThresholdCrossed(false)
  }, [onDelete, onIndent, onOutdent, reset])

  return {
    translateX,
    isRevealed,
    thresholdCrossed,
    gestureIntent,
    handlers: { onTouchStart, onTouchMove, onTouchEnd },
    reset,
  }
}
