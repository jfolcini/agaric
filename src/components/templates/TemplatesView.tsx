/**
 * TemplatesView — browse and manage template pages.
 *
 * Lists the space's pages with the property `template` or `journal-template`
 * = 'true', shows a preview of the first child block, and allows navigating to
 * or removing template status, which takes both.
 */

import { LayoutTemplate, ListMinus, Plus, Search } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ListViewState } from '@/components/common/ListViewState'
import { NewTabTarget } from '@/components/common/NewTabTarget'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { renderRichContent } from '@/components/RichContentRenderer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { FieldError } from '@/components/ui/field-error'
import { IconButton } from '@/components/ui/icon-button'
import { InfoPopover } from '@/components/ui/info-popover'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ListItem, listCardVariants } from '@/components/ui/list-item'
import { SearchInput } from '@/components/ui/search-input'
import { useFocusNear } from '@/hooks/useFocusNear'
import { hasModifier } from '@/hooks/useListKeyboardNavigation'
import { useOpenPageOnClick } from '@/hooks/useOpenInBackgroundTab'
import { useRetainedText } from '@/hooks/useRetainedText'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { logger } from '@/lib/logger'
import { notifyPageAdded } from '@/lib/name-change-bus'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'
import { requireActiveScope } from '@/lib/space-scope'
import { type ListedTemplate, loadListedTemplates } from '@/lib/template-utils'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { withoutStep } from '@/stores/undo'

/**
 * The dynamic template variables expanded by
 * `expandTemplateVariables` (`template-utils.ts`). Surfaced as a low-chrome
 * hint row beneath the list so users discover them without reading source
 * comments: the first `SHOWN_VARIABLES` verbatim and a count of the rest. `token` is the literal syntax; `descKey` names the i18n
 * description shown in the ⓘ popover. Keep in sync with the `LEGACY_RESOLVERS`
 * Token → resolver map in `expandTemplateVariables`, plus the
 * `{{cursor}}` and `<% recording %>` marks, which `insertTemplateBlocks` reads.
 */
const TEMPLATE_VARIABLES: ReadonlyArray<{ token: string; descKey: string }> = [
  { token: '<% today %>', descKey: 'templates.variableToday' },
  { token: '<% time %>', descKey: 'templates.variableTime' },
  { token: '<% datetime %>', descKey: 'templates.variableDatetime' },
  { token: '<% page title %>', descKey: 'templates.variablePageTitle' },
  { token: '<% today:DD/MM/YYYY %>', descKey: 'templates.variableTodayFormat' },
  { token: '<% date+7 %>', descKey: 'templates.variableDateMath' },
  { token: '<% weekday %>', descKey: 'templates.variableWeekday' },
  { token: '<% month %>', descKey: 'templates.variableMonth' },
  { token: '<% isoweek %>', descKey: 'templates.variableIsoweek' },
  { token: '{{cursor}}', descKey: 'templates.variableCursor' },
  { token: '<% recording %>', descKey: 'templates.variableRecording' },
]
const SHOWN_VARIABLES = 2

/** The arrow keys, Home and End go from a template to the next one; the search field is above the first. */
function moveBetweenTemplates(e: React.KeyboardEvent<HTMLElement>): void {
  // An arrow among an IME's candidates is the IME's.
  if (e.nativeEvent.isComposing || hasModifier(e)) return
  const target = e.target as HTMLElement
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-template]')]
  const at = rows.indexOf(target)
  const types = target.tagName === 'INPUT'
  if (at === -1 && !types) return
  const next = {
    ArrowDown: rows[at + 1],
    ArrowUp: types ? undefined : (rows[at - 1] ?? e.currentTarget.querySelector('input')),
    Home: types ? undefined : rows[0],
    End: types ? undefined : rows.at(-1),
  }[e.key]
  if (!next) return
  e.preventDefault()
  next.focus()
}

export function TemplatesView(): React.ReactElement {
  const { t } = useTranslation()
  const richCallbacks = useRichContentCallbacks()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const [templates, setTemplates] = useState<ListedTemplate[]>([])
  const [loading, setLoading] = useState(true)
  // A failed load must not render "No templates yet".
  const [loadError, setLoadError] = useState(false)
  const [search, setSearch] = useRetainedText('templates')
  const [pendingRemoval, setPendingRemoval] = useState<ListedTemplate | null>(null)
  const [newTemplateName, setNewTemplateName] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  /** The name that was refused, as the space has a page of it. */
  const [takenName, setTakenName] = useState<string | null>(null)
  const errorId = useId()
  const openPage = useOpenPageOnClick()
  // On the whole view: the list goes with its last template, and the new name's field stays.
  const focusNear = useFocusNear<HTMLElement>('li')

  const loadTemplates = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    // No active space: nothing to list, never dispatch.
    if (currentSpaceId == null) {
      setTemplates([])
      setLoading(false)
      return
    }
    try {
      setTemplates(await loadListedTemplates(currentSpaceId))
    } catch (err) {
      // The list's inline alert is the user's one report.
      setLoadError(true)
      logger.error('TemplatesView', 'failed to load templates', undefined, err)
    }
    setLoading(false)
  }, [currentSpaceId])

  useEffect(() => {
    // `loadTemplates` reports its own failure inline; never rejects.
    // oxlint-disable-next-line react/set-state-in-effect -- kicks off the template-page + journal-template IPC load; `loadTemplates` sets loading/error state around those awaits, not a render-time derivation; see #4407
    void loadTemplates()
  }, [loadTemplates])

  const handleCreateTemplate = useCallback(async () => {
    const name = newTemplateName.trim()
    if (!name) return
    setIsCreating(true)
    try {
      // Route page creation through `createPageInSpace`
      // so templates land with their `space` ref property set
      // atomically. The legacy `createBlock({ blockType: 'page' })`
      // call leaked unscoped templates that disappeared from the
      // PageBrowser list (and the Templates list once filtered by
      // space).
      const activeSpaceId = useSpaceStore.getState().currentSpaceId
      if (activeSpaceId == null) {
        notify.error(t('templates.createFailed'))
        setIsCreating(false)
        return
      }
      // `create_page_in_space` RESOLVES an existing title to that
      // page instead of creating one, so stamping the returned id would turn
      // an ordinary page into a template. Same pre-check as the welcome
      // flow's `ensurePage`.
      const taken = unwrap(await commands.resolvePageTitle(name, requireActiveScope(activeSpaceId)))
      if (taken.page_id !== null) {
        setTakenName(name)
        setIsCreating(false)
        return
      }
      const newId = await withoutStep(
        commands.createPageInSpace(null, name, activeSpaceId).then(unwrap),
      )
      // Published BEFORE the `template` property is set, because
      // that is when the row starts being returned by
      // `list_all_pages_in_space` (which has no template filter): if the
      // `setProperty` below fails, the page still exists as an ordinary page
      // and a warm picker cache should still know about it.
      notifyPageAdded(newId, name, activeSpaceId)
      useResolveStore.getState().set(newId, name, false)
      unwrap(
        await commands.setProperty(newId, 'template', {
          value_text: 'true',
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        }),
      )
      useTabsStore.getState().navigateToPage(newId, name)
    } catch (err) {
      reportIpcError('TemplatesView', 'templates.createFailed', err, t, { name })
    }
    setIsCreating(false)
  }, [newTemplateName, t])

  const handleRemoveTemplate = useCallback(
    async ({ id, content: name, isTemplate, isJournalTemplate }: ListedTemplate) => {
      try {
        if (isTemplate) await withoutStep(commands.deleteProperty(id, 'template').then(unwrap))
        if (isJournalTemplate)
          await withoutStep(commands.deleteProperty(id, 'journal-template').then(unwrap))
        setTemplates((prev) => prev.filter((tpl) => tpl.id !== id))
        notify.success(t('templates.templateRemoved', { name }))
      } catch (err) {
        reportIpcError('TemplatesView', 'templates.removeTemplateFailed', err, t, { id, name })
      }
    },
    [t],
  )

  // Unicode-aware fold.
  const filtered = templates.filter((tpl) => matchesSearchFolded(tpl.content, search))

  return (
    <section
      ref={focusNear}
      className="mx-auto w-full max-w-list space-y-4"
      aria-label={t('sidebar.templates')}
    >
      <FeaturePageHeader title={t('sidebar.templates')} />
      <p className="text-sm text-muted-foreground">{t('templates.description')}</p>

      {/* Create template form — always visible, including empty state */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          // `handleCreateTemplate` reports its own failure; never rejects.
          void handleCreateTemplate()
        }}
      >
        <div className="flex items-center gap-2">
          <Label htmlFor="new-template-name" className="sr-only">
            {t('templates.newTemplateInputLabel')}
          </Label>
          <Input
            id="new-template-name"
            value={newTemplateName}
            onChange={(e) => {
              setNewTemplateName(e.target.value)
              setTakenName(null)
            }}
            placeholder={t('templates.newTemplatePlaceholder')}
            aria-invalid={takenName !== null}
            aria-describedby={takenName === null ? undefined : errorId}
            className="min-w-0 flex-1"
          />
          <Button
            type="submit"
            variant="outline"
            loading={isCreating}
            disabled={!newTemplateName.trim()}
            aria-label={t('templates.create')}
          >
            <Plus />
            {t('templates.create')}
          </Button>
        </div>
        {takenName !== null && (
          <FieldError id={errorId}>{t('templates.titleTaken', { name: takenName })}</FieldError>
        )}
      </form>

      <ListViewState
        loading={loading}
        items={templates}
        skeleton={<LoadingSkeleton count={3} height="h-14" data-testid="templates-loading" />}
        error={loadError && t('slash.templateLoadFailed')}
        onRetry={() => void loadTemplates()}
        empty={<EmptyState icon={LayoutTemplate} message={t('templates.empty')} />}
      >
        {() => (
          // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- it only hears the arrow keys of the field and the buttons in it
          <div className="space-y-4" onKeyDown={moveBetweenTemplates}>
            {/* Search input — only show when there are templates */}
            <SearchInput
              searchIcon
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('templates.search')}
              aria-label={t('templates.search')}
            />

            {/* Template list */}
            {filtered.length > 0 && (
              <ul className={listCardVariants()}>
                {filtered.map((tpl) => (
                  <NewTabTarget key={tpl.id} pageId={tpl.id} title={tpl.content}>
                    <ListItem className="relative">
                      <button
                        type="button"
                        data-template=""
                        // Its `::after` is the row, all of which opens the template but the two buttons after it.
                        className="flex min-w-0 flex-1 cursor-pointer flex-col rounded-sm text-left focus-ring-visible after:absolute after:inset-0"
                        aria-label={t('templates.navigateLabel', { name: tpl.content })}
                        onClick={(e) => openPage(e, tpl.id, tpl.content)}
                      >
                        <span className="text-sm font-medium truncate">{tpl.content}</span>
                        {tpl.preview && (
                          <span className="font-note text-xs text-muted-foreground truncate">
                            {renderRichContent(tpl.preview, { inline: true, ...richCallbacks })}
                          </span>
                        )}
                      </button>
                      {/* #215 — scope badge. Every template carries a scope
                        indicator so a journal template is distinguishable from
                        a regular page template at a glance. Journal templates
                        keep the `secondary` tone; page templates are a quiet
                        muted label, as a bordered badge read as a button (#7040).
                        The ⓘ beside it says what the scope does (#6895). */}
                      <span className="inline-flex shrink-0 items-center gap-1">
                        <Badge
                          tone={tpl.isJournalTemplate ? 'secondary' : 'ghost'}
                          // On a narrow phone a page template's name needs the room; the ⓘ still says it.
                          className={cn(
                            'text-xs',
                            !tpl.isJournalTemplate && 'text-muted-foreground max-sm:hidden',
                          )}
                        >
                          {tpl.isJournalTemplate
                            ? t('templates.journalIndicator')
                            : t('templates.pageIndicator')}
                        </Badge>
                        <span className="relative inline-flex">
                          <InfoPopover
                            variant="icon"
                            ariaLabel={t('templates.scopeInfoLabel', { name: tpl.content })}
                            content={
                              tpl.isJournalTemplate
                                ? t('templates.journalTooltip')
                                : t('templates.pageTooltip')
                            }
                          />
                        </span>
                      </span>
                      {/* It removes the template status, not the page: a "remove
                        from list" glyph, named in its tooltip (#7040). */}
                      <IconButton
                        variant="ghost"
                        size="icon-xs"
                        ariaLabel={t('templates.removeTemplateLabel', { name: tpl.content })}
                        tooltip={t('templates.removeTemplateLabel', { name: tpl.content })}
                        className="relative shrink-0 text-muted-foreground hover:text-destructive"
                        onClick={() => setPendingRemoval(tpl)}
                      >
                        <ListMinus />
                      </IconButton>
                    </ListItem>
                  </NewTabTarget>
                ))}
              </ul>
            )}

            {/* No search results */}
            {filtered.length === 0 && search.length > 0 && (
              <EmptyState
                icon={Search}
                message={t('templates.noSearchResultsWithTotal', {
                  total: templates.length,
                })}
                compact
              />
            )}
          </div>
        )}
      </ListViewState>

      {/* #215 — dynamic-variable discoverability hint. Low-chrome muted row;
          the ⓘ beside the label says what each token expands to. */}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <span className="font-medium">{t('templates.variablesHintLabel')}</span>
          <InfoPopover
            variant="icon"
            ariaLabel={t('templates.variablesHintInfoLabel')}
            content={
              <div className="space-y-2">
                <div>{t('templates.variablesHintIntro')}</div>
                <dl className="space-y-1 text-xs">
                  {TEMPLATE_VARIABLES.map(({ token, descKey }) => (
                    <div key={token}>
                      <dt className="font-mono">{token}</dt>
                      <dd className="text-muted-foreground">{t(descKey)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            }
          />
        </span>
        {TEMPLATE_VARIABLES.slice(0, SHOWN_VARIABLES).map(({ token }) => (
          <code
            key={token}
            className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs"
            data-testid={`template-variable-${token
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-|-$/g, '')}`}
          >
            {token}
          </code>
        ))}
        <span>
          {t('templates.variablesMore', { n: TEMPLATE_VARIABLES.length - SHOWN_VARIABLES })}
        </span>
      </p>
      <ConfirmDialog
        open={pendingRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemoval(null)
        }}
        titleKey="templates.removeConfirmTitle"
        descriptionKey={
          pendingRemoval?.isJournalTemplate
            ? 'templates.removeConfirmDescJournal'
            : 'templates.removeConfirmDesc'
        }
        confirmKey="templates.removeConfirmAction"
        values={{ name: pendingRemoval?.content ?? '' }}
        onConfirm={() => {
          if (pendingRemoval) {
            // `handleRemoveTemplate` reports its own failure; never rejects.
            void handleRemoveTemplate(pendingRemoval)
            setPendingRemoval(null)
          }
        }}
      />
    </section>
  )
}
