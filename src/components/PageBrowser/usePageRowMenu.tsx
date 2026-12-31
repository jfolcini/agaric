/**
 * usePageRowMenu — what the menus of a page row, beside *Open in new tab*, and
 * of a folder row offer in the Pages view, and the dialogs their *Rename* and
 * *Move to space…* open.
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
import { offerUndo, recordOffPage, takeBack } from '@/hooks/undo-message'
import { offerMoveBack, spaceMoveFailureMessage, useSpaceMove } from '@/hooks/useSpaceMove'
import type { SpaceRow } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { tagOfPageTitle } from '@/lib/name-tokens'
import { notify } from '@/lib/notify'
import { renamedMessage, renameFolder, renameNested } from '@/stores/nested-rename'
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
  folderMenuItems: (path: string) => TargetMenuItem[]
  dialogs: React.ReactElement
} {
  const { t } = useTranslation()
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  const spaces = useSpaceStore((s) => s.availableSpaces)
  const [renaming, setRenaming] = useState<Target | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null)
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

  const folderMenuItems = useCallback(
    (path: string): TargetMenuItem[] => [
      {
        icon: <Plus />,
        label: t('pageTree.createUnder', { path }),
        onSelect: () => onCreateUnder(path),
      },
      // A tag's page is renamed with its tag.
      ...(tagOfPageTitle(`${path}/`) === null
        ? [
            {
              icon: <Pencil />,
              label: t('pageBrowser.rowMenu.rename'),
              onSelect: () => setRenamingFolder(path),
            },
          ]
        : []),
    ],
    [t, onCreateUnder],
  )

  /** Answers why the name was refused. */
  const renameOpenFolder = async (from: string, to: string): Promise<UiCopy | null> => {
    if (to === from || spaceId === null) return null
    try {
      const { ids, left, opRefs, taken } = await renameFolder(from, to, spaceId)
      if (taken) return t('nestedRename.pagesTaken')
      if (ids.length === 0) {
        notify.error(t('nestedRename.pagesFailed'))
        return null
      }
      recordOffPage(ids, opRefs)
      offerUndo(
        renamedMessage('pages', ids.length, left),
        opRefs,
        () => void takeBack(ids, opRefs),
        { kind: 'success' },
      )
    } catch (err) {
      logger.error('PageBrowser', 'Failed to rename a folder', { from, to }, err)
      const refusal = renameRefusal(err, t)
      if (refusal !== null) return refusal
      // The dialog, which shows why a name is refused, is gone by then.
      notify.retry(t('nestedRename.pagesFailed'), () => {
        void renameOpenFolder(from, to).then((refused) => refused && notify.error(refused))
      })
    }
    return null
  }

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
    folderMenuItems,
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
        <RenameDialog
          open={renamingFolder !== null}
          onOpenChange={() => setRenamingFolder(null)}
          currentName={renamingFolder ?? ''}
          title={t('pageBrowser.renameFolderDialog.title')}
          description={t('pageBrowser.renameFolderDialog.description')}
          placeholder={t('pageBrowser.renameFolderDialog.name')}
          ariaLabel={t('pageBrowser.renameFolderDialog.name')}
          maxLength={null}
          isPath
          onConfirm={(name) =>
            renamingFolder === null ? undefined : renameOpenFolder(renamingFolder, name)
          }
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
