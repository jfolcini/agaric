/**
 * The toast after a property definition write. Each write is an op,
 * so the toast offers Undo; a write that appended no op (a create the space
 * already declared) offers none.
 */

import { offerUndo, recordOffPage, takeBack } from '@/hooks/undo-message'
import { unwrap } from '@/lib/app-error'
import type { OpRef } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { reportIpcError, reportIpcErrorWithReason } from '@/lib/report-ipc-error'
import { useUndoStore } from '@/stores/undo'

/**
 * Toast `message`, with an Undo that reverses `opRefs` and then calls
 * `onUndone`. Writes that each replace one whole value share an `id`: a
 * standing toast's Undo would take back the later ones too. A write on a page or a tag, `pageId`,
 * is a step of its undo; Ctrl+Z has no page to take another on, and must not take what was done
 * before it instead.
 */
export function notifyDefinitionWrite(
  message: string,
  opRefs: OpRef[],
  onUndone?: () => void,
  { id, pageId }: { id?: string; pageId?: string } = {},
): void {
  if (opRefs.length === 0) {
    notify.success(message)
    return
  }
  if (pageId === undefined) useUndoStore.getState().beginView()
  else recordOffPage([pageId], opRefs)
  const undo = () =>
    void (pageId === undefined
      ? undoDefinitionWrite(opRefs, onUndone)
      : takeBack([pageId], opRefs).then(onUndone))
  offerUndo(message, opRefs, undo, {
    kind: 'success',
    ...(id !== undefined && { id }),
  })
}

async function undoDefinitionWrite(opRefs: OpRef[], onUndone?: () => void): Promise<void> {
  try {
    unwrap(await commands.undoOps(opRefs))
    onUndone?.()
  } catch (error) {
    reportIpcError('PropertyDefinitions', 'propertiesView.undoFailed', error, t, { opRefs })
  }
}

/**
 * Rename `from` to `to` in `spaceId`'s select `key`, with the toast and its
 * Undo; `changed` runs after the rename and after its undo. Resolves whether
 * the rename was written; a refusal is reported with its reason.
 */
export async function renameSelectOption(
  spaceId: string,
  key: string,
  from: string,
  to: string,
  changed: () => void,
): Promise<boolean> {
  try {
    const { op_refs } = unwrap(await commands.renamePropertyOption(spaceId, key, from, to))
    notifyDefinitionWrite(t('propertiesView.optionRenamed', { key, from, to }), op_refs, changed)
    changed()
    return true
  } catch (error) {
    reportIpcErrorWithReason('PropertyDefinitions', 'propertiesView.renameOptionFailed', error, t, {
      key,
      from,
      to,
    })
    return false
  }
}
