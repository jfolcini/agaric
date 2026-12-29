/**
 * SpaceDeleteButton — delete-space affordance with emptiness gate +
 * confirmation ConfirmDialog.
 *
 * Extracted from `SpaceRowEditor`. Renders both the
 * Trash icon button (with an ⓘ beside it giving the reason when the gate
 * Blocks) and the inline-blocked hint paragraph. The
 * Parent owns the emptiness probe and passes the
 * resolved tri-state result.
 *
 * Behaviour preservation contract:
 *  - `isLastSpace` always disables Delete (last-space guard wins).
 *  - `emptiness === false` (probe says non-empty) disables Delete and
 *    surfaces the inline-blocked hint paragraph.
 *  - `emptiness === null` (probe in flight or failed) keeps Delete
 *    disabled but does NOT show the inline hint.
 *  - `emptiness === true` (no live page) enables Delete; clicking counts
 *    the space's Trash and saved views, then opens the confirmation dialog.
 *    Trash lists the items of a live space, so the delete strands them, and
 *    the views are deleted too: the dialog says how many of each, and does
 *    not open while a count fails.
 *  - On `delete_block` IPC failure a `space.deleteFailed` toast fires
 *    and the dialog stays open (recoverable).
 */

import { Trash2 } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { InfoPopover } from '@/components/ui/info-popover'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { loadSavedViews } from '@/lib/saved-views'
import { requireActiveScope } from '@/lib/space-scope'
import { withoutStep } from '@/stores/undo'

const LOG_MODULE = 'components/settings/SpacesTab/SpaceDeleteButton'

interface SpaceDeleteButtonProps {
  spaceId: string
  spaceName: string
  /** True when this is the only space — delete forbidden. */
  isLastSpace: boolean
  /**
   * Emptiness probe result lifted to the parent. `null` =
   * still loading or fetch failed → Delete stays disabled. `true` =
   * no pages, Delete enabled. `false` = ≥1 page, Delete disabled.
   */
  emptiness: boolean | null
  /** Refresh callback after a successful delete. */
  onRefresh: () => Promise<void> | void
}

export function SpaceDeleteButton({
  spaceId,
  spaceName,
  isLastSpace,
  emptiness,
  onRefresh,
}: SpaceDeleteButtonProps): React.JSX.Element {
  const { t } = useTranslation()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [trashCount, setTrashCount] = useState(0)
  const [viewCount, setViewCount] = useState(0)

  const handleDeleteClick = useCallback(async () => {
    try {
      setTrashCount(unwrap(await commands.countTrash(requireActiveScope(spaceId))))
      setViewCount((await loadSavedViews(spaceId)).length)
    } catch (err) {
      logger.error(LOG_MODULE, 'counting what goes with the space failed', { spaceId }, err)
      notify.error(t('space.deleteFailed'))
      return
    }
    setConfirmOpen(true)
  }, [spaceId, t])

  const handleDeleteConfirm = useCallback(async () => {
    try {
      await withoutStep(commands.deleteBlock(spaceId).then(unwrap))
    } catch (err) {
      logger.error(LOG_MODULE, 'delete failed', { spaceId }, err)
      notify.error(t('space.deleteFailed'))
      // ConfirmDialog stays open only on rejection, so a failed delete can be retried.
      throw err
    }
    // The space is gone from here on: a failed refresh must neither report the
    // delete as failed nor re-arm Delete for it.
    setConfirmOpen(false)
    try {
      await onRefresh()
    } catch (err) {
      logger.warn(LOG_MODULE, 'refresh after delete failed', { spaceId }, err)
    }
  }, [spaceId, onRefresh, t])

  const deleteDisabledReason: string | null = isLastSpace
    ? t('space.deleteLastTooltipDisabled')
    : emptiness === true
      ? null
      : t('space.deleteSpaceTooltipDisabled')

  const deleteEnabled = deleteDisabledReason === null
  // A non-empty space says why under its row (`SpaceDeleteBlockedHint`).
  const reasonShownBelow = !isLastSpace && emptiness === false

  const trashDescriptionKey = 'space.deleteConfirmTrashDescription'
  const emptyTrash = trashCount === 0
  const descriptionKey =
    viewCount === 0
      ? emptyTrash
        ? 'space.deleteConfirmDescription'
        : trashDescriptionKey
      : emptyTrash
        ? 'space.deleteConfirmViewsDescription'
        : 'space.deleteConfirmViewsTrashDescription'

  return (
    <>
      {deleteEnabled ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('space.deleteSpaceLabel')}
          onClick={() => void handleDeleteClick()}
        >
          <Trash2 />
        </Button>
      ) : (
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('space.deleteSpaceLabel')}
            disabled
          >
            <Trash2 />
          </Button>
          {!reasonShownBelow && (
            <InfoPopover
              variant="icon"
              ariaLabel={t('space.deleteDisabledInfo')}
              content={deleteDisabledReason}
            />
          )}
        </>
      )}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        titleKey="space.deleteConfirmTitle"
        descriptionKey={descriptionKey}
        confirmKey="space.deleteSpaceLabel"
        values={{
          name: spaceName,
          count: viewCount || trashCount,
          trash: t(trashDescriptionKey, { count: trashCount }),
        }}
        variant="destructive"
        onConfirm={handleDeleteConfirm}
      />
    </>
  )
}

interface SpaceDeleteBlockedHintProps {
  /**
   * `null` = probe in-flight, `true` = empty (delete enabled, no
   * hint), `false` = non-empty (show hint).
   */
  emptiness: boolean | null
  isLastSpace: boolean
}

/**
 * Inline help line under a row when Delete is disabled because the
 * Space contains pages. Sibling to the Trash button so the
 * row layout owns the placement; this keeps the
 * `SpaceDeleteButton` returning a fragment-shape that fits inline
 * in the row's flex header.
 */
export function SpaceDeleteBlockedHint({
  emptiness,
  isLastSpace,
}: SpaceDeleteBlockedHintProps): React.JSX.Element | null {
  const { t } = useTranslation()
  if (isLastSpace || emptiness !== false) return null
  return (
    <p className="text-xs text-muted-foreground" data-testid="space-delete-blocked-hint">
      {t('space.deleteSpaceInlineHint')}
    </p>
  )
}
