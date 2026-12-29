import { AlignCenter, AlignLeft, AlignRight } from 'lucide-react'
import type React from 'react'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useBatchPropertyRows } from '@/hooks/useBatchPropertyRows'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'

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
  // The batch this image's properties came from reads them again once one is written: page
  // mode hears of the write no other way.
  const batchProperties = useBatchPropertyRows()

  const handleWidth = useCallback(
    (value: string) => {
      onWidthChange(value)
      commands
        .setProperty(blockId, 'image_width', {
          value_text: value,
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
        .then(unwrap)
        .then(() => batchProperties?.invalidate(blockId))
        .catch((err) => {
          logger.warn('ImageResizeToolbar', 'property save failed', { blockId, value }, err)
          // Revert on failure — restore previous width
          onWidthChange(currentWidth)
          notify.error(t('imageResize.saveFailed'))
        })
    },
    [batchProperties, blockId, currentWidth, onWidthChange, t],
  )

  const handleAlign = useCallback(
    (value: ImageAlignment) => {
      onAlignmentChange(value)
      commands
        .setProperty(blockId, 'image_alignment', {
          value_text: value,
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
        .then(unwrap)
        .then(() => batchProperties?.invalidate(blockId))
        .catch((err) => {
          logger.warn('ImageResizeToolbar', 'alignment save failed', { blockId, value }, err)
          // Revert on failure — restore previous alignment
          onAlignmentChange(currentAlignment)
          notify.error(t('imageAlign.saveFailed'))
        })
    },
    [batchProperties, blockId, currentAlignment, onAlignmentChange, t],
  )

  return (
    <div
      className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 z-10 flex items-center gap-1 whitespace-nowrap rounded-md bg-popover border border-border shadow-(--shadow-floating) p-1"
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
  )
}
