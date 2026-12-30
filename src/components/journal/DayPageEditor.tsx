/**
 * DayPageEditor — the daily view's day page, inside its `PageBlockStoreProvider`.
 * It opens in page mode where a page view would (`usePageMode`: the
 * *Edit pages as* setting or the Blocks | Page switch, a page within the cap);
 * otherwise in block mode's tree with its Add block button. The week and stream
 * views mount a tree per day and stay in block mode.
 *
 * The day's title row works like a page's: on desktop it heads the
 * view, above the formatting toolbar, with the Blocks | Page switch, the
 * bookmark and the *Page actions* menu (Properties…, Delete). On a phone the
 * top bar shows the date, the bookmark and that menu, which there also holds
 * the switch's row and *Find in page*.
 */

import { differenceInCalendarDays } from 'date-fns'
import { Bookmark, MoreVertical, Search, Settings2, Trash2 } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AddBlockButton } from '@/components/editor/AddBlockButton'
import { BlockTree } from '@/components/editor/BlockTree'
import { WriteBelow } from '@/components/editor/WriteBelow'
import { JournalHeader } from '@/components/journal/JournalHeader'
import { HeaderBar } from '@/components/layout/ViewHeaderOutlet'
import { EditModeItem } from '@/components/pages/EditModeItem'
import { EditModeSwitch } from '@/components/pages/EditModeSwitch'
import { PageBookmarkButton } from '@/components/pages/PageBookmarkButton'
import { PagePropertyTable } from '@/components/pages/PagePropertyTable'
import { Button } from '@/components/ui/button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { menuRowVariants } from '@/components/ui/menu-row'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { Separator } from '@/components/ui/separator'
import { SheetTrigger } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ModeSwap } from '@/editor/page-mode/ModeSwap'
import { PageModeSlot } from '@/editor/page-mode/PageModeSlot'
import { useEditModeShortcut, usePageMode } from '@/editor/page-mode/use-page-mode'
import { startTypeAhead } from '@/editor/type-ahead'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useJournalDateFormat } from '@/hooks/useJournalDateFormat'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useScrollToFocus } from '@/hooks/useScrollToFocus'
import { useStarredPages } from '@/hooks/useStarredPages'
import { useToday } from '@/hooks/useToday'
import type { NavigateToPageFn } from '@/lib/block-events'
import {
  capitalized,
  dateFormatter,
  formatDate,
  formatFullDate,
  formatJournalTitle,
  formatRelativeDay,
} from '@/lib/date-utils'
import { cn } from '@/lib/utils'
import { useBlockStore } from '@/stores/blocks'
import { unfocusedBlankTail } from '@/stores/empty-block-cleanup'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { isFirstLoad, usePageBlockStore } from '@/stores/page-blocks'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

const LONG_DATE = { day: 'numeric', month: 'long', year: 'numeric' } as const

/** How many days off a day still says how far from today it is. */
const NEAR_DAYS = 6

/**
 * The day's title, the view's one `<h1>`: its weekday, over how far it is from
 * today and its date. On desktop the row heads the view (the header outlet,
 * above the formatting toolbar) with `actions` and `kebab`; on a phone the top
 * bar names the day and the title is for assistive tech.
 */
export function DayHeader({
  date,
  actions,
  kebab,
}: {
  date: Date
  actions?: React.ReactNode
  kebab?: React.ReactNode
}): React.ReactElement {
  const { journalDateFormat } = useJournalDateFormat()
  const today = useToday()
  const offset = differenceInCalendarDays(date, new Date(`${today}T00:00`))
  // The default format opens with the weekday, which is the title.
  const shownDate =
    journalDateFormat === 'locale'
      ? dateFormatter(LONG_DATE).format(date)
      : formatJournalTitle(formatDate(date), journalDateFormat)
  return (
    <JournalHeader
      title={capitalized(dateFormatter({ weekday: 'long' }).format(date))}
      titleLabel={capitalized(formatFullDate(date))}
      subtitle={
        <>
          {Math.abs(offset) <= NEAR_DAYS && (
            <>
              <span className={cn(offset === 0 && 'font-medium text-foreground')}>
                {formatRelativeDay(offset)}
              </span>
              {' · '}
            </>
          )}
          {shownDate}
        </>
      }
      actions={actions}
      kebab={kebab}
    />
  )
}

/** Desktop's *Page actions* menu for the day. */
function DayActionsMenu({
  triggerRef,
  onOpenProperties,
  onDeleteRequest,
}: {
  triggerRef: React.Ref<HTMLButtonElement>
  onOpenProperties: () => void
  onDeleteRequest?: (() => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const label = t('pageHeader.pageActions')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button ref={triggerRef} variant="ghost" size="icon-sm" aria-label={label}>
              <MoreVertical />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <MenuPopoverContent align="end" className="w-56" aria-label={label}>
        <div role="menu" aria-label={label} className="flex flex-col gap-0.5">
          <PopoverMenuItem
            role="menuitem"
            onClick={() => {
              setOpen(false)
              onOpenProperties()
            }}
          >
            <Settings2 aria-hidden="true" />
            {t('journal.dayProperties')}
          </PopoverMenuItem>
          {onDeleteRequest && (
            <>
              <Separator className="my-1" />
              <PopoverMenuItem
                role="menuitem"
                tone="destructive"
                onClick={() => {
                  setOpen(false)
                  onDeleteRequest()
                }}
              >
                <Trash2 aria-hidden="true" />
                {t('pageHeader.deletePage')}
              </PopoverMenuItem>
            </>
          )}
        </div>
      </MenuPopoverContent>
    </Popover>
  )
}

/** The phone menu's bookmark row, where the top bar has no room for the bookmark. */
function BookmarkMenuRow({
  pageId,
  onDone,
}: {
  pageId: string
  onDone: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const { isStarred, toggle } = useStarredPages()
  const starred = isStarred(pageId)
  return (
    <button
      type="button"
      role="menuitem"
      className={cn(menuRowVariants(), 'min-[400px]:hidden')}
      onClick={() => {
        onDone()
        toggle(pageId)
      }}
    >
      <Bookmark fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
      {starred ? t('pageHeader.removeBookmark') : t('pageHeader.addBookmark')}
    </button>
  )
}

/** Asked for with *Today*, a today left blank takes the caret, as the one made on arrival does. */
function useCaretInBlankToday(
  pageId: string,
  date: Date,
  { wanted: pageMode, editorRef }: ReturnType<typeof usePageMode>,
): void {
  const isToday = useToday() === formatDate(date)
  const asked = useJournalStore((s) => s.caretInBlankToday) && isToday
  const loading = usePageBlockStore((s) => s.loading)
  const blank = usePageBlockStore((s) => unfocusedBlankTail(s.blocks, pageId))
  const writtenIn = useBlockStore((s) => s.focusedBlockId)
  const hasCaret = usePageBlockStore((s) => writtenIn !== null && s.blocksById.has(writtenIn))
  useEffect(() => {
    if (!asked || loading) return
    useJournalStore.setState({ caretInBlankToday: false })
    // One in the day stays, as at the template's `{{cursor}}`.
    if (blank === null || hasCaret) return
    startTypeAhead().handOver()
    const inPageMode = pageMode ? editorRef.current?.writeAtEnd : undefined
    // A page mode that is still opening takes the caret from the focused block.
    if (inPageMode) inPageMode()
    else useBlockStore.getState().setFocused(blank)
  }, [asked, loading, blank, hasCaret, pageMode, editorRef])
}

interface DayPageEditorProps {
  pageId: string
  /** The day, its view's heading. */
  date: Date
  /** The menu's Move to Trash row; the host confirms. */
  onDeleteRequest?: (() => void) | undefined
  onNavigateToPage?: NavigateToPageFn | undefined
  onAddBlock: () => void
  /** Block mode's zoom root, or `null` at the day's root, for the day's linked references. */
  onZoomChange?: ((blockId: string | null) => void) | undefined
}

export function DayPageEditor({
  pageId,
  date,
  onDeleteRequest,
  onNavigateToPage,
  onAddBlock,
  onZoomChange,
}: DayPageEditorProps): React.ReactElement {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const onPhone = isTouch && phoneLayout
  // Its rows would push down what stands under them.
  const notesLoading = usePageBlockStore(isFirstLoad)
  const [menuOpen, setMenuOpen] = useState(false)
  const [propertiesOpen, setPropertiesOpen] = useState(false)
  // Mounted once first opened: the table reads the page's properties as it mounts, and
  // the Week and Stream views mount a day page per day.
  const [propertiesUsed, setPropertiesUsed] = useState(false)
  const openProperties = useCallback(() => {
    setPropertiesUsed(true)
    setPropertiesOpen(true)
  }, [])
  // Focus goes back to the ⋮ when the properties close: the menu row that opened them is gone.
  const pageActionsRef = useRef<HTMLButtonElement>(null)
  // A phone menu row's action waits for the menu to close, when Radix hands
  // focus back to its trigger: a dialog returns focus to what held it as it
  // opened, and until then the menu's focus trap holds it on the row.
  const afterMenuClose = useRef<(() => void) | null>(null)
  const closeMenuThen = (action: () => void) => {
    afterMenuClose.current = action
    setMenuOpen(false)
  }
  const pageMode = usePageMode(pageId, formatDate(date))
  useEditModeShortcut(pageMode.mode, pageMode.changeMode)
  useCaretInBlankToday(pageId, date, pageMode)
  // Page mode's reference count opens block mode zoomed on its block.
  const [zoomOnMount, setZoomOnMount] = useState<string | null>(null)
  const [zoomed, setZoomed] = useState(false)
  const handleZoomChange = useCallback(
    (blockId: string | null) => {
      setZoomOnMount(null)
      setZoomed(blockId !== null)
      onZoomChange?.(blockId)
    },
    [onZoomChange],
  )

  // A link into the day (search, a backlink, a breadcrumb): block mode focuses
  // its block once it has scrolled to it; page mode puts its cursor there itself.
  const selectedBlockId = useNavigationStore((s) => s.selectedBlockId)
  useScrollToFocus(pageMode.wanted ? null : selectedBlockId, {
    block: 'nearest',
    resolveElement: (id) => document.querySelector(`[data-block-id="${id}"]`),
    // After the scroll, inside the hook's rAF: only an unmount cancels it.
    onComplete: (id) => {
      useBlockStore.getState().setFocused(id)
      useNavigationStore.getState().clearSelection()
    },
  })

  return (
    <div className="journal-day-page">
      <DayHeader
        date={date}
        actions={
          onPhone ? undefined : (
            <>
              <EditModeSwitch
                mode={pageMode.mode}
                onChange={pageMode.changeMode}
                blocked={pageMode.blocked}
              />
              <PageBookmarkButton pageId={pageId} />
            </>
          )
        }
        kebab={
          onPhone ? undefined : (
            <DayActionsMenu
              triggerRef={pageActionsRef}
              onOpenProperties={openProperties}
              onDeleteRequest={onDeleteRequest}
            />
          )
        }
      />
      {onPhone && (
        <HeaderBar>
          {/* Under 400 px the day's own controls leave it no room: it is the menu's first row. */}
          <div className="flex max-[400px]:hidden">
            <PageBookmarkButton pageId={pageId} />
          </div>
          <MenuSheet
            open={menuOpen}
            onOpenChange={setMenuOpen}
            title={t('pageHeader.pageActions')}
            onCloseAutoFocus={() => {
              const action = afterMenuClose.current
              afterMenuClose.current = null
              action?.()
            }}
            trigger={
              <SheetTrigger asChild>
                <Button
                  ref={pageActionsRef}
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('pageHeader.pageActions')}
                >
                  <MoreVertical />
                </Button>
              </SheetTrigger>
            }
          >
            <div role="menu" aria-label={t('pageHeader.pageActions')}>
              <BookmarkMenuRow pageId={pageId} onDone={() => setMenuOpen(false)} />
              <button
                type="button"
                role="menuitem"
                className={menuRowVariants()}
                onClick={() => closeMenuThen(() => useSearchSheetStore.getState().open$('in-page'))}
              >
                <Search aria-hidden="true" />
                {t('findInPage.toolbarLabel')}
              </button>
              <EditModeItem
                role="menuitem"
                className={menuRowVariants()}
                mode={pageMode.mode}
                blocked={pageMode.blocked}
                onModeChange={(mode) => {
                  setMenuOpen(false)
                  pageMode.changeMode(mode)
                }}
              />
              <button
                type="button"
                role="menuitem"
                className={menuRowVariants()}
                onClick={() => closeMenuThen(openProperties)}
              >
                <Settings2 aria-hidden="true" />
                {t('journal.dayProperties')}
              </button>
              {onDeleteRequest && (
                <>
                  <Separator className="my-1" />
                  <button
                    type="button"
                    role="menuitem"
                    className={cn(menuRowVariants({ tone: 'destructive' }))}
                    onClick={() => closeMenuThen(onDeleteRequest)}
                  >
                    <Trash2 aria-hidden="true" />
                    {t('pageHeader.deletePage')}
                  </button>
                </>
              )}
            </div>
          </MenuSheet>
        </HeaderBar>
      )}
      {propertiesUsed && (
        <PagePropertyTable
          pageId={pageId}
          open={propertiesOpen}
          onOpenChange={setPropertiesOpen}
          returnFocusRef={pageActionsRef}
        />
      )}
      <ModeSwap
        pageId={pageId}
        pageMode={pageMode.wanted}
        page={
          <>
            <PageModeSlot
              pageId={pageId}
              ready
              onBlocked={pageMode.onBlocked}
              editorRef={pageMode.editorRef}
              opening={pageMode.opening}
              onNavigateToPage={onNavigateToPage}
              onOpenReferences={(blockId) => {
                setZoomOnMount(blockId)
                pageMode.changeMode('blocks')
              }}
            />
            <WriteBelow onWrite={() => pageMode.editorRef.current?.writeAtEnd?.()} />
          </>
        }
        blocks={
          <>
            <BlockTree
              key={pageId}
              parentId={pageId}
              onNavigateToPage={onNavigateToPage}
              autoCreateFirstBlock
              zoomOnMount={zoomOnMount}
              onZoomChange={handleZoomChange}
            />
            <WriteBelow
              className={cn('mt-1', notesLoading && 'invisible')}
              onWrite={zoomed || notesLoading ? null : onAddBlock}
            >
              <AddBlockButton onClick={onAddBlock} />
            </WriteBelow>
          </>
        }
      />
    </div>
  )
}
