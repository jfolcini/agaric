/**
 * usePageRowMenu — what a page row's menu offers in the Pages view beside
 * *Open in new tab*, and the dialogs its *Rename* and *Move to space…* open.
 *
 * `menuItems` keeps its identity while nothing it offers changed, so the rows'
 * `React.memo` holds.
 */

import { Bookmark, FolderOutput, Link2, Pencil, Plus, Trash2 } from 'lucide-react'
import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { TargetMenuItem } from '@/components/common/NewTabTarget'
import { RenameDialog } from '@/components/dialogs/RenameDialog'
import { MoveToSpaceDialog } from '@/components/PageBrowser/MoveToSpaceDialog'
import { SpaceMoveConfirmDialog } from '@/components/pages/SpaceMoveConfirmDialog'
import { offerMoveBack, spaceMoveFailureMessage, useSpaceMove } from '@/hooks/useSpaceMove'
import type { SpaceRow } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { renameNested } from '@/stores/nested-rename'
import { announcePagesMovedOut } from '@/stores/page-move'
import { notifyRenameFailure, renameRefusal, savePageTitle } from '@/stores/page-rename'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

export interface PageRowMenuPage {
  id: string
  /** Empty for a page without one. */
  title: string
  starred: boolean
  /** Other pages stand under this one. */
  holdsPages: boolean
}

interface PageRowMenuActions {
  onToggleStar: (pageId: string) => void
  onCreateUnder: (path: string) => void
  onDeleteRequest: (target: { id: string; name: string }) => void
}

type Target = Pick<PageRowMenuPage, 'id' | 'title'>

export function usePageRowMenu({
  onToggleStar,
  onCreateUnder,
  onDeleteRequest,
}: PageRowMenuActions): {
  menuItems: (page: PageRowMenuPage) => TargetMenuItem[]
  dialogs: React.ReactElement
} {
  const { t } = useTranslation()
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const spaces = useSpaceStore((s) => s.availableSpaces)
  const [renaming, setRenaming] = useState<Target | null>(null)
  const [moving, setMoving] = useState<Target | null>(null)
  const { requestMove, confirmation, confirm, dismiss } = useSpaceMove()

  const menuItems = useCallback(
    ({ id, title, starred, holdsPages }: PageRowMenuPage): TargetMenuItem[] => {
      const shownTitle = title || t('pageBrowser.untitled')
      // A space's own page moves nowhere.
      const canMove = spaces.length > 1 && !spaces.some((space) => space.id === id)
      return [
        ...(holdsPages
          ? [
              {
                icon: <Plus />,
                label: t('pageTree.createUnder', { path: title }),
                onSelect: () => onCreateUnder(title),
              },
            ]
          : []),
        {
          icon: <Bookmark fill={starred ? 'currentColor' : 'none'} />,
          label: starred ? t('pageBrowser.batch.removeBookmark') : t('pageBrowser.batch.bookmark'),
          onSelect: () => onToggleStar(id),
        },
        {
          icon: <Link2 />,
          label: t('pageBrowser.rowMenu.copyLink'),
          onSelect: () => {
            writeText(`[[${id}]]`)
              .then(() => notify.success(t('palette.copyPageLinkSuccess')))
              .catch((err: unknown) => {
                logger.warn('PageBrowser', 'copying a page link failed', { pageId: id }, err)
                notify.error(t('palette.copyFailed'))
              })
          },
        },
        {
          icon: <Pencil />,
          label: t('pageBrowser.rowMenu.rename'),
          onSelect: () => setRenaming({ id, title }),
        },
        ...(canMove
          ? [
              {
                icon: <FolderOutput />,
                label: t('pageBrowser.rowMenu.moveToSpace'),
                onSelect: () => setMoving({ id, title: shownTitle }),
              },
            ]
          : []),
        {
          icon: <Trash2 />,
          label: t('action.delete'),
          destructive: true,
          onSelect: () => onDeleteRequest({ id, name: shownTitle }),
        },
      ]
    },
    [spaces, t, onCreateUnder, onToggleStar, onDeleteRequest],
  )

  /** Answers why the title was refused. */
  const rename = async ({ id, title }: Target, to: string): Promise<string | null> => {
    if (to === title) return null
    try {
      const done = await savePageTitle(id, title, to, spaceId)
      notify.success(t('pageHeader.pageRenamed'))
      void renameNested(done)
    } catch (err) {
      logger.error('PageBrowser', 'Failed to rename page', { pageId: id }, err)
      const refusal = renameRefusal(err, t)
      if (refusal !== null) return refusal
      notifyRenameFailure(err, t, () => void rename({ id, title }, to))
    }
    return null
  }

  const move = ({ id }: Target, space: SpaceRow): void => {
    void requestMove({
      ids: [id],
      targetSpaceId: space.id,
      targetName: space.name,
      onMoved: (_count, refs) => {
        announcePagesMovedOut([id], spaceId)
        useTabsStore.getState().removePages([id])
        offerMoveBack(t('space.movedToast', { space: space.name }), refs)
      },
      onFailed: (err) => {
        logger.error('PageBrowser', 'Failed to move page', { pageId: id }, err)
        notify.error(spaceMoveFailureMessage(err, t('space.moveFailed')))
      },
    })
  }

  return {
    menuItems,
    dialogs: (
      <>
        <RenameDialog
          open={renaming !== null}
          onOpenChange={() => setRenaming(null)}
          currentName={renaming?.title ?? ''}
          title={t('pageBrowser.renameDialog.title')}
          description={t('pageBrowser.renameDialog.description')}
          placeholder={t('pageBrowser.untitled')}
          ariaLabel={t('pageHeader.pageTitle')}
          maxLength={null}
          isPath
          onConfirm={(name) => (renaming ? rename(renaming, name) : undefined)}
        />
        <MoveToSpaceDialog
          pageTitle={moving?.title ?? null}
          spaces={spaces.filter((space) => space.id !== spaceId)}
          onClose={() => setMoving(null)}
          onPick={(space) => {
            if (moving) move(moving, space)
          }}
        />
        <SpaceMoveConfirmDialog
          confirmation={confirmation}
          onConfirm={confirm}
          onDismiss={dismiss}
        />
      </>
    ),
  }
}
