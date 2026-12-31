/**
 * TrashListView — presentational shell for the trash listbox.
 *
 * Wraps ListViewState (loading skeleton + empty-state, or "no match" for a
 * search) and renders one TrashRowItem per block. Extracted from TrashView.tsx so the
 * orchestrator only composes the filter bar / toolbar / list / dialogs.
 *
 * Virtualized: each `TrashRowItem` runs a heavy
 * `renderRichContent` parse plus two `TooltipProvider`s, so rendering
 * hundreds of trashed rows with a plain `.map()` janked — especially on
 * Android. The list now windows through `@tanstack/react-virtual`, the
 * SAME primitive AgendaResults / DuePanel / DonePanel / PageBrowser use
 * (mirrors DonePanel: `ScrollArea` viewport as the scroll element,
 * absolute-positioned rows inside a sized spacer, `measureElement` for
 * post-paint height correction, `overscan: 5`). Selection, actions,
 * keyboard-focus wiring (`aria-activedescendant` / `data-trash-item`)
 * and the empty / no-match states are preserved.
 */

import { useVirtualizer } from '@tanstack/react-virtual'
import { Search, Trash2, X } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ListViewState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { TrashRowItem } from '@/components/TrashView/TrashRowItem'
import type { TrashRow } from '@/components/TrashView/TrashRowItem'
import { Button } from '@/components/ui/button'
import { listCardVariants } from '@/components/ui/list-item'
import { ViewListScrollArea } from '@/components/ui/scroll-area'
import { useFocusNear } from '@/hooks/useFocusNear'
import type { RichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import type { BlockRow } from '@/lib/bindings'
import { TOMBSTONE_RETENTION_DAYS } from '@/lib/bindings'
import type { UiCopy } from '@/lib/i18n'

// Estimated row height in CSS px. A trash row is a `listRowVariants` row
// with content + relative-date + optional breadcrumb; ~72px is the common
// single-line case. Like DonePanel / PageBrowser, the absolutely-positioned
// virtual rows render flush, told apart by the row's divider (a margin
// would be excluded from `measureElement`'s `offsetHeight`, drifting the
// offsets). `measureElement` corrects this estimate to the actual height
// after first paint (wrapped content / breadcrumb grow it).
const ESTIMATED_ROW_HEIGHT = 72

interface TrashListViewProps {
  blocks: TrashRow[]
  loading: boolean
  /**
   * Translated message when the trash load SETTLED IN FAILURE.
   * Without it, `list_trash` failing painted "Trash is empty", which a user
   * can reasonably read as "my deleted items were purged".
   */
  loadError?: UiCopy | false | undefined
  /** Re-run the failed trash load. Rendered as the error card's Retry. */
  onRetryLoad?: (() => void) | undefined
  debouncedFilter: string
  hasMore: boolean
  onLoadMore: () => void
  focusedIndex: number
  selectedIds: Set<string>
  descendantCounts: Record<string, number>
  callbacks: RichContentCallbacks
  onTagClick: (tagId: string) => void
  onClearFilter: () => void
  onRowClick: (id: string, e: React.MouseEvent) => void
  onToggleSelection: (id: string) => void
  onRestore: (block: BlockRow) => void
  onRequestPurge: (id: string) => void
  getPageLabel: (block: BlockRow) => string | null
  /**
   * Ref to the scroll viewport (the element that actually scrolls). The
   * orchestrator (`TrashView`) reads `[data-trash-item]` rows under this
   * node to scroll the keyboard-focused row into view, so it must point at
   * the element that contains the virtualized rows.
   */
  ref?: React.Ref<HTMLDivElement>
}

export function TrashListView({
  blocks,
  loading,
  loadError,
  onRetryLoad,
  debouncedFilter,
  hasMore,
  onLoadMore,
  focusedIndex,
  selectedIds,
  descendantCounts,
  callbacks,
  onTagClick,
  onClearFilter,
  onRowClick,
  onToggleSelection,
  onRestore,
  onRequestPurge,
  getPageLabel,
  ref,
}: TrashListViewProps): React.ReactElement {
  const { t } = useTranslation()
  const rowsRef = useFocusNear<HTMLDivElement>('[data-trash-item]', (row) =>
    blocks.some((block) => row.id === `trash-item-${block.id}`),
  )

  // Internal scroll-element ref for the virtualizer. The forwarded `ref`
  // is wired to the same viewport via `ScrollArea.viewportRef` so the
  // orchestrator keeps observing the scrolling node.
  const scrollParentRef = useRef<HTMLDivElement>(null)

  const estimateSize = useCallback(() => ESTIMATED_ROW_HEIGHT, [])

  // oxlint-disable-next-line react/incompatible-library -- the Compiler skips this component, and `TrashRowItem` is not `memo`, so the `VirtualItem` fields and once-bound `measureElement` it receives are re-read every render
  const virtualizer = useVirtualizer({
    count: blocks.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize,
    overscan: 5,
    getItemKey: (index) => blocks[index]?.id ?? index,
  })

  // Keep the keyboard-focused row in view (mirrors DonePanel /
  // PageBrowser). With virtualization a programmatic focus jump (Home /
  // End / PageDown) can land on a row outside the current window, so the
  // orchestrator's old "querySelectorAll('[data-trash-item]')[focusedIndex]
  // .scrollIntoView()" — which indexes into the *windowed* DOM slice, not
  // the absolute list — can no longer find the target. `scrollToIndex`
  // walks the virtualizer to the absolute index and mounts the row.
  // Only a move scrolls: Load more grows the list under a still cursor, and
  // the list stays where the wheel left it.
  const scrolledIndexRef = useRef(focusedIndex)
  useEffect(() => {
    if (focusedIndex === scrolledIndexRef.current) return
    scrolledIndexRef.current = focusedIndex
    if (focusedIndex < 0 || focusedIndex >= blocks.length) return
    virtualizer.scrollToIndex(focusedIndex, { align: 'auto' })
  }, [focusedIndex, blocks.length, virtualizer])

  return (
    <ListViewState
      loading={loading}
      error={loadError}
      onRetry={onRetryLoad}
      items={blocks}
      skeleton={<LoadingSkeleton count={2} height="h-14" className="trash-view-loading" />}
      empty={
        debouncedFilter ? (
          <EmptyState
            icon={Search}
            message={t('trash.noMatchMessage')}
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={onClearFilter}
                data-testid="trash-clear-filter-btn"
              >
                <X />
                {t('trash.clearFilter')}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Trash2}
            picture="trash"
            message={t('trash.emptyMessage')}
            description={t('trash.retention', { days: TOMBSTONE_RETENTION_DAYS })}
          />
        )
      }
    >
      {() => (
        <>
          <ViewListScrollArea
            className={listCardVariants()}
            viewportRef={(node: HTMLDivElement | null) => {
              scrollParentRef.current = node
              if (typeof ref === 'function') ref(node)
              else if (ref) (ref as React.RefObject<HTMLDivElement | null>).current = node
            }}
            viewportClassName="trash-view-scroll"
            viewportProps={{
              className: 'trash-view-list',
              role: 'grid',
              'aria-label': t('trash.listLabel'),
              tabIndex: 0,
              ...(focusedIndex >= 0 && blocks[focusedIndex]
                ? { 'aria-activedescendant': `trash-item-${blocks[focusedIndex].id}` }
                : {}),
            }}
          >
            {/* Sized spacer: total height of all rows so the scrollbar
                  reflects the full list while only the windowed slice is
                  mounted. Each `TrashRowItem` is itself absolutely
                  positioned at its virtual offset (mirrors DonePanel /
                  PageBrowser, where the `role="row"` element IS the
                  positioned + measured node so it stays a direct grid child). */}
            <div
              ref={rowsRef}
              className="trash-view-list-inner relative"
              style={{ height: `${virtualizer.getTotalSize()}px`, width: '100%' }}
            >
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const block = blocks[virtualRow.index]
                if (!block) return null
                return (
                  <TrashRowItem
                    key={virtualRow.key}
                    block={block}
                    isSelected={selectedIds.has(block.id)}
                    isFocused={virtualRow.index === focusedIndex}
                    pageLabel={getPageLabel(block)}
                    descendantCount={descendantCounts[block.id] ?? 0}
                    callbacks={callbacks}
                    onTagClick={onTagClick}
                    onRowClick={onRowClick}
                    onToggleSelection={onToggleSelection}
                    onRestore={onRestore}
                    onRequestPurge={onRequestPurge}
                    rowRef={virtualizer.measureElement}
                    dataIndex={virtualRow.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                  />
                )
              })}
            </div>
          </ViewListScrollArea>
          <LoadMoreButton hasMore={hasMore} loading={loading} onLoadMore={onLoadMore} />
        </>
      )}
    </ListViewState>
  )
}
