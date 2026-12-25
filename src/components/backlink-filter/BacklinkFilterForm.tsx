/**
 * BacklinkFilterForm — the form of one row of the references' *Add filter*
 * menu. One module, so the builder loads all of them on the first press
 * instead of with every page.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CreatedForm } from '@/components/filters/forms/CreatedForm'
import { ChoiceRows } from '@/components/filters/forms/FilterForm'
import { PropertyForm } from '@/components/filters/forms/PropertyForm'
import { useStateFilterOptions } from '@/components/filters/forms/stateVocabulary'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import { TextForm } from '@/components/filters/forms/TextForm'
import {
  type FormPredicate,
  type PropertyOpKind,
  type PropertyValueKind,
  VALUE_BEARING_OPS,
} from '@/components/PageBrowser/add-filter/vocab'
import { IncludeExcludeToggle } from '@/components/search/filter-forms/IncludeExcludeToggle'
import { Input } from '@/components/ui/input'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { BacklinkFilter } from '@/lib/bindings'
import { displayPageTitle, matchesPageTitle } from '@/lib/date-utils'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { TASK_STATES } from '@/lib/task-states'

export type BacklinkFilterKind =
  | 'sourcePage'
  | 'type'
  | 'status'
  | 'priority'
  | 'contains'
  | 'property'
  | 'created'
  | 'tag'
  | 'tagPrefix'

export interface SourcePageOption {
  pageId: string
  pageTitle: string | null
  blockCount: number
}

const NONE = 'none'

/**
 * `none` ("no state" / "no priority", as search's `state:none`). No variant
 * says `IS NULL`, so this is "none of the values the app sets": task states are
 * locked to `TASK_STATES`, but a block keeping a priority level since removed
 * from the options also counts as `none`.
 */
function noneOf(leaves: BacklinkFilter[]): BacklinkFilter {
  return { type: 'Not', filter: { type: 'Or', filters: leaves } }
}

// State and priority live in their `blocks` columns, never in
// `block_properties` (migrations 0012, 0088), so a property filter matches none.
function stateFilter(value: string): BacklinkFilter {
  return value === NONE
    ? noneOf(TASK_STATES.map((state) => ({ type: 'TodoState', state })))
    : { type: 'TodoState', state: value }
}

function priorityFilter(value: string): BacklinkFilter {
  return value === NONE
    ? noneOf(PRIORITY_LEVELS.map((level) => ({ type: 'Priority', level })))
    : { type: 'Priority', level: value }
}

function propertyFilter(key: string, predicate: FormPredicate): BacklinkFilter {
  if (predicate.type === 'Exists') return { type: 'PropertyIsSet', key }
  if (predicate.type === 'NotExists') return { type: 'PropertyIsEmpty', key }
  const op = predicate.type === 'Ne' ? 'Neq' : predicate.type
  const { value } = predicate
  if (value.type === 'Num') return { type: 'PropertyNum', key, op, value: value.value }
  return {
    type: value.type === 'Date' ? 'PropertyDate' : 'PropertyText',
    key,
    op,
    value: String(value.value),
  }
}

/** No variant compares a property that holds a page, only whether it is set. */
const offersOp = (op: PropertyOpKind, kind: PropertyValueKind): boolean =>
  kind !== 'Ref' || !VALUE_BEARING_OPS.has(op)

export function BacklinkFilterForm({
  kind,
  sourcePages,
  onAdd,
}: {
  kind: BacklinkFilterKind
  sourcePages: readonly SourcePageOption[]
  onAdd: (filter: BacklinkFilter) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const stateOptions = useStateFilterOptions()
  switch (kind) {
    case 'sourcePage': {
      return <SourcePageForm sourcePages={sourcePages} onAdd={onAdd} />
    }
    case 'type': {
      return (
        <ChoiceRows
          choices={['content', 'page', 'tag'].map((value) => ({
            value,
            label: t(`pageBrowser.filter.blockType.${value}`),
          }))}
          onPick={(block_type) => onAdd({ type: 'BlockType', block_type })}
        />
      )
    }
    case 'status': {
      return <ChoiceRows choices={stateOptions} onPick={(value) => onAdd(stateFilter(value))} />
    }
    case 'priority': {
      return (
        <ChoiceRows
          choices={[
            ...PRIORITY_LEVELS.map((level) => ({ value: level, label: level })),
            { value: NONE, label: t('filterState.none') },
          ]}
          onPick={(value) => onAdd(priorityFilter(value))}
        />
      )
    }
    case 'contains': {
      return (
        <TextForm
          label={t('backlink.containsTextLabel')}
          placeholder={t('backlink.searchTextPlaceholder')}
          onAdd={(query) => onAdd({ type: 'Contains', query })}
        />
      )
    }
    case 'property': {
      return (
        <PropertyForm
          offersOp={offersOp}
          onAdd={(key, predicate) => onAdd(propertyFilter(key, predicate))}
        />
      )
    }
    case 'created': {
      return (
        <CreatedForm onAdd={(after, before) => onAdd({ type: 'CreatedInRange', after, before })} />
      )
    }
    case 'tag': {
      return <TagSearchList onSelect={({ tag_id }) => onAdd({ type: 'HasTag', tag_id })} />
    }
    case 'tagPrefix': {
      return (
        <TextForm
          label={t('backlink.tagPrefixLabel')}
          placeholder={t('backlink.tagPrefixPlaceholder')}
          onAdd={(prefix) => onAdd({ type: 'HasTagPrefix', prefix })}
        />
      )
    }
  }
}

/** *is* or *is not* one of the pages the references come from, most references first. */
function SourcePageForm({
  sourcePages,
  onAdd,
}: {
  sourcePages: readonly SourcePageOption[]
  onAdd: (filter: BacklinkFilter) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [exclude, setExclude] = useState(false)
  const [search, setSearch] = useState('')
  const pages = sourcePages
    .map((page) => ({ ...page, title: page.pageTitle ?? t('block.untitled') }))
    .filter((page) => matchesPageTitle(page.title, search.trim()))
    .toSorted((a, b) => b.blockCount - a.blockCount)

  return (
    <div className="flex flex-col gap-2">
      <IncludeExcludeToggle
        negate={exclude}
        onChange={setExclude}
        label={t('search.filterHelper.matchMode')}
        includeLabel={t('backlink.sourcePageIs')}
        excludeLabel={t('backlink.sourcePageIsNot')}
      />
      <Input
        size="sm"
        placeholder={t('sourceFilter.searchPlaceholder')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        aria-label={t('sourceFilter.searchLabel')}
      />
      <ScrollArea className="max-h-48">
        {pages.map((page) => (
          <PopoverMenuItem
            key={page.pageId}
            onClick={() =>
              onAdd({
                type: 'SourcePage',
                included: exclude ? [] : [page.pageId],
                excluded: exclude ? [page.pageId] : [],
              })
            }
          >
            <span className="flex-1 truncate">{displayPageTitle(page.title)}</span>
            <span className="text-muted-foreground">({page.blockCount})</span>
          </PopoverMenuItem>
        ))}
        {pages.length === 0 && (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            {t('sourceFilter.noPagesFound')}
          </p>
        )}
      </ScrollArea>
    </div>
  )
}
