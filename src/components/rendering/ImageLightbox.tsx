/**
 * ImageLightbox — fullscreen image viewer using Radix Dialog.
 *
 * Displays an image centered on a black ground that fills the window.
 * Closes on Escape, a click on the ground, or the top-right close button
 * (provided by DialogContent via CloseButtonIcon).
 *
 * When the surrounding block contains more than one image,
 * on-screen Prev/Next buttons and a counter appear, and ArrowLeft/ArrowRight
 * cycle through the set. Navigation clamps at the ends (no wrap); the Prev/Next
 * button is disabled at the corresponding boundary. A finger's sideways stroke
 * does the same. A single image shows no navigation chrome.
 *
 * Optionally calls `onDownload` to save the current image.
 */

import { ChevronLeft, ChevronRight, Download } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ZoomControls } from '@/components/rendering/ZoomControls'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useZoomPan } from '@/hooks/useZoomPan'
import { isDarkInkOnClear } from '@/lib/dark-ink'
import { shouldReduceMotion } from '@/lib/preferences'
import { cn } from '@/lib/utils'

/** How far a press may move and still be a click, in CSS px. */
const CLICK_SLOP = 5

/** Opaque in the dark theme too: the buttons lie on a picture of any colour. */
const ON_PICTURE = 'dark:bg-background dark:hover:bg-accent dark:active:bg-accent'

export interface LightboxImage {
  src: string
  alt: string
  /** Optional caption shown under the image (#212 item 3). */
  caption?: string | undefined
}

export interface ImageLightboxProps {
  /** All images in the current block/page, in render order. */
  images: LightboxImage[]
  /** Index into `images` of the currently displayed image. */
  index: number
  /** Called with the new index when the user navigates (clamped by caller-safe internals). */
  onIndexChange: (index: number) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Saves the current image; without it there is no Download button. */
  onDownload?: (() => void) | undefined
}

export function ImageLightbox({
  images,
  index,
  onIndexChange,
  open,
  onOpenChange,
  onDownload,
}: ImageLightboxProps): React.ReactElement | null {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  // Respect reduced-motion: skip the cross-fade transition.
  const reducedMotion = shouldReduceMotion()

  const count = images.length
  // Guard against a stale/out-of-range index (e.g. attachment list changed).
  const safeIndex = count === 0 ? 0 : Math.min(Math.max(index, 0), count - 1)
  const current = images[safeIndex]
  const hasMultiple = count > 1
  const canPrev = hasMultiple && safeIndex > 0
  const canNext = hasMultiple && safeIndex < count - 1

  const goPrev = useCallback(() => {
    if (safeIndex > 0) onIndexChange(safeIndex - 1)
  }, [safeIndex, onIndexChange])

  const goNext = useCallback(() => {
    if (safeIndex < count - 1) onIndexChange(safeIndex + 1)
  }, [safeIndex, count, onIndexChange])

  // Broken-source guard: when the <img> fails to load (deleted/moved
  // attachment, revoked blob URL, unreachable fsPath) we swap in a labelled
  // in-dialog fallback instead of leaving the user on a broken-image glyph over
  // a black overlay. Reset whenever the displayed image / open state changes.
  const [imgError, setImgError] = useState(false)
  // Black lines on a clear ground do not show on black.
  const [needsLight, setNeedsLight] = useState(false)
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- a new image or a fresh open gets a fresh load attempt; see #4407
    setImgError(false)
    setNeedsLight(false)
  }, [current?.src, open])

  // Zoom/pan: zoom 1 is the fitted image. Arrows navigate the set
  // while not zoomed in, and pan it once zoomed.
  const onUnzoomedArrow = useCallback(
    (key: 'ArrowLeft' | 'ArrowRight') => {
      if (!hasMultiple) return false
      if (key === 'ArrowLeft') goPrev()
      else goNext()
      return true
    },
    [hasMultiple, goPrev, goNext],
  )
  const zoomPan = useZoomPan({
    active: open,
    resetKey: current?.src,
    onUnzoomedArrow,
    onUnzoomedSwipe: (to) => (to === 'left' ? goNext() : goPrev()),
  })
  const { zoom, zoomed, dragging, setNode, setGestureNode, style, gestureHandlers } = zoomPan
  // A press on the ground, until it moves. A drag that ends there is no click on it, and its
  // captured pointer makes the ground the click's target wherever the press was.
  const groundPress = useRef<{ x: number; y: number } | null>(null)

  if (!current) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'bg-black border-0 shadow-none rounded-none p-0',
          'h-dvh max-h-none w-screen max-w-none sm:max-w-none',
          'flex items-center justify-center',
          '[&>[data-slot=dialog-close]]:text-white [&>[data-slot=dialog-close]]:hover:text-white/80',
        )}
        // Direct initial focus to the dialog container rather than the
        // first focusable control (the new zoom cluster). IconButton embeds a
        // Radix tooltip that opens on focus; an open tooltip is a DismissableLayer
        // that swallows Escape, so auto-focusing a zoom button would break the
        // lightbox's Escape-to-close. Focusing the content keeps the focus trap
        // intact while letting Escape reach the Dialog's own dismiss handler.
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus()
        }}
        // Opened from the image bubble, it must not end the block's edit (`useEditorBlur`).
        data-editor-portal
      >
        <DialogTitle className="sr-only">{current.alt}</DialogTitle>
        <DialogDescription className="sr-only">
          {t('lightbox.description', { filename: current.alt })}
        </DialogDescription>

        {imgError ? (
          <div
            className="flex max-w-[90vw] flex-col items-center gap-2 px-6 py-8 text-center text-white/80"
            data-testid="lightbox-image-error"
          >
            <p className="text-sm font-medium">{current.alt}</p>
            <p className="text-sm text-white/70">{t('lightbox.loadError')}</p>
            {onDownload && (
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={(e) => {
                  e.stopPropagation()
                  onDownload()
                }}
                data-testid="lightbox-error-download"
              >
                <Download aria-hidden="true" />
                {t('action.download')}
              </Button>
            )}
          </div>
        ) : (
          // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- the ground: Escape and the close button are its keyboard way out
          <div
            ref={setGestureNode}
            className={cn(
              'absolute inset-0 flex touch-none items-center justify-center select-none',
              zoomed && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
            )}
            {...gestureHandlers}
            onPointerDown={(e) => {
              const onGround = e.target === e.currentTarget
              groundPress.current = onGround ? { x: e.clientX, y: e.clientY } : null
              gestureHandlers.onPointerDown(e)
            }}
            onClick={(e) => {
              const press = groundPress.current
              if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) < CLICK_SLOP) {
                onOpenChange(false)
              }
            }}
            data-testid="lightbox-ground"
          >
            <img
              key={current.src}
              ref={setNode}
              src={current.src}
              alt={current.alt}
              // As large as it is drawn, so the pan stops at the picture's own edges.
              className={cn(
                'max-h-dvh max-w-[100vw] object-contain',
                needsLight && 'bg-white',
                !reducedMotion && !dragging && 'transition-transform',
              )}
              style={style}
              onLoad={(e) => setNeedsLight(isDarkInkOnClear(e.currentTarget))}
              onError={() => setImgError(true)}
              draggable={false}
              data-testid="lightbox-image"
            />
          </div>
        )}

        {/* It names keys, and on a phone it would lie over the counter. */}
        {!imgError && zoomed && !isTouch && (
          <span
            className="absolute top-4 left-4 rounded-md bg-black/60 px-2 py-1 text-xs text-white/80"
            data-testid="lightbox-zoom-badge"
            aria-live="polite"
          >
            {t('lightbox.zoom', { percent: Math.round(zoom * 100) })}
          </span>
        )}

        {!imgError && current.caption && (
          <p
            className="absolute bottom-20 left-1/2 w-max max-w-[calc(100%-2rem)] -translate-x-1/2 line-clamp-6 not-coarse:max-w-[calc(100%-10rem)] rounded-md bg-black/60 px-3 py-1.5 text-center text-sm text-white/90"
            data-testid="lightbox-caption"
          >
            {current.caption}
          </p>
        )}

        {/* #1104 — on-screen zoom cluster, hidden when there is no image to act on, and where two
            fingers zoom. */}
        {!imgError && !isTouch && (
          <ZoomControls
            zoomPan={zoomPan}
            resetLabel={t('lightbox.zoomReset')}
            testIdPrefix="lightbox"
            className="absolute bottom-4 left-4 dark:[&>button:not(:hover)]:bg-background"
          />
        )}

        {!imgError && hasMultiple && (
          <>
            <IconButton
              variant="outline"
              disabled={!canPrev}
              ariaLabel={t('lightbox.previous')}
              tooltip={t('lightbox.previous')}
              className={cn('absolute top-1/2 left-4 -translate-y-1/2 rounded-full', ON_PICTURE)}
              onClick={(e) => {
                e.stopPropagation()
                goPrev()
              }}
              data-testid="lightbox-prev"
            >
              <ChevronLeft />
            </IconButton>

            <IconButton
              variant="outline"
              disabled={!canNext}
              ariaLabel={t('lightbox.next')}
              tooltip={t('lightbox.next')}
              className={cn('absolute top-1/2 right-4 -translate-y-1/2 rounded-full', ON_PICTURE)}
              onClick={(e) => {
                e.stopPropagation()
                goNext()
              }}
              data-testid="lightbox-next"
            >
              <ChevronRight />
            </IconButton>

            <span
              className="absolute top-4 left-1/2 -translate-x-1/2 rounded-md bg-black/60 px-2 py-1 text-xs text-white/80"
              data-testid="lightbox-counter"
              aria-live="polite"
            >
              {t('lightbox.counter', { current: safeIndex + 1, total: count })}
            </span>
          </>
        )}

        {!imgError && onDownload && (
          <Button
            variant="outline"
            size="sm"
            className={cn('absolute right-4 bottom-4', ON_PICTURE)}
            onClick={(e) => {
              e.stopPropagation()
              onDownload()
            }}
            data-testid="lightbox-download"
          >
            <Download aria-hidden="true" />
            {t('action.download')}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}
