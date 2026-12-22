/**
 * PageHeader — editable page title + tag badge row.
 *
 * Rendered at the top of PageEditor. Contains the contentEditable title
 * and a tag badge row with an inline tag picker popover.
 */

import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FeatureErrorBoundary } from '@/components/common/FeatureErrorBoundary'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { EmojiPickerDialog } from '@/components/EmojiPicker'
import { ViewHeader } from '@/components/layout/ViewHeader'
import { EditModeSwitch, type EditModeSwitchProps } from '@/components/pages/EditModeSwitch'
import { PageAliasSection } from '@/components/pages/PageAliasSection'
import { PageHeaderMenu } from '@/components/pages/PageHeaderMenu'
import { PageOutline } from '@/components/pages/PageOutline'
import { PagePropertyTable } from '@/components/pages/PagePropertyTable'
import { PageQuickActions } from '@/components/pages/PageQuickActions'
import { PageTagSection } from '@/components/pages/PageTagSection'
import { PageTitleEditor } from '@/components/pages/PageTitleEditor'
import { SpaceMoveConfirmDialog } from '@/components/pages/SpaceMoveConfirmDialog'
import { Breadcrumb, type BreadcrumbCrumb } from '@/components/ui/breadcrumb'
import { useEditModeShortcut } from '@/editor/page-mode/use-page-mode'
import { useBlockTags } from '@/hooks/useBlockTags'
import { useEmojiRecents } from '@/hooks/useEmojiRecents'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePageAliases } from '@/hooks/usePageAliases'
import { usePageDeleteAction } from '@/hooks/usePageDeleteAction'
import { usePageProperties } from '@/hooks/usePageProperties'
import { usePageTemplateMeta } from '@/hooks/usePageTemplateMeta'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { spaceMoveFailureMessage, useSpaceMove } from '@/hooks/useSpaceMove'
import { refreshAfterUndoRedo } from '@/hooks/useUndoShortcuts'
import { unwrap, validationCode } from '@/lib/app-error'
import { saveBlob } from '@/lib/attachment-utils'
import { commands } from '@/lib/bindings'
import { isListedPropertyKey } from '@/lib/block-utils'
import { writeText } from '@/lib/clipboard'
import { nameToFlatSegment, pageMarkdownForCopy } from '@/lib/export-graph'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { spliceEmojiIntoText } from '@/lib/insert-emoji-at-caret'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { isAndroid } from '@/lib/platform'
import type { EditMode } from '@/lib/preferences'
import { ValidationCode } from '@/lib/search-query/validation-codes'
import { useNavigationStore } from '@/stores/navigation'
import { announcePagesMovedOut } from '@/stores/page-move'
import { renamePage, renameTagPagePartner } from '@/stores/page-rename'
import { showPageInGraph } from '@/stores/show-page-in-graph'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface PageHeaderProps {
  pageId: string
  title: string
  /** Opens source mode; the kebab offers "Edit as Markdown" only with it. */
  onEditSource?: (() => void) | undefined
  /** The page-actions kebab, so focus can return to it. */
  kebabRef?: React.RefObject<HTMLButtonElement | null> | undefined
  /**
   * The page's editing mode; the Blocks | Page switch (on a phone, a *Page actions* item, so the
   * header fits one row) and its shortcut need `onEditModeChange`.
   */
  editMode?: EditMode | undefined
  onEditModeChange?: ((mode: EditMode) => void) | undefined
  /** Why page mode is not offered for this page. */
  editModeBlocked?: string | null | undefined
  /** A canvas page's Canvas option of the switch (#7214). */
  canvasView?: EditModeSwitchProps['canvas']
  /** Turns the page into a canvas or back; the menu's Canvas row is hidden without it. */
  onToggleCanvas?: (() => void) | undefined
}

/**
 * The message for each refusal of a rename that is the user's to resolve: a
 * title clash, a tag name holding whitespace, a page
 * renamed across a tag's path and a tag whose page cannot follow.
 */
const RENAME_REFUSALS: Partial<Record<ValidationCode, string>> = {
  [ValidationCode.DuplicatePageTitle]: 'pageHeader.renameDuplicateTitle',
  [ValidationCode.TagNameWhitespace]: 'tags.nameHasWhitespace',
  [ValidationCode.ReservedTagPageTitle]: 'tags.pageTitleReserved',
  [ValidationCode.TagPageTitleTaken]: 'tags.pageTitleTaken',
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
}

export function PageHeader({
  pageId,
  title,
  onEditSource,
  kebabRef,
  editMode,
  onEditModeChange,
  editModeBlocked,
  canvasView,
  onToggleCanvas,
}: PageHeaderProps) {
  const { t } = useTranslation()
  const ownKebabRef = useRef<HTMLButtonElement>(null)
  const kebab = kebabRef ?? ownKebabRef
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const onPhone = isTouch && phoneLayout
  useEditModeShortcut(editMode ?? 'blocks', onEditModeChange, canvasView)

  // --- Page-delete flow (Part A) ---
  // `usePageDeleteAction` owns the confirm dialog + success-toast-with-
  // Undo wiring; the kebab "Delete page" item routes through
  // `requestDelete()`.
  const { requestDelete, confirmDialogProps: deleteConfirmDialogProps } = usePageDeleteAction()

  // --- Breadcrumb navigation for namespaced pages ---
  const navigateToNamespace = useCallback(() => {
    useNavigationStore.getState().setView('pages')
  }, [])

  const breadcrumbItems = useMemo<BreadcrumbCrumb[]>(() => {
    if (!title.includes('/')) return []
    const segments = title.split('/')
    return segments.map((segment, i) => {
      const isLast = i === segments.length - 1
      const crumb: BreadcrumbCrumb = {
        id: `${i}-${segment}`,
        label: segment,
      }
      if (!isLast) crumb.onSelect = () => navigateToNamespace()
      return crumb
    })
  }, [title, navigateToNamespace])

  // --- Title editing ---
  const titleRef = useRef<HTMLDivElement>(null)
  // The typed title shown until its save answers. It names its page because this header stays
  // mounted across a page change.
  const [draft, setDraft] = useState<TitleDraft | null>(null)
  /** The typed title no save has taken yet. */
  const unsavedTitleRef = useRef<TitleDraft | null>(null)
  const typedTitle = draft?.pageId === pageId ? draft : null
  const editableTitle = typedTitle?.text ?? title
  // Caret offset (JS string index) within the title's plain text, captured
  // while the title is focused so the emoji picker can splice at the caret
  // even after focus moves to the dialog. Falls back to end-of-text.
  const titleCaretRef = useRef<number | null>(null)
  const emojiPickedRef = useRef(false)
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const { push: pushEmojiRecent } = useEmojiRecents()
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
  const [propertiesOpen, setPropertiesOpen] = useState(false)
  const propertyCount = (usePageProperties(pageId).data ?? []).filter((p) =>
    isListedPropertyKey(p.key),
  ).length

  // --- Page-level undo/redo ---
  const canRedo = useUndoStore((state) => {
    const pageState = state.pages.get(pageId)
    return pageState != null && pageState.redoStack.length > 0
  })

  const createUndoRedoHandler = useCallback(
    (action: 'undo' | 'redo') => () => {
      setKebabOpen(false)
      const successKey = action === 'undo' ? 'pageHeader.undone' : 'pageHeader.redone'
      const errorKey = action === 'undo' ? 'pageHeader.undoFailed' : 'pageHeader.redoFailed'
      const undoStore = useUndoStore.getState()
      // Capture the active space HERE, in the click's own tick,
      // rather than letting `renamePage` read it after the undo IPC,
      // `load()` and `getBlock` have all awaited. A space switch during that
      // window would otherwise label this page's rename with the space the
      // user just moved TO. See `@/stores/page-rename`.
      const spaceId = useSpaceStore.getState().currentSpaceId
      undoStore[action](pageId)
        .then(async (result) => {
          if (result) {
            notify(t(successKey), { duration: 1500 })
            await refreshAfterUndoRedo(pageId, spaceId)
          }
        })
        .catch((err: unknown) => {
          logger.error('PageHeader', 'Undo/redo operation failed', { pageId }, err)
          notify.error(t(errorKey))
        })
    },
    [pageId, t],
  )

  const handlePageUndo = createUndoRedoHandler('undo')
  const handlePageRedo = createUndoRedoHandler('redo')

  // --- Template metadata (extracted to `usePageTemplateMeta`) ---
  // The hook loads the three property-derived bits the kebab menu needs
  // and owns the template-toggle handlers; `closeKebab` is the
  // post-action hook used to dismiss the menu after a toggle resolves.
  const closeKebab = useCallback(() => setKebabOpen(false), [])
  const {
    isTemplate,
    isJournalTemplate,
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
    handleAddAlias,
    handleRemoveAlias,
  } = usePageAliases(pageId, t)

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

  const handlePrint = useCallback(() => {
    setKebabOpen(false)
    // On macOS Tauri replaces `window.print` with a command call, whose promise can reject.
    Promise.resolve(window.print() as unknown).catch((err: unknown) => {
      logger.warn('PageHeader', 'print failed', { pageId }, err)
      notify.error(t('pageHeader.printFailed'))
    })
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
        void copyPageMarkdownToClipboard()
      } else if (matchesShortcutBinding(e, 'showPageInGraph')) {
        e.preventDefault()
        showPageInGraph()
      }
    }
    document.addEventListener('keydown', handlePageShortcut)
    return () => {
      document.removeEventListener('keydown', handlePageShortcut)
    }
  }, [copyPageMarkdownToClipboard])

  // The kebab "Delete page" item calls this. `usePageDeleteAction` opens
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
    setForceTagSection(true)
    setKebabOpen(false)
  }, [])

  const handleKebabOpenProperties = useCallback(() => {
    setPropertiesOpen(true)
    setKebabOpen(false)
  }, [])

  const handleKebabOpenOutline = useCallback(() => {
    setOutlineOpen(true)
    setKebabOpen(false)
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

  const handleKebabInsertEmoji = () => {
    // A dismissed picker hands focus back to what held it; the menu row is gone by then.
    kebab.current?.focus()
    setEmojiPickerOpen(true)
    setKebabOpen(false)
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

  // A phone's menu offers the canvas of a canvas page shown as its outline.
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
    const onMoved = () => {
      announcePagesMovedOut([pageId], originSpaceId)
      notify.success(t('space.movedToast', { space: targetName }))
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
    }
    const onFailed = (err: unknown) => {
      logger.error('PageHeader', 'Failed to move page to space', { pageId, targetSpaceId }, err)
      notify.error(spaceMoveFailureMessage(err, t('space.moveFailed')))
    }
    await requestMove({ ids: [pageId], targetSpaceId, targetName, onMoved, onFailed })
  }

  // The user edits the title's DOM directly, so with nothing typed it is put back to the title.
  useEffect(() => {
    if (typedTitle === null && titleRef.current && titleRef.current.textContent !== title) {
      titleRef.current.textContent = title
    }
  }, [title, typedTitle])

  // Read the caret offset within the title contentEditable as a plain-text
  // index. In edit mode the title is a single text node, so the collapsed
  // selection's `startOffset` is the JS string index; returns null when the
  // selection is outside the title or unavailable.
  const readTitleCaret = useCallback((): number | null => {
    const el = titleRef.current
    if (!el) return null
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return null
    const range = sel.getRangeAt(0)
    if (!el.contains(range.startContainer)) return null
    return range.startOffset
  }, [])

  // Only overwrite the stored caret when a live offset is readable — on blur
  // the selection is gone (`readTitleCaret` → null) and we must keep the last
  // in-edit caret so a subsequent emoji insert lands where the user left off.
  const captureTitleCaret = useCallback(() => {
    const caret = readTitleCaret()
    if (caret !== null) titleCaretRef.current = caret
  }, [readTitleCaret])

  const typeTitle = useCallback(
    (text: string) => {
      const typed: TitleDraft = {
        pageId,
        spaceId: useSpaceStore.getState().currentSpaceId,
        renderedTitle: typedTitle?.renderedTitle ?? title,
        savedTitle: unsavedTitleRef.current?.savedTitle ?? typedTitle?.text.trim() ?? title,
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
      captureTitleCaret()
    },
    [typeTitle, captureTitleCaret],
  )

  const handleTitleKeyUp = useCallback(() => {
    captureTitleCaret()
  }, [captureTitleCaret])

  // Saves the typed title to the page it was typed for, then drops it, so an
  // empty, unchanged or refused one gives way to the page's title.
  const saveTitle = useCallback(async (): Promise<void> => {
    const typed = unsavedTitleRef.current
    if (typed === null) return
    unsavedTitleRef.current = null
    const newTitle = typed.text.trim()
    const recorded = holdUndo(typed.pageId)
    try {
      if (!newTitle || newTitle === typed.savedTitle) return
      // Thread the rename's op ref(s) so Ctrl+Z is ref-addressed.
      const resp = unwrap(await commands.editBlock(typed.pageId, newTitle, null))
      useUndoStore.getState().onNewAction(typed.pageId, resp.op_refs)
      // One fan-out to every store that holds a title copy (tabs +
      // recents + resolve); see `@/stores/page-rename`.
      renamePage(typed.pageId, newTitle, typed.spaceId)
      // A second op ref is the tag or page renamed with it.
      if (resp.op_refs.length > 1) {
        void renameTagPagePartner(resp.block_type, typed.savedTitle, newTitle, typed.spaceId)
      }
      notify.success(t('pageHeader.pageRenamed'))
    } catch (err) {
      logger.error('PageHeader', 'Failed to rename page', { pageId: typed.pageId }, err)
      // The refusals that are the user's to resolve are named.
      const code = validationCode(err)
      notify.error(t((code && RENAME_REFUSALS[code]) ?? 'pageHeader.renameFailed'))
    } finally {
      setDraft((shown) => (shown === typed ? null : shown))
      recorded()
    }
  }, [t])

  // A page change or an unmount (Ctrl+Tab, a space switch, Back) blurs nothing.
  useEffect(() => () => void saveTitle(), [pageId, saveTitle])

  const handleTitleBlur = useCallback(() => {
    captureTitleCaret()
    void saveTitle()
  }, [saveTitle, captureTitleCaret])

  // Insert a picked emoji into the title at the last-known caret (or append)
  // and persist immediately — the title contentEditable has already blurred
  // (the picker button stole focus), so there is no blur to save on.
  const handleTitleEmojiSelect = useCallback(
    (char: string) => {
      pushEmojiRecent(char)
      const caret = titleCaretRef.current
      const { value, caret: nextCaret } = spliceEmojiIntoText(
        editableTitle,
        char,
        caret ?? editableTitle.length,
        caret ?? editableTitle.length,
      )
      typeTitle(value)
      titleCaretRef.current = nextCaret
      if (titleRef.current) titleRef.current.textContent = value
      emojiPickedRef.current = true
      void saveTitle()
    },
    [editableTitle, typeTitle, saveTitle, pushEmojiRecent],
  )

  // Typing goes on behind the picked emoji.
  const focusTitleAfterPick = () => {
    const el = titleRef.current
    if (!emojiPickedRef.current || !el) return
    emojiPickedRef.current = false
    el.focus()
    window.getSelection()?.collapse(el.firstChild, titleCaretRef.current ?? 0)
  }

  const handleTitleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // oxlint-disable-next-line typescript/no-deprecated -- WebKit fires compositionend before the confirming Enter, whose keydown is marked only by keyCode 229
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      ;(e.target as HTMLElement).blur()
    }
  }, [])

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

  return (
    <>
      <ViewHeader>
        {/* Capped and centred like `.page-editor`, so the title and its
            actions line up with the column below the outlet. */}
        <div className="page-header outline-column space-y-2 max-w-reading mx-auto">
          {/* Title row: the title, the Blocks | Page switch, the star and
              the page-actions kebab, which holds every other page action
              (on a phone the switch too, so the row fits one line). If the
              title is wider than the row, the controls wrap right-aligned
              below it; the title keeps its minimum width (`PageTitleEditor`). */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <PageTitleEditor
              title={typedTitle?.renderedTitle ?? title}
              editableTitle={editableTitle}
              titleRef={titleRef}
              onInput={handleTitleInput}
              onBlur={handleTitleBlur}
              onKeyDown={handleTitleKeyDown}
              onKeyUp={handleTitleKeyUp}
            />
            {onEditModeChange && !onPhone && (
              <EditModeSwitch
                mode={editMode ?? 'blocks'}
                onChange={onEditModeChange}
                blocked={editModeBlocked}
                canvas={canvasView}
              />
            )}
            <PageQuickActions
              pageId={pageId}
              title={title}
              variant="header"
              showDelete={false}
              onDeleteRequest={handleRequestDelete}
            />
            <PageHeaderMenu
              canRedo={canRedo}
              kebabOpen={kebabOpen}
              isTemplate={isTemplate}
              isJournalTemplate={isJournalTemplate}
              onUndo={handlePageUndo}
              onRedo={handlePageRedo}
              onOpenHistory={handleKebabOpenHistory}
              onOpenOutline={handleKebabOpenOutline}
              onShowInGraph={handleKebabShowInGraph}
              onInsertEmoji={handleKebabInsertEmoji}
              onKebabOpenChange={setKebabOpen}
              onAddAlias={handleKebabAddAlias}
              onAddTag={handleKebabAddTag}
              onOpenProperties={handleKebabOpenProperties}
              onToggleTemplate={() => void handleToggleTemplate()}
              onToggleJournalTemplate={() => void handleToggleJournalTemplate()}
              isCanvas={canvasView !== undefined}
              onToggleCanvas={handleToggleCanvas}
              onExport={() => void handleExport()}
              onSaveMarkdownFile={() => void handleSaveMarkdownFile()}
              // Not on Android: printing there is out of scope.
              onPrint={isAndroid() ? undefined : handlePrint}
              onCopyAppLink={() => void handleCopyAppLink()}
              onEditSource={handleEditSource}
              editMode={editMode}
              onEditModeChange={onPhone ? handleMenuEditModeChange : undefined}
              editModeBlocked={editModeBlocked}
              canvasView={onPhone ? menuCanvasView : undefined}
              kebabRef={kebab}
              onDeleteRequest={handleRequestDelete}
              onOpenInNewTab={handleOpenInNewTab}
              isSpaceBlock={isSpaceBlock}
              moveTargets={moveTargets}
              onMoveToSpace={(targetSpaceId) => void handleMoveToSpace(targetSpaceId)}
            />
          </div>

          {/* Breadcrumb for namespaced page titles. Consumes the
              shared `Breadcrumb` primitive — chevron separators, no
              `touch-target` per-crumb (the primitive handles 44 px hit-area
              on touch via `coarse:py-2`). */}
          {breadcrumbItems.length > 0 && (
            <Breadcrumb
              items={breadcrumbItems}
              ariaLabel={t('pageHeader.breadcrumbLabel')}
              className="mt-1"
            />
          )}

          {/* Aliases */}
          <PageAliasSection
            aliases={aliases}
            editingAliases={editingAliases}
            aliasInput={aliasInput}
            onAliasInputChange={setAliasInput}
            onAddAlias={handleAddAlias}
            onRemoveAlias={handleRemoveAlias}
            onStartEditing={startEditingAliases}
            onStopEditing={stopEditingAliases}
          />

          {/* Tag badges row, ending in the Properties chip (#7155 R13) */}
          {(appliedTags.length > 0 || propertyCount > 0 || showTagPicker || forceTagSection) && (
            <PageTagSection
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
            />
          )}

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

      {/* #286 — page-title emoji picker. The title contentEditable blurs
          (saving any pending edit) before the picker opens, so this inserts
          the chosen emoji at the last-known title caret and persists. Shared
          dialog primitive (#319). */}
      <EmojiPickerDialog
        open={emojiPickerOpen}
        onOpenChange={setEmojiPickerOpen}
        onSelect={handleTitleEmojiSelect}
        onClosed={focusTitleAfterPick}
      />
    </>
  )
}
