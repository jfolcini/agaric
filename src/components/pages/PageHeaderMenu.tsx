import {
  BookTemplate,
  Check,
  ChevronLeft,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  FileOutput,
  FolderOutput,
  LayoutTemplate,
  Link,
  List,
  ListChevronsDownUp,
  ListChevronsUpDown,
  MoreVertical,
  Network,
  Printer,
  Redo2,
  Search,
  Settings2,
  Shapes,
  Share2,
  Smile,
  Tag,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SpaceDot } from '@/components/common/SpaceDot'
import { shortcutHint } from '@/components/editor/block-context-menu/hints'
import { EditModeItem } from '@/components/pages/EditModeItem'
import type { EditModeSwitchProps } from '@/components/pages/EditModeSwitch'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { MenuRowChevron, menuRowVariants } from '@/components/ui/menu-row'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { SheetTrigger } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useCloseOnScroll } from '@/hooks/useCloseOnScroll'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import type { SpaceRow } from '@/lib/bindings'
import type { EditMode } from '@/lib/preferences'
import { cn } from '@/lib/utils'

/** A space shown in the "Move to space" sub-menu. */
export type MoveTargetSpace = Pick<SpaceRow, 'id' | 'name' | 'accent_color'>

const SHORTCUT_HINT_CLASS = 'ml-auto shrink-0'

/** A row that opens rows of its own, by its id. */
const SECTIONS = ['moveTo', 'exportMenu'] as const
type Section = (typeof SECTIONS)[number]

export interface PageHeaderMenuProps {
  canRedo: boolean
  kebabOpen: boolean
  /** A tag's page is no template: its two rows are hidden. */
  isTagPage?: boolean | undefined
  isTemplate: boolean
  isJournalTemplate: boolean
  onUndo: () => void
  onRedo: () => void
  /** Opens the History view scoped to this page; the row is hidden without it. */
  onOpenHistory?: (() => void) | undefined
  onOpenOutline: () => void
  /** Opens the search sheet on this page; the row is hidden without it. */
  onFindInPage?: (() => void) | undefined
  /** Fold every heading, or unfold them all; the two rows are hidden without it. */
  onFoldHeadings?: ((fold: boolean) => void) | undefined
  /** What stands under the rows, outside what scrolls, its rule included. */
  foot?: React.ReactNode
  onShowInGraph: () => void
  /** The page has an icon, which the row then changes. */
  hasIcon: boolean
  onSetIcon: () => void
  onRemoveIcon: () => void
  onKebabOpenChange: (open: boolean) => void
  /** Which edge of the kebab the menu lines up with. */
  align: 'start' | 'end'
  /** The menu is gone from the screen, just before the focus goes back to the kebab. */
  onClosed: () => void
  onAddAlias: () => void
  onAddTag: () => void
  onOpenProperties: () => void
  onToggleTemplate: () => void
  onToggleJournalTemplate: () => void
  /** The page is a canvas (#7214): the Canvas row is checked. */
  isCanvas?: boolean | undefined
  /** Turns the page into a canvas or back; the Canvas row is hidden without it. */
  onToggleCanvas?: (() => void) | undefined
  onExport: () => void
  /** Saves the page as a `.md` file; the row is hidden without it. */
  onSaveMarkdownFile?: (() => void) | undefined
  /** Opens the webview's print dialog; the row is hidden without it. */
  onPrint?: (() => void) | undefined
  /** Copies the page's `agaric://` link. */
  onCopyAppLink: () => void
  /** Shares the page's text with another app; the row is hidden without it. */
  onShare?: (() => void) | undefined
  /** Opens source mode; the row is hidden without it. */
  onEditSource?: (() => void) | undefined
  /** Switches the page's editing mode; the row, which names the other mode, is hidden without it. */
  editMode?: EditMode | undefined
  onEditModeChange?: ((mode: EditMode) => void) | undefined
  /** Why page mode is not offered for this page: the row says so and does nothing. */
  editModeBlocked?: string | null | undefined
  /**
   * A canvas page's view switch, beside the editing-mode row: on its outline, a row shows the
   * canvas; on its canvas, the editing-mode row names the outline it goes to.
   */
  canvasView?: EditModeSwitchProps['canvas']
  /** The kebab trigger, so focus can return to it. */
  kebabRef?: React.RefObject<HTMLButtonElement | null> | undefined
  onDeleteRequest: () => void
  onOpenInNewTab?: (() => void) | undefined
  /**
   * `t('space.moveTo')` support.
   *
   * `isSpaceBlock` — hide the menu entry when the page itself is a
   *   space block (spaces cannot be moved into other spaces).
   * `moveTargets` — alphabetical list of target spaces, already
   *   filtered to exclude the current space. When the list is empty
   *   the menu entry is hidden (no valid move target).
   * `onMoveToSpace` — callback fired when the user picks a target.
   *   `null` means the feature is unavailable (tests can pass `null`).
   */
  isSpaceBlock?: boolean | undefined
  moveTargets?: MoveTargetSpace[] | undefined
  onMoveToSpace?: ((targetSpaceId: string) => void) | undefined
}

const moveId = (space: MoveTargetSpace): string => `moveTo:${space.id}`

interface ExportRowsProps extends Pick<
  PageHeaderMenuProps,
  'onShare' | 'onCopyAppLink' | 'onExport' | 'onSaveMarkdownFile' | 'onPrint'
> {
  id: string
  /** Indented under the Export row on a desktop; alone in the sheet on a phone. */
  indent: 0 | 1
  keyboardHints: boolean
  itemProps: (id: string) => React.ComponentProps<'button'>
}

/** The Export submenu's rows. */
function ExportRows({
  id,
  indent,
  keyboardHints,
  itemProps,
  onShare,
  onCopyAppLink,
  onExport,
  onSaveMarkdownFile,
  onPrint,
}: ExportRowsProps): React.ReactElement {
  const { t } = useTranslation()
  const row = menuRowVariants({ indent })
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a group of items inside a menu; <fieldset> would bring form semantics into it
    <div id={id} role="group" aria-label={t('pageHeader.exportMenu')}>
      {onShare != null && (
        <button type="button" className={row} onClick={onShare} {...itemProps('share')}>
          <Share2 />
          {t('pageHeader.share')}
        </button>
      )}
      <button type="button" className={row} onClick={onCopyAppLink} {...itemProps('copyAppLink')}>
        <Link />
        {t('pageHeader.copyAppLink')}
      </button>
      <button type="button" className={row} onClick={onExport} {...itemProps('export')}>
        <Copy />
        {t('pageHeader.exportMarkdown')}
        {keyboardHints && (
          <Kbd
            keys={shortcutHint('exportPageMarkdown')}
            tone="muted"
            className={SHORTCUT_HINT_CLASS}
          />
        )}
      </button>
      {onSaveMarkdownFile != null && (
        <button
          type="button"
          className={row}
          onClick={onSaveMarkdownFile}
          {...itemProps('saveMarkdownFile')}
        >
          <Download />
          {t('pageHeader.saveMarkdownFile')}
        </button>
      )}
      {onPrint != null && (
        <button type="button" className={row} onClick={onPrint} {...itemProps('print')}>
          <Printer />
          {t('pageHeader.print')}
        </button>
      )}
    </div>
  )
}

type ItemProps = (id: string) => React.ComponentProps<'button'>

/** A row that opens rows of its own below it. */
function SectionRow({
  section,
  open,
  controls,
  icon,
  label,
  onToggle,
  itemProps,
  children,
}: {
  section: Section
  open: boolean
  /** The id of the group its rows are. */
  controls: string
  icon: React.ReactNode
  label: string
  onToggle: (section: Section) => void
  itemProps: ItemProps
  children: React.ReactNode
}): React.ReactElement {
  return (
    <>
      <button
        type="button"
        className={menuRowVariants()}
        aria-expanded={open}
        aria-controls={open ? controls : undefined}
        onClick={() => onToggle(section)}
        {...itemProps(section)}
      >
        {icon}
        {label}
        <MenuRowChevron expanded={open} />
      </button>
      {open && children}
    </>
  )
}

/** The spaces under *Move to space*. */
function MoveRows({
  id,
  indent,
  targets,
  itemProps,
  onPick,
}: {
  id: string
  indent: 0 | 1
  targets: readonly MoveTargetSpace[]
  itemProps: ItemProps
  onPick: (space: MoveTargetSpace) => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a group of items inside a menu; see ExportRows
    <div id={id} role="group" aria-label={t('space.moveTo')}>
      {targets.map((space) => (
        <button
          key={space.id}
          type="button"
          className={menuRowVariants({ indent })}
          onClick={() => onPick(space)}
          {...itemProps(moveId(space))}
        >
          <SpaceDot space={space} />
          <TruncatedText>{space.name}</TruncatedText>
        </button>
      ))}
    </div>
  )
}

/** The checkable Canvas row, which turns the page into a canvas or back (#7214). */
function CanvasToggleRow({
  isCanvas = false,
  onToggleCanvas,
  itemProps,
}: Pick<PageHeaderMenuProps, 'isCanvas' | 'onToggleCanvas'> & {
  itemProps: ItemProps
}): React.ReactElement | null {
  const { t } = useTranslation()
  if (onToggleCanvas == null) return null
  return (
    <button
      type="button"
      className={menuRowVariants({ checked: isCanvas })}
      onClick={onToggleCanvas}
      {...itemProps('toggleCanvas')}
      role="menuitemcheckbox"
      aria-checked={isCanvas}
    >
      <Shapes />
      {t('pageHeader.canvas')}
      {isCanvas && <Check aria-hidden="true" className={SHORTCUT_HINT_CLASS} />}
    </button>
  )
}

/** What the page can become: a template, the journal's, a canvas. A tag's page is none of them. */
function TemplateSection({
  isTemplate,
  isJournalTemplate,
  onToggleTemplate,
  onToggleJournalTemplate,
  isCanvas,
  onToggleCanvas,
  separator,
  className,
  itemProps,
}: Pick<
  PageHeaderMenuProps,
  | 'isTemplate'
  | 'isJournalTemplate'
  | 'onToggleTemplate'
  | 'onToggleJournalTemplate'
  | 'isCanvas'
  | 'onToggleCanvas'
> & {
  separator: React.ReactNode
  className: string
  itemProps: ItemProps
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <>
      {separator}
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a group of items inside a menu; see ExportRows */}
      <div role="group" aria-label={t('pageHeader.sectionTemplate')}>
        <button
          type="button"
          className={className}
          onClick={onToggleTemplate}
          {...itemProps('toggleTemplate')}
        >
          <LayoutTemplate />
          {isTemplate ? t('pageHeader.removeTemplate') : t('pageHeader.saveAsTemplate')}
        </button>
        <button
          type="button"
          className={className}
          onClick={onToggleJournalTemplate}
          {...itemProps('toggleJournalTemplate')}
        >
          <BookTemplate />
          {isJournalTemplate
            ? t('pageHeader.removeJournalTemplate')
            : t('pageHeader.setJournalTemplate')}
        </button>
        <CanvasToggleRow
          isCanvas={isCanvas}
          onToggleCanvas={onToggleCanvas}
          itemProps={itemProps}
        />
      </div>
    </>
  )
}

interface IconRowsProps {
  hasIcon: boolean
  className: string
  onSet: () => void
  onRemove: () => void
  itemProps: ItemProps
}

function IconRows({
  hasIcon,
  className,
  onSet,
  onRemove,
  itemProps,
}: IconRowsProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <>
      <button type="button" className={className} onClick={onSet} {...itemProps('setIcon')}>
        <Smile />
        {hasIcon ? t('pageHeader.menuChangeIcon') : t('pageHeader.setIcon')}
      </button>
      {hasIcon && (
        <button type="button" className={className} onClick={onRemove} {...itemProps('removeIcon')}>
          <X />
          {t('pageHeader.removeIcon')}
        </button>
      )}
    </>
  )
}

function FoldRows({
  onFoldHeadings,
  itemProps,
}: Pick<PageHeaderMenuProps, 'onFoldHeadings'> & { itemProps: ItemProps }): React.ReactNode {
  const { t } = useTranslation()
  if (onFoldHeadings == null) return null
  const row = menuRowVariants()
  return (
    <>
      <button
        type="button"
        className={row}
        onClick={() => onFoldHeadings(true)}
        {...itemProps('foldHeadings')}
      >
        <ListChevronsDownUp />
        {t('pageHeader.foldHeadings')}
      </button>
      <button
        type="button"
        className={row}
        onClick={() => onFoldHeadings(false)}
        {...itemProps('unfoldHeadings')}
      >
        <ListChevronsUpDown />
        {t('pageHeader.unfoldHeadings')}
      </button>
    </>
  )
}

/**
 * A phone's rows for the page's view: its editing mode, and on a canvas page's outline the
 * canvas, as the header's switch offers them elsewhere.
 */
function ViewRows({
  editMode,
  onEditModeChange,
  editModeBlocked,
  canvasView,
  itemProps,
}: Pick<PageHeaderMenuProps, 'editMode' | 'onEditModeChange' | 'editModeBlocked' | 'canvasView'> & {
  itemProps: ItemProps
}): React.ReactElement | null {
  const { t } = useTranslation()
  if (onEditModeChange == null) return null
  const row = menuRowVariants()
  return (
    <>
      {canvasView?.shown === false && (
        <button
          type="button"
          className={row}
          onClick={canvasView.onShow}
          {...itemProps('showCanvas')}
        >
          <Shapes />
          {t('pageMode.viewAsCanvas')}
        </button>
      )}
      <EditModeItem
        className={row}
        mode={editMode}
        blocked={editModeBlocked}
        onModeChange={onEditModeChange}
        canvasShown={canvasView?.shown === true}
        {...itemProps('editMode')}
      />
    </>
  )
}

export function PageHeaderMenu({
  canRedo,
  kebabOpen,
  isTagPage,
  isTemplate,
  isJournalTemplate,
  onUndo,
  onRedo,
  onOpenHistory,
  onOpenOutline,
  onFindInPage,
  onFoldHeadings,
  foot,
  onShowInGraph,
  hasIcon,
  onSetIcon,
  onRemoveIcon,
  onKebabOpenChange,
  align,
  onClosed,
  onAddAlias,
  onAddTag,
  onOpenProperties,
  onToggleTemplate,
  onToggleJournalTemplate,
  isCanvas,
  onToggleCanvas,
  onExport,
  onSaveMarkdownFile,
  onPrint,
  onShare,
  onCopyAppLink,
  onEditSource,
  editMode,
  onEditModeChange,
  editModeBlocked,
  canvasView,
  kebabRef,
  onDeleteRequest,
  onOpenInNewTab,
  isSpaceBlock,
  moveTargets,
  onMoveToSpace,
}: PageHeaderMenuProps) {
  const { t } = useTranslation()
  const phoneLayout = usePhoneLayout()
  useCloseOnScroll(kebabRef, kebabOpen && !phoneLayout, () => onKebabOpenChange(false))
  const isTouch = useIsTouch()
  const keyboardHints = useKeyboardHints()
  // A touch phone has no tab bar (`TabBar`), so a new tab there could never be seen.
  const offersNewTab = onOpenInNewTab != null && !(isTouch && phoneLayout)

  const targets = isSpaceBlock || onMoveToSpace == null ? [] : (moveTargets ?? [])

  // *Move to space* and Export open in place on a desktop, as the block menu's
  // disclosures do, and drill in on a phone, where the sheet shows their rows
  // alone. The menu reopens with them closed.
  const [openSections, setOpenSections] = useState<readonly Section[]>([])
  const [wasOpen, setWasOpen] = useState(kebabOpen)
  if (kebabOpen !== wasOpen) {
    setWasOpen(kebabOpen)
    if (kebabOpen) setOpenSections([])
  }
  const drilled = phoneLayout ? openSections[0] : undefined
  const moveGroupId = useId()
  const exportGroupId = useId()
  const sectionRows = {
    moveTo: { groupId: moveGroupId, firstRow: targets[0] && moveId(targets[0]) },
    exportMenu: { groupId: exportGroupId, firstRow: 'copyAppLink' },
  }

  // The menu's one tab stop is the row that last had the focus.
  const itemRefs = useRef(new Map<string, HTMLButtonElement>())
  const [activeId, setActiveId] = useState<string | null>(null)

  const registerItem = useCallback((id: string, node: HTMLButtonElement | null) => {
    if (node) itemRefs.current.set(id, node)
    else itemRefs.current.delete(id)
  }, [])

  const focusItem = useCallback((id: string | null, options?: FocusOptions) => {
    if (id == null) return
    setActiveId(id)
    itemRefs.current.get(id)?.focus(options)
  }, [])

  // On open, focus the first menuitem, Add alias. We wait a frame so the Radix
  // portal content is mounted before we focus. The row is in view then: a scroll to it would undo
  // the user's own.
  useEffect(() => {
    if (!kebabOpen) {
      // oxlint-disable-next-line react/set-state-in-effect -- clears the roving focus id on close; a plain derive would discard the user's arrow-key moves; the guarded adjust is out of scope; see #4407
      setActiveId(null)
      return
    }
    const raf = requestAnimationFrame(() => focusItem('addAlias', { preventScroll: true }))
    return () => cancelAnimationFrame(raf)
  }, [kebabOpen, focusItem])

  // The row pressed or left can go, so the focus follows: into a section's rows,
  // or back onto the row that opened them.
  const nextFocus = useRef<string | null>(null)
  useEffect(() => {
    const id = nextFocus.current
    nextFocus.current = null
    focusItem(id)
  }, [openSections, focusItem])
  const openSection = (section: Section, goIn = phoneLayout) => {
    if (goIn) nextFocus.current = sectionRows[section].firstRow ?? null
    setOpenSections((open) => [...open.filter((other) => other !== section), section])
  }
  const closeSection = (section: Section) => {
    nextFocus.current = section
    setOpenSections((open) => open.filter((other) => other !== section))
  }
  const toggleSection = (section: Section) =>
    openSections.includes(section) ? closeSection(section) : openSection(section)

  /** Right goes into the section whose row has the focus, Left closes the one the focus is in. */
  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    const onRowOf = (section: Section) => itemRefs.current.get(section) === target
    const inside = (section: Section) =>
      drilled !== undefined || target.closest(`[id="${sectionRows[section].groupId}"]`) !== null
    if (event.key === 'ArrowRight') {
      const section = SECTIONS.find(onRowOf)
      if (section === undefined) return
      openSection(section, true)
    } else if (event.key === 'ArrowLeft') {
      const section = openSections.find((open) => onRowOf(open) || inside(open))
      if (section === undefined) return
      closeSection(section)
    } else return
    event.preventDefault()
  }

  /** Shared props for every roving menuitem button. */
  const menuItemProps = (id: string) => ({
    role: 'menuitem' as const,
    tabIndex: activeId === id ? 0 : -1,
    ref: (node: HTMLButtonElement | null) => registerItem(id, node),
    onFocus: () => setActiveId(id),
  })

  const triggerButton = (
    <Button ref={kebabRef} variant="ghost" size="icon-sm" aria-label={t('pageHeader.pageActions')}>
      <MoreVertical />
    </Button>
  )
  const trigger = (
    <Tooltip>
      <TooltipTrigger asChild>
        {phoneLayout ? (
          <SheetTrigger asChild>{triggerButton}</SheetTrigger>
        ) : (
          <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
        )}
      </TooltipTrigger>
      <TooltipContent>{t('pageHeader.pageActions')}</TooltipContent>
    </Tooltip>
  )
  const menuProps = {
    role: 'menu',
    tabIndex: -1,
    'aria-label': t('pageHeader.pageActions'),
    onKeyDown: handleMenuKeyDown,
  } as const
  // Back to the kebab only when closing left focus nowhere: a row that
  // focused something (Edit as Markdown's textarea) keeps it. It can be out of
  // view, where a scroll closed the menu, and does not take the page back there.
  const onCloseAutoFocus = (e: Event) => {
    onClosed()
    e.preventDefault()
    if (document.activeElement === document.body) kebabRef?.current?.focus({ preventScroll: true })
  }

  const row = menuRowVariants()
  const separator = <Separator className="my-1" />

  const exportRows = (
    <ExportRows
      id={exportGroupId}
      indent={phoneLayout ? 0 : 1}
      keyboardHints={keyboardHints}
      itemProps={menuItemProps}
      onShare={onShare}
      onCopyAppLink={onCopyAppLink}
      onExport={onExport}
      onSaveMarkdownFile={onSaveMarkdownFile}
      onPrint={onPrint}
    />
  )

  const moveRows = (
    <MoveRows
      id={moveGroupId}
      indent={phoneLayout ? 0 : 1}
      targets={targets}
      itemProps={menuItemProps}
      onPick={(space) => onMoveToSpace?.(space.id)}
    />
  )

  const drilledInto = (section: Section) => (
    <>
      <button
        type="button"
        className={row}
        onClick={() => closeSection(section)}
        {...menuItemProps('back')}
      >
        <ChevronLeft />
        {t('pageHeader.exportBack')}
      </button>
      {separator}
      {section === 'moveTo' ? moveRows : exportRows}
    </>
  )

  const sections = (
    <>
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a group of items inside a menu; see ExportRows */}
      <div role="group" aria-label={t('pageHeader.sectionAdd')}>
        <button type="button" className={row} onClick={onAddAlias} {...menuItemProps('addAlias')}>
          <Link />
          {t('pageHeader.menuAddAlias')}
        </button>
        <button type="button" className={row} onClick={onAddTag} {...menuItemProps('addTag')}>
          <Tag />
          {t('pageHeader.menuAddTag')}
        </button>
        <button
          type="button"
          className={row}
          onClick={onOpenProperties}
          {...menuItemProps('properties')}
        >
          <Settings2 />
          {t('pageHeader.menuProperties')}
        </button>
        <IconRows
          hasIcon={hasIcon}
          className={row}
          onSet={onSetIcon}
          onRemove={onRemoveIcon}
          itemProps={menuItemProps}
        />
      </div>
      {separator}
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a group of items inside a menu; see ExportRows */}
      <div role="group" aria-label={t('pageHeader.sectionView')}>
        {onFindInPage != null && (
          <button
            type="button"
            className={row}
            onClick={onFindInPage}
            {...menuItemProps('findInPage')}
          >
            <Search />
            {t('findInPage.toolbarLabel')}
          </button>
        )}
        <button
          type="button"
          className={row}
          onClick={onOpenOutline}
          {...menuItemProps('openOutline')}
        >
          <List />
          {t('pageHeader.openOutline')}
        </button>
        <FoldRows onFoldHeadings={onFoldHeadings} itemProps={menuItemProps} />
        {onOpenHistory != null && (
          <button
            type="button"
            className={row}
            onClick={onOpenHistory}
            {...menuItemProps('pageHistory')}
          >
            <Clock />
            {t('pageHeader.pageHistory')}
          </button>
        )}
        <button
          type="button"
          className={row}
          onClick={onShowInGraph}
          {...menuItemProps('showInGraph')}
        >
          <Network />
          {t('pageHeader.showInGraph')}
          {keyboardHints && (
            <Kbd
              keys={shortcutHint('showPageInGraph')}
              tone="muted"
              className={SHORTCUT_HINT_CLASS}
            />
          )}
        </button>
        {offersNewTab && (
          <button
            type="button"
            className={row}
            onClick={onOpenInNewTab}
            {...menuItemProps('openInNewTab')}
          >
            <ExternalLink />
            {t('tabs.openInNewTab')}
          </button>
        )}
      </div>
      {!isTagPage && (
        <TemplateSection
          isTemplate={isTemplate}
          isJournalTemplate={isJournalTemplate}
          onToggleTemplate={onToggleTemplate}
          onToggleJournalTemplate={onToggleJournalTemplate}
          isCanvas={isCanvas}
          onToggleCanvas={onToggleCanvas}
          separator={separator}
          className={row}
          itemProps={menuItemProps}
        />
      )}
      {separator}
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a group of items inside a menu; see ExportRows */}
      <div role="group" aria-label={t('pageHeader.sectionEdit')}>
        <button type="button" className={row} onClick={onUndo} {...menuItemProps('undo')}>
          <Undo2 />
          {t('pageHeader.undoAction')}
          {keyboardHints && (
            <Kbd
              keys={shortcutHint('undoLastPageOp')}
              tone="muted"
              className={SHORTCUT_HINT_CLASS}
            />
          )}
        </button>
        <button
          type="button"
          className={row}
          disabled={!canRedo}
          onClick={onRedo}
          {...menuItemProps('redo')}
        >
          <Redo2 />
          {t('pageHeader.redoAction')}
          {keyboardHints && (
            <Kbd
              keys={shortcutHint('redoLastUndoneOp').replace(/ \/ .*/, '')}
              tone="muted"
              className={SHORTCUT_HINT_CLASS}
            />
          )}
        </button>
        <ViewRows
          editMode={editMode}
          onEditModeChange={onEditModeChange}
          editModeBlocked={editModeBlocked}
          canvasView={canvasView}
          itemProps={menuItemProps}
        />
        {onEditSource != null && (
          <button
            type="button"
            className={row}
            onClick={onEditSource}
            {...menuItemProps('editSource')}
          >
            <FileCode />
            {t('pageSource.edit')}
          </button>
        )}
        {targets.length > 0 && (
          <SectionRow
            section="moveTo"
            open={openSections.includes('moveTo')}
            controls={moveGroupId}
            icon={<FolderOutput />}
            label={t('space.moveTo')}
            onToggle={toggleSection}
            itemProps={menuItemProps}
          >
            {moveRows}
          </SectionRow>
        )}
      </div>
      {separator}
      <SectionRow
        section="exportMenu"
        open={openSections.includes('exportMenu')}
        controls={exportGroupId}
        icon={<FileOutput />}
        label={t('pageHeader.exportMenu')}
        onToggle={toggleSection}
        itemProps={menuItemProps}
      >
        {exportRows}
      </SectionRow>
      {separator}
      <button
        type="button"
        className={cn(menuRowVariants({ tone: 'destructive' }))}
        onClick={onDeleteRequest}
        {...menuItemProps('delete')}
      >
        <Trash2 />
        {t('pageHeader.deletePage')}
      </button>
    </>
  )

  // A phone gets the rows as a bottom sheet: the dropdown covered most of
  // the screen.
  if (phoneLayout) {
    return (
      <MenuSheet
        open={kebabOpen}
        onOpenChange={onKebabOpenChange}
        title={t('pageHeader.pageActions')}
        trigger={trigger}
        footer={foot}
        onCloseAutoFocus={onCloseAutoFocus}
        // Android's Back, which comes as Escape, leaves the drilled-in rows first.
        onEscapeKeyDown={(e) => {
          if (drilled === undefined) return
          e.preventDefault()
          closeSection(drilled)
        }}
      >
        <div {...menuProps}>{drilled ? drilledInto(drilled) : sections}</div>
      </MenuSheet>
    )
  }

  return (
    <Popover open={kebabOpen} onOpenChange={onKebabOpenChange}>
      {trigger}
      <MenuPopoverContent
        align={align}
        className="w-96"
        {...menuProps}
        footer={foot}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {sections}
      </MenuPopoverContent>
    </Popover>
  )
}
