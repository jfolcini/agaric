/**
 * TagNotesSection — the notes written on a tag, on the tag's own page.
 *
 * A tag is paired with the page titled `Tag/<tag>` of its space, by that title
 * alone. Its blocks are edited here as that page's: one `BlockTree` over the
 * paired page, with its own page store. A tag with no such page yet has one
 * line, "Add notes about this tag", which makes the page through the tag
 * (`create_tag_page`, the one create the `Tag/` path is not refused to); the
 * tree then seeds and focuses its first block.
 */

import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import type React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BlockTree } from '@/components/editor/BlockTree'
import { PageLoadGate } from '@/components/editor/PageLoadGate'
import { Button } from '@/components/ui/button'
import { SectionHeading } from '@/components/ui/section-heading'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { tagPageTitle } from '@/lib/name-tokens'
import { queryClient } from '@/lib/query-client'
import { reportIpcError, reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { requireActiveScope } from '@/lib/space-scope'
import { PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { withoutStep } from '@/stores/undo'

export interface TagNotesSectionProps {
  tagId: string
  /** The tag's name, which names its page. */
  tagName: string
  onNavigateToPage?: NavigateToPageFn | undefined
}

/** The id of the page paired with the tag, `null` when it has none, `undefined` until read. */
function useTagPageId(tagId: string, tagName: string, spaceId: string | null) {
  const { t } = useTranslation()
  const queryKey = ['tagPage', spaceId, tagName]
  const { data } = useQuery(
    {
      queryKey,
      enabled: spaceId !== null,
      staleTime: 0,
      queryFn: async (): Promise<string | null> => {
        try {
          const scope = requireActiveScope(spaceId ?? '')
          return unwrap(await commands.resolvePageTitle(tagPageTitle(tagName), scope)).page_id
        } catch (err) {
          reportIpcError('TagNotesSection', 'tagNotes.loadFailed', err, t, { tagId })
          return null
        }
      },
    },
    queryClient,
  )
  return { pageId: data, queryKey }
}

function TagNotesTree({
  pageId,
  onNavigateToPage,
}: {
  pageId: string
  onNavigateToPage?: NavigateToPageFn | undefined
}): React.ReactElement {
  // As `PageEditor` does for its page: the undo stack ends with the mount.
  useEffect(
    () => () => {
      useUndoStore.getState().clearPage(pageId)
    },
    [pageId],
  )
  return (
    <PageBlockStoreProvider pageId={pageId}>
      <PageLoadGate>
        <BlockTree parentId={pageId} autoCreateFirstBlock onNavigateToPage={onNavigateToPage} />
      </PageLoadGate>
    </PageBlockStoreProvider>
  )
}

export function TagNotesSection({
  tagId,
  tagName,
  onNavigateToPage,
}: TagNotesSectionProps): React.ReactElement {
  const { t } = useTranslation()
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { pageId, queryKey } = useTagPageId(tagId, tagName, spaceId)
  const [creating, setCreating] = useState(false)
  // A sync, an undo or another surface can make, move or remove the page.
  useEffect(
    () =>
      subscribeToNameChanges((change) => {
        if (change.kind === 'invalidated') {
          void queryClient.invalidateQueries({ queryKey: ['tagPage'] })
        }
      }),
    [],
  )

  const addNotes = async (): Promise<void> => {
    setCreating(true)
    try {
      const page = await withoutStep(commands.createTagPage(tagId).then(unwrap))
      queryClient.setQueryData(queryKey, page.id)
    } catch (err) {
      reportIpcErrorWithReason('TagNotesSection', 'tagNotes.createFailed', err, t, { tagId })
    } finally {
      setCreating(false)
    }
  }

  return (
    <section aria-label={t('tagNotes.title')} className="space-y-2" data-testid="tag-notes">
      {typeof pageId === 'string' && (
        <>
          <SectionHeading level={2} size="sub">
            {t('tagNotes.title')}
          </SectionHeading>
          <TagNotesTree pageId={pageId} onNavigateToPage={onNavigateToPage} />
        </>
      )}
      {pageId === null && (
        <Button
          variant="ghost"
          // Hung by its padding, as `AddBlockButton` is, so its icon starts the text's edge.
          className="-ml-3.5 text-muted-foreground"
          loading={creating}
          onClick={() => void addNotes()}
        >
          <Plus />
          {t('tagNotes.add')}
        </Button>
      )}
    </section>
  )
}
