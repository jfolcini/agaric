/**
 * The tag whose pages a page-reference key takes (`author` takes `person`):
 * the keys are listed on that tag under `tag_referenced_by`, and a picker of
 * the key offers its pages first.
 */

import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { TAG_FIELDS_KEY } from '@/components/pages/use-tag-fields'
import { notifyDefinitionWrite } from '@/components/properties/notify-definition-write'
import { unwrap } from '@/lib/app-error'
import { commands, type OpRef, type ReferenceClass } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { savePropertyList } from '@/lib/property-save-utils'
import { formatPropertyName } from '@/lib/property-utils'
import { queryClient } from '@/lib/query-client'
import { reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { useSpaceStore } from '@/stores/space'

const KEY = 'tag_referenced_by'
const NONE: ReferenceClass[] = []

/** The tags whose pages `key` takes, by name; `undefined` until they are read, and for no key. */
export function useReferenceClasses(key: string | null): ReferenceClass[] | undefined {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const { data, isError } = useQuery(
    {
      queryKey: [...TAG_FIELDS_KEY, 'reference', spaceId, key],
      staleTime: 0,
      enabled: spaceId !== null && key !== null,
      queryFn: async (): Promise<ReferenceClass[]> => {
        try {
          return unwrap(await commands.listReferenceClasses(spaceId ?? '', key ?? ''))
        } catch (err) {
          // Every page is still offered, without an order.
          logger.warn('useReferenceClasses', 'reading the tags of a key failed', { key }, err)
          throw err
        }
      },
    },
    queryClient,
  )
  return isError || spaceId === null ? NONE : data
}

/** The keys `tagId` lists, with `key` added or taken off. */
async function writeKey(tagId: string, key: string, listed: boolean): Promise<OpRef[]> {
  const rows = unwrap(await commands.getProperties(tagId))
  const others = (rows.find((row) => row.key === KEY)?.value_list ?? []).filter((k) => k !== key)
  return savePropertyList(tagId, KEY, listed ? [...others, key] : others)
}

/**
 * Makes `key` take the pages of `to`, or of any page for null, in place of
 * those of `from`, with a toast that offers Undo. The new tag is written
 * first: a failure in between leaves the pages of both first.
 */
export function useReferenceClassWrite(
  key: string,
): (from: readonly ReferenceClass[], to: { tag_id: string; name: string } | null) => Promise<void> {
  const { t } = useTranslation()
  const refresh = () => void queryClient.invalidateQueries({ queryKey: TAG_FIELDS_KEY })
  return async (from, to) => {
    try {
      const refs = to === null ? [] : await writeKey(to.tag_id, key, true)
      for (const { tag_id } of from) {
        if (tag_id !== to?.tag_id) refs.push(...(await writeKey(tag_id, key, false)))
      }
      const name = formatPropertyName(key, t)
      const message =
        to === null
          ? t('tagProperties.pagesOfAny', { key: name })
          : t('tagProperties.pagesOfTag', { key: name, tag: to.name })
      notifyDefinitionWrite(message, refs, refresh, { id: `${KEY}:${key}` })
    } catch (err) {
      reportIpcErrorWithReason('useReferenceClassWrite', 'tagProperties.saveFailed', err, t, {
        key,
      })
    } finally {
      refresh()
    }
  }
}
