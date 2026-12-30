/**
 * AddFilterPopover — the *Add filter* menu of Pages and of a Query group: the
 * filters of `FilterPrimitive`, each with its form, in the shared
 * `AddFilterMenu`.
 *
 * Only the Pages-surface allow-list is offered — the Search-only primitives
 * (`Regex` / `CaseSensitive` / `WholeWord` / `Snippet`) and the implicit
 * `Space` filter are never shown.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type AddFilterItem, AddFilterMenu } from '@/components/filters/AddFilterMenu'
import { FILTER_ICONS } from '@/components/filters/filter-icons'
import { CreatedForm } from '@/components/filters/forms/CreatedForm'
import { ChoiceRows, ValuesForm } from '@/components/filters/forms/FilterForm'
import { PathForm } from '@/components/filters/forms/PathForm'
import { PropertyForm } from '@/components/filters/forms/PropertyForm'
import { PropertyMatcherForm } from '@/components/filters/forms/PropertyMatcherForm'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import { DatePredicateForm, LinkTargetForm } from '@/components/PageBrowser/add-filter/editors'
import {
  BLOCK_TYPE_VALUES,
  PROPERTY_OPS,
  type PropertyOpKind,
  TODO_STATE_VALUES,
} from '@/components/PageBrowser/add-filter/vocab'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { FilterExpr, FilterPrimitive, Relation } from '@/lib/bindings'
import { LAST_EDITED_BUCKETS } from '@/lib/last-edited'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { EXCLUDE_JOURNAL_PAGES_FILTER } from '@/stores/pageBrowserFilters'

export interface AddFilterPopoverProps {
  /** Emits the chosen primitive. The parent appends it to its chip set. */
  onAddFilter: (filter: FilterPrimitive) => void
  /** Soft-cap warning copy shown when the chip count is already high. */
  warnManyFilters?: boolean
  /**
   * When `true`, the Pages-only filters (No links in or out / Empty page / No
   * inbound links / Exclude journal pages) are left out: the advanced-query
   * engine rejects them.
   */
  hidePagesFacets?: boolean
  /**
   * When `true`, Query's own filters (State / Block type / the dates / the
   * links) are offered beside the shared ones, and every comparison of a
   * property's type, not only the Pages browser's four.
   */
  showAdvancedFacets?: boolean
  /**
   * Renders the form of a filter on another block (the nested mini-builder), handed in
   * rather than imported: `MatcherEditor` and `FilterGroup` both
   * reach back here, which would close an import cycle.
   */
  renderMatcherEditor?:
    | ((props: {
        initial?: FilterExpr | undefined
        onApply: (matcher: FilterExpr) => void
      }) => React.ReactNode)
    | undefined
}

/** The `State` value that stands for `is_null` in its form. */
const NO_STATE = 'none'

const isPagesOp = (op: PropertyOpKind): boolean => PROPERTY_OPS.some((o) => o.value === op)

type AddFilter = (filter: FilterPrimitive) => void

/** What adding a filter from a form does: hand it over, then close. */
const adding =
  (onAddFilter: AddFilter, close: () => void): AddFilter =>
  (filter) => {
    onAddFilter(filter)
    close()
  }

/** `filter` when it is of the kind `type`, which a form then opens filled in with. */
function ofKind<T extends FilterPrimitive['type']>(
  filter: FilterPrimitive | undefined,
  type: T,
): Extract<FilterPrimitive, { type: T }> | undefined {
  return filter?.type === type ? (filter as Extract<FilterPrimitive, { type: T }>) : undefined
}

/**
 * The filters Pages and Query both have; `onBlocks` words and widens them for
 * Query. With `current` the form of its kind changes that filter.
 */
function sharedItems(
  t: TFunction,
  onAddFilter: AddFilter,
  onBlocks: boolean,
  current?: FilterPrimitive,
): AddFilterItem[] {
  const property = ofKind(current, 'HasProperty')
  const priority = ofKind(current, 'Priority')
  const levels = PRIORITY_LEVELS.map((level) => ({ value: level, label: level }))
  return [
    {
      key: 'tag',
      icon: FILTER_ICONS.tag,
      label: t('pageBrowser.filter.facetTag'),
      example: t('filters.example.tag'),
      description: t(
        onBlocks ? 'pageBrowser.filter.facetTagBlocksDesc' : 'pageBrowser.filter.facetTagDesc',
      ),
      form: (close) => (
        <TagSearchList
          onSelect={(tag) => adding(onAddFilter, close)({ type: 'Tag', tag: tag.tag_id })}
        />
      ),
    },
    {
      key: 'path',
      icon: FILTER_ICONS.path,
      label: t('pageBrowser.filter.facetPath'),
      example: t('filters.example.path'),
      description: t('pageBrowser.filter.facetPathDesc'),
      form: (close) => (
        <PathForm
          excludeLabel={t('pageBrowser.filter.pathExcludeLabel')}
          initial={ofKind(current, 'PathGlob')}
          onAdd={(pattern, exclude) =>
            adding(onAddFilter, close)({ type: 'PathGlob', pattern, exclude })
          }
        />
      ),
    },
    {
      key: 'property',
      icon: FILTER_ICONS.property,
      label: t('pageBrowser.filter.facetHasProperty'),
      example: t('filters.example.property'),
      description: t('pageBrowser.filter.facetHasPropertyDesc'),
      form: (close) => (
        <PropertyForm
          {...(onBlocks ? {} : { offersOp: isPagesOp })}
          initial={
            property && property.predicate.type !== 'Between'
              ? { key: property.key, predicate: property.predicate }
              : undefined
          }
          onAdd={(key, predicate) =>
            adding(onAddFilter, close)({ type: 'HasProperty', key, predicate })
          }
        />
      ),
    },
    {
      key: 'lastEdited',
      icon: FILTER_ICONS.edited,
      label: t('pageBrowser.filter.lastEditedGroup'),
      example: t('filters.example.lastEdited'),
      form: (close) => (
        <ChoiceRows
          choices={LAST_EDITED_BUCKETS.map(({ key }) => ({
            value: key,
            label: t(`pageBrowser.filter.lastEdited.${key}`),
          }))}
          onPick={(key) => {
            const bucket = LAST_EDITED_BUCKETS.find((b) => b.key === key)
            if (bucket) adding(onAddFilter, close)({ type: 'LastEdited', spec: bucket.spec })
          }}
        />
      ),
    },
    {
      key: 'priority',
      icon: FILTER_ICONS.priority,
      label: t('pageBrowser.filter.facetPriority'),
      example: t('filters.example.priority'),
      form: (close) =>
        priority ? (
          <ValuesForm
            legend={t('pageBrowser.filter.facetPriority')}
            choices={levels}
            excludeLabel={t('pageBrowser.filter.excludeLabel')}
            initial={{ values: priority.values, exclude: priority.exclude ?? false }}
            onAdd={(values, exclude) =>
              adding(onAddFilter, close)({ type: 'Priority', values, is_null: false, exclude })
            }
          />
        ) : (
          <ChoiceRows
            choices={levels}
            onPick={(level) =>
              adding(
                onAddFilter,
                close,
              )({ type: 'Priority', values: [level], is_null: false, exclude: false })
            }
          />
        ),
    },
  ]
}

/** Query's own filters. */
function blockItems(
  t: TFunction,
  onAddFilter: AddFilter,
  renderMatcherEditor: AddFilterPopoverProps['renderMatcherEditor'],
  current?: FilterPrimitive,
): AddFilterItem[] {
  const state = ofKind(current, 'State')
  const items: AddFilterItem[] = [
    {
      key: 'state',
      icon: FILTER_ICONS.state,
      label: t('pageBrowser.filter.facetState'),
      example: t('filterState.todo'),
      form: (close) => (
        <ValuesForm
          legend={t('pageBrowser.filter.stateValuesLabel')}
          choices={[
            ...TODO_STATE_VALUES.map((value) => ({ value, label: value })),
            { value: NO_STATE, label: t('pageBrowser.filter.stateIsNullLabel') },
          ]}
          excludeLabel={t('pageBrowser.filter.excludeLabel')}
          initial={
            state && {
              values: [...state.values, ...(state.is_null ? [NO_STATE] : [])],
              exclude: state.exclude ?? false,
            }
          }
          onAdd={(values, exclude) =>
            adding(
              onAddFilter,
              close,
            )({
              type: 'State',
              values: values.filter((v) => v !== NO_STATE),
              is_null: values.includes(NO_STATE),
              exclude,
            })
          }
        />
      ),
    },
    {
      key: 'blockType',
      icon: FILTER_ICONS.blockType,
      label: t('pageBrowser.filter.facetBlockType'),
      example: t('pageBrowser.filter.blockType.page'),
      form: (close) => (
        <ValuesForm
          legend={t('pageBrowser.filter.blockTypeValuesLabel')}
          choices={BLOCK_TYPE_VALUES.map((type) => ({
            value: type,
            label: t(`pageBrowser.filter.blockType.${type}`),
          }))}
          excludeLabel={t('pageBrowser.filter.excludeLabel')}
          initial={ofKind(current, 'BlockType')}
          onAdd={(values, exclude) =>
            adding(onAddFilter, close)({ type: 'BlockType', values, exclude })
          }
        />
      ),
    },
    {
      key: 'due',
      icon: FILTER_ICONS.due,
      label: t('pageBrowser.filter.facetDueDate'),
      example: t('filters.example.dateBefore'),
      form: (close) => (
        <DatePredicateForm
          initial={ofKind(current, 'DueDate')?.predicate}
          onAdd={(predicate) => adding(onAddFilter, close)({ type: 'DueDate', predicate })}
        />
      ),
    },
    {
      key: 'scheduled',
      icon: FILTER_ICONS.scheduled,
      label: t('pageBrowser.filter.facetScheduled'),
      example: t('filters.example.dateBefore'),
      form: (close) => (
        <DatePredicateForm
          initial={ofKind(current, 'Scheduled')?.predicate}
          onAdd={(predicate) => adding(onAddFilter, close)({ type: 'Scheduled', predicate })}
        />
      ),
    },
    {
      key: 'created',
      icon: FILTER_ICONS.created,
      label: t('pageBrowser.filter.facetCreated'),
      example: t('filters.example.dateAfter'),
      form: (close) => (
        <CreatedForm
          initial={ofKind(current, 'Created')}
          onAdd={(after, before) => adding(onAddFilter, close)({ type: 'Created', after, before })}
        />
      ),
    },
    {
      key: 'linksTo',
      icon: FILTER_ICONS.linksTo,
      label: t('pageBrowser.filter.facetLinksTo'),
      example: t('filters.example.page'),
      description: t('pageBrowser.filter.facetLinksToDesc'),
      form: (close) => (
        <LinkTargetForm
          onSelect={(target) => adding(onAddFilter, close)({ type: 'LinksTo', target })}
        />
      ),
    },
    {
      key: 'linkedFrom',
      icon: FILTER_ICONS.linkedFrom,
      label: t('pageBrowser.filter.facetLinkedFrom'),
      example: t('filters.example.page'),
      description: t('pageBrowser.filter.facetLinkedFromDesc'),
      form: (close) => (
        <LinkTargetForm
          onSelect={(source) => adding(onAddFilter, close)({ type: 'LinkedFrom', source })}
        />
      ),
    },
  ]
  if (renderMatcherEditor) {
    const related = (close: () => void, by: Relation): React.ReactNode =>
      renderMatcherEditor({
        initial: ofKind(current, 'Related')?.matcher,
        onApply: (matcher) => adding(onAddFilter, close)({ type: 'Related', by, matcher }),
      })
    items.push(
      {
        key: 'onPage',
        icon: FILTER_ICONS.sourcePage,
        label: t('pageBrowser.filter.facetOnPage'),
        example: t('filters.example.tag'),
        description: t('pageBrowser.filter.facetOnPageDesc'),
        form: (close) => related(close, { type: 'Page' }),
      },
      {
        key: 'linksToMatching',
        icon: FILTER_ICONS.linksTo,
        label: t('pageBrowser.filter.facetLinksToMatching'),
        example: t('filters.example.tag'),
        description: t('pageBrowser.filter.facetLinksToMatchingDesc'),
        form: (close) => related(close, { type: 'LinksTo' }),
      },
      {
        key: 'linkedFromMatching',
        icon: FILTER_ICONS.linkedFrom,
        label: t('pageBrowser.filter.facetLinkedFromMatching'),
        example: t('filters.example.tag'),
        description: t('pageBrowser.filter.facetLinkedFromMatchingDesc'),
        form: (close) => related(close, { type: 'LinkedFrom' }),
      },
      {
        key: 'below',
        icon: FILTER_ICONS.below,
        label: t('pageBrowser.filter.facetBelow'),
        example: t('filterState.todo'),
        description: t('pageBrowser.filter.facetBelowDesc'),
        form: (close) => related(close, { type: 'Below' }),
      },
      {
        key: 'propertyMatching',
        icon: FILTER_ICONS.property,
        label: t('pageBrowser.filter.facetPropertyMatching'),
        example: t('filters.example.tag'),
        description: t('pageBrowser.filter.facetPropertyMatchingDesc'),
        form: (close) => (
          <PropertyMatcherForm renderEditor={(key) => related(close, { type: 'Property', key })} />
        ),
      },
    )
    items.push({
      key: 'hasParent',
      icon: FILTER_ICONS.hasParent,
      label: t('pageBrowser.filter.facetHasParentMatching'),
      example: t('filterState.todo'),
      description: t('pageBrowser.filter.facetHasParentMatchingDesc'),
      form: (close) =>
        renderMatcherEditor({
          initial: ofKind(current, 'HasParentMatching')?.matcher,
          onApply: (matcher) => adding(onAddFilter, close)({ type: 'HasParentMatching', matcher }),
        }),
    })
  }
  return items
}

/** Pages' own filters. */
function pageItems(t: TFunction, onAddFilter: AddFilter): AddFilterItem[] {
  return [
    {
      key: 'orphan',
      icon: FILTER_ICONS.noLinks,
      label: t('pageBrowser.filter.facetOrphan'),
      onSelect: () => onAddFilter({ type: 'Orphan' }),
    },
    {
      key: 'stub',
      icon: FILTER_ICONS.emptyPage,
      label: t('pageBrowser.filter.facetStub'),
      onSelect: () => onAddFilter({ type: 'Stub' }),
    },
    {
      key: 'noInboundLinks',
      icon: FILTER_ICONS.noInboundLinks,
      label: t('pageBrowser.filter.facetHasNoInboundLinks'),
      onSelect: () => onAddFilter({ type: 'HasNoInboundLinks' }),
    },
    {
      key: 'excludeJournal',
      icon: FILTER_ICONS.excludeJournal,
      label: t('pageBrowser.filter.facetExcludeJournalPages'),
      example: '2026-01-31',
      onSelect: () => onAddFilter(EXCLUDE_JOURNAL_PAGES_FILTER),
    },
  ]
}

export function AddFilterPopover({
  onAddFilter,
  warnManyFilters,
  hidePagesFacets,
  showAdvancedFacets = false,
  renderMatcherEditor,
}: AddFilterPopoverProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <AddFilterMenu
      items={[
        ...sharedItems(t, onAddFilter, showAdvancedFacets),
        ...(showAdvancedFacets ? blockItems(t, onAddFilter, renderMatcherEditor) : []),
        ...(hidePagesFacets ? [] : pageItems(t, onAddFilter)),
      ]}
      note={warnManyFilters ? t('pageBrowser.filter.manyFiltersWarning') : undefined}
    />
  )
}

/** By a filter's type, the row of *Add filter* whose form makes one; none for what no form can say. */
const ITEM_KEYS: Readonly<Partial<Record<FilterPrimitive['type'], string>>> = {
  Tag: 'tag',
  PathGlob: 'path',
  HasProperty: 'property',
  LastEdited: 'lastEdited',
  Priority: 'priority',
  State: 'state',
  BlockType: 'blockType',
  DueDate: 'due',
  Scheduled: 'scheduled',
  Created: 'created',
  LinksTo: 'linksTo',
  LinkedFrom: 'linkedFrom',
  HasParentMatching: 'hasParent',
}

const RELATED_KEYS: Readonly<Record<Relation['type'], string | null>> = {
  Page: 'onPage',
  LinksTo: 'linksToMatching',
  LinkedFrom: 'linkedFromMatching',
  Below: 'below',
  // Its form asks for the property first and has no place to show the one it has.
  Property: null,
}

function itemKeyOf(filter: FilterPrimitive): string | null {
  if (filter.type === 'Related') return RELATED_KEYS[filter.by.type]
  // The property's form asks for one value, not for a range.
  if (filter.type === 'HasProperty' && filter.predicate.type === 'Between') return null
  // Nor does a priority's form have a row for none.
  if (filter.type === 'Priority' && filter.is_null) return null
  return ITEM_KEYS[filter.type] ?? null
}

/**
 * Around a query's filter pill: a press on the pill opens the form that made the
 * filter, filled in, and what the form says takes the filter's place.
 */
export function EditFilterPopover({
  sheetTitle,
  filter,
  onChange,
  renderMatcherEditor,
  children,
}: {
  /** What the pill says. */
  sheetTitle: string
  filter: FilterPrimitive
  onChange: (filter: FilterPrimitive) => void
  renderMatcherEditor: AddFilterPopoverProps['renderMatcherEditor']
  /** The pill, which takes a ref and event props. */
  children: React.ReactElement
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const key = itemKeyOf(filter)
  const item = [
    ...sharedItems(t, onChange, true, filter),
    ...blockItems(t, onChange, renderMatcherEditor, filter),
  ].find((one) => one.key === key)
  if (!item || !('form' in item)) return children
  return (
    <Popover open={open} onOpenChange={setOpen} sheetTitle={sheetTitle}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2" aria-label={item.label}>
        <h3 className="text-sm font-medium">{item.label}</h3>
        {item.form(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  )
}
