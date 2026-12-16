/**
 * List-style syntax handler (#4552) — invoked when the block-level `1. ` /
 * `- ` input rule (`list-style-input-rule.ts`) detects a marker typed at the
 * start of a block and strips it. Persists the block's `listStyle` property,
 * mirroring `useCheckboxSyntax`'s shape (checkbox syntax is the existing
 * precedent for "a typed markdown-ish prefix commits an immediate property
 * write, not a content edit"). A task is a list kind (#5691 D3): once the style
 * is written, a block that was a task loses its task state. Both are one undo
 * step (#6156).
 *
 * The marker shows the style before the write answers, because Enter reads the
 * block's style from it (`focusedListStyle`): `- milk` and an Enter typed at
 * once continue the list (#7457). A failed write puts the old marker back.
 */

import { useCallback, useRef } from 'react'
import type { StoreApi } from 'zustand'

import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import type { UiCopy } from '@/lib/i18n'
import { setListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { clearTaskStates, type PageBlockState } from '@/stores/page-blocks'
import { notifyUndoNewAction } from '@/stores/page-blocks-reducers'

export interface UseListStyleSyntaxParams {
  focusedBlockId: string | null
  t: (key: string) => UiCopy
  pageStore: StoreApi<PageBlockState>
  rovingEditor: Pick<RovingEditorHandle, 'activeBlockId' | 'listMarker' | 'updateListMarker'>
}

export type ListStyleSyntaxHandler = (style: 'bullet' | 'ordered') => void

export function useListStyleSyntax({
  focusedBlockId,
  t,
  pageStore,
  rovingEditor,
}: UseListStyleSyntaxParams): ListStyleSyntaxHandler {
  // Re-entrancy guard, mirroring `useCheckboxSyntax`: prevents a rapid
  // double-fire on the same block from queueing two in-flight writes.
  const inProgress = useRef(false)

  return useCallback(
    (style: 'bullet' | 'ordered') => {
      if (!focusedBlockId) return
      if (inProgress.current) return
      inProgress.current = true
      const shown = rovingEditor.listMarker()
      rovingEditor.updateListMarker(style, undefined)
      setListStyle(focusedBlockId, style)
        .then(
          (opRefs) => {
            notifyUndoNewAction(pageStore.getState().rootParentId, opRefs)
            void clearTaskStates(pageStore, [focusedBlockId])
          },
          (err: unknown) => {
            if (rovingEditor.activeBlockId === focusedBlockId) {
              rovingEditor.updateListMarker(shown.style, shown.ordinal)
            }
            logger.error(
              'useListStyleSyntax',
              'setListStyle failed',
              { focusedBlockId, style },
              err,
            )
            notify.error(t('blockTree.setListStyleFailed'))
          },
        )
        .finally(() => {
          inProgress.current = false
        })
    },
    [focusedBlockId, t, pageStore, rovingEditor],
  )
}
