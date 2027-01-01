/**
 * PageModeEditor — the page edited as one document, in place of the
 * block tree, the way source mode replaces it (`PageEditor`), for a page within
 * its cap (`page-mode-fit.ts`): ProseMirror renders the whole document.
 *
 * It saves continuously through the block commands (`page-save.ts`): after
 * typing stops (`CONTENT_COMMIT_DEBOUNCE_MS`), and in typing that does not stop
 * as often as block mode's draft (`DRAFT_MAX_LATENCY_MS`); on blur, on `flush`
 * (the mode switch, an export through `flushActiveDraft`), when the window is
 * hidden or closed, and on unmount (leaving the page). A switch whose save
 * failed stays here. Saves, and what changed elsewhere, take turns on one
 * chain. A reload of the page store (a sync, MCP, a page-level undo) is brought
 * into the document by id (`remote-patch.ts`); one that overlapped a save may
 * predate it, so the store is read again first. A save a write refused reads
 * the page again and saves once more: a block deleted elsewhere while edited
 * here is then kept as a new block, with a notice. One refused because a sync
 * merged the journal day's page onto another goes to that page (`saveMerged`),
 * whose editor goes on from the caret left here.
 *
 * A task marker, a `key:: value` line or a `#name` left as text in a block
 * becomes the block's task state, property or tag once the caret leaves that
 * block or page mode closes (`page-commit.ts`). The checkbox, the priority
 * badge and the date chips show what the page store holds, and change it
 * through block mode's commands, after the save, on the same chain; a chip
 * opens block mode's date picker.
 * The property chips show what page mode last read of the page's properties,
 * which it reads again with each reload; a chip opens block mode's property
 * editor, the `+N` pill its drawer, and each, once closed, reads them again.
 * The attachments and their badge show what the same read found; what the
 * badge's list deletes or renames, and a file pasted or dropped, which block
 * mode's own upload attaches after the save, read them again.
 * A bullet or numbered block's marker shows its `listStyle` from the same
 * read; the list keys and input rules give a block its style at once, written
 * after the save on the same chain (`page-lists.ts`). A query or embed block
 * shows block mode's results or embed while the caret is not in it
 * (`page-rendered.ts`). An embed of a block of this page shows the page store's
 * rows, as block mode's does, so a save that wrote reads them again; the query
 * builder's write goes on the same chain.
 *
 * Block mode's slash menu and `::` and `{{` pickers act on the caret's block
 * through block mode's own handlers (`page-slash-commands.tsx`): a command that
 * writes to the block runs after the save, on the same chain, and the page is
 * read again after it. So does a paste naming a page or holding a foreign form,
 * through block mode's `paste_blocks` (`page-paste.ts`).
 *
 * The grip, on the block under the pointer, drags that block with the blocks
 * under it, an edit of the document the save writes as block mode's moves,
 * and a block's chevron collapses it in block mode's own layout of the page
 * (`page-gutter.ts`). Touch, with no pointer to bring the grip, opens the
 * block menu from the toolbar, whose rows move and collapse blocks.
 *
 * Chips go where block mode's go (`useBlockNavigateToLink`, a block of this
 * page by moving the cursor to it), and each save's ops reach `UndoStore`
 * as block mode records them. `PageEditor` reaches this module only through a
 * dynamic import, so TipTap stays off the startup path.
 */

import { isHistoryTransaction, undoDepth } from '@tiptap/pm/history'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Selection, type Transaction } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { type Editor, EditorContent, useEditor } from '@tiptap/react'
import { FileCode } from 'lucide-react'
import type React from 'react'
import {
  use,
  Suspense,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { moveToPickedPage, turnIntoPage } from '@/components/block-tree/move-to-page'
import type { PagePick } from '@/components/block-tree/MoveToPageDialog'
import { writeAtJoin } from '@/components/block-tree/paste-into-block'
import { useBlockDatePicker } from '@/components/block-tree/use-block-date-picker'
import {
  collectUncachedLinkIds,
  fetchAndCacheLinks,
} from '@/components/block-tree/use-block-link-resolve'
import { setTodoStateOnBlocks } from '@/components/block-tree/use-block-multi-select'
import { useBlockNavigateToLink } from '@/components/block-tree/use-block-navigate-to-link'
import {
  cyclePriorityOnBlocks,
  setBlockPriority,
  setColumnOnBlocks,
  useBlockProperties,
} from '@/components/block-tree/use-block-properties'
import { useBlockResolve } from '@/components/block-tree/use-block-resolve'
import { BlockResolversProvider } from '@/components/block-tree/use-block-resolvers'
import { LazyOverlay } from '@/components/common/LazyOverlay'
import { SelectionBubbleMenu } from '@/components/editor-toolbar/SelectionBubbleMenu'
import { processFileAttachments } from '@/components/editor/EditableBlock'
import { RestingDayContext } from '@/components/editor/resting-day'
import { writeBuiltQuery } from '@/components/editor/useBlockDialogs'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { getActiveEditor, setActiveEditor } from '@/editor/active-editor'
import { pageAnchors } from '@/editor/anchor-block'
import { CARET_PROPS } from '@/editor/caret-props'
import { focusStaysInEditor } from '@/editor/editor-portal'
import { GivenByMarker } from '@/editor/extensions/typed-marker'
import { focusSoon } from '@/editor/focus-soon'
import { PageAttachments } from '@/editor/page-mode/page-attachments'
import {
  unfoldHeading,
  foldAllHeadings,
  unfoldOver,
  withSections,
} from '@/editor/page-mode/page-collapse'
import { commitPageTyped } from '@/editor/page-mode/page-commit'
import {
  changedBlocks,
  pageDocContent,
  REKEYED,
  REMOTE_PATCH,
} from '@/editor/page-mode/page-document'
import { isBesideText } from '@/editor/page-mode/page-gutter'
import { endsClosed, SURFACE, writeAtEnd } from '@/editor/page-mode/page-keys'
import { PageLists } from '@/editor/page-mode/page-lists'
import { pageModeExtensions } from '@/editor/page-mode/page-mode-extensions'
import { type PageModeBlocker, readPageFit } from '@/editor/page-mode/page-mode-fit'
import {
  type BlockCaret,
  holdScroll,
  type PageModeOpening,
  placeToOpen,
} from '@/editor/page-mode/page-mode-switch'
import {
  AS_TEXT,
  type BlockPathPaste,
  caretAtJoin,
  isPaste,
  type Landed,
  landOnBlockPath,
  mapPaste,
  pasteAsText,
} from '@/editor/page-mode/page-paste'
import { PageProperties } from '@/editor/page-mode/page-properties'
import {
  createSaveState,
  desiredBlocks,
  type PageSaveApi,
  type PageSaveState,
  planCreates,
  planDeletes,
  planEdits,
  planMoves,
  savePage,
  type SaveResult,
  type TreeRow,
} from '@/editor/page-mode/page-save'
import {
  runsAtOnce,
  searchPageSlashCommands,
  usePageSlashCommands,
} from '@/editor/page-mode/page-slash-commands'
import {
  commitPageTask,
  leadingTask,
  type PageTaskActions,
  type TaskOrList,
  taskOrListOf,
} from '@/editor/page-mode/page-tasks'
import { PageToolbar } from '@/editor/page-mode/page-toolbar'
import { PageBlockMenu } from '@/editor/page-mode/PageBlockMenu'
import { PageBubbleMenus } from '@/editor/page-mode/PageBubbleMenus'
import { PageFooterHint } from '@/editor/page-mode/PageFooterHint'
import { PageGripTip } from '@/editor/page-mode/PageGripTip'
import {
  adoptPatch,
  applyRemote,
  type OwnChange,
  remotePatch,
} from '@/editor/page-mode/remote-patch'
import type { PickerItem } from '@/editor/SuggestionList'
import { blockIdOf } from '@/editor/token-ids'
import { keepTypedDuringPaste, typeInto } from '@/editor/type-ahead'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useBlockRefCounts } from '@/hooks/useBlockRefCounts'
import { CONTENT_COMMIT_DEBOUNCE_MS } from '@/hooks/useDebouncedContentCommit'
import { DRAFT_MAX_LATENCY_MS } from '@/hooks/useDraftAutosave'
import { focusIsInUse } from '@/hooks/useFocusOnClose'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useLast } from '@/hooks/useLast'
import {
  delegatedLinkClickProps,
  type LinkClickProps,
  useOpenLinkInNewTab,
} from '@/hooks/useOpenInBackgroundTab'
import { tagsBesideText, usePageBlockTags } from '@/hooks/usePageBlockTags'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { propertyChoices } from '@/hooks/useSpacePropertyDefs'
import { registerActiveDraftFlush } from '@/lib/active-draft-flush'
import { isNotFound, retryOnPoolBusy, unwrap } from '@/lib/app-error'
import { subscribeToAttachmentInvalidation } from '@/lib/attachment-invalidation'
import { inlineImageIds } from '@/lib/attachment-ref'
import { type AttachmentRow, commands, type OpRef, type PropertyRow } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { newBlockId } from '@/lib/block-id'
import { mergedDayPage, sameDay } from '@/lib/calendar-page-dates-cache'
import { editBlock } from '@/lib/edit-block'
import { parseEmbedToken } from '@/lib/embed-token'
import { t } from '@/lib/i18n'
import { createBlock } from '@/lib/ipc-helpers'
import { lazyPart } from '@/lib/lazy-with-preload'
import { type ListStyle, setListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { FOLD_HEADINGS_EVENT, type FoldHeadingsRequest } from '@/lib/overlay-events'
import type { PriorityStep } from '@/lib/priority-levels'
import { searchPropertyKeys } from '@/lib/slash-commands'
import type { TodoState } from '@/lib/task-states'
import type { FlatBlock } from '@/lib/tree-utils'
import { trackWrite } from '@/lib/unanswered-writes'
import { copyMyTextAction, markSaved, markUnsaved, unsavedEdit } from '@/lib/unsaved-edits'
import { cn } from '@/lib/utils'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { clearTaskStates, usePageBlockStoreApi } from '@/stores/page-blocks'
import { notifyUndoNewAction } from '@/stores/page-blocks-reducers'
import { deleteRemovedPictures } from '@/stores/removed-pictures'
import { useSpaceStore } from '@/stores/space'
import { allUndoHolds, holdUndo, holdUndoWhile } from '@/stores/undo-holds'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

const BlockDatePicker = lazyPart(() =>
  import('@/components/block-tree/BlockDatePicker').then((m) => ({ default: m.BlockDatePicker })),
)
const BlockHistorySheet = lazyPart(() =>
  import('@/components/editor/BlockHistorySheet').then((m) => ({ default: m.BlockHistorySheet })),
)
const BlockPropertyDrawer = lazyPart(() =>
  import('@/components/editor/BlockPropertyDrawer').then((m) => ({
    default: m.BlockPropertyDrawer,
  })),
)

/** The User Timing measure each save leaves, the latest only: the perf harness reads it. */
export const SAVE_MEASURE = 'page-mode-save'

/**
 * The save each page's last page-mode session left running, which the next one waits for, and
 * the caret it was left with while the text had the focus.
 */
const savesInFlight = new Map<string, { saved: Promise<void>; caret: BlockCaret | null }>()

/**
 * The caret of a page left with it as `pageId` opens: a sync that merges a journal day's page
 * shows the day's other page, whose blocks may be the ones just written in. Their save lands first.
 */
async function caretLeft(pageId: string): Promise<BlockCaret | null> {
  const left = [...savesInFlight].find(
    ([from, { caret }]) => from !== pageId && caret !== null && sameDay(from, pageId),
  )?.[1]
  await left?.saved
  return left?.caret ?? null
}

/**
 * Load `store` and resolve its rows; throws when no load landed. A load that lands sets the rows
 * as a new array, and only the newest one started lands: so rows unchanged with the store still
 * loading mean a newer load overtook this one, and its rows are waited for; unchanged and done
 * mean the load failed.
 */
async function loadRows(store: ReturnType<typeof usePageBlockStoreApi>): Promise<FlatBlock[]> {
  const was = store.getState().blocks
  await store.getState().load()
  if (store.getState().blocks === was && store.getState().loading) {
    await new Promise<void>((landed) => {
      const unsubscribe = store.subscribe((state) => {
        if (state.loading) return
        unsubscribe()
        landed()
      })
    })
  }
  const now = store.getState().blocks
  if (now === was) throw new Error('page mode could not read the page')
  return now
}

export interface PageModeEditorHandle {
  /** Save whatever is not saved yet; resolves once that save has run, whether it saved all. */
  flush: () => Promise<boolean>
  /** The caret, for the mode switch to keep it; none while the document lacks the focus. */
  cursor: () => BlockCaret | null
  /** Put the caret in the page's last block if it is empty, else in a new one after it; a canvas has none. */
  writeAtEnd?: () => void
  /**
   * Put the caret at the start of block `id`, by default the page's first, and say whether the
   * editor was up to take it; a canvas has none.
   */
  writeAt?: (id: string | undefined) => boolean
}

export interface PageModeEditorProps {
  pageId: string
  /** Called instead of opening, or while open, when the page is over page mode's cap. */
  onBlocked: (blocker: PageModeBlocker) => void
  onNavigateToPage?: NavigateToPageFn | undefined
  /** Where to open: on block mode's caret, scrolled as block mode was. */
  opening?: PageModeOpening | null | undefined
  /** Called once the page is drawn, its caret and scroll place set, or once opening failed. */
  onShown?: (() => void) | undefined
  /** Edit as Markdown, from the footer; no link without it. */
  onEditSource?: (() => void) | undefined
  /** A block's reference count was activated: show its references. */
  onOpenReferences?: ((blockId: string) => void) | undefined
  ref?: React.Ref<PageModeEditorHandle>
}

const spaceId = (): string | null => useSpaceStore.getState().currentSpaceId

/** Resolve the titles of the pages and blocks `blocks` link to, so their chips open showing them. */
async function resolveLinks(blocks: readonly FlatBlock[], isCancelled: () => boolean) {
  const ids = collectUncachedLinkIds(blocks, spaceId())
  if (ids.size > 0) await fetchAndCacheLinks(ids, spaceId(), isCancelled)
}

export function PageModeEditor({
  pageId,
  onBlocked,
  onNavigateToPage,
  opening,
  onEditSource,
  onOpenReferences,
  onShown,
  ref,
}: PageModeEditorProps): React.ReactElement {
  const pageStore = usePageBlockStoreApi()
  const [opened, setOpened] = useState<{
    blocks: readonly FlatBlock[]
    properties: Record<string, PropertyRow[]>
    attachments: Record<string, AttachmentRow[]>
    /** The caret to go on from, brought from the page a sync merged into this one. */
    caret: BlockCaret | null
  } | null>(null)
  // Whoever holds block mode's tree up while page mode opens lets it go: nothing will show.
  const failed = useEffectEvent(() => onShown?.())

  useEffect(() => {
    let cancelled = false
    const open = async (): Promise<void> => {
      await savesInFlight.get(pageId)?.saved
      const caret = await caretLeft(pageId)
      const store = pageStore.getState()
      // Nothing has loaded the store yet when the page opened in page mode.
      if (caret !== null) await loadRows(pageStore)
      else if (store.loading && store.blocks.length === 0) await store.load()
      if (cancelled) return
      const { blocks, truncatedTotal } = pageStore.getState()
      const { blocker, properties, attachments } = await readPageFit(
        blocks,
        truncatedTotal ?? blocks.length,
      )
      if (cancelled) return
      if (blocker !== null) {
        onBlocked(blocker)
        return
      }
      await resolveLinks(blocks, () => cancelled)
      if (!cancelled) setOpened({ blocks, properties, attachments, caret })
    }
    open().catch((err: unknown) => {
      logger.error('PageModeEditor', 'Failed to open page mode', { pageId }, err)
      notify.error(t('error.loadBlocksFailed'))
      failed()
    })
    return () => {
      cancelled = true
    }
  }, [pageId, pageStore, onBlocked])

  if (opened === null) return <LoadingSkeleton count={3} />
  return (
    <PageModeDocument
      pageId={pageId}
      blocks={opened.blocks}
      properties={opened.properties}
      attachments={opened.attachments}
      onBlocked={onBlocked}
      onNavigateToPage={onNavigateToPage}
      opening={opened.caret === null ? (opening ?? null) : { cursor: opened.caret, place: null }}
      onEditSource={onEditSource}
      onOpenReferences={onOpenReferences}
      onShown={onShown}
      ref={ref}
    />
  )
}

/** The page's rows as the save and the remote patch read them. */
function treeRows(blocks: readonly FlatBlock[]): TreeRow[] {
  return blocks.map(({ id, parent_id, content }) => ({ id, parent_id, content }))
}

/**
 * The block commands, retried while the database is busy, as the page store's actions are.
 * Text an edit could not save is kept as block mode keeps it (`unsaved-edits`): `refusedEdits`
 * gets those blocks, and `undrafted` the ones whose draft could not be written either.
 */
function commandsApi(
  save: PageSaveState,
  read: () => Promise<TreeRow[]>,
  refusedEdits: Set<string>,
  undrafted: Set<string>,
): PageSaveApi {
  const space = (): string => spaceId() ?? ''
  return {
    create: async (id, parentId, index, markdown) =>
      (
        await retryOnPoolBusy(() =>
          createBlock({
            blockType: 'content',
            content: markdown,
            parentId,
            index,
            spaceId: space(),
            blockId: id,
          }),
        )
      ).op_refs,
    createBatch: async (creates) =>
      (
        await retryOnPoolBusy(() =>
          commands
            .createBlocksBatch(
              creates.map(({ id, parentId, index, markdown }) => ({
                blockType: 'content',
                content: markdown,
                parentId,
                blockId: id,
                // The batch's sibling position counts from 1.
                position: index + 1,
              })),
            )
            .then(unwrap),
        )
      ).op_refs,
    restore: async (id, deletedAt) =>
      (await retryOnPoolBusy(() => commands.restoreBlock(id, deletedAt).then(unwrap))).op_refs,
    move: async (id, parentId, index) =>
      (await retryOnPoolBusy(() => commands.moveBlock(id, parentId, index).then(unwrap))).op_refs,
    edit: async (id, markdown, base) => {
      // The text the backend holds, not the text an earlier save could not write.
      const pending = unsavedEdit(id)
      const sent = pending ? pending.base : (base ?? null)
      try {
        const written = await retryOnPoolBusy(() =>
          editBlock(id, markdown, { base: sent }).then(unwrap),
        )
        refusedEdits.delete(id)
        markSaved(id)
        return written.op_refs
      } catch (err) {
        refusedEdits.add(id)
        if (await markUnsaved(id, markdown, sent)) undrafted.delete(id)
        else undrafted.add(id)
        throw err
      }
    },
    remove: async (id) => {
      const deleted = await retryOnPoolBusy(() => commands.deleteBlock(id).then(unwrap))
      return { deletedAt: deleted.deleted_at, refs: deleted.op_refs }
    },
    removeBatch: async (ids) => {
      const deleted = await retryOnPoolBusy(() => commands.deleteBlocksByIds([...ids]).then(unwrap))
      // None was live: one at a time, each delete says why.
      if (deleted.deleted_at === null) throw new Error('none of the blocks was there to delete')
      return { deletedAt: deleted.deleted_at, refs: deleted.op_refs }
    },
    tree: read,
    // Not through the store, as `read` is: a load there can overtake a reload page mode waits for.
    liveRows: async () =>
      (
        await retryOnPoolBusy(() =>
          commands.loadPageSubtree(save.pageId, { kind: 'active', space_id: space() }).then(unwrap),
        )
      ).blocks,
  }
}

/** Whether a block of the page embeds the page or one of its blocks: that embed shows the page store's rows. */
function embedsOwnBlock(save: PageSaveState): boolean {
  for (const { markdown } of save.saved.values()) {
    const target = parseEmbedToken(markdown)?.targetId
    if (target !== undefined && (target === save.pageId || save.saved.has(target))) return true
  }
  return false
}

/** The block `id` of `doc`, or null. */
function blockById(doc: PMNode, id: string): PMNode | null {
  let found: PMNode | null = null
  doc.forEach((node) => {
    if (found === null && blockIdOf(node) === id) found = node
  })
  return found
}

/** Whether block `id` starts with a task marker as text in `after`, and did not in `before`; null when it was not there. */
function gainsTask(id: string, before: PMNode, after: PMNode): boolean | null {
  const was = blockById(before, id)
  const is = blockById(after, id)
  if (is === null || leadingTask(is) === null) return false
  return was === null ? null : leadingTask(was) === null
}

/** Whether `doc` holds a change `save` has not written yet: what a failed save leaves. */
function unsaved(doc: PMNode, save: PageSaveState): boolean {
  const desired = desiredBlocks(doc, save)
  return [planCreates, planMoves, planEdits, planDeletes].some((plan) =>
    plan(desired, save).some((op) => op.kind !== 'settle'),
  )
}

/** The blocks of `doc` whose text `save` has not written: new ones, and edited ones. */
function unsavedText(doc: PMNode, save: PageSaveState): Array<{ id: string; markdown: string }> {
  const desired = desiredBlocks(doc, save)
  return [...planCreates(desired, save, new Set()), ...planEdits(desired, save)].flatMap((op) =>
    op.kind === 'create' || op.kind === 'edit' ? [{ id: op.id, markdown: op.markdown }] : [],
  )
}

/**
 * Put the cursor `pos` into block `id`'s own document, at its start by default, and show it;
 * false when the page has no such block. Without `focus` the caret waits there for the focus.
 */
function cursorInto(editor: Editor, id: string, pos = 0, focus = true): boolean {
  let at = -1
  editor.state.doc.forEach((node, start) => {
    if (at === -1 && blockIdOf(node) === id) at = start
  })
  const node = at === -1 ? null : editor.state.doc.nodeAt(at)
  if (node === null) return false
  const inBlock = Math.min(at + 1 + pos, at + node.nodeSize - 1)
  const placed = editor
    .chain()
    .command(({ tr }) => {
      tr.setSelection(Selection.near(tr.doc.resolve(inBlock)))
      return true
    })
    .scrollIntoView()
  ;(focus ? placed.focus() : placed).run()
  return true
}

/** The caret as a block and a position in that block's own document. */
function caretOf(editor: Editor): BlockCaret | null {
  const { $head } = editor.state.selection
  return $head.depth < 1
    ? null
    : { blockId: blockIdOf($head.node(1)) as string, pos: $head.pos - $head.start(1) }
}

interface PageModeDocumentProps {
  pageId: string
  blocks: readonly FlatBlock[]
  /** The blocks' properties, read with them. */
  properties: Record<string, PropertyRow[]>
  /** The blocks' attachments, read with them. */
  attachments: Record<string, AttachmentRow[]>
  onBlocked: (blocker: PageModeBlocker) => void
  onNavigateToPage?: NavigateToPageFn | undefined
  opening: PageModeOpening | null
  onEditSource?: (() => void) | undefined
  onOpenReferences?: ((blockId: string) => void) | undefined
  onShown?: (() => void) | undefined
  ref?: React.Ref<PageModeEditorHandle> | undefined
}

function PageModeDocument({
  pageId,
  blocks,
  properties: openedWith,
  attachments: openedWithAttachments,
  onBlocked,
  onNavigateToPage,
  opening,
  onEditSource,
  onOpenReferences,
  onShown,
  ref,
}: PageModeDocumentProps): React.ReactElement {
  const { t: translate } = useTranslation()
  const resolve = useBlockResolve()
  const pageStore = usePageBlockStoreApi()
  const onTagClick = useTagClickHandler()
  const editorRef = useRef<Editor | null>(null)
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  // As block mode's, the toolbar shows in the view's slot only while the text is edited, by block
  // mode's rule for leaving it (`focusStaysInEditor`); on touch it pins to the screen's foot.
  const [editing, setEditing] = useState(false)
  const flushRef = useRef<() => Promise<boolean>>(() => Promise.resolve(true))
  const [properties] = useState(() => new PageProperties(openedWith))
  const [lists] = useState(
    () =>
      new PageLists(
        openedWith,
        blocks,
        (id) => (pageStore.getState().blocksById.get(id)?.todo_state ?? null) !== null,
      ),
  )
  useEffect(() => pageStore.subscribe(() => lists.tasksChanged()), [pageStore, lists])
  const [attachments] = useState(() => new PageAttachments(openedWithAttachments))
  // The blocks' reference counts and attached tags, read for the page as block mode reads them;
  // a new read redraws the rows that show them.
  const refCounts = useBlockRefCounts(pageId)
  const refCountsRef = useRef(refCounts)
  const blockTags = usePageBlockTags()
  const blockTagsRef = useRef(blockTags)
  const [rowListeners] = useState(() => new Set<() => void>())
  useEffect(() => {
    refCountsRef.current = refCounts
    blockTagsRef.current = blockTags
    for (const listener of rowListeners) listener()
  }, [refCounts, blockTags, rowListeners])
  const restingDay = use(RestingDayContext)
  const restingDayRef = useRef(restingDay)
  useEffect(() => {
    restingDayRef.current = restingDay
    for (const listener of rowListeners) listener()
  }, [restingDay, rowListeners])
  const onOpenReferencesRef = useRef(onOpenReferences)
  useEffect(() => {
    onOpenReferencesRef.current = onOpenReferences
  }, [onOpenReferences])
  // What the checkbox, the badge, the chips and the keys do, once the session runs.
  const actions = useRef<
    PageTaskActions & {
      pick: (step: () => Promise<void>, readAgain: boolean) => void
      setDueDate: (id: string, date: string | null) => void
      setKind: (id: string, kind: TaskOrList) => Promise<void> | void
      setListStyle: (id: string, style: ListStyle, always?: boolean) => void
      clearLists: (ids: string[]) => Promise<OpRef[]>
      command: (item: PickerItem) => void
      /** `/attach`'s file: attached, as block mode's `/attach` attaches it, never put in the text. */
      attachPicked: (id: string, files: File[]) => void
      /** The block menu's and the toolbar's Turn into: a slash command, run on the blocks once saved. */
      turnInto: (ids: string[], item: PickerItem) => void
      /** The block menu's priority cycle on a selection, once its blocks are saved. */
      cyclePriorities: (ids: string[]) => void
      /** The toolbar's date buttons on a selection: the picker, once its blocks are saved. */
      openDatesPicker: (ids: string[], mode: 'due' | 'schedule') => void
      /** The block menu's and the slash menu's *Move to page…*: ask where to, then move. */
      openMoveToPage: (ids: string[]) => void
      turnIntoPage: (id: string) => void
      moveToPage: (ids: string[], pick: PagePick, leaveLink: boolean) => void
      /** A paste only block mode's block path reads: pasted there once its block is saved. */
      pasteOnBlockPath: (paste: BlockPathPaste) => void
    }
  >({
    cycle: () => {},
    setTask: () => {},
    setKind: () => {},
    setTodo: () => {},
    cyclePriorities: () => {},
    cyclePriority: () => {},
    setPriority: () => {},
    setPriorities: () => {},
    duplicate: () => {},
    openDatePicker: () => {},
    setDueDate: () => {},
    openDatesPicker: () => {},
    openDateLinkPicker: () => {},
    openPropertyDrawer: () => {},
    propertiesEdited: () => {},
    attachmentsChanged: () => {},
    attach: () => {},
    edit: () => {},
    saveQuery: () => Promise.resolve(false),
    pick: () => {},
    setListStyle: () => {},
    clearLists: () => Promise.resolve([]),
    command: () => {},
    attachPicked: () => {},
    openHistory: () => {},
    turnInto: () => {},
    openMoveToPage: () => {},
    turnIntoPage: () => {},
    moveToPage: () => {},
    pasteOnBlockPath: () => {},
  })
  // A block made a task loses its list style through page mode's lists. Its callers
  // run after the save, so the clears are written at once and their refs join the task write's
  // undo entry, as block mode's `clearListStyles` does.
  const [clearLists] = useState(() => (ids: string[]) => actions.current.clearLists(ids))
  const { handleToggleTodo, handleSetTodo, handleTogglePriority } = useBlockProperties(clearLists)
  const [drawerBlockId, setDrawerBlockId] = useState<string | null>(null)
  const [drawerKey, setDrawerKey] = useState<string>()
  const [historyBlockId, setHistoryBlockId] = useState<string | null>(null)
  const lastHistoryBlockId = useLast(historyBlockId)
  // The blocks *Move to page…* asks a page for, while its window is open.
  const [movingIds, setMovingIds] = useState<string[] | null>(null)
  const [blockMenuOpen, setBlockMenuOpen] = useState(false)
  // Block mode's chip navigation: another page opens; a block of this page takes the cursor.
  const noRovingEditor = useRef<RovingEditorHandle | null>(null)
  const handleFlushRef = useRef(() => {
    void flushRef.current()
    return null
  })
  const { handleNavigate, handleNavigateRef } = useBlockNavigateToLink({
    rovingEditorRef: noRovingEditor,
    handleFlushRef,
    pageStore,
    load: () => pageStore.getState().load(),
    setFocused: (id) => {
      if (id !== null && editorRef.current !== null) cursorInto(editorRef.current, id)
    },
    rootParentId: pageId,
    onNavigateToPage,
    t: translate,
  })
  const openLinkInNewTab = useOpenLinkInNewTab(handleNavigate)
  const linkClick = useMemo<Partial<LinkClickProps>>(
    () => (openLinkInNewTab ? delegatedLinkClickProps(openLinkInNewTab) : {}),
    [openLinkInNewTab],
  )
  // One options object for the editor's life: `useEditor` re-applies options
  // that change identity.
  // oxlint-disable-next-line react/refs -- `handleNavigateRef` is read inside the chips' click closure, which TipTap invokes on a click, never during this render; handing a ref to a consumer that defers the read is the intended use; see #4406
  const [options] = useState(() => ({
    extensions: pageModeExtensions({
      ...resolve,
      onNavigate: (id: string) => void handleNavigateRef.current(id),
      onTagClick,
      // The page's first block, empty, asks what block mode's asks, at rest and edited
      // alike (`BlockTree`); any other empty line says how to link.
      placeholder: ({ editor: shown, pos }) =>
        pos < (shown.state.doc.firstChild?.nodeSize ?? 0)
          ? t('block.emptyPlaceholder')
          : t('pageMode.placeholder'),
      pageId,
      ...pageAnchors(() => pageId),
      tasks: {
        blockOf: (id: string) => pageStore.getState().blocksById.get(id),
        propertiesOf: (id: string) => properties.of(id),
        attachmentsOf: (id: string) => attachments.of(id),
        picturesDrawn: (id: string, now: readonly string[]) => attachments.drawnIn(id, now),
        refCountOf: (id: string) => refCountsRef.current[id] ?? 0,
        tagsOf: (id: string) =>
          tagsBesideText(
            blockTagsRef.current[id],
            pageStore.getState().blocksById.get(id)?.content ?? '',
          ),
        restingDayOf: () => restingDayRef.current,
        subscribe: (listener: () => void) => {
          rowListeners.add(listener)
          const unsubscribes = [
            pageStore.subscribe(listener),
            properties.subscribe(listener),
            attachments.subscribe(listener),
            () => rowListeners.delete(listener),
          ]
          return () => {
            for (const unsubscribe of unsubscribes) unsubscribe()
          }
        },
        cycle: (id: string) => actions.current.cycle(id),
        setTask: (id: string, state: TodoState | null) => actions.current.setTask(id, state),
        setKind: (id: string, kind: TaskOrList) => actions.current.setKind(id, kind),
        cyclePriority: (id: string, next?: PriorityStep) => actions.current.cyclePriority(id, next),
        setPriority: (id: string, level: '1' | '2' | '3') => actions.current.setPriority(id, level),
        setTodo: (ids: string[], state: string | null) => actions.current.setTodo(ids, state),
        setPriorities: (ids: string[], level: '1' | '2' | '3') =>
          actions.current.setPriorities(ids, level),
        duplicate: (ids: string[]) => actions.current.duplicate(ids),
        openDatePicker: (id: string, mode: 'due' | 'schedule', anchor?: HTMLElement) =>
          actions.current.openDatePicker(id, mode, anchor),
        openDatesPicker: (ids: string[], mode: 'due' | 'schedule') =>
          actions.current.openDatesPicker(ids, mode),
        openDateLinkPicker: () => actions.current.openDateLinkPicker(),
        openPropertyDrawer: (id: string, key?: string) =>
          actions.current.openPropertyDrawer(id, key),
        openHistory: (id: string) => actions.current.openHistory(id),
        propertiesEdited: () => actions.current.propertiesEdited(),
        attachmentsChanged: () => actions.current.attachmentsChanged(),
        openReferences: (id: string) => onOpenReferencesRef.current?.(id),
        attach: (id: string, files: File[]) => actions.current.attach(id, files),
        edit: (id: string) => actions.current.edit(id),
        saveQuery: (id: string, expression: string) => actions.current.saveQuery(id, expression),
        navigate: (id: string) => void handleNavigateRef.current(id),
        resolveBlockTitle: resolve.resolveBlockTitle,
      },
      lists: {
        lists,
        setStyle: (id: string, style: ListStyle) => actions.current.setListStyle(id, style),
      },
      commands: {
        searchSlashCommands: searchPageSlashCommands,
        onSlashCommand: (item: PickerItem) => actions.current.command(item),
        searchPropertyKeys: (query: string) => searchPropertyKeys(query, spaceId()),
        propertyChoices: (key: string) => propertyChoices(key, spaceId()),
      },
      blockPath: (paste: BlockPathPaste) => actions.current.pasteOnBlockPath(paste),
    }),
    content: pageDocContent(blocks, newBlockId),
    // Built in an effect: a lazily loaded editor built during render can be
    // reclaimed by TipTap's unmount timer before it mounts (use-roving-editor).
    immediatelyRender: false,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': t('pageMode.editorLabel'),
        'data-testid': 'page-mode-editor',
        // A same-page `#slug` link finds its heading in this document (`heading-anchor.ts`).
        'data-anchor-scope': '',
        class: 'page-mode-editor',
      },
      ...CARET_PROPS,
      handleDOMEvents: {
        // The press itself put the caret there, or on the line it started under a last table.
        click(view: EditorView, event: MouseEvent) {
          if (!isBesideText(view, event)) CARET_PROPS.handleDOMEvents.click(view, event)
        },
      },
    },
  }))
  const editor = useEditor(options)
  useEffect(() => {
    editorRef.current = editor
  }, [editor])
  // Block mode's tree publishes them: an embed's rows resolve their chips with them.
  const { resolveBlockTitle, resolveTagName, resolveBlockStatus, resolveTagStatus } = resolve
  const resolvers = useMemo(
    () => ({ resolveBlockTitle, resolveTagName, resolveBlockStatus, resolveTagStatus }),
    [resolveBlockTitle, resolveTagName, resolveBlockStatus, resolveTagStatus],
  )
  // Block mode's date picker: a chip's or a command's date, or a date's page linked at the caret.
  const datePicker = useBlockDatePicker({
    focusedBlockId: null,
    rootParentId: pageId,
    pageStore,
    rovingEditor: { editor },
    registerCreatedPage: resolve.registerCreatedPage,
    t: translate,
  })
  const {
    datePickerOpen,
    datePickerMode,
    setDatePickerOpen,
    setDatePickerMode,
    openDatePickerFor,
    datePickerAnchor,
    setDueDate,
    handleDatePick,
    datePickerWord,
    datePickerValue,
    datePickerCount,
    clearPickerDate,
  } = datePicker
  const slash = usePageSlashCommands({
    pageId,
    editor,
    pageStore,
    t: translate,
    datePicker,
    openPropertyDrawer: (id, key) => {
      setDrawerBlockId(id)
      setDrawerKey(key)
    },
    saveQuery: (id, expression) => actions.current.saveQuery(id, expression),
    attach: (id, files) => actions.current.attachPicked(id, files),
    clearListStyle: (id) => actions.current.setListStyle(id, 'none'),
    openMoveToPage: (id) => setMovingIds([id]),
    moveToPage: movingIds && {
      excludedIds: [pageId, ...movingIds],
      searchPages: resolve.searchPages,
      onPick: (pick, leaveLink) => {
        setMovingIds(null)
        actions.current.moveToPage(movingIds, pick, leaveLink)
      },
      onClose: () => setMovingIds(null),
    },
  })
  // The session reads these as they are when it needs them, not as it was built with.
  const blocked = useEffectEvent((blocker: PageModeBlocker) => onBlocked(blocker))
  const openedOn = useEffectEvent(() => opening)
  const shown = useEffectEvent(() => onShown?.())
  const cycleTask = useEffectEvent((id: string) => handleToggleTodo(id))
  const setTask = useEffectEvent((id: string, state: TodoState | null) => handleSetTodo(id, state))
  const cyclePriority = useEffectEvent((id: string, next?: PriorityStep) =>
    handleTogglePriority(id, next),
  )
  const setBlockDueDate = useEffectEvent(setDueDate)
  const openDatePicker = useEffectEvent(
    (ids: string | string[], mode: 'due' | 'schedule', anchor?: HTMLElement) =>
      openDatePickerFor(ids, mode, anchor),
  )
  const openDateLinkPicker = useEffectEvent(() => {
    setDatePickerMode('date')
    setDatePickerOpen(true)
  })
  const createPage = useEffectEvent((title: string) => resolve.onCreatePage(title))
  const runCommand = useEffectEvent((ids: string[], item: PickerItem) => slash.run(ids, item))

  // The on-screen keyboard opening shrinks the window over the line being edited
  // (block mode: `useScrollIntoViewOnFocus`).
  useEffect(() => {
    const revealCaret = (): void => {
      if (editor?.isFocused) editor.commands.scrollIntoView()
    }
    window.addEventListener('resize', revealCaret)
    return () => window.removeEventListener('resize', revealCaret)
  }, [editor])

  // The caret as the page is left, read while the text is still in the document to have the focus.
  const caretAtLeave = useRef<BlockCaret | null>(null)
  useLayoutEffect(
    () => () => {
      caretAtLeave.current = editor?.view.hasFocus() ? caretOf(editor) : null
    },
    [editor],
  )

  // Once per editor: the save state is built from the page as the document opened on it.
  useEffect(() => {
    if (editor === null) return
    const save = createSaveState(pageId, treeRows(blocks), editor.state.doc)
    // Text a save was refused before this editor opened: the store shows it, the backend lacks it.
    for (const id of save.saved.keys()) if (unsavedEdit(id) !== undefined) save.retry.add(id)
    const refusedEdits = new Set<string>()
    const undrafted = new Set<string>()
    // Set by the cleanup: the save it starts outlives the document.
    let pageLeft = false
    // The document of a page left as `saveMerged` brought the merged page into it: the editor's own
    // lacks that page's blocks, which a save of it would delete.
    let leftDoc: PMNode | null = null
    const docToSave = (): PMNode => leftDoc ?? editor.state.doc
    let chain = Promise.resolve()
    let timer: ReturnType<typeof setTimeout> | undefined
    // When the oldest change not yet saved must be, however long the typing runs.
    let dueBy: number | null = null
    const stopTimer = (): void => {
      clearTimeout(timer)
      dueBy = null
    }
    // The store's own reads, which the save and the patch make, are not changes from elsewhere.
    let reading = false
    const read = async (): Promise<FlatBlock[]> => {
      reading = true
      try {
        return await loadRows(pageStore)
      } finally {
        reading = false
      }
    }
    const api = commandsApi(save, async () => treeRows(await read()), refusedEdits, undrafted)
    const cursorBlock = (): string | null => caretOf(editor)?.blockId ?? null
    // The blocks changed whose task markers and `#name`s are not committed yet,
    // each as it was before (`commitPageTask`), and the caret's block.
    const typedIn = new Map<string, PMNode | null>()
    // The blocks a paste left the caret in with a task marker: committed at once, not as they are left.
    const pastedTasks = new Set<string>()
    // What the markers committed made of their blocks, and each of those as it was before the marker.
    const madeTasks = new GivenByMarker<TaskOrList>()
    const beforeTask = new Map<string, PMNode>()
    let caretIn = cursorBlock()
    let undoable = undoDepth(editor.state)

    /** Bring the page as the store holds it into the document, unless it is over the cap. */
    const bringIn = async (
      fresh: readonly FlatBlock[],
      refused?: ReadonlySet<string>,
      own?: OwnChange,
    ): Promise<void> => {
      const fit = await readPageFit(fresh, pageStore.getState().truncatedTotal ?? fresh.length)
      if (editor.isDestroyed) return
      if (fit.blocker !== null) {
        blocked(fit.blocker)
        return
      }
      await resolveLinks(fresh, () => editor.isDestroyed)
      if (editor.isDestroyed) return
      // Before the patch: a block it brings in draws its properties and marker at once.
      properties.take(fit.properties)
      lists.take(fit.properties)
      attachments.take(fit.attachments)
      const { keptAsNew } = applyRemote(
        editor.view,
        save,
        treeRows(fresh),
        newBlockId,
        refused,
        own,
      )
      if (keptAsNew > 0) {
        notify.info(t('pageMode.keptAsNew', { count: keptAsNew }), {
          id: `page-mode-kept-${pageId}`,
        })
      }
    }

    /**
     * Commit the task markers, then the `key:: value` lines, then the tags,
     * typed in the blocks changed and left, or in all of them when page mode
     * closes.
     */
    const commitTyped = async (closing: boolean): Promise<OpRef[]> => {
      const refs: OpRef[] = []
      // A copy: a block typed in again while a commit awaits is for the next save, not this loop.
      const pending = [...typedIn]
      for (const [id, loaded] of pending) {
        // Never the caret's block: its name may still be being typed.
        const caretIsIn = !closing && cursorBlock() === id
        if (caretIsIn && !pastedTasks.has(id)) continue
        // Nor one changed since this save took the document: what is saved lacks what was typed.
        // Nor one deleted: an undo can bring it back with what was typed.
        const node = save.saved.get(id)?.node
        if (node !== blockById(editor.state.doc, id)) continue
        const was = taskOrListOf(id, pageStore.getState().blocksById.get(id), lists)
        let written: OpRef[]
        if (caretIsIn) {
          written = (await commitPageTask(id, loaded, save, api, pageStore)).refs
          // Typed in since: the marker stays in the text until the next save commits it again.
          if (node === blockById(editor.state.doc, id)) pastedTasks.delete(id)
        } else {
          pastedTasks.delete(id)
          typedIn.delete(id)
          written = await commitPageTyped(id, loaded, save, api, pageStore)
        }
        refs.push(...written)
        const task = node == null ? null : leadingTask(node)
        if (task === null || loaded === null || leadingTask(loaded) !== null) continue
        if (written.length === 0 || beforeTask.get(id) === loaded) continue
        beforeTask.set(id, loaded)
        madeTasks.give(id, was, { task: task.todoState, style: 'none' })
      }
      return refs
    }

    /**
     * Save again on the page a sync merged this day's onto while it was written on: beside that
     * page's own blocks, with the block the caret was left in, also an empty one, for the day's
     * editor to go on in. False when nothing was merged, or nothing is left to save.
     */
    const saveMerged = async (result: SaveResult): Promise<boolean> => {
      const at = pageLeft ? caretAtLeave.current : null
      const caretUnsaved = at !== null && !save.saved.has(at.blockId)
      if (leftDoc !== null || (!caretUnsaved && !isNotFound(result.error))) return false
      const to = await mergedDayPage(pageId, save.spaceId ?? '')
      if (to === null) return false
      save.pageId = to
      const rows = await api.liveRows()
      if (pageLeft) {
        const patch = remotePatch(editor.state, save, rows, newBlockId)
        leftDoc = patch.tr.doc
        adoptPatch(leftDoc, save, patch)
        // Read again: the page can be left during the reads above.
        if (caretAtLeave.current !== null) save.keep.add(caretAtLeave.current.blockId)
      } else {
        applyRemote(editor.view, save, rows, newBlockId)
      }
      result.error = undefined
      result.failed = null
      await savePage(docToSave(), save, api, result)
      return true
    }

    /** Save the page; whether all of it was. */
    const runSave = async (closing: boolean): Promise<boolean> => {
      const start = performance.now()
      const result = await savePage(docToSave(), save, api)
      try {
        if (!(await saveMerged(result)) && result.error !== undefined && !editor.isDestroyed) {
          // A refused write: the page may have changed elsewhere (a block deleted
          // under the text typed in it). Read it again, bring that in, save once more.
          logger.warn('PageModeEditor', 'A page mode write was refused', { pageId }, result.error)
          const { failed } = result
          const refused = failed?.kind === 'create' || failed?.kind === 'restore' ? failed.id : null
          await bringIn(await read(), new Set(refused === null ? [] : [refused]))
          // One save with the first, for its undo entry; only the retry's failure is told.
          result.error = undefined
          result.failed = null
          await savePage(editor.state.doc, save, api, result)
        }
        performance.clearMeasures(SAVE_MEASURE)
        performance.measure(SAVE_MEASURE, { start })
        const typedRefs = await commitTyped(closing)
        if (typedRefs.length > 0) {
          result.refs.push(...typedRefs)
          // The text the commits wrote comes back as a change from elsewhere does.
          if (!editor.isDestroyed) await bringIn(await read())
        } else if (
          !editor.isDestroyed &&
          (result.restored || (result.refs.length > 0 && embedsOwnBlock(save)))
        ) {
          // Block mode's save writes the store, which an embed of this page mirrors (`mirrorToSiblings`).
          // That read, or the save's own after a restore, may have overtaken a reload from elsewhere,
          // which then never lands: what it would have shown comes in here.
          await bringIn(await read())
        }
      } finally {
        // A read that failed above still leaves the ops that landed to undo, and the failure to tell.
        // As block mode groups a block's saves: by the block written, never a change to the tree.
        const [edited] = result.edited
        const coalesce =
          result.structural || result.edited.size !== 1 ? undefined : `edit:${edited}`
        // A restore never joins the delete it takes back: undoing that pair would undo nothing.
        if (result.refs.length > 0) {
          notifyUndoNewAction(save.pageId, result.refs, coalesce, { merge: !result.restored })
        }
        if (result.error === undefined) {
          // Every text this document could not save is saved now, also one taken back to what
          // the backend held. Not text block mode could not save, which this document never sends.
          for (const id of refusedEdits) markSaved(id)
          refusedEdits.clear()
        } else {
          logger.warn(
            'PageModeEditor',
            'Failed to save page mode changes',
            { pageId },
            result.error,
          )
          // The text is on screen, or in the drafts the failed edits wrote, which bring it
          // back with the page; a new block has no draft, and is gone with the editor.
          const left = unsavedText(editor.state.doc, save)
          const kept =
            !pageLeft ||
            left.every((op) => unsavedEdit(op.id) !== undefined && !undrafted.has(op.id))
          notify.error(t(kept ? 'pageMode.saveFailed' : 'pageMode.saveFailedCopyNow'), {
            id: `page-mode-save-${pageId}`,
            ...(left.length > 0 && {
              action: copyMyTextAction(left.map((op) => op.markdown).join('\n\n')),
            }),
          })
        }
      }
      return result.error === undefined
    }
    const enqueue = (step: () => Promise<void>): Promise<void> => {
      chain = chain.then(step).catch((err: unknown) => {
        logger.error('PageModeEditor', 'Page mode save threw', { pageId }, err)
      })
      return trackWrite(chain)
    }
    const flush = (closing = false): Promise<void> => {
      stopTimer()
      return enqueue(async () => {
        await runSave(closing)
      }).finally(holdUndo(save.pageId))
    }
    // Its callers close page mode: the mode switch, source mode, a blocker, a link away.
    flushRef.current = () =>
      flush(true).then(() => editor.isDestroyed || !unsaved(editor.state.doc, save))
    // After the save, so the blocks exist: an empty one is created for them (`keep`).
    // `change` gets those of `ids` the save holds. `leaving`: the blocks go from this page, so what
    // is typed in the caret's too becomes its task, properties and tags first, and they stay while
    // the save fails, or they would go without their text.
    const afterSaveAll = (
      ids: readonly string[],
      change: (saved: string[]) => Promise<void>,
      leaving = false,
    ): Promise<void> => {
      stopTimer()
      return enqueue(async () => {
        for (const id of ids) save.keep.add(id)
        let allSaved: boolean
        try {
          allSaved = await runSave(leaving)
        } finally {
          for (const id of ids) save.keep.delete(id)
        }
        if (leaving && !allSaved) return
        const saved = ids.filter((id) => save.saved.has(id))
        if (editor.isDestroyed || saved.length === 0) return
        // A block created here since the store last loaded: the change reads its row there.
        const { blocksById } = pageStore.getState()
        if (saved.some((id) => !blocksById.has(id))) await read()
        await change(saved)
      })
    }
    const afterSave = (id: string, change: () => Promise<void>): Promise<void> =>
      afterSaveAll([id], change)
    // Block mode's upload, once the block exists; with `inline`, as block mode's paste and drop,
    // an image also goes in at the caret if the caret is still in that block once uploaded. It
    // reads the page again itself.
    const attach = (id: string, files: File[], inline: boolean): void => {
      let attached = false
      const earlier = allUndoHolds()
      void afterSave(id, async () => {
        attached = true
        const caret = {
          editor: inline ? editor : null,
          // Read once uploaded, as block mode's roving handle is: the caret may have moved on.
          get activeBlockId() {
            return cursorBlock()
          },
        }
        await processFileAttachments(files, save.pageId, id, t, caret, earlier)
      }).then(() => {
        // The block was gone, or its save failed: say so rather than drop the files.
        if (!attached) notify.error(t('blockTree.attachFileFailed'))
      })
    }
    // While a command runs after its save: the flush its handler asks for first
    // (`flushActiveDraft`) is that save, and one queued behind it would wait forever.
    let running = false
    const readAgain = (): void => {
      void enqueue(async () => {
        if (!editor.isDestroyed) await bringIn(await read())
      })
    }
    // Pastes on their way through `paste_blocks`, each kept on the range it was pasted over.
    const onBlockPath = new Set<BlockPathPaste>()
    const runAfterSave = (ids: string[], item: PickerItem): void => {
      void afterSaveAll(ids, async (saved) => {
        running = true
        try {
          // One undo entry for what it writes to several.
          await holdUndoWhile(pageId, () => runCommand(saved, item))
        } finally {
          running = false
        }
      }).then(readAgain)
    }
    actions.current = {
      cycle: (id) => afterSave(id, () => cycleTask(id)),
      setTask: (id, state) => afterSave(id, () => setTask(id, state)),
      setKind: (id, { task, style }) => {
        // The task may still be on its way, so the style is written where the block shows it already.
        if (style === 'none') return actions.current.setTask(id, task)
        actions.current.setListStyle(id, style, true)
      },
      // Block mode's batch toolbar's write.
      setTodo: (ids, state) =>
        void afterSaveAll(ids, async (saved) => {
          await setTodoStateOnBlocks(pageStore, pageId, saved, state, t, clearLists)
        }),
      cyclePriority: (id, next) => afterSave(id, () => cyclePriority(id, next)),
      // A refusal puts back the priorities it showed itself.
      cyclePriorities: (ids) =>
        void afterSaveAll(ids, async (saved) => {
          await cyclePriorityOnBlocks(pageStore, pageId, saved)
        }),
      setPriority: (id, level) =>
        void afterSave(id, () => setBlockPriority(pageStore, pageId, id, level)),
      setPriorities: (ids, level) =>
        void afterSaveAll(ids, async (saved) => {
          await setColumnOnBlocks(pageStore, pageId, saved, 'priority', () => level)
        }),
      duplicate: (ids) => {
        // As in `pasteOnBlockPath`.
        readAgain()
        void afterSaveAll(ids, async (saved) => {
          const { duplicateBlock, pasteBlocks } = pageStore.getState()
          const [id, ...more] = saved as [string, ...string[]]
          if (more.length === 0) await duplicateBlock(id)
          else {
            const text = unwrap(await commands.getBlocksSource(saved, true))
            await pasteBlocks(more.at(-1) as string, { kind: 'blocks', text, cut: [] })
          }
          save.writes += 1
          await bringIn(pageStore.getState().blocks, undefined, {})
        })
      },
      openDatePicker,
      setDueDate: (id, date) => void afterSave(id, () => setBlockDueDate(id, date)),
      openDatesPicker: (ids, mode) =>
        void afterSaveAll(ids, (saved) => {
          openDatePicker(saved, mode)
          return Promise.resolve()
        }),
      openDateLinkPicker,
      // After the save, so the block exists: the drawer writes to it.
      openPropertyDrawer: (id, key) =>
        void afterSave(id, () => {
          setDrawerBlockId(id)
          setDrawerKey(key)
          return Promise.resolve()
        }),
      openHistory: (id) =>
        void afterSave(id, () => {
          setHistoryBlockId(id)
          return Promise.resolve()
        }),
      // Read again in turn with the saves: the page, its properties among it.
      propertiesEdited: () => {
        readAgain()
        // An editor closed by Enter or Escape left the focus nowhere: the caret goes
        // back, once that key is done with, or the Enter would split the block.
        setTimeout(() => {
          const focused = document.activeElement
          if (!editor.isDestroyed && (focused === null || focused === document.body)) {
            editor.view.focus()
          }
        })
      },
      attachmentsChanged: readAgain,
      attach: (id, files) => attach(id, files, true),
      attachPicked: (id, files) => attach(id, files, false),
      // As a click on block mode's static block, which takes it into editing.
      edit: (id) => {
        cursorInto(editor, id)
      },
      // Written in turn with the saves: the read its change to the store asks for comes after it.
      saveQuery: (id, expression) => {
        let ran = false
        let saved = false
        return afterSave(id, async () => {
          // The text just saved, and its place among the blocks: a save leaves the store alone.
          await read()
          ran = true
          saved = await writeBuiltQuery(pageStore, id, expression, () =>
            unfoldHeading(editor.view, id),
          )
        }).then(() => {
          // The block was gone, or its save failed: say so, as the store's refused write does.
          if (!ran) notify.error(t('error.saveFailed'))
          return saved
        })
      },
      // A date picked: written in turn with the saves, so no read of a save's overtakes it.
      // An until date is a property, which page mode shows from its own read.
      pick: (step, again) => {
        void enqueue(step)
        if (again) readAgain()
      },
      // Shown at once, so the next key reads it; written once the block exists, as block mode writes it.
      setListStyle: (id, style, always = false) => {
        // A task that stores `style` too (an older version left one) is not shown as it, so it still needs the write.
        if (!always && lists.styleOf(id) === style && lists.shownStyleOf(id) === style) return
        const seq = lists.want(id, style)
        // Refused, or not run as the block was not saved: it shows the style last read.
        let written: ListStyle | null = null
        // One undo entry with the save just before, which made the kind change, if one did.
        void holdUndoWhile(pageId, () =>
          afterSave(id, async () => {
            try {
              notifyUndoNewAction(pageId, await setListStyle(id, style))
              written = style
              // A task is a list kind: a typed `- ` or `1. ` takes the task state off.
              if (style !== 'none') await clearTaskStates(pageStore, [id])
            } catch (err) {
              logger.error('PageModeEditor', 'Failed to write a list style', { id, style }, err)
              notify.error(
                t(
                  style === 'none'
                    ? 'blockTree.clearListStyleFailed'
                    : 'blockTree.setListStyleFailed',
                ),
              )
            }
          }),
        ).then(() => lists.settle(id, seq, written))
      },
      // A failure is logged and told, and resolves the refs of the clears made before it.
      clearLists: async (ids) => {
        const refs: OpRef[] = []
        for (const id of ids) {
          if (lists.styleOf(id) === 'none') continue
          const seq = lists.want(id, 'none')
          let written: ListStyle | null = null
          try {
            refs.push(...(await setListStyle(id, 'none')))
            written = 'none'
          } catch (err) {
            logger.error('PageModeEditor', "Failed to clear a new task's list style", { id }, err)
            notify.error(t('blockTree.clearListStyleFailed'))
            return refs
          } finally {
            lists.settle(id, seq, written)
          }
        }
        return refs
      },
      // Block mode's handler on the caret's block: a command that writes to it after the save.
      command: (item) => {
        const id = cursorBlock()
        if (id === null) return
        if (runsAtOnce(item.id)) {
          void runCommand([id], item)
          return
        }
        runAfterSave([id], item)
      },
      turnInto: runAfterSave,
      openMoveToPage: setMovingIds,
      turnIntoPage: (id) =>
        void afterSaveAll(withSections(editor.state, [id]), async ([, ...folded]) => {
          await read()
          await turnIntoPage(pageStore, id, createPage, folded)
        }),
      // The store's change takes the blocks out of the document, as one made elsewhere does.
      moveToPage: (ids, pick, leaveLink) =>
        void afterSaveAll(
          withSections(editor.state, ids),
          async (carried) => {
            // The blocks' places as just saved: a save leaves the store alone.
            await read()
            await moveToPickedPage({
              pageStore,
              ids,
              carried,
              pick,
              leaveLink,
              onCreatePage: createPage,
            })
          },
          true,
        ),
      pasteOnBlockPath: (paste) => {
        onBlockPath.add(paste)
        // First what another device wrote: this paste's undo is not to take it back.
        readAgain()
        let ran = false
        let landed: Landed | null = null
        const kept = keepTypedDuringPaste(editor.view)
        void afterSave(paste.blockId, async () => {
          ran = true
          landed = await landOnBlockPath(editor.view, paste, pageStore.getState().pasteBlocks)
          if (landed === null || editor.isDestroyed) return
          // A write: the rows `pasteBlocks` set before its reload, queued for `bringIn`, are stale.
          save.writes += 1
          // The store holds the page as the paste left it (`pasteBlocks` reads it again).
          await bringIn(pageStore.getState().blocks, undefined, { over: paste.over })
          if (!editor.isDestroyed) caretAtJoin(editor.view, paste, landed, kept())
        }).then(async () => {
          onBlockPath.delete(paste)
          const typed = kept()
          if (editor.isDestroyed) {
            // The page was closed before the save ahead of the paste had answered.
            const { pasteBlocks } = pageStore.getState()
            if (!ran) landed = { ids: await pasteBlocks(paste.blockId, paste.input), after: '' }
            writeAtJoin(pageStore, landed?.ids.at(-1) ?? paste.blockId, landed?.after ?? '', typed)
            return
          }
          // The block was gone, or its save failed: the text goes in here, not lost.
          if (!ran) pasteAsText(editor.view, paste)
          typeInto(editor.view, typed)
        })
      },
    }

    /** Commit the task marker a paste left in the caret's block. */
    const takePastedTask = (before: PMNode): void => {
      if (caretIn === null || gainsTask(caretIn, before, editor.state.doc) === false) return
      pastedTasks.add(caretIn)
      void flush()
    }

    /** What is typed in a block goes with it to a new id, to be read as the block is left. */
    const followRekeyed = (transaction: Transaction): void => {
      const rekeyed = transaction.getMeta(REKEYED) as ReadonlyMap<string, string> | undefined
      for (const [id, now] of rekeyed ?? []) {
        const loaded = typedIn.get(id)
        if (loaded !== undefined) typedIn.set(now, loaded)
        typedIn.delete(id)
      }
    }

    const onTransaction = ({
      transaction,
      appendedTransactions,
    }: {
      transaction: Transaction
      appendedTransactions: Transaction[]
    }): void => {
      followRekeyed(transaction)
      const was = caretIn
      caretIn = cursorBlock()
      const depth = undoDepth(editor.state)
      const undone = isHistoryTransaction(transaction) && depth < undoable
      undoable = depth
      if (transaction.docChanged && onBlockPath.size > 0) {
        const mapping = new Mapping(
          [transaction, ...appendedTransactions].flatMap((tr) => tr.mapping.maps),
        )
        for (const paste of onBlockPath) mapPaste(paste, mapping)
      }
      if (transaction.docChanged && transaction.getMeta(REMOTE_PATCH) !== true) {
        const maps = [transaction, ...appendedTransactions].flatMap((tr) => tr.mapping.maps)
        for (const id of changedBlocks(editor.state.doc, maps)) {
          if (undone) {
            // An undo types nothing, so a marker it brings back stays text, also one typed and
            // taken out before it was committed. Back to what the block was before it was
            // edited, nothing typed is left to commit.
            const loaded = typedIn.get(id)
            const now = blockById(editor.state.doc, id)
            if (loaded && now?.eq(loaded)) typedIn.delete(id)
            else if (typedIn.has(id) && gainsTask(id, transaction.before, editor.state.doc))
              typedIn.set(id, now)
          } else if (transaction.getMeta(AS_TEXT) === true) {
            typedIn.set(id, blockById(editor.state.doc, id))
          } else if (!typedIn.has(id)) {
            const loaded = blockById(transaction.before, id)
            // Not a block cut and pasted back: page mode knew it before.
            const known = save.saved.has(id) || save.deletedAt.has(id)
            if (loaded !== null || !known) typedIn.set(id, loaded)
          }
        }
        if (isPaste(transaction)) takePastedTask(transaction.before)
        const given = madeTasks.changed(transaction, editor.state, (doc, id) => {
          const before = beforeTask.get(id)
          return before !== undefined && blockById(doc, id)?.eq(before) === true
        })
        for (const [id, kind] of given) void actions.current.setKind(id, kind)
        dueBy ??= Date.now() + DRAFT_MAX_LATENCY_MS
        clearTimeout(timer)
        timer = setTimeout(
          () => void flush(),
          Math.min(CONTENT_COMMIT_DEBOUNCE_MS, dueBy - Date.now()),
        )
      }
      // Block mode commits what was typed as the block is left: here, as the caret leaves it.
      if (was !== caretIn && was !== null && typedIn.has(was)) void flush()
    }
    let unregisterDraft = (): void => {}
    // As block mode's focused block: an export flushes this first (`flushActiveDraft`).
    const onFocus = (): void => {
      setActiveEditor(editor)
      unregisterDraft()
      unregisterDraft = registerActiveDraftFlush(pageId, () =>
        running ? Promise.resolve() : flush(),
      )
    }
    const onBlur = (): void => void flush()
    // As block mode's draft autosave: the window hidden or closing saves now.
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') void flush()
    }
    const onPageHide = (): void => void flush()
    // An upload, or a revert elsewhere, changed attachments outside the list's own handlers.
    const unsubscribeAttachments = subscribeToAttachmentInvalidation(readAgain)
    editor.on('transaction', onTransaction)
    editor.on('focus', onFocus)
    editor.on('blur', onBlur)
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', onPageHide)

    // A reload of the store from elsewhere; one that overlapped a write may predate it.
    let writesAtRead = save.writes
    const unsubscribe = pageStore.subscribe((state, previous) => {
      if (reading || editor.isDestroyed) return
      if (state.loading && !previous.loading) writesAtRead = save.writes
      if (state.loading || state.blocks === previous.blocks) return
      const fresh = state.blocks
      const since = writesAtRead
      void enqueue(async () => {
        await bringIn(save.writes === since ? fresh : await read())
      })
    })
    // A reload that landed while page mode was opening, before this heard of any.
    if (pageStore.getState().blocks !== blocks) {
      void enqueue(() => bringIn(pageStore.getState().blocks))
    }

    const { cursor = null, place: asked = null } = openedOn() ?? {}
    // Before the caret can scroll the page.
    const place = placeToOpen(asked)
    // A block focused for block mode to edit, as a new journal day focuses its template's first.
    const takeFocused = (): void => {
      const { focusedBlockId, setFocused } = useBlockStore.getState()
      if (focusedBlockId !== null && cursorInto(editor, focusedBlockId, 0, !focusIsInUse()))
        setFocused(null)
    }
    // The day can show before the journal knows that block, so one focused later is taken too, but
    // only until the text first has the focus: leaving for block mode focuses a block there.
    const unsubscribeFocused = useBlockStore.subscribe(takeFocused)
    editor.on('focus', unsubscribeFocused)
    if (cursor !== null) cursorInto(editor, cursor.blockId, cursor.pos, !focusIsInUse())
    else {
      takeFocused()
      // A new or empty page takes typing at once, as block mode focuses the block it creates on one.
      if (blocks.length <= 1 && !blocks[0]?.content && !focusIsInUse()) focusSoon(editor)
    }
    // Held: a picture above it can load later, and WebKit does not keep the place as it grows.
    const letGo = place === null ? undefined : holdScroll(place, null, undefined, 'page')
    shown()

    return () => {
      letGo?.()
      unsubscribe()
      unsubscribeFocused()
      unsubscribeAttachments()
      editor.off('transaction', onTransaction)
      editor.off('focus', onFocus)
      editor.off('blur', onBlur)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', onPageHide)
      unregisterDraft()
      if (getActiveEditor() === editor) setActiveEditor(null)
      // Leaving the page: the save outlives the editor, and the page's next
      // page-mode session waits for it before it reads the page.
      pageLeft = true
      const recorded = holdUndo(save.pageId)
      const saved = flush(true).then(async () => {
        const named = new Set(inlineImageIds(docToSave().toJSON()))
        for (const [id, pictures] of attachments.removed(named)) {
          await deleteRemovedPictures(save.pageId, id, pictures)
        }
      })
      void saved.finally(recorded)
      const left = { saved, caret: caretAtLeave.current }
      savesInFlight.set(pageId, left)
      void left.saved.then(() => {
        if (savesInFlight.get(pageId) === left) savesInFlight.delete(pageId)
      })
    }
  }, [editor, pageId, blocks, pageStore, properties, lists, attachments, clearLists])

  // The picker closed: the caret goes back where it was. The dialog's own
  // restore aims at its date field, which its autofocus took first.
  const pickerWasOpen = useRef(false)
  useEffect(() => {
    if (datePickerOpen) pickerWasOpen.current = true
    else if (pickerWasOpen.current && editor !== null && !editor.isDestroyed) {
      pickerWasOpen.current = false
      editor.view.focus()
    }
  }, [datePickerOpen, editor])

  // A link from elsewhere to a block of this page lands the cursor on it.
  const selectedBlockId = useNavigationStore((s) => s.selectedBlockId)
  useEffect(() => {
    if (editor === null || selectedBlockId === null) return
    if (!cursorInto(editor, selectedBlockId)) notify.error(t('error.blockNotFound'))
    useNavigationStore.getState().clearSelection()
  }, [editor, selectedBlockId])

  const revealBlockId = useInPageFindStore((s) => s.revealBlockId)
  useEffect(() => {
    if (editor !== null && revealBlockId !== null) unfoldOver(editor.view, revealBlockId)
  }, [editor, revealBlockId])

  useEffect(() => {
    if (editor === null) return
    const onFoldHeadings = (e: Event): void => {
      const { pageId: asked, fold } = (e as CustomEvent<FoldHeadingsRequest>).detail
      if (asked === pageId) foldAllHeadings(editor.view, fold)
    }
    window.addEventListener(FOLD_HEADINGS_EVENT, onFoldHeadings)
    return () => window.removeEventListener(FOLD_HEADINGS_EVENT, onFoldHeadings)
  }, [editor, pageId])

  useImperativeHandle(
    ref,
    () => ({
      flush: () => flushRef.current(),
      cursor: () => {
        const current = editorRef.current
        return current === null || !current.view.hasFocus() ? null : caretOf(current)
      },
      writeAtEnd: () => {
        const current = editorRef.current
        if (current === null) return
        writeAtEnd(current.state, current.view.dispatch)
        current.commands.focus()
      },
      writeAt: (id) => {
        const current = editorRef.current
        if (current === null) return false
        if (id === undefined || !cursorInto(current, id)) current.commands.focus('start')
        return true
      },
    }),
    [],
  )

  // Focus left the document (the box `SURFACE` and the text in it), or the toolbar, for `related`.
  const leave = (related: Element | null): void => {
    const surface = editor?.view.dom.closest<HTMLElement>(`[${SURFACE}]`)
    if (surface == null || !focusStaysInEditor(surface, related)) setEditing(false)
  }

  return (
    <>
      {editor !== null && editing && (
        <PageToolbar
          editor={editor}
          actions={actions}
          lists={lists}
          pageStore={pageStore}
          blockMenuOpen={blockMenuOpen}
          onBlur={leave}
        />
      )}
      {/* The document's frame, as GitLab's editor draws one: the text, and a footer under it
          with a hint and the switch to Edit as Markdown. Drawn while the document is edited
          (`editing` covers the toolbar outside it) or the focus is in the footer; at rest the
          page reads as block mode's does, and the frame keeps its room, so editing moves
          nothing. It starts where block mode's first box does (`page-mode-frame`), and with its
          footer ends where the Add block button does; a phone's runs to the screen's sides. */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- a tap under the text writes on at its end, as one further down does (`WriteBelow`); the keyboard has the text itself */}
      <div
        // On the frame, not on the text: an embed's clicks come up beside its element (`ReactRenderer`).
        {...linkClick}
        // A tap's own: a mouse may start a sweep over the text here.
        onMouseDown={(e) => {
          linkClick.onMouseDown?.(e)
          const target = e.target as Element
          if (!isTouch || target.closest(`[${SURFACE}], button`) !== null) return
          // A tap in an overlay a block opened arrives here through the React tree.
          if (!e.currentTarget.contains(target)) return
          // Kept, the focus does not leave and come back.
          e.preventDefault()
          if (editor === null) return
          if (endsClosed(editor.state)) writeAtEnd(editor.state, editor.view.dispatch)
          editor.commands.focus('end')
        }}
        className={cn(
          'page-mode-frame group/frame rounded-md border border-transparent data-editing:border-border focus-within:border-border',
          isTouch && phoneLayout && 'rounded-none border-x-0 border-t-0 pt-px',
          // A journal day's Add block button stands this much nearer its last block.
          onEditSource === undefined && '-mb-2',
        )}
        data-editing={editing || undefined}
      >
        <BlockResolversProvider value={resolvers}>
          {/* Where Escape leaves the focus: ringed, and Tab from it goes back into the text.
              Positioned: the grip is placed in it (`page-gutter.ts`). */}
          <EditorContent
            editor={editor}
            tabIndex={-1}
            // A phone's chevrons end their lines, and it has no grip (`editor.css`).
            className={cn(
              'relative rounded-md focus-ring-visible',
              isTouch && phoneLayout && 'page-mode-phone',
            )}
            onFocus={() => setEditing(true)}
            onBlur={(e) => leave(e.relatedTarget as Element | null)}
            {...{ [SURFACE]: '' }}
          />
        </BlockResolversProvider>
        <div
          data-slot="under-lines"
          className="invisible flex items-center justify-between gap-2 border-t border-border px-4 py-1 coarse:py-0.5 text-xs text-muted-foreground group-focus-within/frame:visible group-data-editing/frame:visible"
        >
          <PageFooterHint />
          {onEditSource !== undefined && (
            <Button variant="link" size="xs" className="shrink-0 px-0" onClick={onEditSource}>
              <FileCode aria-hidden="true" />
              {/* The icon alone on a phone: the hint beside it takes the line. */}
              <span className={cn(isTouch && phoneLayout && 'sr-only')}>
                {t('pageSource.edit')}
              </span>
            </Button>
          )}
        </div>
      </div>
      {/* Block mode's own: the marks and the link on a selection, and Ctrl+K. */}
      {editor !== null && <SelectionBubbleMenu editor={editor} caretInLinkOnTouch={false} />}
      {/* The caret's link, table, code block or selected image (#5691). */}
      {editor !== null && <PageBubbleMenus editor={editor} />}
      {editor !== null && <PageGripTip editor={editor} />}
      <PageBlockMenu
        editor={editor}
        pageId={pageId}
        pageStore={pageStore}
        actions={actions}
        onOpenLinkInNewTab={openLinkInNewTab}
        onOpenChange={setBlockMenuOpen}
      />
      {datePickerOpen && (
        <Suspense fallback={null}>
          <BlockDatePicker
            mode={datePickerMode}
            value={datePickerValue}
            anchor={datePickerAnchor}
            count={datePickerCount}
            word={datePickerWord}
            onSelect={(day) => {
              if (day === undefined) return
              // Closes now: the pick waits its turn behind the saves, and
              // `handleDatePick` closes the picker only when it runs.
              setDatePickerOpen(false)
              actions.current.pick(() => handleDatePick(day), datePickerMode === 'repeat-until')
            }}
            onClose={() => setDatePickerOpen(false)}
            onClear={() => {
              setDatePickerOpen(false)
              actions.current.pick(clearPickerDate, false)
            }}
          />
        </Suspense>
      )}
      {drawerBlockId !== null && (
        <Suspense fallback={null}>
          <BlockPropertyDrawer
            blockId={drawerBlockId}
            focusKey={drawerKey}
            open
            onOpenChange={(open) => {
              if (open) return
              setDrawerBlockId(null)
              setDrawerKey(undefined)
              actions.current.propertiesEdited()
            }}
          />
        </Suspense>
      )}
      <LazyOverlay open={historyBlockId !== null} name="Block history" nameKey="history.title">
        <BlockHistorySheet
          blockId={lastHistoryBlockId}
          open={historyBlockId !== null}
          onOpenChange={() => {
            setHistoryBlockId(null)
            actions.current.propertiesEdited()
          }}
        />
      </LazyOverlay>
      {slash.dialogs}
    </>
  )
}
