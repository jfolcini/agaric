/**
 * The mock twin of `undo_and_redo_of_an_edit_keep_what_another_device_wrote_in_the_line`:
 * undo and redo of an edit leave what another device has written in the text.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { clearMock } from '@/lib/tauri-mock/__tests__/mock-store-helpers'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, makeBlock, opLog } from '@/lib/tauri-mock/seed'

const PAGE = '00000000000000000000PAGEZZ'
const LINE = '00000000000000000000BLKLNE'
const text = () => blocks.get(LINE)?.['content']

describe('undo of an edit another device has added to', () => {
  beforeEach(() => {
    clearMock()
    blocks.set(PAGE, makeBlock(PAGE, 'page', 'Shopping', null, 1))
    blocks.set(LINE, makeBlock(LINE, 'content', 'milk', PAGE, 1))
  })

  it('takes back and puts back only its own words', () => {
    dispatch('edit_block', { blockId: LINE, toText: 'bread, milk' })
    const edit = opLog.at(-1)
    // Another device's words arrive.
    blocks.set(LINE, { ...blocks.get(LINE), content: 'bread, milk and eggs' })

    const undone = dispatch('undo_op', {
      opRef: { device_id: edit?.device_id, seq: edit?.seq },
    }) as { new_op_ref: { device_id: string; seq: number } }
    expect(text()).toBe('milk and eggs')

    dispatch('redo_page_op', {
      undoDeviceId: undone.new_op_ref.device_id,
      undoSeq: undone.new_op_ref.seq,
    })
    expect(text()).toBe('bread, milk and eggs')
  })
})
