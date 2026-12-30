/**
 * usePageTemplateMeta — page-level template metadata for `PageHeader`.
 *
 * Loads the three property-derived booleans the kebab menu and
 * `t('space.moveTo')` sub-menu need (`isTemplate`, `isJournalTemplate`,
 * `isSpaceBlock`), and exposes the toggle handlers for
 * the two template flags. The factory pattern (`createTemplateToggle`)
 * collapses the template/journal-template
 * handlers into a single closure so adding a third template kind
 * costs one extra `useMemo` derivation rather than another copy-paste.
 *
 * Extracted from `PageHeader.tsx` so the orchestrator stays under the LOC
 * budget without forcing each handler into its own micro-component.
 */

import { useCallback, useEffect, useMemo } from 'react'

import { usePageProperties } from '@/hooks/usePageProperties'
import { unwrap } from '@/lib/app-error'
import type { OpRef, PropertyRow } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { pagePropertiesQueryKey } from '@/lib/property-caches'
import { queryClient } from '@/lib/query-client'
import { unsetOtherJournalTemplates } from '@/lib/template-utils'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface UsePageTemplateMetaReturn {
  isTemplate: boolean
  isJournalTemplate: boolean
  /** Which kind it is, the journal's before a page's. */
  template: 'journal' | 'page' | null
  isSpaceBlock: boolean
  /** Toggle `template=true`; flips the local flag + persists. */
  handleToggleTemplate: () => Promise<void>
  /** The same for `journal-template=true`, which setting takes from the space's other pages. */
  handleToggleJournalTemplate: () => Promise<void>
}

const isTrue = (props: PropertyRow[] | undefined, key: string): boolean =>
  props?.some((p) => p.key === key && p.value_text === 'true') ?? false

/**
 * `onAfterToggle` runs after every successful (or failed) template
 * toggle. The previous inline implementation closed the kebab menu in
 * exactly this slot, so we expose it as a callback rather than coupling
 * the hook to the kebab state itself.
 */
export function usePageTemplateMeta(
  pageId: string,
  t: (key: string) => UiCopy,
  onAfterToggle: () => void,
): UsePageTemplateMetaReturn {
  const { data: props, error } = usePageProperties(pageId)
  const isTemplate = isTrue(props, 'template')
  const isJournalTemplate = isTrue(props, 'journal-template')
  // `t('space.moveTo')` is hidden on a space block: spaces cannot be
  // moved into other spaces.
  const isSpaceBlock = isTrue(props, 'is_space')

  useEffect(() => {
    if (error) logger.warn('PageHeader', 'Failed to load template properties', { pageId }, error)
  }, [error, pageId])

  // The factory sits under `useMemo` keyed on `pageId/t`, which keeps
  // the two derived handlers stable across renders, matching the
  // `useCallback` semantics of the rest of the file.
  const createTemplateToggle = useMemo(
    () =>
      (
        key: string,
        currentState: boolean,
        removedKey: string,
        savedKey: string,
        failedKey: string,
      ) =>
      async () => {
        const refs: OpRef[] = []
        const recorded = holdUndo(null)
        try {
          if (currentState) {
            refs.push(...unwrap(await commands.deleteProperty(pageId, key)).op_refs)
            setStoredFlag(pageId, key, false)
            notify.success(t(removedKey))
          } else {
            const { op_refs } = unwrap(
              await commands.setProperty(pageId, key, {
                value_text: 'true',
                value_num: null,
                value_date: null,
                value_ref: null,
                value_bool: null,
              }),
            )
            refs.push(...op_refs)
            setStoredFlag(pageId, key, true)
            if (key === 'journal-template') {
              const { currentSpaceId } = useSpaceStore.getState()
              refs.push(...(await unsetOtherJournalTemplates(currentSpaceId, pageId)))
            }
            notify.success(t(savedKey))
          }
        } catch (err) {
          logger.error(
            'PageHeader',
            'Failed to toggle template property',
            {
              pageId,
              key,
            },
            err,
          )
          notify.error(t(failedKey))
        } finally {
          // Failed too: the first of its writes can be in.
          useUndoStore.getState().onNewAction(pageId, refs, undefined, { merge: false })
          recorded()
        }
        onAfterToggle()
      },
    [pageId, t, onAfterToggle],
  )

  const handleToggleTemplate = useCallback(
    () =>
      createTemplateToggle(
        'template',
        isTemplate,
        'pageHeader.templateRemoved',
        'pageHeader.templateSaved',
        'pageHeader.templateFailed',
      )(),
    [createTemplateToggle, isTemplate],
  )

  const handleToggleJournalTemplate = useCallback(
    () =>
      createTemplateToggle(
        'journal-template',
        isJournalTemplate,
        'pageHeader.journalTemplateRemoved',
        'pageHeader.journalTemplateSaved',
        'pageHeader.journalTemplateFailed',
      )(),
    [createTemplateToggle, isJournalTemplate],
  )

  return {
    isTemplate,
    isJournalTemplate,
    template: isJournalTemplate ? 'journal' : isTemplate ? 'page' : null,
    isSpaceBlock,
    handleToggleTemplate,
    handleToggleJournalTemplate,
  }
}

/** Mirror a confirmed flag write into the shared page-properties cache. */
export function setStoredFlag(pageId: string, key: string, on: boolean): void {
  queryClient.setQueryData<PropertyRow[]>(pagePropertiesQueryKey(pageId), (rows = []) => {
    const others = rows.filter((p) => p.key !== key)
    if (!on) return others
    return [
      ...others,
      {
        key,
        value_text: 'true',
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      },
    ]
  })
}
