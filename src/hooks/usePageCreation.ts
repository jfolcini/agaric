/**
 * usePageCreation — the create handler behind the New page dialog.
 *
 * `createPage(name)` creates a page in the active space and returns it, or
 * the page that already carries `name` in any case or normal form
 * (`create_page_in_space` resolves an existing title to that page),
 * under its own title; `isNew` tells the two apart. A blank name takes the
 * first free `Untitled N`, and one that ends in a slash the first free one in
 * that folder. The backend answers both (`resolve_page_title`). A
 * failure is mapped to a message in `createError` (a duplicate-name conflict
 * is user-actionable, anything else is not) and `createPage` returns `null`,
 * so the caller can keep its form open.
 *
 * The Pages list is not patched here: the change feed's event after every
 * local write marks it stale (`useSyncEvents` → `invalidateDomains`), and the
 * caller opens the new page, which unmounts the list anyway.
 */

import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { announce } from '@/lib/announcer'
import { isConflict, isPoolBusy, unwrap, validationCode } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { formatErrorForDisplay } from '@/lib/error-display'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notifyPageAdded } from '@/lib/name-change-bus'
import { typedPageName } from '@/lib/page-tree'
import { ValidationCode } from '@/lib/search-query/validation-codes'
import { requireActiveScope } from '@/lib/space-scope'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

export interface CreatedPage {
  id: string
  title: string
  /** Made by this call, not a page that carried the name already. */
  isNew: boolean
}

interface UsePageCreationResult {
  /** Why the last `createPage` failed, or `null`. */
  createError: string | null
  clearCreateError: () => void
  createPage: (name: string) => Promise<CreatedPage | null>
}

export function usePageCreation(): UsePageCreationResult {
  const { t } = useTranslation()
  const [createError, setCreateError] = useState<UiCopy | null>(null)

  const clearCreateError = useCallback(() => setCreateError(null), [])

  const createPage = useCallback(
    async (rawName: string): Promise<CreatedPage | null> => {
      const activeSpaceId = useSpaceStore.getState().currentSpaceId
      if (activeSpaceId == null) {
        setCreateError(t('pageBrowser.spaceNotReady'))
        return null
      }
      setCreateError(null)
      try {
        // `create_page_in_space` RESOLVES an existing title to that
        // page instead of creating one, so ask first: a taken title is
        // opened under its own title, and a blank name gets a free `Untitled N`.
        const scope = requireActiveScope(activeSpaceId)
        const typed = typedPageName(rawName)
        const inFolder = typed.endsWith('/')
        const resolve = async (title: string) =>
          unwrap(await commands.resolvePageTitle(title, scope))
        let resolved = await resolve(inFolder ? `${typed}Untitled` : typed)
        for (let n = 2; inFolder && resolved.page_id !== null; n += 1) {
          resolved = await resolve(`${typed}Untitled ${n}`)
        }
        if (resolved.page_id !== null) {
          return { id: resolved.page_id, title: resolved.title, isNew: false }
        }
        const name = resolved.title
        const id = unwrap(await commands.createPageInSpace(null, name, activeSpaceId))
        // Publish so a warm `[[` picker cache offers the page at once.
        notifyPageAdded(id, name, activeSpaceId)
        useResolveStore.getState().set(id, name, false)
        announce(t('announce.newPageCreated'))
        return { id, title: name, isNew: true }
      } catch (error) {
        logger.warn('usePageCreation', 'create page failed', { name: rawName }, error)
        // Another page's alias refuses the create.
        const duplicate =
          isConflict(error) || validationCode(error) === ValidationCode.DuplicatePageTitle
        // A page under `Tag/` is its tag's to make.
        const reserved = validationCode(error) === ValidationCode.ReservedTagPageTitle
        setCreateError(
          duplicate
            ? t('pageBrowser.duplicateName')
            : reserved
              ? t('tags.pageTitleReserved')
              : isPoolBusy(error)
                ? t('pageBrowser.createBusy')
                : t('pageBrowser.createFailed', { error: formatErrorForDisplay(error) }),
        )
        return null
      }
    },
    [t],
  )

  return { createError, clearCreateError, createPage }
}
