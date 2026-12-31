/**
 * PageHeader — editable page title + tag badge row.
 *
 * Rendered at the top of PageEditor. Contains the contentEditable title
 * and a tag badge row with an inline tag picker popover.
 */

import type React from 'react'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { shareBlocks } from '@/components/block-tree/share-blocks'
import { FeatureErrorBoundary } from '@/components/common/FeatureErrorBoundary'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import {
  PageActions,
  PageActionsRoom,
  PageBar,
  usePageActionsPlace,
} from '@/components/layout/PageBar'
import { ViewHeader } from '@/components/layout/ViewHeader'
import { EditModeSwitch, type EditModeSwitchProps } from '@/components/pages/EditModeSwitch'
import { PageAliasSection } from '@/components/pages/PageAliasSection'
import { PageBookmarkButton } from '@/components/pages/PageBookmarkButton'
import { PageFieldChips } from '@/components/pages/PageFieldChips'
import { PageHeaderMenu } from '@/components/pages/PageHeaderMenu'
import { PageOutline } from '@/components/pages/PageOutline'
import { PagePropertyTable } from '@/components/pages/PagePropertyTable'
import { PageTagSection } from '@/components/pages/PageTagSection'
import { PageTitleEditor } from '@/components/pages/PageTitleEditor'
import { PageTitleIcon } from '@/components/pages/PageTitleIcon'
import { SpaceMoveConfirmDialog } from '@/components/pages/SpaceMoveConfirmDialog'
import { Breadcrumb, type BreadcrumbCrumb } from '@/components/ui/breadcrumb'
import { Separator } from '@/components/ui/separator'
import { useEditModeShortcut } from '@/editor/page-mode/use-page-mode'
import { startTypeAhead } from '@/editor/type-ahead'
import { useBlockTags } from '@/hooks/useBlockTags'
import { focusIsFree } from '@/hooks/useFocusOnClose'
import { useOpenInBackgroundTab, useOpenPageOnClick } from '@/hooks/useOpenInBackgroundTab'
import { usePageAliases } from '@/hooks/usePageAliases'
import { usePageDeleteAction } from '@/hooks/usePageDeleteAction'
import { setPageIcon, usePageIcon } from '@/hooks/usePageIcons'
import { usePageProperties } from '@/hooks/usePageProperties'
import { usePageTemplateMeta } from '@/hooks/usePageTemplateMeta'
import { offerMoveBack, spaceMoveFailureMessage, useSpaceMove } from '@/hooks/useSpaceMove'
import { performPageRedo, performPageUndo } from '@/hooks/useUndoShortcuts'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { saveBlob } from '@/lib/attachment-utils'
import type { OpRef } from '@/lib/bindings'
import { isListedPropertyKey } from '@/lib/block-utils'
import { writeText } from '@/lib/clipboard'
import { countBlockWords } from '@/lib/count-words'
import { nameToFlatSegment, pageMarkdownForCopy } from '@/lib/export-graph'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { chordKey } from '@/lib/keyboard-config/match'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { foldHeadings, PAGE_ACTION_EVENT, type PageAction } from '@/lib/overlay-events'
import { focusEndOf, onLastLine } from '@/lib/page-title-focus'
import { cleanPath, pathParts } from '@/lib/page-tree'
import { isAndroid } from '@/lib/platform'
import type { EditMode } from '@/lib/preferences'
import { fillPageForPrint, isPrintFilling } from '@/lib/print-fill'
import { scrollViewToTop } from '@/lib/scroll-view-to-top'
import { headingLevel } from '@/lib/section-fold'
import { leaveUnsavedField } from '@/lib/unsaved-field'
import { cn } from '@/lib/utils'
import { isPageCovered } from '@/stores/back-handlers'
import { closePalette } from '@/stores/close-palette'
import { useNavigationStore } from '@/stores/navigation'
import { renameNested } from '@/stores/nested-rename'
import { openPageFolder, pageAtPath } from '@/stores/open-page-folder'
import { usePageBlockStore, usePageBlockStoreApi } from '@/stores/page-blocks'
import { announcePagesMovedOut } from '@/stores/page-move'
import { notifyRenameFailure, savePageTitle } from '@/stores/page-rename'
import { showPageInGraph } from '@/stores/show-page-in-graph'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

export interface PageHeaderProps {
  pageId: string
  title: string
  /** The page is a tag's own. */
  isTagPage?: boolean | undefined
  /** Opens source mode; the kebab offers "Edit as Markdown" only with it. */
  onEditSource?: (() => void) | undefined
  /** The page-actions kebab, so focus can return to it. */
  kebabRef?: React.RefObject<HTMLButtonElement | null> | undefined
  /**
   * The page's editing mode; the Blocks | Page switch (a *Page actions* item too on a phone, where
   * the header has one row, and while the title is off the screen) and its shortcut need `onEditModeChange`.
   */
  editMode?: EditMode | undefined
  onEditModeChange?: ((mode: EditMode) => void) | undefined
  /** Why page mode is not offered for this page. */
  editModeBlocked?: string | null | undefined
  /** A canvas page's Canvas option of the switch (#7214). */
  canvasView?: EditModeSwitchProps['canvas']
  /** The page shows as Markdown, where no heading folds. */
  sourceShown?: boolean | undefined
  /** Turns the page into a canvas or back; the menu's Canvas row is hidden without it. */
  onToggleCanvas?: (() => void) | undefined
  /** Puts the caret in the page's text, at its start; false where there is none to write in. */
  onWriteInText?: (() => boolean | Promise<boolean>) | undefined
}

/** A title typed in the header, for the page and space it was typed in. */
interface TitleDraft {
  pageId: string
  spaceId: string | null
  /** The title the edit started from, which the field keeps rendering under the typed text. */
  renderedTitle: string
  /** What the typed text replaces: the title, or the one whose save is out. */
  savedTitle: string
  text: string
  /** Its save failed: whether *Enter* had asked for it, or leaving the title. */
  refused?: 'entered' | 'left'
}

/** How long the page is, as its last line says. */
function PageLength(): React.ReactElement {
  const { t } = useTranslation()
  const blocks = usePageBlockStore((s) => s.blocks)
  return (
    <>
      <Separator className="my-1" />
      <p className="m-0 px-2 py-1.5 text-xs text-muted-foreground">
        {t('metadata.wordCount', { count: countBlockWords(blocks) })}
        {' · '}
        {t('metadata.blockCount', { count: blocks.length })}
      </p>
    </>
  )
}

/** The menu's *Collapse all headings* and *Expand all headings*; none for a page without a heading. */
function useFoldHeadings(
  pageId: string,
  closeMenu: () => void,
  { canvasView, sourceShown }: Pick<PageHeaderProps, 'canvasView' | 'sourceShown'>,
): ((fold: boolean) => void) | undefined {
  const hasHeadings = usePageBlockStore((s) =>
    s.blocks.some((block) => headingLevel(block.content) !== null),
  )
  if (!hasHeadings || sourceShown || canvasView?.shown) return undefined
  return (fold) => {
    closeMenu()
    foldHeadings(pageId, fold)
  }
}

/** The text's reading width, which a canvas has none of. */
const widthOver = (canvas: PageHeaderProps['canvasView']): string | false =>
  !canvas?.shown && 'mx-auto max-w-reading'

export function PageHeader({
  pageId,
  title,
  isTagPage,
  onEditSource,
  kebabRef,
  editMode,
  onEditModeChange,
  editModeBlocked,
  canvasView,
  sourceShown,
  onToggleCanvas,
  onWriteInText,
}: PageHeaderProps) {
  const { t } = useTranslation()
  const ownKebabRef = useRef<HTMLButtonElement>(null)
  const kebab = kebabRef ?? ownKebabRef
  useEditModeShortcut(editMode ?? 'blocks', onEditModeChange, canvasView)

  // --- Page-delete flow (Part A) ---
  // `usePageDeleteAction` owns the confirm dialog + success-toast-with-
  // Undo wiring; the kebab "Move to Trash" item routes through
  // `requestDelete()`.
  const { requestDelete, confirmDialogProps: deleteConfirmDialogProps } = usePageDeleteAction()

  // --- Breadcrumb navigation for namespaced pages ---
  // Up to the folder the page is in: its own part would lead nowhere new.
  const openPage = useOpenPageOnClick()
  const openInTab = useOpenInBackgroundTab()
  const breadcrumbItems = useMemo<BreadcrumbCrumb[]>(() => {
    const segments = pathParts(title)
    return segments.slice(0, -1).map((segment, i) => {
      const path = segments.slice(0, i + 1).join('/')
      return {
        id: `${i}-${segment}`,
        label: segment,
        onSelect: (e) => void openPageFolder(path, (id, name) => openPage(e, id, name)),
        onOpenInTab:
          openInTab &&
          (() => void pageAtPath(path).then((page) => page && openInTab(page.id, path))),
      }
    })
  }, [title, openPage, openInTab])

  // --- Title editing ---
  const titleRef = useRef<HTMLDivElement>(null)
  const [titleRow, setTitleRow] = useState<HTMLDivElement | null>(null)
  // The typed title shown until its save answers. It names its page because this header stays
  // mounted across a page change.
  const [draft, setDraft] = useState<TitleDraft | null>(null)
  /** The typed title no save has taken yet. */
  const unsavedTitleRef = useRef<TitleDraft | null>(null)
  const typedTitle = draft?.pageId === pageId ? draft : null
  const editableTitle = typedTitle && !typedTitle.refused ? typedTitle.text : title
  const hasIcon = usePageIcon(pageId) !== undefined
  const [iconPickerOpen, setIconPickerOpen] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [tagQuery, setTagQuery] = useState('')
  const [showTagPicker, setShowTagPicker] = useState(false)
  const [forceTagSection, setForceTagSection] = useState(false)

  // Two-phase approach: mount tag section first, then open picker on next render
  useEffect(() => {
    if (forceTagSection) {
      // oxlint-disable-next-line react/set-state-in-effect -- second phase of the mount-then-open handshake: the tag section must be in the DOM before the Radix popover anchored to it opens; see #4407
      setShowTagPicker(true)
      setForceTagSection(false)
    }
  }, [forceTagSection])

  // --- Kebab + properties-dialog state ---
  // Delete-dialog state lives in `usePageDeleteAction` (see top of the
  // component).
  const [kebabOpen, setKebabOpen] = useState(false)
  const actionsPlace = usePageActionsPlace(titleRow)
  const { onPhone, inBar: actionsInBar, hold: holdActions } = actionsPlace
  const handleKebabOpenChange = useCallback(
    (open: boolean) => {
      setKebabOpen(open)
      // Until the menu is gone from the screen: `onClosed`.
      holdActions(true)
    },
    [holdActions],
  )
  const [propertiesOpen, setPropertiesOpen] = useState(false)
  const propertyCount = (usePageProperties(pageId).data ?? []).filter((p) =>
    isListedPropertyKey(p.key),
  ).length

  // --- Page-level undo/redo ---
  const canRedo = useUndoStore((state) => {
    const pageState = state.pages.get(pageId)
    return pageState != null && pageState.redoStack.length > 0
  })

  const handlePageUndo = useCallback(() => {
    setKebabOpen(false)
    void performPageUndo(pageId)
  }, [pageId])

  const handlePageRedo = useCallback(() => {
    setKebabOpen(false)
    void performPageRedo(pageId)
  }, [pageId])

  // --- Template metadata (extracted to `usePageTemplateMeta`) ---
  // The hook loads the three property-derived bits the kebab menu needs
  // and owns the template-toggle handlers; `closeKebab` is the
  // post-action hook used to dismiss the menu after a toggle resolves.
  const closeKebab = useCallback(() => setKebabOpen(false), [])
  const {
    isTemplate,
    isJournalTemplate,
    template,
    isSpaceBlock,
    handleToggleTemplate,
    handleToggleJournalTemplate,
  } = usePageTemplateMeta(pageId, t, closeKebab)

  // --- Alias state (extracted to `usePageAliases`) ---
  const {
    aliases,
    editingAliases,
    aliasInput,
    setAliasInput,
    startEditing: startEditingAliases,
    stopEditing: stopEditingAliases,
    cancelEditing: cancelEditingAliases,
    aliasRefusal,
    handleAddAlias,
    handleRemoveAlias,
  } = usePageAliases(pageId, t, title)

  // --- Copy as Markdown (copies to clipboard) ---
  // Shared by the kebab menu item and the Ctrl+Shift+E shortcut below; the
  // palette's command copies through the same `pageMarkdownForCopy`.
  const copyPageMarkdownToClipboard = useCallback(async (): Promise<void> => {
    try {
      await writeText(await pageMarkdownForCopy(pageId))
      notify.success(t('pageHeader.exportCopied'))
    } catch (err) {
      logger.error('PageHeader', 'Failed to export page markdown', { pageId }, err)
      notify.error(t('pageHeader.exportFailed'))
    }
  }, [pageId, t])

  const handleExport = useCallback(async () => {
    await copyPageMarkdownToClipboard()
    setKebabOpen(false)
  }, [copyPageMarkdownToClipboard])

  // The Markdown the copy above takes, as a file named after the title cut to 200 bytes, as
  // the mirror cuts a name (`MAX_SEGMENT_BYTES`): WebKitGTK writes no file past 255.
  const handleSaveMarkdownFile = useCallback(async () => {
    setKebabOpen(false)
    const { read } = new TextEncoder().encodeInto(title, new Uint8Array(200))
    const fileName = `${nameToFlatSegment(title.slice(0, read))}.md`
    try {
      const markdown = await pageMarkdownForCopy(pageId)
      const savedAs = await saveBlob(new Blob([markdown], { type: 'text/markdown' }), fileName)
      // Android's save has already said where the file went.
      if (!isAndroid()) notify.success(t('pageHeader.markdownFileSaved', { fileName: savedAs }))
    } catch (err) {
      logger.error('PageHeader', 'Failed to save the page as a Markdown file', { pageId }, err)
      notify.error(t('pageHeader.markdownFileSaveFailed'))
    }
  }, [pageId, title, t])

  const pageStore = usePageBlockStoreApi()
  const handleShare = useCallback(async () => {
    setKebabOpen(false)
    await flushActiveDraft()
    const { blocks } = pageStore.getState()
    const roots = blocks.filter((block) => block.parent_id === pageId).map((block) => block.id)
    await shareBlocks([roots], title)
  }, [pageId, pageStore, title])

  const openPageId = useRef<string | null>(null)
  useEffect(() => {
    openPageId.current = pageId
    return () => {
      openPageId.current = null
    }
  }, [pageId])

  const handlePrint = useCallback(async () => {
    setKebabOpen(false)
    if (isPrintFilling()) return
    const toastId = notify.loading(t('pageHeader.printPreparing'))
    await fillPageForPrint()
    notify.dismiss(toastId)
    if (openPageId.current !== pageId) {
      // The reader went elsewhere meanwhile, and the print would be of that. What stays open,
      // such as the side pane, lets its filled-in rows go.
      window.dispatchEvent(new Event('afterprint'))
      return
    }
    let printed = false
    const onPrinted = () => {
      printed = true
    }
    window.addEventListener('beforeprint', onPrinted)
    try {
      // On macOS Tauri replaces `window.print` with a command call, whose promise can reject.
      const asked = window.print() as unknown
      if (asked instanceof Promise) await asked
      // WebKitGTK tells of no print the reader cancels.
      else if (!printed) window.dispatchEvent(new Event('afterprint'))
    } catch (err) {
      logger.warn('PageHeader', 'print failed', { pageId }, err)
      notify.error(t('pageHeader.printFailed'))
      // No print dialog came, so none will close and let the filled-in rows go.
      window.dispatchEvent(new Event('afterprint'))
    } finally {
      window.removeEventListener('beforeprint', onPrinted)
    }
  }, [pageId, t])

  // The link `useDeepLinkRouter` opens, for a calendar entry or a task manager.
  const handleCopyAppLink = useCallback(async () => {
    setKebabOpen(false)
    try {
      await writeText(`agaric://page/${pageId}`)
      notify.success(t('pageHeader.appLinkCopied'))
    } catch (err) {
      logger.error('PageHeader', 'Failed to copy the app link', { pageId }, err)
      notify.error(t('pageHeader.appLinkCopyFailed'))
    }
  }, [pageId, t])

  // --- Page shortcuts: export as Markdown, show in graph ---
  useEffect(() => {
    function handlePageShortcut(e: KeyboardEvent) {
      if (matchesShortcutBinding(e, 'exportPageMarkdown')) {
        e.preventDefault()
        if (isPageCovered()) return
        closePalette()
        void copyPageMarkdownToClipboard()
      } else if (matchesShortcutBinding(e, 'showPageInGraph')) {
        e.preventDefault()
        if (isPageCovered()) return
        closePalette()
        leaveUnsavedField()
        showPageInGraph()
      }
    }
    document.addEventListener('keydown', handlePageShortcut)
    return () => {
      document.removeEventListener('keydown', handlePageShortcut)
    }
  }, [copyPageMarkdownToClipboard])

  // The kebab "Move to Trash" item calls this. `usePageDeleteAction` opens
  // its ConfirmDialog and, on confirm, runs the IPC, drops the page from
  // every tab and emits the success toast with an Undo action. The
  // ConfirmDialog hands focus back on cancel to whatever held it when it
  // opened, and the menu item is gone by then, so the kebab takes focus first.
  const handleRequestDelete = () => {
    kebab.current?.focus()
    setKebabOpen(false)
    requestDelete(pageId, title)
  }

  const handleKebabAddAlias = useCallback(() => {
    startEditingAliases()
    setKebabOpen(false)
  }, [startEditingAliases])

  const handleKebabAddTag = useCallback(() => {
    // The picker opens beside the tags, which scroll away; on a phone it is a sheet.
    if (!onPhone) scrollViewToTop()
    setForceTagSection(true)
    setKebabOpen(false)
  }, [onPhone])

  const handleKebabOpenProperties = useCallback(() => {
    setPropertiesOpen(true)
    setKebabOpen(false)
  }, [])

  const handleKebabOpenOutline = useCallback(() => {
    setOutlineOpen(true)
    setKebabOpen(false)
  }, [])

  const handleFoldHeadings = useFoldHeadings(pageId, closeKebab, { canvasView, sourceShown })

  // On a phone the find field is in the search sheet. A keyboard has its key for it.
  const handleKebabFindInPage = useCallback(() => {
    setKebabOpen(false)
    useSearchSheetStore.getState().open$('in-page')
  }, [])

  const handleKebabShowInGraph = useCallback(() => {
    setKebabOpen(false)
    showPageInGraph()
  }, [])

  const handleKebabOpenHistory = useCallback(() => {
    setKebabOpen(false)
    const navigation = useNavigationStore.getState()
    navigation.setPendingHistoryPage({ id: pageId, title: editableTitle || title })
    navigation.setView('history')
  }, [pageId, editableTitle, title])

  const handleKebabSetIcon = () => {
    // The picker hands focus back to what held it; the menu row is gone by then.
    kebab.current?.focus()
    setIconPickerOpen(true)
    setKebabOpen(false)
  }

  const handleKebabRemoveIcon = () => {
    setKebabOpen(false)
    void setPageIcon(pageId, null)
  }

  // The outline sheet has no trigger of its own to return focus to.
  const focusKebabOnOutlineClose = (e: Event) => {
    e.preventDefault()
    kebab.current?.focus()
  }

  const handleEditSource = useMemo(
    () =>
      onEditSource &&
      (() => {
        setKebabOpen(false)
        onEditSource()
      }),
    [onEditSource],
  )

  const handleMenuEditModeChange = useMemo(
    () =>
      onEditModeChange &&
      ((mode: EditMode) => {
        setKebabOpen(false)
        onEditModeChange(mode)
      }),
    [onEditModeChange],
  )

  const handleToggleCanvas = useMemo(
    () =>
      onToggleCanvas &&
      (() => {
        setKebabOpen(false)
        onToggleCanvas()
      }),
    [onToggleCanvas],
  )

  // The menu in the bar offers the canvas of a canvas page shown as its outline.
  const menuCanvasView = useMemo(
    () =>
      canvasView && {
        shown: canvasView.shown,
        onShow: () => {
          setKebabOpen(false)
          canvasView.onShow()
        },
      },
    [canvasView],
  )

  const handleOpenInNewTab = useCallback(() => {
    useTabsStore.getState().openInNewTab(pageId, editableTitle || title)
    setKebabOpen(false)
  }, [pageId, editableTitle, title])

  // --- Move to space ---
  // Subscribe to `availableSpaces` so the sub-menu updates live when a
  // peer creates/renames a space over sync. The list passed into the
  // menu is already sorted (the space store guarantees alphabetical
  // order from the backend `list_spaces_inner` query) so we just strip
  // the current space — the editor only loads pages of the active space —
  // and hand the result to `PageHeaderMenu`.
  const availableSpaces = useSpaceStore((s) => s.availableSpaces)
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const moveTargets = availableSpaces.filter((s) => s.id !== currentSpaceId)

  // `move_blocks_to_space`, not `set_property(space)`: it
  // previews the properties the target defines differently and asks before
  // dropping them (`useSpaceMove`).
  const spaceMove = useSpaceMove()
  const { requestMove } = spaceMove
  const handleMoveToSpace = async (targetSpaceId: string) => {
    setKebabOpen(false)
    // The confirmation returns focus to what held it when it opened; the
    // menu row is gone by then, so hand it to the kebab now.
    kebab.current?.focus()
    const target = availableSpaces.find((s) => s.id === targetSpaceId)
    const targetName = target?.name ?? ''
    const originSpaceId = useSpaceStore.getState().currentSpaceId
    const onMoved = (_count: number, refs: OpRef[]) => {
      announcePagesMovedOut([pageId], originSpaceId)
      // Do NOT `pageStore.getState().load()` here. `load()`
      // scopes its fetch to `useSpaceStore.getState().currentSpaceId`,
      // which is still the OLD space right after this `await` — the
      // backend's membership check now rejects the (page, old-space)
      // pair, so the reload throws and surfaces a spurious "Failed to
      // load blocks" error toast while leaving the stale, now-foreign
      // view on screen. Reloading this store is meaningless anyway:
      // the page no longer belongs to the space it is scoped to.
      // Close it in every tab instead, as a delete does: the page is no
      // longer valid in the current view.
      // (Switching the app's active space to follow the page was
      // considered and rejected — `setCurrentSpace` drives
      // `createPerSpaceSlice`'s cross-store reconcile, which flushes
      // and restores the TARGET space's own last-active tab/view, not
      // necessarily this page, so "following" would not reliably land
      // back on the moved page anyway.)
      useTabsStore.getState().removePages([pageId])
      offerMoveBack(t('space.movedToast', { space: targetName }), refs)
    }
    const onFailed = (err: unknown) => {
      logger.error('PageHeader', 'Failed to move page to space', { pageId, targetSpaceId }, err)
      notify.error(spaceMoveFailureMessage(err, t('space.moveFailed')))
    }
    await requestMove({ ids: [pageId], targetSpaceId, targetName, onMoved, onFailed })
  }

  // The palette is gone by then, so nothing here hands the focus to the kebab first.
  const onPageAction = useEffectEvent((e: Event) => {
    const { action, spaceId } = (e as CustomEvent<{ action: PageAction; spaceId: string }>).detail
    const run: Record<PageAction, () => void> = {
      rename: () => {
        // A title with a link in it is no field, and becomes one with the focus.
        const field = titleRow?.querySelector<HTMLElement>('h1 [role="textbox"]')
        if (field) focusEndOf(field)
      },
      'add-alias': handleKebabAddAlias,
      'add-tag': handleKebabAddTag,
      properties: handleKebabOpenProperties,
      'set-icon': () => setIconPickerOpen(true),
      outline: handleKebabOpenOutline,
      'fold-headings': () => handleFoldHeadings?.(true),
      'unfold-headings': () => handleFoldHeadings?.(false),
      history: handleKebabOpenHistory,
      'copy-app-link': () => void handleCopyAppLink(),
      'save-markdown': () => void handleSaveMarkdownFile(),
      print: () => void handlePrint(),
      move: () => void handleMoveToSpace(spaceId),
      delete: () => requestDelete(pageId, title),
    }
    run[action]()
  })
  useEffect(() => {
    const listener = (e: Event): void => onPageAction(e)
    window.addEventListener(PAGE_ACTION_EVENT, listener)
    return () => window.removeEventListener(PAGE_ACTION_EVENT, listener)
  }, [])

  // The user edits the title's DOM directly, so with nothing typed it is put back to the title.
  useEffect(() => {
    if (typedTitle === null && titleRef.current && titleRef.current.textContent !== title) {
      titleRef.current.textContent = title
    }
  }, [title, typedTitle])

  // The title is asked for again where it was typed, unless the user has gone on since.
  useEffect(() => {
    if (typedTitle?.refused === 'entered' && titleRef.current && focusIsFree()) {
      focusEndOf(titleRef.current)
    }
  }, [typedTitle])

  const typeTitle = useCallback(
    (text: string) => {
      const beingSaved = typedTitle?.refused
        ? typedTitle.savedTitle
        : typedTitle && cleanPath(typedTitle.text)
      const typed: TitleDraft = {
        pageId,
        spaceId: useSpaceStore.getState().currentSpaceId,
        renderedTitle: typedTitle?.renderedTitle ?? title,
        savedTitle: unsavedTitleRef.current?.savedTitle ?? beingSaved ?? title,
        text,
      }
      unsavedTitleRef.current = typed
      setDraft(typed)
    },
    [pageId, title, typedTitle],
  )

  const handleTitleInput = useCallback(
    (e: React.InputEvent<HTMLDivElement>) => {
      typeTitle(e.currentTarget.textContent ?? '')
    },
    [typeTitle],
  )

  // Saves the typed title to the page it was typed for, then drops it, so an
  // empty or unchanged one gives way to the page's title. One that could not be
  // saved stays in the field while its page is shown. Resolves to whether none had to stay.
  const saveTitle = useCallback(
    async (by: 'entered' | 'left'): Promise<boolean> => {
      const save = async (typed: TitleDraft): Promise<boolean> => {
        const newTitle = cleanPath(typed.text)
        let kept: TitleDraft | null = null
        try {
          if (!newTitle || newTitle === typed.savedTitle) return true
          const done = await savePageTitle(typed.pageId, typed.savedTitle, newTitle, typed.spaceId)
          notify.success(t('pageHeader.pageRenamed'))
          void renameNested(done)
          return true
        } catch (err) {
          logger.error('PageHeader', 'Failed to rename page', { pageId: typed.pageId }, err)
          const refused: TitleDraft = { ...typed, renderedTitle: typed.text, refused: by }
          notifyRenameFailure(err, t, () => void save(refused))
          kept = refused
          return false
        } finally {
          setDraft((shown) => (shown === typed ? kept : shown))
        }
      }
      const typed = unsavedTitleRef.current
      unsavedTitleRef.current = null
      return typed === null || (await save(typed))
    },
    [t],
  )

  // A page change or an unmount (Ctrl+Tab, a space switch, Back) blurs nothing,
  // and neither does the end of the app.
  useEffect(() => {
    const save = () => void saveTitle('left')
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('pagehide', save)
      save()
      setDraft((shown) => (shown?.refused ? null : shown))
    }
  }, [pageId, saveTitle])

  const enteredRef = useRef(false)
  const handleTitleBlur = useCallback(() => {
    if (!enteredRef.current) {
      void saveTitle('left')
      return
    }
    // Whoever goes on writing does not wait for the save.
    const typeAhead = startTypeAhead()
    typeAhead.handOver()
    void saveTitle('entered').then(async (saved) => {
      if (!saved || !focusIsFree() || !(await onWriteInText?.())) typeAhead.drop()
    })
  }, [saveTitle, onWriteInText])

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    // oxlint-disable-next-line typescript/no-deprecated -- WebKit fires compositionend before the confirming Enter, whose keydown is marked only by keyCode 229
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    // A title is plain text: the webview would show it bold, which no save keeps.
    if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u'].includes(chordKey(e).toLowerCase()))
      e.preventDefault()
    const plainKey = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
    const down = e.key === 'ArrowDown' && plainKey && onWriteInText !== undefined
    if (e.key === 'Enter' || (down && onLastLine(e.currentTarget))) {
      e.preventDefault()
      // The one that could not be saved, once more.
      if (typedTitle?.refused) unsavedTitleRef.current = typedTitle
      enteredRef.current = true
      e.currentTarget.blur()
      enteredRef.current = false
    } else if (e.key === 'Escape') {
      e.preventDefault()
      unsavedTitleRef.current = null
      setDraft(null)
      e.currentTarget.blur()
    }
  }

  // --- Tag badges ---
  const {
    allTags,
    appliedTagIds,
    inheritedTagIds,
    handleAddTag,
    handleRemoveTag,
    handleCreateTag,
  } = useBlockTags(pageId)

  // Direct chips first, then inherited (derived) chips flagged so
  // the section can render them distinctly. A directly-applied tag never
  // also appears as inherited (the hook dedupes; direct wins).
  const appliedTags = [
    ...allTags.filter((t_) => appliedTagIds.has(t_.id)),
    ...allTags
      .filter((t_) => inheritedTagIds.has(t_.id))
      .map((t_) => Object.assign({}, t_, { inherited: true })),
  ]
  const availableTags = allTags
    .filter((t_) => !appliedTagIds.has(t_.id))
    // Unicode-aware fold.
    .filter((t_) => matchesSearchFolded(t_.name, tagQuery))

  const handleTagAdd = useCallback(
    async (tagId: string) => {
      await handleAddTag(tagId)
      setTagQuery('')
      setShowTagPicker(false)
    },
    [handleAddTag],
  )

  const handleTagCreate = useCallback(async () => {
    const name = tagQuery.trim()
    if (!name) return
    await handleCreateTag(name)
    setTagQuery('')
    setShowTagPicker(false)
  }, [tagQuery, handleCreateTag])

  const pageActions = (
    <PageActions place={actionsPlace} menuOpen={kebabOpen}>
      <PageBookmarkButton pageId={pageId} />
      <PageHeaderMenu
        canRedo={canRedo}
        kebabOpen={kebabOpen}
        isTagPage={isTagPage}
        isTemplate={isTemplate}
        isJournalTemplate={isJournalTemplate}
        onUndo={handlePageUndo}
        onRedo={handlePageRedo}
        onOpenHistory={handleKebabOpenHistory}
        onOpenOutline={handleKebabOpenOutline}
        onFindInPage={onPhone ? handleKebabFindInPage : undefined}
        onFoldHeadings={handleFoldHeadings}
        foot={<PageLength />}
        onShowInGraph={handleKebabShowInGraph}
        hasIcon={hasIcon}
        onSetIcon={handleKebabSetIcon}
        onRemoveIcon={handleKebabRemoveIcon}
        onKebabOpenChange={handleKebabOpenChange}
        align={actionsInBar ? 'start' : 'end'}
        onClosed={() => holdActions(false)}
        onAddAlias={handleKebabAddAlias}
        onAddTag={handleKebabAddTag}
        onOpenProperties={handleKebabOpenProperties}
        onToggleTemplate={() => void handleToggleTemplate()}
        onToggleJournalTemplate={() => void handleToggleJournalTemplate()}
        isCanvas={canvasView !== undefined}
        onToggleCanvas={handleToggleCanvas}
        onExport={() => void handleExport()}
        onSaveMarkdownFile={() => void handleSaveMarkdownFile()}
        // Android gives text to another app; printing there is out of scope.
        {...(isAndroid()
          ? { onShare: () => void handleShare() }
          : { onPrint: () => void handlePrint() })}
        onCopyAppLink={() => void handleCopyAppLink()}
        onEditSource={handleEditSource}
        editMode={editMode}
        onEditModeChange={actionsInBar ? handleMenuEditModeChange : undefined}
        editModeBlocked={editModeBlocked}
        canvasView={actionsInBar ? menuCanvasView : undefined}
        kebabRef={kebab}
        onDeleteRequest={handleRequestDelete}
        onOpenInNewTab={handleOpenInNewTab}
        isSpaceBlock={isSpaceBlock}
        moveTargets={moveTargets}
        onMoveToSpace={(targetSpaceId) => void handleMoveToSpace(targetSpaceId)}
      />
    </PageActions>
  )

  return (
    <>
      <PageBar pageId={pageId} name={editableTitle} titleShown={actionsPlace.titleShown}>
        {actionsInBar && pageActions}
      </PageBar>
      <ViewHeader>
        {/* As wide as `.page-editor`, so the title and its actions line up with the column, or
            the canvas, below the outlet. */}
        <div
          className={cn('page-header outline-column space-y-2', widthOver(canvasView))}
          data-folds-headings={handleFoldHeadings !== undefined}
        >
          <Breadcrumb
            items={breadcrumbItems}
            endsAtParent
            ariaLabel={t('pageHeader.breadcrumbLabel')}
            // Its own padding would start the path right of the title.
            className="-ml-2"
          />

          {/* Title row: the title, the Blocks | Page switch, the star and
              the page-actions kebab, which holds every other page action.
              On a phone the title alone: `PageBar` has the star and the
              kebab, and the kebab the switch. A title that does not fit on
              one line beside the controls takes the whole row, and they
              stand together under it, at the right. */}
          <div ref={setTitleRow} className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-0 flex-auto gap-2">
              <PageTitleIcon
                pageId={pageId}
                pickerOpen={iconPickerOpen}
                onPickerOpenChange={setIconPickerOpen}
              />
              <PageTitleEditor
                title={typedTitle?.renderedTitle ?? title}
                editableTitle={editableTitle}
                invalid={typedTitle?.refused !== undefined}
                titleRef={titleRef}
                onInput={handleTitleInput}
                onBlur={handleTitleBlur}
                onKeyDown={handleTitleKeyDown}
              />
            </div>
            {!onPhone && (
              <div data-slot="title-actions" className="ml-auto flex items-center gap-2">
                {onEditModeChange && (
                  <EditModeSwitch
                    mode={editMode ?? 'blocks'}
                    onChange={onEditModeChange}
                    blocked={editModeBlocked}
                    canvas={canvasView}
                  />
                )}
                {actionsInBar ? <PageActionsRoom /> : pageActions}
              </div>
            )}
          </div>

          {/* Aliases */}
          <PageAliasSection
            aliases={aliases}
            editingAliases={editingAliases}
            aliasInput={aliasInput}
            aliasRefusal={aliasRefusal}
            onAliasInputChange={setAliasInput}
            onAddAlias={handleAddAlias}
            onRemoveAlias={handleRemoveAlias}
            onStartEditing={startEditingAliases}
            onStopEditing={stopEditingAliases}
            onCancelEditing={cancelEditingAliases}
            returnFocusRef={kebab}
          />

          {/* Tag badges row, ending in the Properties chip (#7155 R13) */}
          {(appliedTags.length + propertyCount > 0 ||
            template !== null ||
            showTagPicker ||
            forceTagSection) && (
            <PageTagSection
              template={template}
              appliedTags={appliedTags}
              availableTags={availableTags}
              allTags={allTags}
              tagQuery={tagQuery}
              showTagPicker={showTagPicker}
              onTagQueryChange={setTagQuery}
              onTagPickerChange={setShowTagPicker}
              onAddTag={(tagId) => void handleTagAdd(tagId)}
              onRemoveTag={(tagId) => void handleRemoveTag(tagId)}
              onCreateTag={() => void handleTagCreate()}
              propertyCount={propertyCount}
              onOpenProperties={() => setPropertiesOpen(true)}
              returnFocusRef={kebab}
            />
          )}

          <PageFieldChips
            pageId={pageId}
            tags={appliedTags.filter((tag) => !tag.inherited)}
            allTags={allTags}
            onOpenProperties={() => setPropertiesOpen(true)}
          />

          {/* Wrapped in FeatureErrorBoundary so a custom property editor
              throwing on a malformed value doesn't blank the page header
              (UX Tier 3). */}
          <FeatureErrorBoundary name="PagePropertyTable">
            <PagePropertyTable
              pageId={pageId}
              open={propertiesOpen}
              onOpenChange={setPropertiesOpen}
              returnFocusRef={kebab}
            />
          </FeatureErrorBoundary>
        </div>
      </ViewHeader>

      <ConfirmDialog {...deleteConfirmDialogProps} />

      <SpaceMoveConfirmDialog
        confirmation={spaceMove.confirmation}
        onConfirm={spaceMove.confirm}
        onDismiss={spaceMove.dismiss}
      />

      <PageOutline
        open={outlineOpen}
        onOpenChange={setOutlineOpen}
        onCloseAutoFocus={focusKebabOnOutlineClose}
      />
    </>
  )
}
