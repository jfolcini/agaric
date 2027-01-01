/**
 * OutgoingLinks — what a page's blocks link to, beside its incoming
 * links and mentions: grouped by the page each target lives on, the targets
 * that do not resolve (trashed, purged, another space) in a group of their
 * own, page links and block references told apart by the kind toggle the
 * incoming links use. Each row names the linking block and jumps to it.
 *
 * Collapsed by default. Its first page is read as the page opens, the way the
 * other sections read their counts: it decides whether the section shows at
 * all and gives the header its count, and an expand then draws it with no
 * second read. Hidden when the page links nowhere.
 */

import { useInfiniteQuery } from '@tanstack/react-query'
import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  KindToggle,
  REFERENCE_CONTENT_CLASS,
  REFERENCE_CONTROLS_CLASS,
} from '@/components/backlinks/LinkedReferences'
import { renderReferenceText } from '@/components/backlinks/reference-text'
import {
  CollapsibleGroupList,
  GROUP_HEADER_CLASS,
  GROUP_LIST_CLASS,
  REFERENCE_TEXT_CLASS,
} from '@/components/common/CollapsibleGroupList'
import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { EmptyState } from '@/components/common/EmptyState'
import { ListViewState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { SectionCount } from '@/components/ui/section-count'
import { useInvalidateOnGraphStructure } from '@/hooks/useInvalidateOnGraphStructure'
import { useLoadMore } from '@/hooks/useLoadMore'
import { useReferenceControls } from '@/hooks/useReferenceControls'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { unwrap } from '@/lib/app-error'
import type { LinkKind, OutgoingLinkRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

export interface OutgoingLinksProps {
  pageId: string
  pageTitle: string
  onNavigateToPage?: NavigateToPageFn | undefined
}

/** The group key of the unresolved targets; no page id is empty. */
const UNRESOLVED = ''

interface LinkGroup {
  page_id: string
  page_title: string | null
  blocks: (OutgoingLinkRow & { id: string })[]
}

/** The rows in their order, each run of one target page a group. */
function groupRows(rows: OutgoingLinkRow[], unresolvedTitle: string): LinkGroup[] {
  const groups = new Map<string, LinkGroup>()
  for (const row of rows) {
    const key = row.target_page_id ?? UNRESOLVED
    let group = groups.get(key)
    if (!group) {
      group = {
        page_id: key,
        page_title: key === UNRESOLVED ? unresolvedTitle : row.target_page_title,
        blocks: [],
      }
      groups.set(key, group)
    }
    group.blocks.push({ ...row, id: `${row.source_id}:${row.target_id}` })
  }
  return [...groups.values()]
}

export function OutgoingLinks({
  pageId,
  pageTitle,
  onNavigateToPage,
}: OutgoingLinksProps): React.ReactElement | null {
  const { t } = useTranslation()
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const [collapsed, setCollapsed] = useState(true)
  const [kind, setKind] = useState<LinkKind | null>(null)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  // Another page opens collapsed, every kind, as a page opens (a render-phase reset).
  const [panelForPage, setPanelForPage] = useState(pageId)
  if (panelForPage !== pageId) {
    setPanelForPage(pageId)
    setCollapsed(true)
    setKind(null)
    setExpandedGroups({})
  }
  const callbacks = useRichContentCallbacks()

  const prefix = useMemo(() => ['outgoingLinks', spaceId, pageId], [spaceId, pageId])
  // A save that adds or drops a link bumps the counter once its command has
  // answered, and the command writes the page's `block_links` rows in its own
  // transaction, so the refetch reads them.
  useInvalidateOnGraphStructure(prefix)
  const { data, isLoading, isError, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useInfiniteQuery(
      {
        queryKey: [...prefix, kind],
        queryFn: async ({ pageParam }) =>
          unwrap(
            await commands.listOutgoingLinks(
              pageId,
              kind,
              pageParam,
              PAGINATION_LIMIT,
              requireActiveScope(spaceId as string),
            ),
          ),
        initialPageParam: null as string | null,
        getNextPageParam: (last) => (last.has_more ? last.next_cursor : null),
        enabled: spaceId !== null,
        // Re-keys while mounted: a key it returns to is read again (`useInvalidateOnCounter`).
        staleTime: 0,
      },
      queryClient,
    )

  const loadMore = useLoadMore({ data, fetchNextPage }, [...prefix, kind])

  const rows = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data])
  const groups = useMemo(() => groupRows(rows, t('outgoingLinks.unresolved')), [rows, t])

  // Hidden until the first read for this page lands, and while the page links
  // nowhere. A chosen kind keeps the section, so the toggle stays to go back to All.
  const [settledFor, setSettledFor] = useState<string | null>(null)
  const showControls = useReferenceControls(pageId, rows.length, kind !== null)
  if (!isLoading && settledFor !== pageId) setSettledFor(pageId)
  if (settledFor !== pageId || spaceId === null) return null
  if (!isLoading && !isError && rows.length === 0 && kind === null) return null

  // A count of 0 over the skeleton or the retry card would claim what neither knows.
  const header =
    (isLoading || isError) && rows.length === 0 ? (
      t('outgoingLinks.header')
    ) : (
      <span>
        <SectionCount
          label={t('outgoingLinks.header')}
          // More links than loaded: the count is a floor, "50+".
          count={hasNextPage ? `${rows.length}+` : rows.length}
        />
      </span>
    )

  return (
    <section
      className="outgoing-links"
      data-testid="outgoing-links"
      aria-label={t('outgoingLinks.header')}
    >
      <CollapsiblePanelHeader
        isCollapsed={collapsed}
        onToggle={() => setCollapsed((c) => !c)}
        className="outgoing-links-header"
      >
        {header}
      </CollapsiblePanelHeader>
      {!collapsed && (
        <>
          {showControls && (
            <div className={REFERENCE_CONTROLS_CLASS}>
              <KindToggle kind={kind} onKindChange={setKind} />
            </div>
          )}
          <ListViewState
            loading={isLoading}
            items={groups}
            empty={<EmptyState compact headingLevel="p" message={t('outgoingLinks.empty')} />}
            error={isError && t('outgoingLinks.loadFailed')}
            onRetry={() => void refetch()}
          >
            {() => (
              <div className={REFERENCE_CONTENT_CLASS}>
                <CollapsibleGroupList
                  groups={groups}
                  expandedGroups={expandedGroups}
                  onToggleGroup={(id) =>
                    setExpandedGroups((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }))
                  }
                  defaultExpanded
                  untitledLabel={t('references.untitled')}
                  groupClassName="outgoing-links-group"
                  headerClassName={cn('outgoing-links-group-header', GROUP_HEADER_CLASS)}
                  listClassName={GROUP_LIST_CLASS}
                  listAriaLabel={(title) => t('outgoingLinks.listLabel', { title })}
                  renderBlock={(link) => (
                    <li key={link.id} className="border-b last:border-b-0">
                      <button
                        type="button"
                        className="flex w-full min-w-0 items-center px-2 py-1.5 text-left text-block-sm hover:bg-accent/50 active:bg-accent focus-ring-visible focus-visible:-outline-offset-3 coarse:min-h-(--touch-target)"
                        onClick={() => onNavigateToPage?.(pageId, pageTitle, link.source_id)}
                      >
                        <span className={REFERENCE_TEXT_CLASS}>
                          {link.source_content
                            ? renderReferenceText(link.source_content, {
                                interactive: false,
                                inline: true,
                                anchorRefId: link.target_id,
                                ...callbacks,
                              })
                            : t('references.empty')}
                        </span>
                      </button>
                    </li>
                  )}
                />
                <LoadMoreButton
                  hasMore={hasNextPage}
                  loading={isFetchingNextPage}
                  onLoadMore={loadMore}
                  label={t('references.loadMore')}
                />
              </div>
            )}
          </ListViewState>
        </>
      )}
    </section>
  )
}
