/**
 * BlockTree — thin orchestrator composing extracted feature components.
 *
 * Delegates to:
 * - useBlockCollapse — collapse/expand state
 * - useBlockZoom — zoom navigation + breadcrumbs
 * - useBlockLinkResolve — `[[ULID]]` cache scan + batch resolve
 * - useBlockNavigateToLink — `handleNavigate` + `handleNavigateRef`
 * - useBlockFlush — editor flush + split + checkbox/todo persistence
 * - useBlockAutoCreateFirstBlock — first-block-on-empty-page effect
 * - useBlockTreeContextBags — memoised action + resolver bags
 * - useBlockDialogs — dialog state + open/close/act handlers (history,
 *   property drawer, query builder, emoji picker)
 * - useFocusedBlockActions — focused-block command handlers for the keyboard
 * - BlockZoomBar — zoom breadcrumb UI
 * - BlockListRenderer — SortableContext + block map
 * - BlockTreeDialogs — the four block-level dialog mounts
 * - BlockDnDOverlay — drag preview
 */

import {
  type Announcements,
  DndContext,
  MeasuringStrategy,
  type ScreenReaderInstructions,
} from '@dnd-kit/core'
import type React from 'react'
import {
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'

import { BlockBatchActionMenu } from '@/components/block-tree/BlockBatchActionMenu'
import { BlockDndOverlay } from '@/components/block-tree/BlockDndOverlay'
import { moveToPickedPage, turnIntoPage } from '@/components/block-tree/move-to-page'
import type { PagePick } from '@/components/block-tree/MoveToPageDialog'
import { sharesBeside } from '@/components/block-tree/selection-shares'
import { useBlockActionOrchestration } from '@/components/block-tree/use-block-action-orchestration'
import { type BlockActions, BlockActionsProvider } from '@/components/block-tree/use-block-actions'
import { useBlockAutoCreateFirstBlock } from '@/components/block-tree/use-block-auto-create-first-block'
import { useBlockCollapse } from '@/components/block-tree/use-block-collapse'
import { useBlockCopy } from '@/components/block-tree/use-block-copy'
import { useBlockDatePicker } from '@/components/block-tree/use-block-date-picker'
import { useBlockDnD } from '@/components/block-tree/use-block-dnd'
import { rowsAround, useBlockDragSelect } from '@/components/block-tree/use-block-drag-select'
import { useBlockFlush } from '@/components/block-tree/use-block-flush'
import { useBlockLinkResolve } from '@/components/block-tree/use-block-link-resolve'
import { MOUNT_LIMIT_STEP, useBlockMountLimit } from '@/components/block-tree/use-block-mount-limit'
import { useBlockMultiSelect } from '@/components/block-tree/use-block-multi-select'
import { useBlockNavigateToLink } from '@/components/block-tree/use-block-navigate-to-link'
import { useBlockPageHistory } from '@/components/block-tree/use-block-page-history'
import { pasteFromClipboard, useBlockPaste } from '@/components/block-tree/use-block-paste'
import {
  cyclePriorityOnBlocks,
  useBlockProperties,
} from '@/components/block-tree/use-block-properties'
import { useBlockResolve } from '@/components/block-tree/use-block-resolve'
import { BlockResolversProvider } from '@/components/block-tree/use-block-resolvers'
import {
  searchSlashMenu,
  useBlockSlashCommands,
} from '@/components/block-tree/use-block-slash-commands'
import { notifyUndo } from '@/components/block-tree/use-block-slash-commands/helpers'
import { useBlockTreeContextBags } from '@/components/block-tree/use-block-tree-context-bags'
import { useBlockTreeEventListeners } from '@/components/block-tree/use-block-tree-event-listeners'
import { useBlockTreeKeyboardShortcuts } from '@/components/block-tree/use-block-tree-keyboard-shortcuts'
import { type HeldZoom, useBlockZoom } from '@/components/block-tree/use-block-zoom'
import { useBlockZoomEmptySeed } from '@/components/block-tree/use-block-zoom-empty-seed'
import { useFindReveal } from '@/components/block-tree/use-find-reveal'
import {
  focusCursorRow,
  onTickedBlocks,
  removeKeepingPlace,
  useTickedBlockKeys,
} from '@/components/block-tree/use-ticked-block-keys'
import { BlockListRenderer } from '@/components/editor/BlockListRenderer'
import { BlockTreeDialogs } from '@/components/editor/BlockTreeDialogs'
import { BlockZoomBar } from '@/components/editor/BlockZoomBar'
import { persistUnmount } from '@/components/editor/EditableBlock'
import { EditorSurfaceContext } from '@/components/editor/editor-surface-context'
import { getActiveEmbed, subscribeActiveEmbed } from '@/components/editor/embed/active-embed'
import { EmbedRowEditorContext } from '@/components/editor/embed/embed-row-editor-context'
import { useEmbedRowEditorValue } from '@/components/editor/embed/use-embed-row-editor'
import { useBlockDialogs } from '@/components/editor/useBlockDialogs'
import { useFocusedBlockActions } from '@/components/editor/useFocusedBlockActions'
import { useLazyRovingEditor } from '@/components/editor/useLazyRovingEditor'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { getActiveEditor, setActiveEditor } from '@/editor/active-editor'
import { pageAnchors } from '@/editor/anchor-block'
import type { TextPoint } from '@/editor/click-caret'
import { fenceToCode } from '@/editor/fence-to-code'
import { pageFootnotes } from '@/editor/footnotes'
import { heldBlockLetGo } from '@/editor/held-caret'
import { insertEmoji } from '@/editor/insert-emoji'
import { parse, serialize } from '@/editor/markdown-serializer'
import { INERT_BLOCK_KEYBOARD_CALLBACKS, useBlockKeyboard } from '@/editor/use-block-keyboard'
import { useEditorEventDispatch } from '@/editor/use-editor-event-dispatch'
import { useFocusOnMount } from '@/editor/use-focus-on-mount'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { BatchAttachmentsProvider } from '@/hooks/useBatchAttachments'
import { BatchPropertiesProvider, type BatchPropertiesPeek } from '@/hooks/useBatchPropertyRows'
import { useScopedBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { BlockRefCountsContext, useBlockRefCounts } from '@/hooks/useBlockRefCounts'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useOpenLinkInNewTab } from '@/hooks/useOpenInBackgroundTab'
import { BlockTagsContext, usePageBlockTags } from '@/hooks/usePageBlockTags'
import { useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { propertyChoices } from '@/hooks/useSpacePropertyDefs'
import { shownText } from '@/hooks/useUndoShortcuts'
import { useViewportObserver } from '@/hooks/useViewportObserver'
import { useViewportWindow } from '@/hooks/useViewportWindow'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import { announce } from '@/lib/announcer'
import { unwrap } from '@/lib/app-error'
import { BACK_PRIORITY_ZOOM, registerBackHandler } from '@/lib/back-chain'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { indentTooDeep } from '@/lib/block-tree-ops'
import type { BlockTypeToken } from '@/lib/block-type-convert'
import { convertBlockContent } from '@/lib/block-type-convert'
import { countBlockWords } from '@/lib/count-words'
import { markTreeInteracted } from '@/lib/last-interacted-tree'
import { lazyPart } from '@/lib/lazy-with-preload'
import {
  listStyleForBlockType,
  listStyleFromRows,
  setListStyle,
  showListStyle,
} from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { foldEnd, foldsOnlyBeside, headingLevel, outlineOf } from '@/lib/section-fold'
import { searchPropertyKeys } from '@/lib/slash-commands'
import { requireActiveScope } from '@/lib/space-scope'
import type { FlatBlock, SelectionMoveKind } from '@/lib/tree-utils'
import { getDragDescendants, planRunMove, selectionRuns } from '@/lib/tree-utils'
import { dropDraft } from '@/lib/unsaved-edits'
import { mountedScopedIds } from '@/lib/zoom-scope'
import { selectCursorBlockId, useBlockStore } from '@/stores/blocks'
import { deleteBlockIfLeakedEmpty, isLeakedEmptyCandidate } from '@/stores/empty-block-cleanup'
import {
  isFirstLoad,
  clearTaskStates,
  saveUnsavedEdits,
  storeOwnsBlock,
  trackPageFlush,
  usePageBlockStore,
  usePageBlockStoreApi,
} from '@/stores/page-blocks'
import type { DeleteBlockOptions } from '@/stores/page-blocks-types'
import { useSpaceStore } from '@/stores/space'
import { holdUndoWhile } from '@/stores/undo-holds'
import { runUnmountFlush, textToSave } from '@/stores/unmount-flush'

// The slash-command pickers mount only while open; lazy so the date
// picker's react-day-picker loads on first use, not boot.
const BlockDatePicker = lazyPart(() =>
  import('@/components/block-tree/BlockDatePicker').then((m) => ({ default: m.BlockDatePicker })),
)
const BlockTablePicker = lazyPart(() =>
  import('@/components/block-tree/BlockTablePicker').then((m) => ({
    default: m.BlockTablePicker,
  })),
)

/**
/**
 * Stable DnD measuring config, module-level to avoid re-creation per render.
 * `WhileDragging` matches `Always` for this tree's drag UX: no manual
 * `measureDroppables()` plumbing depends on it.
 */
const DND_MEASURING = {
  droppable: { strategy: MeasuringStrategy.WhileDragging },
} as const

/** What a moved selection announces, as one moved block does. */
const SELECTION_MOVED_KEYS: Record<SelectionMoveKind, string> = {
  indent: 'announce.blockIndented',
  dedent: 'announce.blockDedented',
  up: 'announce.blockMovedUp',
  down: 'announce.blockMovedDown',
}

/** The block menu's rows on a selection: each tree of a journal view acts on its own ticked blocks. */
const ON_SELECTION: Pick<
  BlockActions,
  | 'onBatchDelete'
  | 'onBatchMove'
  | 'onBatchCyclePriority'
  | 'onBatchCycleTodo'
  | 'onBatchTurnInto'
  | 'onBatchToggleCollapse'
> = {
  onBatchDelete: () =>
    onTickedBlocks((tree, ids) =>
      removeKeepingPlace(tree.pageStore, tree.visibleIds, ids, tree.onDelete),
    ),
  onBatchMove: (_, kind) =>
    onTickedBlocks((tree, ids) => tree.inTurn(() => tree.onMove(ids, kind))),
  onBatchCyclePriority: () =>
    onTickedBlocks((tree, ids) => tree.inTurn(() => tree.onCyclePriority(ids))),
  onBatchCycleTodo: () => onTickedBlocks((tree, ids) => tree.inTurn(() => tree.onCycleTodo(ids))),
  onBatchTurnInto: (_, ...into) =>
    onTickedBlocks((tree, ids) => tree.inTurn(() => tree.onTurnInto(ids, ...into))),
  onBatchToggleCollapse: (_, fold) => onTickedBlocks((tree, ids) => tree.onFold(ids, fold)),
}

/**
 * Whether `blockId` is structurally inside the active zoom pane: a `parent_id`
 * ancestry walk, independent of collapse state. The `focusedBlockId` reveal
 * effect needs this because the rendered pane list is also collapse-filtered,
 * and collapse state lags its `expandAncestors` call by one render, so a
 * reachable target would read as unreachable.
 *
 * `visited` bounds the walk: it runs on the render path, and a `parent_id`
 * cycle (a sync replay, a partly applied reorder) would otherwise hang the
 * main thread. A cycle degrades to "not in the pane".
 */
function isInZoomPane(
  blockId: string,
  zoomedBlockId: string | null,
  blocksById: ReadonlyMap<string, FlatBlock>,
): boolean {
  if (zoomedBlockId === null) return true
  const visited = new Set<string>()
  let current = blocksById.get(blockId)
  while (current && !visited.has(current.id)) {
    if (current.id === zoomedBlockId) return true
    visited.add(current.id)
    current = current.parent_id ? blocksById.get(current.parent_id) : undefined
  }
  return false
}

interface BlockTreeProps {
  /** Optional parent block ID -- when set, loads children of this block. */
  parentId?: string | undefined
  /** Navigate to a page in the page editor (cross-page navigation).
   *  Optional blockId scrolls to a specific block within the target page. */
  onNavigateToPage?: NavigateToPageFn | undefined
  /** When true (default), auto-creates an empty first block on empty pages.
   *  Set to false to suppress auto-creation (e.g. weekly/monthly journal views). */
  autoCreateFirstBlock?: boolean | undefined
  /**
   * Reports the outcome of the `focusedBlockId` reveal effect below: `found:
   * true` once the row is in `mountedVisible`, `found: false` once the target
   * cannot be reached in the active zoom pane. Lets `PageEditor` react to the
   * real end state instead of inferring one from elapsed frames. Held in a ref
   * and not an effect dependency: the effect writes `expandAncestors` first, so
   * an un-memoized callback would repeat that write on every parent render.
   */
  onRevealSettled?: ((blockId: string, found: boolean) => void) | undefined
  /**
   * Re-arm token for that reveal: bump it to ask for another report on the
   * same `focusedBlockId` (focusing an already-focused block changes nothing
   * else the effect depends on, so the navigation would hang). The value is
   * meaningless; only the change matters.
   */
  revealNonce?: number | undefined
  /**
   * Reports every zoom transition of this tree: the new zoom root's block id,
   * or `null` at the page root. Held in a ref inside `useBlockZoom` for the
   * same reason `onRevealSettled` is.
   */
  onZoomChange?: ((id: string | null) => void) | undefined
  /**
   * The block to zoom into as the tree mounts: page mode's reference
   * count opens block mode zoomed on its block. Read once, at mount.
   */
  zoomOnMount?: string | null | undefined
  /**
   * The zoom, kept by the caller instead of this tree: `PageEditor`
   * keeps it on the tab, where the navigation history records it. Without
   * it the tree keeps its own, reset whenever `parentId` changes.
   */
  heldZoom?: HeldZoom | undefined
}

export function BlockTree({
  parentId,
  onNavigateToPage,
  autoCreateFirstBlock = true,
  onRevealSettled,
  revealNonce,
  onZoomChange,
  zoomOnMount,
  heldZoom,
}: BlockTreeProps = {}): React.ReactElement {
  const { t } = useTranslation()
  // Per-page data from context
  const { blocks, blocksById, rootParentId, loading, completedLoads, truncatedTotal } =
    usePageBlockStore(
      useShallow((s) => ({
        blocks: s.blocks,
        blocksById: s.blocksById,
        rootParentId: s.rootParentId,
        loading: s.loading,
        completedLoads: s.completedLoads,
        truncatedTotal: s.truncatedTotal,
      })),
    )
  // This tree's share of the global focus and selection: the focused id only
  // while this store owns it, the selected ids it owns. The journal week view
  // mounts one tree per day, and subscribing to the raw values re-rendered every
  // day on each focus move. Handlers that need the global values read them from
  // the store at dispatch.
  const focusedBlockId = useBlockStore((s) =>
    s.focusedBlockId != null && blocksById.has(s.focusedBlockId) ? s.focusedBlockId : null,
  )
  const selectedBlockIds = useBlockStore(
    useShallow((s) => s.selectedBlockIds.filter((id) => blocksById.has(id))),
  )
  const selectedWords = useMemo(
    () => countBlockWords(selectedBlockIds.flatMap((id) => blocksById.get(id) ?? [])),
    [selectedBlockIds, blocksById],
  )
  // The block-select cursor: only while no block is being edited.
  const cursorBlockId = useBlockStore((s) => {
    const id = s.focusedBlockId === null ? selectCursorBlockId(s) : null
    return id !== null && blocksById.has(id) ? id : null
  })

  // Per-page store API for imperative access
  const pageStore = usePageBlockStoreApi()
  const {
    load,
    remove,
    edit,
    splitBlock,
    indent,
    dedent,
    reorder,
    moveToParent,
    moveBlocks,
    moveUp,
    moveDown,
    createBelow,
    createAbove,
    splitOff,
    mergeInto,
  } = pageStore.getState()
  // Global focus/selection actions
  const { setFocused, setSelected, toggleSelected, clearSelected } = useBlockStore.getState()
  // The selection entry points carry the zoom-scope brands on the store
  // primitives themselves (`@/lib/zoom-scope`), so every id that can reach the
  // batch delete / batch TODO handlers came out of the active projection.
  const {
    rangeSelect: rawRangeSelect,
    selectAll: rawSelectAll,
    extendSelection,
    moveCursor,
  } = useBlockStore.getState()

  // ── Editor-event dispatch ──────────────────────────────────────────
  // Owns the late-bound handler refs for the editor events whose handlers are
  // created further down this render but whose consuming hooks run earlier.
  // `dispatch.thunks` are stable; the real handlers are registered via
  // `dispatch.on(...)`. See `use-editor-event-dispatch.ts`.
  const dispatch = useEditorEventDispatch()

  // ── Collapse hook (state + visible block filtering) ────────────────
  // onBeforeCollapse needs handleFlush (defined later), so it is dispatched
  // through the stable `beforeCollapse` thunk and registered via dispatch.on.
  const {
    collapsedIds,
    toggleCollapse,
    expandBlock,
    expandAncestors,
    visibleBlocks: collapseFilteredVisible,
    hasChildrenSet,
    foldableSet,
    foldedSiblings,
    foldedMove,
    foldedIndent,
    unfoldLanded,
  } = useBlockCollapse(blocks, {
    onBeforeCollapse: dispatch.thunks.beforeCollapse,
    // Persistence is scoped per page root (one pruned localStorage
    // entry per page instead of one unbounded global key).
    pageKey: rootParentId,
  })

  // ── Mount envelope ──────────────────────────────────────────────────
  // Project the collapse-filtered list into the active zoom view BEFORE
  // applying the mount cap, or a zoomed pane inherits the page-wide hidden
  // count and offers to reveal rows outside the pane. See useBlockMountLimit.
  const {
    zoomedBlockId,
    zoomIn: rawZoomIn,
    zoomToRoot,
    breadcrumbs: zoomBreadcrumb,
    zoomedVisible: uncappedZoomedVisible,
    // Ctrl/Cmd+A's scope. Derived inside `useBlockZoom` because that
    // is the module allowed to brand a list as zoom-scoped: the page-wide
    // arm is only reachable there, on the `zoomedBlockId === null` branch.
    // Uncapped on purpose — the mount envelope limits React rows, not the
    // semantic contents of the active zoom.
    selectAllIds,
    // `collapsedIds` (third arg) is the effective collapsed set: the zoomed
    // projection re-applies collapse within the pane instead of inheriting the
    // page-wide filtering, under which a collapsed ancestor of the zoom root
    // emptied the pane.
  } = useBlockZoom(blocks, collapseFilteredVisible, collapsedIds, onZoomChange, heldZoom)

  // Zoom means "show me inside this block". Expand the target through the
  // collapse hook's persisted path before changing projection, so the block
  // the user just opened is still open in the saved layout when they zoom
  // back out. The zoomed projection ignores the zoom root's own collapsed flag,
  // so this is saved for the user's intent, not to avoid a blank pane.
  const handleZoomIn = useCallback(
    (blockId: string) => {
      expandBlock(blockId)
      rawZoomIn(blockId)
    },
    [expandBlock, rawZoomIn],
  )

  // Scope expansion to both the page and zoom root so an expanded envelope
  // cannot leak across either kind of navigation.
  const mountScopeKey = `${rootParentId ?? '__ROOT__'}:${zoomedBlockId ?? '__PAGE__'}`
  const {
    mounted: mountedVisible,
    hiddenCount: hiddenMountCount,
    expandMountLimit,
    revealIndex,
  } = useBlockMountLimit(uncappedZoomedVisible, { pageKey: mountScopeKey })
  useFindReveal({
    blocks,
    collapsedIds,
    visible: uncappedZoomedVisible,
    expandBlock,
    revealIndex,
  })

  // ── Reveal a navigation target hidden by collapse or the mount cap ──
  // PageEditor sets `focusedBlockId` on a link/search-result jump; if the
  // target sits under a collapsed ancestor or past the mount cap its row is
  // never mounted and the jump silently drops. Expand the collapsed ancestor
  // chain, then raise the mount cap to the target's position in the
  // collapse-corrected list. Converges over a few renders; a no-op once the
  // block is mounted, belongs to another page, or sits outside the zoom pane
  // (focusing a block outside the pane does not bring it into view).
  //
  // `expandAncestors` is called BEFORE the "already mounted" bail: its reveal
  // is transient and exclusive, so re-asserting the current target on every
  // focus move is what releases the previous one. It is a no-op when nothing
  // on the page is collapsed.
  //
  // This effect also re-runs when `mountedVisible` changes, i.e. when the user
  // collapses something. A collapse of an ancestor of the focused block only
  // sticks because the `beforeCollapse` handler below clears `focusedBlockId`,
  // so this effect bails at the guard instead of re-revealing what they just
  // closed. If that focus rescue stops clearing focus, re-check this call.
  //
  // `onRevealSettled` reports the two decidable end states: `found: true` once
  // `focusedBlockId` is in `mountedVisible`, `found: false` once `isInZoomPane`
  // says it cannot be. `isInZoomPane` decides "false", not membership in
  // `uncappedZoomedVisible`, which is collapse-filtered and lags
  // `expandAncestors` by one render. In the pane but not yet mounted, it calls
  // `revealIndex` and reports nothing; the effect re-runs via `mountedVisible`.
  //
  // The callback is read through a ref, not a dependency: the effect's first
  // statement is a state write that must run once per focus move, and an inline
  // callback would re-trigger it on every parent render.
  const onRevealSettledRef = useRef(onRevealSettled)
  useEffect(() => {
    onRevealSettledRef.current = onRevealSettled
  })
  useEffect(() => {
    if (!focusedBlockId) return
    expandAncestors(focusedBlockId)
    if (mountedVisible.some((b) => b.id === focusedBlockId)) {
      onRevealSettledRef.current?.(focusedBlockId, true)
      return
    }
    if (!isInZoomPane(focusedBlockId, zoomedBlockId, blocksById)) {
      onRevealSettledRef.current?.(focusedBlockId, false)
      return
    }
    const idx = uncappedZoomedVisible.findIndex((b) => b.id === focusedBlockId)
    if (idx >= 0) revealIndex(idx)
  }, [
    focusedBlockId,
    blocksById,
    mountedVisible,
    uncappedZoomedVisible,
    zoomedBlockId,
    expandAncestors,
    revealIndex,
    // Re-arm only (see `revealNonce` on `BlockTreeProps`): unused in the body
    // ON PURPOSE — it exists to re-run this effect when nothing else changed.
    revealNonce,
  ])

  // ── Mount-cap exclusion set for the metadata window ─────────────────────
  // `useViewportWindow` treats a never-measured block as "in window", which is
  // wrong for a block `useBlockMountLimit` excluded from the mounted tree: it
  // is never measured, so its metadata IPCs would be issued forever. Name the
  // ids the cap dropped (`uncappedZoomedVisible` minus `mountedVisible`) so the
  // window can subtract them. Collapse-hidden and zoomed-out blocks are not
  // covered. The focused block is carved back out downstream, on the
  // viewport-bounded `windowedBlocks` (see `windowedBlocksWithFocus`):
  // `focusedBlockId` stays out of this memo's deps so a focus move does not
  // rescan the whole page and re-identify the Set.
  const mountCapExcludedIds = useMemo(() => {
    if (hiddenMountCount === 0) return null
    const mountedIds = new Set(mountedVisible.map((b) => b.id))
    const excluded = new Set<string>()
    for (const b of uncappedZoomedVisible) {
      if (!mountedIds.has(b.id)) excluded.add(b.id)
    }
    return excluded.size > 0 ? excluded : null
  }, [uncappedZoomedVisible, mountedVisible, hiddenMountCount])

  // ── Capped active projection ────────────────────────────────────────────
  // Keep one name for the capped active projection consumed by DnD,
  // keyboard/range navigation, and rendering below.
  const zoomedVisible = mountedVisible

  // The ids of the rows actually rendered (collapsed/zoomed-out blocks filtered
  // out). Mouse Shift+Click and Shift+Arrow range-select slice against this so
  // neither pulls an invisible block into the selection. `mountedScopedIds`
  // carries the mount-scope brand across the `FlatBlock[]` → `string[]`
  // projection, so the selection entry points cannot be handed the page-wide
  // list.
  const visibleIds = useMemo(() => mountedScopedIds(zoomedVisible), [zoomedVisible])

  // A commit-synced ref lets `handleSelect` read the current visible ids at call
  // time while staying referentially stable across edits: closing over
  // `visibleIds` would bust the `blockActions` context bag and re-render every
  // memoized row. The layout effect has no dep array so it lands before any
  // passive effect or user event can read it.
  const visibleIdsRef = useRef(visibleIds)
  useLayoutEffect(() => {
    visibleIdsRef.current = visibleIds
  })

  // ── Enter-creates-block refs ───────────────────────────────────────
  const prevFocusedRef = useRef<string | null>(null)
  // Ids the empty-block cleanup below must skip exactly once: one step of an
  // interaction deliberately leaves the block blank and a later step writes
  // back into it. Writers: `handleEnterSave` (a caret split leaves the source
  // block empty) and `useBlockDialogs` (a slash command / `{{` picker consumed
  // the block's text, then a modal writes back). The cleanup effect consumes.
  const preserveEmptyBlockIds = useRef(new Set<string>())

  const isFoldedHeading = useCallback(
    (id: string) => collapsedIds.has(id) && headingLevel(blocksById.get(id)?.content) !== null,
    [collapsedIds, blocksById],
  )

  // A block made below a folded heading is its section's first line, so it
  // unfolds rather than hide it.
  const unfoldHeading = useCallback(
    (id: string) => {
      if (isFoldedHeading(id)) expandBlock(id)
    },
    [isFoldedHeading, expandBlock],
  )

  // ── Block-level dialog surfaces ────────────────────────────────────
  // State and handlers for the block-history sheet, property drawer, query
  // builder, emoji picker and voice-note recorder; the mounts render in
  // <BlockTreeDialogs/> below.
  const {
    historyBlockId,
    setHistoryBlockId,
    propertyDrawerBlockId,
    setPropertyDrawerBlockId,
    propertyDrawerKey,
    queryBuilderOpen,
    setQueryBuilderOpen,
    emojiPickerOpen,
    setEmojiPickerOpen,
    voiceNoteBlockId,
    setVoiceNoteBlockId,
    meetingBlockId,
    setMeetingBlockId,
    movingIds,
    setMovingIds,
    handleShowHistory,
    handleShowProperties,
    openQueryBuilder,
    openEmojiPicker,
    openVoiceNoteRecorder,
    openMeetingDialog,
    openMoveToPage,
    handleQuerySave,
  } = useBlockDialogs({
    focusedBlockId,
    pageStore,
    load,
    preserveEmptyBlockIds,
    unfoldHeading,
  })

  // ── Extracted hooks ────────────────────────────────────────────────
  const resolve = useBlockResolve()
  const onTagClick = useTagClickHandler()
  const properties = useBlockProperties()
  const { handleToggleTodo, handleSetTodo, handleTogglePriority } = properties

  // ── Refs that bridge handlers defined later in the render ──────────
  // `rovingEditorRef` is read by `handleNavigate` (and others) which run
  // before `useRovingEditor` returns. The editor-event handler indirections
  // (slashCommand / checkbox / propertySelect / flush) are owned by
  // `dispatch` above; `handleNavigateRef` is owned by `useBlockNavigateToLink`.
  const rovingEditorRef = useRef<RovingEditorHandle | null>(null)

  // ── Block-link navigation hook (owns handleNavigateRef indirection) ─
  const { handleNavigate, handleNavigateRef } = useBlockNavigateToLink({
    rovingEditorRef,
    handleFlushRef: dispatch.flushRef,
    pageStore,
    load,
    setFocused,
    rootParentId,
    onNavigateToPage,
    t,
  })
  const handleNavigateAction = useCallback(
    (blockId: string) => void handleNavigate(blockId),
    [handleNavigate],
  )

  const isTouch = useIsTouch()
  // ── Context-aware placeholder for the editor ────────────────────────
  // The default placeholder advertises the slash-command palette. The page's
  // first block, empty, says what it says at rest while it is the only one
  // (`StaticBlock`), so focusing it changes nothing but the caret; page mode's
  // first line says the same.
  const editorPlaceholder = useMemo(() => {
    const defaultPlaceholder = t(
      isTouch ? 'editor.emptyBlockPlaceholderTouch' : 'editor.emptyBlockPlaceholder',
    )
    if (!focusedBlockId || blocks.length === 0) return defaultPlaceholder
    const focused = blocksById.get(focusedBlockId)
    if (!focused) return defaultPlaceholder
    const isFirstChild = blocks[0]?.id === focusedBlockId
    const isEmpty = !focused.content || focused.content.trim() === ''
    if (isFirstChild && isEmpty) {
      return t('block.emptyPlaceholder')
    }
    return defaultPlaceholder
  }, [focusedBlockId, blocks, blocksById, isTouch, t])

  // `rovingEditor` is a `RovingEditorHandle` facade; the TipTap module and
  // `Editor` instance load off the cold-start path via `editorHost`.
  const { rovingEditor, editorHost, editorSurface, editorLoaded } = useLazyRovingEditor({
    resolveBlockTitle: resolve.resolveBlockTitle,
    resolveBlockStatus: resolve.resolveBlockStatus,
    resolveTagName: resolve.resolveTagName,
    resolveTagStatus: resolve.resolveTagStatus,
    onNavigate: (id: string) => void handleNavigateRef.current(id),
    onTagClick,
    searchTags: resolve.searchTags,
    searchPages: resolve.searchPages,
    searchBlockRefs: resolve.searchBlockRefs,
    onCreatePage: resolve.onCreatePage,
    onCreateTag: resolve.onCreateTag,
    ...pageAnchors(() => pageStore.getState().rootParentId),
    searchSlashCommands: searchSlashMenu,
    onSlashCommand: dispatch.thunks.slashCommand,
    onCheckbox: dispatch.thunks.checkbox,
    onListStyle: dispatch.thunks.listStyle,
    nextBlock: dispatch.thunks.nextBlock,
    searchPropertyKeys: (query: string) =>
      searchPropertyKeys(query, useSpaceStore.getState().currentSpaceId),
    propertyChoices: (key: string) => propertyChoices(key, useSpaceStore.getState().currentSpaceId),
    onPropertySelect: dispatch.thunks.propertySelect,
    placeholder: editorPlaceholder,
    footnotes: () => pageFootnotes(pageStore.getState().blocks),
  })

  // `rovingEditorRef` is synced in the ref-sync layout effect below: writing it
  // during render would publish a handle from a render that never committed.

  // Publish this tree's roving editor to the module registry so app-level UI
  // outside the tree (the command palette's `[[Page]]` insert) can run
  // undo-preserving commands. Keyed on focus, not mount: journal week/month
  // views mount several trees, and the target is the one the caret was last in.
  // Not cleared on blur (opening the palette blurs the editor, which is still
  // the target); the unmount clear is guarded against clobbering another
  // instance.
  useEffect(() => {
    const editor = rovingEditor.editor
    if (editor == null) return
    const publish = (): void => setActiveEditor(editor, rovingEditorRef.current)
    if (editor.isFocused) publish()
    editor.on('focus', publish)
    return () => {
      editor.off('focus', publish)
      if (getActiveEditor() === editor) setActiveEditor(null)
    }
  }, [rovingEditor.editor])

  useFocusOnMount(rovingEditor, focusedBlockId)

  const viewport = useViewportObserver()

  // The per-page batch metadata IPCs (properties, links, attachments) are
  // scoped to the rows inside the viewport window (plus the observer's
  // rootMargin), reusing the renderer's viewport source, so one edit on a large
  // page does not re-fetch the whole page. A row scrolled into view resolves
  // lazily. `mountCapExcludedIds` is subtracted: rows the mount cap dropped
  // would otherwise sit in the window forever, never measured.
  const windowedBlocks = useViewportWindow(viewport, blocks, mountCapExcludedIds)

  // Re-apply the focused-row carve-out that `mountCapExcludedIds` does not
  // encode: if the mount cap dropped the focused block, add it back so its
  // metadata still resolves (SortableBlockWrapper never virtualizes the focused
  // block). Bounded by the viewport window and returns the same array reference
  // whenever no correction is needed.
  const windowedBlocksWithFocus = useMemo(() => {
    if (
      focusedBlockId == null ||
      !mountCapExcludedIds?.has(focusedBlockId) ||
      windowedBlocks.some((b) => b.id === focusedBlockId)
    ) {
      return windowedBlocks
    }
    const focusedBlock = uncappedZoomedVisible.find((b) => b.id === focusedBlockId)
    return focusedBlock ? [...windowedBlocks, focusedBlock] : windowedBlocks
  }, [windowedBlocks, focusedBlockId, mountCapExcludedIds, uncappedZoomedVisible])

  // ── Date picker hook ───────────────────────────────────────────────
  const {
    datePickerOpen,
    datePickerMode,
    datePickerCursorPos,
    setDatePickerOpen,
    setDatePickerMode,
    openDatePickerFor,
    datePickerAnchor,
    setDueDate,
    handleDatePick,
    datePickerWord,
    datePickerValue,
    clearPickerDate,
  } = useBlockDatePicker({
    focusedBlockId,
    rootParentId,
    pageStore,
    rovingEditor,
    registerCreatedPage: resolve.registerCreatedPage,
    t,
  })

  // ── Slash commands hook ────────────────────────────────────────────
  const {
    handleSlashCommand,
    handleTemplateSelect,
    handleCheckboxSyntax,
    handleListStyleSyntax,
    setTemplatePickerOpen,
    templatePages,
    TemplatePicker,
    tablePickerOpen,
    setTablePickerOpen,
  } = useBlockSlashCommands({
    focusedBlockId,
    rootParentId,
    zoomedBlockId,
    pageStore,
    rovingEditor,
    datePickerCursorPos,
    setDatePickerMode,
    setDatePickerOpen,
    load,
    t,
    openQueryBuilder,
    openEmojiPicker,
    openPropertyDrawer: handleShowProperties,
    openVoiceNoteRecorder,
    openMeetingDialog,
    openMoveToPage: (blockId) => openMoveToPage([blockId]),
  })

  // ── Multi-select hook ──────────────────────────────────────────────
  // `currentSpaceId` is read here, above the hook that consumes it: the batch
  // delete scopes its `[[` name-cache eviction to the origin space, and that
  // must be the value rendered when the user clicked, not a read after the IPC
  // settles.
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const {
    batchDeleteConfirm,
    batchInProgress,
    setBatchDeleteConfirm,
    handleBatchSetTodo,
    handleBatchSetPriority,
    handleBatchSetDate,
    handleBatchAddTag,
    handleBatchDelete,
    countInsideSelection,
    inTurn,
  } = useBlockMultiSelect({
    selectedBlockIds,
    clearSelected,
    rootParentId,
    pageStore,
    currentSpaceId,
    t,
    foldedSiblings,
  })

  // Android's Back ends the selection before it zooms out or leaves the page.
  const hasSelection = selectedBlockIds.length > 0
  useEffect(() => {
    if (!hasSelection) return
    return registerBackHandler(() => {
      clearSelected()
      return true
    }, BACK_PRIORITY_ZOOM)
  }, [hasSelection, clearSelected])

  // Reload + reset an own zoom when the page changes (parentId); a held zoom
  // belongs to the page it was held for. `load` and `zoomToRoot` are stable
  // identities, so listing them is safe and only `parentId` actually drives
  // re-runs.
  const zoomHeld = heldZoom !== undefined
  useEffect(() => {
    // The store's `load` logs its own failure; never rejects.
    void load()
    if (!zoomHeld) zoomToRoot()
  }, [load, parentId, zoomToRoot, zoomHeld])
  // After the reset above, which runs first on mount.
  const zoomOnMountRef = useRef(zoomOnMount ?? null)
  useEffect(() => {
    const blockId = zoomOnMountRef.current
    if (blockId === null) return
    zoomOnMountRef.current = null
    handleZoomIn(blockId)
  }, [handleZoomIn])

  // ── Auto-create first block on empty pages ─────────────────────
  useBlockAutoCreateFirstBlock({
    enabled: autoCreateFirstBlock,
    loading,
    blocksLength: blocks.length,
    rootParentId,
    pageStore,
    t,
  })

  // ── Seed a first child when zoomed into an empty (leaf) block ──
  // Zoom-in does not require children, so a zoomed leaf would show a blank pane.
  // Insert a child under the zoom root via a non-wholesale splice (the page
  // outside the zoom root is preserved).
  const removeLeftEmpty = useBlockZoomEmptySeed({
    enabled: autoCreateFirstBlock,
    loading,
    zoomedBlockId,
    zoomRootHasChildren: zoomedBlockId !== null && hasChildrenSet.has(zoomedBlockId),
    pageStore,
    t,
  })

  // Scan windowed blocks for [[ULID]] tokens not yet in the resolve cache and
  // batch-fetch them. See `useBlockLinkResolve` for the cache scope. A row
  // scrolled into view enters `windowedBlocks` and resolves then.
  useBlockLinkResolve(windowedBlocksWithFocus)

  // The per-block "extra" properties for the row UI derive from the page-wide
  // `BatchPropertiesProvider` batch inside `BlockListRenderer`; see
  // useExtraBlockProperties.

  // ── Editor flush callback (split + checkbox/todo persistence) ──────
  const handleFlush = useBlockFlush({
    rovingEditorRef,
    edit,
    splitBlock,
    rootParentId,
    pageStore,
  })

  // (`handleFlush`, read lazily by `useBlockNavigateToLink` via
  // `dispatch.flushRef`, is registered via `dispatch.on('flush', …)` below.)

  // *Insert emoji…* from the block context menu: the picker inserts at the
  // editor's caret, so a block that only shows its text is opened first, with
  // the caret at the right-clicked place or its end.
  const handleInsertEmoji = useCallback(
    (blockId: string, at?: TextPoint) => {
      if (rovingEditorRef.current?.activeBlockId !== blockId) {
        handleFlush()
        setFocused(blockId)
        const content = pageStore.getState().blocksById.get(blockId)?.content ?? ''
        rovingEditorRef.current?.mount(blockId, content, { cursorPlacement: at ?? 'end' })
      }
      openEmojiPicker()
    },
    [handleFlush, setFocused, pageStore, openEmojiPicker],
  )

  // Converts one block (which may differ from the focused block) by rewriting its
  // markdown through the shared `convertBlockContent`, as the `/turn` slash command
  // does. Resolves whether the page has something to load.
  const convertBlock = useCallback(
    async (blockId: string, blockType: BlockTypeToken, calloutType?: string): Promise<boolean> => {
      const editorHere = () => {
        const editor = rovingEditorRef.current
        return editor?.activeBlockId === blockId ? editor : null
      }
      // The context menu opens without flushing (its data-editor-portal
      // suppresses the blur persist), so the store content of a focused block can
      // lag live typing. Flush the mounted editor first so the conversion reads
      // the live text.
      const editor = editorHere()
      const left = editor && {
        loaded: editor.originalMarkdown,
        stored: editor.storedMarkdown,
        typed: null as string | null,
      }
      // Last: `unmount()` clears the other two.
      if (left) left.typed = textToSave(editor.unmount(), left.stored, blockId, pageStore)
      const flushed =
        left && left.typed !== null
          ? runUnmountFlush({
              blockId,
              loaded: left.loaded,
              changed: left.typed,
              base: left.stored,
              edit,
              splitBlock,
              rootParentId,
              pageStore,
            }).outcome
          : undefined
      const current = pageStore.getState().blocksById.get(blockId)
      if (!current) return false
      const text = current.content ?? ''
      const newContent = convertBlockContent(text, blockType, calloutType)
      const style = listStyleForBlockType(blockType)
      // Before the edit answers: an Enter pressed meanwhile continues the list.
      const settleStyle = showListStyle(blockId, style)
      // Route through `pageStore.edit()`, not a raw `editBlock` IPC: `edit()`
      // owns the undo-store contract (it resets the redo stack, so Ctrl+Z /
      // Ctrl+Shift+Z cannot resurrect the pre-conversion content), surfaces its
      // save-failed toast and rolls back on failure, so no try/catch is needed.
      const written = edit(blockId, newContent, { baseText: text, revertOnFailure: true })
      // Not once the write answers: what is typed meanwhile would be lost, and
      // the editor may be on another block by then.
      editor?.mount(blockId, newContent)
      if (!(await written)) {
        settleStyle(false)
        const unsaved = (await flushed) === false ? left : null
        const live = editorHere()
        if (!live) return false
        // What was typed on top of the converted text stays, the conversion with it.
        const untouched = live.getMarkdown() === serialize(parse(newContent))
        if (untouched) live.mount(blockId, unsaved?.typed ?? text)
        // Against the text the backend holds, so the next leave writes the rest.
        live.markCommitted(unsaved?.stored ?? text)
        return false
      }
      // Write the `listStyle` property `blockType` implies: 'ordered'/'bullet'
      // for the two list targets, cleared for every other target, so converting
      // a styled block away from a list does not leave it flagged as one. See
      // `useSlashCommandStructural.handleTurnInto`. A block turned into a list
      // loses its task state once the style is written. Both join the edit's
      // undo entry.
      try {
        notifyUndo(pageStore.getState().rootParentId, await setListStyle(blockId, style))
        settleStyle(true)
      } catch (err) {
        settleStyle(false)
        logger.error('BlockTree', 'setListStyle (turn-into) failed', { blockId }, err)
        notify.error(t('slash.turnIntoFailed'))
        return true
      }
      if (style !== 'none') await clearTaskStates(pageStore, [blockId])
      return true
    },
    [pageStore, edit, splitBlock, rootParentId, t],
  )
  /** The writes of one action on this tree's blocks: one undo step, that of the tree undo acts on. */
  const asOneStep = useCallback(
    (writes: () => Promise<void>) => {
      markTreeInteracted(pageStore)
      return holdUndoWhile(rootParentId, writes)
    },
    [pageStore, rootParentId],
  )
  /** "Turn into" from the block menu, on its one block or the selection. */
  const turnBlocksInto = useCallback(
    (ids: string[], blockType: BlockTypeToken, calloutType?: string) =>
      asOneStep(async () => {
        let changed = false
        for (const id of ids) changed = (await convertBlock(id, blockType, calloutType)) || changed
        if (changed) await load()
      }),
    [asOneStep, convertBlock, load],
  )
  const handleTurnInto = useCallback(
    (blockId: string, blockType: BlockTypeToken, calloutType?: string) =>
      turnBlocksInto([blockId], blockType, calloutType),
    [turnBlocksInto],
  )

  // Duplicate a block and its subtree, inserting the copy right after the
  // original at the same depth. The chord and the context-menu row fire with the
  // editor still mounted and the backend copies the stored rows, so the pending
  // content commit lands first.
  const handleDuplicate = useCallback(
    async (blockId: string) => {
      await flushActiveDraft()
      await pageStore.getState().duplicateBlock(blockId)
    },
    [pageStore],
  )

  // ── Scroll container ref (for auto-scroll during drag) ──────────────
  const scrollContainerRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    scrollContainerRef.current = document.getElementById('main-content')
  }, [])

  // A move or a drop that lands shown blocks in a folded
  // section unfolds it, as Enter does.
  const landing = useCallback(
    <A extends unknown[], R>(move: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        const before = pageStore.getState().blocks
        const result = await move(...args)
        unfoldLanded(before, pageStore.getState().blocks)
        return result
      },
    [pageStore, unfoldLanded],
  )

  const { onCreatePage } = resolve
  const moveOwnBlocks = useCallback(
    (ids: string[], pick: PagePick, leaveLink: boolean, createPage = onCreatePage) => {
      const carried = ids.flatMap((id) => [id, ...foldedSiblings(id)])
      return moveToPickedPage({
        pageStore,
        ids,
        carried,
        pick,
        leaveLink,
        onCreatePage: createPage,
      })
    },
    [onCreatePage, pageStore, foldedSiblings],
  )
  const moveToDay = useCallback(
    (ids: string[], day: string) => {
      const move = async () => {
        const scope = requireActiveScope(useSpaceStore.getState().currentSpaceId ?? '')
        const page = unwrap(await commands.getJournalPageByDate(day, scope))
        await moveOwnBlocks(ids, page ? { id: page.id, title: day } : { create: day }, false)
      }
      // From the drop on, so that Ctrl+Z pressed at once waits for the move and takes it back.
      holdUndoWhile(pageStore.getState().rootParentId, move).catch((err: unknown) => {
        logger.error('BlockTree', 'moving lines to another day failed', { ids, day }, err)
        notify.error(t('error.moveBlockFailed'))
      })
    },
    [moveOwnBlocks, pageStore, t],
  )

  // ── DnD hook (needs handleFlush + collapsedVisible) ────────────────
  // When zoomed, the DnD projection's root is the zoomed block, not the page
  // root: `zoomedVisible` rebases `depth` to 0 at its children but keeps real
  // `parent_id`s, so a depth-0 drop must resolve to the zoomed block. Passing
  // the page `rootParentId` made every in-place reorder look like a reparent.
  const dnd = useBlockDnD({
    blocks,
    collapsedVisible: zoomedVisible,
    rootParentId: zoomedBlockId ?? rootParentId,
    rovingEditor,
    // The global multi-selection, so dragging a selected block moves the whole
    // selection (the hook collapses it to roots + branches on >1).
    selectedBlockIds,
    handleFlush,
    setFocused,
    reorder: useMemo(() => landing(reorder), [landing, reorder]),
    moveToParent: useMemo(() => landing(moveToParent), [landing, moveToParent]),
    moveBlocks: useMemo(() => landing(moveBlocks), [landing, moveBlocks]),
    foldedSiblings,
    scrollContainerRef,
    moveToDay,
  })

  // A drag is work in this tree, so Ctrl+Z on a journal day takes it back.
  useEffect(() => {
    if (dnd.activeId !== null) markTreeInteracted(pageStore)
  }, [dnd.activeId, pageStore])

  // (`beforeCollapse` is registered via `dispatch.on(...)` below.)

  // ── Clear focus when zoom changes and focused block is outside view ──
  useEffect(() => {
    if (zoomedBlockId === null) return // root view — all blocks visible
    const { focusedBlockId: fid } = useBlockStore.getState()
    if (!fid) return
    const descendants = getDragDescendants(blocks, zoomedBlockId)
    if (!descendants.has(fid)) {
      handleFlush()
      setFocused(null)
    }
  }, [zoomedBlockId, blocks, handleFlush, setFocused])

  // ── Late-bound editor-event handler registration ────────────────────
  // The consuming hooks (`useRovingEditor`, `useBlockCollapse`,
  // `useBlockNavigateToLink`) captured stable `dispatch.thunks` earlier;
  // registering here publishes the real handlers into the dispatch hook's refs
  // in one post-commit layout effect, the concurrent-rendering-safe
  // replacement for writing refs during render.
  //
  // Is an unlocked embed borrowing this tree's editable row right now, for a
  // block that is not ours? Both terms are load-bearing: `focusedBlockId` is
  // null for a focus on another page's block AND for one this store has not
  // loaded yet (ordinary during an async page load, which would disarm the
  // page's own chords), while `activeEmbed` alone is true for an embed whose
  // rows this tree owns (a same-page embed), where the callbacks are correct.
  const rovingBlockIsForeign =
    useSyncExternalStore(subscribeActiveEmbed, getActiveEmbed) != null && focusedBlockId == null
  const ownsRovingBlock = !rovingBlockIsForeign
  // The slash commands write through the host page store, so on a foreign block
  // the IPC commits while the optimistic update no-ops (a write with no UI
  // trace until reload) and the undo entry is filed under the wrong page: they
  // only say why nothing happens. A typed checkbox or list marker writes
  // through the block's own store (`typedBlock`).
  dispatch.on('flush', handleFlush)
  dispatch.on('slashCommand', (item) => {
    if (ownsRovingBlock) void handleSlashCommand(item)
    else notify.info(t('embed.editHint'))
  })
  dispatch.on('checkbox', handleCheckboxSyntax)
  dispatch.on('listStyle', handleListStyleSyntax)
  // No `propertySelect` handler is registered: the `::` picker inserts the
  // `key:: ` inline text, and the save-time parser in `useBlockFlush` commits
  // the `key:: value` line to the property system when the block flushes. The
  // default no-op `propertySelect` thunk stays wired via `onPropertySelect`.
  // beforeCollapse — rescue focus (flush + clear) when what the block folds
  // (its subtree, a heading's section) holds the focused block.
  dispatch.on('beforeCollapse', (blockId: string) => {
    if (!focusedBlockId) return
    const index = blocks.findIndex((b) => b.id === blockId)
    const focused = blocks.findIndex((b) => b.id === focusedBlockId)
    if (index !== -1 && focused > index && focused < foldEnd(outlineOf(blocks), index)) {
      handleFlush()
      setFocused(null)
    }
  })

  // `rovingEditorRef` carries the editor handle to consumers that captured it
  // earlier (`useBlockNavigateToLink`, etc.). Synced post-commit, since writing
  // it during render would publish a handle from a render that never committed.
  // No dependency array on purpose: the sync must track every commit.
  // (`handleNavigateRef` is owned by `useBlockNavigateToLink`.)
  useLayoutEffect(() => {
    rovingEditorRef.current = rovingEditor
  })

  // What was opened from the block gives it the caret back, or a link picked in the palette. A
  // page opened from there unmounts this tree first: the store it left is still the block's.
  const dropIfBlank = useCallback(
    async (blockId: string, spaceId: string | null) => {
      await heldBlockLetGo(blockId)
      const dropped = deleteBlockIfLeakedEmpty({
        blockId,
        zoomedBlockId,
        spaceId,
        remove: removeLeftEmpty,
        whenEditsSettle: pageStore.getState().whenEditsSettle,
        readBlocks: () => pageStore.getState().blocks,
        isPageTruncated: () => pageStore.getState().truncatedTotal !== null,
        // A click away and straight back during the metadata probe must not
        // delete the block out from under a caret that is already back in it.
        isStillBlurred: () => useBlockStore.getState().focusedBlockId !== blockId,
      })
      // The page left and opened again meanwhile reads again after it.
      if (rootParentId !== null) trackPageFlush(rootParentId, dropped)
      await dropped
    },
    [removeLeftEmpty, pageStore, rootParentId, zoomedBlockId],
  )

  // A view change taken while a block is edited (Back, Focus search) unmounts
  // the tree with no blur, so the leave runs here, while the editor is alive:
  // a layout cleanup runs before the editor's own teardown. An
  // embedded row is another page's and keeps its own unmount save. A block
  // already left (a modal took focus, then wrote the block through the store)
  // is not edited, and its stale editor must not write over that.
  // The space of these blocks: a switch to another one unmounts the tree after it.
  const [ownSpaceId] = useState(() => useSpaceStore.getState().currentSpaceId)
  const leaveOnUnmount = useEffectEvent(() => {
    const re = rovingEditorRef.current
    const id = re?.activeBlockId ?? null
    if (re && storeOwnsBlock(pageStore, id) && useBlockStore.getState().focusedBlockId === id) {
      persistUnmount(re, id, edit, splitBlock, rootParentId, pageStore)
    }
    if (rootParentId === null) return
    // After the leave: the block it saves is not sent a second time.
    saveUnsavedEdits(rootParentId, pageStore)
    // The focus leaves the block after the tree is gone, so the cleanup on a focus change never
    // hears of it. Another view of the page that mounts meanwhile reads it again once this is done.
    if (id === null || preserveEmptyBlockIds.current.has(id)) return
    if (isLeakedEmptyCandidate({ blocks: pageStore.getState().blocks, blockId: id, zoomedBlockId }))
      trackPageFlush(rootParentId, dropIfBlank(id, ownSpaceId))
  })
  useLayoutEffect(() => () => leaveOnUnmount(), [])

  // ── Draft discard callback (Discard, caret split) ─────────────────────
  const handleDiscardDraft = useCallback((blockId: string) => void dropDraft(blockId), [])

  // A move steps over a folded heading and its section, and a folded
  // heading's move carries its section, as their drags do (`foldedMove`).
  const moveOver = useCallback(
    async (id: string, direction: -1 | 1): Promise<boolean> => {
      const move = foldedMove(pageStore.getState().blocks, id, direction)
      if (move === 'stay') return false
      if (move === null) return direction < 0 ? moveUp(id) : moveDown(id)
      return moveBlocks(move.ids, move.parentId, move.index)
    },
    [foldedMove, moveUp, moveDown, moveBlocks, pageStore],
  )

  // A folded heading's indent and outdent take its section.
  const indentOver = useCallback(
    async (id: string, direction: 'in' | 'out'): Promise<boolean> => {
      const move = foldedIndent(pageStore.getState().blocks, id, direction)
      if (move === 'stay') return false
      if (move === null) return direction === 'in' ? indent(id) : dedent(id)
      return moveBlocks(move.ids, move.parentId, move.index)
    },
    [foldedIndent, indent, dedent, moveBlocks, pageStore],
  )

  // The bulk menu's Indent, Outdent, Move up and Move down run once on the
  // selection's roots, one batch per run of adjacent siblings. Outdent and Move
  // down go last run first, and each run is planned on the rows as they then
  // stand, so the runs keep their order. A move steps over a folded heading
  // and its section, as one block's does (`moveOver`). One undo takes them all back.
  const moveSelection = useCallback(
    (ids: string[], kind: SelectionMoveKind) =>
      asOneStep(async () => {
        handleFlush()
        // A folded heading takes the siblings its fold hides, as its own move does.
        const runs = selectionRuns(
          pageStore.getState().blocks,
          ids.flatMap((id) => [id, ...foldedSiblings(id)]),
        )
        const moveRun = landing(moveBlocks)
        let moved = false
        for (const run of kind === 'dedent' || kind === 'down' ? runs.toReversed() : runs) {
          const rows = pageStore.getState().blocks
          const move = planRunMove(rows, run, kind, foldedSiblings)
          if (move === null) continue
          const parent = rows.find((b) => b.id === move.parentId)
          if (kind === 'indent' && parent && run.some((id) => indentTooDeep(rows, id, parent))) {
            notify.error(t('error.maxNestingReached'), { id: 'max-nesting-reached' })
            break
          }
          if (!(await moveRun(move.ids, move.parentId, move.index))) break
          moved = true
        }
        announce(t(moved ? SELECTION_MOVED_KEYS[kind] : 'announce.moveFailed'))
      }),
    [asOneStep, handleFlush, pageStore, foldedSiblings, landing, moveBlocks, t],
  )
  // Selected blocks go with those of the journal's other days, all to the one page made. Those on
  // the page picked stay where they are, and those that could not be moved stay selected.
  const moveBlocksToPage = useCallback(
    async (ids: string[], pick: PagePick, leaveLink: boolean) => {
      const edited = useBlockStore.getState().focusedBlockId
      const shown = zoomedVisible.map(({ id }) => id)
      const others = sharesBeside(rootParentId, ids)
      let target = pick
      const createPage = async (title: string) => {
        const id = await onCreatePage(title)
        target = { id, title }
        return id
      }
      const isThere = (pageId: string | null) => 'id' in target && target.id === pageId
      const failed: string[] = []
      if (!isThere(rootParentId) && !(await moveOwnBlocks(ids, pick, leaveLink, createPage))) {
        // The page to make was not made: there is nowhere for the others to go.
        if (!('id' in target)) return
        failed.push(...ids)
      }
      for (const share of others) {
        if (isThere(share.pageId) || (await share.onMoveTo(target, leaveLink))) continue
        failed.push(...share.selectedBlockIds)
      }
      setSelected(failed)
      // Once its block has gone, the caret goes on in the block after it, or else before it.
      const { blocksById: left } = pageStore.getState()
      const now = useBlockStore.getState().focusedBlockId
      if (edited === null || left.has(edited) || (now !== null && now !== edited)) return
      const at = shown.indexOf(edited)
      const after = shown.slice(at + 1).find((id) => left.has(id))
      const next = after ?? shown.slice(0, at).findLast((id) => left.has(id)) ?? null
      rovingEditorRef.current?.unmount()
      setFocused(next)
      if (next === null) return
      rovingEditorRef.current?.mount(next, left.get(next)?.content ?? '', {
        cursorPlacement: after === undefined ? 'end' : 'start',
      })
    },
    [onCreatePage, rootParentId, moveOwnBlocks, setSelected, pageStore, zoomedVisible, setFocused],
  )
  const handleTurnIntoPage = useCallback(
    async (blockId: string) => {
      const editing = rovingEditorRef.current?.activeBlockId === blockId
      if (editing) {
        await flushActiveDraft()
        handleFlush()
        setFocused(null)
      }
      await turnIntoPage(pageStore, blockId, onCreatePage, foldedSiblings(blockId))
      if (!editing || useBlockStore.getState().focusedBlockId !== null) return
      setFocused(blockId)
      const content = pageStore.getState().blocksById.get(blockId)?.content ?? ''
      rovingEditorRef.current?.mount(blockId, content, { cursorPlacement: 'end' })
    },
    [handleFlush, setFocused, pageStore, onCreatePage, foldedSiblings],
  )
  const cycleSelectionPriority = useCallback(
    (ids: string[]) =>
      asOneStep(async () => {
        await cyclePriorityOnBlocks(pageStore, rootParentId, ids)
      }),
    [asOneStep, pageStore, rootParentId],
  )
  // One block at a time: the batch command makes no repeats of a task that gets done.
  const cycleSelectionTodo = useCallback(
    (ids: string[]) =>
      asOneStep(async () => {
        for (const id of ids) await handleToggleTodo(id)
      }),
    [asOneStep, handleToggleTodo],
  )
  /** Fold or unfold those of `ids` that can; with no `fold`, unfold them once all are folded. */
  const foldSelection = useCallback(
    (ids: string[], fold?: boolean) => {
      const foldable = visibleIds.filter((id) => ids.includes(id) && foldableSet.has(id))
      const folding = fold ?? foldable.some((id) => !collapsedIds.has(id))
      for (const id of foldable) if (collapsedIds.has(id) !== folding) toggleCollapse(id)
    },
    [visibleIds, foldableSet, collapsedIds, toggleCollapse],
  )

  // ── Keyboard handlers hook ─────────────────────────────────────────
  // The keyboard mounts above the property batch, so it reads it through the provider's ref.
  const batchPropertiesRef = useRef<BatchPropertiesPeek>(null)
  const listStyleOf = useCallback(
    (blockId: string) => listStyleFromRows(batchPropertiesRef.current?.peek(blockId)),
    [],
  )
  const loadProperties = useCallback(
    async (blockIds: readonly string[]) => batchPropertiesRef.current?.load(blockIds),
    [],
  )
  const {
    handleFocusPrev,
    handleFocusNext,
    handlePageStep,
    handleFocusEdge,
    handleDeleteBlock,
    handleIndent: handleIndentKey,
    handleDedent: handleDedentKey,
    handleMoveUp,
    handleMoveDown,
    handleIndentById,
    handleDedentById,
    handleMoveUpById,
    handleMoveDownById,
    handleMergeWithPrev,
    handleMergeWithNext,
    handleMergeById,
    handleEnterSave,
    handleEscapeSave,
  } = useBlockActionOrchestration({
    focusedBlockId,
    // The hook's document-order neighbour lookups (focus-prev/next, delete's
    // last-block guard, merge-with-prev's target) stay within the rendered rows,
    // as `useBlockDnD` and `visibleIds` do: the un-zoomed `collapsedVisible`
    // let arrow keys and Backspace-merge mount the roving editor on a row
    // outside the zoomed subtree. `zoomedVisible` is `collapsedVisible` when not
    // zoomed. `blocks` stays the full flat tree: the blank-block delete's
    // `planChildReparent` needs a collapsed block's hidden children.
    collapsedVisible: zoomedVisible,
    blocks,
    // `zoomedVisible` stops at the mount cap, so focus-next walks past it: mount
    // the next batch and hand back its first row, as the jump path does. A whole
    // `MOUNT_LIMIT_STEP`, not one row, since each reveal rebuilds
    // `mountCapExcludedIds` over the full page.
    revealNextMounted: useCallback(() => {
      const next = uncappedZoomedVisible[zoomedVisible.length]
      if (!next) return null
      revealIndex(zoomedVisible.length + MOUNT_LIMIT_STEP - 1)
      return next
    }, [uncappedZoomedVisible, zoomedVisible.length, revealIndex]),
    revealLast: useCallback(() => {
      revealIndex(uncappedZoomedVisible.length - 1)
      return uncappedZoomedVisible.at(-1) ?? null
    }, [uncappedZoomedVisible, revealIndex]),
    rovingEditor,
    listStyleOf,
    setFocused,
    setSelected,
    handleFlush,
    pageStore,
    // The store's `remove` swallows its own errors (it logs + toasts and
    // resolves void, never rejects). Verify the block actually left the store
    // and THROW if not, so the hook's failure paths are live.
    remove: useCallback(
      async (id: string, options?: DeleteBlockOptions) => {
        await remove(id, options)
        if (pageStore.getState().blocksById.has(id)) {
          throw new Error('remove incomplete: block still present after delete')
        }
      },
      [remove, pageStore],
    ),
    // Deleting a blank block reparents its children onto the row above BEFORE
    // removing it, so the cascade cannot soft-delete the subtree. `moveBlocks`
    // swallows its own errors, so a partial move failure would resolve "ok" and
    // let `remove` cascade-delete the children that did not move. Verify
    // against the reloaded tree that every requested child sits under the new
    // parent, and THROW if not, so the delete is skipped.
    moveBlocks: useCallback(
      async (ids: string[], newParentId: string | null, newIndex: number) => {
        await moveBlocks(ids, newParentId, newIndex)
        const fresh = pageStore.getState().blocks
        const byId = new Map(fresh.map((b) => [b.id, b]))
        const stranded = ids.filter((id) => {
          const b = byId.get(id)
          // A child that vanished or whose parent is still NOT the target was
          // not (fully) reparented — treat as a failed move so the delete aborts.
          return !b || (b.parent_id ?? null) !== newParentId
        })
        if (stranded.length > 0) {
          throw new Error(`reparent incomplete: ${stranded.length} block(s) not under new parent`)
        }
      },
      [moveBlocks, pageStore],
    ),
    splitOff,
    // The sub-blocks or section a joined block brings would be hidden under a folded one.
    mergeInto: useCallback(
      (...args: Parameters<typeof mergeInto>) => {
        const [blockId, intoId] = args
        if (foldableSet.has(blockId)) expandBlock(intoId)
        return mergeInto(...args)
      },
      [mergeInto, foldableSet, expandBlock],
    ),
    indent: useMemo(() => landing((id: string) => indentOver(id, 'in')), [landing, indentOver]),
    dedent: useMemo(() => landing((id: string) => indentOver(id, 'out')), [landing, indentOver]),
    moveUp: useMemo(() => landing((id: string) => moveOver(id, -1)), [landing, moveOver]),
    moveDown: useMemo(() => landing((id: string) => moveOver(id, 1)), [landing, moveOver]),
    createBelow,
    createAbove,
    isFoldedParent: useCallback(
      (id: string) => collapsedIds.has(id) && foldableSet.has(id),
      [collapsedIds, foldableSet],
    ),
    // Enter at the end of a block whose children show opens the first of them, right
    // under the caret, as in page mode. A folded heading's section opens (`handleEnter`),
    // so its children show too.
    firstChildOnEnter: useCallback(
      (id: string) => hasChildrenSet.has(id) && (!collapsedIds.has(id) || isFoldedHeading(id)),
      [collapsedIds, isFoldedHeading, hasChildrenSet],
    ),
    preserveEmptyBlockIds,
    discardDraft: handleDiscardDraft,
    t,
  })

  const handleEnter = useCallback(() => {
    const { editor } = rovingEditor
    if (editor !== null && fenceToCode(editor.state, editor.view.dispatch)) return undefined
    if (focusedBlockId !== null) unfoldHeading(focusedBlockId)
    return handleEnterSave()
  }, [focusedBlockId, unfoldHeading, handleEnterSave, rovingEditor])
  dispatch.on('nextBlock', () => (ownsRovingBlock ? () => void handleEnter() : null))

  // Zooming into the block being edited takes its row, and the editor with it,
  // out of the pane: the caret goes on to the first line inside (a leaf's is
  // seeded, and focused, by `useBlockZoomEmptySeed`), and Escape out brings it back.
  const zoomedFromEditorRef = useRef<string | null>(null)
  const handleZoomFromRow = useCallback(
    (blockId: string) => {
      const editing = useBlockStore.getState().focusedBlockId === blockId
      zoomedFromEditorRef.current = editing ? blockId : null
      if (editing) {
        handleFlush()
        const child = pageStore.getState().blocks.find((b) => b.parent_id === blockId)
        setFocused(child?.id ?? null)
        if (child) {
          rovingEditorRef.current?.mount(child.id, child.content ?? '', {
            cursorPlacement: 'start',
          })
        }
      }
      handleZoomIn(blockId)
    },
    [handleFlush, handleZoomIn, pageStore, setFocused],
  )
  // Not for the row's reference count: a heading's references list where it is zoomed into.
  const handleZoomKey = useCallback(
    (blockId: string) => {
      if (foldsOnlyBeside(pageStore.getState().blocks, blockId)) return
      handleZoomFromRow(blockId)
    },
    [pageStore, handleZoomFromRow],
  )
  const handleZoomOutKey = useCallback(() => {
    zoomToRoot()
    if (zoomedBlockId !== null && zoomedFromEditorRef.current === zoomedBlockId) {
      setFocused(zoomedBlockId)
    }
  }, [zoomToRoot, zoomedBlockId, setFocused])

  // ── Multi-selection handler (Ctrl+Click / Shift+Click) ──────────────
  const handleSelect = useCallback(
    (blockId: string, mode: 'toggle' | 'range') => {
      if (mode === 'toggle') {
        toggleSelected(blockId)
      } else {
        // Slice against the rendered rows only: the full `blocks` list pulled
        // every collapsed/zoomed-out block between the two clicks into the
        // selection. Read the visible ids from the render-synced ref so this
        // callback stays referentially stable across edits (per-row React.memo).
        rawRangeSelect(blockId, rowsAround(blockId, visibleIdsRef.current))
      }
    },
    [toggleSelected, rawRangeSelect],
  )

  // ── Focused-block command handlers ──────────────────────────────────
  // Stable identities feeding the document-level `useBlockKeyboard` listener;
  // each runs its action against the currently focused block.
  const {
    handleToggleFocusedTodo,
    handleToggleFocusedCollapse,
    handleShowFocusedProperties,
    handleShowFocusedHistory,
    handleDuplicateFocused,
    handleTurnIntoFocused,
  } = useFocusedBlockActions({
    focusedBlockId,
    handleToggleTodo,
    toggleCollapse,
    handleShowProperties,
    handleShowHistory,
    handleDuplicate,
    rovingEditor,
  })

  // The structural chords are confined to blocks this tree's store owns. Every
  // callback below acts through the host page store, so with the roving editor
  // in an unlocked embed's row (a block on another page) Enter would split and
  // Backspace merge against a store that does not hold it: the optimistic write
  // no-ops while the IPC lands, and `createBelow` places the new sibling on the
  // wrong page. Plain typing and TipTap's own formatting keymap never route
  // through here: text edits inside an embed, restructuring only on the source
  // page.
  const embedRowEditor = useEmbedRowEditorValue(rovingEditor)
  const handlePageHistory = useBlockPageHistory({
    rovingEditorRef,
    rootParentId,
    pageStore,
    visibleIdsRef,
    preserveEmptyBlockIdsRef: preserveEmptyBlockIds,
    edit,
    splitBlock,
  })
  // The keymap stays attached on a foreign block and every action goes inert.
  // Detaching it removes the interception, not the behaviour: ProseMirror then
  // inserts a paragraph itself, which `runUnmountFlush`'s `shouldSplitOnBlur`
  // turns into a real split of the source block. The bindings `preventDefault()`
  // before they call back, so attached-and-inert swallows the chord.
  // Shift+Arrow past the block's edge: this block and its neighbour,
  // then on as block selection. The keymap flushes first.
  const handleSelectWithNeighbour = useCallback(
    (direction: 'up' | 'down') => {
      if (!focusedBlockId) return
      setSelected([focusedBlockId])
      extendSelection(direction, visibleIds)
    },
    [focusedBlockId, setSelected, extendSelection, visibleIds],
  )
  const handleSelectAllBlocks = useCallback(
    () => rawSelectAll(selectAllIds),
    [rawSelectAll, selectAllIds],
  )
  const {
    copy: handleCopy,
    copyAtCaret,
    pasteOver,
  } = useBlockCopy({
    pageStore,
    visibleIds,
    rovingEditorRef,
    editorLoaded,
    setFocused,
    clearSelected,
  })
  useBlockDragSelect(pageStore)
  useBlockKeyboard(
    rovingEditor.editor,
    ownsRovingBlock
      ? {
          onFocusPrev: handleFocusPrev,
          onFocusNext: handleFocusNext,
          onPageStep: handlePageStep,
          onFocusEdge: handleFocusEdge,
          onSelectWithNeighbour: handleSelectWithNeighbour,
          onDeleteBlock: handleDeleteBlock,
          onIndent: handleIndentKey,
          onDedent: handleDedentKey,
          onMoveUp: handleMoveUp,
          onMoveDown: handleMoveDown,
          onFlush: handleFlush,
          onMergeWithPrev: handleMergeWithPrev,
          onMergeWithNext: handleMergeWithNext,
          onEnterSave: handleEnter,
          onEscapeSave: handleEscapeSave,
          onToggleTodo: handleToggleFocusedTodo,
          onToggleCollapse: handleToggleFocusedCollapse,
          onShowProperties: handleShowFocusedProperties,
          onShowHistory: handleShowFocusedHistory,
          onDuplicate: handleDuplicateFocused,
          onTurnInto: handleTurnIntoFocused,
          onFollowLink: handleNavigateAction,
          onPageHistory: handlePageHistory,
          onCopyBlock: copyAtCaret,
          onSelectAllBlocks: handleSelectAllBlocks,
        }
      : INERT_BLOCK_KEYBOARD_CALLBACKS,
  )

  // ── Extracted event listeners (custom DOM events from toolbar) ───────
  useBlockTreeEventListeners({
    focusedBlockId,
    rootParentId,
    handleToggleTodo,
    handleTogglePriority,
    handleShowProperties,
    handleOpenQueryBuilder: openQueryBuilder,
    handleOpenEmojiPicker: openEmojiPicker,
    listStyleOf,
    loadProperties,
    rovingEditor,
    datePickerCursorPos,
    setDatePickerMode,
    setDatePickerOpen,
    pageStore,
    t,
  })

  // ── Empty-block cleanup: drop a leaked empty block on focus-leave ───
  // Drops an empty block a user left behind. The decision is the shared
  // predicate in `empty-block-cleanup.ts` (the backend boot sweep uses the same
  // one), which carries the "carries nothing" metadata probe and the
  // window-blur guard. The delete goes through the store's `remove`, the action
  // that appends the op, never a store poke.
  useEffect(() => {
    const prevId = prevFocusedRef.current
    prevFocusedRef.current = focusedBlockId
    if (!prevId || prevId === focusedBlockId) return

    // A reload kept this block's old text while it held focus. Left with nothing
    // typed, show the synced text before the next edit mounts the old one. The
    // store's copy is stale, so it can't judge emptiness either.
    const stale = pageStore.getState().staleFocusedBlock
    if (
      stale?.id === prevId &&
      pageStore.getState().blocksById.get(prevId)?.content === stale.content
    ) {
      void load()
      return
    }

    // A block deliberately left blank by one step of an interaction that will
    // write back into it: the source of an Enter with all its text selected (deleting it
    // would make the keystroke a visible no-op), a block whose only text was a
    // `/query` / `/assignee` / `/voice` trigger a dialog consumed, one the editor
    // left to run the page's undo, or one Backspace is already deleting.
    // `handleEnterSave`, `handleDeleteBlock`, `useBlockDialogs` and
    // `useBlockPageHistory` register the ids; this is the single consumption point.
    if (preserveEmptyBlockIds.current.delete(prevId)) return

    void dropIfBlank(prevId, useSpaceStore.getState().currentSpaceId)
  }, [focusedBlockId, dropIfBlank, pageStore, load])

  // ── Extracted keyboard shortcuts (document-level keydown listeners) ─
  useBlockTreeKeyboardShortcuts({
    focusedBlockId,
    pageStore,
    foldableSet,
    selectAllIds,
    // Shift+Arrow range-select steps through the rendered list, so it matches
    // what the user sees and respects collapsed/zoomed visibility.
    visibleIds,
    toggleCollapse,
    rawSelectAll,
    extendSelection,
    moveCursor,
    toggleSelected,
    clearSelected,
    handleFlush,
    setFocused,
    handleToggleTodo,
    handleSlashCommand,
    rovingEditor,
    datePickerCursorPos,
    setDatePickerMode,
    setDatePickerOpen,
    zoomedBlockId,
    zoomToRoot: handleZoomOutKey,
    zoomIn: handleZoomKey,
  })
  useTickedBlockKeys({
    pageStore,
    visibleIds,
    inTurn,
    onMove: moveSelection,
    onCycleTodo: cycleSelectionTodo,
    onSetPriority: handleBatchSetPriority,
    onCyclePriority: cycleSelectionPriority,
    onTurnInto: turnBlocksInto,
    onFold: foldSelection,
    onDelete: handleBatchDelete,
    onDuplicate: handleDuplicate,
    onZoomIn: handleZoomKey,
    onShowProperties: handleShowProperties,
    onShowHistory: handleShowHistory,
  })
  useBlockPaste(pageStore, zoomedBlockId ?? rootParentId, handleCopy, pasteOver)

  // ── Click on whitespace within block tree closes editor ──
  const handleContainerPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.target !== e.currentTarget) return
      const { focusedBlockId: fid } = useBlockStore.getState()
      if (!fid) return
      // If the editor DOM still has focus, blur it so EditableBlock's
      // handleBlur fires the normal save-and-close path.
      const proseMirror = document.querySelector('.ProseMirror')
      if (proseMirror?.contains(document.activeElement)) {
        ;(document.activeElement as HTMLElement)?.blur()
      } else {
        // Editor is mounted but already unfocused — flush (save + split) before closing
        handleFlush()
        setFocused(null)
      }
    },
    [handleFlush, setFocused],
  )

  // ── Active item for DragOverlay ────────────────────────────────────
  const activeBlock = dnd.activeId ? (blocksById.get(dnd.activeId) ?? null) : null
  // How many blocks the drag is moving, shown as a badge on the overlay. Counted
  // over the full `blocks` list, not `collapsedVisible`: dragging a collapsed
  // parent moves its whole subtree. A multi-select drag counts every selection
  // root plus its subtree (roots are de-nested, so subtrees don't overlap).
  // Memoised: BlockTree re-renders on every drag-move while `blocks` and
  // `activeId` are stable, so the O(n) scan must not run per pointer move.
  const draggingCount = useMemo(() => {
    if (!dnd.activeId) return 1
    if (dnd.isMultiDrag) {
      return dnd.dragRoots.reduce(
        (sum, rootId) => sum + getDragDescendants(blocks, rootId).size + 1,
        0,
      )
    }
    return getDragDescendants(blocks, dnd.activeId).size + 1
  }, [blocks, dnd.activeId, dnd.isMultiDrag, dnd.dragRoots])

  // dnd-kit's default screen-reader announcements read the raw block ULID.
  // Resolve a human-readable label, falling back to a generic "block" label,
  // never the id, when the block shows no text or the id can't be resolved
  // (e.g. the drop sentinel).
  const resolveDndBlockLabel = useCallback(
    (id: string | number | null | undefined): string => {
      if (id == null) return t('dnd.genericBlock')
      return shownText(blocksById.get(String(id))?.content ?? '') || t('dnd.genericBlock')
    },
    [blocksById, t],
  )

  const dndAnnouncements = useMemo<Announcements>(
    () => ({
      onDragStart: ({ active }) => t('dnd.pickedUp', { block: resolveDndBlockLabel(active.id) }),
      onDragOver: ({ active, over }) => {
        // The block's own place, at the pick-up and between two others.
        if (over?.id === active.id) return undefined
        return over
          ? t('dnd.movedOver', {
              block: resolveDndBlockLabel(active.id),
              target: resolveDndBlockLabel(over.id),
            })
          : t('dnd.movedOutside', { block: resolveDndBlockLabel(active.id) })
      },
      onDragEnd: ({ active, over }) =>
        over
          ? t('dnd.dropped', {
              block: resolveDndBlockLabel(active.id),
              target: resolveDndBlockLabel(over.id),
            })
          : t('dnd.droppedOutside', { block: resolveDndBlockLabel(active.id) }),
      onDragCancel: ({ active }) => t('dnd.cancelled', { block: resolveDndBlockLabel(active.id) }),
    }),
    [resolveDndBlockLabel, t],
  )

  const dndScreenReaderInstructions = useMemo<ScreenReaderInstructions>(
    () => ({ draggable: t('dnd.screenReaderInstructions') }),
    [t],
  )

  // dnd-kit renders its screen-reader instructions and live region into this
  // container. `data-find-skip` keeps its always-present hidden helper text
  // (which mentions "block") out of the in-page-find scan so it can't inflate
  // match counts.
  const [dndA11yContainer] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null
    const el = document.createElement('div')
    el.setAttribute('data-find-skip', '')
    return el
  })
  useEffect(() => {
    if (!dndA11yContainer) return
    document.body.append(dndA11yContainer)
    return () => {
      dndA11yContainer.remove()
    }
  }, [dndA11yContainer])

  const dndAccessibility = useMemo(
    () => ({
      announcements: dndAnnouncements,
      screenReaderInstructions: dndScreenReaderInstructions,
      ...(dndA11yContainer ? { container: dndA11yContainer } : {}),
    }),
    [dndAnnouncements, dndScreenReaderInstructions, dndA11yContainer],
  )

  // ── Action / resolver bags published via context ────────
  // Memoised so descendants only re-render when callbacks change.
  // `void` adapts the async handlers to the bag's void-returning shape.
  const handleDuplicateAction = useCallback(
    (blockId: string) => void handleDuplicate(blockId),
    [handleDuplicate],
  )
  // The bar's delete.
  const deleteSelection = useCallback(async () => {
    const ids = useBlockStore.getState().selectedBlockIds
    await removeKeepingPlace(pageStore, visibleIdsRef.current, ids, handleBatchDelete)
    focusCursorRow({ preventScroll: true })
  }, [pageStore, handleBatchDelete])
  // A row's own delete, by swipe or menu. A deleted block left in the selection would keep the page
  // in selection mode, where a tap ticks a row, with no bar to end it.
  const handleDeleteRow = useCallback(
    async (blockId: string) => {
      const before = pageStore.getState().blocksById
      const refs = await removeKeepingPlace(
        pageStore,
        visibleIdsRef.current,
        [blockId],
        async () => {
          const removed = await remove(blockId)
          const after = pageStore.getState().blocksById
          const selected = useBlockStore.getState().selectedBlockIds
          const left = selected.filter((id) => after.has(id) || !before.has(id))
          if (left.length < selected.length) setSelected(left)
          return removed
        },
      )
      focusCursorRow({ preventScroll: true })
      return refs
    },
    [remove, pageStore, setSelected],
  )
  const handleOpenLinkInNewTab = useOpenLinkInNewTab(handleNavigate)
  const { blockActions, blockResolvers } = useBlockTreeContextBags({
    onNavigate: handleNavigateAction,
    onOpenLinkInNewTab: handleOpenLinkInNewTab,
    onDelete: handleDeleteRow,
    onIndent: handleIndentById,
    onDedent: handleDedentById,
    onMoveUp: handleMoveUpById,
    onMoveDown: handleMoveDownById,
    onMerge: handleMergeById,
    onToggleTodo: handleToggleTodo,
    onSetTodo: handleSetTodo,
    onTogglePriority: handleTogglePriority,
    onToggleCollapse: toggleCollapse,
    onShowHistory: handleShowHistory,
    onShowProperties: handleShowProperties,
    onOpenDatePicker: openDatePickerFor,
    onSetDueDate: setDueDate,
    onInsertEmoji: handleInsertEmoji,
    onZoomIn: handleZoomFromRow,
    onSelect: handleSelect,
    onTurnInto: handleTurnInto,
    onDuplicate: handleDuplicateAction,
    ...ON_SELECTION,
    onMoveToPage: openMoveToPage,
    onTurnIntoPage: handleTurnIntoPage,
    onCopy: handleCopy,
    onPaste: pasteFromClipboard,
    resolveBlockTitle: resolve.resolveBlockTitle,
    resolveTagName: resolve.resolveTagName,
    resolveBlockStatus: resolve.resolveBlockStatus,
    resolveTagStatus: resolve.resolveTagStatus,
  })

  // ── Batch attachment counts ─────────────────────────────
  // Single IPC that publishes block_id → count to all SortableBlock descendants,
  // replacing N per-row `listAttachments` IPCs for the badge count. Scoped to
  // the viewport window (`windowedBlocks`): a row scrolled into view resolves
  // then.
  const windowedBlockIds = useMemo(
    () => windowedBlocksWithFocus.map((b) => b.id),
    [windowedBlocksWithFocus],
  )

  // ── Batch block properties ──────────────────────────────────────────
  // Single `getBatchProperties` IPC published to every StaticBlock descendant,
  // so an image block reads image_width/alignment/caption from this page-wide
  // batch instead of a per-block IPC (N+1 on gallery / journal week/month
  // views). Windowed to the viewport, as the BatchAttachmentsProvider mount
  // above. The invalidation key mirrors AgendaResults: bump the refetch on every
  // `block:properties-changed` event and on space switch.
  //
  // Scoped, not the app-global counter: journal week/month views mount one tree
  // per day on the same event stream, and the global counter
  // (`useBlockPropertyEvents`) bumps for any block's edit anywhere.
  // `useScopedBlockPropertyEvents` bumps this tree's key only when the changed
  // block is owned by its own page store (`storeOwnsBlock`); a payload-less or
  // bulk event falls back to a blanket bump, so no invalidation is dropped.
  const ownsBlockForPropertyEvents = useCallback(
    (blockId: string) => storeOwnsBlock(pageStore, blockId),
    [pageStore],
  )
  const { invalidationKey: propertyInvalidationKey } = useScopedBlockPropertyEvents({
    ownsBlock: ownsBlockForPropertyEvents,
  })
  // Every completed load reads the batch again: a paste, an undo, a sync or an
  // MCP write changes properties with no event naming the block, then reloads.
  const batchPropertiesInvalidationKey = `${propertyInvalidationKey}|${currentSpaceId ?? ''}|${completedLoads}`

  // The page's reference counts, one read for the whole page.
  const refCounts = useBlockRefCounts(parentId ?? null)
  const blockTags = usePageBlockTags()

  // The skeleton covers only the store's first load. A reload (a sync, an MCP
  // write, an undo) keeps every row and the focused editor mounted.
  const firstLoad = isFirstLoad({ loading, blocks })
  if (firstLoad) {
    return (
      // Keep the headless editor host mounted across load toggles so the roving
      // editor instance persists. `editorSurface` is published once the runtime
      // chunk loads.
      <EditorSurfaceContext.Provider value={editorSurface}>
        {editorHost}
        <div
          className="block-tree-loading space-y-3 p-2"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- <output> takes phrasing content only, and this wraps <Skeleton>'s block rows
          role="status"
          aria-busy="true"
          aria-label={t('blockTree.loadingLabel')}
        >
          <Skeleton className="h-6 w-full rounded-sm" />
          <Skeleton className="h-6 w-5/6 rounded-sm" />
          <Skeleton className="h-6 w-4/6 rounded-sm" />
          <Skeleton className="h-6 w-full rounded-sm" />
        </div>
      </EditorSurfaceContext.Provider>
    )
  }

  const selectionBar = (
    <BlockBatchActionMenu
      pageId={rootParentId}
      selectedBlockIds={selectedBlockIds}
      words={selectedWords}
      batchInProgress={batchInProgress}
      batchDeleteConfirm={batchDeleteConfirm}
      onBatchSetTodo={handleBatchSetTodo}
      onBatchSetPriority={handleBatchSetPriority}
      onBatchSetDate={handleBatchSetDate}
      onBatchAddTag={handleBatchAddTag}
      onMoveToPage={() => openMoveToPage(selectedBlockIds)}
      onMoveTo={(pick, leaveLink) => moveOwnBlocks(selectedBlockIds, pick, leaveLink)}
      onCopy={(cut) => handleCopy(selectedBlockIds, cut)}
      onBatchDelete={deleteSelection}
      countInside={countInsideSelection}
      onSetBatchDeleteConfirm={setBatchDeleteConfirm}
      onClearSelection={clearSelected}
    />
  )

  return (
    <EditorSurfaceContext.Provider value={editorSurface}>
      {editorHost}
      {/* An unlocked embed renders its focused row through
          THIS tree's editable row, so the one roving instance (invariant 4)
          roves into the embed instead of a second editor being mounted
          there. Published beside the surface it needs, and `null` outside a
          BlockTree, which is what tells the container there is nothing to
          unlock into. */}
      <EmbedRowEditorContext.Provider value={embedRowEditor}>
        <BatchAttachmentsProvider blockIds={windowedBlockIds}>
          <BatchPropertiesProvider
            ref={batchPropertiesRef}
            blockIds={windowedBlockIds}
            invalidationKey={batchPropertiesInvalidationKey}
          >
            <BlockZoomBar
              pageId={rootParentId}
              breadcrumbs={zoomBreadcrumb}
              onNavigate={handleZoomIn}
              onZoomToRoot={zoomToRoot}
            />
            {/* The backend caps a page at PAGE_SUBTREE_MAX_BLOCKS; this
          non-blocking notice says the page is only partially displayed. */}
            {truncatedTotal != null && (
              <Alert tone="warning" className="mb-2" data-testid="page-truncated-notice">
                {t('blockTree.truncatedNotice', { shown: blocks.length, total: truncatedTotal })}
              </Alert>
            )}
            {selectionBar}
            <DndContext
              sensors={dnd.sensors}
              collisionDetection={dnd.collisionDetection}
              measuring={DND_MEASURING}
              // Disable dnd-kit's built-in edge auto-scroll: `useBlockDnD` already
              // runs the custom `useAutoScrollOnDrag` RAF loop against
              // #main-content, and the built-in one ignores
              // `prefers-reduced-motion`, defeating that loop's opt-out.
              autoScroll={false}
              onDragStart={dnd.handleDragStart}
              onDragMove={dnd.handleDragMove}
              onDragOver={dnd.handleDragOver}
              onDragEnd={dnd.handleDragEnd}
              onDragCancel={dnd.handleDragCancel}
              accessibility={dndAccessibility}
            >
              <BlockActionsProvider value={blockActions}>
                <BlockResolversProvider value={blockResolvers}>
                  <BlockRefCountsContext.Provider value={refCounts}>
                    <BlockTagsContext.Provider value={blockTags}>
                      <BlockListRenderer
                        visibleItems={dnd.visibleItems}
                        blocks={blocks}
                        loading={firstLoad}
                        rootParentId={rootParentId}
                        isZoomed={zoomedBlockId !== null}
                        onExitZoom={zoomToRoot}
                        focusedBlockId={focusedBlockId}
                        selectedBlockIds={selectedBlockIds}
                        cursorBlockId={cursorBlockId}
                        projected={dnd.projected}
                        activeId={dnd.activeId}
                        overId={dnd.overId}
                        dropAfter={dnd.dropAfter}
                        viewport={viewport}
                        rovingEditor={rovingEditor}
                        onContainerPointerDown={handleContainerPointerDown}
                        foldableSet={foldableSet}
                        collapsedIds={collapsedIds}
                        hiddenMountCount={hiddenMountCount}
                        onExpandMount={expandMountLimit}
                      />
                    </BlockTagsContext.Provider>
                  </BlockRefCountsContext.Provider>
                </BlockResolversProvider>
              </BlockActionsProvider>
              <BlockDndOverlay
                activeBlock={activeBlock}
                projected={dnd.projected}
                activeId={dnd.activeId}
                count={draggingCount}
                liftedTasks={dnd.liftedTasks}
                settles={dnd.dropSettles}
                liftedTop={dnd.liftedTop}
              />
            </DndContext>
            {/* Floating date picker for /DATE slash command */}
            {datePickerOpen && (
              <Suspense fallback={null}>
                <BlockDatePicker
                  mode={datePickerMode}
                  value={datePickerValue}
                  anchor={datePickerAnchor}
                  word={datePickerWord}
                  onSelect={(day) => {
                    if (day) void handleDatePick(day)
                  }}
                  onClose={() => setDatePickerOpen(false)}
                  onClear={() => void clearPickerDate()}
                />
              </Suspense>
            )}

            {/* Size grid for the /TABLE slash command, at the caret */}
            {tablePickerOpen && rovingEditor.editor && (
              <Suspense fallback={null}>
                <BlockTablePicker
                  editor={rovingEditor.editor}
                  onClose={() => setTablePickerOpen(false)}
                />
              </Suspense>
            )}

            {/* Template picker for the /TEMPLATE slash command, at the caret */}
            {TemplatePicker && (
              <TemplatePicker
                editor={rovingEditor.editor}
                templatePages={templatePages}
                onSelect={(templatePageId) => void handleTemplateSelect(templatePageId)}
                onClose={() => setTemplatePickerOpen(false)}
              />
            )}

            {/* Block-level dialog mounts: query builder, emoji picker,
          block-history sheet, property drawer. */}
            <BlockTreeDialogs
              queryBuilderOpen={queryBuilderOpen}
              setQueryBuilderOpen={setQueryBuilderOpen}
              handleQuerySave={handleQuerySave}
              emojiPickerOpen={emojiPickerOpen}
              setEmojiPickerOpen={setEmojiPickerOpen}
              handleEmojiSelect={(char) => insertEmoji(rovingEditor.editor, char)}
              voiceNoteBlockId={voiceNoteBlockId}
              setVoiceNoteBlockId={setVoiceNoteBlockId}
              meetingBlockId={meetingBlockId}
              setMeetingBlockId={setMeetingBlockId}
              onMeetingCreated={load}
              moveToPage={
                movingIds && {
                  // With blocks of other days it can be the page those go to.
                  excludedIds:
                    rootParentId === null || sharesBeside(rootParentId, movingIds).length > 0
                      ? movingIds
                      : [rootParentId, ...movingIds],
                  searchPages: resolve.searchPages,
                  onPick: (pick, leaveLink) => {
                    setMovingIds(null)
                    void moveBlocksToPage(movingIds, pick, leaveLink)
                  },
                  onClose: () => setMovingIds(null),
                }
              }
              historyBlockId={historyBlockId}
              setHistoryBlockId={setHistoryBlockId}
              propertyDrawerBlockId={propertyDrawerBlockId}
              setPropertyDrawerBlockId={setPropertyDrawerBlockId}
              propertyDrawerKey={propertyDrawerKey}
            />
          </BatchPropertiesProvider>
        </BatchAttachmentsProvider>
      </EmbedRowEditorContext.Provider>
    </EditorSurfaceContext.Provider>
  )
}
