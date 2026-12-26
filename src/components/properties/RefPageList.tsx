/**
 * RefPageList — the pages a page-reference key can be set to: those with the
 * tag the key takes first (`list_reference_classes`), then every other, and
 * *Create* for a name no page has, which tags the new page.
 */

import { FileSearch, Plus } from 'lucide-react'
import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { useReferenceClasses } from '@/components/properties/use-reference-classes'
import { useRefTitles } from '@/components/properties/useRefTitle'
import { Button } from '@/components/ui/button'
import { menuRowVariants } from '@/components/ui/menu-row'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SectionGroupHeader } from '@/components/ui/section-group-header'
import { Spinner } from '@/components/ui/spinner'
import { usePageCreation } from '@/hooks/usePageCreation'
import { unwrap } from '@/lib/app-error'
import type { PageHeading, PropertyList } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { blockFirstLineOr, titleRefIds } from '@/lib/block-title'
import { foldForSearch, matchesSearchFolded } from '@/lib/fold-for-search'
import { reportIpcError } from '@/lib/report-ipc-error'
import { shownTitle } from '@/stores/resolve'

export type RefPage = Pick<PageHeading, 'id' | 'content'>

export interface RefPageListProps {
  propKey: string
  pages: readonly RefPage[]
  /** Those of `pages` a list already holds, which are not offered. */
  held?: PropertyList | null | undefined
  search: string
  /** The page the key holds. */
  selectedId?: string | null
  /** The page being written, while it is. */
  savingId: string | null
  onPick: (page: RefPage) => void
}

/** A stored title, with a mark for each tag or link in it. */
const titleOf = ({ content }: RefPage): string =>
  content?.includes('[') ? blockFirstLineOr(content) : (content ?? '')

export function RefPageList(props: RefPageListProps): React.ReactElement {
  const { propKey, pages, held, search, selectedId, savingId, onPick } = props
  const { t } = useTranslation()
  const classes = useReferenceClasses(propKey)
  const { createPage, createError, clearCreateError } = usePageCreation()
  const [creating, setCreating] = useState(false)
  const name = search.trim()
  // What was refused is the name typed then.
  useEffect(clearCreateError, [name, clearCreateError])
  const stored = useMemo(() => pages.map((page) => ({ ...page, title: titleOf(page) })), [pages])
  // Fetches the names the store lacks, and shows them once they are there.
  const inTitles = useRefTitles(
    useMemo(() => stored.flatMap(({ title }) => titleRefIds(title)), [stored]),
  )
  const titled = useMemo(
    () => (inTitles ? stored.map((p) => ({ ...p, title: shownTitle(p.title) })) : stored),
    [stored, inTitles],
  )
  const { ofClass, others, named } = useMemo(() => {
    const taken = new Set(classes?.flatMap((tag) => tag.page_ids))
    const matching = titled.filter((page) => matchesSearchFolded(page.title, search))
    const found = matching.filter((page) => !held?.includes(page.id))
    return {
      ofClass: found.filter((page) => taken.has(page.id)),
      others: found.filter((page) => !taken.has(page.id)),
      named: matching.some((page) => foldForSearch(page.title) === foldForSearch(name)),
    }
  }, [classes, titled, held, search, name])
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
  const row = ({ title, ...page }: (typeof titled)[number]): React.ReactElement => (
    <button
      key={page.id}
      type="button"
      className={menuRowVariants({ active: page.id === selectedId })}
      onClick={() => onPick(page)}
      disabled={busy}
      aria-busy={savingId === page.id}
    >
      {savingId === page.id && <Spinner size="sm" label={t('properties.savingRefValue')} />}
      <span className="truncate">{title || t('block.untitled')}</span>
    </button>
  )

  return (
    <div className="flex flex-col gap-0.5" aria-busy={busy}>
      <ScrollArea className="max-h-48" viewportClassName="[&>div]:!block">
        <div className="flex flex-col gap-0.5">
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
            <SectionGroupHeader className="px-2">
              {t('properties.refOtherPages')}
            </SectionGroupHeader>
          )}
          {others.map(row)}
        </div>
      </ScrollArea>
      {name !== '' && !named && (
        <Button
          variant="ghost"
          size="xs"
          className="h-auto justify-start text-left whitespace-normal"
          onClick={() => void create()}
          disabled={busy}
          data-testid="ref-picker-create-page"
        >
          <Plus />
          <span className="min-w-0 break-words">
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
  )
}
