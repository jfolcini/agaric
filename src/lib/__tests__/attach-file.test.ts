import { invoke } from '@tauri-apps/api/core'
import { beforeEach, expect, it, vi } from 'vitest'

import { answerInvokeFromMock, refuseInvoke } from '@/__tests__/helpers/invoke'
import { heldDuring } from '@/__tests__/helpers/undo-holds'
import { attachFile } from '@/lib/attach-file'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useUndoStore } from '@/stores/undo'
import { allUndoHolds } from '@/stores/undo-holds'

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
  const row = await attachFile(PAGE, BLOCK, NOTE)
  expect([row.filename, files(), steps()]).toEqual(['a.txt', ['a.txt'], 1])
  expect(held).toEqual([true])
  expect(allUndoHolds()).toEqual([])
})

it('makes no step of a refused file, and lets undo go on', async () => {
  refuseInvoke(vi.mocked(invoke), ['add_attachment_with_bytes'])
  await expect(attachFile(PAGE, BLOCK, NOTE)).rejects.toThrow('disk I/O error')
  expect([steps(), allUndoHolds()]).toEqual([0, []])
})
