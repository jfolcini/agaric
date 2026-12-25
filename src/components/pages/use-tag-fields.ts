/**
 * The fields of a tag: the property keys it lists under `tag_properties`,
 * which the blocks tagged with it are offered, the default it gives under each
 * (`tag_defaults`), whether its table lists the rows of the tags nested under it
 * (`tag_nested_rows`), and the writes of each.
 */

import { type UseQueryResult, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { notifyDefinitionWrite } from '@/components/properties/notify-definition-write'
import { unwrap } from '@/lib/app-error'
import type { PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { UiCopy } from '@/lib/i18n'
import { handleSaveProperty, savePropertyList } from '@/lib/property-save-utils'
import { queryClient } from '@/lib/query-client'
import { reportIpcError, reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { requireActiveScope } from '@/lib/space-scope'
import { useSpaceStore } from '@/stores/space'

/** Every query about a tag's fields starts with this. */
export const TAG_FIELDS_KEY = ['tagProperties'] as const

const KEY = 'tag_properties'
const DEFAULTS_KEY = 'tag_defaults'
const NESTED_KEY = 'tag_nested_rows'
const NONE: string[] = []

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

function useTagRows<T>(tagId: string, select: (rows: PropertyRow[]) => T): UseQueryResult<T> {
  const { t } = useTranslation()
  return useQuery(
    {
      queryKey: [...TAG_FIELDS_KEY, tagId],
      staleTime: 0,
      queryFn: async (): Promise<PropertyRow[]> => {
        try {
          return unwrap(await commands.getProperties(tagId))
        } catch (err) {
          reportIpcError('useTagRows', 'tagProperties.loadFailed', err, t, { tagId })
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
            .filter((tag) => tagName.toLowerCase().startsWith(`${tag.name.toLowerCase()}/`))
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

const listsNested = (rows: PropertyRow[]): boolean =>
  rows.some((row) => row.key === NESTED_KEY && row.value_text === 'true')

/** Whether the table of `tagId` also lists what carries a tag nested under it. */
export function useNestedRows(tagId: string): UseQueryResult<boolean> {
  return useTagRows(tagId, listsNested)
}

/** Whether a tag is nested under `tagName` (`book/novel` under `book`). */
export function useHasNestedTags(tagId: string, tagName: string): boolean {
  const { t } = useTranslation()
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { data = false } = useQuery(
    {
      queryKey: [...TAG_FIELDS_KEY, tagId, 'nested', spaceId, tagName],
      staleTime: 0,
      enabled: spaceId !== null,
      queryFn: async (): Promise<boolean> => {
        try {
          const tags = unwrap(
            await commands.listAllTagsInSpace(requireActiveScope(spaceId as string)),
          )
          return tags.some((tag) => tag.name.toLowerCase().startsWith(`${tagName.toLowerCase()}/`))
        } catch (err) {
          reportIpcError('useHasNestedTags', 'tagProperties.loadFailed', err, t, { tagId })
          return false
        }
      },
    },
    queryClient,
  )
  return data
}

/** Writes whether the table of `tagId` lists the nested tags' rows too. */
export function useNestedRowsWrite(tagId: string): (nested: boolean) => Promise<void> {
  const { t } = useTranslation()
  return async (nested) => {
    try {
      if (nested) await handleSaveProperty(tagId, NESTED_KEY, 'true', 'text', undefined)
      else unwrap(await commands.deleteProperty(tagId, NESTED_KEY))
    } catch (err) {
      reportIpcErrorWithReason('useNestedRowsWrite', 'tagProperties.saveFailed', err, t, { tagId })
    } finally {
      void queryClient.invalidateQueries({ queryKey: TAG_FIELDS_KEY })
    }
  }
}

/** Writes `tagId`'s list and says `message` in a toast that offers Undo. */
export function useTagKeysWrite(tagId: string): (next: string[], message: UiCopy) => Promise<void> {
  const { t } = useTranslation()
  // Every tag's: a nested tag reads its parents' lists too.
  const refresh = () => void queryClient.invalidateQueries({ queryKey: TAG_FIELDS_KEY })
  return async (next, message) => {
    try {
      const refs = await savePropertyList(tagId, KEY, next)
      notifyDefinitionWrite(message, refs, refresh, `${KEY}:${tagId}`)
      refresh()
    } catch (err) {
      reportIpcErrorWithReason('useTagKeysWrite', 'tagProperties.saveFailed', err, t, { tagId })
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
      const message =
        value === null
          ? t('tagProperties.defaultRemoved', { key })
          : t('tagProperties.defaultSaved', { key })
      notifyDefinitionWrite(message, refs, refresh, `${DEFAULTS_KEY}:${tagId}`)
    } catch (err) {
      reportIpcErrorWithReason('useTagDefaultWrite', 'tagProperties.saveFailed', err, t, { tagId })
    } finally {
      refresh()
    }
  }
  return (key, value) => (lastDefaultWrite = lastDefaultWrite.then(() => write(key, value)))
}
