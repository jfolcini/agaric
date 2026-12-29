/**
 * RefPageList — the pages a page-reference key can be set to, under the field
 * that searches them: those with the tag the key takes first
 * (`list_reference_classes`), then every other, and *Create* for a name no page
 * has, which tags the new page. The arrows move a mark over them from the
 * field, the first match (or the page of that very name) has it once something
 * is typed, and Enter takes it.
 */

import { FileSearch, Plus } from 'lucide-react'
import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { useMatchMark } from '@/components/properties/use-match-mark'
import { useReferenceClasses } from '@/components/properties/use-reference-classes'
import { useRefTitles } from '@/components/properties/useRefTitle'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
  /** `null` until they are read: a name nobody has yet cannot be told, so nothing is offered. */
  pages: readonly RefPage[] | null
  /** Those of `pages` a list already holds, which are not offered. */
  held?: PropertyList | null | undefined
  search: string
  onSearch: (search: string) => void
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
  const { propKey, pages, held, search, onSearch, selectedId, savingId, onPick } = props
  const { t } = useTranslation()
  const classes = useReferenceClasses(propKey)
  const { createPage, createError, clearCreateError } = usePageCreation()
  const [creating, setCreating] = useState(false)
  const name = search.trim()
  // What was refused is the name typed then.
  useEffect(clearCreateError, [name, clearCreateError])
  const stored = useMemo(
    () => pages?.map((page) => ({ ...page, title: titleOf(page) })) ?? [],
    [pages],
  )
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
  const loaded = classes !== undefined && pages !== null
  const rows = loaded ? [...ofClass, ...others] : []
  const offersCreate = loaded && name !== '' && !named
  const busy = savingId !== null || creating
  // Nothing typed marks no page, so a first Enter picks none; a whole name marks its page.
  const typed = foldForSearch(name)
  const whole = rows.findIndex((page) => foldForSearch(page.title) === typed)
  const { rowProps, fieldProps } = useMatchMark({
    search,
    itemCount: rows.length + (offersCreate ? 1 : 0),
    start: name === '' ? -1 : Math.max(whole, 0),
    onTake: (index) => {
      if (busy) return
      const page = rows[index]
      if (page) pick(page)
      else if (offersCreate && index === rows.length) void create()
    },
  })

  const tag = classes?.[0]
  const pick = ({ id, content }: RefPage): void => onPick({ id, content })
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
  const row = (page: (typeof titled)[number], index: number): React.ReactElement => (
    <button
      key={page.id}
      {...rowProps(index)}
      type="button"
      className={menuRowVariants({ active: page.id === selectedId })}
      onClick={() => pick(page)}
      disabled={busy}
      aria-busy={savingId === page.id}
    >
      {savingId === page.id && <Spinner size="sm" label={t('properties.savingRefValue')} />}
      <span className="truncate">{page.title || t('block.untitled')}</span>
    </button>
  )

  const list = (
    <div className="flex flex-col gap-0.5">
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
              {t('properties.refPagesTagged', {
                tag: classes?.map((c) => `#${c.name}`).join(', '),
              })}
            </SectionGroupHeader>
          )}
          {ofClass.map((page, i) => row(page, i))}
          {ofClass.length > 0 && others.length > 0 && (
            <SectionGroupHeader className="px-2">
              {t('properties.refOtherPages')}
            </SectionGroupHeader>
          )}
          {others.map((page, i) => row(page, ofClass.length + i))}
        </div>
      </ScrollArea>
      {offersCreate && (
        <Button
          {...rowProps(rows.length)}
          variant="ghost"
          size="xs"
          className="h-auto justify-start text-left whitespace-normal data-highlighted:bg-accent data-highlighted:text-accent-foreground"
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

  return (
    <div className="flex flex-col gap-1" aria-busy={busy}>
      <Input
        size="sm"
        placeholder={t('block.searchPages')}
        value={search}
        onChange={(e) => onSearch(e.target.value)}
        {...fieldProps}
        aria-label={t('block.searchPages')}
        data-testid="ref-search-input"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the first control of a picker that opens on demand: typing filters its pages at once
        autoFocus
      />
      {loaded ? list : <Spinner size="sm" label={t('common.loading')} />}
    </div>
  )
}
