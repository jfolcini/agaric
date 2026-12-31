import { invoke } from '@tauri-apps/api/core'
import { beforeEach, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, refuseInvoke } from '@/__tests__/helpers/invoke'
import { heldDuring } from '@/__tests__/helpers/undo-holds'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { attachFile } from '@/stores/attach-file'
import { useUndoStore } from '@/stores/undo'
import { allUndoHolds, holdUndo } from '@/stores/undo-holds'

const { PAGE_GETTING_STARTED: PAGE, BLOCK_GS_1: BLOCK } = SEED_IDS
const NOTE = { filename: 'a.txt', mimeType: 'text/plain', blob: new Blob(['a note']) }

const files = () =>
  (dispatch('list_attachments', { blockId: BLOCK }) as { filename: string }[]).map(
    (row) => row.filename,
  )
const steps = () => useUndoStore.getState().pages.get(PAGE)?.undoStack.length ?? 0

beforeEach(async () => {
  useUndoStore.setState({ pages: new Map() })
  await answerInvokeFromMock(vi.mocked(invoke))
})

it('makes the file one step of undo of its page, which waits for it', async () => {
  const held = heldDuring(vi.mocked(invoke), 'add_attachment_with_bytes')
  useUndoStore.getState().onNewAction(PAGE, [{ device_id: 'd', seq: 1 }])
  await attachFile(PAGE, BLOCK, NOTE)
  expect([files(), steps()]).toEqual([['a.txt'], 2])
  expect(useUndoStore.getState().pages.get(PAGE)?.undoStack[0]?.refs).toHaveLength(1)
  expect(held).toEqual([true])
  expect(allUndoHolds()).toEqual([])
})

it('leaves the step to the text the file is shown in', async () => {
  let holds = 0
  await attachFile(PAGE, BLOCK, NOTE, () => {
    holds = allUndoHolds().length
    return true
  })
  expect([files(), steps(), holds]).toEqual([['a.txt'], 0, 1])
})

it('makes no step of a refused file, and lets undo go on', async () => {
  refuseInvoke(vi.mocked(invoke), ['add_attachment_with_bytes'])
  await expect(attachFile(PAGE, BLOCK, NOTE)).rejects.toThrow('disk I/O error')
  expect([steps(), allUndoHolds()]).toEqual([0, []])
})

it('puts its step over that of a save on another day sent before it', async () => {
  const saved = holdUndo('ANOTHER_DAY')
  const attached = attachFile(PAGE, BLOCK, NOTE)
  await vi.waitFor(() => expect(files()).toEqual(['a.txt']))
  await new Promise((resolve) => setTimeout(resolve))
  expect(steps()).toBe(0)

  saved()
  await attached
  expect(steps()).toBe(1)
})
