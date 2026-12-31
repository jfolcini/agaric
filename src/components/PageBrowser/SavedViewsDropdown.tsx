/**
 * SavedViewsDropdown — the *Saved views* menu of the Pages view and of
 * Advanced Query: list, apply, delete and save. In the Pages header it stands
 * next to the sort `Select`; on a phone it is that row's ⋮ menu instead. The
 * menu is a bottom-sheet list (`MenuSheet`) on a phone, as the page ⋮ is.
 *
 * It holds only what is open; the views and what saves and deletes them come
 * from the parent.
 */

import { ArrowLeft, Bookmark, MoreHorizontal, Plus, Save, Trash2 } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SaveViewDialog } from '@/components/PageBrowser/SaveViewDialog'
import { Button } from '@/components/ui/button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { SheetTrigger } from '@/components/ui/sheet'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'

interface NamedView {
  id: string
  name: string
}

export interface SavedViewsDropdownProps<V extends NamedView> {
  views: V[]
  /** The saved view the list or query on screen matches, or `null` if none does. */
  activeView: V | null
  onApply: (view: V) => void
  /** With it the menu begins with a row that starts a query from nothing. */
  onNew?: (() => void) | undefined
  onDelete: (view: V) => void
  /**
   * Rows for what else a view can do. With them a view has a ⋯ in place of its
   * bin, which turns the menu into that view's own: these rows, then *Delete*.
   */
  renderViewActions?: ((view: V, close: () => void) => React.ReactNode) | undefined
  /** Saves under the name the dialog takes; resolves to why that name is refused. */
  onSaveCurrentView: (name: string) => Promise<string | null>
  /** The view the list or query on screen comes from and no longer matches, which can take the changes. */
  changedView: V | null
  onSaveChanges: (view: V) => void
  /**
   * Replaces the labelled "Saved views" button. The phone Pages header passes
   * its ⋮ button, which turns this popover into the header's overflow menu.
   */
  trigger?: React.ReactElement | undefined
  /** False hides "Save current view…" and *Save changes*, for a list with nothing to save. */
  canSaveCurrentView?: boolean
  /** Extra rows below the saved views, after a separator. */
  children?: ((close: () => void) => React.ReactNode) | undefined
}

export function SavedViewsDropdown<V extends NamedView>({
  views,
  activeView,
  onApply,
  onNew,
  onDelete,
  renderViewActions,
  onSaveCurrentView,
  changedView,
  onSaveChanges,
  canSaveCurrentView = true,
  trigger,
  children,
}: SavedViewsDropdownProps<V>): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState<{ view: string | null; from: string | null }>(LIST)
  const [saveDialogOpen, setSaveDialogOpen] = useState(false)
  const phoneLayout = usePhoneLayout()
  const actionsView = views.find((view) => view.id === shown.view)

  const handleOpenChange = (next: boolean): void => {
    setOpen(next)
    if (next) setShown(LIST)
  }
  const close = (): void => setOpen(false)

  const triggerButton = trigger ?? (
    <Button
      variant="outline"
      className="w-auto min-w-[7rem]"
      aria-label={
        activeView
          ? t('pageBrowser.savedViews.triggerActive', { name: activeView.name })
          : t('pageBrowser.savedViews.trigger')
      }
      data-testid="saved-views-trigger"
    >
      <Bookmark
        className="h-4 w-4 text-muted-foreground"
        fill={activeView ? 'currentColor' : 'none'}
        aria-hidden="true"
      />
      <span className="truncate max-w-48">
        {activeView ? activeView.name : t('pageBrowser.savedViews.trigger')}
      </span>
    </Button>
  )
  const menuLabel = trigger ? t('pageBrowser.moreMenu') : t('pageBrowser.savedViews.trigger')
  const backToList = (view: V): void => setShown({ view: null, from: view.id })
  const actionsMenu = actionsView != null && renderViewActions != null && (
    <>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          // No tooltip: it would open with the focus this takes.
          aria-label={t('pageBrowser.savedViews.back')}
          onClick={() => backToList(actionsView)}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the ⋯ just pressed is gone, so the focus would fall to the page
          autoFocus
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
        <h3 className="truncate text-sm font-medium">{actionsView.name}</h3>
      </div>
      {renderViewActions(actionsView, close)}
      <Separator className="my-1" />
      <PopoverMenuItem
        tone="destructive"
        onClick={() => {
          onDelete(actionsView)
          close()
        }}
      >
        <Trash2 aria-hidden="true" />
        {t('action.delete')}
      </PopoverMenuItem>
    </>
  )
  const rows = actionsMenu || (
    <>
      {onNew && (
        <>
          <PopoverMenuItem
            onClick={() => {
              setOpen(false)
              onNew()
            }}
          >
            <Plus aria-hidden="true" />
            {t('advancedQuery.savedViews.new')}
          </PopoverMenuItem>
          <Separator className="my-1" />
        </>
      )}
      {canSaveCurrentView && changedView && (
        <>
          <PopoverMenuItem
            onClick={() => {
              setOpen(false)
              onSaveChanges(changedView)
            }}
          >
            <Save aria-hidden="true" />
            <span className="truncate">
              {t('pageBrowser.savedViews.saveChanges', { name: changedView.name })}
            </span>
          </PopoverMenuItem>
          <Separator className="my-1" />
        </>
      )}
      {trigger != null && (
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
          {t('pageBrowser.savedViews.trigger')}
        </p>
      )}
      {views.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          {t('pageBrowser.savedViews.empty')}
        </p>
      ) : (
        <ScrollArea className="max-h-64" viewportClassName="[&>div]:!block">
          <ul className="flex flex-col gap-0.5 list-none m-0 p-0">
            {views.map((view) => {
              const isActive = activeView?.id === view.id
              return (
                <li key={view.id} className="flex items-center gap-0.5">
                  <PopoverMenuItem
                    checked={isActive}
                    aria-current={isActive ? 'true' : undefined}
                    className="flex-1 min-w-0"
                    onClick={() => {
                      onApply(view)
                      setOpen(false)
                    }}
                    aria-label={t('pageBrowser.savedViews.apply', { name: view.name })}
                  >
                    <span className="truncate">{view.name}</span>
                  </PopoverMenuItem>
                  {renderViewActions ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="shrink-0 text-muted-foreground"
                      aria-label={t('pageBrowser.savedViews.actions', { name: view.name })}
                      onClick={() => setShown({ view: view.id, from: null })}
                      // oxlint-disable-next-line jsx-a11y/no-autofocus -- back from a view's own menu, on the ⋯ that opened it
                      autoFocus={view.id === shown.from}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={t('pageBrowser.savedViews.delete', { name: view.name })}
                      onClick={() => onDelete(view)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        </ScrollArea>
      )}
      {canSaveCurrentView && (
        <>
          <Separator className="my-1" />
          <PopoverMenuItem
            onClick={() => {
              setOpen(false)
              setSaveDialogOpen(true)
            }}
            data-testid="saved-views-save-current"
          >
            <Save aria-hidden="true" />
            {t('pageBrowser.savedViews.saveCurrentView')}
          </PopoverMenuItem>
        </>
      )}
      {children != null && (
        <>
          <Separator className="my-1" />
          {children(close)}
        </>
      )}
    </>
  )

  return (
    <>
      {phoneLayout ? (
        <MenuSheet
          open={open}
          onOpenChange={handleOpenChange}
          title={menuLabel}
          trigger={<SheetTrigger asChild>{triggerButton}</SheetTrigger>}
          // A phone's Back is an Escape, and leaves a view's own menu first.
          onEscapeKeyDown={(e) => {
            if (actionsView === undefined) return
            e.preventDefault()
            backToList(actionsView)
          }}
          data-testid="saved-views-menu"
        >
          {rows}
        </MenuSheet>
      ) : (
        <Popover open={open} onOpenChange={handleOpenChange}>
          <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
          <MenuPopoverContent align="end" data-testid="saved-views-menu" aria-label={menuLabel}>
            {rows}
          </MenuPopoverContent>
        </Popover>
      )}
      <SaveViewDialog
        open={saveDialogOpen}
        onOpenChange={setSaveDialogOpen}
        onConfirm={onSaveCurrentView}
      />
    </>
  )
}

const LIST = { view: null, from: null }
