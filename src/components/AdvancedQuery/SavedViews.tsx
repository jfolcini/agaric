/**
 * SavedViews — Advanced Query's *Saved views* menu, the one the Pages view has.
 *
 * Lists the active space's saved queries, view pages that sync
 * (`src/lib/saved-views.ts`). Applying one parses its spec and hydrates the
 * builder store; saving stores the current query's (`serializeQuerySpec`), under
 * a new name or, once an opened view was changed, in that view;
 * rename retitles the view page, and delete moves it to the Trash. *Copy as query
 * block* copies a view as a `{{query …}}` line (`viewQueryBlock`).
 */

import type { TFunction } from 'i18next'
import { Copy, Pencil } from 'lucide-react'
import type React from 'react'
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  viewQueryBlock,
  type ViewQueryBlock,
  type ViewUnfit,
} from '@/components/AdvancedQuery/view-query-block'
import { RenameDialog } from '@/components/dialogs/RenameDialog'
import { SavedViewsDropdown } from '@/components/PageBrowser/SavedViewsDropdown'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { offerUndo, recordOffPage, takeBack } from '@/hooks/undo-message'
import { useDeleteSavedView, useSavedViews } from '@/hooks/useSavedViews'
import { writeText } from '@/lib/clipboard'
import { isDateFormattedPage } from '@/lib/date-utils'
import type { UiCopy } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'
import { renameSavedView, saveView, updateSavedView } from '@/lib/saved-views'
import { parseQuerySpec, type SavedQuerySpec, useAdvancedQueryStore } from '@/stores/advancedQuery'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

/** A saved query: its view page's id, its name, and its unchecked spec. */
interface SavedQueryView {
  id: string
  name: string
  spec: unknown
}

export interface SavedViewsProps {
  /** Active space key (`__legacy__` when no space): the builder a view loads into. */
  spaceKey: string
  /** The query on screen: what a save keeps, and what marks a view as applied. */
  spec: SavedQuerySpec
  /** Called once a view has loaded into the builder. */
  onLoad?: (() => void) | undefined
}

function notifyUnreadable(err: unknown, t: TFunction): void {
  notify.error(err instanceof Error ? err : t('advancedQuery.savedViews.loadError'))
}

/** The *Copy as query block* row, off with its reason for a view that fits in no block. */
function CopyAsBlockItem({
  view,
  onDone,
}: {
  view: SavedQueryView
  onDone: () => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const labelId = useId()
  const reasonId = useId()
  // A view that cannot be read says so when pressed, as opening it does.
  let read: { block: ViewQueryBlock | ViewUnfit } | { error: unknown }
  try {
    read = { block: viewQueryBlock(view.spec) }
  } catch (error) {
    read = { error }
  }
  const unfit = 'block' in read && typeof read.block === 'string' ? read.block : null

  const handleCopy = async (): Promise<void> => {
    if ('error' in read) {
      onDone()
      notifyUnreadable(read.error, t)
      return
    }
    if (typeof read.block === 'string') return
    onDone()
    const { line, leftOut } = read.block
    try {
      await writeText(line)
      const parts = leftOut.map((part) => t(`advancedQuery.savedViews.part.${part}`))
      notify.success(
        parts.length === 0
          ? t('advancedQuery.savedViews.copied')
          : t('advancedQuery.savedViews.copiedWithout', {
              parts: new Intl.ListFormat(i18n.language).format(parts),
            }),
      )
    } catch (err) {
      logger.error('SavedViews', 'Failed to copy the view', { id: view.id }, err)
      notify.error(t('advancedQuery.savedViews.copyFailed'))
    }
  }

  return (
    <PopoverMenuItem
      className="aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground"
      aria-labelledby={labelId}
      aria-disabled={unfit === null ? undefined : true}
      aria-describedby={unfit === null ? undefined : reasonId}
      onClick={() => void handleCopy()}
    >
      <Copy aria-hidden="true" />
      <span className="flex flex-col">
        <span id={labelId}>{t('advancedQuery.savedViews.copyAsBlock')}</span>
        {unfit !== null && (
          <span id={reasonId} className="text-xs">
            {t(`advancedQuery.savedViews.${unfit}`)}
          </span>
        )}
      </span>
    </PopoverMenuItem>
  )
}

export function SavedViews({ spaceKey, spec, onLoad }: SavedViewsProps): React.ReactElement {
  const { t } = useTranslation()
  const loadView = useAdvancedQueryStore((s) => s.loadView)
  const setLoadedView = useAdvancedQueryStore((s) => s.setLoadedView)
  const loadedId = useAdvancedQueryStore((s) => s.viewBySpace[spaceKey])
  const { spaceId, views: all } = useSavedViews()
  const views = useMemo(
    () =>
      all.flatMap(({ id, name, payload }) =>
        payload.kind === 'query' ? [{ id, name, spec: payload.spec }] : [],
      ),
    [all],
  )
  const activeView = useMemo(() => {
    const current = JSON.stringify(spec)
    return views.find((view) => JSON.stringify(view.spec) === current) ?? null
  }, [views, spec])
  const changedView = activeView === null ? views.find((view) => view.id === loadedId) : null

  const [renameTarget, setRenameTarget] = useState<SavedQueryView | null>(null)
  const handleDelete = useDeleteSavedView()

  const handleLoad = (view: SavedQueryView): void => {
    try {
      // The results show the loaded query; a toast would cover them.
      loadView(spaceKey, parseQuerySpec(view.spec))
      setLoadedView(spaceKey, view.id)
      onLoad?.()
    } catch (err) {
      notifyUnreadable(err, t)
    }
  }

  const refusal = (name: string): UiCopy =>
    t(
      isDateFormattedPage(name)
        ? 'advancedQuery.savedViews.nameIsDate'
        : 'advancedQuery.savedViews.nameTaken',
      { name },
    )

  const handleSave = async (name: string): Promise<string | null> => {
    // No active space means no space to save the view in.
    if (spaceId == null) {
      notify.error(t('advancedQuery.savedViews.saveError'))
      return null
    }
    try {
      const saved = await saveView(spaceId, name, { kind: 'query', spec })
      if (!saved) return refusal(name)
      // Its making answers no ops to undo: Ctrl+Z must not take what was done before it instead.
      useUndoStore.getState().passOver()
      // The menu's button takes the view's name; only a refusal needs saying.
      setLoadedView(spaceKey, saved.id)
    } catch (err) {
      reportIpcError('SavedViews', 'advancedQuery.savedViews.saveError', err, t, { name })
    }
    return null
  }

  const handleSaveChanges = ({ id, name }: SavedQueryView): void => {
    updateSavedView(id, { kind: 'query', spec })
      .then((refs) => {
        recordOffPage([id], refs)
        // It asks nothing and the query it replaces is nowhere else, so the toast offers it back.
        const message = t('pageBrowser.savedViews.changesSaved', { name })
        offerUndo(message, refs, () => void takeBack([id], refs), { kind: 'success' })
      })
      .catch((err: unknown) => {
        reportIpcError('SavedViews', 'advancedQuery.savedViews.saveError', err, t, { id })
      })
      .finally(holdUndo(null))
  }

  const handleRename = (name: string): void => {
    if (renameTarget == null || spaceId == null) return
    const { id } = renameTarget
    renameSavedView(spaceId, id, name)
      .then((refs) => {
        // The row shows the new name; only a refusal needs saying.
        if (refs) recordOffPage([id], refs)
        else notify.error(refusal(name))
      })
      .catch((err: unknown) => {
        reportIpcError('SavedViews', 'advancedQuery.savedViews.renameError', err, t, { id })
      })
      .finally(holdUndo(null))
  }

  return (
    <>
      <SavedViewsDropdown
        views={views}
        activeView={activeView}
        onApply={handleLoad}
        onDelete={handleDelete}
        onSaveCurrentView={handleSave}
        changedView={changedView}
        onSaveChanges={handleSaveChanges}
        renderViewActions={(view, close) => (
          <>
            <PopoverMenuItem
              onClick={() => {
                close()
                setRenameTarget(view)
              }}
            >
              <Pencil aria-hidden="true" />
              {t('advancedQuery.savedViews.rename')}
            </PopoverMenuItem>
            <CopyAsBlockItem view={view} onDone={close} />
          </>
        )}
      />
      <RenameDialog
        open={renameTarget != null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null)
        }}
        onConfirm={handleRename}
        currentName={renameTarget?.name ?? ''}
        title={t('advancedQuery.savedViews.rename')}
        description={t('advancedQuery.savedViews.renamePrompt')}
        ariaLabel={t('advancedQuery.savedViews.renamePrompt')}
      />
    </>
  )
}
