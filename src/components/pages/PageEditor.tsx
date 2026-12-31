/**
 * PageEditor — page-level wrapper around BlockTree.
 *
 * Provides editable title, back navigation, and a `t('action.addBlock')` button.
 * Loads children of the given pageId via BlockTree's parentId prop.
 */

import type React from 'react'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DonePanel } from '@/components/agenda/DonePanel'
import { DuePanel } from '@/components/agenda/DuePanel'
import { LinkedReferences } from '@/components/backlinks/LinkedReferences'
import { OutgoingLinks } from '@/components/backlinks/OutgoingLinks'
import { UnlinkedReferences } from '@/components/backlinks/UnlinkedReferences'
import { BlockRefPeek } from '@/components/BlockRefPeek'
import { CanvasSlot } from '@/components/canvas/CanvasSlot'
import { useCanvasChoice } from '@/components/canvas/useCanvasChoice'
import { useCanvasToggle } from '@/components/canvas/useCanvasToggle'
import { FeatureErrorBoundary } from '@/components/common/FeatureErrorBoundary'
import { AddBlockButton } from '@/components/editor/AddBlockButton'
import { BlockTree } from '@/components/editor/BlockTree'
import { PageLoadGate } from '@/components/editor/PageLoadGate'
import { WriteBelow } from '@/components/editor/WriteBelow'
import { LinkPreviewTooltip } from '@/components/LinkPreviewTooltip'
import { PageHeader } from '@/components/pages/PageHeader'
import { PageMetadataBar } from '@/components/pages/PageMetadataBar'
import { PageSourceEditor } from '@/components/pages/PageSourceEditor'
import { PagesTreeSection } from '@/components/pages/PagesTreeSection'
import { ReferencingSections } from '@/components/pages/ReferencingSections'
import { TaggedItemsSection } from '@/components/pages/TaggedItemsSection'
import { TagNotesSection } from '@/components/pages/TagNotesSection'
import { TagPageLink } from '@/components/pages/TagPageLink'
import { TagPropertiesSection } from '@/components/pages/TagPropertiesSection'
import { useCaretOnReturn } from '@/components/pages/useCaretOnReturn'
import { SectionGroupHeader } from '@/components/ui/section-group-header'
import { Separator } from '@/components/ui/separator'
import { ModeSwap } from '@/editor/page-mode/ModeSwap'
import {
  drawnRows,
  holdScroll,
  placeOf,
  type ScrollPlace,
  placeToKeep,
  scrollPlace,
} from '@/editor/page-mode/page-mode-switch'
import { PageModeSlot } from '@/editor/page-mode/PageModeSlot'
import { useIsShown, usePageMode } from '@/editor/page-mode/use-page-mode'
import { startTypeAhead } from '@/editor/type-ahead'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { isDateFormattedPage } from '@/lib/date-utils'
import { parseEmbedToken } from '@/lib/embed-token'
import { logger } from '@/lib/logger'
import { tagOfPageTitle } from '@/lib/name-tokens'
import { notify } from '@/lib/notify'
import { cn } from '@/lib/utils'
import { isOverlayOpen } from '@/stores/back-handlers'
import { useBlockStore } from '@/stores/blocks'
import { addBlockAtEnd } from '@/stores/empty-block-cleanup'
import { useNavigationStore } from '@/stores/navigation'
import {
  PageBlockStoreProvider,
  usePageBlockStore,
  usePageBlockStoreApi,
} from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

export interface PageEditorProps {
  pageId: string
  title: string
  onNavigateToPage?: NavigateToPageFn | undefined
}

export function PageEditor({
  pageId,
  title,
  onNavigateToPage,
}: PageEditorProps): React.ReactElement {
  return (
    <PageBlockStoreProvider pageId={pageId}>
      <PageEditorInner pageId={pageId} title={title} onNavigateToPage={onNavigateToPage} />
    </PageBlockStoreProvider>
  )
}

/** As long as `startTypeAhead` keeps what is typed on the way into the text. */
const TEXT_WAIT_MS = 5000

/** Whether `el` is what has the focus while nothing on the page does. */
const nothingFocused = (el: EventTarget | null): boolean =>
  el === null || el === document.body || el === document.getElementById('main-content')

/**
 * What puts the caret into the page's text, at the start of the first block on the screen, and says
 * whether it did: at once, or when a page that still opens shows its text. Undefined where the page
 * shows no text to write in.
 */
function useWriteInText(
  pageId: string,
  /** `null` until it is known. */
  isTagPage: boolean | null,
  canvasShown: boolean,
  pageModeOffered: boolean,
  { wanted, editorRef: pageModeRef }: Pick<ReturnType<typeof usePageMode>, 'wanted' | 'editorRef'>,
  handleAddBlock: () => Promise<void>,
): (() => boolean | Promise<boolean>) | undefined {
  const pageStore = usePageBlockStoreApi()
  const setFocused = useBlockStore((s) => s.setFocused)
  const hasText = isTagPage === null ? null : pageModeOffered && !canvasShown
  /** Whether the caret went in, `null` while the text is still to come. */
  const enter = (): boolean | null => {
    if (hasText !== true) return hasText
    const { loading, loadFailed, blocks: loaded, seeding } = pageStore.getState()
    // Past an embed, as the arrows go from block to block: it would fold into its source.
    const embeds = new Set(loaded.filter((b) => parseEmbedToken(b.content ?? '')).map((b) => b.id))
    const place = scrollPlace((id) => id === null || !embeds.has(id)) ?? scrollPlace()
    const first = place?.blockId ?? undefined
    if (first === undefined) {
      if (loading) return null
      if (loadFailed) return false
      // No block on the screen is not an empty page: it can be scrolled past its text, or not drawn.
      if (loaded.length > 0) return drawnRows().length === 0 ? null : false
    }
    if (wanted) return pageModeRef.current?.writeAt?.(first) === true ? true : null
    if (first === undefined) {
      // The blank line an empty page gets may be on its way.
      void Promise.resolve(seeding).then((seeded) =>
        seeded ? setFocused(seeded, 'start') : handleAddBlock(),
      )
    } else setFocused(first, 'start')
    return true
  }
  const shown = useRef<{ pageId: string; enter: typeof enter } | null>(null)
  useLayoutEffect(() => {
    shown.current = { pageId, enter }
    return () => {
      shown.current = null
    }
  })
  const waiting = useRef<Promise<boolean> | null>(null)

  const writeInText = useCallback((): boolean | Promise<boolean> => {
    const wroteNow = shown.current?.enter() ?? null
    if (wroteNow !== null) return wroteNow
    const asked = Date.now()
    const later = async (): Promise<boolean> => {
      while (Date.now() - asked < TEXT_WAIT_MS) {
        await new Promise(requestAnimationFrame)
        const page = shown.current
        if (page?.pageId !== pageId || !nothingFocused(document.activeElement)) return false
        const wrote = page.enter()
        if (wrote !== null) return wrote
      }
      return false
    }
    // A second Enter meanwhile makes no second line on an empty page.
    waiting.current ??= later().finally(() => (waiting.current = null))
    return waiting.current
  }, [pageId])

  // Enter while nothing has the focus, as on a page just opened from the keyboard.
  const mayHaveText = hasText !== false
  useEffect(() => {
    if (!mayHaveText) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented) return
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
      if (!nothingFocused(e.target) || isOverlayOpen()) return
      // The selection cursor's row opens on it (`useBlockTreeKeyboardShortcuts`).
      if (useBlockStore.getState().selectionFocusId !== null) return
      // The block opens a frame later, and the first letters can come sooner.
      const typeAhead = startTypeAhead()
      typeAhead.handOver()
      const wrote = writeInText()
      if (wrote !== false) e.preventDefault()
      void Promise.resolve(wrote).then((did) => {
        if (!did) typeAhead.drop()
      })
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [mayHaveText, writeInText])

  return mayHaveText ? writeInText : undefined
}

function PageEditorInner({ pageId, title, onNavigateToPage }: PageEditorProps): React.ReactElement {
  const { t } = useTranslation()
  const blocks = usePageBlockStore((s) => s.blocks)
  const blocksById = usePageBlockStore((s) => s.blocksById)
  const setFocused = useBlockStore((s) => s.setFocused)
  const pageStore = usePageBlockStoreApi()
  // Page mode: the page as one document in place of the block tree.
  const pageMode = usePageMode(pageId)
  // A canvas page opens as a canvas, unless this visit chose its outline.
  const canvas = useCanvasChoice(pageId, pageMode)

  // Scroll to and focus a specific block when navigating via a link
  const selectedBlockId = useNavigationStore((s) => s.selectedBlockId)
  const clearSelection = useNavigationStore((s) => s.clearSelection)

  // The block currently being revealed by BlockTree's async reveal
  // effect (expand collapsed ancestors / raise the mount cap), so the
  // `onRevealSettled` callback below can tell a SETTLED report for the
  // CURRENT navigation from a stale one for a target `selectedBlockId` has
  // already moved past. `null` means no reveal is in flight.
  const pendingRevealBlockIdRef = useRef<string | null>(null)

  // The re-arm token handed to BlockTree. Bumped every
  // time the slow path below registers a pending reveal, because BlockTree's
  // reveal effect keys on `focusedBlockId` and `setFocused(selectedBlockId)`
  // is a NO-OP when that block is already focused (navigating back to the
  // block you just came from, a second click on the same backlink, a reveal
  // re-registered after an unrelated re-render). Nothing in that effect's
  // deps would change, so it would never re-run, never report, and the
  // navigation would hang forever: no scroll, no notice, selection never
  // cleared. The old bounded poll at least always terminated; replacing a
  // wrong bound with an unbounded wait would have been a worse trade.
  const [revealNonce, setRevealNonce] = useState(0)

  // The block the tree is zoomed into lives on the tab's page entry,
  // so the navigation history records each zoom as a step and a restored or
  // reopened tab opens zoomed. Read for this page only: navigating away
  // changes `pageId` in place, and the references panel must not stay
  // pointed at the block zoomed on the page just left. A held zoom on a block
  // the page does not have (deleted since; Forward, a reopened tab, a restart)
  // counts as none, left on the entry rather than cleared while blocks load.
  const heldZoomId = useTabsStore((s) => {
    const top = selectPageStack(s).at(-1)
    return top?.pageId === pageId ? (top.zoomedBlockId ?? null) : null
  })
  const zoomedBlockId = heldZoomId !== null && blocksById.has(heldZoomId) ? heldZoomId : null
  const setZoomedBlockId = useCallback(
    (blockId: string | null) => {
      useTabsStore.getState().setZoom(pageId, blockId)
    },
    [pageId],
  )
  // Page mode's reference count opens block mode zoomed on its block;
  // the tree reads this as it mounts and reports the zoom back.
  const [zoomOnMount, setZoomOnMount] = useState<string | null>(null)
  const handleZoomChange = useCallback(() => {
    setZoomOnMount(null)
  }, [])

  // BlockTree reports the two DECIDABLE end states of a reveal it just ran
  // for `blockId`: `found: true` once the row is actually mounted, `found:
  // false` once BlockTree has determined it cannot reveal the target at all
  // (outside the active zoom pane — see BlockTree.tsx's reveal effect). Ignores a
  // callback for any id other than the one currently pending — a stale report for
  // a target `selectedBlockId` has since moved past (or that already resolved)
  // must not scroll to, or error about, the wrong block.
  const handleRevealSettled = useCallback(
    (blockId: string, found: boolean): void => {
      if (pendingRevealBlockIdRef.current !== blockId) return
      if (found) {
        const el = document.querySelector(`[data-block-id="${blockId}"]`)
        // BlockTree reports on its own state (the row
        // is in `mountedVisible`), which is one step ahead of the DOM in the
        // cases where they can disagree at all. A missing element here is
        // therefore NOT-YET-SETTLED, not "not found": consuming the pending
        // reveal would clear the one-shot navigation intent with no scroll
        // and no notice — the exact silent no-op the pending reveal exists to
        // prevent. Leave the reveal pending instead: the layout
        // effect below re-runs on the next commit and takes its fast path the
        // moment the row appears, and BlockTree re-reports on every further
        // change of its own reveal state.
        if (!el) return
        pendingRevealBlockIdRef.current = null
        el.scrollIntoView({ block: 'center' })
        clearSelection()
        return
      }
      // The reveal is not merely slow — BlockTree has confirmed it cannot
      // show this block at all — so tell the user instead of silently
      // dropping the navigation intent.
      pendingRevealBlockIdRef.current = null
      notify.error(t('error.blockNotFound'))
      clearSelection()
    },
    [clearSelection, t],
  )

  // useLayoutEffect fires synchronously after DOM commit but before paint,
  // eliminating the visible scroll jump that occurred with useEffect + rAF.
  //
  // The target row can be hidden under a collapsed ancestor or sit
  // past BlockTree's mount cap, so it may not exist in the DOM on the first
  // commit even though `target` (the store row) is truthy. BlockTree reveals
  // such a target asynchronously (expanding collapsed ancestors / raising the
  // mount cap), so an unconditional `clearSelection()` here would burn the
  // one-shot navigation intent before the reveal could land — no scroll, no
  // highlight, no message, indistinguishable from a broken link.
  //
  // The slow path has no frame-count bound, which would be a guess at how
  // many frames a reveal SHOULD take and could report `error.blockNotFound`
  // for a target one frame short of mounting. It only registers `selectedBlockId`
  // as the pending reveal and waits for BlockTree's `onRevealSettled` callback
  // above, which reports the real end state — found or not — the moment BlockTree itself
  // determines it, however many renders that takes.
  useLayoutEffect(() => {
    if (!selectedBlockId || blocks.length === 0) return
    // Page mode puts the cursor on the block itself.
    if (pageMode.wanted) return
    // A canvas goes to its card itself (`CanvasView`), and leaves a block it does not draw for the
    // outline. Until the marker is read the page may be a canvas.
    if (!canvas.markerRead || canvas.wanted) return
    const target = blocksById.get(selectedBlockId)
    if (!target) return
    setFocused(selectedBlockId)

    // Fast path: the row is already mounted,
    // so scroll/clear synchronously before paint — no round-trip, no
    // flash, and nothing for `onRevealSettled` to do.
    const immediateEl = document.querySelector(`[data-block-id="${selectedBlockId}"]`)
    if (immediateEl) {
      // Not smooth, here and in `handleRevealSettled`: the focused row's own `nearest` scroll
      // (`useScrollIntoViewOnFocus`) lands a frame later and cuts a smooth one short, leaving the
      // block on the fold.
      immediateEl.scrollIntoView({ block: 'center' })
      clearSelection()
      return
    }

    // Slow path — the row isn't mounted yet (collapsed ancestor / past the
    // mount cap). Hand off to BlockTree's reveal effect; `handleRevealSettled`
    // finishes the job once it reports back. The nonce bump is what
    // GUARANTEES a report: `setFocused` above may have changed nothing (the
    // target is already the focused block), and BlockTree's reveal effect
    // only re-runs — and only then reports — when one of its deps changes.
    pendingRevealBlockIdRef.current = selectedBlockId
    // oxlint-disable-next-line react/set-state-in-effect -- bumps a nonce so BlockTree's reveal effect re-runs and reports `onRevealSettled` for a row that is not mounted yet; see #4407
    setRevealNonce((n) => n + 1)

    return () => {
      // `selectedBlockId` changed (or the component unmounted) before the
      // reveal settled — a report for the OLD id must not act.
      if (pendingRevealBlockIdRef.current === selectedBlockId) {
        pendingRevealBlockIdRef.current = null
      }
    }
  }, [
    selectedBlockId,
    blocks,
    blocksById,
    setFocused,
    clearSelection,
    pageMode.wanted,
    canvas.markerRead,
    canvas.wanted,
  ])

  // A tag holds the blocks tagged with it, never children of its own,
  // so its page has no block tree of its own; its notes are the blocks of its
  // paired page (`TagNotesSection`). `isTagPage` is null until
  // `get_block` answers for THIS page, and every editing affordance below stays
  // off while it is: the auto-create effect must not race ahead and seed a
  // block the backend rejects.
  const [pageBlockType, setPageBlockType] = useState<{ pageId: string; isTag: boolean } | null>(
    null,
  )
  const isTagPage = pageBlockType?.pageId === pageId ? pageBlockType.isTag : null
  useEffect(() => {
    let active = true
    const settle = (isTag: boolean): void => {
      if (active) setPageBlockType({ pageId, isTag })
    }
    commands
      .getBlock(pageId)
      .then(unwrap)
      .then(
        (block) => {
          settle(block.block_type === 'tag')
        },
        (err: unknown) => {
          logger.warn('PageEditor', 'Failed to read page block type', { pageId }, err)
          settle(false)
        },
      )
    return () => {
      active = false
    }
  }, [pageId])

  // Source mode ("Edit as Markdown") swaps the block tree for the
  // page's markdown buffer. This component stays mounted across navigation, so
  // a page change ends source mode here: coming back to the page must show its
  // blocks, with the unsaved buffer kept in the editor's draft.
  const [sourcePageId, setSourcePageId] = useState<string | null>(null)
  const [renderedPageId, setRenderedPageId] = useState(pageId)
  if (renderedPageId !== pageId) {
    setRenderedPageId(pageId)
    setSourcePageId(null)
  }
  const sourceMode = sourcePageId === pageId && isTagPage === false
  const { afterFlush, editorRef: pageModeRef } = pageMode
  const isShown = useIsShown(pageId)
  // Where the page was when source mode opened: the buffer opens there, and closing it goes back.
  const [sourceFrom, setSourceFrom] = useState<{ place: ScrollPlace | null; top: number }>({
    place: null,
    top: 0,
  })
  const handleEditSource = useCallback(() => {
    const caretIn =
      pageModeRef.current?.cursor()?.blockId ?? useBlockStore.getState().focusedBlockId
    const top = document.getElementById('main-content')?.scrollTop ?? 0
    // At its top a page shows its title, and the buffer what comes before the blocks.
    const place = (caretIn && placeOf(caretIn)) || placeToKeep()
    // Page mode's unsaved text first, or the buffer would load without it.
    afterFlush(() => {
      if (!isShown()) return
      setFocused(null)
      setSourceFrom({ place, top })
      setSourcePageId(pageId)
    })
  }, [pageId, isShown, setFocused, afterFlush, pageModeRef])
  const pageModeOffered = isTagPage === false && !sourceMode
  const canvasShown = pageModeOffered && canvas.wanted
  useCaretOnReturn(pageId, ![sourceMode, pageMode.wanted, canvasShown].some(Boolean), (blockId) =>
    blocksById.has(blockId),
  )
  const toggleCanvas = useCanvasToggle(pageId, title, pageModeOffered, afterFlush)
  // A card's *Open in Blocks view* and *+N nested*: Blocks for this visit, then the outline goes to
  // the block.
  const { leave } = canvas
  const openInOutline = useCallback(
    (blockId: string) => {
      // As the canvas goes, which with a card being edited is once that is saved: while it is
      // shown it would spend the target itself.
      leave('blocks', () => useNavigationStore.getState().setSelectedBlockId(blockId))
    },
    [leave],
  )
  // Back to the kebab source mode was opened from, rather than `body`. The
  // header remounts first: a save may have changed the page's properties,
  // aliases and tags, which it reads once per mount.
  const kebabRef = useRef<HTMLButtonElement>(null)
  const [sourceClosed, setSourceClosed] = useState(0)
  const focusKebab = useRef(false)
  const handleCloseSource = useCallback(() => {
    focusKebab.current = true
    setSourcePageId(null)
    setSourceClosed((closed) => closed + 1)
  }, [])
  useEffect(() => {
    if (!focusKebab.current) return
    focusKebab.current = false
    kebabRef.current?.focus({ preventScroll: true })
  }, [sourceClosed])
  const backToPlace = useEffectEvent(() => holdScroll(sourceFrom.place, sourceFrom.top))
  const heldAfter = useRef(0)
  useEffect(() => {
    if (sourceClosed === heldAfter.current) return undefined
    heldAfter.current = sourceClosed
    return backToPlace()
  }, [sourceClosed, pageId])
  // The buffer's link to page mode, which opens on the store, so that is read again first. The
  // header is read again too, and the caret goes to the block it opened at: nothing else takes the focus.
  const { changeMode } = pageMode
  const handleSwitchToPage = useCallback(() => {
    void pageStore
      .getState()
      .load()
      .finally(() => {
        if (!isShown()) return
        setSourcePageId(null)
        setSourceClosed((closed) => closed + 1)
        const read = pageStore.getState()
        const blockId = sourceFrom.place?.blockId
        setFocused(blockId && read.blocksById.has(blockId) ? blockId : (read.blocks[0]?.id ?? null))
        changeMode('page')
      })
  }, [pageStore, isShown, changeMode, setFocused, sourceFrom])

  // Clear undo state for the previous page when navigating away or unmounting
  useEffect(
    () => () => {
      useUndoStore.getState().clearPage(pageId)
    },
    [pageId],
  )

  const handleAddBlock = useCallback(async () => {
    if (await addBlockAtEnd(pageStore.getState(), pageId)) return
    // No blocks yet — create a first block under this page.
    // createBelow needs an afterBlockId, so for the empty case we call
    // createBlock from the Tauri API directly. A load in flight, which can
    // predate the create, reads again once it has answered.
    const release = pageStore.getState().holdLoads()
    try {
      const spaceId = useSpaceStore.getState().currentSpaceId
      if (spaceId == null) throw new Error('No active space; cannot create block')
      const { createBlock } = await import('@/lib/ipc-helpers')
      const result = await createBlock({
        blockType: 'content',
        content: '',
        parentId: pageId,
        spaceId,
      })
      // Splice the returned row into the local store
      // instead of re-fetching the full page. The backend response
      // already carries the canonical BlockRow, so the second
      // `list_blocks` IPC was pure waste.
      pageStore.getState().appendBlock(result)
      setFocused(result.id)
    } catch {
      notify.error(t('error.createBlockFailed'))
    } finally {
      release()
    }
  }, [setFocused, pageId, t, pageStore])

  const onWriteInText = useWriteInText(
    pageId,
    isTagPage,
    canvasShown,
    pageModeOffered,
    pageMode,
    handleAddBlock,
  )

  // ── Click on page background whitespace closes active editor ──
  const handleBackgroundMouseDown = useCallback((e: React.PointerEvent) => {
    if (e.target !== e.currentTarget) return
    const { focusedBlockId } = useBlockStore.getState()
    if (!focusedBlockId) return
    // If the editor is focused, blur it (triggers normal save-and-close via EditableBlock.handleBlur)
    const editor = document.querySelector('.ProseMirror')
    if (editor?.contains(document.activeElement)) {
      ;(document.activeElement as HTMLElement)?.blur()
    } else {
      // Editor is mounted but already unfocused — force close
      useBlockStore.getState().setFocused(null)
    }
  }, [])

  // ── Link preview tooltip — covers all blocks (static + editor) ──
  // The same container element doubles as the host for the
  // in-page-find matcher. Registered via the find store so the toolbar
  // (mounted at App level) knows which subtree to walk; unregistering
  // on unmount auto-closes the toolbar when the user navigates away.
  const setFindContainer = useInPageFindStore((s) => s.setContainer)
  const [pageContainerEl, setPageContainerEl] = useState<HTMLDivElement | null>(null)
  const pageRef = useCallback(
    (node: HTMLDivElement | null) => {
      setPageContainerEl(node)
      setFindContainer(node)
    },
    [setFindContainer],
  )

  return (
    <div
      ref={pageRef}
      // `w-full`: the auto margins turn off the flex stretch, so a short page would shrink.
      className={cn(
        'page-editor outline-column flex flex-col gap-3 min-w-0 w-full',
        // A canvas takes the width and the height the view has left.
        canvasShown ? 'min-h-0 flex-1' : 'max-w-reading mx-auto',
      )}
      onPointerDown={handleBackgroundMouseDown}
    >
      {/* Header: back button + editable title + tag badges */}
      <PageHeader
        key={sourceClosed}
        pageId={pageId}
        title={title}
        onEditSource={isTagPage === false && !sourceMode ? handleEditSource : undefined}
        kebabRef={kebabRef}
        isTagPage={isTagPage === true}
        editMode={pageModeOffered ? pageMode.mode : 'blocks'}
        onEditModeChange={pageModeOffered ? canvas.leave : undefined}
        editModeBlocked={pageMode.blocked}
        canvasView={canvas.option}
        sourceShown={sourceMode}
        onToggleCanvas={toggleCanvas}
        onWriteInText={onWriteInText}
      />

      {isTagPage === false && tagOfPageTitle(title) !== null && <TagPageLink pageTitle={title} />}

      {isTagPage === true && (
        <FeatureErrorBoundary name="TagNotesSection">
          <TagNotesSection tagId={pageId} tagName={title} onNavigateToPage={onNavigateToPage} />
        </FeatureErrorBoundary>
      )}

      {isTagPage === true && (
        <div data-slot="below-notes" className="contents">
          <FeatureErrorBoundary name="TaggedItemsSection">
            <TaggedItemsSection
              tagId={pageId}
              tagName={title}
              onNavigateToPage={onNavigateToPage}
            />
          </FeatureErrorBoundary>
          <FeatureErrorBoundary name="TagPropertiesSection">
            <TagPropertiesSection tagId={pageId} />
          </FeatureErrorBoundary>
        </div>
      )}

      {sourceMode ? (
        <PageSourceEditor
          pageId={pageId}
          openAt={sourceFrom.place}
          onClose={handleCloseSource}
          onSwitchToPage={handleSwitchToPage}
          pageModeBlocked={pageMode.blocked}
        />
      ) : (
        <PageLoadGate>
          {canvasShown ? (
            <CanvasSlot
              pageId={pageId}
              pageTitle={title}
              editorRef={pageMode.editorRef}
              openInOutline={openInOutline}
              onNavigateToPage={onNavigateToPage}
            />
          ) : (
            isTagPage !== true && (
              <ModeSwap
                pageId={pageId}
                pageMode={pageMode.wanted}
                page={
                  <>
                    <PageModeSlot
                      pageId={pageId}
                      ready={isTagPage === false}
                      onBlocked={pageMode.onBlocked}
                      editorRef={pageMode.editorRef}
                      opening={pageMode.opening}
                      onNavigateToPage={onNavigateToPage}
                      onEditSource={handleEditSource}
                      onOpenReferences={(blockId) => {
                        setZoomOnMount(blockId)
                        pageMode.changeMode('blocks')
                      }}
                    />
                    <WriteBelow onWrite={() => pageMode.editorRef.current?.writeAtEnd?.()} />
                  </>
                }
                blocks={
                  // The page's own gap between the tree's parts and the Add block button.
                  <div className="flex flex-col gap-3">
                    {/* Block tree — loads children of pageId. */}
                    <BlockTree
                      parentId={pageId}
                      // Not before the marker is read: opening a canvas page writes nothing.
                      autoCreateFirstBlock={isTagPage === false && canvas.markerRead}
                      onNavigateToPage={onNavigateToPage}
                      onRevealSettled={handleRevealSettled}
                      revealNonce={revealNonce}
                      onZoomChange={handleZoomChange}
                      zoomOnMount={zoomOnMount}
                      heldZoom={{ zoomedBlockId, setZoomedBlockId }}
                    />

                    {/* Add block button — directly beneath the last block */}
                    <WriteBelow
                      onWrite={zoomedBlockId === null ? () => void handleAddBlock() : null}
                    >
                      <AddBlockButton onClick={() => void handleAddBlock()} />
                    </WriteBelow>
                  </div>
                }
              />
            )
          )}
        </PageLoadGate>
      )}

      {/* Below a canvas there is nothing: it takes the height the view has left.
          Find reads the page's own text, which none of this is. */}
      {!canvasShown && (
        <div data-slot="below-notes" data-find-skip className="contents">
          <PageOutlineFooter
            pageId={pageId}
            pageTitle={title}
            referencesTargetId={zoomedBlockId ?? pageId}
            onNavigateToPage={onNavigateToPage}
          />
        </div>
      )}

      {/* Link preview tooltip — covers all external links in the page */}
      <LinkPreviewTooltip container={pageContainerEl} />

      {/* Block-reference peek (#4551) — one delegated host for every
          `((ULID))` chip on the page. The same container covers the editor
          body, the linked-references list and the unlinked list, so a chip
          anywhere below is served without a per-chip listener. */}
      <BlockRefPeek container={pageContainerEl} />
    </div>
  )
}

/** What follows a page's outline: its date panels, child pages, references and metadata line. */
function PageOutlineFooter({
  pageId,
  pageTitle,
  referencesTargetId,
  onNavigateToPage,
}: Pick<PageEditorProps, 'pageId' | 'onNavigateToPage'> & {
  pageTitle: string
  /** The page, or the block its tree is zoomed into. */
  referencesTargetId: string
}): React.ReactElement {
  const { t } = useTranslation()
  const blocks = usePageBlockStore((s) => s.blocks)
  const loadFailed = usePageBlockStore((s) => s.loadFailed)
  return (
    <>
      {/* Due/Done panels — shown on date-formatted pages (mirrors DaySection daily view) */}
      {isDateFormattedPage(pageTitle) && (
        <>
          <div id="journal-due-panel">
            <DuePanel date={pageTitle} onNavigateToPage={onNavigateToPage} excludePageId={pageId} />
          </div>
          <div id="journal-done-panel">
            <DonePanel
              date={pageTitle}
              onNavigateToPage={onNavigateToPage}
              excludePageId={pageId}
            />
          </div>
        </>
      )}

      {/* Pages inside — child pages of this page (Bug 2).
          Sits ABOVE LinkedReferences so the navigation affordance for
          descendant pages lives next to the editor body, not buried under
          the references stack. The section hides itself entirely when
          there are zero descendants; its own FeatureErrorBoundary keeps a
          page-tree crash from cascading into the references panels. */}
      <FeatureErrorBoundary name="PagesTreeSection">
        <PagesTreeSection
          pageId={pageId}
          pageTitle={pageTitle}
          onNavigateToPage={onNavigateToPage ?? (() => {})}
        />
      </FeatureErrorBoundary>

      {/* The page's references, after a rule that ends its own content: what holds
          it under a property, incoming links, incoming mentions (collapsed), outgoing links (collapsed, #6749).
          Each section hides itself while it has nothing to show, and the rule and
          the label show only beside a section (`group-has-[section]`). Each sits
          in its own FeatureErrorBoundary, so a malformed-ref crash in one parser
          blanks neither the host page nor the others (UX Tier 3). */}
      <div className="page-references group/refs flex flex-col gap-1">
        <div className="hidden flex-col gap-3 pt-4 pb-1 group-has-[section]/refs:flex">
          <Separator />
          <SectionGroupHeader asChild className="p-0">
            <h2>{t('references.panelLabel')}</h2>
          </SectionGroupHeader>
        </div>
        <FeatureErrorBoundary name="ReferencingSections">
          <ReferencingSections pageId={pageId} onNavigateToPage={onNavigateToPage} />
        </FeatureErrorBoundary>
        <FeatureErrorBoundary name="LinkedReferences">
          <LinkedReferences targetId={referencesTargetId} onNavigateToPage={onNavigateToPage} />
        </FeatureErrorBoundary>
        <FeatureErrorBoundary name="UnlinkedReferences">
          <UnlinkedReferences
            pageId={pageId}
            pageTitle={pageTitle}
            onNavigateToPage={onNavigateToPage}
          />
        </FeatureErrorBoundary>
        <FeatureErrorBoundary name="OutgoingLinks">
          <OutgoingLinks
            pageId={pageId}
            pageTitle={pageTitle}
            onNavigateToPage={onNavigateToPage}
          />
        </FeatureErrorBoundary>
      </div>

      {/* Word count, block count, created date: the page's last line. */}
      {!loadFailed && <PageMetadataBar blocks={blocks} pageId={pageId} />}
    </>
  )
}
