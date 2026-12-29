/**
 * ChipPopup — the surface a property chip's value or name is edited in.
 *
 * On a desktop a portal placed under the clicked chip with `@floating-ui/dom`
 * (`computePosition` + `autoUpdate`), as `suggestion-renderer.ts` places its
 * list, so it escapes `overflow: hidden` ancestors and follows a scroll. It
 * carries `data-editor-portal` so `EDITOR_PORTAL_SELECTOR`
 * (`@/editor/editor-portal`) recognises it as transient editor UI and does not
 * blur the surrounding block. With a `sheetTitle` it is a bottom sheet on a
 * phone. A focus that goes with it returns to where it was: the chip, or the
 * editor a press on the chip left it in.
 */

import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import type React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { Popover, PopoverContent } from '@/components/ui/popover'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { applySafePosition } from '@/lib/floating-position'
import { logger } from '@/lib/logger'
import { cn } from '@/lib/utils'

/** Placeholder offset used while the popup is mounted but before the first
 *  `computePosition` call resolves — keeps it off-screen to prevent a flash
 *  at (0, 0). Mirrors the pattern in `suggestion-renderer.ts`. */
const HIDDEN = '-9999px'

/**
 * Saves the text typed in `popup`'s field through the field's own blur. Closing the popup would
 * remove the field before the browser blurs it, and React hears no blur from a removed element.
 */
function blurFieldIn(popup: HTMLElement | null): void {
  const field = document.activeElement
  if (field instanceof HTMLElement && popup?.contains(field)) field.blur()
}

const chipIn = (row: HTMLElement, propKey: string): HTMLElement | undefined =>
  [...row.querySelectorAll<HTMLElement>('[data-property-chip]')].find(
    (chip) => chip.dataset['propertyChip'] === propKey,
  )

/** The row `anchor` stands in that holds the chip of `propKey`, or `null` where there is none. */
function chipRow(anchor: HTMLElement, propKey: string): HTMLElement | null {
  let row = anchor.parentElement
  while (row !== null && !chipIn(row, propKey)) row = row.parentElement
  return row
}

const isFocusFree = (): boolean =>
  document.activeElement === null || document.activeElement === document.body

/** How long the chip of a new name may take to be drawn, once its save has answered. */
const RENAMED_CHIP_MS = 2000

/** Puts the focus on the chip of `propKey`, or, where a rename has still to draw it, once it is there. */
function focusChip(row: HTMLElement, propKey: string, part: ChipPopupProps['part']): void {
  const focus = (): boolean => {
    const button = chipIn(row, propKey)?.querySelector<HTMLElement>(
      part === 'key' ? 'button.property-key-label' : 'button.property-chip-value',
    )
    button?.focus({ preventScroll: true })
    return button != null
  }
  if (focus()) return
  const drawn = new MutationObserver(() => {
    if (!isFocusFree() || focus()) drawn.disconnect()
  })
  drawn.observe(row, { childList: true, subtree: true })
  setTimeout(() => drawn.disconnect(), RENAMED_CHIP_MS)
}

export interface ChipPopupProps {
  propKey: string
  /** What of the chip it edits. */
  part: 'value' | 'key'
  label: string
  /** The title of the sheet it is on a phone; without one it stays by the chip. */
  sheetTitle?: string | undefined
  /** Changes as the content loads: the side it opens on is chosen again. */
  contentKey: string
  className?: string | undefined
  /** The name the chip has been given meanwhile, which the focus goes back to. */
  renamedRef?: React.RefObject<string | null> | undefined
  /** Closes it: Escape, a press outside, or the sheet's ✕. A field in it has been left first. */
  onDismiss: () => void
  children: React.ReactNode
}

export function ChipPopup(props: ChipPopupProps): React.ReactElement {
  const { propKey, part, label, sheetTitle, className, renamedRef, onDismiss, children } = props
  const asSheet = usePhoneLayout() && sheetTitle !== undefined
  const anchorRef = useRef<HTMLSpanElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const chipRef = useRef<HTMLElement | null>(null)
  const rowRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    rowRef.current = anchor && chipRow(anchor, propKey)
    chipRef.current = (rowRef.current && chipIn(rowRef.current, propKey)) ?? anchor
  }, [propKey])

  // Back to the editor the caret was in, or to the chip, only when the focus
  // went with the popup, never when it had moved on.
  const [opener] = useState(() => document.activeElement)
  const holdsFocus = useRef(false)
  useEffect(
    () => () => {
      if (!holdsFocus.current || !isFocusFree()) return
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        opener.matches('[contenteditable]')
      ) {
        // Page mode's editor is as tall as its page, and would scroll to its top.
        opener.focus({ preventScroll: true })
      } else if (rowRef.current) focusChip(rowRef.current, renamedRef?.current ?? propKey, part)
    },
    [opener, part, propKey, renamedRef],
  )

  const body = (
    <div
      ref={bodyRef}
      onFocus={() => {
        holdsFocus.current = true
      }}
      onBlur={(e) => {
        holdsFocus.current = e.currentTarget.contains(e.relatedTarget)
      }}
    >
      {children}
    </div>
  )

  return (
    <>
      <span
        ref={anchorRef}
        aria-hidden="true"
        data-testid={
          part === 'key' ? 'block-property-key-editor-anchor' : 'block-property-editor-anchor'
        }
        style={{ display: 'inline-block', width: 0, height: 0 }}
      />
      {asSheet ? (
        <Popover
          open
          onOpenChange={(open) => {
            if (!open) onDismiss()
          }}
          sheetTitle={sheetTitle}
        >
          <PopoverContent
            data-editor-portal=""
            onPointerDownOutside={() => blurFieldIn(bodyRef.current)}
          >
            {body}
          </PopoverContent>
        </Popover>
      ) : (
        <PlacedPopup {...props} chipRef={chipRef} label={label} className={className}>
          {body}
        </PlacedPopup>
      )}
    </>
  )
}

function PlacedPopup({
  propKey,
  part,
  label,
  contentKey,
  className,
  onDismiss,
  children,
  chipRef,
}: ChipPopupProps & {
  chipRef: React.RefObject<HTMLElement | null>
}): React.ReactElement {
  const popupRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const chip = chipRef.current
    const popup = popupRef.current
    if (!chip || !popup) {
      logger.warn('BlockPropertyEditor', `${part} popup mounted without refs`, {
        hasAnchor: chip !== null,
        hasPopup: popup !== null,
        key: propKey,
      })
      return
    }

    // The side is chosen once the content has loaded (the popup opens as a
    // plain input and grows as the definition and ref pages arrive, re-running
    // this effect). Re-flipping as the ref picker's filtered list shrinks would
    // move its search input under the user's typing; above the chip, the
    // loaded height is kept so neither edge moves.
    let placement: 'bottom-start' | 'top-start' | null = null
    popup.style.minHeight = ''
    popup.style.setProperty('--chip-width', `${chip.getBoundingClientRect().width}px`)

    const update = () => {
      if (!chip.isConnected || !popup.isConnected) {
        logger.warn('BlockPropertyEditor', `anchor unmounted while ${part} popup open`, {
          key: propKey,
          anchorConnected: chip.isConnected,
          popupConnected: popup.isConnected,
        })
        return
      }
      computePosition(chip, popup, {
        placement: placement ?? 'bottom-start',
        middleware: [
          offset(4),
          ...(placement ? [] : [flip({ padding: 8 })]),
          shift({ padding: 8 }),
        ],
      })
        .then(({ x, y, placement: chosen }) => {
          if (placement === null) {
            placement = chosen.startsWith('top') ? 'top-start' : 'bottom-start'
            if (placement === 'top-start') popup.style.minHeight = `${popup.offsetHeight}px`
          }
          applySafePosition(popup, { x, y })
        })
        .catch((err: unknown) => {
          logger.warn(
            'BlockPropertyEditor',
            `${part} popup computePosition failed`,
            { key: propKey },
            err,
          )
          // Push popup off-screen on failure so it doesn't
          // float orphaned mid-page after the anchor scrolls or moves.
          applySafePosition(popup, null)
        })
    }

    return autoUpdate(chip, popup, update)
  }, [chipRef, propKey, part, contentKey])

  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      const { target } = e
      if (!(target instanceof Element) || popupRef.current?.contains(target)) return
      // A date's own popover, opened from this one.
      if (target.closest('[data-radix-popper-content-wrapper]')) return
      blurFieldIn(popupRef.current)
      onDismiss()
    }

    // Escape is handled at the document (canonical dialog dismissal) so it
    // works regardless of which inner control has focus, without hanging a
    // keyboard listener on the non-interactive grouping element
    // (jsx-a11y/no-noninteractive-element-interactions). A popover open over
    // this one has taken the key already.
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      onDismiss()
    }

    // Defer registration by a frame so the click that opened the popup
    // doesn't immediately close it (mirrors suggestion-renderer.ts).
    const frameId = requestAnimationFrame(() => {
      document.addEventListener('pointerdown', handlePointerDown, true)
    })
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      cancelAnimationFrame(frameId)
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [onDismiss])

  return createPortal(
    <div
      ref={popupRef}
      data-editor-portal=""
      className={cn(
        'max-w-[calc(100vw-2rem)] rounded-md border bg-popover p-1 shadow-(--shadow-floating)',
        className,
      )}
      style={{ position: 'fixed', left: HIDDEN, top: HIDDEN, zIndex: 50 }}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- fixed-position custom popover; native <dialog> brings top-layer/modal semantics and ::backdrop that conflict with this manually-positioned non-modal popup
      role="dialog"
      aria-label={label}
    >
      {children}
    </div>,
    document.body,
  )
}
