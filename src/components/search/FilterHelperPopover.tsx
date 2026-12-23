/**
 * FilterHelperPopover — Search's *Add filter* menu: a row per filter, with the
 * words that type it as its example. The tag and path forms hand back their
 * value; the others (under `./filter-forms/`) a built `FilterToken`, its span
 * `[0, 0]`.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { type AddFilterItem, AddFilterMenu } from '@/components/filters/AddFilterMenu'
import { FILTER_ICONS } from '@/components/filters/filter-icons'
import { PathForm } from '@/components/filters/forms/PathForm'
import { TagSearchList } from '@/components/filters/forms/TagSearchList'
import { SearchDateFilterForm } from '@/components/search/filter-forms/SearchDateFilterForm'
import { SearchPriorityFilterForm } from '@/components/search/filter-forms/SearchPriorityFilterForm'
import { SearchPropertyFilterForm } from '@/components/search/filter-forms/SearchPropertyFilterForm'
import { SearchStateFilterForm } from '@/components/search/filter-forms/SearchStateFilterForm'
import type { FilterToken } from '@/lib/search-query'

export interface FilterHelperPopoverProps {
  /** Add a tag filter to the AST (token form `tag:#name`). */
  onAddTag: (name: string) => void
  /** Add a `path:` filter (the chip carries the raw pattern). */
  onAddPathInclude: (glob: string) => void
  /** Add a `not-path:` filter. */
  onAddPathExclude: (glob: string) => void
  /** Add one of the other filters, as its token. */
  onAddFilter: (token: FilterToken) => void
}

/** Wraps an adder so that it closes the menu too. */
const then =
  <T,>(add: (value: T) => void, close: () => void) =>
  (value: T): void => {
    add(value)
    close()
  }

function searchFilterItems(
  t: TFunction,
  { onAddTag, onAddPathInclude, onAddPathExclude, onAddFilter }: FilterHelperPopoverProps,
): AddFilterItem[] {
  // The syntax quotes a pattern with a space in it, and has no escape for a
  // quote inside the quotes.
  const pathError = (pattern: string): string | null =>
    pattern.includes('"') ? t('search.filterHelper.pathValueInvalid') : null
  return [
    {
      key: 'tag',
      icon: FILTER_ICONS.tag,
      label: t('search.filterCategory.tag'),
      example: 'tag:#name',
      form: (close) => <TagSearchList onSelect={then((tag) => onAddTag(tag.name), close)} />,
    },
    {
      key: 'pathInclude',
      icon: FILTER_ICONS.path,
      label: t('search.filterCategory.pathInclude'),
      example: 'path:2026-01-*',
      form: (close) => <PathForm errorOf={pathError} onAdd={then(onAddPathInclude, close)} />,
    },
    {
      key: 'pathExclude',
      icon: FILTER_ICONS.pathExclude,
      label: t('search.filterCategory.pathExclude'),
      example: 'not-path:Archive/**',
      form: (close) => <PathForm errorOf={pathError} onAdd={then(onAddPathExclude, close)} />,
    },
    {
      key: 'state',
      icon: FILTER_ICONS.state,
      label: t('search.filterCategory.state'),
      example: 'state:TODO',
      form: (close) => <SearchStateFilterForm onAddFilter={then(onAddFilter, close)} />,
    },
    {
      key: 'priority',
      icon: FILTER_ICONS.priority,
      label: t('search.filterCategory.priority'),
      example: 'priority:1',
      form: (close) => <SearchPriorityFilterForm onAddFilter={then(onAddFilter, close)} />,
    },
    {
      key: 'due',
      icon: FILTER_ICONS.due,
      label: t('search.filterCategory.due'),
      example: 'due:today',
      form: (close) => <SearchDateFilterForm kind="due" onAddFilter={then(onAddFilter, close)} />,
    },
    {
      key: 'scheduled',
      icon: FILTER_ICONS.scheduled,
      label: t('search.filterCategory.scheduled'),
      example: 'scheduled:next-week',
      form: (close) => (
        <SearchDateFilterForm kind="scheduled" onAddFilter={then(onAddFilter, close)} />
      ),
    },
    {
      key: 'edited',
      icon: FILTER_ICONS.edited,
      label: t('search.filterCategory.lastEdited'),
      example: 'edited:7d',
      form: (close) => (
        <SearchDateFilterForm kind="edited" onAddFilter={then(onAddFilter, close)} />
      ),
    },
    {
      key: 'prop',
      icon: FILTER_ICONS.property,
      label: t('search.filterCategory.prop'),
      example: 'prop:key=value',
      form: (close) => <SearchPropertyFilterForm onAddFilter={then(onAddFilter, close)} />,
    },
  ]
}

export function FilterHelperPopover(props: FilterHelperPopoverProps): React.ReactElement {
  const { t } = useTranslation()
  return <AddFilterMenu items={searchFilterItems(t, props)} note={t('search.filterCategoryTip')} />
}
