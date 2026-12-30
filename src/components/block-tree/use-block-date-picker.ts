import type { TFunction } from 'i18next'
import type { RefObject } from 'react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { StoreApi } from 'zustand'
import { useStore } from 'zustand'

import { setColumnOnBlocks } from '@/components/block-tree/use-block-properties'
import { parse, serialize } from '@/editor/markdown-serializer'
import { aroundTableCaret } from '@/editor/table-edit'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { announce } from '@/lib/announcer'
import { unwrap } from '@/lib/app-error'
import type { OpRef } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { formatFullDate } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { requireActiveScope } from '@/lib/space-scope'
import type { PageBlockState } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

export type DatePickerMode = 'date' | 'due' | 'schedule' | 'repeat-until'

type TFn = TFunction

/** Page mode's editor holds the whole page, so it names no block. */
type DatePickEditor = Pick<RovingEditorHandle, 'editor'> &
  Partial<Pick<RovingEditorHandle, 'activeBlockId' | 'splitAtCaret'>>

export interface UseBlockDatePickerParams {
  focusedBlockId: string | null
  rootParentId: string | null
  pageStore: StoreApi<PageBlockState>
  rovingEditor: DatePickEditor
  /**
   * `useBlockResolve().registerCreatedPage`. This used to be
   * `pagesListRef` itself, and `handleDateMode` appended to it by hand —
   * without the generation bump an in-flight picker fill needs to lose the
   * race, and without the "only append into an already-filled cache" guard
   * that keeps an empty cache meaning "not fetched yet". Neither invariant
   * is stated here any more: this hook cannot reach the cache except
   * through the one function that carries both.
   */
  registerCreatedPage: (row: { id: string; title: string }) => void
  t: TFn
}

export interface UseBlockDatePickerReturn {
  datePickerOpen: boolean
  datePickerMode: DatePickerMode
  datePickerCursorPos: RefObject<number | undefined>
  /** `word`: the day its field opens on, `today`. */
  setDatePickerOpen: (open: boolean, word?: string) => void
  setDatePickerMode: (mode: DatePickerMode) => void
  /**
   * Open the picker for these blocks instead of the focused one (a date chip, page mode's
   * `/due`, its selected lines), beside `anchor` where one is given; pressed again, that closes it.
   */
  openDatePickerFor: (
    blockIds: string | string[],
    mode: DatePickerMode,
    anchor?: HTMLElement,
    word?: string,
  ) => void
  /** What the open picker stands beside: the chip it was opened from. */
  datePickerAnchor: HTMLElement | null
  /** Set the due date of `blockId`, or clear it with `null`, without the picker. */
  setDueDate: (blockId: string, date: string | null) => Promise<void>
  handleDatePick: (d: Date) => Promise<void>
  /** The day the picker opens on, as its command was typed. */
  datePickerWord: string | undefined
  /** The due or scheduled date the open picker edits, if its one block has one. */
  datePickerValue: string | null
  /** How many blocks the picker is open for, when that is several: they have no one date. */
  datePickerCount: number | undefined
  /** Remove the date the open picker edits, and close it. */
  clearPickerDate: () => Promise<void>
}

// ---------------------------------------------------------------------------
// Dispatch infrastructure
// ---------------------------------------------------------------------------

/** Snapshot of mode-specific inputs, built fresh per pick. */
interface DatePickContext {
  blockId: string | null
  /** The rest of the blocks the picker is open for, which take a due or scheduled date too. */
  moreIds: string[]
  rootParentId: string | null
  pageStore: StoreApi<PageBlockState>
  rovingEditor: DatePickEditor
  /** See `UseBlockDatePickerParams['registerCreatedPage']`. */
  registerCreatedPage: (row: { id: string; title: string }) => void
  t: TFn
  /** ISO date string: YYYY-MM-DD. */
  dateStr: string
  /** Legacy DD/MM/YYYY string kept for backward-compat page lookup. */
  legacyStr: string
}

type DatePickHandler = (ctx: DatePickContext) => Promise<void> | void

/**
 * `opRefs` threads a command's `op_refs` into the undo store (ref-addressed
 * undo). `setDueDate` / `setScheduledDate` return none, so their handlers omit
 * it (positional-fallback entry).
 */
function notifyUndo(rootParentId: string | null, opRefs?: OpRef[]): void {
  if (!rootParentId) return
  const { onNewAction } = useUndoStore.getState()
  if (opRefs) onNewAction(rootParentId, opRefs)
  else onNewAction(rootParentId)
}

function formatIsoDate(d: Date): string {
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const yyyy = d.getFullYear()
  return `${yyyy}-${mm}-${dd}`
}

function formatLegacyDate(d: Date): string {
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const yyyy = d.getFullYear()
  return `${dd}/${mm}/${yyyy}`
}

// ---------------------------------------------------------------------------
// Mode handlers — each owns its own error notify.
// ---------------------------------------------------------------------------

/** What writing a due or scheduled date needs: the date itself is the writer's argument. */
type DateWriteContext = Pick<
  DatePickContext,
  'blockId' | 'moreIds' | 'rootParentId' | 'pageStore' | 't'
>

/** Tell a screen reader the day that was set, in words, or that there is none now. */
function announceDate(
  t: TFn,
  key: 'announce.dueDateSet' | 'announce.scheduledDateSet',
  date: string | null,
): void {
  announce(
    date === null
      ? t('announce.dateCleared')
      : t(key, { date: formatFullDate(new Date(`${date}T00:00`)) }),
  )
}

/** Set the block's due date, or clear it with `null`. */
async function writeDueDate(ctx: DateWriteContext, date: string | null): Promise<void> {
  const { blockId } = ctx
  if (!blockId) return
  await ctx.pageStore.getState().optimisticWrite(blockId, () => ({
    patch: { due_date: date },
    send: async () => {
      unwrap(await commands.setDueDate(blockId, date))
    },
    failed: () => {
      notify.error(ctx.t('blockTree.setDueDateFailed'))
    },
    commit: () => {
      notifyUndo(ctx.rootParentId)
      announceDate(ctx.t, 'announce.dueDateSet', date)
    },
  }))
}

async function handleRepeatUntilMode(ctx: DatePickContext): Promise<void> {
  const { blockId } = ctx
  if (!blockId) return
  await ctx.pageStore.getState().optimisticWrite(blockId, () => ({
    send: async () =>
      unwrap(
        await commands.setProperty(blockId, 'repeat-until', {
          value_text: null,
          value_num: null,
          value_date: ctx.dateStr,
          value_ref: null,
          value_bool: null,
        }),
      ).op_refs,
    failed: () => {
      notify.error(ctx.t('blockTree.setRepeatEndDateFailed'))
    },
    commit: (opRefs: OpRef[]) => {
      notifyUndo(ctx.rootParentId, opRefs)
      notify.success(ctx.t('blockTree.repeatUntilMessage', { date: ctx.dateStr }))
    },
  }))
}

/** Set the block's scheduled date, or clear it with `null`. */
async function writeScheduledDate(ctx: DateWriteContext, date: string | null): Promise<void> {
  const { blockId } = ctx
  if (!blockId) return
  await ctx.pageStore.getState().optimisticWrite(blockId, () => ({
    patch: { scheduled_date: date },
    send: async () => {
      unwrap(await commands.setScheduledDate(blockId, date))
    },
    failed: () => {
      notify.error(ctx.t('blockTree.setScheduledDateFailed'))
    },
    commit: () => {
      notifyUndo(ctx.rootParentId)
      announceDate(ctx.t, 'announce.scheduledDateSet', date)
    },
  }))
}

/**
 * Write a link to `pageId` in a block the editor has left: where the caret was
 * at the pick, or after a text changed since.
 */
async function linkInStore(
  ctx: DatePickContext,
  blockId: string,
  caret: { before: string; after: string } | null,
  pageId: string,
): Promise<void> {
  const { blocksById, edit } = ctx.pageStore.getState()
  const block = blocksById.get(blockId)
  if (!block) throw new Error('The block the date was picked for is gone')
  const text = block.content ?? ''
  const link = `[[${pageId}]]`
  // Another program's table is written otherwise, and a space at the end of a cell is not stored.
  const written = (words: string) => serialize(parse(words))
  const linked =
    caret !== null && written(caret.before + caret.after) === written(text)
      ? caret.before + link + caret.after
      : `${text.trimEnd()} ${link}`
  await edit(blockId, linked, { baseText: text })
}

/**
 * Find or create a dedicated "date page" and insert a link to it at the
 * editor's cursor, or in the picked block once the editor has left it.
 *
 * Owns its own error path like the other mode handlers: nothing up
 * the chain catches (`handleDatePick`'s promise is dropped by BlockTree's
 * `onSelect`), so a rejection here would otherwise surface as an unhandled
 * promise rejection with the picker silently closed and no feedback.
 */
async function handleDateMode(ctx: DatePickContext): Promise<void> {
  const { blockId, rovingEditor } = ctx
  try {
    // The split deletes selected text, which has to stay until the link replaces it.
    const state = rovingEditor.editor?.state
    const caret = state?.selection.empty
      ? (aroundTableCaret(state) ?? rovingEditor.splitAtCaret?.() ?? null)
      : null
    // Date pages must own a `space` property to surface
    // in PageBrowser. The legacy `createBlock({ blockType: 'page' })`
    // path leaks pages without `space`, so route through the atomic
    // `createPageInSpace` helper using the active space from the store.
    const currentSpaceId = useSpaceStore.getState().currentSpaceId
    if (currentSpaceId === null || currentSpaceId === undefined) {
      throw new Error('No active space; cannot create date page')
    }
    // Two point lookups, not a listing of every page in the space:
    // the day's journal page, else a page titled in the legacy form.
    const scope = requireActiveScope(currentSpaceId)
    let datePageId =
      unwrap(await commands.getJournalPageByDate(ctx.dateStr, scope))?.id ??
      unwrap(await commands.resolvePageTitle(ctx.legacyStr, scope)).page_id
    if (!datePageId) {
      const newPageId = unwrap(await commands.createPageInSpace(null, ctx.dateStr, currentSpaceId))
      datePageId = newPageId
      useResolveStore.getState().set(newPageId, ctx.dateStr, false)
      // The third page-creation site, now routed through the same
      // `recordCreatedRow` pair as `onCreatePage` / `onCreateTag` instead of
      // appending to `pagesListRef` by hand. See `registerCreatedPage`.
      ctx.registerCreatedPage({ id: newPageId, title: ctx.dateStr })
    }

    const { activeBlockId } = rovingEditor
    if (blockId !== null && activeBlockId !== undefined && activeBlockId !== blockId) {
      await linkInStore(ctx, blockId, caret, datePageId)
      return
    }
    rovingEditor.editor?.chain().focus().insertBlockLink(datePageId).run()
  } catch (err) {
    logger.error(
      'useBlockDatePicker',
      'Failed to insert date link',
      { blockId: blockId ?? '' },
      err,
    )
    notify.error(ctx.t('blockTree.insertDateLinkFailed'))
  }
}

/** Set the due or scheduled date of every block the picker is open for, or clear it with `null`. */
async function writeDate(
  ctx: DateWriteContext,
  mode: 'due' | 'schedule',
  date: string | null,
): Promise<void> {
  const { column, write } = BLOCK_DATES[mode]
  const { blockId, moreIds, rootParentId, pageStore, t } = ctx
  if (blockId === null || moreIds.length === 0) {
    await write(ctx, date)
    return
  }
  const ids = [blockId, ...moreIds]
  if (!(await setColumnOnBlocks(pageStore, rootParentId, ids, column, () => date))) return
  announceDate(t, mode === 'due' ? 'announce.dueDateSet' : 'announce.scheduledDateSet', date)
}

const MODE_HANDLERS: Record<DatePickerMode, DatePickHandler> = {
  date: handleDateMode,
  due: (ctx) => writeDate(ctx, 'due', ctx.dateStr),
  schedule: (ctx) => writeDate(ctx, 'schedule', ctx.dateStr),
  'repeat-until': handleRepeatUntilMode,
}

/** The modes that edit a date the block shows, with its column and its writer. */
const BLOCK_DATES: Record<
  'due' | 'schedule',
  {
    column: 'due_date' | 'scheduled_date'
    write: (ctx: DateWriteContext, date: string | null) => Promise<void>
  }
> = {
  due: { column: 'due_date', write: writeDueDate },
  schedule: { column: 'scheduled_date', write: writeScheduledDate },
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useBlockDatePicker({
  focusedBlockId,
  rootParentId,
  pageStore,
  rovingEditor,
  registerCreatedPage,
  t,
}: UseBlockDatePickerParams): UseBlockDatePickerReturn {
  const [datePickerOpen, setOpen] = useState(false)
  const [datePickerMode, setDatePickerMode] = useState<DatePickerMode>('date')
  // The blocks a date chip, or a page-mode command, opened the picker
  // for, which need not be the focused one. Every other opener acts on
  // the focused block, so any other open or close drops them.
  const [openedFor, setOpenedFor] = useState<string[]>([])
  const [datePickerAnchor, setAnchor] = useState<HTMLElement | null>(null)
  const datePickerCursorPos = useRef<number | undefined>(undefined)

  const [datePickerWord, setWord] = useState<string>()

  const setDatePickerOpen = useCallback((open: boolean, word?: string) => {
    setOpenedFor([])
    setAnchor(null)
    setWord(word)
    setOpen(open)
  }, [])

  const openDatePickerFor = useCallback(
    (blockIds: string | string[], mode: DatePickerMode, anchor?: HTMLElement, word?: string) => {
      if (anchor !== undefined && anchor === datePickerAnchor) {
        setDatePickerOpen(false)
        return
      }
      setOpenedFor(typeof blockIds === 'string' ? [blockIds] : blockIds)
      setAnchor(anchor ?? null)
      setDatePickerMode(mode)
      setWord(word)
      setOpen(true)
    },
    [datePickerAnchor, setDatePickerOpen],
  )

  // Invariant — `handleDatePick` reads the editor through this ref, so it is not
  // rebuilt whenever the handle changes. Block mode's handle is created once per
  // BlockTree mount. Page mode passes a fresh `{ editor }` every render, and its
  // `editor` is replaced when the editor instance changes (`null` until the
  // first). The layout effect below re-mirrors it after every render, so a pick
  // sees the editor of the last commit.
  const rovingEditorRef = useRef(rovingEditor)

  const tRef = useRef(t)

  useLayoutEffect(() => {
    rovingEditorRef.current = rovingEditor
    tRef.current = t
  })

  // `t` is read via `tRef` (invariant above) so it is intentionally not listed. `pageStore` (a Zustand StoreApi) and `registerCreatedPage` (a `useCallback` with an empty dep list) are stable across renders, so listing them is safe and adds no extra runs — `handleDatePick` is only consumed as an event handler (the picker's `onSelect` in BlockTree and in page mode), never as another hook's dependency.
  const pickerBlockId = openedFor[0] ?? focusedBlockId
  const moreIds = useMemo(() => openedFor.slice(1), [openedFor])
  const handleDatePick = useCallback(
    async (d: Date) => {
      setDatePickerOpen(false)
      const ctx: DatePickContext = {
        blockId: pickerBlockId,
        moreIds,
        rootParentId,
        pageStore,
        rovingEditor: rovingEditorRef.current,
        registerCreatedPage,
        t: tRef.current,
        dateStr: formatIsoDate(d),
        legacyStr: formatLegacyDate(d),
      }
      await MODE_HANDLERS[datePickerMode](ctx)
    },
    [
      datePickerMode,
      pickerBlockId,
      moreIds,
      rootParentId,
      pageStore,
      registerCreatedPage,
      setDatePickerOpen,
    ],
  )

  const setDueDate = useCallback(
    (blockId: string, date: string | null) =>
      writeDueDate({ blockId, moreIds: [], rootParentId, pageStore, t: tRef.current }, date),
    [rootParentId, pageStore],
  )

  const dateMode = datePickerMode === 'due' || datePickerMode === 'schedule' ? datePickerMode : null
  const datePickerCount = moreIds.length > 0 ? openedFor.length : undefined
  const datePickerValue = useStore(pageStore, (s) =>
    datePickerOpen && dateMode !== null && pickerBlockId !== null && datePickerCount === undefined
      ? (s.blocksById.get(pickerBlockId)?.[BLOCK_DATES[dateMode].column] ?? null)
      : null,
  )

  const clearPickerDate = useCallback(async () => {
    if (dateMode === null) return
    setDatePickerOpen(false)
    await writeDate(
      { blockId: pickerBlockId, moreIds, rootParentId, pageStore, t: tRef.current },
      dateMode,
      null,
    )
  }, [dateMode, pickerBlockId, moreIds, rootParentId, pageStore, setDatePickerOpen])

  return {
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
    datePickerCount,
    clearPickerDate,
  }
}
