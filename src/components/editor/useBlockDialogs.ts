/**
 * useBlockDialogs — owns the STATE + open/close/act handlers for BlockTree's
 * block-level dialog surfaces:
 *   - block-history sheet
 *   - property drawer
 *   - visual query builder
 *   - emoji picker
 *   - voice-note recorder
 *   - *New meeting* dialog
 *   - *Move to page…* window
 *
 * Extracted verbatim from BlockTree — a mechanical move with zero
 * behavior change. The dialog MOUNTS themselves render in `<BlockTreeDialogs/>`,
 * fed by this hook's returned state + handlers.
 *
 * ## These dialogs open ON TOP of a block that is about to be blank
 *
 * A slash command DELETES its trigger text before dispatching (see
 * `slash-command.ts`), and so does the `{{` query picker. So `/query`,
 * `/assignee` and `/voice` on a block that held nothing else leave that block
 * EMPTY, and the modal they open then takes focus — which blurs the editor,
 * clears `focusedBlockId`, and hands the drop-on-blur cleanup a blank block to
 * delete. The dialog's write-back (the `{{query …}}` expression, the property
 * value, the recording) then has no block left to land in.
 *
 * The overlays that DON'T have this problem — the date picker, the template
 * picker, the block context menu, the formatting toolbar, the emoji picker, the
 * *Move to page…* window —
 * are spared by `data-editor-portal` (see `useEditorBlur`): their blur never
 * fires at all, so focus never leaves and the cleanup never runs. The emoji
 * picker needs that: its pick goes into the live editor at the caret, which an
 * unmount would leave holding no block. The other dialogs here deliberately do
 * not carry the tag; they write through the store and WANT the blur, because
 * the editor must flush and unmount while a full modal owns the screen. So
 * they take the other route: register the block in `preserveEmptyBlockIds` —
 * the same exemption set `handleEnterSave` uses for the blank line an
 * Enter-at-line-start deliberately leaves behind.
 *
 * Registration is SYNCHRONOUS in the open handler, before `startTransition`.
 * The `queryBuilderOpen` state is deliberately NOT the signal: it is committed
 * in a transition, while the blur that clears the focus is urgent, so the
 * cleanup effect can run in a commit where the "a dialog is open" flag is
 * still `false` — a guard reading it would fail open.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { startTransition, useCallback, useState } from 'react'
import type { StoreApi } from 'zustand'

import { insertEmojiIntoActiveEditor } from '@/editor/insert-emoji'
import { takesBuiltQuery } from '@/lib/query-utils'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'

interface UseBlockDialogsParams {
  /** Currently focused block id (drives which block /query launches against). */
  focusedBlockId: string | null
  /** Per-page store API for the query-builder write. */
  pageStore: StoreApi<PageBlockState>
  /** Reload the page after a query-builder save lands. */
  load: () => Promise<void>
  /**
   * BlockTree's set of block ids the focus-leave empty-block cleanup
   * must skip exactly once. See the module docstring: each dialog that writes
   * back into the block it was opened for registers that block here before
   * taking focus.
   */
  preserveEmptyBlockIds: RefObject<Set<string>>
  /** Unfold a folded heading, whose section a query put below it lands in. */
  unfoldHeading: (blockId: string) => void
}

export interface UseBlockDialogsResult {
  historyBlockId: string | null
  setHistoryBlockId: Dispatch<SetStateAction<string | null>>
  propertyDrawerBlockId: string | null
  setPropertyDrawerBlockId: Dispatch<SetStateAction<string | null>>
  propertyDrawerKey: string | undefined
  queryBuilderOpen: boolean
  setQueryBuilderOpen: Dispatch<SetStateAction<boolean>>
  emojiPickerOpen: boolean
  setEmojiPickerOpen: Dispatch<SetStateAction<boolean>>
  voiceNoteBlockId: string | null
  setVoiceNoteBlockId: Dispatch<SetStateAction<string | null>>
  meetingBlockId: string | null
  setMeetingBlockId: Dispatch<SetStateAction<string | null>>
  /** The blocks *Move to page…* is asking about, or null while it is closed. */
  movingIds: string[] | null
  setMovingIds: Dispatch<SetStateAction<string[] | null>>
  handleShowHistory: (blockId: string) => void
  /** Open the drawer on `blockId`, with `key`'s field ready when one is named. */
  handleShowProperties: (blockId: string, key?: string) => void
  openQueryBuilder: () => void
  openEmojiPicker: () => void
  openVoiceNoteRecorder: (blockId: string) => void
  openMeetingDialog: (blockId: string) => void
  openMoveToPage: (ids: string[]) => void
  handleEmojiSelect: (char: string) => void
  handleQuerySave: (expression: string) => Promise<void>
}

/**
 * Write the query the builder made for `blockId`: into a new block below one
 * holding text, a folded heading unfolded to show it, else in place of what the
 * block holds, nothing or a query. `false` when the write failed, which the
 * store has told.
 */
export async function writeBuiltQuery(
  pageStore: StoreApi<PageBlockState>,
  blockId: string,
  expression: string,
  unfoldHeading: (blockId: string) => void,
): Promise<boolean> {
  const { blocksById, createBelow, edit } = pageStore.getState()
  const query = `{{query ${expression}}}`
  const held = blocksById.get(blockId)?.content ?? ''
  if (takesBuiltQuery(held)) return edit(blockId, query, { baseText: held, revertOnFailure: true })
  if ((await createBelow(blockId, query)) === null) return false
  unfoldHeading(blockId)
  return true
}

export function useBlockDialogs({
  focusedBlockId,
  pageStore,
  load,
  preserveEmptyBlockIds,
  unfoldHeading,
}: UseBlockDialogsParams): UseBlockDialogsResult {
  // ── History sheet state ────────────────────────────────────────────
  const [historyBlockId, setHistoryBlockId] = useState<string | null>(null)

  // ── Property drawer state ──────────────────────────────────────────
  const [propertyDrawerBlockId, setPropertyDrawerBlockId] = useState<string | null>(null)
  const [propertyDrawerKey, setPropertyDrawerKey] = useState<string>()

  // ── Query builder: /query opens the visual builder; on save we write
  // `{{query …}}` to the block it was launched from, or below it. ────────
  const [queryBuilderOpen, setQueryBuilderOpen] = useState(false)
  const [queryBuilderBlockId, setQueryBuilderBlockId] = useState<string | null>(null)

  // ── Emoji picker: /emoji opens the browse-grid dialog; on select we
  // insert the chosen native emoji at the caret of the focused block editor. ─
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false)

  // ── Voice note: /voice records an audio attachment onto the block
  // it was opened for. ──────────────────────────────────────────────────────
  const [voiceNoteBlockId, setVoiceNoteBlockId] = useState<string | null>(null)

  // ── New meeting: /meeting links a new meeting page from the block. ─
  const [meetingBlockId, setMeetingBlockId] = useState<string | null>(null)

  const [movingIds, setMovingIds] = useState<string[] | null>(null)

  /**
   * Exempt `blockId` from the ONE focus-leave that opening a dialog
   * over it is about to cause (see the module docstring).
   *
   * Gated on the block still holding focus, read LIVE from the store rather
   * than from the render-captured `focusedBlockId` (a `useCallback` with an
   * empty dep list would freeze that at the first render's value). A dialog
   * opened from the gutter has already blurred the editor by the time it gets
   * here — there is no focus-leave left to skip, so registering would leave an
   * unconsumed id behind that eats a later, genuine cleanup of that block.
   */
  const preserveEmptyBlock = useCallback(
    (blockId: string | null) => {
      if (blockId === null) return
      if (useBlockStore.getState().focusedBlockId !== blockId) return
      preserveEmptyBlockIds.current.add(blockId)
    },
    [preserveEmptyBlockIds],
  )

  const handleShowHistory = useCallback(
    (blockId: string) => {
      // No slash command routes here — the sheet is a gutter/context-menu
      // affordance, so the live-focus gate below usually declines. Registered
      // anyway because restoring a version IS a write-back into this block,
      // and the sheet takes focus the same way the other three do.
      preserveEmptyBlock(blockId)
      setHistoryBlockId(blockId)
    },
    [preserveEmptyBlock],
  )

  const handleShowProperties = useCallback(
    (blockId: string, key?: string) => {
      // `/assignee` and `/location` (and their `Custom…` presets)
      // collect their free-text value HERE, so this is a write-back path and
      // not just a gutter affordance.
      preserveEmptyBlock(blockId)
      setPropertyDrawerBlockId(blockId)
      setPropertyDrawerKey(key)
    },
    [preserveEmptyBlock],
  )

  // ── Query builder — /query opens the modal for the focused block;
  // on save, `writeBuiltQuery` writes the generated `{{query …}}`. ─────────
  const openQueryBuilder = () => {
    setQueryBuilderBlockId(focusedBlockId)
    // The `{{` picker and `/query` both consumed their trigger text,
    // so this block may already be blank. Claim it BEFORE the modal takes
    // focus (module docstring); `handleQuerySave` below writes back into it.
    preserveEmptyBlock(focusedBlockId)
    // Mark the open as a non-urgent transition: opening it synchronously
    // inside the slash-command handler blurs the editor while React is
    // mid-render, and the editor's blur flush (`flushSync` in useEditorBlur)
    // then warns "flushSync called from inside a lifecycle method".
    // startTransition lets the current commit settle first, avoiding that.
    startTransition(() => setQueryBuilderOpen(true))
  }
  // ── Emoji picker — /emoji opens the browse-grid dialog for the
  // focused block, in a transition like the query builder. No
  // `preserveEmptyBlock`: the dialog is an editor portal, so there is no
  // focus-leave to skip (module docstring). ──────────────────────────────────
  const openEmojiPicker = useCallback(() => {
    startTransition(() => setEmojiPickerOpen(true))
  }, [])
  const openVoiceNoteRecorder = useCallback(
    (blockId: string) => {
      // The recording is attached to this block once it is saved.
      preserveEmptyBlock(blockId)
      // A transition for the same reason as the query builder.
      startTransition(() => setVoiceNoteBlockId(blockId))
    },
    [preserveEmptyBlock],
  )
  const openMeetingDialog = useCallback(
    (blockId: string) => {
      // The meeting's link is written into this block.
      preserveEmptyBlock(blockId)
      startTransition(() => setMeetingBlockId(blockId))
    },
    [preserveEmptyBlock],
  )
  // In a transition as the emoji picker, and an editor portal as it is.
  const openMoveToPage = useCallback((ids: string[]) => {
    startTransition(() => setMovingIds(ids))
  }, [])
  // Insert the chosen native emoji at the caret via the active roving editor.
  // The dialog dismisses itself on select (closeOnSelect default).
  const handleEmojiSelect = useCallback((char: string) => {
    insertEmojiIntoActiveEditor(char)
  }, [])

  const handleQuerySave = async (expression: string) => {
    // Capture the target block once at entry; `queryBuilderBlockId` is read
    // from closure and may change while we await the write.
    const blockId = queryBuilderBlockId
    if (!blockId) return
    // A failed write keeps the dialog open so the user doesn't lose the query
    // they built; only close + reload once it actually landed.
    if (!(await writeBuiltQuery(pageStore, blockId, expression, unfoldHeading))) return
    // Re-validate after the await: if the dialog closed or moved to a
    // different block mid-flight, don't clobber the now-current state.
    if (queryBuilderBlockId !== blockId) return
    setQueryBuilderOpen(false)
    await load()
  }

  return {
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
    handleEmojiSelect,
    handleQuerySave,
  }
}
