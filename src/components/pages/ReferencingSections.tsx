/**
 * ReferencingSections — the other side of a page reference: what holds this
 * page under a property, one section per key (*#book · Author* on the page of
 * a person), newest first. Read from the values, stored nowhere; a page no
 * property names shows nothing.
 */

import { useQuery } from '@tanstack/react-query'
import type React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { REFERENCE_CONTENT_CLASS } from '@/components/backlinks/LinkedReferences'
import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { ListViewState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { BlockListItem } from '@/components/editor/BlockListItem'
import { ofType, useQueryRows } from '@/components/pages/use-query-rows'
import { SectionCount } from '@/components/ui/section-count'
import { tagText } from '@/editor/source-buffer-pickers'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useInvalidateOnCounter } from '@/hooks/useInvalidateOnCounter'
import { useKeyboardNavigableList } from '@/hooks/useKeyboardNavigableList'
import { unwrap } from '@/lib/app-error'
import { commands, type ReferencingKey } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { logger } from '@/lib/logger'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { formatPropertyName } from '@/lib/property-utils'
import { queryClient } from '@/lib/query-client'

const REFERENCING_KEY = ['referencing'] as const

export interface ReferencingSectionsProps {
  pageId: string
  onNavigateToPage?: NavigateToPageFn | undefined
}

export function ReferencingSections({
  pageId,
  onNavigateToPage,
}: ReferencingSectionsProps): React.ReactElement {
  const { invalidationKey } = useBlockPropertyEvents()
  useInvalidateOnCounter(invalidationKey, REFERENCING_KEY)
  // A sync or MCP write can set the property on anything while this page is open.
  useEffect(
    () =>
      subscribeToNameChanges((change) => {
        if (change.kind === 'invalidated') {
          void queryClient.invalidateQueries({ queryKey: REFERENCING_KEY })
        }
      }),
    [],
  )
  const { data: keys = [] } = useQuery(
    {
      queryKey: [...REFERENCING_KEY, pageId],
      staleTime: 0,
      queryFn: async (): Promise<ReferencingKey[]> => {
        try {
          return unwrap(await commands.listReferencingKeys(pageId))
        } catch (err) {
          logger.error('ReferencingSections', 'failed to read the keys', { pageId }, err)
          throw err
        }
      },
    },
    queryClient,
  )
  return (
    <>
      {keys.map((held) => (
        <ReferencingSection
          key={`${pageId}:${held.key}`}
          pageId={pageId}
          held={held}
          onNavigateToPage={onNavigateToPage}
        />
      ))}
    </>
  )
}

function ReferencingSection({
  pageId,
  held,
  onNavigateToPage,
}: ReferencingSectionsProps & { held: ReferencingKey }): React.ReactElement | null {
  const { t } = useTranslation()
  const [collapsed, setCollapsed] = useState(false)
  const query = useQueryRows([...REFERENCING_KEY, pageId, held.key], {
    type: 'And',
    children: [
      ofType('page', 'content'),
      {
        type: 'Leaf',
        primitive: {
          type: 'HasProperty',
          key: held.key,
          predicate: { type: 'Eq', value: { type: 'Ref', value: pageId } },
        },
      },
    ],
  })
  const { rows, pageTitles } = query
  const { handleBlockClick, getRowHandlers } = useBlockNavigation({
    onNavigateToPage,
    pageTitles,
    untitledLabel: t('common.untitled'),
  })
  const { focusedIndex, handleKeyDown, listRef } = useKeyboardNavigableList<HTMLUListElement>(
    rows.length,
    (index) => {
      const row = rows[index]
      if (row) handleBlockClick(row)
    },
    { homeEnd: true, pageUpDown: true },
  )

  // The key is known to hold the page, so only the first read is waited for.
  if (rows.length === 0 && !query.isLoadingError) return null

  const tags = held.tags.map((name) => tagText(name, '', ' ')).join(', ')
  const title = [tags, formatPropertyName(held.key, t)].filter(Boolean).join(' · ')
  return (
    <section aria-label={title} data-testid={`referencing-${held.key}`}>
      <CollapsiblePanelHeader isCollapsed={collapsed} onToggle={() => setCollapsed((c) => !c)}>
        {query.isLoadingError ? (
          title
        ) : (
          <span>
            <SectionCount label={title} count={query.total ?? rows.length} />
          </span>
        )}
      </CollapsiblePanelHeader>
      {!collapsed && (
        <ListViewState
          loading={query.isLoading}
          items={rows}
          empty={null}
          error={query.isError && t('referencing.loadFailed', { title })}
          onRetry={() => void query.refetch()}
        >
          {() => (
            <div className={REFERENCE_CONTENT_CLASS}>
              {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- arrow keys bubble here from the roving row, the list's single tab stop */}
              <ul
                ref={listRef}
                aria-label={title}
                // The rows' `px-3` starts their text under the heading's.
                className="@container/task-list m-0 ml-(--block-task-shift) list-none p-0"
                onKeyDown={(e) => {
                  if (handleKeyDown(e)) e.preventDefault()
                }}
              >
                {rows.map((row, index) => (
                  <BlockListItem
                    key={row.id}
                    content={row.content}
                    taskState={row.todo_state}
                    priority={row.priority}
                    dueDate={row.due_date}
                    scheduledDate={row.scheduled_date}
                    dueDateBlockId={row.id}
                    pageId={row.page_id}
                    hideBreadcrumb={row.block_type === 'page'}
                    pageTitle={pageTitles.get(row.page_id ?? '') ?? t('common.untitled')}
                    onClick={getRowHandlers(row).onClick}
                    isFocused={focusedIndex === index}
                    rowIndex={index}
                  />
                ))}
              </ul>
              <LoadMoreButton
                hasMore={query.hasNextPage}
                loading={query.isFetchingNextPage}
                onLoadMore={query.loadMore}
                label={t('references.loadMore')}
              />
            </div>
          )}
        </ListViewState>
      )}
    </section>
  )
}
