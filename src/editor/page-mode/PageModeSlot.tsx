/**
 * PageModeSlot — where `PageEditor` or `DayPageEditor` shows page mode: the editor,
 * loaded once the app is idle so TipTap stays off the startup path.
 */

import type React from 'react'
import { Suspense, use } from 'react'

import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { ShownContext } from '@/editor/page-mode/ModeSwap'
import type { PageModeBlocker } from '@/editor/page-mode/page-mode-fit'
import type { PageModeOpening } from '@/editor/page-mode/page-mode-switch'
import type { PageModeEditorHandle } from '@/editor/page-mode/PageModeEditor'
import type { NavigateToPageFn } from '@/lib/block-events'
import { lazyPart } from '@/lib/lazy-with-preload'

const LazyPageModeEditor = lazyPart(() =>
  import('@/editor/page-mode/PageModeEditor').then((m) => ({ default: m.PageModeEditor })),
)

/** Load page mode's code: `usePageMode` does at idle, and before it switches to it. */
export const loadPageMode = LazyPageModeEditor.preload

export interface PageModeSlotProps {
  pageId: string
  /** False until the page is known to be editable (not a tag's page). */
  ready: boolean
  onBlocked: (blocker: PageModeBlocker) => void
  editorRef: React.RefObject<PageModeEditorHandle | null>
  opening: PageModeOpening | null
  onNavigateToPage?: NavigateToPageFn | undefined
  /** Edit as Markdown, from page mode's footer; none where the page has no Markdown mode. */
  onEditSource?: (() => void) | undefined
  /** A block's reference count was activated. */
  onOpenReferences?: ((blockId: string) => void) | undefined
}

export function PageModeSlot({
  pageId,
  ready,
  onBlocked,
  editorRef,
  opening,
  onNavigateToPage,
  onEditSource,
  onOpenReferences,
}: PageModeSlotProps): React.ReactElement {
  const onShown = use(ShownContext)
  const loading = <LoadingSkeleton count={3} />
  if (!ready) return loading
  return (
    <Suspense fallback={loading}>
      <LazyPageModeEditor
        key={pageId}
        pageId={pageId}
        onBlocked={onBlocked}
        onNavigateToPage={onNavigateToPage}
        opening={opening}
        onEditSource={onEditSource}
        onOpenReferences={onOpenReferences}
        onShown={onShown}
        ref={editorRef}
      />
    </Suspense>
  )
}
