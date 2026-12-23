/**
 * SavedViews — Advanced Query's *Saved views* menu, the one the Pages view has.
 *
 * Lists the active space's saved queries, view pages that sync
 * (`src/lib/saved-views.ts`). Applying one parses its spec and hydrates the
 * builder store; saving stores the current query's (`serializeQuerySpec`);
 * rename retitles the view page, and delete moves it to the Trash.
 */

import { Pencil } from 'lucide-react'
import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { RenameDialog } from '@/components/dialogs/RenameDialog'
import { SavedViewsDropdown } from '@/components/PageBrowser/SavedViewsDropdown'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { useDeleteSavedView, useSavedViews } from '@/hooks/useSavedViews'
import { isDateFormattedPage } from '@/lib/date-utils'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'
import { renameSavedView, saveView } from '@/lib/saved-views'
import { parseQuerySpec, type SavedQuerySpec, useAdvancedQueryStore } from '@/stores/advancedQuery'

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

export function SavedViews({ spaceKey, spec, onLoad }: SavedViewsProps): React.ReactElement {
  const { t } = useTranslation()
  const loadView = useAdvancedQueryStore((s) => s.loadView)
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

  const [renameTarget, setRenameTarget] = useState<SavedQueryView | null>(null)
  const handleDelete = useDeleteSavedView()

  const handleLoad = (view: SavedQueryView): void => {
    try {
      // The results show the loaded query; a toast would cover them.
      loadView(spaceKey, parseQuerySpec(view.spec))
      onLoad?.()
    } catch (err) {
      notify.error(err instanceof Error ? err : t('advancedQuery.savedViews.loadError'))
    }
  }

  const refuseName = (name: string): void => {
    notify.error(
      t(
        isDateFormattedPage(name)
          ? 'advancedQuery.savedViews.nameIsDate'
          : 'advancedQuery.savedViews.nameTaken',
        { name },
      ),
    )
  }

  const handleSave = (name: string): void => {
    // No active space means no space to save the view in.
    if (spaceId == null) {
      notify.error(t('advancedQuery.savedViews.saveError'))
      return
    }
    saveView(spaceId, name, { kind: 'query', spec })
      .then((saved) => {
        // The menu's button takes the view's name; only a refusal needs saying.
        if (!saved) refuseName(name)
      })
      .catch((err: unknown) => {
        reportIpcError('SavedViews', 'advancedQuery.savedViews.saveError', err, t, { name })
      })
  }

  const handleRename = (name: string): void => {
    if (renameTarget == null || spaceId == null) return
    const { id } = renameTarget
    renameSavedView(spaceId, id, name)
      .then((renamed) => {
        // The row shows the new name; only a refusal needs saying.
        if (!renamed) refuseName(name)
      })
      .catch((err: unknown) => {
        reportIpcError('SavedViews', 'advancedQuery.savedViews.renameError', err, t, { id })
      })
  }

  return (
    <>
      <SavedViewsDropdown
        views={views}
        activeView={activeView}
        onApply={handleLoad}
        onDelete={handleDelete}
        onSaveCurrentView={handleSave}
        renderViewActions={(view, close) => (
          <PopoverMenuItem
            onClick={() => {
              close()
              setRenameTarget(view)
            }}
          >
            <Pencil aria-hidden="true" />
            {t('advancedQuery.savedViews.rename')}
          </PopoverMenuItem>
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
