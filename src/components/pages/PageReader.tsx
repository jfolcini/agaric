/**
 * PageReader — a page's blocks, read-only (#6550).
 *
 * The `{{embed}}` read path for a whole page: its own page store, drawn by
 * `EmbeddedBlockTree`, which mounts no editor, no drag context and no document
 * listener. So it can show a page a `BlockTree` elsewhere is editing; a second
 * `BlockTree` on that page could not, since both would own the focused block.
 */

import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  INITIAL_MOUNT_LIMIT,
  MOUNT_LIMIT_STEP,
} from '@/components/block-tree/use-block-mount-limit'
import { BlockResolversProvider } from '@/components/block-tree/use-block-resolvers'
import { EmptyState } from '@/components/common/EmptyState'
import { EmbeddedBlockTree } from '@/components/editor/embed/EmbeddedBlockTree'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { useBacklinkResolution } from '@/hooks/useBacklinkResolution'
import {
  PageBlockStoreProvider,
  usePageBlockStore,
  usePageBlockStoreApi,
} from '@/stores/page-blocks'

export interface PageReaderProps {
  pageId: string
}

export function PageReader({ pageId }: PageReaderProps): React.ReactElement {
  return (
    <PageBlockStoreProvider pageId={pageId}>
      <ReaderRows pageId={pageId} />
    </PageBlockStoreProvider>
  )
}

function ReaderRows({ pageId }: PageReaderProps): React.ReactElement | null {
  const { t } = useTranslation()
  const store = usePageBlockStoreApi()
  const blocks = usePageBlockStore((s) => s.blocks)
  const loading = usePageBlockStore((s) => s.loading)
  const loaded = usePageBlockStore((s) => s.completedLoads > 0)
  const [mountLimit, setMountLimit] = useState(INITIAL_MOUNT_LIMIT)

  useEffect(() => {
    void store.getState().load()
  }, [store])

  const rows = useMemo(
    () => (blocks.length > mountLimit ? blocks.slice(0, mountLimit) : blocks),
    [blocks, mountLimit],
  )
  const hiddenCount = blocks.length - rows.length

  // Outside a BlockTree nothing publishes the resolvers, so a link or tag chip
  // would show a truncated ULID.
  const groups = useMemo(
    () => [{ page_id: pageId, page_title: null, blocks: rows }],
    [pageId, rows],
  )
  const { resolveBlockTitle, resolveBlockStatus, resolveTagName } = useBacklinkResolution(groups)
  const resolvers = useMemo(
    () => ({
      resolveBlockTitle,
      resolveBlockStatus,
      resolveTagName,
      resolveTagStatus: resolveBlockStatus,
    }),
    [resolveBlockTitle, resolveBlockStatus, resolveTagName],
  )

  if (rows.length === 0) {
    if (loading) return <LoadingSkeleton count={4} height="h-6" />
    // A load that failed says so in its own toast, which retries; the page is not known empty.
    if (!loaded) return null
    return <EmptyState compact headingLevel="p" message={t('sidePane.emptyPage')} />
  }
  return (
    <BlockResolversProvider value={resolvers}>
      <EmbeddedBlockTree rows={rows} baseAriaLevel={0} />
      {hiddenCount > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-2 w-full"
          onClick={() => setMountLimit((limit) => limit + MOUNT_LIMIT_STEP)}
        >
          {t('blockTree.mountBoundary', { count: hiddenCount })}
        </Button>
      )}
    </BlockResolversProvider>
  )
}
