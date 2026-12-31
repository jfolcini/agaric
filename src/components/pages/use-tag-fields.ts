/**
 * The fields of a tag: the property keys it lists under `tag_properties`,
 * which the blocks tagged with it are offered, the default it gives under each
 * (`tag_defaults`), and the writes of both.
 */

import { type UseQueryResult, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { notifyDefinitionWrite } from '@/components/properties/notify-definition-write'
import { TAG_FIELDS_QUERY_ROOT } from '@/hooks/derived-caches'
import type { TagEntry } from '@/hooks/useBlockTags'
import { useSpaceTags } from '@/hooks/useSpaceTags'
import { unwrap } from '@/lib/app-error'
import type { PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { UiCopy } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { savePropertyList } from '@/lib/property-save-utils'
import { formatPropertyName } from '@/lib/property-utils'
import { queryClient } from '@/lib/query-client'
import { reportIpcError, reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { requireActiveScope } from '@/lib/space-scope'
import { foldAsciiUppercase } from '@/lib/sqlite-collation'
import { useSpaceStore } from '@/stores/space'
import { holdUndo } from '@/stores/undo-holds'

/** Every query about a tag's fields starts with this. */
export const TAG_FIELDS_KEY = [TAG_FIELDS_QUERY_ROOT] as const

const KEY = 'tag_properties'
const DEFAULTS_KEY = 'tag_defaults'
const NONE: string[] = []

/** Whether tag `name` is nested under `parent`, letter case as the backend's `NOCASE`. */
const nestsUnder = (name: string, parent: string): boolean =>
  foldAsciiUppercase(name).startsWith(`${foldAsciiUppercase(parent)}/`)

/** A date's default that is the day the block gets the tag (`TAG_DEFAULT_TODAY`). */
export const TODAY_DEFAULT = 'today'

/** A default per key, as a property line writes the value. */
export type TagDefaults = Record<string, string>

function listedKeys(rows: PropertyRow[] | undefined): string[] {
  const list = rows?.find((r) => r.key === KEY)?.value_list ?? []
  return list.filter((item): item is string => typeof item === 'string')
}

function givenDefaults(rows: PropertyRow[] | undefined): TagDefaults {
  const text = rows?.find((r) => r.key === DEFAULTS_KEY)?.value_text
  const given: unknown = text == null ? {} : JSON.parse(text)
  return Object.fromEntries(
    Object.entries(given ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'),
  )
}

let tableWrites: Promise<void> = Promise.resolve()

/**
 * Writes of a tag's table (`use-tag-table.ts`) go one at a time: of two quick
 * changes the later one stands. The table shows a change before it is written,
 * so a read waits for them too: between two, it would bring the first one back.
 */
export function queueTableWrite(write: () => Promise<void>): Promise<void> {
  tableWrites = tableWrites.then(write)
  return tableWrites
}

/** What `select` reads of `tagId`'s own properties. */
export function useTagRows<T>(
  tagId: string,
  select: (rows: PropertyRow[]) => T,
): UseQueryResult<T> {
  const { t } = useTranslation()
  return useQuery(
    {
      queryKey: [...TAG_FIELDS_KEY, tagId],
      staleTime: 0,
      queryFn: async (): Promise<PropertyRow[]> => {
        await tableWrites
        try {
          return unwrap(await commands.getProperties(tagId))
        } catch (err) {
          notify.error(t('tagProperties.loadFailed'))
          throw err
        }
      },
      select,
    },
    queryClient,
  )
}

/** The keys `tagId` itself lists. Unread ones are no empty list: a write replaces the whole of it. */
export function useTagKeys(tagId: string): UseQueryResult<string[]> {
  return useTagRows(tagId, listedKeys)
}

/** The defaults `tagId` gives. */
export function useTagDefaults(tagId: string): UseQueryResult<TagDefaults> {
  return useTagRows(tagId, givenDefaults)
}

/**
 * The keys listed by the tags `tagName` nests under (`book` for `book/novel`),
 * the nearest first, whose fields its blocks are offered too
 * (`list_suggested_properties`); `undefined` until they are read.
 */
export function useParentTagKeys(tagId: string, tagName: string): string[] | undefined {
  const { t } = useTranslation()
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const nested = tagName.includes('/')
  const { data } = useQuery(
    {
      queryKey: [...TAG_FIELDS_KEY, tagId, 'parents', spaceId, tagName],
      staleTime: 0,
      enabled: nested,
      queryFn: async (): Promise<string[]> => {
        if (spaceId === null) return []
        try {
          const tags = unwrap(await commands.listAllTagsInSpace(requireActiveScope(spaceId)))
          const parents = tags
            .filter((tag) => nestsUnder(tagName, tag.name))
            .toSorted((a, b) => b.name.length - a.name.length)
            .map((tag) => tag.tag_id)
          if (parents.length === 0) return []
          const rows = unwrap(await commands.getBatchProperties(parents))
          return parents.flatMap((id) => listedKeys(rows[id]))
        } catch (err) {
          reportIpcError('useParentTagKeys', 'tagProperties.loadFailed', err, t, { tagId })
          return []
        }
      },
    },
    queryClient,
  )
  return nested ? data : NONE
}

/**
 * The keys listed by `tags` and by those of `allTags` each nests under, the
 * nearest first, as `list_suggested_properties` offers them; none until read.
 */
export function useFieldsOfTags(
  tags: readonly TagEntry[],
  allTags: readonly TagEntry[],
): readonly string[] {
  const { t } = useTranslation()
  const ids = tags.flatMap((tag) => [
    tag.id,
    ...allTags
      .filter((other) => nestsUnder(tag.name, other.name))
      .toSorted((a, b) => b.name.length - a.name.length)
      .map((other) => other.id),
  ])
  const { data } = useQuery(
    {
      queryKey: [...TAG_FIELDS_KEY, 'of', ...ids],
      staleTime: 0,
      enabled: ids.length > 0,
      queryFn: async (): Promise<string[]> => {
        try {
          const rows = unwrap(await commands.getBatchProperties([...new Set(ids)]))
          return [...new Set(ids.flatMap((id) => listedKeys(rows[id])))]
        } catch (err) {
          reportIpcError('useFieldsOfTags', 'tagProperties.loadFailed', err, t)
          return NONE
        }
      },
    },
    queryClient,
  )
  return data ?? NONE
}

/** Whether a tag is nested under `tagName` (`book/novel` under `book`); `undefined` until read. */
export function useHasNestedTags(tagName: string): boolean | undefined {
  const { tags, loading } = useSpaceTags(useSpaceStore((s) => s.currentSpaceId))
  if (loading) return undefined
  return tags.some((tag) => nestsUnder(tag.name, tagName))
}

/** Writes `tagId`'s list and says `message` in a toast that offers Undo. */
export function useTagKeysWrite(tagId: string): (next: string[], message: UiCopy) => Promise<void> {
  const { t } = useTranslation()
  // Every tag's: a nested tag reads its parents' lists too.
  const refresh = () => void queryClient.invalidateQueries({ queryKey: TAG_FIELDS_KEY })
  return async (next, message) => {
    const recorded = holdUndo(null)
    try {
      const refs = await savePropertyList(tagId, KEY, next)
      notifyDefinitionWrite(message, refs, refresh, { id: `${KEY}:${tagId}`, pageId: tagId })
      refresh()
    } catch (err) {
      reportIpcErrorWithReason('useTagKeysWrite', 'tagProperties.saveFailed', err, t, { tagId })
    } finally {
      recorded()
    }
  }
}

let lastDefaultWrite: Promise<void> = Promise.resolve()

/**
 * Writes `value` as the default `tagId` gives under `key`, or takes it away
 * when null, with a toast that offers Undo. Each write reads what the tag holds
 * and waits for the one before it: leaving one field by a press on another's
 * button writes both, and both stand. A default of a key the tag no longer
 * lists goes with the write.
 */
export function useTagDefaultWrite(
  tagId: string,
): (key: string, value: string | null) => Promise<void> {
  const { t } = useTranslation()
  const refresh = () => void queryClient.invalidateQueries({ queryKey: TAG_FIELDS_KEY })
  const write = async (key: string, value: string | null): Promise<void> => {
    try {
      const rows = unwrap(await commands.getProperties(tagId))
      const listed = new Set(listedKeys(rows))
      const kept = Object.entries(givenDefaults(rows)).filter(([k]) => k !== key && listed.has(k))
      const next = Object.fromEntries(value === null ? kept : [...kept, [key, value]])
      const refs =
        Object.keys(next).length === 0
          ? unwrap(await commands.deleteProperty(tagId, DEFAULTS_KEY)).op_refs
          : unwrap(
              await commands.setProperty(tagId, DEFAULTS_KEY, {
                value_text: JSON.stringify(next),
                value_num: null,
                value_date: null,
                value_ref: null,
                value_bool: null,
              }),
            ).op_refs
      const name = formatPropertyName(key, t)
      const message =
        value === null
          ? t('tagProperties.defaultRemoved', { key: name })
          : t('tagProperties.defaultSaved', { key: name })
      notifyDefinitionWrite(message, refs, refresh, {
        id: `${DEFAULTS_KEY}:${tagId}`,
        pageId: tagId,
      })
    } catch (err) {
      reportIpcErrorWithReason('useTagDefaultWrite', 'tagProperties.saveFailed', err, t, { tagId })
    } finally {
      refresh()
    }
  }
  return (key, value) =>
    (lastDefaultWrite = lastDefaultWrite.then(() => write(key, value)).finally(holdUndo(null)))
}
