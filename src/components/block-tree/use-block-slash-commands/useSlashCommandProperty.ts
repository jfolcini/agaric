/**
 * Property-related slash commands: TODO state, priority, assignee, location,
 * effort, repeat, repeat-limit, attach, voice.
 *
 * All handlers mutate `block_properties` or a column of the block, and notify
 * the undo store. Pure ctx-driven — empty `useMemo` dep array, no
 * `oxlint-disable react-hooks/exhaustive-deps`.
 *
 * Every mutating handler below opens with `await saveTyping(ctx)`;
 * `useSlashCommandStructural.handleListStyle`'s docblock is why. The handlers
 * that write nothing need no flush: `handleAssigneeOrLocation`, the `custom`
 * assignee/location presets, `handleAttach` and `/voice` open a drawer, a file
 * dialog or the recorder, which moves focus out of the editor — and blur flushes.
 *
 * `saveTyping` empties the editor's history, so each holds undo until its write
 * answers (`held`): a Ctrl+Z before that would take the typing from under the command.
 */

import { useMemo } from 'react'

import {
  notifyUndo,
  openFamily,
  saveTyping,
} from '@/components/block-tree/use-block-slash-commands/helpers'
import type {
  SlashCommandContext,
  SlashHandlerTables,
} from '@/components/block-tree/use-block-slash-commands/types'
import type { PickerItem } from '@/editor/SuggestionList'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { extractFileInfo, isAttachmentAllowed } from '@/lib/file-utils'
import { clearListStyles } from '@/lib/list-style'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import {
  formatRepeatLabel,
  reloadIfRepeating,
  setTodoState,
  TaskStateKept,
} from '@/lib/repeat-utils'
import { attachFile } from '@/stores/attach-file'
import { holdUndoWhile } from '@/stores/undo-holds'

/**
 * A task is a list kind: a block the command makes a task loses its
 * list style once the state is written, through page mode's own clear there.
 * The undo entry holds the refs of both writes; page mode's clear
 * resolves none, as it joins the entry by its own.
 */
async function handleTodoState(ctx: SlashCommandContext, state: string): Promise<void> {
  try {
    await saveTyping(ctx)
    const wasTask =
      (ctx.pageStore.getState().blocksById.get(ctx.blockId)?.todo_state ?? null) !== null
    const release = ctx.pageStore.getState().holdLoads()
    let refs = (await setTodoState(ctx.blockId, state).finally(release)).op_refs
    ctx.pageStore.setState((s) => ({
      blocks: s.blocks.map((b) => (b.id === ctx.blockId ? { ...b, todo_state: state } : b)),
    }))
    if (!wasTask) {
      if (ctx.clearListStyle) ctx.clearListStyle()
      else refs = [...refs, ...(await clearListStyles([ctx.blockId]))]
    }
    notifyUndo(ctx.rootParentId, refs, true)
    await reloadIfRepeating(ctx.blockId, state, ctx.pageStore)
  } catch (err) {
    if (err instanceof TaskStateKept) return
    notify.error(ctx.t('blockTree.setTaskStateFailed'))
  }
}

async function handlePriority(ctx: SlashCommandContext, priority: string): Promise<void> {
  try {
    await saveTyping(ctx)
    const release = ctx.pageStore.getState().holdLoads()
    // Not `setPriority`, which names no op: the undo would then take the typing before it too.
    const { op_refs } = unwrap(
      await commands
        .setProperty(ctx.blockId, 'priority', {
          value_text: priority,
          value_num: null,
          value_date: null,
          value_ref: null,
          value_bool: null,
        })
        .finally(release),
    )
    notifyUndo(ctx.rootParentId, op_refs, true)
    ctx.pageStore.setState((s) => ({
      blocks: s.blocks.map((b) => (b.id === ctx.blockId ? { ...b, priority } : b)),
    }))
  } catch {
    notify.error(ctx.t('blockTree.setPriorityFailed'))
  }
}

// The bare `/assignee` · `/location` commands (and the `Custom…`
// presets below) collect a FREE-TEXT value from the user. Persisting
// `setProperty({ valueText: '' })` up front fails: the backend
// rejects an empty `value_text` (`op.rs` → `set_property.value_text.empty`).
// Open the property drawer on the key's field instead, so the user enters a
// value that actually persists (the drawer's add-from-definition flow creates a
// draft row and only writes on a non-empty save).
function handleAssigneeOrLocation(ctx: SlashCommandContext, key: 'assignee' | 'location'): void {
  ctx.openPropertyDrawer(ctx.blockId, key)
}

async function handleAssigneePreset(
  ctx: SlashCommandContext,
  preset: string,
  label: string,
): Promise<void> {
  if (preset === 'custom') {
    handleAssigneeOrLocation(ctx, 'assignee')
    return
  }
  const value = label.split(' — ')[0]?.replace('ASSIGNEE ', '')
  try {
    await saveTyping(ctx)
    const resp = unwrap(
      await commands.setProperty(ctx.blockId, 'assignee', {
        value_text: value ?? null,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
    notifyUndo(ctx.rootParentId, resp.op_refs, true)
    notify.success(ctx.t('blockTree.setAssigneeMessage', { value }))
  } catch {
    notify.error(ctx.t('blockTree.setAssigneeFailed'))
  }
}

async function handleLocationPreset(
  ctx: SlashCommandContext,
  preset: string,
  label: string,
): Promise<void> {
  if (preset === 'custom') {
    handleAssigneeOrLocation(ctx, 'location')
    return
  }
  const value = label.split(' — ')[0]?.replace('LOCATION ', '')
  try {
    await saveTyping(ctx)
    const resp = unwrap(
      await commands.setProperty(ctx.blockId, 'location', {
        value_text: value ?? null,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
    notifyUndo(ctx.rootParentId, resp.op_refs, true)
    notify.success(ctx.t('blockTree.setLocationMessage', { value }))
  } catch {
    notify.error(ctx.t('blockTree.setLocationFailed'))
  }
}

async function handleEffort(ctx: SlashCommandContext, value: string): Promise<void> {
  // `effort` is a SELECT property with a FIXED option set
  // (`15m`…`1d`, seeded by migration 0014). Unlike free-text assignee/location,
  // the backend rejects ANY value outside those options
  // (`block_ops.rs` select-membership check), so a free-text "Custom…" effort
  // can never produce a valid value, so EFFORT_COMMANDS offers no "Custom…"
  // entry and only the fixed buckets reach here.
  try {
    await saveTyping(ctx)
    const resp = unwrap(
      await commands.setProperty(ctx.blockId, 'effort', {
        value_text: value,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
    notifyUndo(ctx.rootParentId, resp.op_refs, true)
    notify.success(ctx.t('slash.effortSet', { value }))
  } catch {
    notify.error(ctx.t('slash.effortFailed'))
  }
}

async function handleRepeatLimit(ctx: SlashCommandContext, sub: string): Promise<void> {
  if (sub === 'remove') {
    try {
      await saveTyping(ctx)
      const countResp = unwrap(await commands.deleteProperty(ctx.blockId, 'repeat-count'))
      const untilResp = unwrap(await commands.deleteProperty(ctx.blockId, 'repeat-until'))
      // `delete_property` now surfaces `op_refs` (was a `null`
      // response), so property removal is undoable by ref like every other
      // migrated mutation. Both deletes belong to ONE user action: combine
      // their refs into a single notification (they coalesce into one undo
      // entry). Skip when both were idempotent no-ops (nothing appended).
      const opRefs = [...countResp.op_refs, ...untilResp.op_refs]
      if (opRefs.length > 0) notifyUndo(ctx.rootParentId, opRefs, true)
      notify.success(ctx.t('blockTree.repeatEndConditionRemoved'))
    } catch {
      notify.error(ctx.t('blockTree.removeEndConditionFailed'))
    }
    return
  }
  const count = Number.parseInt(sub, 10)
  if (Number.isNaN(count)) return
  try {
    await saveTyping(ctx)
    const resp = unwrap(
      await commands.setProperty(ctx.blockId, 'repeat-count', {
        value_text: null,
        value_num: count,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
    notifyUndo(ctx.rootParentId, resp.op_refs, true)
    notify.success(ctx.t('blockTree.repeatLimitedMessage', { count }))
  } catch {
    notify.error(ctx.t('blockTree.setRepeatLimitFailed'))
  }
}

async function handleRepeat(ctx: SlashCommandContext, value: string): Promise<void> {
  if (value === 'remove') {
    try {
      await saveTyping(ctx)
      const resp = unwrap(await commands.deleteProperty(ctx.blockId, 'repeat'))
      // See handleRepeatLimit: delete_property is now undoable by
      // ref; skip the undo push on an idempotent no-op (empty `op_refs`).
      if (resp.op_refs.length > 0) notifyUndo(ctx.rootParentId, resp.op_refs, true)
      notify.success(ctx.t('slash.repeatRemoved'))
    } catch {
      notify.error(ctx.t('slash.repeatRemoveFailed'))
    }
    return
  }
  try {
    await saveTyping(ctx)
    const resp = unwrap(
      await commands.setProperty(ctx.blockId, 'repeat', {
        value_text: value,
        value_num: null,
        value_date: null,
        value_ref: null,
        value_bool: null,
      }),
    )
    notifyUndo(ctx.rootParentId, resp.op_refs, true)
    // ctx.t is typed as the file-local loose `TFn` to keep the dispatcher
    // generic; formatRepeatLabel takes the strict i18next `TFunction`. The
    // cast is safe because ctx.t IS the i18next translator at runtime —
    // only the type alias is loose. See the `TFn` declaration in `types.ts`.
    notify.success(
      ctx.t('slash.repeatSet', {
        value: formatRepeatLabel(value, ctx.t as unknown as import('i18next').TFunction),
      }),
    )
  } catch {
    notify.error(ctx.t('slash.repeatFailed'))
  }
}

async function attachPicked(ctx: SlashCommandContext, file: File): Promise<void> {
  const { filename, mimeType, sizeBytes } = await extractFileInfo(file)
  const allowed = isAttachmentAllowed(filename, mimeType, sizeBytes)
  if (!allowed.ok) {
    notify.error(ctx.t(allowed.reason, allowed.i18nContext))
    return
  }
  const showProgress = sizeBytes >= 1_048_576
  const progressToastId = showProgress
    ? notify.loading(ctx.t('blockTree.attachingFileMessage', { filename }))
    : undefined
  try {
    await saveTyping(ctx)
    await attachFile(ctx.rootParentId, ctx.blockId, { filename, mimeType, blob: file })
    if (progressToastId !== undefined) notify.dismiss(progressToastId)
    notify.success(ctx.t('blockTree.attachedFileMessage', { filename }))
  } catch {
    if (progressToastId !== undefined) notify.dismiss(progressToastId)
    notify.error(ctx.t('blockTree.attachFileFailed'))
  }
}

/** Ask for files and attach each to the block: `/attach`, and More's *Attach file…*. */
export function handleAttach(ctx: SlashCommandContext): void {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  // WebKit frees an input that nothing holds, and its `change` with it, while
  // the dialog is still open, so the document holds it until the pick is over.
  input.hidden = true
  document.body.append(input)
  input.addEventListener('cancel', () => input.remove())
  input.addEventListener(
    'change',
    () =>
      void (async () => {
        input.remove()
        const files = [...(input.files ?? [])]
        if (ctx.attachFiles) {
          if (files.length > 0) ctx.attachFiles(files)
          return
        }
        for (const file of files) await attachPicked(ctx, file)
      })(),
  )
  // `input.click()` can throw on some platforms (e.g. when the user
  // gesture has been lost or the browser/webview blocks programmatic file
  // dialogs). Surface the failure instead of letting it bubble as an
  // unhandled rejection.
  try {
    input.click()
  } catch (err) {
    input.remove()
    notify.error(ctx.t('attachments.openFileDialogFailed'))
    logger.warn('useBlockSlashCommands', 'input.click failed', undefined, err)
  }
}

function held(write: (ctx: SlashCommandContext, item: PickerItem) => Promise<void>) {
  return (ctx: SlashCommandContext, item: PickerItem) =>
    holdUndoWhile(ctx.rootParentId, () => write(ctx, item))
}

export function useSlashCommandProperty(): SlashHandlerTables {
  return useMemo<SlashHandlerTables>(
    () => ({
      exact: {
        todo: held((ctx) => handleTodoState(ctx, 'TODO')),
        doing: held((ctx) => handleTodoState(ctx, 'DOING')),
        cancelled: held((ctx) => handleTodoState(ctx, 'CANCELLED')),
        done: held((ctx) => handleTodoState(ctx, 'DONE')),
        'priority-high': held((ctx) => handlePriority(ctx, '1')),
        'priority-medium': held((ctx) => handlePriority(ctx, '2')),
        'priority-low': held((ctx) => handlePriority(ctx, '3')),
        assignee: (ctx) => handleAssigneeOrLocation(ctx, 'assignee'),
        location: (ctx) => handleAssigneeOrLocation(ctx, 'location'),
        effort: openFamily,
        repeat: openFamily,
        attach: (ctx) => handleAttach(ctx),
        voice: (ctx) => ctx.openVoiceNoteRecorder(ctx.blockId),
        meeting: (ctx) => ctx.openMeetingDialog(ctx.blockId),
      },
      prefix: [
        // Order matters: more specific prefixes (`repeat-limit-`) must be
        // checked before broader ones (`repeat-`).
        [
          'assignee-',
          held((ctx, item) =>
            handleAssigneePreset(ctx, item.id.replace('assignee-', ''), item.label),
          ),
        ],
        [
          'location-',
          held((ctx, item) =>
            handleLocationPreset(ctx, item.id.replace('location-', ''), item.label),
          ),
        ],
        ['effort-', held((ctx, item) => handleEffort(ctx, item.id.replace('effort-', '')))],
        [
          'repeat-limit-',
          held((ctx, item) => handleRepeatLimit(ctx, item.id.replace('repeat-limit-', ''))),
        ],
        ['repeat-', held((ctx, item) => handleRepeat(ctx, item.id.replace('repeat-', '')))],
      ],
    }),
    [],
  )
}
