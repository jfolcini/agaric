/**
 * NewTaggedPage — the last row of what a tag is on: a field that makes a page
 * with the typed title and the tag. Enter makes it and leaves the field empty
 * for the next one; Escape empties it. A page that has the title already gets
 * the tag instead, with an Undo.
 *
 * The page and its tag are two writes. When the second fails the page stands
 * without the tag, and the error offers to tag it again.
 */

import { Plus } from 'lucide-react'
import type React from 'react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { TAGGED_ITEMS_KEY } from '@/components/pages/use-tagged-rows'
import { notifyDefinitionWrite } from '@/components/properties/notify-definition-write'
import { FieldError } from '@/components/ui/field-error'
import { type CreatedPage, usePageCreation } from '@/hooks/usePageCreation'
import { isInvalidOperation, unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { isComposingKey } from '@/lib/composing-key'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import { useUndoStore } from '@/stores/undo'

export interface NewTaggedPageProps {
  tagId: string
  tagName: string
  /** The page `pageId` got the tag here (`true`), or had that taken back. */
  onTagged?: ((pageId: string, tagged: boolean) => void) | undefined
}

export function NewTaggedPage({
  tagId,
  tagName,
  onTagged,
}: NewTaggedPageProps): React.ReactElement {
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const errorId = useId()
  const { createPage, createError, clearCreateError } = usePageCreation()

  const settle = (pageId: string, tagged: boolean): void => {
    onTagged?.(pageId, tagged)
    void queryClient.invalidateQueries({ queryKey: TAGGED_ITEMS_KEY })
  }

  const tag = async (page: CreatedPage): Promise<void> => {
    const names = { title: page.title, name: tagName }
    try {
      const { op_refs } = unwrap(await commands.addTag(page.id, tagId))
      settle(page.id, true)
      // Its making answers no ops to undo: Ctrl+Z must not take what was done before it instead.
      if (page.isNew) useUndoStore.getState().passOver()
      else {
        const untagged = () => settle(page.id, false)
        notifyDefinitionWrite(t('taggedItems.pageTagged', names), op_refs, untagged, {
          pageId: page.id,
        })
      }
    } catch (err) {
      if (!page.isNew && isInvalidOperation(err)) {
        settle(page.id, true)
        notify(t('taggedItems.pageHadTag', names))
        return
      }
      logger.error('NewTaggedPage', 'tagging the page failed', { pageId: page.id, tagId }, err)
      notify.retry(t('taggedItems.tagFailed', names), () => void tag(page), {
        id: `tag-page-${page.id}`,
      })
    }
  }

  const submit = async (): Promise<void> => {
    const name = title.trim()
    if (name === '') return
    setTitle('')
    const page = await createPage(name)
    // Refused: the title comes back, unless the next one is being typed.
    if (page === null) setTitle((typed) => typed || name)
    else await tag(page)
  }

  return (
    <div>
      <label className="flex h-10 items-center gap-1 px-3 text-sm text-muted-foreground hover:bg-muted/40 coarse:h-(--touch-target)">
        <Plus className="size-4 shrink-0" aria-hidden="true" />
        <input
          type="text"
          className="h-full min-w-0 flex-1 rounded-sm bg-transparent px-1 text-foreground outline-none placeholder:text-muted-foreground focus-ring-visible focus-visible:-outline-offset-3"
          placeholder={t('taggedItems.new')}
          aria-label={t('taggedItems.newPage', { name: tagName })}
          aria-invalid={createError !== null}
          aria-describedby={createError === null ? undefined : errorId}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value)
            clearCreateError()
          }}
          onKeyDown={(e) => {
            if (isComposingKey(e)) return
            if (e.key === 'Enter') void submit()
            else if (e.key === 'Escape') {
              setTitle('')
              clearCreateError()
            }
          }}
        />
      </label>
      {createError !== null && (
        <FieldError id={errorId} className="mt-0 px-3 pb-2">
          {createError}
        </FieldError>
      )}
    </div>
  )
}
