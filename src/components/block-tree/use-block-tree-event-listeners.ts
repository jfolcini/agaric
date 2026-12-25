/**
 * useBlockTreeEventListeners — per-block command handlers for BlockTree.
 *
 * Extracted from BlockTree.tsx to reduce orchestrator size. Registers this
 * tree's handlers for the toolbar/inline-control commands:
 * - CYCLE_PRIORITY
 * - SET_PRIORITY_1/2/3
 * - OPEN_DATE_PICKER
 * - OPEN_DUE_DATE_PICKER
 * - OPEN_SCHEDULED_DATE_PICKER
 * - TOGGLE_TODO_STATE
 * - OPEN_BLOCK_PROPERTIES
 * - INSERT_DIVIDER / INSERT_CALLOUT
 * - RESTORE_LIST_STYLE
 *
 * Rather than a `document` CustomEvent listener per command per
 * mounted BlockTree, each tree registers its handler set ONCE with the
 * focus-keyed block command bus (`registerBlockCommandTarget`). A producer's
 * `dispatchBlockCommand` routes the command DIRECTLY to the single tree whose
 * page store owns the global `focusedBlockId`, so the bus already performs the
 * `storeOwnsBlock(pageStore, focusedBlockId)` gate — the resolved owning
 * `blockId` is handed to each handler. There is no per-tree listener fan-out
 * and no N-way ownership re-check to race: exactly one handler runs per
 * command, only for the focused tree.
 */

import type { TFunction } from 'i18next'
import type { RefObject } from 'react'
import { useLayoutEffect, useRef } from 'react'
import type { StoreApi } from 'zustand'

import { pasteIntoBlock, type PastePayload } from '@/components/block-tree/paste-into-block'
import type { DatePickerMode } from '@/components/block-tree/use-block-date-picker'
import { useBlockFlush } from '@/components/block-tree/use-block-flush'
import { setBlockPriority } from '@/components/block-tree/use-block-properties'
import {
  applyContentEdit,
  notifyUndo,
  readCurrentContent,
} from '@/components/block-tree/use-block-slash-commands/helpers'
import type { SlashCommandContext } from '@/components/block-tree/use-block-slash-commands/types'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import {
  type BlockTypeToken,
  convertBlockContent,
  stripBlockMarker,
} from '@/lib/block-type-convert'
import {
  contentShowsListMarker,
  type ListStyle,
  listStyleForBlockType,
  setListStyle,
} from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { type BlockCommandHandler, registerBlockCommandTarget } from '@/stores/block-command-bus'
import { useBlockStore } from '@/stores/blocks'
import { clearTaskStates, type PageBlockState } from '@/stores/page-blocks'
import { holdUndoWhile, undoHolds } from '@/stores/undo-holds'

/** Known callout variants (mirrors `CALLOUT_CONFIG` in RichContentRenderer). */
const CALLOUT_TYPES = new Set(['info', 'warning', 'tip', 'error', 'note'])

export interface UseBlockTreeEventListenersOptions {
  focusedBlockId: string | null
  rootParentId: string | null
  handleToggleTodo: (id: string) => void | Promise<void>
  handleTogglePriority: (id: string) => void | Promise<void>
  handleShowProperties: (id: string) => void
  handleOpenQueryBuilder: () => void
  handleOpenEmojiPicker: () => void
  // Full handle (BlockTree passes the real `RovingEditorHandle`): the
  // date-picker handlers read `editor.state.selection`, while the structural
  // toolbar handlers need `editor.getJSON()` + `mount` to edit content.
  rovingEditor: RovingEditorHandle
  datePickerCursorPos: RefObject<number | undefined>
  setDatePickerMode: (mode: DatePickerMode) => void
  setDatePickerOpen: (open: boolean) => void
  pageStore: StoreApi<PageBlockState>
  t: TFunction
}

export function useBlockTreeEventListeners(options: UseBlockTreeEventListenersOptions): void {
  const {
    rootParentId,
    handleToggleTodo,
    handleTogglePriority,
    handleShowProperties,
    handleOpenQueryBuilder,
    handleOpenEmojiPicker,
    rovingEditor,
    datePickerCursorPos,
    setDatePickerMode,
    setDatePickerOpen,
    pageStore,
    t,
  } = options

  // Internal ref to access the latest rovingEditor without adding it to
  // every dependency array (matches original BlockTree behaviour).
  const rovingEditorRef = useRef(rovingEditor)
  useLayoutEffect(() => {
    rovingEditorRef.current = rovingEditor
  })

  const { edit, splitBlock } = pageStore.getState()
  const flush = useBlockFlush({ rovingEditorRef, edit, splitBlock, rootParentId, pageStore })

  // Every handler below acts on the block the bus resolved as
  // owned by THIS tree's page store: the focus-keyed `dispatchBlockCommand`
  // only routes a command to the single tree whose store contains the global
  // `focusedBlockId`, so the handler's `blockId` argument IS that focused,
  // owned block. The old per-listener `storeOwnsBlock` gate (which prevented
  // journal week/month's N trees from racing conflicting side effects:
  // duplicate IPCs, N dialogs, todo-cycle values computed from a foreign store)
  // is now performed once by the bus, by construction.
  // Layout: passive readers such as in-page find must not see this tree unregistered mid-commit.
  useLayoutEffect(() => {
    // ── Priority cycling command (from FormattingToolbar) ─────────────
    const onCyclePriority: BlockCommandHandler = (blockId) => {
      void handleTogglePriority(blockId)
    }

    // ── Direct priority set from keyboard shortcuts (Ctrl+Shift+1/2/3) ──
    const setPriorityHandler =
      (priority: '1' | '2' | '3'): BlockCommandHandler =>
      (blockId) => {
        void setBlockPriority(pageStore, rootParentId, blockId, priority)
      }

    // ── Toolbar date-picker commands (date / due / scheduled) ─────────
    const openDatePicker =
      (mode: DatePickerMode): BlockCommandHandler =>
      () => {
        datePickerCursorPos.current =
          rovingEditorRef.current.editor?.state.selection.$anchor.pos ?? undefined
        setDatePickerMode(mode)
        setDatePickerOpen(true)
      }

    // ── Toolbar toggle-todo-state command ─────────────────────────────
    // Computing the next state from a non-owning tree's store (where
    // the block doesn't exist → `current = null` → 'TODO') is exactly the
    // race the focus-keyed routing now prevents: only the owning tree's
    // `handleToggleTodo` runs, against the store that holds the block.
    const onToggleTodo: BlockCommandHandler = (blockId) => {
      void handleToggleTodo(blockId)
    }

    // ── Toolbar open-block-properties command ─────────────────────────
    const onShowProperties: BlockCommandHandler = (blockId) => {
      handleShowProperties(blockId)
    }

    // ── Toolbar / `{{` picker open-query-builder command ──────────
    // openQueryBuilder targets the focused block itself, so the routed
    // blockId is unused here.
    const onOpenQueryBuilder: BlockCommandHandler = () => {
      handleOpenQueryBuilder()
      // From the toolbar, focus goes from its menu to the builder without leaving
      // the editor, which would then show its text from before the save. Save and
      // leave the block now, as `/query`'s blur does: whether the query fills it is
      // read from the store, and it renders the query it gets.
      flush()
      useBlockStore.getState().setFocused(null)
    }

    // Toolbar emoji button opens the browse-grid dialog for the focused
    // block (targets the focused block itself, so the routed blockId is unused).
    const onOpenEmojiPicker: BlockCommandHandler = () => {
      handleOpenEmojiPicker()
    }

    // ── Structural toolbar inserts: ordered-list / divider / callout ──
    // Wire to the SAME content-edit path the matching slash commands use
    // (`useSlashCommandStructural`): build a minimal SlashCommandContext from
    // the focused block and reuse the canonical `applyContentEdit` (which
    // Preserves the undo contract + remount).
    const buildCtx = (blockId: string): SlashCommandContext => ({
      blockId,
      rootParentId,
      rovingEditor: rovingEditorRef.current,
      pageStore,
      datePickerCursorPos,
      setDatePickerMode,
      setDatePickerOpen,
      t,
      // Not used by `applyContentEdit`/`readCurrentContent`; structural inserts
      // never open the template picker, query builder, emoji picker, table
      // picker, property drawer, voice-note recorder, meeting dialog or *Move to page…*.
      openTemplatePicker: async () => {},
      openQueryBuilder: () => {},
      openEmojiPicker: () => {},
      openTablePicker: () => {},
      openPropertyDrawer: () => {},
      openVoiceNoteRecorder: () => {},
      openMeetingDialog: () => {},
      openMoveToPage: () => {},
    })

    const onDivider: BlockCommandHandler = (blockId) => {
      void holdUndoWhile(rootParentId, async () => {
        await applyContentEdit(buildCtx(blockId), '---', 'slash.dividerFailed')
      })
    }
    const onCallout: BlockCommandHandler = (blockId, detail) => {
      // The toolbar callout type picker sends the chosen variant in
      // `detail.type`; fall back to `info` (slash `/callout` + the plain
      // toolbar button send no detail). Validate against the known set so a
      // stray payload can't inject arbitrary `[!TEXT]`.
      const raw = (detail as { type?: string } | undefined)?.type
      const type = raw && CALLOUT_TYPES.has(raw) ? raw : 'info'
      const ctx = buildCtx(blockId)
      void holdUndoWhile(rootParentId, async () => {
        // Strip any existing block marker first so re-applying a callout
        // (e.g. changing an existing callout's type via the Turn-into contextual
        // picker) REPLACES the marker rather than nesting `> [!X] > [!Y] …`.
        const written = await applyContentEdit(
          ctx,
          `> [!${type.toUpperCase()}] ${stripBlockMarker(readCurrentContent(ctx))}`,
          'slash.calloutFailed',
        )
        if (!written) return
        try {
          // In the edit's undo entry.
          notifyUndo(rootParentId, await setListStyle(blockId, listStyleForBlockType('callout')))
        } catch (err) {
          logger.error('BlockTree', 'setListStyle (callout) failed', { blockId }, err)
          notify.error(t('slash.calloutFailed'))
        }
      })
    }

    // Turn-into menu: convert the focused block to `detail.type`
    // (a BlockTypeToken) via the shared markdown convert + content-edit path,
    // identical to the slash `/turn-*` family and the context-menu Turn-into.
    // Also writes the `listStyle` property `type` implies
    // (see `useSlashCommandStructural.handleTurnInto`'s matching comment),
    // then, for a list, clears the task state, both in the edit's
    // undo entry.
    const onTurnInto: BlockCommandHandler = (blockId, detail) => {
      const type = (detail as { type?: BlockTypeToken } | undefined)?.type
      if (!type) return
      const ctx = buildCtx(blockId)
      void holdUndoWhile(rootParentId, async () => {
        const newContent = convertBlockContent(readCurrentContent(ctx), type)
        if (!(await applyContentEdit(ctx, newContent, 'slash.turnIntoFailed'))) return
        const style = listStyleForBlockType(type)
        try {
          notifyUndo(rootParentId, await setListStyle(blockId, style))
        } catch (err) {
          logger.error('BlockTree', 'setListStyle (turn-into) failed', { blockId }, err)
          notify.error(t('slash.turnIntoFailed'))
          return
        }
        if (style !== 'none') await clearTaskStates(pageStore, [blockId])
      })
    }

    // The editor's undo took back a change that left the block's list
    // (`ListStyleUndo`). The text it gave back is saved first, then the style,
    // so one entry holds both. A change not saved yet took no style off, and a
    // block made a task since gets none: a task shows no list style.
    const onRestoreListStyle: BlockCommandHandler = (blockId, detail) => {
      const style = (detail as { style?: ListStyle } | undefined)?.style
      const saved = pageStore.getState().blocksById.get(blockId)
      if (!style || !saved || contentShowsListMarker(saved.content ?? '')) return
      if ((saved.todo_state ?? null) !== null) return
      // The change's own writes. Until its save answers, the text given back still
      // equals the text last saved, so a flush saves nothing, and `/code` clears the
      // style once more after its save.
      const writes = rootParentId === null ? [] : undoHolds(rootParentId)
      void holdUndoWhile(rootParentId, async () => {
        try {
          await Promise.all(writes)
          await flushActiveDraft()
          notifyUndo(rootParentId, await setListStyle(blockId, style))
        } catch (err) {
          logger.error('BlockTree', 'setListStyle (in-editor undo) failed', { blockId }, err)
          notify.error(t('blockTree.setListStyleFailed'))
        }
      })
    }

    // A paste the editor routed to the block path:
    // converted clipboard HTML or pasted markdown text (`detail.input`), with
    // where it goes in the block's text (`detail.splice`). `pasteIntoBlock`
    // lands it in the focused block (`blockId` is the focused, owned block —
    // the bus only routes here when this tree's store owns the focus).
    const onPasteBlocks: BlockCommandHandler = (blockId, detail) => {
      const payload = detail as
        | (Partial<PastePayload> & { targetBlockId?: string | null })
        | undefined
      const input = payload?.input
      if (!input) return
      // The editor's paste handler captures the focused block id
      // synchronously at paste time and threads it as `targetBlockId`. The
      // HTML conversion is async, so focus may have moved by the time the bus
      // routes this command. If the resolved (now-focused) block no longer
      // matches the captured target, no-op rather than dumping structured
      // content into the wrong block.
      if (payload?.targetBlockId != null && payload.targetBlockId !== blockId) {
        logger.warn('BlockTree', 'Discarding paste: focus moved since paste', {
          targetBlockId: payload.targetBlockId,
          blockId,
        })
        return
      }
      const target = {
        blockId,
        rootParentId,
        pageStore,
        rovingEditor: () => rovingEditorRef.current,
      }
      void pasteIntoBlock(target, { ...payload, input }).catch((err: unknown) => {
        logger.error('BlockTree', 'Failed to paste blocks', { blockId }, err)
        notify.error(t('error.pasteBlocksFailed'))
      })
    }

    return registerBlockCommandTarget(pageStore, {
      PASTE_BLOCKS: onPasteBlocks,
      CYCLE_PRIORITY: onCyclePriority,
      SET_PRIORITY_1: setPriorityHandler('1'),
      SET_PRIORITY_2: setPriorityHandler('2'),
      SET_PRIORITY_3: setPriorityHandler('3'),
      OPEN_DATE_PICKER: openDatePicker('date'),
      OPEN_DUE_DATE_PICKER: openDatePicker('due'),
      OPEN_SCHEDULED_DATE_PICKER: openDatePicker('schedule'),
      TOGGLE_TODO_STATE: onToggleTodo,
      OPEN_BLOCK_PROPERTIES: onShowProperties,
      OPEN_QUERY_BUILDER: onOpenQueryBuilder,
      OPEN_EMOJI_PICKER: onOpenEmojiPicker,
      INSERT_DIVIDER: onDivider,
      INSERT_CALLOUT: onCallout,
      TURN_INTO_BLOCK: onTurnInto,
      RESTORE_LIST_STYLE: onRestoreListStyle,
    })
  }, [
    rootParentId,
    handleToggleTodo,
    handleTogglePriority,
    handleShowProperties,
    handleOpenQueryBuilder,
    handleOpenEmojiPicker,
    datePickerCursorPos,
    setDatePickerMode,
    setDatePickerOpen,
    pageStore,
    flush,
    t,
  ])
}
