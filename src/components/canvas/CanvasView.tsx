/**
 * CanvasView — a page drawn as a canvas (#7214): its top-level blocks as cards on a surface that
 * pans and zooms. It replaces the page's `BlockTree`, as page mode does, and is read-only: the
 * Blocks view edits the same blocks.
 */

import { StickyNote } from 'lucide-react'
import type React from 'react'
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { type CardResolvers, CardView } from '@/components/canvas/CardView'
import { CanvasStore } from '@/components/canvas/engine/store'
import { useCanvasController } from '@/components/canvas/engine/useCanvasController'
import { useCanvasData } from '@/components/canvas/useCanvasData'
import { EmptyState } from '@/components/common/EmptyState'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { ZoomControls } from '@/components/rendering/ZoomControls'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { unresolvedBlockLabel, unresolvedTagLabel } from '@/lib/block-title'
import { usePageBlockStore } from '@/stores/page-blocks'

export interface CanvasViewProps {
  pageId: string
  pageTitle: string
}

function useCardResolvers(): CardResolvers {
  const { resolveBlockTitle, resolveTagName, resolveBlockStatus, resolveTagStatus } =
    useRichContentCallbacks()
  return useMemo(
    () => ({
      title: (id) => resolveBlockTitle(id) ?? unresolvedBlockLabel(id),
      tagName: (id) => resolveTagName(id) ?? unresolvedTagLabel(id),
      status: resolveBlockStatus,
      tagStatus: resolveTagStatus,
    }),
    [resolveBlockTitle, resolveTagName, resolveBlockStatus, resolveTagStatus],
  )
}

function CanvasSurface({ store, pageTitle }: { store: CanvasStore; pageTitle: string }) {
  const { t } = useTranslation()
  const controller = useCanvasController(store)
  const subscribe = useCallback((notify: () => void) => store.subscribe('order', notify), [store])
  const order = useSyncExternalStore(subscribe, () => store.order)
  const resolve = useCardResolvers()
  return (
    <div className="relative min-h-80 flex-1">
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the canvas is an application widget: it takes the zoom and pan keys itself */}
      <div
        ref={controller.viewportRef}
        role="application"
        aria-roledescription={t('canvas.roleDescription')}
        aria-label={t('canvas.label', { title: pageTitle })}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the same widget: its keys act only while it has focus
        tabIndex={0}
        // `overflow-clip`, not `hidden`: a hidden box can still be scrolled by `focus()` or
        // `scrollIntoView`, which would move the world behind the camera's back.
        className="absolute inset-0 touch-none overflow-clip rounded-lg border border-border bg-background bg-[radial-gradient(circle,color-mix(in_oklch,var(--muted-foreground)_35%,transparent)_1.2px,transparent_1.3px)] select-none focus-ring-visible data-pan:cursor-grab"
        data-overflow-clip="intentional"
        data-testid="canvas-viewport"
        onKeyDown={controller.onKeyDown}
        onKeyUp={controller.onKeyUp}
        onBlur={controller.onBlur}
      >
        <div
          ref={controller.worldRef}
          className="absolute top-0 left-0 origin-top-left"
          data-testid="canvas-world"
        >
          {controller.visible.map((id) => (
            <CardView
              key={id}
              store={store}
              id={id}
              resolve={resolve}
              far={controller.far}
              measure={controller.measure}
            />
          ))}
        </div>
      </div>
      {order.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <EmptyState
            icon={StickyNote}
            message={t('canvas.empty')}
            description={t('canvas.emptyHint')}
          />
        </div>
      )}
      <ZoomControls
        zoomPan={controller.zoomControls}
        resetLabel={t('graph.zoomReset')}
        resetShortcut="canvasFit"
        actualSize
        actualSizeLabel={t('canvas.zoomActual')}
        actualSizeShortcut="canvasActualSize"
        testIdPrefix="canvas"
        // On touch each button's tap area is `--touch-target` high: the wider gap keeps them apart.
        className="absolute right-3 bottom-3 flex flex-col gap-1 coarse:gap-2"
      />
    </div>
  )
}

export function CanvasView({ pageId, pageTitle }: CanvasViewProps): React.ReactElement {
  const { t } = useTranslation()
  // One store for this view's life: it holds nothing that outlives the view.
  const [store] = useState(() => new CanvasStore())
  const ready = useCanvasData(pageId, store)
  const shown = usePageBlockStore((s) => s.blocks.length)
  const truncatedTotal = usePageBlockStore((s) => s.truncatedTotal)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="canvas-view">
      {/* The page was cut at the subtree cap; the outline says the same (`BlockTree`). */}
      {truncatedTotal != null && (
        <output
          data-testid="page-truncated-notice"
          className="block rounded-lg border border-alert-warning-border bg-alert-warning p-3 text-sm text-alert-warning-foreground"
        >
          {t('blockTree.truncatedNotice', { shown, total: truncatedTotal })}
        </output>
      )}
      {ready ? (
        <CanvasSurface store={store} pageTitle={pageTitle} />
      ) : (
        <LoadingSkeleton count={3} data-testid="canvas-loading" />
      )}
    </div>
  )
}
