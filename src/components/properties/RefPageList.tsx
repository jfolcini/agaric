/**
 * RefPageList — the pages a page-reference key can be set to: those with the
 * tag the key takes first (`list_reference_classes`), then every other, and
 * *Create* for a name no page has, which tags the new page.
 */

import { FileSearch, Plus } from 'lucide-react'
import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { useReferenceClasses } from '@/components/properties/use-reference-classes'
import { Button } from '@/components/ui/button'
import { menuRowVariants } from '@/components/ui/menu-row'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SectionGroupHeader } from '@/components/ui/section-group-header'
import { Spinner } from '@/components/ui/spinner'
import { usePageCreation } from '@/hooks/usePageCreation'
import { unwrap } from '@/lib/app-error'
import type { PageHeading } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { foldForSearch, matchesSearchFolded } from '@/lib/fold-for-search'
import { reportIpcError } from '@/lib/report-ipc-error'

export type RefPage = Pick<PageHeading, 'id' | 'content'>

export interface RefPageListProps {
  propKey: string
  /** The pages to offer. */
  pages: readonly RefPage[]
  search: string
  /** The page the key holds. */
  selectedId?: string | null
  /** The page being written, while it is. */
  savingId: string | null
  onPick: (page: RefPage) => void
}

export function RefPageList(props: RefPageListProps): React.ReactElement {
  const { propKey, pages, search, selectedId, savingId, onPick } = props
  const { t } = useTranslation()
  const classes = useReferenceClasses(propKey)
  const { createPage, createError } = usePageCreation()
  const [creating, setCreating] = useState(false)
  const name = search.trim()
  const { ofClass, others, named } = useMemo(() => {
    const taken = new Set(classes?.flatMap((tag) => tag.page_ids))
    const found = pages.filter((page) => matchesSearchFolded(page.content || '', search))
    return {
      ofClass: found.filter((page) => taken.has(page.id)),
      others: found.filter((page) => !taken.has(page.id)),
      named: found.some((page) => foldForSearch(page.content ?? '') === foldForSearch(name)),
    }
  }, [classes, pages, search, name])
  if (classes === undefined) return <Spinner size="sm" label={t('common.loading')} />

  const tag = classes[0]
  const create = async (): Promise<void> => {
    setCreating(true)
    const page = await createPage(name)
    if (page?.isNew && tag) {
      try {
        unwrap(await commands.addTag(page.id, tag.tag_id))
      } catch (err) {
        reportIpcError('RefPageList', 'properties.createdPageUntagged', err, t, { pageId: page.id })
      }
    }
    setCreating(false)
    if (page) onPick({ id: page.id, content: page.title })
  }
  const busy = savingId !== null || creating
  const row = (page: RefPage): React.ReactElement => (
    <button
      key={page.id}
      type="button"
      className={menuRowVariants({ active: page.id === selectedId })}
      onClick={() => onPick(page)}
      disabled={busy}
      aria-busy={savingId === page.id}
    >
      {savingId === page.id && <Spinner size="sm" label={t('properties.savingRefValue')} />}
      <span className="truncate">{page.content || t('block.untitled')}</span>
    </button>
  )

  return (
    <ScrollArea className="max-h-48">
      <div className="flex flex-col gap-0.5" aria-busy={busy}>
        {ofClass.length + others.length === 0 && (
          <EmptyState
            icon={FileSearch}
            message={t('properties.refPickerEmptyTitle')}
            description={t('properties.refPickerEmptyDescription')}
            compact
          />
        )}
        {ofClass.length > 0 && (
          <SectionGroupHeader className="px-2">
            {t('properties.refPagesTagged', { tag: classes.map((c) => `#${c.name}`).join(', ') })}
          </SectionGroupHeader>
        )}
        {ofClass.map(row)}
        {ofClass.length > 0 && others.length > 0 && (
          <SectionGroupHeader className="px-2">{t('properties.refOtherPages')}</SectionGroupHeader>
        )}
        {others.map(row)}
        {name !== '' && !named && (
          <Button
            variant="ghost"
            size="xs"
            className="justify-start"
            onClick={() => void create()}
            disabled={busy}
            data-testid="ref-picker-create-page"
          >
            <Plus />
            <span className="truncate">
              {tag
                ? t('properties.createTaggedPageAction', { name, tag: tag.name })
                : t('properties.createNewPageAction', { name })}
            </span>
          </Button>
        )}
        {createError !== null && (
          <p role="alert" className="px-2 text-xs text-destructive">
            {createError}
          </p>
        )}
      </div>
    </ScrollArea>
  )
}
