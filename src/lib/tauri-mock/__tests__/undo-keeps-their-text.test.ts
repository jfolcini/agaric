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

  it.each([
    ['the first edit while the last shows', ['undo 0'], 'milk'],
    ['the same, redone', ['undo 0', 'redo 0'], 'milk, bread'],
    ['the first after an undo and redo of the last', ['undo 2', 'redo 2', 'undo 0'], 'milk'],
    ['all, the last one first', ['undo 2', 'undo 1', 'undo 0'], 'milk'],
    [
      'the last after the first, undone and redone',
      ['undo 0', 'redo 0', 'undo 2'],
      'milk, bread and jam',
    ],
  ])('puts back the text the edit found on one device: %s', (_, steps, shows) => {
    const edits = ['milk, bread', 'milk, bread and jam', 'milk,'].map((toText) => {
      dispatch('edit_block', { blockId: LINE, toText })
      return { device_id: opLog.at(-1)?.device_id, seq: opLog.at(-1)?.seq }
    })
    const undos: typeof edits = []
    for (const step of steps) {
      const n = Number(step.at(-1))
      if (step.startsWith('undo')) {
        dispatch('undo_op', { opRef: edits[n] })
        undos[n] = { device_id: opLog.at(-1)?.device_id, seq: opLog.at(-1)?.seq }
      } else {
        dispatch('redo_page_op', { undoDeviceId: undos[n]?.device_id, undoSeq: undos[n]?.seq })
        edits[n] = { device_id: opLog.at(-1)?.device_id, seq: opLog.at(-1)?.seq }
      }
    }
    expect(text()).toBe(shows)
  })
})
