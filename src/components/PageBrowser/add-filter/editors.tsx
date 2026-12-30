/**
 * The forms of *Add filter* only Pages and Query have (a date comparison, a
 * linked page), and the page picker they share with the property form and
 * *Build query*. The shared forms are in `components/filters/forms/`.
 */

import { useQuery } from '@tanstack/react-query'
import { FileSearch } from 'lucide-react'
import type React from 'react'
import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { FilterForm } from '@/components/filters/forms/FilterForm'
import { DATE_OPS, type DateOpKind } from '@/components/PageBrowser/add-filter/vocab'
import { DateField } from '@/components/properties/DateField'
import { Input } from '@/components/ui/input'
import { menuRowVariants } from '@/components/ui/menu-row'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import type { DatePredicate, PageHeading } from '@/lib/bindings'
import { DATE_WORDS, dateWordLabel } from '@/lib/column-filter'
import { displayPageTitle, matchesPageTitle } from '@/lib/date-utils'
import { pageIndexQuery } from '@/lib/page-index'
import { queryClient } from '@/lib/query-client'
import { isDateWord } from '@/lib/relative-filter'
import { THIS_PAGE } from '@/lib/search-query/property-value'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

/** What the form can ask: a comparison of `DatePredicate`, or a word such as *this week*. */
type DateOp = DateOpKind | 'Within'

/** The predicate the fields say, or `null` while a date is missing. A word stands as its day (`relative-filter.ts`). */
function buildDatePredicate(op: DateOp, date: string, to: string): DatePredicate | null {
  if (op === 'IsNull') return { type: op }
  if (date === '') return null
  if (op === 'Within') return { type: 'On', date }
  if (op !== 'Between') return { type: op, date }
  return to === '' ? null : { type: op, from: date, to }
}

/** Due / Scheduled: a comparison and the date, or the two dates, it needs. */
export function DatePredicateForm({
  initial,
  onAdd,
}: {
  initial?: DatePredicate | undefined
  onAdd: (predicate: DatePredicate) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const first =
    initial === undefined || initial.type === 'IsNull'
      ? ''
      : initial.type === 'Between'
        ? initial.from
        : initial.date
  const [op, setOp] = useState<DateOp>(
    isDateWord(first) ? 'Within' : (initial?.type ?? 'OnOrBefore'),
  )
  const [date, setDate] = useState(first)
  const [to, setTo] = useState(initial?.type === 'Between' ? initial.to : '')
  const predicate = buildDatePredicate(op, date, to)
  return (
    <FilterForm
      canAdd={predicate !== null}
      onAdd={() => predicate && onAdd(predicate)}
      saves={initial !== undefined}
    >
      <Select
        value={op}
        onValueChange={(next) => {
          // A word is no day, and a day no word.
          if (next === 'Within' || op === 'Within') setDate('')
          setOp(next as DateOp)
        }}
      >
        <SelectTrigger size="sm" aria-label={t('pageBrowser.filter.dateOpLabel')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {DATE_OPS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {t(o.labelKey)}
            </SelectItem>
          ))}
          <SelectItem value="Within">{t('queryResult.filter.op.within')}</SelectItem>
        </SelectContent>
      </Select>
      {op === 'Within' && <DateWordSelect value={date} onChange={setDate} />}
      {op !== 'IsNull' && op !== 'Within' && (
        <DateField
          inSheet
          value={date}
          onPick={setDate}
          ariaLabel={t(
            op === 'Between' ? 'pageBrowser.filter.dateFromLabel' : 'pageBrowser.filter.dateLabel',
          )}
        />
      )}
      {op === 'Between' && (
        <DateField
          inSheet
          value={to}
          onPick={setTo}
          ariaLabel={t('pageBrowser.filter.dateToLabel')}
        />
      )}
    </FilterForm>
  )
}

/** The span of days a word names, read on the day the filter runs. */
export function DateWordSelect({
  value,
  onChange,
}: {
  value: string
  onChange: (word: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" aria-label={t('queryResult.filter.value')}>
        <SelectValue placeholder={t('queryResult.filter.value')} />
      </SelectTrigger>
      <SelectContent>
        {DATE_WORDS.map((word) => (
          <SelectItem key={word} value={word}>
            {t(dateWordLabel(word))}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const NO_PAGES: readonly PageHeading[] = []

/** Around the forms of a query that stands on a page: their pickers offer *This page* first. */
export const OffersThisPage = createContext(false)

/**
 * Shared page list + search-by-title state for a page/block picker: the
 * space's page index (`src/lib/page-index.ts`), filtered client-side with the
 * Unicode-aware fold.
 * Shared by `LinkTargetForm` (the LinksTo/LinkedFrom facets)
 * and `PageRefInput` (the `Ref`-valued property and backlink-target picker):
 * ONE "search pages by title, resolve missing titles" implementation
 * rather than growing a second, drifting copy.
 */
function usePagePicker(search: string): {
  filtered: readonly PageHeading[]
  loading: boolean
  labelFor: (page: PageHeading) => string
} {
  const { t } = useTranslation()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const resolveTitle = useResolveStore((s) => s.resolveTitle)
  // b1 — the listing is required-active (no cross-space form). With no
  // active space the picker has nothing to offer, so nothing is dispatched.
  const { data, isPending } = useQuery(
    { ...pageIndexQuery(currentSpaceId ?? ''), enabled: currentSpaceId != null },
    queryClient,
  )
  const pages = data ?? NO_PAGES
  const loading = currentSpaceId != null && isPending

  // Compute each row's display label once and filter on that SAME
  // label. A content-less page whose title comes from the resolver must not
  // be filtered out by its `content` while the row displays its resolved
  // title, or typing that title makes the row vanish.
  const labelFor = useCallback(
    (page: PageHeading) => page.content || resolveTitle(page.id) || t('block.untitled'),
    [resolveTitle, t],
  )

  const filtered = useMemo(() => {
    if (!search) return pages
    return pages.filter((p) => matchesPageTitle(labelFor(p), search))
  }, [pages, search, labelFor])

  return { filtered, loading, labelFor }
}

/**
 * Renders the scrollable page-picker list body (spinner / empty state / rows)
 * Shared by `LinkTargetForm` and `PageRefInput`.
 */
function PagePickerResults({
  filtered,
  loading,
  labelFor,
  onSelect,
}: {
  filtered: readonly PageHeading[]
  loading: boolean
  labelFor: (page: PageHeading) => string
  onSelect: (id: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const offersThisPage = useContext(OffersThisPage)
  return (
    <ScrollArea className="max-h-48">
      <div className="flex flex-col gap-0.5" aria-busy={loading}>
        {offersThisPage && (
          <button type="button" className={menuRowVariants()} onClick={() => onSelect(THIS_PAGE)}>
            {t('filters.thisPage')}
          </button>
        )}
        {loading ? (
          <div className="flex justify-center py-3">
            <Spinner size="sm" />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState icon={FileSearch} message={t('pageBrowser.filter.linkNoPages')} compact />
        ) : (
          filtered.map((page) => (
            <button
              key={page.id}
              type="button"
              className={menuRowVariants()}
              onClick={() => onSelect(page.id)}
            >
              {/* `PageHeading.content` IS the page title; prefer it. Fall back
                  to the resolver (so a content-less row still shows something),
                  then to "Untitled". `labelFor` computes this same label that
                  the search filter matches on, so display and filtering agree.
                  The chip/value then resolves the id BACK to a title via the
                  SAME resolver after selection. */}
              <span className="truncate">{displayPageTitle(labelFor(page))}</span>
            </button>
          ))
        )}
      </div>
    </ScrollArea>
  )
}

/** Links to / Linked from: a page picked by title, added by id when its row is pressed. */
export function LinkTargetForm({
  onSelect,
}: {
  onSelect: (id: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const { filtered, loading, labelFor } = usePagePicker(search)

  return (
    <div className="flex flex-col gap-2" data-testid="link-target-form">
      <Input
        size="sm"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t('pageBrowser.filter.linkSearchPages')}
        aria-label={t('pageBrowser.filter.linkSearchPages')}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form opens on a press, and this field is what it asks for
        autoFocus
      />
      <PagePickerResults
        filtered={filtered}
        loading={loading}
        labelFor={labelFor}
        onSelect={onSelect}
      />
    </div>
  )
}

/**
 * A page picked by title as one field among others: a `Ref` property's value,
 * and *Build query*'s backlink target.
 */
export function PageRefInput({
  value,
  onChange,
}: {
  value: string
  onChange: (id: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  // Selected as a string, so the line follows a title that changes or arrives after it mounts.
  const selectedTitle = useResolveStore((s) =>
    value === THIS_PAGE ? t('filters.thisPage') : value ? s.resolveTitle(value) : '',
  )
  const [search, setSearch] = useState('')
  const { filtered, loading, labelFor } = usePagePicker(search)

  return (
    <div className="flex flex-col gap-1" data-testid="page-ref-input">
      <Input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t('pageBrowser.filter.linkSearchPages')}
        aria-label={t('pageBrowser.filter.linkSearchPages')}
      />
      <PagePickerResults
        filtered={filtered}
        loading={loading}
        labelFor={labelFor}
        onSelect={onChange}
      />
      {value && (
        <p className="px-1 text-xs text-muted-foreground" data-testid="page-ref-selected">
          {t('pageBrowser.filter.propertyRefSelected', {
            title: displayPageTitle(selectedTitle),
          })}
        </p>
      )}
    </div>
  )
}
