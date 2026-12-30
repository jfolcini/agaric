/**
 * ZoomControls — the on-screen zoom cluster for a `useZoomPan` surface
 * and the canvas. The 100% button shows the zoom there is. Each button's accessible name and
 * tooltip carry its keyboard binding; the surfaces share the graph's `+/-/0`
 * bindings, so they reuse the `graphZoom*` shortcut ids.
 */

import { Maximize2, Minus, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { IconButton } from '@/components/ui/icon-button'
import type { useZoomPan } from '@/hooks/useZoomPan'
import { getShortcutKeys } from '@/lib/keyboard-config'
import { cn } from '@/lib/utils'

/** Append the current binding, if any, so the hotkey is in the accessible name. */
function withShortcut(label: string, shortcutId: string): string {
  const keys = getShortcutKeys(shortcutId)
  return keys ? `${label} (${keys})` : label
}

/** What the cluster reads and drives of a zoom surface. */
export type ZoomControlsTarget = Pick<
  ReturnType<typeof useZoomPan>,
  'zoom' | 'zoomed' | 'canZoomIn' | 'zoomBy' | 'zoomTo' | 'resetZoom'
> & {
  /** Where the fitted view is not the furthest out: whether there is further out to go. */
  canZoomOut?: boolean | undefined
}

export interface ZoomControlsProps {
  zoomPan: ZoomControlsTarget
  /** Label of the button that returns to the fitted view. */
  resetLabel: string
  /** The fitted view's shortcut id, where the surface gives `0` to 100% instead. */
  resetShortcut?: string | undefined
  /** Adds a 100% button, for a surface whose zoom 1 is the content's natural size. */
  actualSize?: boolean | undefined
  /** The 100% button's label, where its shortcut would follow the default's own parentheses. */
  actualSizeLabel?: string | undefined
  /** The 100% button's shortcut id, where the surface has one. */
  actualSizeShortcut?: string | undefined
  testIdPrefix: string
  className?: string | undefined
}

export function ZoomControls({
  zoomPan,
  resetLabel,
  resetShortcut = 'graphZoomReset',
  actualSize = false,
  actualSizeLabel,
  actualSizeShortcut,
  testIdPrefix,
  className,
}: ZoomControlsProps): React.ReactElement {
  const { t } = useTranslation()
  const actualLabel = actualSizeLabel ?? t('diagramViewer.actualSize')
  const { zoom, zoomed, canZoomIn, canZoomOut = zoomed, zoomBy, zoomTo, resetZoom } = zoomPan
  const step = (e: React.MouseEvent, action: () => void) => {
    e.stopPropagation()
    action()
  }
  return (
    // On touch each button's tap area is `--touch-target` high: the wider gap keeps them apart.
    <div
      className={cn('flex flex-col gap-1 coarse:gap-2', className)}
      data-testid={`${testIdPrefix}-zoom-controls`}
    >
      <IconButton
        variant="outline"
        disabled={!canZoomIn}
        onClick={(e) => step(e, () => zoomBy(0.25))}
        tooltip={t('lightbox.zoomIn')}
        ariaLabel={withShortcut(t('lightbox.zoomIn'), 'graphZoomIn')}
        shortcut={getShortcutKeys('graphZoomIn')}
        data-testid={`${testIdPrefix}-zoom-in`}
      >
        <Plus />
      </IconButton>
      <IconButton
        variant="outline"
        disabled={!canZoomOut}
        onClick={(e) => step(e, () => zoomBy(-0.25))}
        tooltip={t('lightbox.zoomOut')}
        ariaLabel={withShortcut(t('lightbox.zoomOut'), 'graphZoomOut')}
        shortcut={getShortcutKeys('graphZoomOut')}
        data-testid={`${testIdPrefix}-zoom-out`}
      >
        <Minus />
      </IconButton>
      <IconButton
        variant="outline"
        disabled={!zoomed}
        onClick={(e) => step(e, resetZoom)}
        tooltip={resetLabel}
        ariaLabel={withShortcut(resetLabel, resetShortcut)}
        shortcut={getShortcutKeys(resetShortcut)}
        data-testid={`${testIdPrefix}-zoom-reset`}
      >
        <Maximize2 />
      </IconButton>
      {actualSize && (
        <IconButton
          variant="outline"
          disabled={zoom === 1}
          onClick={(e) => step(e, () => zoomTo(1))}
          tooltip={actualLabel}
          ariaLabel={
            actualSizeShortcut ? withShortcut(actualLabel, actualSizeShortcut) : actualLabel
          }
          {...(actualSizeShortcut ? { shortcut: getShortcutKeys(actualSizeShortcut) } : {})}
          data-testid={`${testIdPrefix}-zoom-actual`}
        >
          <span aria-hidden="true" className="text-xs tracking-tighter tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
        </IconButton>
      )}
    </div>
  )
}
