/**
 * SidePane — one page, read-only, or what a tag is on, to the right of the view.
 *
 * Desktop only. Everything a pane owns is its own here: its scroller, its
 * error boundary and its page store (`PageReader`), so nothing in it reads
 * the view's `#main-content`, header outlet or focus.
 */

import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import type React from 'react'
import { lazy, Suspense, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { FeatureErrorBoundary } from '@/components/common/FeatureErrorBoundary'
import { NewTabTarget } from '@/components/common/NewTabTarget'
import { PageReader } from '@/components/pages/PageReader'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useOpenPageOnClick } from '@/hooks/useOpenInBackgroundTab'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useSidePane } from '@/hooks/useSidePane'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { PREFERENCES, usePreference } from '@/lib/preferences'
import { queryClient } from '@/lib/query-client'
import { useResolveStore } from '@/stores/resolve'
import { useTabsStore } from '@/stores/tabs'

// Lazy: the shell holds this pane, and the tag view comes with the query table.
const TaggedItemsSection = lazy(() =>
  import('@/components/pages/TaggedItemsSection').then((m) => ({ default: m.TaggedItemsSection })),
)

/** The pane's share of the row it splits with the view, in percent. */
const MIN_SHARE = 20
const MAX_SHARE = 60
const KEYBOARD_STEP = 2

function clampShare(share: number): number {
  return Math.min(Math.max(share, MIN_SHARE), MAX_SHARE)
}

interface SidePaneProps {
  /** After Escape or the close button, so focus does not fall to `body` with the pane. */
  onClosed: () => void
}

export function SidePane({ onClosed }: SidePaneProps): React.ReactElement | null {
  const { t } = useTranslation()
  const pane = useSidePane()
  const phoneLayout = usePhoneLayout()
  const pageId = pane?.pageId ?? null
  const title = useResolveStore((s) => (pageId === null ? '' : s.resolveTitle(pageId)))
  const [share, setShare] = usePreference(PREFERENCES.sidePaneShare)
  const openPage = useOpenPageOnClick()

  if (pane === undefined || pageId === null || phoneLayout) return null

  const close = (): void => {
    pane.close()
    onClosed()
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape bubbles here from whatever in the pane holds focus; the landmark only routes the key and takes no focus itself
    <aside
      data-slot="side-pane"
      aria-label={t('sidePane.label', { title })}
      className="relative flex shrink-0 flex-col border-l bg-background"
      style={{ width: `${share}%` }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.stopPropagation()
        close()
      }}
    >
      <ResizeHandle share={share} onResize={(next) => setShare(clampShare(next))} />
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b px-4">
        <h2 className="flex min-w-0 flex-1">
          <NewTabTarget pageId={pageId} title={title}>
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 min-w-0 px-2 text-base font-medium"
              onClick={(e) => {
                openPage(e, pageId, title)
                if (!e.ctrlKey && !e.metaKey && !e.shiftKey) close()
              }}
            >
              <TruncatedText>{title}</TruncatedText>
            </Button>
          </NewTabTarget>
        </h2>
        <IconButton
          variant="ghost"
          size="icon-sm"
          tooltip={t('sidePane.close')}
          ariaLabel={t('sidePane.close')}
          onClick={close}
        >
          <X />
        </IconButton>
      </header>
      <ScrollArea
        className="flex-1"
        viewportClassName="p-(--pane-gutter)"
        // A page of plain text holds nothing focusable, and the keyboard must still scroll it.
        viewportProps={{ tabIndex: 0 }}
      >
        <FeatureErrorBoundary
          name="SidePane"
          nameKey="errorBoundary.section.sidePane"
          resetKey={pageId}
        >
          <PaneContent key={pageId} pageId={pageId} name={title} />
        </FeatureErrorBoundary>
      </ScrollArea>
    </aside>
  )
}

/** A page's blocks, or what a tag is on, since a tag has no blocks of its own. */
function PaneContent({ pageId, name }: { pageId: string; name: string }): React.ReactElement {
  const navigateToPage = useTabsStore((s) => s.navigateToPage)
  const openHere: NavigateToPageFn = (id, title = '', blockId) => navigateToPage(id, title, blockId)
  const { data: block } = useQuery(
    {
      queryKey: ['side-pane-block', pageId],
      queryFn: async () => unwrap(await commands.getBlock(pageId)),
    },
    queryClient,
  )
  if (block?.block_type !== 'tag') return <PageReader pageId={pageId} />
  return (
    <Suspense fallback={<LoadingSkeleton count={3} height="h-10" />}>
      <TaggedItemsSection tagId={pageId} tagName={name} onNavigateToPage={openHere} />
    </Suspense>
  )
}

function ResizeHandle({
  share,
  onResize,
}: {
  share: number
  onResize: (share: number) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const dragStart = useRef<{ x: number; share: number; rowWidth: number } | null>(null)
  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a focusable separator is the ARIA window splitter; <hr> takes no focus and no value
      role="separator"
      aria-orientation="vertical"
      aria-label={t('sidePane.resize')}
      aria-valuenow={Math.round(share)}
      aria-valuemin={MIN_SHARE}
      aria-valuemax={MAX_SHARE}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the window splitter is the one separator ARIA makes focusable, to resize from the keyboard
      tabIndex={0}
      className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize touch-none hover:bg-border focus-ring-visible coarse:hidden"
      onPointerDown={(e) => {
        const row = e.currentTarget.parentElement?.parentElement
        if (e.button !== 0 || !row) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        dragStart.current = { x: e.clientX, share, rowWidth: row.clientWidth }
      }}
      onPointerMove={(e) => {
        const start = dragStart.current
        if (start !== null) onResize(start.share + ((start.x - e.clientX) / start.rowWidth) * 100)
      }}
      onPointerUp={() => {
        dragStart.current = null
      }}
      onPointerCancel={() => {
        dragStart.current = null
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') onResize(share + KEYBOARD_STEP)
        else if (e.key === 'ArrowRight') onResize(share - KEYBOARD_STEP)
        else return
        e.preventDefault()
      }}
    />
  )
}
