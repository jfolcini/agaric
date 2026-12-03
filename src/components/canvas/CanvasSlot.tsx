/**
 * CanvasSlot — where `PageEditor` shows a canvas page (#7214): the canvas, loaded on first use so
 * its engine stays out of the bundle of a page that is not one.
 */

import type React from 'react'
import { lazy, Suspense } from 'react'

import type { CanvasViewProps } from '@/components/canvas/CanvasView'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'

const LazyCanvasView = lazy(() =>
  import('@/components/canvas/CanvasView').then((m) => ({ default: m.CanvasView })),
)

export function CanvasSlot(props: CanvasViewProps): React.ReactElement {
  return (
    <Suspense fallback={<LoadingSkeleton count={3} />}>
      <LazyCanvasView key={props.pageId} {...props} />
    </Suspense>
  )
}
