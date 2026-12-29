/**
 * List-style syntax handler — invoked when the block-level `1. ` /
 * `- ` input rule (`list-style-input-rule.ts`) detects a marker typed at the
 * start of a block and strips it, or an undo gives it back, with the style the block had. Persists the block's `listStyle` property,
 * mirroring `useCheckboxSyntax`'s shape (checkbox syntax is the existing
 * precedent for "a typed markdown-ish prefix commits an immediate property
 * write, not a content edit"). A task is a list kind: once the style
 * is written, a block that was a task loses its task state. Both are one undo
 * step.
 */

import { useCallback } from 'react'
import type { StoreApi } from 'zustand'

import type { OpRef } from '@/lib/bindings'
import type { UiCopy } from '@/lib/i18n'
import { type ListStyle, setListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { clearTaskStates, type PageBlockState } from '@/stores/page-blocks'
import { notifyUndoNewAction } from '@/stores/page-blocks-reducers'
import { holdUndoWhile } from '@/stores/undo-holds'

export interface UseListStyleSyntaxParams {
  focusedBlockId: string | null
  t: (key: string) => UiCopy
  pageStore: StoreApi<PageBlockState>
}

export type ListStyleSyntaxHandler = (style: ListStyle) => void

export function useListStyleSyntax({
  focusedBlockId,
  t,
  pageStore,
}: UseListStyleSyntaxParams): ListStyleSyntaxHandler {
  return useCallback(
    (style: ListStyle) => {
      if (!focusedBlockId) return
      void pageStore.getState().optimisticWrite(focusedBlockId, () => ({
        send: () => setListStyle(focusedBlockId, style),
        failed: (err: unknown) => {
          logger.error('useListStyleSyntax', 'setListStyle failed', { focusedBlockId, style }, err)
          notify.error(t('blockTree.setListStyleFailed'))
        },
        commit: (opRefs: OpRef[]) => {
          const { rootParentId } = pageStore.getState()
          return holdUndoWhile(rootParentId, async () => {
            notifyUndoNewAction(rootParentId, opRefs)
            if (style !== 'none') await clearTaskStates(pageStore, [focusedBlockId])
          })
        },
      }))
    },
    [focusedBlockId, t, pageStore],
  )
}
