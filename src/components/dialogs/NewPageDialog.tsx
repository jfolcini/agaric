/**
 * NewPageDialog — where every new page is made. The sidebar's New Page
 * button, the `createNewPage` chord, the palette command and the Pages view
 * all open it through `openNewPageDialog`.
 *
 * While the title is typed it lists pages with a similar name, found by the
 * `[[` picker's own matcher (`matchPages`). Whether a page already carries the
 * name follows the picker's own rule for a typed name: a title or an alias,
 * ignoring case. Then Open it is the primary action and Create is disabled.
 * A blank title creates the first free `Untitled N`, and one that ends in a
 * slash the first free one in that folder.
 *
 * In a space with templates the page can start from one: its lines are put in
 * before the page opens, since an open page without lines gets an empty first
 * one (`useBlockAutoCreateFirstBlock`), which would stand above them.
 *
 * On a phone it is a bottom sheet (`useDialogOrSheet`), so the title input
 * sits just above the keyboard it opens.
 */

import { Plus } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { matchPages, type PageMatches, type PageRow } from '@/components/block-tree/page-matcher'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DialogBody } from '@/components/ui/dialog'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { menuRowVariants } from '@/components/ui/menu-row'
import { SectionHeading } from '@/components/ui/section-heading'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SheetBody } from '@/components/ui/sheet'
import { useDialogOrSheet } from '@/components/ui/use-dialog-or-sheet'
import type { PickerItem } from '@/editor/SuggestionList'
import { startTypeAhead } from '@/editor/type-ahead'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { templateCaretBlock } from '@/hooks/useJournalBlockCreation'
import { usePageCreation } from '@/hooks/usePageCreation'
import { unwrap } from '@/lib/app-error'
import { type BlockRow, commands } from '@/lib/bindings'
import { untitledOr } from '@/lib/block-title'
import { isDateFormattedPage } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { pathParts, typedPageName } from '@/lib/page-tree'
import { PREFERENCES, readPreference, removePreference, writePreference } from '@/lib/preferences'
import { reportIpcError } from '@/lib/report-ipc-error'
import { insertTemplateBlocks, loadTemplatePages } from '@/lib/template-utils'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

const SIMILAR_PAGES_SHOWN = 5
const SEARCH_DEBOUNCE_MS = 300
const EMPTY_PAGE = 'none'

interface SimilarPage {
  id: string
  title: string
  /** The alias the name matched through, when it did. */
  alias: string | undefined
}

interface SearchResult {
  /** The trimmed title this result answers. */
  name: string
  existing: SimilarPage | undefined
  similar: SimilarPage[]
}

const NO_RESULT: SearchResult = { name: '', existing: undefined, similar: [] }

/**
 * The page that already carries `name`: a title or an alias equal to it,
 * ignoring case, as the `[[` picker resolves a typed name
 * (`matchBlockLinkItem`). The alias rows include the hits the picker folds
 * into a title hit.
 */
function findExisting(
  name: string,
  { aliasRows, items }: PageMatches,
  toPage: (item: PickerItem) => SimilarPage,
): SimilarPage | undefined {
  const lower = name.toLowerCase()
  const titled = items.find(
    (item) => !item.isCreate && !item.isAlias && (item.title ?? item.label).toLowerCase() === lower,
  )
  if (titled) return toPage(titled)
  const aliased = aliasRows.find((row) => row.alias.toLowerCase() === lower)
  return aliased && { id: aliased.id, title: aliased.title, alias: aliased.alias }
}

function toSearchResult(name: string, matches: PageMatches): SearchResult {
  const titles = new Map<string, string>(
    [...matches.rows, ...matches.aliasRows].map((row) => [row.id, row.title]),
  )
  const toPage = (item: PickerItem): SimilarPage => ({
    id: item.id,
    title: titles.get(item.id) ?? item.label,
    alias: item.aliasText,
  })
  const existing = findExisting(name, matches, toPage)
  // A title that only holds the letters in order is no similar name.
  const unlike = new Set([existing?.id, ...matches.loose.map((row) => row.id)])
  return {
    name,
    existing,
    similar: matches.items
      .filter((item) => !item.isCreate && !unlike.has(item.id))
      .slice(0, SIMILAR_PAGES_SHOWN)
      .map(toPage),
  }
}

/** Down goes from the title to the first similar page and on, Up back to the title. */
function moveAmongSimilar(e: React.KeyboardEvent<HTMLElement>): void {
  if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.nativeEvent.isComposing) return
  const stops = [
    ...e.currentTarget.querySelectorAll<HTMLElement>('#new-page-name, [data-similar-page]'),
  ]
  const at = stops.findIndex((stop) => stop === e.target)
  const next = at === -1 ? undefined : stops[at + (e.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  e.preventDefault()
  next.focus()
}

/** The block that takes the caret in the new day `pageId`; none in a day with no lines. */
async function journalDayCaret(
  pageId: string,
  dateStr: string,
  spaceId: string | null,
): Promise<string | undefined> {
  try {
    const first = unwrap(await commands.firstChildForBlocks([pageId]))[pageId]
    return await templateCaretBlock(pageId, dateStr, first, spaceId)
  } catch (err) {
    logger.warn('NewPageDialog', 'first-child probe failed', { pageId }, err)
    return undefined
  }
}

interface NewPageDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Pre-filled title, e.g. a namespace prefix (`Projects/`) or a search query. */
  initialTitle: string
  /** `blockId` takes the caret. */
  onOpenPage: (pageId: string, title: string, blockId?: string) => void
}

export function NewPageDialog({
  open,
  onOpenChange,
  initialTitle,
  onOpenPage,
}: NewPageDialogProps): React.ReactElement {
  const { t } = useTranslation()
  const { isMobile, Root, Content, Header, Title, Footer } = useDialogOrSheet('dialog')
  const Body = isMobile ? SheetBody : DialogBody
  const formId = useId()
  const headingId = useId()
  // The title a slip closed the dialog on, unless this opening brings its own.
  const [startTitle] = useState(() => initialTitle || readPreference(PREFERENCES.newPageDraft))
  const [title, setTitle] = useState(startTitle)
  const selectKeptRef = useRef(initialTitle === '')
  const [result, setResult] = useState<SearchResult>(NO_RESULT)
  const { createError, clearCreateError, createPage } = usePageCreation()
  // From Enter until the page opens: a second Enter must not create twice.
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const [templates, setTemplates] = useState<BlockRow[]>([])
  const [templateId, setTemplateId] = useState(EMPTY_PAGE)
  useEffect(() => {
    let live = true
    loadTemplatePages(spaceId).then(
      (pages) => {
        if (!live) return
        setTemplates(
          pages.toSorted((a, b) => untitledOr(a.content).localeCompare(untitledOr(b.content))),
        )
      },
      (err: unknown) =>
        logger.warn('NewPageDialog', 'could not list the templates', undefined, err),
    )
    return () => {
      live = false
      setTemplates([])
    }
  }, [spaceId])
  const template = templates.find((page) => page.id === templateId)
  // It takes the focus, which otherwise goes back to where it was.
  const [openedPage, setOpenedPage] = useState(false)

  // This dialog's own matcher cache, filled once on open the way `[[` fills
  // the picker's (its empty query): without it a query past two characters
  // gets FTS alone, which folds case but not accents and lags new pages, so
  // "cafe plans" would miss "Café plans" here while the picker finds it.
  const pagesListRef = useRef<PageRow[]>([])
  const generationRef = useRef(0)
  const requestSeqRef = useRef(0)
  const warmCacheRef = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => {
    warmCacheRef.current = matchPages('', { pagesListRef, generationRef, requestSeqRef }).catch(
      (err: unknown) => {
        logger.warn('NewPageDialog', 'page list warm-up failed', undefined, err)
      },
    )
  }, [])
  // Only the latest search may write `result`.
  const searchSeqRef = useRef(0)

  const runSearch = useCallback(async (value: string): Promise<SearchResult | null> => {
    const seq = ++searchSeqRef.current
    const name = typedPageName(value)
    let next: SearchResult = { ...NO_RESULT, name }
    if (name !== '') {
      try {
        await warmCacheRef.current
        const matches = await matchPages(name, { pagesListRef, generationRef, requestSeqRef })
        next = toSearchResult(name, matches)
      } catch (err) {
        // A failed lookup must not block creating: the backend still
        // resolves a taken title to the page that holds it.
        logger.warn('NewPageDialog', 'similar-page search failed', { name }, err)
      }
    }
    if (seq !== searchSeqRef.current) return null
    setResult(next)
    return next
  }, [])

  const search = useDebouncedCallback((value) => {
    void runSearch(value)
  }, SEARCH_DEBOUNCE_MS)

  useEffect(() => {
    if (startTitle.trim() !== '') search.schedule(startTitle)
  }, [startTitle, search])

  const name = typedPageName(title)
  const existing = result.name === name ? result.existing : undefined
  const parentPath = pathParts(name).slice(0, -1).join('/')

  const openPage: typeof onOpenPage = (...page) => {
    search.cancel()
    removePreference(PREFERENCES.newPageDraft)
    setOpenedPage(true)
    onOpenPage(...page)
    onOpenChange(false)
  }

  /** Whether it made and opened a page. */
  async function create(): Promise<boolean> {
    search.cancel()
    // Re-check the name as it stands now: Enter can land inside the debounce.
    const fresh = name === '' ? NO_RESULT : await runSearch(name)
    // Superseded by newer typing, or now showing "already exists".
    if (fresh === null || fresh.existing) return false
    const page = await createPage(name)
    if (!page) return false
    let cursorBlockId: string | undefined
    let firstBlockId: string | undefined
    if (page.isNew && template) {
      // The lines belong to the visit that opening the page would only start after them.
      useUndoStore.getState().beginVisit(page.id)
      try {
        ;[firstBlockId] = await insertTemplateBlocks(template.id, page.id, spaceId, {
          pageTitle: page.title,
          onCursorBlock: (blockId) => {
            cursorBlockId = blockId
          },
          onOpRefs: (refs) => useUndoStore.getState().onNewAction(page.id, refs),
        })
      } catch (err) {
        reportIpcError('NewPageDialog', 'slash.templateInsertFailed', err, t)
      }
    } else if (page.isNew && isDateFormattedPage(page.title)) {
      // A day is made with the journal template's lines in it, if the space has one.
      firstBlockId = await journalDayCaret(page.id, page.title, spaceId)
    }
    openPage(page.id, page.title, cursorBlockId ?? firstBlockId)
    return page.isNew
  }

  async function handleSubmit() {
    if (submittingRef.current) return
    if (existing) {
      openPage(existing.id, existing.title)
      return
    }
    submittingRef.current = true
    setSubmitting(true)
    // Whoever does not pause after the title is already writing the page's first line.
    const typeAhead = startTypeAhead()
    if (await create()) typeAhead.handOver()
    else typeAhead.drop()
    submittingRef.current = false
    setSubmitting(false)
  }

  return (
    <Root open={open} onOpenChange={onOpenChange}>
      <Content
        data-testid="new-page-dialog"
        aria-describedby={undefined}
        onCloseAutoFocus={openedPage ? (event) => event.preventDefault() : undefined}
      >
        <Header>
          <Title>{t('newPageDialog.title')}</Title>
        </Header>
        <Body onKeyDown={moveAmongSimilar}>
          <form
            id={formId}
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault()
              void handleSubmit()
            }}
          >
            <Label htmlFor="new-page-name" className="sr-only">
              {t('newPageDialog.inputLabel')}
            </Label>
            <Input
              id="new-page-name"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                writePreference(PREFERENCES.newPageDraft, e.target.value)
                clearCreateError()
                // The page being made has its name: a later search would call it off.
                if (!submitting) search.schedule(e.target.value)
              }}
              onFocus={({ target }) => {
                // As it opens, typing replaces the title kept from before.
                if (selectKeptRef.current) target.select()
                selectKeptRef.current = false
              }}
              placeholder={t('newPageDialog.placeholder')}
              aria-invalid={createError ? true : undefined}
              autoComplete="off"
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the dialog exists to take a title; typing starts at once, as it did when the chord created a page directly
              autoFocus
            />
            {parentPath !== '' && (
              <p className="text-xs text-muted-foreground" data-testid="new-page-parent-path">
                {t('newPageDialog.parentPath', { path: parentPath })}
              </p>
            )}
            {existing && (
              <Alert tone="warning">
                {existing.alias
                  ? t('newPageDialog.aliasExists', {
                      alias: existing.alias,
                      title: untitledOr(existing.title),
                    })
                  : t('newPageDialog.exists', { title: untitledOr(existing.title) })}
              </Alert>
            )}
            {templates.length > 0 && (
              <div className="flex items-center gap-3">
                <Label htmlFor="new-page-template" className="shrink-0">
                  {t('newPageDialog.startFrom')}
                </Label>
                <Select
                  value={template?.id ?? EMPTY_PAGE}
                  onValueChange={setTemplateId}
                  disabled={existing !== undefined}
                >
                  <SelectTrigger id="new-page-template" className="min-w-0 flex-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={EMPTY_PAGE}>{t('newPageDialog.emptyPage')}</SelectItem>
                    {templates.map((page) => (
                      <SelectItem key={page.id} value={page.id}>
                        {untitledOr(page.content)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {createError && <FieldError>{createError}</FieldError>}
          </form>
          {result.similar.length > 0 && (
            <section aria-labelledby={headingId} className="space-y-2">
              <SectionHeading level={3} id={headingId} size="sub">
                {t('newPageDialog.similarHeading')}
              </SectionHeading>
              <ul data-testid="similar-pages">
                {result.similar.map((page) => (
                  <li key={page.id} data-page-id={page.id}>
                    <button
                      type="button"
                      data-similar-page
                      className={menuRowVariants()}
                      aria-label={t('newPageDialog.openPage', { title: untitledOr(page.title) })}
                      onClick={() => openPage(page.id, page.title)}
                    >
                      <span className="min-w-0 flex-1">
                        <span dir="auto" className="block truncate text-start">
                          {untitledOr(page.title)}
                        </span>
                        {page.alias && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {t('newPageDialog.aliasOf', { alias: page.alias })}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t('newPageDialog.open')}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </Body>
        <Footer>
          <Button
            variant="outline"
            onClick={() => {
              removePreference(PREFERENCES.newPageDraft)
              onOpenChange(false)
            }}
          >
            {t('newPageDialog.cancel')}
          </Button>
          {existing ? (
            <>
              <Button variant="outline" disabled>
                <Plus />
                {t('newPageDialog.create')}
              </Button>
              <Button type="submit" form={formId}>
                {t('newPageDialog.openExisting')}
              </Button>
            </>
          ) : (
            <Button type="submit" form={formId} loading={submitting}>
              <Plus />
              {t('newPageDialog.create')}
            </Button>
          )}
        </Footer>
      </Content>
    </Root>
  )
}
