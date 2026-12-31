import { AlignCenter, AlignLeft, AlignRight } from 'lucide-react'
import type React from 'react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useSaveImageProperty } from '@/hooks/useSaveImageProperty'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { scrollParentY } from '@/lib/scroll-parent'
import { cn } from '@/lib/utils'

/** Width presets for image resize controls. */
export const IMAGE_WIDTH_PRESETS = [
  { label: 'imageResize.small', value: '25' },
  { label: 'imageResize.medium', value: '50' },
  { label: 'imageResize.large', value: '75' },
  { label: 'imageResize.full', value: '100' },
] as const

/** Numeric preset widths, the shared source of truth for resize snapping. */
export const IMAGE_WIDTH_PRESET_VALUES = IMAGE_WIDTH_PRESETS.map((p) => Number(p.value))

/**
 * Snap a free-form width percentage (e.g. from inline drag-to-resize)
 * to the nearest configured preset, returned as the same string form
 * stored in the `image_width` property. Ties resolve to the smaller preset.
 */
export function snapToPreset(pct: number): string {
  let best = IMAGE_WIDTH_PRESET_VALUES[0]
  let bestDist = Number.POSITIVE_INFINITY
  for (const preset of IMAGE_WIDTH_PRESET_VALUES) {
    const dist = Math.abs(preset - pct)
    if (dist < bestDist) {
      bestDist = dist
      best = preset
    }
  }
  return String(best)
}

/** Alignment options (#212 item 4). Default is `center`. */
export type ImageAlignment = 'left' | 'center' | 'right'

export const IMAGE_ALIGNMENTS = [
  { label: 'imageAlign.left', value: 'left', Icon: AlignLeft },
  { label: 'imageAlign.center', value: 'center', Icon: AlignCenter },
  { label: 'imageAlign.right', value: 'right', Icon: AlignRight },
] as const

/** Default image alignment when no `image_alignment` property is set. */
export const DEFAULT_IMAGE_ALIGNMENT: ImageAlignment = 'center'

/** The room the bar keeps from the edges of what scrolls, in CSS px. */
const BAR_ROOM = 4

/** Floating toolbar for resizing and aligning images via presets. */
export function ImageResizeToolbar({
  blockId,
  currentWidth,
  onWidthChange,
  currentAlignment,
  onAlignmentChange,
}: {
  blockId: string
  currentWidth: string
  onWidthChange: (width: string) => void
  currentAlignment: ImageAlignment
  onAlignmentChange: (alignment: ImageAlignment) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const saveProperty = useSaveImageProperty(blockId)

  // Inside the picture where it fits, clear of the line's words. A finger opens the bar with the
  // arrows in the picture's corner, which it would cover there. The place is chosen once: a smaller
  // size would else take the bar from under the mouse that chose it.
  const [above, setAbove] = useState(useIsTouch())
  const barRef = useRef<HTMLDivElement>(null)
  const place = useCallback((bar: HTMLDivElement | null) => {
    barRef.current = bar
    const picture = bar?.parentElement
    if (picture && bar.offsetWidth > picture.clientWidth) setAbove(true)
  }, [])
  // Over the middle of its picture, but never past the edge of the view, where a small picture at
  // the side of a phone would have it. After each render, as a new size or place moves the picture,
  // and as the view's own size changes: a phone turned, the side pane dragged wider.
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const scrolling = scrollParentY(bar) ?? document.documentElement
    const fit = () => {
      const view = scrolling.getBoundingClientRect()
      bar.style.maxWidth = `${view.width - 2 * BAR_ROOM}px`
      bar.style.transform = ''
      const { left, right } = bar.getBoundingClientRect()
      const shift = Math.max(
        view.left + BAR_ROOM - left,
        Math.min(0, view.right - BAR_ROOM - right),
      )
      if (shift !== 0) bar.style.transform = `translateX(${shift}px)`
    }
    fit()
    const resized = new ResizeObserver(fit)
    resized.observe(scrolling)
    return () => resized.disconnect()
  })

  const handleWidth = useCallback(
    (value: string) => {
      onWidthChange(value)
      saveProperty('image_width', value).catch((err) => {
        logger.warn('ImageResizeToolbar', 'property save failed', { blockId, value }, err)
        // Revert on failure — restore previous width
        onWidthChange(currentWidth)
        notify.error(t('imageResize.saveFailed'))
      })
    },
    [saveProperty, blockId, currentWidth, onWidthChange, t],
  )

  const handleAlign = useCallback(
    (value: ImageAlignment) => {
      onAlignmentChange(value)
      saveProperty('image_alignment', value).catch((err) => {
        logger.warn('ImageResizeToolbar', 'alignment save failed', { blockId, value }, err)
        // Revert on failure — restore previous alignment
        onAlignmentChange(currentAlignment)
        notify.error(t('imageAlign.saveFailed'))
      })
    },
    [saveProperty, blockId, currentAlignment, onAlignmentChange, t],
  )

  return (
    // Above the picture, padding and no margin bridges the gap: the bar goes when the mouse leaves
    // the picture and everything in it.
    <div
      ref={place}
      className={cn(
        'absolute left-1/2 z-10 w-max -translate-x-1/2',
        above ? 'bottom-full pb-2' : 'top-2',
      )}
    >
      <div
        // Two lines in a view too narrow for one.
        className="flex flex-wrap items-center gap-1 whitespace-nowrap rounded-md bg-popover border border-border shadow-(--shadow-floating) p-1"
        data-testid="image-resize-toolbar"
      >
        <ToggleGroup
          type="single"
          size="sm"
          aria-label={t('imageResize.toolbar')}
          value={currentWidth}
          onValueChange={(value: string) => {
            if (value) handleWidth(value)
          }}
        >
          {IMAGE_WIDTH_PRESETS.map((preset) => (
            <ToggleGroupItem
              key={preset.value}
              value={preset.value}
              aria-label={t(preset.label)}
              data-testid={`image-resize-${preset.value}`}
            >
              {`${preset.value}%`}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <ToggleGroup
          type="single"
          size="sm"
          aria-label={t('imageAlign.toolbar')}
          value={currentAlignment}
          onValueChange={(value: string) => {
            if (value) handleAlign(value as ImageAlignment)
          }}
        >
          {IMAGE_ALIGNMENTS.map(({ label, value, Icon }) => (
            <ToggleGroupItem
              key={value}
              value={value}
              aria-label={t(label)}
              data-testid={`image-align-${value}`}
            >
              <Icon className="size-4" aria-hidden="true" />
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </div>
  )
}
