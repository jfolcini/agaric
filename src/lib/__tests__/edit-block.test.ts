import { invoke } from '@tauri-apps/api/core'
import { expect, it, vi } from 'vitest'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { editBlock, editFrom, type EditFrom } from '@/lib/edit-block'

it.each<[EditFrom, string | null]>([
  [{ base: 'old' }, 'old'],
  // An empty block is a base: text typed there since is kept.
  [{ base: '' }, ''],
  [{ replaceAll: true }, null],
])('sends %o as baseText %o', async (from, baseText) => {
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({ edit_block: () => ({ ...makeBlockRow({ id: 'A' }), op_refs: [] }) }),
  )
  await editBlock('A', 'new', from)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('edit_block', {
    blockId: 'A',
    toText: 'new',
    baseText,
  })
  vi.mocked(invoke).mockClear()
})

it('hands on the refusal of the command', async () => {
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      edit_block: () => Promise.reject({ kind: 'not_found', message: 'gone' }),
    }),
  )
  await expect(editBlock('A', 'new', { replaceAll: true })).resolves.toMatchObject({
    status: 'error',
  })
})

it('takes a text to start from as the base, the empty one too, and none as a whole new text', () => {
  expect(editFrom('old')).toEqual({ base: 'old' })
  expect(editFrom('')).toEqual({ base: '' })
  expect(editFrom(null)).toEqual({ replaceAll: true })
})
