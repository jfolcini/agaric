/**
 * Helpers shared by the slash-command sub-hooks. Each helper is a pure
 * function over `SlashCommandContext` — it never closes over React state,
 * which is what lets the sub-hooks return memoised dispatch tables with
 * empty dep arrays.
 */

import type {
  DatePickerMode,
  SlashCommandContext,
} from '@/components/block-tree/use-block-slash-commands/types'
import { clearHistory } from '@/editor/clear-history'
import { holdEditorSelection } from '@/editor/held-selection'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { serialize } from '@/editor/markdown-serializer'
import type { PickerItem } from '@/editor/SuggestionList'
import type { DocNode } from '@/editor/types'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import type { OpRef } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

/**
 * `opRefs` threads a command's `op_refs` (the exact op-log refs it appended)
 * into the undo store so Ctrl+Z is ref-addressed. `opens` keeps the command from
 * joining what was typed just before it.
 */
export function notifyUndo(rootParentId: string | null, opRefs: OpRef[], opens = false): void {
  if (!rootParentId) return
  useUndoStore.getState().onNewAction(rootParentId, opRefs, undefined, { opens })
}

/**
 * Save what was typed before a command that writes a value: the command is a step of the page,
 * and the editor's own steps, the typed `/word` among them, would come before it at Ctrl+Z. Text
 * that could not be saved keeps them.
 */
export async function saveTyping(ctx: SlashCommandContext): Promise<void> {
  await flushActiveDraft()
  const { editor, activeBlockId, storedMarkdown } = ctx.rovingEditor
  if (ctx.blockText || !editor || activeBlockId !== ctx.blockId) return
  if (readCurrentContent(ctx) === storedMarkdown) clearHistory(editor)
}

/** A family's parent row (`/turn`, `/effort`, `/repeat`) does nothing itself: it opens the menu on its family. */
export async function openFamily(ctx: SlashCommandContext, item: PickerItem): Promise<void> {
  const { editor } = ctx.rovingEditor
  if (!editor) return
  try {
    // Imported on use: a static import would put the editor stack on BlockTree's startup graph.
    const { openSlashPicker } = await import('@/editor/extensions/slash-command')
    openSlashPicker(editor, item.id)
  } catch (err) {
    logger.warn('useBlockSlashCommands', 'the family menu failed to open', { id: item.id }, err)
  }
}

export function readCurrentContent(ctx: SlashCommandContext): string {
  if (ctx.blockText) return ctx.blockText.read()
  if (ctx.rovingEditor.editor) {
    const json = ctx.rovingEditor.editor.getJSON() as DocNode
    return serialize(json, notifyUnknownNodeTypeToast)
  }
  const block = ctx.pageStore.getState().blocksById.get(ctx.blockId)
  return block?.content ?? ''
}

/**
 * Write `newContent` to the block; resolves whether it was written (a refusal is toasted here).
 * The editor and the store take the command's text before the write goes out: a leave or a
 * keystroke while it is on its way then builds on the command's text, where the text from before
 * the command would have been written after it and erased it. A refused write puts back what the
 * block showed, or keeps what was typed on top of the command's text, and saves it, so no typing
 * is lost.
 */
export async function applyContentEdit(
  ctx: SlashCommandContext,
  newContent: string,
  failKey: string,
): Promise<boolean> {
  if (ctx.blockText) {
    ctx.blockText.write(newContent)
    return true
  }
  const shown = readCurrentContent(ctx)
  const selection = holdEditorSelection(ctx.rovingEditor.editor) ?? undefined
  const stored = ctx.pageStore.getState().blocksById.get(ctx.blockId)?.content
  const recorded = holdUndo(ctx.rootParentId)
  // Out of the turn that picked the command: the editor's own transaction is still running in it.
  await Promise.resolve()
  const { rovingEditor } = ctx
  const base = rovingEditor.activeBlockId === ctx.blockId ? rovingEditor.storedMarkdown : shown
  const { edit, sendText } = ctx.pageStore.getState()
  // The typing is a save of its own: one change that held it and the command's marker at the
  // block's start would span the text between them, and a peer's edit there would be lost.
  if (shown !== base) void edit(ctx.blockId, shown, { baseText: base })
  rovingEditor.mount(ctx.blockId, newContent, { cursorPlacement: selection })
  try {
    const resp = await sendText(ctx.blockId, newContent, shown)
    // Heading/callout/numbered-list/divider slash commands
    // must clear the redo stack just like every other content-edit
    // mutation in `pageStore.edit()`. Pre-fix this was missing, so a
    // user could `Cmd+Z` past a slash command and `Cmd+Shift+Z` would
    // resurrect the wrong content. Mirror the `pageStore.edit()`
    // contract (`edit` in `src/stores/page-blocks-reducers.ts`) by calling `notifyUndo` here.
    // Thread the edit's op ref(s) for ref-addressed undo.
    notifyUndo(ctx.rootParentId, resp.op_refs, true)
    return true
  } catch {
    notify.error(ctx.t(failKey))
    // Typing on top of the command's text while it was on its way is kept, the command with it.
    const editing = ctx.rovingEditor.activeBlockId === ctx.blockId
    // Leaving the block has saved that typing already.
    const inStore = ctx.pageStore.getState().blocksById.get(ctx.blockId)?.content
    if (!editing && inStore !== newContent) return false
    const live = editing ? readCurrentContent(ctx) : newContent
    const kept = live === newContent ? shown : live
    if (stored !== undefined) setStoredContent(ctx, stored)
    if (editing && kept === shown) {
      ctx.rovingEditor.mount(ctx.blockId, shown, {
        cursorPlacement: holdEditorSelection(ctx.rovingEditor.editor) ?? undefined,
      })
    }
    if (kept !== (stored ?? '')) void edit(ctx.blockId, kept, { baseText: shown })
    return false
  } finally {
    recorded()
  }
}

function setStoredContent(ctx: SlashCommandContext, content: string | null): void {
  ctx.pageStore.setState((state) => ({
    blocks: state.blocks.map((b) => (b.id === ctx.blockId ? { ...b, content } : b)),
  }))
}

export function openDatePicker(ctx: SlashCommandContext, mode: DatePickerMode): void {
  ctx.datePickerCursorPos.current = ctx.rovingEditor.editor?.state.selection.$anchor.pos
  ctx.setDatePickerMode(mode)
  ctx.setDatePickerOpen(true)
}
