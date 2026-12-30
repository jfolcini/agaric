/**
 * CanvasView — a page drawn as a canvas: its top-level blocks as cards on a surface that
 * pans and zooms, where they are selected, moved, resized, connected, styled (`SelectionToolbar`),
 * deleted and their text edited, and their connectors selected, styled (`ConnectorToolbar`),
 * labelled (`EdgeLabels`) and deleted. It replaces the page's `BlockTree`, as page mode does, and
 * owns the one roving editor that moves between its cards (`useCardEditor`).
 */

import { SquarePlus, StickyNote } from 'lucide-react'
import type React from 'react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'

import { cardElementId, type CardResolvers, CardView } from '@/components/canvas/CardView'
import { ConnectDots } from '@/components/canvas/ConnectDots'
import { ConnectorToolbar } from '@/components/canvas/ConnectorToolbar'
import { ConnectPreview } from '@/components/canvas/ConnectPreview'
import { EdgeLabels } from '@/components/canvas/EdgeLabel'
import { EdgesLayer } from '@/components/canvas/EdgesLayer'
import { tabToCard } from '@/components/canvas/engine/reading-order'
import { nestedCounts } from '@/components/canvas/engine/scene'
import { DRAG_THRESHOLD } from '@/components/canvas/engine/sessions'
import { CanvasStore, type EdgeEnds } from '@/components/canvas/engine/store'
import { useCanvasController } from '@/components/canvas/engine/useCanvasController'
import { inCardEditor, useCanvasGestures } from '@/components/canvas/engine/useCanvasGestures'
import { ResizeHandles } from '@/components/canvas/ResizeHandles'
import {
  focusToolbar,
  opensMenu,
  SelectionToolbar,
  type ToolbarHandle,
} from '@/components/canvas/SelectionToolbar'
import { useCanvasAnnouncer } from '@/components/canvas/useCanvasAnnouncer'
import { useCanvasData } from '@/components/canvas/useCanvasData'
import { type OpenEditorRef, useCardEditor } from '@/components/canvas/useCardEditor'
import { EmptyState } from '@/components/common/EmptyState'
import { EditorSurfaceContext } from '@/components/editor/editor-surface-context'
import { EmojiPickerDialog } from '@/components/EmojiPicker'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { ZoomControls } from '@/components/rendering/ZoomControls'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { insertEmoji } from '@/editor/insert-emoji'
import { focusIsFree } from '@/hooks/useFocusOnClose'
import { useIsTouch } from '@/hooks/useIsTouch'
import { delegatedLinkClickProps, useOpenLinkInNewTab } from '@/hooks/useOpenInBackgroundTab'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { BACK_PRIORITY_ZOOM, registerBackHandler } from '@/lib/back-chain'
import type { NavigateToPageFn } from '@/lib/block-events'
import { unresolvedBlockLabel, unresolvedTagLabel } from '@/lib/block-title'
import { getShortcutKeys, isEditableTarget, matchesShortcutBinding } from '@/lib/keyboard-config'
import { cn } from '@/lib/utils'
import { useNavigationStore } from '@/stores/navigation'
import { usePageBlockStore } from '@/stores/page-blocks'

export interface CanvasViewProps {
  pageId: string
  pageTitle: string
  /** Holds the open card editor, so a switch to another view of the page saves it first. */
  editorRef?: OpenEditorRef | undefined
  /** The card menu's *Open in Blocks view*: the page's outline for this visit, at block `id`. */
  openInOutline?: ((id: string) => void) | undefined
  /** Open the page a link in a card goes to, at the block it names. */
  onNavigateToPage?: NavigateToPageFn | undefined
}

function useCardResolvers(): CardResolvers {
  const { resolveBlockTitle, resolveTagName, resolveBlockStatus, resolveTagStatus } =
    useRichContentCallbacks()
  return useMemo(
    () => ({
      title: (id) => resolveBlockTitle(id) ?? unresolvedBlockLabel(id),
      tagName: (id) => resolveTagName(id) ?? unresolvedTagLabel(id),
      status: resolveBlockStatus,
      tagStatus: resolveTagStatus,
    }),
    [resolveBlockTitle, resolveTagName, resolveBlockStatus, resolveTagStatus],
  )
}

/** The background's dots; the controller spaces them and keeps them on the grid (`DOT_PITCH`). */
const GRID_DOTS =
  'bg-[radial-gradient(circle,color-mix(in_oklch,var(--muted-foreground)_35%,transparent)_1.2px,transparent_1.3px)]'

interface CanvasSurfaceProps extends CanvasViewProps {
  store: CanvasStore
}

/** The card selected alone, or null. */
function useOnlySelected(store: CanvasStore): string | null {
  const subscribe = useCallback(
    (notify: () => void) => store.subscribe('selection', notify),
    [store],
  )
  return useSyncExternalStore(subscribe, () =>
    store.selection.size === 1 ? (store.selection.values().next().value ?? null) : null,
  )
}

function CanvasSurface({
  store,
  pageId,
  pageTitle,
  editorRef,
  openInOutline,
  onNavigateToPage,
}: CanvasSurfaceProps) {
  const { t } = useTranslation()
  const touch = useIsTouch()
  // A touch phone views the canvas: its cards are edited in the outline.
  const viewOnly = usePhoneLayout() && touch
  const controller = useCanvasController(store, pageId, viewOnly)
  const cardEditor = useCardEditor(store, controller, editorRef, onNavigateToPage)
  const openLinkInNewTab = useOpenLinkInNewTab(cardEditor.navigateTo)
  const middlePress = useRef({ x: 0, y: 0 })
  const linkClickProps = useMemo(() => {
    if (!openLinkInNewTab) return {}
    const props = delegatedLinkClickProps(openLinkInNewTab)
    return {
      ...props,
      onMouseDownCapture: (e: React.MouseEvent) => {
        middlePress.current = { x: e.clientX, y: e.clientY }
      },
      // A pan that starts on a link ends on it too, and d3-zoom swallows only a `click`.
      onAuxClick: (e: React.MouseEvent) => {
        const { x, y } = middlePress.current
        if (Math.hypot(e.clientX - x, e.clientY - y) <= DRAG_THRESHOLD) props.onAuxClick?.(e)
      },
    }
  }, [openLinkInNewTab])
  const resolve = useCardResolvers()
  const announcer = useCanvasAnnouncer(store, resolve)
  const [labelling, setLabelling] = useState<EdgeEnds | null>(null)
  const [pickingEmoji, setPickingEmoji] = useState(false)
  const toolbarRef = useRef<ToolbarHandle>(null)
  const gestures = useCanvasGestures(
    store,
    pageId,
    controller,
    cardEditor,
    announcer,
    setLabelling,
    (caret, at) => toolbarRef.current?.openMenu(caret, at),
    viewOnly,
  )
  const subscribe = useCallback((notify: () => void) => store.subscribe('order', notify), [store])
  const order = useSyncExternalStore(subscribe, () => store.order)
  const subscribeSelection = useCallback(
    (notify: () => void) => store.subscribe('selection', notify),
    [store],
  )
  const active = useOnlySelected(store)
  const blocks = usePageBlockStore((s) => s.blocks)
  const nested = useMemo(() => nestedCounts(pageId, blocks), [pageId, blocks])
  const label = t('canvas.label', { title: pageTitle })

  // A navigation's target (`selectedBlockId`: a search result, a backlink, a link) is selected and
  // centred once it is a card here, and then spent, as the outline spends it. Until then it waits,
  // `order` running this again as cards arrive: a block not read yet may arrive as a card, and one
  // nested under a card is the outline's to show. The user picking cards first ends the wait.
  // After the opening fit, before the paint.
  const target = useNavigationStore((s) => s.selectedBlockId)
  const { centre, viewportRef } = controller
  useLayoutEffect(() => {
    if (target === null) return undefined
    const spend = (): void => useNavigationStore.getState().clearSelection()
    if (!order.includes(target)) return store.subscribe('selection', spend)
    announcer.select([target])
    centre(target)
    // The keys act on the card at once, as the outline's editor opens in its block.
    viewportRef.current?.focus({ preventScroll: true })
    spend()
    return undefined
  }, [target, order, store, announcer, centre, viewportRef])

  // Android's Back ends the selection, and the edit of a card, before it leaves the page.
  const hasSelection = useSyncExternalStore(
    subscribeSelection,
    () => store.selection.size > 0 || store.selectedEdge !== null,
  )
  useEffect(() => {
    if (!hasSelection) return
    return registerBackHandler(() => {
      viewportRef.current?.focus({ preventScroll: true })
      announcer.select([])
      return true
    }, BACK_PRIORITY_ZOOM)
  }, [hasSelection, announcer, viewportRef])

  // Opening a page leaves the focus on the body, on what scrolls the page or in the palette that
  // opened it, on its way out: the canvas takes its keys from there. A focus the user put
  // elsewhere, as on the header's switch, stays. No frame
  // shows until a key is pressed: `focusVisible: false` would keep it off after that too.
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const at = document.activeElement
    if (viewport === null || at === viewport) return
    if (!focusIsFree() && at?.contains(viewport) !== true) return
    viewport.toggleAttribute('data-just-opened', true)
    viewport.focus({ preventScroll: true })
  }, [viewportRef])

  /** Tab and Alt+F10 move the keyboard on: to the next card, or into the selection's toolbar. */
  const steers = (e: React.KeyboardEvent<HTMLDivElement>): boolean =>
    // Only from the viewport itself: Tab on a link in a card is the browser's.
    (e.target === e.currentTarget &&
      tabToCard(e, store, (id) => {
        announcer.select([id])
        controller.reveal(id)
      })) ||
    (matchesShortcutBinding(e, 'canvasFocusToolbar') && focusToolbar(e.currentTarget.parentElement))
  return (
    // On a phone held sideways its buttons just clear the bottom bar.
    <div className="relative min-h-52 flex-1">
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the canvas is an application widget: it takes the zoom and pan keys itself */}
      <div
        ref={controller.viewportRef}
        role="application"
        aria-roledescription={t('canvas.roleDescription')}
        aria-label={label}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the same widget: its keys act only while it has focus
        tabIndex={0}
        // The focus stays here, where the keys are heard; a screen reader follows the card. The
        // announcement says it again, for WebKit, which follows an active descendant unevenly.
        aria-activedescendant={active === null ? undefined : cardElementId(active)}
        // `overflow-clip`, not `hidden`: a hidden box can still be scrolled by `focus()` or
        // `scrollIntoView`, which would move the world behind the camera's back. `peer`: the
        // toolbar hides while it moves (`SelectionToolbar`).
        className={cn(
          'peer absolute inset-0 touch-none overflow-clip rounded-lg border border-border bg-background select-none focus-ring-visible data-on-connector:cursor-pointer data-pan:cursor-grab',
          // A closed hand while the camera or a card is moved, over whatever lies under it.
          'data-grabbing:cursor-grabbing data-grabbing:**:cursor-grabbing!',
          // A selected card or connector shows where the keys act: the frame is for when none is.
          'data-just-opened:outline-none! has-[[data-selected]]:outline-none!',
          // Zoomed far out the dots would run together.
          !controller.far && GRID_DOTS,
        )}
        data-overflow-clip="intentional"
        data-testid="canvas-viewport"
        {...linkClickProps}
        onPointerDown={gestures.onPointerDown}
        onPointerMove={gestures.onPointerMove}
        onPointerUp={gestures.onPointerUp}
        onPointerCancel={gestures.onPointerCancel}
        onLostPointerCapture={gestures.onLostPointerCapture}
        // A drag that starts on a link or an image moves the card, not a copy of what was grabbed.
        onDragStart={(e) => e.preventDefault()}
        onDoubleClick={gestures.onDoubleClick}
        onContextMenu={gestures.onContextMenu}
        onKeyDown={(e) => {
          // Not for a Ctrl held to zoom with the wheel.
          if (!e.ctrlKey && !e.metaKey) e.currentTarget.removeAttribute('data-just-opened')
          // A key pressed in a dialog a card opened bubbles here through React, though not
          // through the DOM, and a key typed into a field is that field's.
          if (!e.currentTarget.contains(e.target as Node) || isEditableTarget(e.target)) return
          // So is one pressed on a control of the open editor: an image's resize handle.
          if (inCardEditor(e.target)) return
          // A connector has no menu, but the key still must not open the webview's own.
          if (opensMenu(e) && (toolbarRef.current || store.selectedEdge !== null)) {
            e.preventDefault()
            toolbarRef.current?.openMenu()
          } else if (steers(e)) {
            e.preventDefault()
            e.stopPropagation()
          } else if (!gestures.onKeyDown(e)) controller.onKeyDown(e)
        }}
        onKeyUp={(e) => {
          gestures.onKeyUp(e)
          controller.onKeyUp(e)
        }}
        onBlur={(e) => {
          e.currentTarget.removeAttribute('data-just-opened')
          gestures.onBlur()
          controller.onBlur()
        }}
      >
        <div
          ref={controller.worldRef}
          className="absolute top-0 left-0 origin-top-left"
          data-testid="canvas-world"
        >
          <EdgesLayer store={store} viewportRef={controller.viewportRef} />
          <EditorSurfaceContext.Provider value={cardEditor.surface}>
            {cardEditor.host}
            {/* The cards, as a screen reader takes them: picked, one or many, in a tree. */}
            <div role="tree" aria-multiselectable="true" aria-label={label}>
              {controller.visible.map((id) => (
                <CardView
                  key={id}
                  store={store}
                  id={id}
                  resolve={resolve}
                  far={controller.far}
                  measure={controller.measure}
                  editor={id === cardEditor.editingId ? cardEditor.rovingEditor : null}
                  onNavigate={cardEditor.navigate}
                  nested={nested.get(id) ?? 0}
                  openInOutline={openInOutline}
                />
              ))}
            </div>
          </EditorSurfaceContext.Provider>
          {/* Zoomed far out a card shows only its title: its drawn box is not the one a resize
              sets. */}
          {!controller.far && !viewOnly && (
            <ResizeHandles store={store} zoom={controller.zoomControls.zoom} />
          )}
          {!controller.far && !viewOnly && (
            <ConnectDots
              store={store}
              zoom={controller.zoomControls.zoom}
              viewportRef={controller.viewportRef}
            />
          )}
          <EdgeLabels
            store={store}
            pageId={pageId}
            far={controller.far}
            editing={labelling}
            onClose={() => setLabelling(null)}
            viewportRef={controller.viewportRef}
          />
          <ConnectPreview ref={gestures.connectPreviewRef} />
        </div>
        <div
          ref={gestures.marqueeRef}
          hidden
          className="pointer-events-none absolute top-0 left-0 border border-primary bg-primary/10"
          data-testid="canvas-marquee"
        />
      </div>
      {cardEditor.editingId === null && (
        <SelectionToolbar
          ref={toolbarRef}
          store={store}
          pageId={pageId}
          viewportRef={controller.viewportRef}
          announcer={announcer}
          editText={cardEditor.begin}
          insertEmoji={(id, caret) => {
            cardEditor.begin(id, caret)
            setPickingEmoji(true)
          }}
          openInOutline={openInOutline}
          removeSelected={gestures.removeSelected}
          selectMore={touch ? gestures.selectMore : undefined}
          viewOnly={viewOnly}
        />
      )}
      {labelling === null && (
        <ConnectorToolbar
          store={store}
          pageId={pageId}
          viewportRef={controller.viewportRef}
          removeSelected={gestures.removeSelected}
          editLabel={() => setLabelling(store.selectedEdge)}
        />
      )}
      {pickingEmoji && (
        <EmojiPickerDialog
          open
          onOpenChange={(open) => {
            setPickingEmoji(open)
            // It cannot itself: it was opened from a menu row that is gone.
            if (!open) cardEditor.rovingEditor.editor?.commands.focus()
          }}
          onSelect={(char) => insertEmoji(cardEditor.rovingEditor.editor, char)}
        />
      )}
      {order.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <EmptyState
            icon={StickyNote}
            message={t('canvas.empty')}
            // On a tablet the button below says how.
            description={
              viewOnly ? t('canvas.emptyHintTouch') : touch ? undefined : t('canvas.emptyHint')
            }
            action={
              !viewOnly && (
                <Button
                  type="button"
                  variant="outline"
                  className="pointer-events-auto"
                  onClick={() => cardEditor.create()}
                >
                  {t('canvas.addCard')}
                </Button>
              )
            }
          />
        </div>
      )}
      <div
        className="absolute right-3 bottom-3 flex flex-col gap-1 coarse:gap-2"
        // A zoom button pressed with the pointer gives the canvas its keys back; one pressed from
        // the keyboard keeps the focus.
        onClickCapture={(e) => {
          if (e.detail > 0) viewportRef.current?.focus({ preventScroll: true })
        }}
      >
        {!viewOnly && (
          <IconButton
            variant="outline"
            onClick={() => cardEditor.create()}
            tooltip={t('canvas.addCard')}
            ariaLabel={t('canvas.addCard')}
            shortcut={getShortcutKeys('canvasNewCard')}
          >
            <SquarePlus />
          </IconButton>
        )}
        <ZoomControls
          zoomPan={controller.zoomControls}
          resetLabel={t('graph.zoomReset')}
          resetShortcut="canvasFit"
          actualSize
          actualSizeLabel={t('canvas.zoomActual')}
          actualSizeShortcut="canvasActualSize"
          testIdPrefix="canvas"
        />
      </div>
    </div>
  )
}

export function CanvasView({
  pageId,
  pageTitle,
  editorRef,
  openInOutline,
  onNavigateToPage,
}: CanvasViewProps): React.ReactElement {
  const { t } = useTranslation()
  // One store for this view's life: it holds nothing that outlives the view.
  const [store] = useState(() => new CanvasStore())
  const ready = useCanvasData(pageId, store)
  const shown = usePageBlockStore((s) => s.blocks.length)
  const truncatedTotal = usePageBlockStore((s) => s.truncatedTotal)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="canvas-view">
      {/* The page was cut at the subtree cap; the outline says the same (`BlockTree`). */}
      {truncatedTotal != null && (
        <Alert tone="warning" data-testid="page-truncated-notice">
          {t('blockTree.truncatedNotice', { shown, total: truncatedTotal })}
        </Alert>
      )}
      {ready ? (
        <CanvasSurface
          store={store}
          pageId={pageId}
          pageTitle={pageTitle}
          editorRef={editorRef}
          openInOutline={openInOutline}
          onNavigateToPage={onNavigateToPage}
        />
      ) : (
        <LoadingSkeleton count={3} data-testid="canvas-loading" />
      )}
    </div>
  )
}
