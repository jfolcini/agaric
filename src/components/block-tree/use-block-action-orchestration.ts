import type { TFunction } from 'i18next'
import type { RefObject } from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'

import { stepToNextDay, treeHasLines } from '@/components/block-tree/day-edges'
import { scrollPage } from '@/components/block-tree/page-step'
import { consumePendingSplit } from '@/components/block-tree/use-block-flush'
import { caretAt, CHIP, onLineOfText, textPointAtLine } from '@/editor/click-caret'
import { shouldSplitOnBlur } from '@/editor/content-delta'
import { type HeldSelection, holdEditorSelection } from '@/editor/held-selection'
import { parse } from '@/editor/markdown-serializer'
import { getSelectionProbe } from '@/editor/pm-selection-probe'
import { DELETE, keepTypedDuringPaste, onOneLine, typeInto } from '@/editor/type-ahead'
import type { DocNode } from '@/editor/types'
import type { DeleteBlockOpts } from '@/editor/use-block-keyboard'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { announce } from '@/lib/announcer'
import type { OpRef } from '@/lib/bindings'
import { newBlockId } from '@/lib/block-id'
import { planSplit } from '@/lib/block-tree-ops'
import { parseEmbedToken } from '@/lib/embed-token'
import { logLatencySample } from '@/lib/latency-sample'
import type { ListStyle, SettleShownListStyle } from '@/lib/list-style'
import { clearListStyle, setListStyle, shownListStyle, showListStyle } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { focusTitleAbove } from '@/lib/page-title-focus'
import { setTodoState } from '@/lib/repeat-utils'
import type { FlatBlock } from '@/lib/tree-utils'
import type { MountedBlocks } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import { carriesNothing } from '@/stores/empty-block-cleanup'
import type { usePageBlockStoreApi } from '@/stores/page-blocks'
import type { DeleteBlockOptions } from '@/stores/page-blocks-types'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'
import { holdUndo, holdUndoWhile } from '@/stores/undo-holds'
import { classifyUnmountFlush, textToSave } from '@/stores/unmount-flush'

/**
 * A text holding nothing typed, in as many top-level blocks as `markdown`.
 * Against it the leave-time flush commits the task marker, `key:: value` lines
 * and `#name`s `markdown` holds, and finds no block added, so its paragraphs
 * stay one block.
 */
function untypedBaseline(markdown: string): string {
  const blocks = parse(markdown).content?.length ?? 1
  return Array.from({ length: blocks }, () => '.').join('\n\n')
}

/**
 * Read the block Enter split off, holding `split.after`, as typed, as page mode
 * reads a new block: the task marker, `key:: value` lines or `#name` it holds
 * are committed when the caret leaves it, and its paragraphs stay one block, as
 * page mode keeps them. Plain text keeps the stored baseline, so leaving writes
 * nothing.
 */
function readSplitOffAsTyped(
  editor: Pick<RovingEditorHandle, 'activeBlockId' | 'readAsTyped'>,
  blockId: string,
  split: { after: string },
): void {
  const untyped = untypedBaseline(split.after)
  if (classifyUnmountFlush(untyped, split.after).kind === 'edit') return
  if (editor.activeBlockId === blockId) editor.readAsTyped(untyped)
}

/**
 * Scroll the block's DOM node into view after a reorder, so the viewport
 * tracks the moved block. Waits a frame for React to commit the new layout and
 * uses `block: 'nearest'`, leaving visible blocks in place. No-ops when the
 * node is absent (virtualised away, or being remounted by the roving editor).
 */
export function scrollBlockIntoView(blockId: string): void {
  requestAnimationFrame(() => {
    document.querySelector(`[data-block-id="${blockId}"]`)?.scrollIntoView({ block: 'nearest' })
  })
}

/**
 * Announce a move's real outcome once the store action resolves: `true` on a
 * committed move, `false` on a no-op (boundary reached) or a caught backend
 * error (which also toasts). Announcing before it settled reported a phantom
 * "moved". Runs `onSuccess` (e.g. scroll) only on a real move.
 */
function announceMoveResult(
  result: Promise<boolean>,
  t: TFunction,
  successKey: string,
  onSuccess?: () => void,
): Promise<void> {
  return result
    .then((ok) => {
      announce(t(ok ? successKey : 'announce.moveFailed'))
      if (ok) onSuccess?.()
    })
    .catch(() => {
      announce(t('announce.moveFailed'))
    })
}

/**
 * A Backspace-at-start merge must not let the current block's text re-parse as
 * a new block construct once concatenated onto the previous block's paragraph.
 * A leading marker (`- bar`, `# h`, `> q`, `1. x`, `- [ ] task`) would turn the
 * joined-in text into a list item / heading / blockquote, so exactly one marker
 * is stripped from the first line and only its inline text carried over.
 * Conservative: it fires only when the previous block is non-empty (a real
 * join) and leaves interior lines and inline marks (`**bold**`) untouched.
 */
const LEADING_BLOCK_MARKER_RE =
  /^(?:\s{0,3})(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,9}[.)]\s+)/

export function stripLeadingBlockMarker(content: string): string {
  // Operate only on the first line so a multi-line current block keeps its
  // remaining structure; the join only affects where it meets the prev block.
  const newlineIdx = content.indexOf('\n')
  const firstLine = newlineIdx === -1 ? content : content.slice(0, newlineIdx)
  const rest = newlineIdx === -1 ? '' : content.slice(newlineIdx)
  const stripped = firstLine.replace(LEADING_BLOCK_MARKER_RE, '')
  // Only rewrite when a marker was actually present (avoid mangling plain text
  // and avoid trimming legitimate leading whitespace on unmarked lines).
  return stripped === firstLine ? content : stripped + rest
}

/**
 * Build the merged markdown for a Backspace-at-start join: the previous
 * block's content followed by the current block's content with any leading
 * block-construct marker neutralized (see {@link stripLeadingBlockMarker}).
 * When the previous block is empty there is no paragraph to absorb the text,
 * so the current content is carried over verbatim (nothing to mangle).
 */
function joinMergedContent(prevContent: string, currentContent: string): string {
  if (prevContent === '') return currentContent
  return prevContent + stripLeadingBlockMarker(currentContent)
}

/**
 * Undo {@link joinMergedContent} on `edited`, the joined text with what was
 * typed at the join: the current block's text with that typing at its start.
 * `null` when the edit is not one insertion at the join.
 */
function unjoin(prevContent: string, currentContent: string, edited: string): string | null {
  const joined = joinMergedContent(prevContent, currentContent)
  const tail = joined.slice(prevContent.length)
  if (edited.length < joined.length || !edited.startsWith(prevContent) || !edited.endsWith(tail)) {
    return null
  }
  const typed = edited.slice(prevContent.length, edited.length - tail.length)
  return currentContent.slice(0, currentContent.length - tail.length) + typed + tail
}

/**
 * Node types a Backspace-at-start merge must NOT textually join into: when the
 * previous block's markdown ends in one of these verbatim constructs, appended
 * raw text corrupts it instead of joining after it:
 *   - code fence: '```js\ncode\n```' + 'text' leaves the fence unclosed.
 *   - math block: '$$\nE=mc^2\n$$' + 'text' degrades to plain paragraphs.
 *   - divider: '---' + 'text' re-parses as the paragraph '---text'.
 *   - table: the appended text breaks the last row's shape.
 * The keyboard guard only inspects the CURRENT editor's node type, so a plain
 * paragraph merging INTO one of these still reached the join.
 */
const VERBATIM_MERGE_TARGET_TYPES = new Set(['codeBlock', 'table', 'math_block', 'horizontalRule'])

/**
 * True when the previous block's parsed markdown ends in a verbatim construct
 * (see {@link VERBATIM_MERGE_TARGET_TYPES}). The merge handlers treat this as
 * a no-op join — keep both blocks, only move the caret (Logseq behaviour
 * against code blocks) — because there is no safe textual concatenation.
 */
function endsInVerbatimBlock(prevDoc: DocNode): boolean {
  const last = prevDoc.content?.at(-1)
  return last != null && VERBATIM_MERGE_TARGET_TYPES.has(last.type)
}

/** The mirror, for Delete at a block's end: the next block opens with such a construct. */
function opensWithVerbatimBlock(nextDoc: DocNode): boolean {
  const first = nextDoc.content?.[0]
  return first != null && VERBATIM_MERGE_TARGET_TYPES.has(first.type)
}

/** How far the caret is from the start of the text in `editor`. */
function caretOffset(editor: RovingEditorHandle['editor']): number {
  const start = editor && getSelectionProbe()?.atStartFrom(editor.state.doc)
  return typeof start === 'number' ? (editor?.state.selection.from ?? start) - start : 0
}

/** What a line with no text can be of. */
const TEXT_FRAME_TYPES: ReadonlySet<string> = new Set([
  'doc',
  'paragraph',
  'heading',
  'blockquote',
  'hardBreak',
])

/**
 * Whether it shows no text: a heading or a quote begun and left is as empty as a blank line. A
 * callout shows its title.
 */
function isBlank(node: {
  type: string
  text?: string
  attrs?: { calloutType?: string }
  content?: readonly unknown[]
}): boolean {
  if (node.type === 'text') return (node.text ?? '').trim() === ''
  if (!TEXT_FRAME_TYPES.has(node.type) || node.attrs?.calloutType) return false
  return (node.content ?? []).every((child) => isBlank(child as Parameters<typeof isBlank>[0]))
}
const isBlankText = (text: string | null | undefined): boolean => isBlank(parse(text ?? ''))

/** Whether the text opens with a marker, as a heading's. */
const isFramed = (text: string): boolean =>
  (parse(text).content?.[0]?.type ?? 'paragraph') !== 'paragraph'

/**
 * Plan the reparent of a deleted blank block's children onto the row above.
 * Reads the FULL flat tree (`blocks`): `collapsedVisible` hides a collapsed
 * source's children.
 *
 * Returns the source's direct children in document order and the target slot
 * (`newIndex`), the target's current direct-child count, so they land after any
 * children the target has, as `merge_blocks` places a merged-away block's.
 * `null` when the source has no children. Each child is a selection root, so
 * `moveBlocks` carries its subtree along.
 */
function planChildReparent(
  blocks: FlatBlock[],
  sourceId: string,
  targetId: string,
): { childIds: string[]; newIndex: number } | null {
  const childIds = blocks.filter((b) => (b.parent_id ?? null) === sourceId).map((b) => b.id)
  if (childIds.length === 0) return null
  const newIndex = blocks.filter((b) => (b.parent_id ?? null) === targetId).length
  return { childIds, newIndex }
}

/** The focused editor's markdown, the content it was mounted with, and what is selected in it. */
interface EditorCapture {
  content: string
  loaded: string
  selection: HeldSelection | null
}

export interface UseBlockActionOrchestrationParams {
  focusedBlockId: string | null
  /**
   * The ACTIVE view projection, in rendered document order — every neighbour
   * lookup in this hook (focus prev/next, the Backspace merge target, the
   * delete boundary guard and its post-delete refocus) walks it, so it must
   * contain exactly the rows `BlockListRenderer` mounts.
   *
   * Brand-gated (`MountedBlocks`): this parameter was once handed the un-zoomed
   * page list, which typechecked because both lists were `FlatBlock[]`. Only
   * `useBlockZoom` derives this type, so the page-wide list is not a legal
   * argument.
   */
  collapsedVisible: MountedBlocks
  /**
   * The FULL flat tree (not the collapsed/visible projection). The delete of a
   * blank block needs it to find the block's direct children (hidden by
   * `collapsedVisible` when it is collapsed) so they can be reparented onto the
   * row above instead of soft-deleted by the `delete_block` cascade.
   */
  blocks: FlatBlock[]
  /**
   * Mount the first row past the mount cap and return it (`null` when none).
   * `collapsedVisible` stops at the cap, so ArrowDown on the last mounted row
   * was a dead end. A callback rather than the uncapped list keeps the
   * `MountedBlocks` brand gate intact. Optional: callers with no cap omit it.
   */
  revealNextMounted?: () => FlatBlock | null
  /** Mount every row past the mount cap and return the last: where Ctrl+End goes. */
  revealLast: () => FlatBlock | null
  rovingEditor: Pick<
    RovingEditorHandle,
    | 'editor'
    | 'activeBlockId'
    | 'mount'
    | 'unmount'
    | 'getMarkdown'
    | 'originalMarkdown'
    | 'splitAtCaret'
    | 'storedMarkdown'
    | 'readAsTyped'
    | 'markCommitted'
  >
  /**
   * A block's stored list style as it shows now, a write still in flight
   * included: the page's property batch (`BatchPropertiesProvider`'s `peek`).
   */
  listStyleOf: (blockId: string) => ListStyle
  setFocused: (id: string | null) => void
  /** Replace the block selection; a non-empty one also leaves editing. */
  setSelected: (ids: string[]) => void
  handleFlush: () => string | null
  /**
   * Page store API, read for the post-flush remount baseline (see
   * {@link useBlockActionOrchestration}'s `remount`).
   */
  pageStore: ReturnType<typeof usePageBlockStoreApi>
  remove: (id: string, options?: DeleteBlockOptions) => Promise<unknown>
  /**
   * Reparent a contiguous run of blocks (in document order) under a new parent
   * at the given 0-based sibling slot. The blank-block delete moves its
   * children onto the row above with it before removing the block.
   */
  moveBlocks: (ids: string[], newParentId: string | null, newIndex: number) => Promise<unknown>
  /** Enter inside a block's text, as the page store's `splitOff`. */
  splitOff: (
    blockId: string,
    before: string,
    after: string,
    newId: string,
    options?: { baseText?: string },
  ) => Promise<boolean>
  /** A merge into the row above, as the page store's `mergeInto`. */
  mergeInto: (
    blockId: string,
    intoId: string,
    mergedText: string,
    options?: { baseText?: string },
  ) => Promise<boolean>
  indent: (id: string) => Promise<boolean>
  dedent: (id: string) => Promise<boolean>
  moveUp: (id: string) => Promise<boolean>
  moveDown: (id: string) => Promise<boolean>
  createBelow: (
    afterBlockId: string,
    content: string,
    blockId: string,
    firstChild?: boolean,
  ) => Promise<string | null>
  /** An empty block right above another, as the page store's `createAbove`. */
  createAbove: (beforeBlockId: string, blockId: string) => Promise<string | null>
  /** Whether `blockId` is folded over blocks: Delete joins none, as it would hide or free them. */
  isFoldedParent: (blockId: string) => boolean
  /**
   * Whether Enter at the end of `blockId` creates the first of the blocks under
   * it (they show, or it is a folded heading) instead of the block after them.
   */
  firstChildOnEnter?: ((blockId: string) => boolean) | undefined
  /**
   * Ids BlockTree's leaked-empty-block cleanup must skip exactly once. Enter with
   * all of a block's text selected leaves that block empty and moves on: its
   * delete, which is no undo step, would keep an undo from bringing the text
   * back. Registered before focus moves, consumed by the cleanup effect on that
   * focus change, and withdrawn when the create fails, which restores the text.
   * Optional: isolated hook tests may omit it.
   */
  preserveEmptyBlockIds?: RefObject<Set<string>>
  /**
   * Discard any persisted draft for the given block. Called by Discard, and
   * after a successful caret split to drop the departed block's now-stale
   * pre-split draft row.
   */
  discardDraft: (blockId: string) => void
  t: TFunction
}

export interface UseBlockActionOrchestrationReturn {
  handleFocusPrev: (caretX?: number) => void
  handleFocusNext: (caretX?: number) => void
  handlePageStep: (direction: 1 | -1) => void
  handleFocusEdge: (edge: 'first' | 'last') => void
  handleDeleteBlock: (opts?: DeleteBlockOpts) => void
  handleIndent: () => void
  handleDedent: () => void
  handleMoveUp: () => void
  handleMoveDown: () => void
  handleIndentById: (id: string) => Promise<void>
  handleDedentById: (id: string) => Promise<void>
  handleMoveUpById: (id: string) => Promise<void>
  handleMoveDownById: (id: string) => Promise<void>
  handleMergeWithPrev: () => Promise<void>
  handleMergeWithNext: () => Promise<void>
  handleMergeById: (blockId: string) => Promise<void>
  handleEnterSave: () => Promise<void>
  handleEscapeSave: () => void
}

/**
 * Where in its block Enter splits: `whole` where the selected text was all of
 * it. Blanks before the caret are no text to keep above.
 */
function placeOf(
  split: ReturnType<RovingEditorHandle['splitAtCaret']>,
): 'start' | 'middle' | 'end' | 'whole' {
  if (split === null) return 'end'
  const nothingBefore = split.atStart || split.before.trim() === ''
  if (split.after === '') return nothingBefore ? 'whole' : 'end'
  return nothingBefore ? 'start' : 'middle'
}

/** Whether the arrow keys stop at `block`: an embed would fold into its source under the caret. */
const takesCaret = (block: FlatBlock) => parseEmbedToken(block.content ?? '') === null

export function useBlockActionOrchestration({
  focusedBlockId,
  collapsedVisible,
  blocks,
  revealNextMounted,
  revealLast,
  rovingEditor,
  listStyleOf,
  setFocused,
  setSelected,
  handleFlush,
  pageStore,
  remove,
  moveBlocks,
  splitOff,
  mergeInto,
  indent,
  dedent,
  moveUp,
  moveDown,
  createBelow,
  createAbove,
  isFoldedParent,
  firstChildOnEnter,
  preserveEmptyBlockIds,
  discardDraft,
  t,
}: UseBlockActionOrchestrationParams): UseBlockActionOrchestrationReturn {
  const rovingEditorRef = useRef(rovingEditor)
  // The by-id handlers sit in every row's `BlockActions` context; reading focus
  // at call time keeps a focus move from re-rendering every row.
  const focusedBlockIdRef = useRef(focusedBlockId)
  useLayoutEffect(() => {
    rovingEditorRef.current = rovingEditor
    focusedBlockIdRef.current = focusedBlockId
  })

  // Deletes in flight: a Backspace before the focus has moved on would send one twice.
  const deleting = useRef(new Set<string>())

  // The latest Enter in flight, settling to the block it left focused: the new
  // one, or the one it came from after a failed create (null if the user moved
  // on). A restructure chord waits for it (`afterEnterSettles`).
  const enterInFlight = useRef<Promise<string | null> | null>(null)

  // The empty lines Enter put above the focused block since the focus came to it,
  // which Backspace there takes away again. Nothing was put in one yet.
  const openedAbove = useRef(new Set<string>())
  useLayoutEffect(() => () => openedAbove.current.clear(), [focusedBlockId])

  // A merge that has yet to put the caret where the next key belongs: it asks the
  // backend about the line above, or `handleMergeById` has unmounted the editor,
  // which then reads as empty. An Enter or Backspace meanwhile acts once it settles.
  const merging = useRef<Promise<void> | null>(null)
  const startMerge = useCallback(() => {
    let settle: () => void = () => undefined
    const merge = new Promise<void>((resolve) => {
      settle = resolve
    })
    merging.current = merge
    return () => {
      if (merging.current === merge) merging.current = null
      settle()
    }
  }, [])
  /** The keys, as the latest render has them, for `pressAfter` and `handleMergeById`. */
  const keys = useRef({
    enter: () => undefined as unknown,
    backspace: () => undefined as unknown,
    delete: (_ahead: string) => undefined as unknown,
  })
  const pressAfter = useCallback((settled: Promise<unknown>, key: 'enter' | 'backspace') => {
    void settled.then(() => keys.current[key]())
  }, [])

  // The "leave the list" half of the gesture: Backspace at line start and Enter
  // on an empty styled block both clear the style and do nothing structural.
  // `clearListStyle` shows the block plain at once, so the next keystroke
  // merges / deletes / splits instead of clearing again.
  const clearFocusedListStyle = useCallback(
    async (blockId: string): Promise<void> => {
      try {
        await clearListStyle(blockId)
      } catch (err) {
        logger.error('useBlockActionOrchestration', 'clearListStyle failed', { blockId }, err)
        notify.error(t('blockTree.clearListStyleFailed'))
      }
    },
    [t],
  )

  // The "continue the list" half: the sibling Enter created carries the
  // source block's style, so a numbered procedure keeps numbering without
  // any inheritance from a parent. `handleEnterSave` shows the style when it
  // focuses the sibling, before the create and this write: the gesture it
  // exists for is a second Enter, which lands while they are in flight.
  const continueListStyle = useCallback(
    async (blockId: string, style: ListStyle, shown: SettleShownListStyle): Promise<OpRef[]> => {
      if (style === 'none') return []
      try {
        return await setListStyle(blockId, style)
      } catch (err) {
        // `setListStyle` put back what was shown before it: the style shown on focus.
        shown(false)
        logger.error(
          'useBlockActionOrchestration',
          'setListStyle (Enter continuation) failed',
          { blockId, style },
          err,
        )
        notify.error(t('blockTree.setListStyleFailed'))
        return []
      }
    },
    [t],
  )

  // The task half of the same gesture: Enter in a task makes the next block a
  // task, and Enter on an empty one leaves the list. `showTask` puts the state
  // in the store at once, so the new block shows its checkbox as it appears
  // and the second Enter reads it; `writeTask` writes it, once the block
  // exists, as one undo step with the create.
  const showTask = useCallback(
    (blockId: string, from: string | null, to: string | null) =>
      pageStore.setState((s) => ({
        blocks: s.blocks.map((b) =>
          b.id === blockId && b.todo_state === from ? { ...b, todo_state: to } : b,
        ),
      })),
    [pageStore],
  )
  const writeTask = useCallback(
    (blockId: string, state: string | null): Promise<void> =>
      pageStore.getState().optimisticWrite(blockId, () => ({
        patch: { todo_state: state },
        send: async () => (await setTodoState(blockId, state)).op_refs,
        failed: (err: unknown) => {
          // The rollback put back what `showTask` showed, which was never written.
          if (state !== null) showTask(blockId, state, null)
          logger.error(
            'useBlockActionOrchestration',
            'setTodoState (Enter) failed',
            { blockId },
            err,
          )
          notify.error(t('blockTree.setTaskStateFailed'))
        },
        commit: (refs: OpRef[]) => {
          const { rootParentId } = pageStore.getState()
          if (rootParentId) useUndoStore.getState().onNewAction(rootParentId, refs)
        },
      })),
    [pageStore, showTask, t],
  )
  const taskOf = useCallback(
    (blockId: string) => pageStore.getState().blocksById.get(blockId)?.todo_state ?? null,
    [pageStore],
  )
  // A task shows its checkbox and is keyed as a plain block.
  const focusedListStyle = useCallback(
    (blockId: string): ListStyle => shownListStyle(listStyleOf(blockId), taskOf(blockId) !== null),
    [listStyleOf, taskOf],
  )
  const continueTask = useCallback(
    async (blockId: string, state: string | null): Promise<void> => {
      if (state !== null) await writeTask(blockId, state)
    },
    [writeTask],
  )
  // Enter on an empty list block or task: off the list, as every editor's Enter takes it.
  const leaveList = useCallback(
    async (blockId: string, task: string | null, enterBefore: Promise<unknown> | null) => {
      if (task === null) return clearFocusedListStyle(blockId)
      // The Enter that made this block writes its task once the block exists.
      await enterBefore
      return writeTask(blockId, null)
    },
    [clearFocusedListStyle, writeTask],
  )

  // Save the edited block and step onto `block`; with `caretX`, an Arrow Up /
  // Down, the caret lands on its `line` at that x, read from its static render
  // before the mount; else at the end it steps onto. Saving unmounts the editor, which empties it, so
  // it happens only once there is a block to step onto: past the page's first
  // or last block the arrow leaves the editor as it was.
  const focusNeighbour = useCallback(
    (block: FlatBlock, caretX: number | undefined, line: 'first' | 'last') => {
      handleFlush()
      const content = block.content ?? ''
      const render = document.querySelector(
        `[data-testid="block-static"][data-block-id="${block.id}"]`,
      )
      const caret =
        caretX === undefined || render === null
          ? null
          : textPointAtLine(render, content, caretX, line)
      setFocused(block.id)
      rovingEditorRef.current.mount(block.id, content, {
        cursorPlacement: caret ?? (line === 'first' ? 'start' : 'end'),
      })
      announce(
        t('announce.editingBlock', { preview: content.slice(0, 50) || t('announce.emptyBlock') }),
      )
    },
    [handleFlush, setFocused, t],
  )

  const handleFocusPrev = useCallback(
    (caretX?: number) => {
      const idx = collapsedVisible.findIndex((b) => b.id === focusedBlockId)
      if (idx > 0) {
        const above = collapsedVisible.slice(0, idx)
        const prevBlock = (above.findLast(takesCaret) ?? above.at(-1)) as FlatBlock
        focusNeighbour(prevBlock, caretX, 'last')
        return
      }
      const editor = rovingEditorRef.current.editor
      if (idx < 0 || !editor) return
      // Up, not Left: the title is the line above.
      if (caretX !== undefined && focusTitleAbove(editor.view.dom)) return
      stepToNextDay(editor.view.dom, -1, caretX, handleFlush)
    },
    [collapsedVisible, focusedBlockId, focusNeighbour, handleFlush],
  )

  const firstLine = collapsedVisible[0]
  const lastLine = collapsedVisible.at(-1)
  useEffect(() => {
    const { rootParentId } = pageStore.getState()
    if (!rootParentId || !firstLine || !lastLine) return
    return treeHasLines(rootParentId, (line, caretX) =>
      focusNeighbour(line === 'first' ? firstLine : lastLine, caretX, line),
    )
  }, [pageStore, firstLine, lastLine, focusNeighbour])

  const handleFocusEdge = useCallback(
    (edge: 'first' | 'last') => {
      const block = edge === 'first' ? collapsedVisible[0] : revealLast()
      if (block && block.id !== focusedBlockId) focusNeighbour(block, undefined, edge)
    },
    [collapsedVisible, focusedBlockId, revealLast, focusNeighbour],
  )

  const handlePageStep = useCallback(
    (direction: 1 | -1) => {
      const { editor } = rovingEditorRef.current
      if (!editor) return
      const { view } = editor
      const { left: x, top, bottom } = view.coordsAtPos(editor.state.selection.head)
      const y = (top + bottom) / 2
      const rowIds = collapsedVisible.map((b) => b.id)
      const id = scrollPage(view.dom, { x, y }, direction, rowIds)
      const block = collapsedVisible.find((b) => b.id === id)
      if (!block) return
      if (id !== focusedBlockId) {
        // The row may have been a placeholder: the caret's line is read once the editor is in it.
        flushSync(() => focusNeighbour(block, undefined, 'first'))
      }
      const line = onLineOfText(view.dom, y)
      // Over a link's icon WebKitGTK gives `posAtCoords` the start of the line; `caretAt` gives the link.
      const under = caretAt(x, line)?.node
      const pos =
        under instanceof Element && under.matches(CHIP)
          ? view.posAtDOM(under, 0)
          : view.posAtCoords({ left: x, top: line })?.pos
      // A divider or equation is selected whole, and has no line to put the caret in.
      if (pos !== undefined && !('node' in editor.state.selection)) {
        editor.commands.setTextSelection(pos)
      }
      // As Enter's `focusCreated`: the commit dropped the editor's focus, and the next key with it.
      view.focus()
    },
    [collapsedVisible, focusedBlockId, focusNeighbour],
  )

  const handleDeleteBlock = useCallback(
    (opts?: DeleteBlockOpts) => {
      if (!focusedBlockId) return
      if (deleting.current.has(focusedBlockId)) return
      // A split that has yet to mount the new block reads as empty, as a merge does.
      const splitting = rovingEditorRef.current.activeBlockId === null && enterInFlight.current
      const unsettled = merging.current ?? splitting
      if (unsettled) {
        if (opts?.forward !== true) pressAfter(unsettled, 'backspace')
        return
      }
      // Backspace on an empty styled block or task leaves the list first; the
      // next Backspace deletes the block.
      const task = taskOf(focusedBlockId)
      if (task !== null || focusedListStyle(focusedBlockId) !== 'none') {
        void leaveList(focusedBlockId, task, enterInFlight.current)
        return
      }
      if (collapsedVisible.length <= 1) {
        notify.error(t('blockTree.cannotDeleteLastBlock'))
        return
      }
      const idx = collapsedVisible.findIndex((b) => b.id === focusedBlockId)
      const prevBlock =
        idx > 0 && opts?.forward !== true
          ? (collapsedVisible[idx - 1] as (typeof collapsedVisible)[number])
          : null
      // A blank block with children reads as empty to the roving editor, and the
      // backend delete cascades, so reparent the children first. Planned from the
      // full tree: the collapsed projection hides a collapsed block's children.
      if (!prevBlock && blocks.some((b) => (b.parent_id ?? null) === focusedBlockId)) {
        // Nothing above to adopt them: the delete does not proceed, mirroring
        // a merge's `idx <= 0` bail. Say so — a Backspace that
        // silently does nothing reads as a broken key.
        notify.error(t('blockTree.cannotDeleteParentAtTop'))
        return
      }
      const reparent = prevBlock ? planChildReparent(blocks, focusedBlockId, prevBlock.id) : null
      // This delete owns the block: keep the focus-leave cleanup off it, or
      // while a create it waits on is in flight both send `delete_block`.
      preserveEmptyBlockIds?.current.add(focusedBlockId)
      deleting.current.add(focusedBlockId)
      rovingEditorRef.current.unmount()
      const removal =
        prevBlock && reparent
          ? moveBlocks(reparent.childIds, prevBlock.id, reparent.newIndex).then(() =>
              remove(focusedBlockId),
            )
          : remove(focusedBlockId)
      removal
        .catch((err: unknown) => {
          // The store toasts its own delete failure; this catch exists for the
          // BlockTree verifying wrapper (which THROWS when the block is still
          // present after remove) so the rejection doesn't go unhandled.
          logger.warn(
            'useBlockActionOrchestration',
            'Failed to delete block',
            { blockId: focusedBlockId },
            err,
          )
        })
        .finally(() => {
          deleting.current.delete(focusedBlockId)
        })
      announce(t('announce.blockDeleted'))
      if (prevBlock) {
        setFocused(prevBlock.id)
        // Honour the caller's cursor-placement hint (Backspace on an empty block
        // lands the caret at the END of the previous block).
        rovingEditorRef.current.mount(prevBlock.id, prevBlock.content ?? '', {
          cursorPlacement: opts?.cursorPlacement,
        })
      } else if (idx + 1 < collapsedVisible.length) {
        // Deleting the FIRST block, or forward, focuses the NEXT one, from its start.
        const nextBlock = collapsedVisible[idx + 1] as (typeof collapsedVisible)[number]
        setFocused(nextBlock.id)
        rovingEditorRef.current.mount(nextBlock.id, nextBlock.content ?? '', {
          cursorPlacement: 'start',
        })
      } else {
        setFocused(null)
      }
    },
    [
      focusedBlockId,
      collapsedVisible,
      blocks,
      moveBlocks,
      remove,
      setFocused,
      t,
      focusedListStyle,
      leaveList,
      taskOf,
      preserveEmptyBlockIds,
      pressAfter,
    ],
  )

  /**
   * What the focused editor holds right before a flush: its markdown, the
   * content it was mounted with, which the flush's split decision compares it
   * against, and its selection; `unmount()` resets all three.
   */
  const captureEditor = useCallback((): EditorCapture => {
    const { editor, getMarkdown, originalMarkdown } = rovingEditorRef.current
    return {
      content: getMarkdown?.() ?? '',
      loaded: originalMarkdown,
      selection: holdEditorSelection(editor),
    }
  }, [])

  /**
   * Give a restructured block its editor back after `handleFlush()`, with what
   * was selected in it. A capture that added blocks is being split, and only
   * its first part stays in this one: the rest, remounted, would be saved again
   * beside the siblings made of it. The flush leaves a block another page's store
   * owns (an embed) unsplit.
   */
  const remount = useCallback(
    (blockId: string, { content, loaded, selection }: EditorCapture): void => {
      const plan =
        shouldSplitOnBlur(content, loaded) && pageStore.getState().blocksById.has(blockId)
          ? planSplit(content)
          : null
      const text = plan?.kind === 'split' ? plan.first : content
      rovingEditorRef.current.mount(blockId, text, { cursorPlacement: selection ?? undefined })
    },
    [pageStore],
  )

  // A failed Enter or merge gives a block its editor back showing `text`,
  // against the text the store put back, so leaving it saves what was typed.
  const remountUnsaved = useCallback(
    (blockId: string, text: string) => {
      rovingEditorRef.current.mount(blockId, text)
      const stored = pageStore.getState().blocksById.get(blockId)?.content ?? ''
      if (stored !== text) rovingEditorRef.current.markCommitted(stored)
    },
    [pageStore],
  )

  // The same once the user moved on: no editor shows the block, so save `text`.
  // Null is text the user had not changed. `baseText`, what the block held when
  // the editor took it, keeps an edit a peer made since. A block the user came
  // back to is left alone: this would undo what they typed there since.
  const saveUnmounted = useCallback(
    (blockId: string, text: string | null, baseText: string) => {
      if (text === null || useBlockStore.getState().focusedBlockId === blockId) return
      void pageStore.getState().edit(blockId, text, { baseText })
    },
    [pageStore],
  )

  // The block focused once `blockId`'s split settles: the last one it made. Null
  // when it made none, and the source gets its editor back so the user isn't
  // stranded (a failed `splitBlock` rolled back and toasted), or when the user
  // moved on while it ran.
  const focusSplitEnd = useCallback(
    async (blockId: string, content: string, split: Promise<string | null>) => {
      const lastSplitId = await split
      if (useBlockStore.getState().focusedBlockId !== blockId) return null
      if (lastSplitId) {
        setFocused(lastSplitId)
        announce(t('announce.blockCreated'))
      } else {
        rovingEditorRef.current.mount(blockId, content)
      }
      return lastSplitId
    },
    [setFocused, t],
  )

  const handleIndentById = useCallback(
    (id: string) => {
      const content = id === focusedBlockIdRef.current ? captureEditor() : null
      handleFlush()
      const result = announceMoveResult(
        indent(id).catch((err: unknown) => {
          logger.warn('useBlockActionOrchestration', 'indent by id failed', { blockId: id }, err)
          throw err instanceof Error ? err : new Error(String(err))
        }),
        t,
        'announce.blockIndented',
      )
      if (content !== null) remount(id, content)
      return result
    },
    [captureEditor, handleFlush, indent, remount, t],
  )

  const handleDedentById = useCallback(
    (id: string) => {
      const content = id === focusedBlockIdRef.current ? captureEditor() : null
      handleFlush()
      const result = announceMoveResult(
        dedent(id).catch((err: unknown) => {
          logger.warn('useBlockActionOrchestration', 'dedent by id failed', { blockId: id }, err)
          throw err instanceof Error ? err : new Error(String(err))
        }),
        t,
        'announce.blockDedented',
      )
      if (content !== null) remount(id, content)
      return result
    },
    [captureEditor, dedent, handleFlush, remount, t],
  )

  const handleMoveUpById = useCallback(
    (id: string) => {
      const content = id === focusedBlockIdRef.current ? captureEditor() : null
      handleFlush()
      const result = announceMoveResult(
        moveUp(id).catch((err: unknown) => {
          logger.warn('useBlockActionOrchestration', 'moveUp by id failed', { blockId: id }, err)
          throw err instanceof Error ? err : new Error(String(err))
        }),
        t,
        'announce.blockMovedUp',
        () => scrollBlockIntoView(id),
      )
      if (content !== null) remount(id, content)
      return result
    },
    [captureEditor, handleFlush, moveUp, remount, t],
  )

  const handleMoveDownById = useCallback(
    (id: string) => {
      const content = id === focusedBlockIdRef.current ? captureEditor() : null
      handleFlush()
      const result = announceMoveResult(
        moveDown(id).catch((err: unknown) => {
          logger.warn('useBlockActionOrchestration', 'moveDown by id failed', { blockId: id }, err)
          throw err instanceof Error ? err : new Error(String(err))
        }),
        t,
        'announce.blockMovedDown',
        () => scrollBlockIntoView(id),
      )
      if (content !== null) remount(id, content)
      return result
    },
    [captureEditor, handleFlush, moveDown, remount, t],
  )

  // Until Enter's create lands the backend does not have the block it focused,
  // and a move of it would be refused. Run a chord pressed in that window (Tab,
  // a move) on the block that Enter focused, once it settles: the focus by then
  // may have moved on (Escape, another Enter).
  const afterEnterSettles = useCallback(
    (
      chordById: (id: string) => Promise<void>,
      move: (id: string) => Promise<boolean>,
      successKey: string,
    ): boolean => {
      const enter = enterInFlight.current
      if (!enter) return false
      void enter.then((id) => {
        if (!id) return
        // A later Enter took the editor to another block: `chordById`'s flush
        // would unmount it under the user's typing. The editor saved `id` as it
        // left, so move it alone.
        const editing = rovingEditorRef.current.activeBlockId
        if (editing !== null && editing !== id) void announceMoveResult(move(id), t, successKey)
        else void chordById(id)
      })
      return true
    },
    [t],
  )

  const handleIndent = useCallback(() => {
    if (afterEnterSettles(handleIndentById, indent, 'announce.blockIndented')) return
    if (!focusedBlockId) return
    const blockId = focusedBlockId
    const content = captureEditor()
    handleFlush()
    // Announce on resolution: a no-op (already at outermost level) or a backend
    // rejection must not announce a phantom "indented".
    void announceMoveResult(indent(blockId), t, 'announce.blockIndented')
    remount(blockId, content)
  }, [
    afterEnterSettles,
    captureEditor,
    focusedBlockId,
    handleFlush,
    handleIndentById,
    indent,
    remount,
    t,
  ])

  const handleDedent = useCallback(() => {
    if (afterEnterSettles(handleDedentById, dedent, 'announce.blockDedented')) return
    if (!focusedBlockId) return
    const blockId = focusedBlockId
    const content = captureEditor()
    handleFlush()
    void announceMoveResult(dedent(blockId), t, 'announce.blockDedented')
    remount(blockId, content)
  }, [
    afterEnterSettles,
    captureEditor,
    focusedBlockId,
    handleFlush,
    handleDedentById,
    dedent,
    remount,
    t,
  ])

  const handleMoveUp = useCallback(() => {
    if (afterEnterSettles(handleMoveUpById, moveUp, 'announce.blockMovedUp')) return
    if (!focusedBlockId) return
    const content = captureEditor()
    handleFlush()
    const blockId = focusedBlockId
    // Announce and scroll on resolution: a boundary no-op or backend rejection
    // must not announce a phantom "moved up".
    void announceMoveResult(moveUp(blockId), t, 'announce.blockMovedUp', () =>
      scrollBlockIntoView(blockId),
    )
    remount(blockId, content)
  }, [
    afterEnterSettles,
    captureEditor,
    focusedBlockId,
    handleFlush,
    handleMoveUpById,
    moveUp,
    remount,
    t,
  ])

  const handleMoveDown = useCallback(() => {
    if (afterEnterSettles(handleMoveDownById, moveDown, 'announce.blockMovedDown')) return
    if (!focusedBlockId) return
    const content = captureEditor()
    handleFlush()
    const blockId = focusedBlockId
    void announceMoveResult(moveDown(blockId), t, 'announce.blockMovedDown', () =>
      scrollBlockIntoView(blockId),
    )
    remount(blockId, content)
  }, [
    afterEnterSettles,
    captureEditor,
    focusedBlockId,
    handleFlush,
    handleMoveDownById,
    moveDown,
    remount,
    t,
  ])

  /** Whether the block has no date or priority. */
  const isUndated = useCallback(
    (blockId: string) => {
      const block = pageStore.getState().blocksById.get(blockId)
      return (
        block !== undefined &&
        [block.priority, block.due_date, block.scheduled_date].every((value) => value === null)
      )
    },
    [pageStore],
  )

  /**
   * Whether the block has no children, date or priority, which deleting it would take away.
   * One that holds `child` may have others beside it.
   */
  const isBare = useCallback(
    (blockId: string, child?: string) => {
      const { blocks: live, blocksById } = pageStore.getState()
      return (
        isUndated(blockId) &&
        (child === undefined
          ? !live.some((b) => b.parent_id === blockId)
          : blocksById.get(child)?.parent_id === blockId)
      )
    },
    [isUndated, pageStore],
  )

  /** `child` where `parentId` holds it: what `isBare` lets it hold. */
  const heldBy = useCallback(
    (parentId: string, child: string) =>
      pageStore.getState().blocksById.get(child)?.parent_id === parentId ? child : undefined,
    [pageStore],
  )

  /**
   * What becomes of the blank line `lineId` where `blockId`, the block under it, would join it. It
   * `goes` when it carries nothing but `blockId` itself, and `joins` when only the line carries
   * something, or neither does and the text is to be the line's heading or quote. Both carry
   * something: it `stays`, as a join keeps what one of them carries.
   */
  const fateOfBlank = useCallback(
    async (lineId: string, blockId: string): Promise<'goes' | 'joins' | 'stays'> => {
      const { currentSpaceId } = useSpaceStore.getState()
      const nothing = (id: string) => carriesNothing(id, currentSpaceId, { ownKind: false })
      const isSpare =
        isBare(lineId, heldBy(lineId, blockId)) &&
        (openedAbove.current.has(lineId) || (await nothing(lineId)))
      const line = pageStore.getState().blocksById.get(lineId)?.content ?? ''
      const text = pageStore.getState().blocksById.get(blockId)?.content ?? ''
      // No heading or quote can take these as they are.
      const isApart =
        opensWithVerbatimBlock(parse(text)) ||
        (isSpare && (taskOf(blockId) !== null || focusedListStyle(blockId) !== 'none'))
      if (isSpare && (isApart || !isFramed(line))) return 'goes'
      if (isApart) return 'stays'
      if (isUndated(blockId) && (await nothing(blockId))) return 'joins'
      return isSpare ? 'goes' : 'stays'
    },
    [focusedListStyle, heldBy, isBare, isUndated, pageStore, taskOf],
  )

  // The blocks an empty line held go under `blockId`, the first of them, which takes the
  // line's place.
  const takePlaceOf = useCallback(
    async (blockId: string, aboveId: string): Promise<void> => {
      const { blocks: live } = pageStore.getState()
      const childrenOf = (id: string | null) =>
        live.filter((b) => (b.parent_id ?? null) === id).map((b) => b.id)
      const parentId = live.find((b) => b.id === aboveId)?.parent_id ?? null
      const others = childrenOf(aboveId).filter((id) => id !== blockId)
      await moveBlocks([blockId], parentId, childrenOf(parentId).indexOf(aboveId))
      if (others.length > 0) await moveBlocks(others, blockId, childrenOf(blockId).length)
    },
    [moveBlocks, pageStore],
  )

  // Backspace takes the empty line `aboveId` over the block away: a merge into it would
  // leave the block's dates, properties and links on a deleted one. The block gets the
  // checkbox or list style the line had, where it is text with neither.
  const removeLineAbove = useCallback(
    async (blockId: string, aboveId: string, child: string | undefined): Promise<void> => {
      // That Enter writes the line's task and style once the block exists.
      await enterInFlight.current
      // An arrow into the line meanwhile makes it the user's.
      const line = pageStore.getState().blocksById.get(aboveId)?.content
      const entered = useBlockStore.getState().focusedBlockId === aboveId
      if (entered || !isBlankText(line) || !isBare(aboveId, child)) return
      const { blocksById, rootParentId } = pageStore.getState()
      const takesKind =
        taskOf(blockId) === null &&
        focusedListStyle(blockId) === 'none' &&
        !opensWithVerbatimBlock(parse(blocksById.get(blockId)?.content ?? ''))
      const task = takesKind ? taskOf(aboveId) : null
      const style = takesKind ? focusedListStyle(aboveId) : 'none'
      await holdUndoWhile(rootParentId, async () => {
        if (child !== undefined) await takePlaceOf(blockId, aboveId)
        await remove(aboveId)
        await continueTask(blockId, task)
        const refs = await continueListStyle(blockId, style, () => undefined)
        if (rootParentId && refs.length > 0) {
          useUndoStore.getState().onNewAction(rootParentId, refs)
        }
      }).catch((err: unknown) => {
        // As in `handleDeleteBlock`: the store toasts, and BlockTree's wrapper throws.
        logger.warn(
          'useBlockActionOrchestration',
          'Failed to take the empty line away',
          { blockId: aboveId },
          err,
        )
      })
    },
    [
      continueListStyle,
      continueTask,
      focusedListStyle,
      isBare,
      pageStore,
      remove,
      takePlaceOf,
      taskOf,
    ],
  )

  const goToEndOf = useCallback(
    (block: FlatBlock) => {
      handleFlush()
      setFocused(block.id)
      rovingEditorRef.current.mount(block.id, block.content ?? '', { cursorPlacement: 'end' })
    },
    [handleFlush, rovingEditorRef, setFocused],
  )

  /**
   * Backspace in `blockId` under the blank line `above`: the line goes, or the caret goes into it
   * (`fateOfBlank`). Resolves false where the two are to join.
   */
  const settleUnderBlank = useCallback(
    async (blockId: string, above: FlatBlock): Promise<boolean> => {
      const child = heldBy(above.id, blockId)
      const before = rovingEditorRef.current.getMarkdown()
      const fate = await fateOfBlank(above.id, blockId)
      if (fate === 'goes') {
        await removeLineAbove(blockId, above.id, child)
        return true
      }
      // The user moved on while that was asked.
      if (useBlockStore.getState().focusedBlockId !== blockId) return true
      if (fate === 'joins') return false
      // A word begun meanwhile stays in one line.
      if (rovingEditorRef.current.getMarkdown() === before) goToEndOf(above)
      return true
    },
    [fateOfBlank, goToEndOf, heldBy, removeLineAbove, rovingEditorRef],
  )

  /**
   * Delete in the empty line `lineId` over `next`: the line goes, or nothing does (`fateOfBlank`).
   * Resolves false where the two are to join. `typeKept` types what was typed while that was asked,
   * at the start of `next` where the line `goes`. A Delete among it waits until the line is `gone`:
   * until then it hands on its checkbox.
   */
  const settleBlankAbove = useCallback(
    async (
      lineId: string,
      next: FlatBlock,
      typeKept: (goes?: boolean, gone?: Promise<void>) => void | Promise<void>,
    ): Promise<boolean> => {
      const plain = taskOf(lineId) === null && focusedListStyle(lineId) === 'none'
      const child = heldBy(lineId, next.id)
      const settled = startMerge()
      // Left meanwhile, it is this key's to take away, not the focus-leave cleanup's.
      preserveEmptyBlockIds?.current.add(lineId)
      const fate = await fateOfBlank(lineId, next.id).finally(settled)
      if (useBlockStore.getState().focusedBlockId !== lineId) {
        void typeKept(fate === 'goes')
        if (fate === 'goes') await removeLineAbove(next.id, lineId, child)
        return true
      }
      // A word was composed in the line while that was asked.
      if (!isBlankText(rovingEditorRef.current.getMarkdown())) return true
      if (fate !== 'goes') return fate === 'stays'
      if (plain && child === undefined) {
        handleDeleteBlock({ forward: true })
        return true
      }
      handleFlush()
      setFocused(next.id)
      rovingEditorRef.current.mount(next.id, next.content ?? '', { cursorPlacement: 'start' })
      const gone = removeLineAbove(next.id, lineId, child)
      await typeKept(false, gone)
      await gone
      return true
    },
    [
      fateOfBlank,
      focusedListStyle,
      handleDeleteBlock,
      handleFlush,
      heldBy,
      preserveEmptyBlockIds,
      removeLineAbove,
      rovingEditorRef,
      setFocused,
      startMerge,
      taskOf,
    ],
  )

  const handleMergeWithPrev = useCallback(async () => {
    const startedAt = performance.now()
    if (!focusedBlockId) return
    if (merging.current) {
      pressAfter(merging.current, 'backspace')
      return
    }
    // Backspace at the start of a styled block or a task strips the style, or the
    // checkbox alone, first; the next Backspace merges. Checked before the
    // first-block guard so the first block of the page can leave a list too.
    const task = taskOf(focusedBlockId)
    if (task !== null || focusedListStyle(focusedBlockId) !== 'none') {
      await leaveList(focusedBlockId, task, enterInFlight.current)
      return
    }
    const idx = collapsedVisible.findIndex((b) => b.id === focusedBlockId)
    if (idx <= 0) return

    const prevBlock = collapsedVisible[idx - 1] as (typeof collapsedVisible)[number]
    const prevContent = prevBlock.content ?? ''
    const prevDoc = parse(prevContent)

    // No safe textual join into a verbatim prev block (code fence / table /
    // math / divider — see endsInVerbatimBlock): persist the current block's
    // typing and just move the caret to the end of the previous block,
    // keeping both blocks intact.
    if (endsInVerbatimBlock(prevDoc)) {
      goToEndOf(prevBlock)
      return
    }

    const mergeSettled = startMerge()
    try {
      // Asked only of a blank line, so any other join shows before an answer.
      if (isBlankText(prevContent) && (await settleUnderBlank(focusedBlockId, prevBlock))) return
      // Keys pressed meanwhile moved the caret in the block, whose text is all of the join.
      const caret = prevContent === '' ? captureEditor().selection : null
      const moved = caretOffset(rovingEditorRef.current.editor)
      const baseText = rovingEditorRef.current.storedMarkdown
      const typed = textToSave(
        rovingEditorRef.current.unmount(),
        baseText,
        focusedBlockId,
        pageStore,
      )
      const currentContent = typed ?? collapsedVisible[idx]?.content ?? ''

      // Neutralize a leading block marker so the joined-in text doesn't re-parse
      // as a list item / heading / blockquote on the previous block.
      const mergedContent = joinMergedContent(prevContent, currentContent)

      // One `merge_blocks`: the text, the block's children and its delete land
      // together or not at all. The store shows the merge at once.
      const merged = mergeInto(focusedBlockId, prevBlock.id, mergedContent, {
        baseText: prevContent,
      })

      // The caret goes to the join now, not once the writes land, so keys typed
      // meanwhile go there.
      if (caret === null) rovingEditorRef.current.mount(prevBlock.id, mergedContent)
      else rovingEditorRef.current.mount(prevBlock.id, mergedContent, { cursorPlacement: caret })
      flushSync(() => setFocused(prevBlock.id))
      const editor = rovingEditorRef.current.editor
      if (editor) {
        const joinPoint = getSelectionProbe()?.atEndTo(editor.schema.nodeFromJSON(prevDoc))
        if (caret === null && joinPoint !== undefined)
          editor.commands.setTextSelection(joinPoint + moved)
        // As Enter's `focusCreated`: the commit dropped the editor's focus.
        editor.view.focus()
      }
      mergeSettled()
      const focusedAt = performance.now()
      const ok = await merged
      logLatencySample('merge', startedAt, focusedAt, ok)
      if (ok) return
      // The store put both blocks back and toasted: the user gets the block
      // they merged away back with its text and what they typed at the join,
      // unless they have moved on.
      if (useBlockStore.getState().focusedBlockId !== prevBlock.id) {
        saveUnmounted(focusedBlockId, typed, baseText)
        return
      }
      const edited = rovingEditorRef.current.unmount()
      const restored =
        edited === null ? currentContent : unjoin(prevContent, currentContent, edited)
      if (restored === null) {
        logger.warn('useBlockActionOrchestration', 'typing after a failed merge was dropped', {
          blockId: focusedBlockId,
        })
      }
      remountUnsaved(focusedBlockId, restored ?? currentContent)
      setFocused(focusedBlockId)
    } finally {
      mergeSettled()
    }
  }, [
    focusedBlockId,
    collapsedVisible,
    mergeInto,
    setFocused,
    focusedListStyle,
    leaveList,
    taskOf,
    captureEditor,
    remountUnsaved,
    saveUnmounted,
    pageStore,
    pressAfter,
    startMerge,
    goToEndOf,
    settleUnderBlank,
  ])

  // Backspace in an empty line. Under another empty one, a line with a date or priority stays; any
  // other goes at once, or keys held down over several would each wait for the backend.
  const handleBackspaceInEmpty = useCallback(
    (opts?: DeleteBlockOpts) => {
      const above = collapsedVisible[collapsedVisible.findIndex((b) => b.id === focusedBlockId) - 1]
      const keeps =
        focusedBlockId !== null &&
        rovingEditorRef.current.activeBlockId === focusedBlockId &&
        !isUndated(focusedBlockId)
      if (keeps && above !== undefined && isBlankText(above.content)) void handleMergeWithPrev()
      else handleDeleteBlock(opts)
    },
    [
      collapsedVisible,
      focusedBlockId,
      handleDeleteBlock,
      handleMergeWithPrev,
      isUndated,
      rovingEditorRef,
    ],
  )

  /** The row Delete at the end of the focused one joins to it; null where there is none to join. */
  const rowBelow = useCallback((): [block: FlatBlock, next: FlatBlock] | null => {
    const idx = collapsedVisible.findIndex((b) => b.id === focusedBlockId)
    const block = collapsedVisible[idx]
    if (block === undefined) return null
    const next = collapsedVisible[idx + 1] ?? revealNextMounted?.() ?? null
    return next === null ? null : [block, next]
  }, [collapsedVisible, focusedBlockId, revealNextMounted])

  // `typeKept` as in `settleBlankAbove`.
  const joinNext = useCallback(
    async (
      block: FlatBlock,
      next: FlatBlock,
      typeKept: (goes?: boolean, gone?: Promise<void>) => void | Promise<void>,
    ) => {
      const { editor } = rovingEditorRef.current
      if (!editor) return
      const doc = parse(rovingEditorRef.current.getMarkdown() ?? '')
      const nextContent = next.content ?? ''
      if (isBlank(doc) && (await settleBlankAbove(block.id, next, typeKept))) return
      if (
        isFoldedParent(next.id) ||
        endsInVerbatimBlock(doc) ||
        opensWithVerbatimBlock(parse(nextContent))
      ) {
        return
      }
      // The first Delete takes the checkbox alone off, as Backspace at its start does.
      if (taskOf(next.id) !== null) {
        await writeTask(next.id, null)
        return
      }

      const baseText = rovingEditorRef.current.storedMarkdown
      const typed = textToSave(rovingEditorRef.current.unmount(), baseText, block.id, pageStore)
      const content = typed ?? block.content ?? ''
      const mergedContent = joinMergedContent(content, nextContent)
      const joinPoint = getSelectionProbe()?.atEndTo(editor.schema.nodeFromJSON(doc))
      const merged = mergeInto(next.id, block.id, mergedContent, { baseText })
      rovingEditorRef.current.mount(block.id, mergedContent)
      if (joinPoint !== undefined) editor.commands.setTextSelection(joinPoint)
      void typeKept()
      if (await merged) return
      // The store put both blocks back and toasted: this one keeps what was typed
      // at the join since.
      if (useBlockStore.getState().focusedBlockId !== block.id) {
        saveUnmounted(block.id, typed, baseText)
        return
      }
      const edited = rovingEditorRef.current.unmount() ?? mergedContent
      const joined = mergedContent.slice(content.length)
      if (!edited.endsWith(joined)) {
        logger.warn('useBlockActionOrchestration', 'typing after a failed merge was dropped', {
          blockId: block.id,
        })
      }
      remountUnsaved(
        block.id,
        edited.endsWith(joined) ? edited.slice(0, edited.length - joined.length) : content,
      )
    },
    [
      isFoldedParent,
      taskOf,
      writeTask,
      mergeInto,
      remountUnsaved,
      saveUnmounted,
      pageStore,
      settleBlankAbove,
    ],
  )

  // Delete at a block's end, the mirror of `handleMergeWithPrev`: the row below
  // joins this one, which keeps the caret, now at the join.
  const handleMergeWithNext = useCallback(
    async (ahead = '') => {
      if (merging.current) return
      const { editor } = rovingEditorRef.current
      const rows = rowBelow()
      if (!editor) return
      if (rows === null) {
        typeInto(editor.view, ahead.replaceAll(DELETE, ''))
        return
      }
      const [block, next] = rows
      // A blank line's fate is asked of the backend: what is typed meanwhile goes where the caret is
      // after, and another Delete takes the blank line that is there.
      let kept = isBlankText(rovingEditorRef.current.getMarkdown())
        ? keepTypedDuringPaste(editor.view, { deletes: true })
        : () => ''
      let first = ahead
      const typeKept = (goes = false, gone?: Promise<void>): void | Promise<void> => {
        const keptNow = first + kept()
        first = ''
        const typed = keptNow.replaceAll(DELETE, '')
        const { focusedBlockId: focused } = useBlockStore.getState()
        if (keptNow.startsWith(DELETE) && (focused === block.id || focused === next.id)) {
          // The rows as they are now.
          flushSync(() => undefined)
          if (isBlankText(rovingEditorRef.current.getMarkdown())) {
            if (gone !== undefined) {
              first = keptNow
              kept = keepTypedDuringPaste(editor.view, { deletes: true })
              return gone.then(() => typeKept(true))
            }
            void keys.current.delete(keptNow.slice(1))
            return
          }
        }
        if (typed === '') return
        const { blocksById, edit } = pageStore.getState()
        const below = blocksById.get(next.id)?.content ?? ''
        if (focused === block.id || focused === next.id) typeInto(editor.view, typed)
        else if (goes && isBlankText(below)) void edit(next.id, below + onOneLine(typed))
        else if (goes && !isFramed(below)) void edit(next.id, onOneLine(typed) + below)
        else void edit(block.id, onOneLine(typed))
      }
      try {
        await joinNext(block, next, typeKept)
      } finally {
        void typeKept()
      }
    },
    [joinNext, pageStore, rowBelow],
  )

  const handleMergeById = useCallback(
    async (blockId: string) => {
      if (merging.current) return
      const idx = collapsedVisible.findIndex((b) => b.id === blockId)
      if (idx <= 0) return

      const prevBlock = collapsedVisible[idx - 1] as (typeof collapsedVisible)[number]
      const prevContent = prevBlock.content ?? ''

      // No safe textual join into a verbatim prev block (see
      // handleMergeWithPrev) — the context-menu merge is simply a no-op.
      if (endsInVerbatimBlock(parse(prevContent))) return

      const mergeSettled = startMerge()
      try {
        const child = heldBy(prevBlock.id, blockId)
        if (isBlankText(prevContent)) {
          const fate = await fateOfBlank(prevBlock.id, blockId)
          if (fate === 'goes') {
            await removeLineAbove(blockId, prevBlock.id, child)
            return
          }
          if (fate === 'stays') {
            goToEndOf(prevBlock)
            return
          }
        }
        const baseText = rovingEditorRef.current.storedMarkdown
        const editorContent =
          focusedBlockIdRef.current === blockId
            ? textToSave(rovingEditorRef.current.unmount(), baseText, blockId, pageStore)
            : null
        const currentContent = editorContent ?? collapsedVisible[idx]?.content ?? ''

        // See handleMergeWithPrev: strip a leading block marker so the joined-in
        // text stays inline.
        const mergedContent = joinMergedContent(prevContent, currentContent)

        const focusedBefore = useBlockStore.getState().focusedBlockId
        const merged = await mergeInto(blockId, prevBlock.id, mergedContent, {
          baseText: prevContent,
        })
        if (useBlockStore.getState().focusedBlockId !== focusedBefore) {
          if (!merged) saveUnmounted(blockId, editorContent, baseText)
          return
        }
        if (!merged) {
          if (editorContent !== null) remountUnsaved(blockId, currentContent)
          return
        }

        setFocused(prevBlock.id)
        rovingEditorRef.current.mount(prevBlock.id, mergedContent)
      } finally {
        mergeSettled()
      }
    },
    [
      collapsedVisible,
      fateOfBlank,
      heldBy,
      mergeInto,
      removeLineAbove,
      setFocused,
      remountUnsaved,
      saveUnmounted,
      pageStore,
      startMerge,
      goToEndOf,
    ],
  )

  /** Whether Enter on the empty block `id` takes it out of a list or a sub-list, and makes no other. */
  const leavesItsPlace = useCallback(
    (id: string) =>
      focusedListStyle(id) !== 'none' ||
      taskOf(id) !== null ||
      collapsedVisible.some((row) => row.id === id && row.depth > 0),
    [collapsedVisible, focusedListStyle, taskOf],
  )

  // Enter on an empty styled block or task leaves the list (the exit gesture
  // every editor shares) instead of adding another empty item; on another empty
  // line it moves the line out a level. The rows' depth, so a zoomed pane's own
  // lines stay in it.
  const leavePlace = useCallback(
    async (id: string, previousEnter: Promise<string | null> | null) => {
      const task = taskOf(id)
      if (task !== null || focusedListStyle(id) !== 'none') {
        await leaveList(id, task, previousEnter)
        return
      }
      // The backend refuses to move a block whose create is still in flight.
      await previousEnter
      await handleDedentById(id)
    },
    [focusedListStyle, handleDedentById, leaveList, taskOf],
  )

  // Enter at a block's start: a new empty block above it, the style its own (a
  // task's unchecked), and the block as it is under it, the caret still at its start.
  const openAbove = useCallback(
    async (
      id: string,
      content: string,
      createdId: string,
      task: string | null,
      style: ListStyle,
    ): Promise<void> => {
      const created = createAbove(id, createdId)
      openedAbove.current.add(createdId)
      if (task !== null) showTask(createdId, null, task)
      const shown = style === 'none' ? () => undefined : showListStyle(createdId, style)
      // The flush took a typed task marker or `key:: value` line out of the text.
      const stored = pageStore.getState().blocksById.get(id)?.content ?? content
      rovingEditorRef.current.mount(id, stored, { cursorPlacement: 'start' })
      scrollBlockIntoView(id)
      if ((await created) === null) {
        // The store took the new block back and toasted.
        shown(false)
        return
      }
      announce(t('announce.blockCreated'))
      await continueTask(createdId, task)
      await continueListStyle(createdId, style, shown)
    },
    [continueListStyle, continueTask, createAbove, pageStore, showTask, t],
  )

  const handleEnterSave = useCallback(async () => {
    const startedAt = performance.now()
    if (!focusedBlockId) return
    if (merging.current) {
      pressAfter(merging.current, 'enter')
      return
    }
    // Until the Enter in flight mounts the block it creates, the editor holds
    // nothing, and splitting it would add a stray empty sibling. Only the split
    // below leaves that window: it focuses once its creates land.
    if (enterInFlight.current && rovingEditorRef.current.activeBlockId === null) {
      pressAfter(enterInFlight.current, 'enter')
      return
    }
    let settle: (focused: string | null) => void = () => undefined
    const enter = new Promise<string | null>((resolve) => {
      settle = resolve
    })
    const previousEnter = enterInFlight.current
    enterInFlight.current = enter
    let focusedOnSettle: string | null = null
    // Over the writes' own holds, or an undo runs between the create and the task it makes.
    const recorded = holdUndo(pageStore.getState().rootParentId)
    try {
      // Capture content before flush so we can re-mount on failure
      const savedContent = captureEditor().content

      const listStyle = focusedListStyle(focusedBlockId)
      const task = taskOf(focusedBlockId)
      if (savedContent.trim() === '' && leavesItsPlace(focusedBlockId)) {
        focusedOnSettle = focusedBlockId
        await leavePlace(focusedBlockId, previousEnter)
        return
      }

      // The new block is in the store as soon as `createBelow` is called, so
      // focus moves to it then, not once the IPC answers: keys typed meanwhile
      // land in it. The store holds a write to it until it exists.
      const createdId = newBlockId()
      let shownStyle: SettleShownListStyle = () => undefined
      // From a task Enter makes an unchecked task.
      const createdTask = task === null ? null : 'TODO'
      const focusCreated = () => {
        if (createdTask !== null) showTask(createdId, null, createdTask)
        if (listStyle !== 'none') shownStyle = showListStyle(createdId, listStyle)
        flushSync(() => setFocused(createdId))
        // The commit moved the editor into the new row, which drops its focus
        // until `mount()`'s next-frame refocus: a key typed sooner hits the page.
        rovingEditorRef.current.editor?.view.focus()
      }
      // The create failed: the user gets the block Enter left back with its
      // full text and what they typed into the new block, unless they have
      // moved on. `rejoin` puts the new block's text back into it.
      const restoreSource = (rejoin: (typed: string) => string) => {
        shownStyle(false)
        if (useBlockStore.getState().focusedBlockId !== createdId) return
        const typed =
          rovingEditorRef.current.activeBlockId === createdId
            ? rovingEditorRef.current.getMarkdown()
            : null
        rovingEditorRef.current.unmount()
        flushSync(() => setFocused(focusedBlockId))
        remountUnsaved(focusedBlockId, typed === null ? savedContent : rejoin(typed))
        focusedOnSettle = focusedBlockId
      }

      // Split the block at the caret. With text after the caret, keep the
      // before-text here and move the after-text into the new block. At the start
      // the block stays whole under a new empty one. At the end (after === '') or
      // with no caret split available (a selected node / no editor), flush the
      // whole block and create an empty block below.
      const split = rovingEditorRef.current.splitAtCaret?.() ?? null
      const place = placeOf(split)
      if (split && place === 'middle') {
        // What the block held when the editor took it, for the backend's rebase.
        const baseText = rovingEditorRef.current.storedMarkdown
        const unsaved = rovingEditorRef.current.unmount()
        // One `split_block`: the new block and the shortened source land
        // together or not at all.
        const splitDone = splitOff(focusedBlockId, split.before, split.after, createdId, {
          baseText,
        })
        focusCreated()
        // The mount `focusCreated` ran puts the caret at the end; what Enter moved
        // is read from its start, so the next key goes before it.
        rovingEditorRef.current.editor?.commands.focus('start')
        const focusedAt = performance.now()
        readSplitOffAsTyped(rovingEditorRef.current, createdId, split)
        const splitOk = await splitDone
        logLatencySample('enter-split', startedAt, focusedAt, splitOk)
        if (!splitOk) {
          // The store toasted and put the block back whole.
          if (useBlockStore.getState().focusedBlockId !== createdId) {
            saveUnmounted(focusedBlockId, unsaved, baseText)
          }
          restoreSource((typed) =>
            typed === split.after ? savedContent : joinMergedContent(split.before, typed),
          )
          return
        }
        // The direct `unmount()` above bypasses `persistUnmount`, so neither
        // `flushDraft` nor `deleteDraft` ran for the departed split-source block,
        // and a stale `block_drafts` row would be replayed as a stray `edit_block`
        // op by the boot-time `flush_all_drafts`. `split.before` is already
        // committed, so delete only (`discardDraft`). Not `flushDraft`: the stale
        // row may hold the full pre-split text and would clobber the split.
        discardDraft(focusedBlockId)
        focusedOnSettle = createdId
        announce(t('announce.blockCreated'))
        await continueTask(createdId, createdTask)
        await continueListStyle(createdId, listStyle, shownStyle)
        return
      }

      const { content } = captureEditor()
      handleFlush()
      // When `handleFlush` took the multi-block split path it published the
      // in-flight `splitBlock` (which already creates the trailing siblings) via
      // `consumePendingSplit`. Await it and focus the last block it produced
      // instead of firing a parallel `createBelow`: the two would compute
      // `siblingSlot` from overlapping pre-await snapshots (`splitInProgress`
      // guards only re-entrant splits). The single-block flush returns null here
      // and falls through to the create-empty-block path.
      const pendingSplit = consumePendingSplit(focusedBlockId)
      if (pendingSplit) {
        focusedOnSettle = await focusSplitEnd(focusedBlockId, savedContent, pendingSplit)
        return
      }
      if (place === 'start') {
        focusedOnSettle = focusedBlockId
        await openAbove(focusedBlockId, content, createdId, createdTask, listStyle)
        return
      }
      // All its text was selected: the block stays, empty, over the new one.
      const kept = place === 'whole' && savedContent !== '' ? preserveEmptyBlockIds : undefined
      kept?.current.add(focusedBlockId)
      const firstChild = firstChildOnEnter?.(focusedBlockId) === true
      const created = createBelow(focusedBlockId, '', createdId, firstChild)
      focusCreated()
      const focusedAt = performance.now()
      const createdOk = (await created) !== null
      logLatencySample('enter-create', startedAt, focusedAt, createdOk)
      if (!createdOk) {
        kept?.current.delete(focusedBlockId)
        restoreSource((typed) =>
          typed === '' || savedContent === ''
            ? savedContent + typed
            : `${savedContent}\n\n${typed}`,
        )
        return
      }
      focusedOnSettle = createdId
      announce(t('announce.blockCreated'))
      await continueTask(createdId, createdTask)
      await continueListStyle(createdId, listStyle, shownStyle)
    } finally {
      recorded()
      if (enterInFlight.current === enter) enterInFlight.current = null
      settle(focusedOnSettle)
    }
  }, [
    focusedBlockId,
    pageStore,
    captureEditor,
    leavesItsPlace,
    leavePlace,
    handleFlush,
    createBelow,
    openAbove,
    firstChildOnEnter,
    splitOff,
    setFocused,
    preserveEmptyBlockIds,
    discardDraft,
    t,
    focusedListStyle,
    continueListStyle,
    taskOf,
    showTask,
    continueTask,
    focusSplitEnd,
    pressAfter,
    remountUnsaved,
    saveUnmounted,
  ])

  const handleFocusNext = useCallback(
    (caretX?: number) => {
      const idx = collapsedVisible.findIndex((b) => b.id === focusedBlockId)
      if (idx < 0) return
      // At the last mounted row, reveal the row past the mount cap and step onto
      // it; the reveal and the focus batch into one render, so the row mounts
      // already focused.
      const below = collapsedVisible.slice(idx + 1)
      const nextBlock: FlatBlock | null | undefined =
        below.find(takesCaret) ?? revealNextMounted?.() ?? below[0]
      if (nextBlock) {
        focusNeighbour(nextBlock, caretX, 'first')
        return
      }
      // Down, not Right: under a table or code that ends the page is a new line, as in page
      // mode. Enter there would stay inside it.
      const { editor } = rovingEditorRef.current
      if (caretX !== undefined && endsInVerbatimBlock(parse(captureEditor().content))) {
        editor?.commands.focus('end')
        void handleEnterSave()
      } else if (editor) stepToNextDay(editor.view.dom, 1, caretX, handleFlush)
    },
    [
      collapsedVisible,
      focusedBlockId,
      revealNextMounted,
      focusNeighbour,
      captureEditor,
      handleEnterSave,
      handleFlush,
    ],
  )

  useLayoutEffect(() => {
    keys.current = {
      enter: handleEnterSave,
      delete: handleMergeWithNext,
      // Only at the start of the block: elsewhere the key is the editor's.
      backspace: () => {
        const { editor } = rovingEditorRef.current
        const start = editor && getSelectionProbe()?.atStartFrom(editor.state.doc)
        if (!editor?.state.selection.empty || editor.state.selection.from !== start) return
        if (editor.isEmpty) handleBackspaceInEmpty({ cursorPlacement: 'end' })
        else void handleMergeWithPrev()
      },
    }
  })

  // Escape keeps the text: the same flush every other way out of a block takes,
  // then the block is selected so the block-selection keys act on it. A blank
  // block is left unselected, because leaving it lets BlockTree's empty-block
  // cleanup delete it and the selection would outlive the block.
  const handleEscapeSave = useCallback(() => {
    if (!focusedBlockId) return
    const blank = captureEditor().content.trim() === ''
    handleFlush()
    if (blank) setFocused(null)
    else setSelected([focusedBlockId])
  }, [focusedBlockId, captureEditor, handleFlush, setFocused, setSelected])

  return {
    handleFocusPrev,
    handleFocusNext,
    handleDeleteBlock: handleBackspaceInEmpty,
    handlePageStep,
    handleFocusEdge,
    handleIndent,
    handleDedent,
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
  }
}
