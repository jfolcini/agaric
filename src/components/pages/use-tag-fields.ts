/**
 * The fields of a tag: the property keys it lists under `tag_properties`,
 * which the blocks tagged with it are offered, and the write of that list.
 */

import { type UseQueryResult, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { notifyDefinitionWrite } from '@/components/properties/notify-definition-write'
import { unwrap } from '@/lib/app-error'
import type { PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { UiCopy } from '@/lib/i18n'
import { savePropertyList } from '@/lib/property-save-utils'
import { queryClient } from '@/lib/query-client'
import { reportIpcError, reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { requireActiveScope } from '@/lib/space-scope'
import { useSpaceStore } from '@/stores/space'

/** Every query about a tag's fields starts with this. */
export const TAG_FIELDS_KEY = ['tagProperties'] as const

const KEY = 'tag_properties'
const NONE: string[] = []

function listedKeys(rows: PropertyRow[] | undefined): string[] {
  const list = rows?.find((r) => r.key === KEY)?.value_list ?? []
  return list.filter((item): item is string => typeof item === 'string')
}

/** The keys `tagId` itself lists. Unread ones are no empty list: a write replaces the whole of it. */
export const useTagKeys = (tagId: string): UseQueryResult<string[]> => useTagRows(tagId, listedKeys)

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
      select,
      queryFn: async (): Promise<PropertyRow[]> => {
        try {
          return unwrap(await commands.getProperties(tagId))
        } catch (err) {
          reportIpcError('useTagRows', 'tagProperties.loadFailed', err, t, { tagId })
          throw err
        }
      },
    },
    queryClient,
  )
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

/** Writes `tagId`'s list and says `message` in a toast that offers Undo. */
export function useTagKeysWrite(tagId: string): (next: string[], message: UiCopy) => Promise<void> {
  const { t } = useTranslation()
  // Every tag's: a nested tag reads its parents' lists too.
  const refresh = () => void queryClient.invalidateQueries({ queryKey: TAG_FIELDS_KEY })
  return async (next, message) => {
    try {
      const refs = await savePropertyList(tagId, KEY, next)
      notifyDefinitionWrite(message, refs, refresh)
      refresh()
    } catch (err) {
      reportIpcErrorWithReason('useTagKeysWrite', 'tagProperties.saveFailed', err, t, { tagId })
    }
  }
}
